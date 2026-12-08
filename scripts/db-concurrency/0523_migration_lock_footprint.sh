#!/usr/bin/env bash
#
# Lock footprint of migration 0523 (docket B25): one CREATE OR REPLACE
# FUNCTION (public._latest_count_lines, restated as PL/pgSQL), a REVOKE, a
# GRANT and a COMMENT on it, between a catalog-only preflight and post-check.
# All of them write the catalogs only, so the file has no lock prelude.
#
#   1.  The whole file holds no lock on any table outside the catalogs.
#   2.  While another session holds ACCESS EXCLUSIVE on cycle_counts,
#       inventory_items and locations (stronger than any reader, count or
#       stock write in flight), and a second one is reading
#       cycle_count_lines, the file runs to the end at once: it never queues
#       behind them, and they finish too. The same with ACCESS EXCLUSIVE held
#       on cycle_count_lines itself (the file names the table and its item
#       index in its preflight, and reads only the catalogs for them).
#   3.  A new reader of cycle_count_lines, a new call of the function (it runs
#       the body it finds, the one before the file) and a new session asking
#       for ACCESS EXCLUSIVE on all four tables, that arrive while the file's
#       transaction is still open (its changes made, not yet committed), go
#       ahead at once: nothing queues behind the file either.
#   4.  The stack is unchanged afterwards (every migration session rolls back).
#
# Needs the head before 0523 (the function still 0372's body and comment).
# LOCAL stack only (docker container supabase_db_stockpilot unless CONTAINER
# names another). Exit status 0 = every check passed.
#
# Usage: bash scripts/db-concurrency/0523_migration_lock_footprint.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="$(find "$REPO/supabase/migrations" -name '0523_*.sql' 2>/dev/null | head -n 1)"
TMP="$(mktemp -d)"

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
cleanup() { wait 2> /dev/null; rm -rf "$TMP"; }
trap cleanup EXIT

[ -n "$MIG" ] && [ -f "$MIG" ] || { echo "missing supabase/migrations/0523_*.sql"; exit 1; }
FN="public._latest_count_lines(uuid,uuid[],timestamptz)"
STATE_SQL="select md5(p.prosrc) || '|' || md5(coalesce(obj_description(p.oid, 'pg_proc'), 'no comment'))
  from pg_proc p where p.oid = to_regprocedure('$FN')"
BEFORE="$(q "$STATE_SQL")"
if [ "${BEFORE%%|*}" != "fbf8501a3022fe84a9209c3ddfe1dd09" ]; then
  echo "needs the head before 0523 (supabase db reset --local --version <the migration before 0523>); state: $BEFORE"
  exit 1
fi
echo "file $(basename "$MIG"); local head $(q "select max(version) from supabase_migrations.schema_migrations")"

LOCKS_SQL="select string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode)
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"

# ── 1. No table lock ─────────────────────────────────────────────────────
{ echo "begin;"; cat "$MIG"; echo "select 'END|' || coalesce(($LOCKS_SQL), 'none');"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/1.out" 2> "$TMP/1.err"
rc=$?
if [ $rc -ne 0 ]; then
  bad "1: the file failed: $(tr '\n' ' ' < "$TMP/1.err" | cut -c1-300)"
elif [ "$(sed -n 's/^END|//p' "$TMP/1.out")" = "none" ]; then
  ok "1: the whole file holds no lock on any table outside the catalogs"
else
  bad "1: the file holds: $(sed -n 's/^END|//p' "$TMP/1.out")"
fi

# ── 2. Never queues behind the strongest table lock, or a reader ─────────
holders=()
hold() { # hold <label> <sql>
  local app="0523-lock-holder-$1"
  printf "set application_name = '%s';\nbegin;\n%s\nselect pg_sleep(4);\ncommit;\nselect 'HOLDER_DONE';\n" "$app" "$2" \
    | "${PSQL[@]}" > "$TMP/2-$1.out" 2>&1 &
  holders+=($!)
  wait_sleeping "$app" || bad "2 $1: the holder never reached pg_sleep"
}
hold reader "select count(*) from public.cycle_count_lines;"
hold exclusive "lock table public.cycle_counts, public.inventory_items, public.locations in access exclusive mode;"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/2.m.out" 2> "$TMP/2.m.err"
rc=$?
t1="$(now_ms)"
if [ $rc -eq 0 ] && [ $((t1 - t0)) -lt 1500 ]; then
  ok "2a: with a reader of cycle_count_lines and ACCESS EXCLUSIVE held on cycle_counts, inventory_items and locations, the file ran to the end in $((t1 - t0)) ms (rolled back)"
else
  bad "2a: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/2.m.err" | cut -c1-300)"
fi
for p in "${holders[@]}"; do wait "$p"; done
for f in "$TMP"/2-*.out; do
  if grep -q 'HOLDER_DONE' "$f"; then ok "2a: $(basename "$f" .out) finished"; else bad "2a: $(basename "$f" .out) did not finish: $(tr '\n' ' ' < "$f" | cut -c1-200)"; fi
done
# cycle_count_lines itself under ACCESS EXCLUSIVE: the file names the table,
# its item index and its columns in its preflight, and reads only the
# catalogs for them.
holders=()
hold lines-exclusive "lock table public.cycle_count_lines in access exclusive mode;"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/2b.m.out" 2> "$TMP/2b.m.err"
rc=$?
t1="$(now_ms)"
if [ $rc -eq 0 ] && [ $((t1 - t0)) -lt 1500 ]; then
  ok "2b: with ACCESS EXCLUSIVE held on cycle_count_lines, the file ran to the end in $((t1 - t0)) ms (rolled back)"
else
  bad "2b: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/2b.m.err" | cut -c1-300)"
fi
for p in "${holders[@]}"; do wait "$p"; done
if grep -q 'HOLDER_DONE' "$TMP/2-lines-exclusive.out"; then ok "2b: lines-exclusive finished"; else bad "2b: the holder did not finish"; fi

# ── 3. Nothing queues behind the file ────────────────────────────────────
{ echo "set application_name = '0523-migration';"; echo "begin;"; cat "$MIG"; echo "select pg_sleep(3);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/3.m.out" 2> "$TMP/3.m.err" &
mpid=$!
if wait_sleeping "0523-migration"; then
  t0="$(now_ms)"
  n="$(q "select count(*) from public.cycle_count_lines" 2> "$TMP/3.r.err")"
  rrc=$?
  # A call of the function while its replacement is not yet committed: it
  # runs the body it finds (asked for an organization that does not exist).
  c="$(q "set role service_role; select count(*) from public._latest_count_lines('00000000-0000-0000-0000-000000000000'::uuid, array['00000000-0000-0000-0000-000000000000']::uuid[])" 2> "$TMP/3.c.err")"
  crc=$?
  w="$(q "begin; lock table public.cycle_counts, public.cycle_count_lines, public.inventory_items, public.locations in access exclusive mode nowait; rollback; select 'locked'" 2> "$TMP/3.w.err")"
  wrc=$?
  t1="$(now_ms)"
  if [ $rrc -eq 0 ] && [ -n "$n" ] && [ $crc -eq 0 ] && [ "$c" = "0" ] && [ $wrc -eq 0 ] && [ "$w" = "locked" ] && [ $((t1 - t0)) -lt 1500 ]; then
    ok "3: while the file's transaction was open with its changes made, a new reader read cycle_count_lines, a new call of the function answered, and a new session took ACCESS EXCLUSIVE NOWAIT on cycle_counts, cycle_count_lines, inventory_items and locations, in $((t1 - t0)) ms"
  else
    bad "3: reader rc $rrc, call rc $crc, locker rc $wrc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3.r.err" | cut -c1-120) $(tr '\n' ' ' < "$TMP/3.c.err" | cut -c1-120) $(tr '\n' ' ' < "$TMP/3.w.err" | cut -c1-120)"
  fi
else
  bad "3: the file never reached its pause: $(tr '\n' ' ' < "$TMP/3.m.err" | cut -c1-300)"
fi
wait "$mpid"

# ── 4. Unchanged ─────────────────────────────────────────────────────────
AFTER="$(q "$STATE_SQL")"
if [ "$AFTER" = "$BEFORE" ]; then
  ok "4: the stack is unchanged (the function is 0372's body, with its comment)"
else
  bad "4: the stack changed: $AFTER"
fi

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"; exit 1
