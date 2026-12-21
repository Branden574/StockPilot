#!/usr/bin/env bash
#
# Lock footprint of migration 0639 (76 row level security policies on 41 tables
# are restated with ALTER POLICY so the caller is looked up once per statement:
# a performance change, nothing a person sees).
# The push runs the whole file as one batch, so every table lock a statement
# takes is held until the file commits. ALTER POLICY takes ACCESS EXCLUSIVE on
# its table, and on this image (supautils) supautils also takes ACCESS
# EXCLUSIVE on every table supautils.policy_grants lists for the role (auth,
# storage, realtime: auth.users and auth.sessions among them). The rules read
# public.locations and public.procedures (ACCESS SHARE until the commit). The
# preflight reads the catalog only. A file that took one of those tables and
# then waited for another would make every reader of the first (a sign-in reads
# auth.users) queue behind it for the whole wait, so the file takes every lock
# in one NOWAIT prelude (`do $lock0639$ ... end $lock0639$;`) and never waits
# holding one. A busy table fails one attempt; the attempt's subtransaction
# rolls back (releasing what it took) and the prelude retries after a pause, up
# to 40 times, holding no table lock in between. This proves:
#
#   1a. Before the prelude the file holds no lock on any table outside the
#       catalogs (the preflight reads the catalog only).
#   1b. The prelude takes ACCESS EXCLUSIVE on the 41 tables of the file and every
#       existing table in supautils.policy_grants for the role, and ACCESS
#       SHARE on public.locations and public.procedures, and nothing else. Control: that list holds
#       at least 20 tables here, so the check is not judging the public tables
#       alone.
#   1c. No statement after the prelude locks a table the prelude did not lock
#       (so the file can never wait while holding one). Tables, not modes.
#   2.  The hold, from the prelude to the end of the file, is under 250 ms.
#   3.  A holder with an open transaction on public.inventory_items (a reader,
#       or a writer), on storage.objects (a reader), on auth.users (a reader) or on
#       realtime.subscription (a reader), held longer than the retries last: the file retries, holds NO
#       table lock whenever it is paused between attempts (sampled from
#       pg_locks), and fails 55P03 after its bounded retries (40 attempts),
#       writing nothing.
#   3b. The same inventory_items reader held only 0.6 s: the file retries past it
#       and runs to the end.
#   3c. A reader of public.locations and public.procedures (ACCESS SHARE, which
#       the file's own ACCESS SHARE does not conflict with) held 3 s, and an open
#       transaction that writes public.organizations (a table the file does not
#       lock), held 3 s: the file does not wait for either and runs to the end.
#   6.  While the file holds its locks (an artificial 1 s), a new reader of
#       public.inventory_items, of storage.objects and a new auth.users
#       reader wait only for the hold, then read; a new reader of
#       public.locations, public.procedures and public.organizations does
#       not wait at all.
#   7.  CONTROL, the hazard the prelude removes: the same file with the
#       prelude cut out and lock_timeout 5s, with a reader holding auth.users.
#       The rule statement holds the tables it locked before auth.users while
#       it waits for it (the script prints them), and a new reader of one of
#       them queues behind the file for most of the wait. Required: the file
#       held at least one table while waiting, and the new reader waited at
#       least 1.5 s (if this ever stops reproducing, the hazard analysis in
#       the migration header needs re-reading).
#
# The migration sessions ALWAYS roll back, so the script changes nothing and
# writes no rows. It needs the head before the migration (the old rules still
# in place). LOCAL stack only (docker container supabase_db_stockpilot by
# default; CONTAINER=<name> for another local stack). Exit status 0 = every
# check passed.
#
# Usage: bash scripts/db-concurrency/0639_migration_lock_footprint.sh
# (MIG=<path> runs it against the file under another number after a rename.)

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="${MIG:-$(find "$REPO/supabase/migrations" -name '0639_*.sql' | sort | tail -n 1)}"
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

{ [ -n "$MIG" ] && [ -f "$MIG" ]; } || { echo "missing the 0639 migration ($MIG)"; exit 1; }
HEAD_NOW="$(q "select max(version) from supabase_migrations.schema_migrations")"
STATE_SQL="select md5(coalesce((select string_agg(c.relname || '.' || pol.polname || ':' || pol.polcmd::text || ':' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                                                 || ':' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), '|' order by c.relname, pol.polname)
                                  from pg_policy pol join pg_class c on c.oid = pol.polrelid
                                 where c.relnamespace = 'public'::regnamespace), '-'))"
NEW_HEAD="$([ "$HEAD_NOW" \< "0639" ] && echo 0 || echo 1)"
echo "local head $HEAD_NOW; file $(basename "$MIG")"
if [ "$NEW_HEAD" != "0" ]; then
  echo "needs the head before 0639 (supabase db reset --local --version 0638)"
  exit 1
fi
STATE_BEFORE="$(q "$STATE_SQL")"

# The file in three parts: before the prelude, the prelude, the rest.
# shellcheck disable=SC2016  # a literal $lock0639$ dollar tag, not an expansion
P0="$(grep -n '^do \$lock0639\$$' "$MIG" | head -n 1 | cut -d: -f1)"
# shellcheck disable=SC2016  # the same literal tag
P1="$(grep -n '^end \$lock0639\$;$' "$MIG" | head -n 1 | cut -d: -f1)"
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
  echo "select 'EXPECTED|' || string_agg(x, ',' order by x) from (
          select 'public.ai_chat_messages:AccessExclusiveLock' as x
          union select 'public.ai_chat_sessions:AccessExclusiveLock'
          union select 'public.approvals:AccessExclusiveLock'
          union select 'public.bins:AccessExclusiveLock'
          union select 'public.delivery_locations:AccessExclusiveLock'
          union select 'public.inventory_items:AccessExclusiveLock'
          union select 'public.inventory_stock:AccessExclusiveLock'
          union select 'public.item_price_observations:AccessExclusiveLock'
          union select 'public.lot_pick_events:AccessExclusiveLock'
          union select 'public.mfa_recovery_codes:AccessExclusiveLock'
          union select 'public.notification_preferences:AccessExclusiveLock'
          union select 'public.notifications:AccessExclusiveLock'
          union select 'public.order_submissions:AccessExclusiveLock'
          union select 'public.organization_members:AccessExclusiveLock'
          union select 'public.po_import_lines:AccessExclusiveLock'
          union select 'public.po_imports:AccessExclusiveLock'
          union select 'public.procedure_comments:AccessExclusiveLock'
          union select 'public.purchase_order_items:AccessExclusiveLock'
          union select 'public.purchase_orders:AccessExclusiveLock'
          union select 'public.push_tokens:AccessExclusiveLock'
          union select 'public.putaway_moves:AccessExclusiveLock'
          union select 'public.receipt_line_lots:AccessExclusiveLock'
          union select 'public.receipt_lines:AccessExclusiveLock'
          union select 'public.receipts:AccessExclusiveLock'
          union select 'public.recurring_po_templates:AccessExclusiveLock'
          union select 'public.rental_lines:AccessExclusiveLock'
          union select 'public.rentals:AccessExclusiveLock'
          union select 'public.saved_views:AccessExclusiveLock'
          union select 'public.schedule_events:AccessExclusiveLock'
          union select 'public.serial_registry:AccessExclusiveLock'
          union select 'public.stock_operations:AccessExclusiveLock'
          union select 'public.tolerance_profiles:AccessExclusiveLock'
          union select 'public.uom_conversions:AccessExclusiveLock'
          union select 'public.user_category_assignments:AccessExclusiveLock'
          union select 'public.user_login_devices:AccessExclusiveLock'
          union select 'public.user_onboarding:AccessExclusiveLock'
          union select 'public.user_profiles:AccessExclusiveLock'
          union select 'public.user_warehouse_assignments:AccessExclusiveLock'
          union select 'public.vendor_item_mappings:AccessExclusiveLock'
          union select 'public.warehouse_charters:AccessExclusiveLock'
          union select 'public.warehouses:AccessExclusiveLock'
          union select 'public.locations:AccessShareLock'
          union select 'public.procedures:AccessShareLock'
          union select n.nspname || '.' || c.relname || ':AccessExclusiveLock'
            from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
            join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e;"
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
  EXPECTED="$(sed -n 's/^EXPECTED|//p' "$TMP/1.out")"
  END="$(sed -n 's/^END|//p' "$TMP/1.out")"
  NGRANTS="$(printf '%s' "$EXPECTED" | tr ',' '\n' | grep -vcE '^public\.')"
  if [ "$BEFORE" = "none" ]; then
    ok "1a: the preflight locks no table (it reads the catalog only)"
  else
    bad "1a: before the prelude the file already holds: $BEFORE"
  fi
  if [ "$NGRANTS" -lt 20 ]; then
    bad "1b control: supautils.policy_grants lists only $NGRANTS existing tables for this role here (expected 20 or more): 1b and 1c would judge the public tables alone"
  elif [ "$PRELUDE" = "$EXPECTED" ]; then
    ok "1b: the prelude takes exactly the 41 tables of the file and the $NGRANTS supautils.policy_grants tables ACCESS EXCLUSIVE, and ACCESS SHARE on locations and procedures, and nothing else"
  else
    bad "1b: the prelude took: $PRELUDE; expected: $EXPECTED"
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
  if [ -n "$T0" ] && [ -n "$T1" ] && [ $((T1 - T0)) -lt 250 ]; then
    ok "2: the prelude to the end of the file took $((T1 - T0)) ms (the hold before commit)"
  else
    bad "2: the prelude to the end of the file took $((T1 - T0)) ms"
  fi
fi

# ── 3. An open transaction on a table the prelude needs ─────────────────
# The file's session is named so its locks can be sampled while it pauses
# between attempts (wait_event PgSleep inside the prelude).
LOCKS_OF_SLEEPING_FILE="select count(*) filter (where a.wait_event = 'PgSleep')::text || '|'
       || count(l.relation) filter (where a.wait_event = 'PgSleep')::text
  from pg_stat_activity a
  left join pg_locks l on l.pid = a.pid and l.locktype = 'relation' and l.granted
   and l.relation in (select c.oid from pg_class c join pg_namespace n on n.oid = c.relnamespace
                       where c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema'))
 where a.application_name like '0639-lock-file-%'"
run_behind() { # run_behind <label> <holder sql> <holder seconds> <expect: fail|apply>
  local label="$1" holder="$2" secs="$3" expect="$4" app="0639-lock-holder-$1"
  printf "set application_name = '%s';\nbegin;\n%s\nselect pg_sleep(%s);\ncommit;\n" "$app" "$holder" "$secs" \
    | "${PSQL[@]}" > "$TMP/3-$label.h.out" 2>&1 &
  local hp=$!
  if ! wait_sleeping "$app"; then bad "3 $label: the holder never reached pg_sleep"; wait "$hp"; return; fi
  local t0 t1 rc
  t0="$(now_ms)"
  { echo "set application_name = '0639-lock-file-$label';"; echo "begin;"; cat "$MIG"; echo "rollback;"; } \
    | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/3-$label.m.out" 2> "$TMP/3-$label.m.err" &
  local mp=$!
  # Sample the file's locks while it runs: whenever it is paused between
  # attempts it must hold no table lock outside the catalogs.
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
  else
    if [ "${label#3c}" != "$label" ]; then
      if [ $rc -eq 0 ] && [ "$sleeping" -eq 0 ] && [ $((t1 - t0)) -lt 1500 ] && ! grep -qE '55P03|40P01|40001' "$TMP/3-$label.m.err"; then
        ok "3 $label: the file ran to the end after $((t1 - t0)) ms without pausing while the holder kept its transaction open (ACCESS SHARE does not conflict with it; rolled back)"
      else
        bad "3 $label: rc $rc after $((t1 - t0)) ms, $sleeping paused samples: $(tr '\n' ' ' < "$TMP/3-$label.m.err" | cut -c1-300)"
      fi
    elif [ $rc -eq 0 ] && ! grep -qE '55P03|40P01|40001' "$TMP/3-$label.m.err"; then
      ok "3 $label: the holder let go after ${secs} s and the file retried past it, ran to the end after $((t1 - t0)) ms ($sleeping paused samples, 0 locks while paused; rolled back)"
    else
      bad "3 $label: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3-$label.m.err" | cut -c1-300)"
    fi
  fi
  # The next case must meet its own holder only.
  wait "$hp"
}
run_behind items-reader "select count(*) from public.inventory_items;" 9 fail
run_behind objects-reader "select count(*) from storage.objects;" 9 fail
run_behind auth-reader "select count(*) from auth.users;" 9 fail
run_behind realtime-reader "select count(*) from realtime.subscription;" 9 fail
run_behind 3b-short-items-reader "select count(*) from public.inventory_items;" 0.6 apply
run_behind 3c-share-reader "select count(*) from public.locations; select count(*) from public.procedures;" 3 apply
run_behind 3c-unlisted-writer "update public.organizations set name = name where false; select count(*) from public.organizations;" 3 apply
run_behind items-writer "update public.inventory_items set name = name where false; select count(*) from public.inventory_items;" 9 fail

# ── 6. While the file holds its locks, new readers wait only for the hold ─
{
  echo "set application_name = '0639-lock-migration-6';"
  echo "begin;"
  cat "$MIG"
  echo "select pg_sleep(1);"
  echo "rollback;"
} | "${PSQL[@]}" > "$TMP/6m.out" 2> "$TMP/6m.err" &
BG+=("$!")
if ! wait_sleeping 0639-lock-migration-6; then
  bad "6: the migration session never reached pg_sleep: $(tr '\n' ' ' < "$TMP/6m.err")"
else
  for target in public.inventory_items storage.objects auth.users; do
    t0="$(now_ms)"
    R="$(printf "set lock_timeout = '3s';\nselect 'read:' || (count(*) >= 0)::text from %s;\n" "$target" | "${PSQL[@]}" 2>&1)"
    t1="$(now_ms)"
    if [ "$R" = "read:true" ] && [ $((t1 - t0)) -lt 1800 ]; then
      ok "6: a new reader of $target waited for the hold only and read after $((t1 - t0)) ms"
    else
      bad "6: a new reader of $target: $R after $((t1 - t0)) ms"
    fi
  done
  for target in public.locations public.procedures public.organizations; do
    t0="$(now_ms)"
    R="$(printf "set lock_timeout = '3s';\nselect 'read:' || (count(*) >= 0)::text from %s;\n" "$target" | "${PSQL[@]}" 2>&1)"
    t1="$(now_ms)"
    if [ "$R" = "read:true" ] && [ $((t1 - t0)) -lt 500 ]; then
      ok "6: a new reader of $target did not wait for the hold (the file takes no lock that conflicts with a read) and read after $((t1 - t0)) ms"
    else
      bad "6: a new reader of $target: $R after $((t1 - t0)) ms (expected no wait)"
    fi
  done
fi
for p in "${BG[@]}"; do wait "$p" 2> /dev/null; done
BG=()
if grep -q . "$TMP/6m.err"; then bad "6: the migration session reported: $(tr '\n' ' ' < "$TMP/6m.err")"; fi

# ── 7. CONTROL: without the prelude, a reader queues behind a waiting file ─
sed -e "${P0},${P1}d" -e "s/^set lock_timeout = '900ms';$/set lock_timeout = '5s';/" "$MIG" > "$TMP/no-prelude.sql"
# shellcheck disable=SC2016  # the same literal tag
if grep -q 'do \$lock0639\$' "$TMP/no-prelude.sql" || ! grep -q "^set lock_timeout = '5s';$" "$TMP/no-prelude.sql"; then
  bad "7: could not build the no-prelude control file"
else
  printf "set application_name = '0639-lock-control-holder';\nbegin;\nselect count(*) from auth.users;\nselect pg_sleep(4);\ncommit;\n" \
    | "${PSQL[@]}" > "$TMP/7.h.out" 2>&1 &
  hp=$!
  if ! wait_sleeping 0639-lock-control-holder; then
    bad "7: the auth.users holder never reached pg_sleep"
    wait "$hp"
  else
    { echo "set application_name = '0639-lock-control-file';"; echo "begin;"; cat "$TMP/no-prelude.sql"; echo "rollback;"; } \
      | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/7.m.out" 2> "$TMP/7.m.err" &
    mp=$!
    # Wait until the file is blocked on a table, then read what it holds.
    WAITING_FOR="" HELD=""
    for _ in $(seq 1 60); do
      WAITING_FOR="$(q "select string_agg(n.nspname || '.' || c.relname, ',') from pg_locks l
                          join pg_stat_activity a on a.pid = l.pid
                          join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
                         where a.application_name = '0639-lock-control-file' and l.locktype = 'relation' and not l.granted")"
      if [ -n "$WAITING_FOR" ]; then
        HELD="$(q "select string_agg(distinct n.nspname || '.' || c.relname, ',' order by n.nspname || '.' || c.relname) from pg_locks l
                     join pg_stat_activity a on a.pid = l.pid
                     join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
                    where a.application_name = '0639-lock-control-file' and l.locktype = 'relation' and l.granted
                      and c.relkind in ('r', 'p') and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema')")"
        break
      fi
      sleep 0.05
    done
    if [ -z "$WAITING_FOR" ]; then
      bad "7: the file never waited for auth.users (stderr: $(tr '\n' ' ' < "$TMP/7.m.err" | cut -c1-200))"
    elif [ -z "$HELD" ]; then
      bad "7: the file waited for $WAITING_FOR holding no table, so the control did not reproduce the hazard"
    else
      echo "       7: the file waits for $WAITING_FOR while holding: $HELD"
      TARGET="$(printf '%s' "$HELD" | tr ',' '\n' | grep -m 1 -xE 'public\.inventory_items' || printf '%s' "$HELD" | tr ',' '\n' | head -n 1)"
      t0="$(now_ms)"
      R="$(printf "set lock_timeout = '10s';\nselect 'read:' || (count(*) >= 0)::text from %s;\n" "$TARGET" | "${PSQL[@]}" 2>&1)"
      t1="$(now_ms)"
      if [ "$R" = "read:true" ] && [ $((t1 - t0)) -ge 1500 ]; then
        ok "7: without the prelude a new reader of $TARGET queued behind the waiting file for $((t1 - t0)) ms: the hazard is real, and the prelude removes it (cases 3 and 6)"
      else
        bad "7: a new reader of $TARGET: $R after $((t1 - t0)) ms (expected a wait of 1.5 s or more)"
      fi
    fi
    wait "$mp"
    wait "$hp"
  fi
fi

# Nothing was applied.
HEAD_AFTER="$(q "select max(version) from supabase_migrations.schema_migrations")"
STATE_AFTER="$(q "$STATE_SQL")"
if [ "$HEAD_AFTER" = "$HEAD_NOW" ] && [ "$STATE_AFTER" = "$STATE_BEFORE" ]; then
  ok "the stack is unchanged (head $HEAD_NOW, the rules, triggers and helper as before)"
else
  bad "the stack changed under the script (head $HEAD_AFTER, rules changed: $([ "$STATE_AFTER" = "$STATE_BEFORE" ] && echo no || echo yes))"
fi

if [ "$FAILS" -eq 0 ]; then
  echo "ALL CHECKS PASSED"
  exit 0
fi
echo "$FAILS CHECK(S) FAILED"
exit 1
