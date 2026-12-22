#!/usr/bin/env bash
#
# Lock footprint of migration 0622 (a price list stays in its organization: the
# organization-fixed trigger on public.price_lists).
# The push runs the whole file as one batch, so every table lock a statement
# takes is held until the file commits. CREATE OR REPLACE TRIGGER takes SHARE
# ROW EXCLUSIVE on public.price_lists and nothing else (no rule statement runs,
# so supautils takes nothing). The preflight and the post-check read catalogs
# only. The file takes that one lock in a NOWAIT prelude
# (`do $lock_pl_org_fixed$ ... end $lock_pl_org_fixed$;`): a busy table fails
# one attempt, the attempt's subtransaction rolls back, and the prelude retries
# after a pause (up to 40 times) holding no lock in between. This proves:
#
#   1a. Before the prelude the file holds no lock on any table outside the
#       catalogs.
#   1b. The prelude takes SHARE ROW EXCLUSIVE on public.price_lists and
#       nothing else.
#   1c. No statement after the prelude locks a table the prelude did not lock.
#   2.  The hold, from the prelude to the end of the file, is under 100 ms.
#   3.  A holder with an open transaction that wrote public.price_lists (ROW
#       EXCLUSIVE) held longer than the retries last: the file retries, holds
#       NO table lock whenever it is paused between attempts (sampled from
#       pg_locks), and fails 55P03 after its bounded retries, writing nothing.
#   3b. The same holder held only 0.6 s: the file retries past it and runs to
#       the end.
#   3c. Open transactions that only read public.price_lists (ACCESS SHARE, and
#       ROW SHARE through SELECT ... FOR SHARE), held 3 s: the file does not
#       wait for either and runs to the end.
#   4.  While the file holds its lock (an artificial 1 s), a new reader of
#       public.price_lists, public.price_list_items, public.customers and
#       public.organization_members does not wait at all, and a new
#       write of a price list waits only for the hold, then lands.
#   5.  Writes to public.price_lists made one after another while the file runs
#       (10 attempts in a loop, each rolled back): none fails, the slowest
#       stays under 1.5 s.
#
# The migration sessions ALWAYS roll back, so the script changes nothing and
# writes no rows. It needs the head before the migration. LOCAL stack only
# (docker container supabase_db_stockpilot by default; CONTAINER=<name> for
# another local stack). Exit status 0 = every check passed.
#
# Usage: bash scripts/db-concurrency/0622_migration_lock_footprint.sh
# (MIG=<path> runs it against the file under another number after a rename.)

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="${MIG:-$(find "$REPO/supabase/migrations" -name '0622_*.sql' | sort | tail -n 1)}"
TMP="$(mktemp -d)"
BG=()

FAILS=0
ok()   { printf 'ok     %s\n' "$*"; }
bad()  { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
q() { "${PSQL[@]}" -c "$1"; }
now_ms() { python3 -c 'import time; print(int(time.time() * 1000))'; }
wait_sleeping() {
  local _ n
  for _ in $(seq 1 100); do
    n="$(q "select count(*) from pg_stat_activity where application_name = '$1' and wait_event = 'PgSleep'")"
    [ "$n" = "1" ] && return 0
    sleep 0.1
  done
  return 1
}
# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() {
  local p
  for p in "${BG[@]:-}"; do [ -n "$p" ] && wait "$p" 2> /dev/null; done
  rm -rf "$TMP"
}
trap cleanup EXIT

{ [ -n "$MIG" ] && [ -f "$MIG" ]; } || { echo "missing the 0622 migration ($MIG)"; exit 1; }
HEAD_NOW="$(q "select max(version) from supabase_migrations.schema_migrations")"
OLD_TRG="$(q "select count(*)::text from pg_trigger where tgrelid = 'public.price_lists'::regclass and tgname = 'trg_zz_price_lists_organization_fixed'")"
echo "local head $HEAD_NOW; new trigger already present: $OLD_TRG; file $(basename "$MIG")"
if [ "$OLD_TRG" != "0" ]; then
  echo "needs the head before 0622 (supabase db reset --local --version <the migration before it>)"
  exit 1
fi
STATE_SQL="select coalesce((select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname) from pg_trigger t
                             where t.tgrelid = 'public.price_lists'::regclass and not t.tgisinternal), '-')"
STATE_BEFORE="$(q "$STATE_SQL")"

# The file in three parts: before the prelude, the prelude, the rest.
# shellcheck disable=SC2016  # a literal $lock_pl_org_fixed$ dollar tag, not an expansion
P0="$(grep -n '^do \$lock_pl_org_fixed\$$' "$MIG" | head -n 1 | cut -d: -f1)"
# shellcheck disable=SC2016  # the same literal tag
P1="$(grep -n '^end \$lock_pl_org_fixed\$;$' "$MIG" | head -n 1 | cut -d: -f1)"
[ -n "$P0" ] && [ -n "$P1" ] || { echo "no lock prelude in $MIG"; exit 1; }
head -n $((P0 - 1)) "$MIG" > "$TMP/part1.sql"
sed -n "${P0},${P1}p" "$MIG" > "$TMP/prelude.sql"
tail -n +$((P1 + 1)) "$MIG" > "$TMP/part3.sql"
LOCKS_SQL="select string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode)
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"

# ── 1 and 2. What the prelude takes, and that nothing comes after it ──────
{
  echo "begin;"
  cat "$TMP/part1.sql"
  echo "select 'BEFORE|' || coalesce(($LOCKS_SQL), 'none');"
  echo "select 'T0|' || (extract(epoch from clock_timestamp()) * 1000)::bigint;"
  cat "$TMP/prelude.sql"
  echo "select 'PRELUDE|' || coalesce(($LOCKS_SQL), 'none');"
  cat "$TMP/part3.sql"
  echo "select 'T1|' || (extract(epoch from clock_timestamp()) * 1000)::bigint;"
  echo "select 'END|' || coalesce(($LOCKS_SQL), 'none');"
  echo "rollback;"
} | "${PSQL[@]}" > "$TMP/1.out" 2> "$TMP/1.err"
rc=$?
if [ $rc -ne 0 ]; then
  bad "1: the file did not run inside a transaction: $(tr '\n' ' ' < "$TMP/1.err")"
else
  BEFORE="$(sed -n 's/^BEFORE|//p' "$TMP/1.out")"
  PRELUDE="$(sed -n 's/^PRELUDE|//p' "$TMP/1.out")"
  END="$(sed -n 's/^END|//p' "$TMP/1.out")"
  if [ "$BEFORE" = "none" ]; then
    ok "1a: the preflight locks no table (it reads catalogs only)"
  else
    bad "1a: before the prelude the file already holds: $BEFORE"
  fi
  if [ "$PRELUDE" = "public.price_lists:ShareRowExclusiveLock" ]; then
    ok "1b: the prelude takes exactly public.price_lists in SHARE ROW EXCLUSIVE and nothing else"
  else
    bad "1b: the prelude took: $PRELUDE"
  fi
  rels() { printf '%s' "$1" | tr ',' '\n' | sed 's/:.*//' | sort -u; }
  NEW="$(comm -13 <(rels "$PRELUDE") <(rels "$END"))"
  if [ -z "$NEW" ]; then
    ok "1c: nothing after the prelude locks a table it did not lock"
  else
    bad "1c: after the prelude the file also locked: $(printf '%s' "$NEW" | tr '\n' ' ')"
  fi
  T0="$(sed -n 's/^T0|//p' "$TMP/1.out")"
  T1="$(sed -n 's/^T1|//p' "$TMP/1.out")"
  if [ -n "$T0" ] && [ -n "$T1" ] && [ $((T1 - T0)) -lt 100 ]; then
    ok "2: the prelude to the end of the file took $((T1 - T0)) ms (the hold before commit)"
  else
    bad "2: the prelude to the end of the file took $((T1 - T0)) ms"
  fi
fi

# ── 3. An open transaction on the table the prelude needs ───────────────
LOCKS_OF_SLEEPING_FILE="select count(*) filter (where a.wait_event = 'PgSleep')::text || '|'
       || count(l.relation) filter (where a.wait_event = 'PgSleep')::text
  from pg_stat_activity a
  left join pg_locks l on l.pid = a.pid and l.locktype = 'relation' and l.granted
   and l.relation in (select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
                       where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema'))
 where a.application_name like '0622-lock-file-%'"
run_behind() { # run_behind <label> <holder sql> <holder seconds> <expect: fail|apply|nowait>
  local label="$1" holder="$2" secs="$3" expect="$4" app="0622-lock-holder-$1"
  printf "set application_name = '%s';\nbegin;\n%s\nselect pg_sleep(%s);\ncommit;\n" "$app" "$holder" "$secs" \
    | "${PSQL[@]}" > "$TMP/3-$label.h.out" 2>&1 &
  local hp=$!
  if ! wait_sleeping "$app"; then bad "3 $label: the holder never reached pg_sleep"; wait "$hp"; return; fi
  local t0 t1 rc
  t0="$(now_ms)"
  { echo "set application_name = '0622-lock-file-$label';"; echo "begin;"; cat "$MIG"; echo "rollback;"; } \
    | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/3-$label.m.out" 2> "$TMP/3-$label.m.err" &
  local mp=$!
  local samples=0 sleeping=0 held=0 r
  while kill -0 "$mp" 2> /dev/null; do
    r="$(q "$LOCKS_OF_SLEEPING_FILE")"
    samples=$((samples + 1))
    sleeping=$((sleeping + ${r%%|*}))
    held=$((held + ${r##*|}))
    sleep 0.05
  done
  wait "$mp"
  rc=$?
  t1="$(now_ms)"
  if [ "$held" -ne 0 ]; then
    bad "3 $label: while paused between attempts the file held $held table lock(s)"
  elif [ "$expect" = "fail" ] && [ "$sleeping" -lt 1 ]; then
    bad "3 $label: never saw the file pause between attempts ($samples samples)"
  fi
  if [ "$expect" = "fail" ]; then
    if [ $rc -ne 0 ] && grep -q '55P03' "$TMP/3-$label.m.err" && ! grep -qE '40P01|40001' "$TMP/3-$label.m.err" \
       && [ $((t1 - t0)) -ge 1500 ] && [ $((t1 - t0)) -lt 10000 ]; then
      ok "3 $label: the file retried for $((t1 - t0)) ms holding no table lock while paused ($sleeping paused samples, 0 locks), then failed 55P03 and wrote nothing"
    else
      bad "3 $label: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3-$label.m.err" | cut -c1-300)"
    fi
  elif [ "$expect" = "nowait" ]; then
    if [ $rc -eq 0 ] && [ "$sleeping" -eq 0 ] && [ $((t1 - t0)) -lt 1500 ] && ! grep -qE '55P03|40P01|40001' "$TMP/3-$label.m.err"; then
      ok "3 $label: the file ran to the end after $((t1 - t0)) ms without pausing while the holder kept its transaction open (rolled back)"
    else
      bad "3 $label: rc $rc after $((t1 - t0)) ms, $sleeping paused samples: $(tr '\n' ' ' < "$TMP/3-$label.m.err" | cut -c1-300)"
    fi
  elif [ $rc -eq 0 ] && ! grep -qE '55P03|40P01|40001' "$TMP/3-$label.m.err"; then
    ok "3 $label: the holder let go after ${secs} s and the file retried past it, ran to the end after $((t1 - t0)) ms ($sleeping paused samples, 0 locks while paused; rolled back)"
  else
    bad "3 $label: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3-$label.m.err" | cut -c1-300)"
  fi
  wait "$hp"
}
run_behind price-lists-writer "update public.price_lists set name = name where false; select count(*) from public.price_lists;" 9 fail
run_behind 3b-short-writer "update public.price_lists set name = name where false;" 0.6 apply
run_behind 3c-reader "select count(*) from public.price_lists;" 3 nowait
run_behind 3c-for-share "select id from public.price_lists limit 1 for share;" 3 nowait

# ── 4. While the file holds its lock, readers do not wait; writers wait for the hold ─
{
  echo "set application_name = '0622-lock-migration-4';"
  echo "begin;"
  cat "$MIG"
  echo "select pg_sleep(1);"
  echo "rollback;"
} | "${PSQL[@]}" > "$TMP/4m.out" 2> "$TMP/4m.err" &
BG+=("$!")
if ! wait_sleeping 0622-lock-migration-4; then
  bad "4: the migration session never reached pg_sleep: $(tr '\n' ' ' < "$TMP/4m.err")"
else
  for target in public.price_lists public.price_list_items public.customers public.organization_members; do
    t0="$(now_ms)"
    R="$(printf "set lock_timeout = '3s';\nselect 'read:' || (count(*) >= 0)::text from %s;\n" "$target" | "${PSQL[@]}" 2>&1)"
    t1="$(now_ms)"
    if [ "$R" = "read:true" ] && [ $((t1 - t0)) -lt 500 ]; then
      ok "4: a new reader of $target did not wait for the hold and read after $((t1 - t0)) ms"
    else
      bad "4: a new reader of $target: $R after $((t1 - t0)) ms (expected no wait)"
    fi
  done
  t0="$(now_ms)"
  R="$(printf "set lock_timeout = '3s';\nbegin;\nupdate public.price_lists set name = name where false;\nselect 'wrote';\nrollback;\n" | "${PSQL[@]}" 2>&1 | tr '\n' ' ')"
  t1="$(now_ms)"
  if [ "$R" = "wrote " ] && [ $((t1 - t0)) -lt 1800 ]; then
    ok "4: a new write of public.price_lists waited for the hold only and ran after $((t1 - t0)) ms (rolled back)"
  else
    bad "4: a new write of public.price_lists: $R after $((t1 - t0)) ms"
  fi
fi
for p in "${BG[@]}"; do wait "$p" 2> /dev/null; done
BG=()
if grep -q . "$TMP/4m.err"; then bad "4: the migration session reported: $(tr '\n' ' ' < "$TMP/4m.err")"; fi

# ── 5. Writes made one after another while the file runs ────────────────
{
  echo "set application_name = '0622-lock-migration-5';"
  echo "begin;"
  cat "$MIG"
  echo "select pg_sleep(0.3);"
  echo "rollback;"
} | "${PSQL[@]}" > "$TMP/5m.out" 2> "$TMP/5m.err" &
BG+=("$!")
SLOWEST=0 ERRS=0
for _ in $(seq 1 10); do
  t0="$(now_ms)"
  R="$(printf "set lock_timeout = '3s';\nbegin;\nupdate public.price_lists set name = name where false;\nrollback;\n" | "${PSQL[@]}" 2>&1 | tr '\n' ' ')"
  t1="$(now_ms)"
  [ -n "$R" ] && ERRS=$((ERRS + 1))
  [ $((t1 - t0)) -gt "$SLOWEST" ] && SLOWEST=$((t1 - t0))
done
for p in "${BG[@]}"; do wait "$p" 2> /dev/null; done
BG=()
if [ "$ERRS" -eq 0 ] && [ "$SLOWEST" -lt 1500 ]; then
  ok "5: ten price list writes made while the file ran: none failed, the slowest took $SLOWEST ms"
else
  bad "5: $ERRS of ten writes failed, the slowest took $SLOWEST ms"
fi

# Nothing was applied.
HEAD_AFTER="$(q "select max(version) from supabase_migrations.schema_migrations")"
STATE_AFTER="$(q "$STATE_SQL")"
if [ "$HEAD_AFTER" = "$HEAD_NOW" ] && [ "$STATE_AFTER" = "$STATE_BEFORE" ]; then
  ok "the stack is unchanged (head $HEAD_NOW, the triggers of public.price_lists as before)"
else
  bad "the stack changed under the script (head $HEAD_AFTER, triggers changed: $([ "$STATE_AFTER" = "$STATE_BEFORE" ] && echo no || echo yes))"
fi

if [ "$FAILS" -eq 0 ]; then
  echo "ALL CHECKS PASSED"
  exit 0
fi
echo "$FAILS CHECK(S) FAILED"
exit 1
