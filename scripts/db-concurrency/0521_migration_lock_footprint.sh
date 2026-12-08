#!/usr/bin/env bash
#
# Lock footprint of migration 0521: one CREATE OR REPLACE FUNCTION
# (reopen_picking, plpgsql, declares an order_requests row), REVOKE, GRANT and
# COMMENT on it, between a catalog-only preflight and post-check. The file has
# no lock prelude: the only table lock it takes is the ACCESS SHARE on
# order_requests that compiling the body takes (the lock every reader takes),
# released as soon as the body is compiled.
#
#   1.  At its end the file holds no lock on any table outside the catalogs.
#   2.  While one session is reading order_requests, a second holds ROW
#       EXCLUSIVE on it (a write in flight) and a third holds ACCESS EXCLUSIVE
#       on order_request_lines, organization_members, audit_logs and
#       stock_movements, the file runs to the end at once, and they finish too.
#   3.  While another session holds ACCESS EXCLUSIVE on order_requests, the
#       file stops with 55P03 inside its lock_timeout and changes nothing.
#   4.  A new reader of order_requests, and a new session asking for ACCESS
#       EXCLUSIVE on it, that arrive while the file's transaction is still
#       open (its changes made, not yet committed) go ahead at once: nothing
#       queues behind the file.
#   5.  The stack is unchanged afterwards (every migration session rolls back).
#
# Needs the head before 0521 (reopen_picking still the body 0499 left). LOCAL
# stack only (docker container supabase_db_stockpilot unless CONTAINER names
# another). Exit status 0 = every check passed.
#
# Usage: bash scripts/db-concurrency/0521_migration_lock_footprint.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="$(find "$REPO/supabase/migrations" -name '0521_*.sql' 2>/dev/null | head -n 1)"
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

[ -n "$MIG" ] && [ -f "$MIG" ] || { echo "missing supabase/migrations/0521_*.sql"; exit 1; }
STATE_SQL="select md5(p.prosrc) || '|' || md5(coalesce(obj_description(p.oid, 'pg_proc'), '')) || '|' || coalesce(p.proacl::text, '')
  from pg_proc p where p.oid = to_regprocedure('public.reopen_picking(uuid,text)')"
BEFORE="$(q "$STATE_SQL")"
case "$BEFORE" in
  83afabedd62b92a87569d1fd31dbdeb6\|*) ;;
  *)
    echo "needs the head before 0521 (supabase db reset --local --version <the migration before 0521>); state: $BEFORE"
    exit 1
    ;;
esac
echo "file $(basename "$MIG"); local head $(q "select max(version) from supabase_migrations.schema_migrations")"

LOCKS_SQL="select string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode)
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"

# ── 1. No table lock is kept ─────────────────────────────────────────────
{ echo "begin;"; cat "$MIG"; echo "select 'END|' || coalesce(($LOCKS_SQL), 'none');"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/1.out" 2> "$TMP/1.err"
rc=$?
if [ $rc -ne 0 ]; then
  bad "1: the file failed: $(tr '\n' ' ' < "$TMP/1.err" | cut -c1-300)"
elif [ "$(sed -n 's/^END|//p' "$TMP/1.out")" = "none" ]; then
  ok "1: at its end the file holds no lock on any table outside the catalogs"
else
  bad "1: the file holds: $(sed -n 's/^END|//p' "$TMP/1.out")"
fi

# ── 2. Never queues behind readers, writers or locks on other tables ─────
holders=()
hold() { # hold <label> <sql>
  local app="0521-lock-holder-$1"
  printf "set application_name = '%s';\nbegin;\n%s\nselect pg_sleep(4);\ncommit;\nselect 'HOLDER_DONE';\n" "$app" "$2" \
    | "${PSQL[@]}" > "$TMP/2-$1.out" 2>&1 &
  holders+=($!)
  wait_sleeping "$app" || bad "2 $1: the holder never reached pg_sleep"
}
hold reader "select count(*) from public.order_requests;"
hold writer "lock table public.order_requests in row exclusive mode;"
hold exclusive "lock table public.order_request_lines, public.organization_members, public.audit_logs, public.stock_movements in access exclusive mode;"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/2.m.out" 2> "$TMP/2.m.err"
rc=$?
t1="$(now_ms)"
if [ $rc -eq 0 ] && [ $((t1 - t0)) -lt 1500 ]; then
  ok "2: with a reader of and a ROW EXCLUSIVE on order_requests, and ACCESS EXCLUSIVE held on order_request_lines, organization_members, audit_logs and stock_movements, the file ran to the end in $((t1 - t0)) ms (rolled back)"
else
  bad "2: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/2.m.err" | cut -c1-300)"
fi
for p in "${holders[@]}"; do wait "$p"; done
for f in "$TMP"/2-*.out; do
  if grep -q 'HOLDER_DONE' "$f"; then ok "2: $(basename "$f" .out) finished"; else bad "2: $(basename "$f" .out) did not finish: $(tr '\n' ' ' < "$f" | cut -c1-200)"; fi
done

# ── 3. ACCESS EXCLUSIVE on order_requests: 55P03, nothing applied ────────
holders=()
hold orders-exclusive "lock table public.order_requests in access exclusive mode;"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "commit;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/3.m.out" 2> "$TMP/3.m.err"
rc=$?
t1="$(now_ms)"
if [ $rc -ne 0 ] && grep -q '55P03' "$TMP/3.m.err" && [ $((t1 - t0)) -lt 2500 ]; then
  ok "3: with ACCESS EXCLUSIVE held on order_requests, the file stopped with 55P03 after $((t1 - t0)) ms"
else
  bad "3: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3.m.err" | cut -c1-300)"
fi
for p in "${holders[@]}"; do wait "$p"; done
if grep -q 'HOLDER_DONE' "$TMP/2-orders-exclusive.out"; then ok "3: orders-exclusive finished"; else bad "3: the holder did not finish"; fi
if [ "$(q "$STATE_SQL")" = "$BEFORE" ]; then ok "3: nothing was applied"; else bad "3: the function changed after a 55P03"; fi

# ── 4. Nothing queues behind the file ────────────────────────────────────
{ echo "set application_name = '0521-migration';"; echo "begin;"; cat "$MIG"; echo "select pg_sleep(3);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/4.m.out" 2> "$TMP/4.m.err" &
mpid=$!
if wait_sleeping "0521-migration"; then
  t0="$(now_ms)"
  n="$(q "select count(*) from public.order_requests" 2> "$TMP/4.r.err")"
  rrc=$?
  w="$(q "begin; lock table public.order_requests, public.organization_members, public.audit_logs in access exclusive mode nowait; rollback; select 'locked'" 2> "$TMP/4.w.err")"
  wrc=$?
  t1="$(now_ms)"
  if [ $rrc -eq 0 ] && [ -n "$n" ] && [ $wrc -eq 0 ] && [ "$w" = "locked" ] && [ $((t1 - t0)) -lt 1000 ]; then
    ok "4: while the file's transaction was open with its changes made, a new reader read order_requests and a new session took ACCESS EXCLUSIVE NOWAIT on order_requests, organization_members and audit_logs, in $((t1 - t0)) ms"
  else
    bad "4: reader rc $rrc, locker rc $wrc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/4.r.err" | cut -c1-150) $(tr '\n' ' ' < "$TMP/4.w.err" | cut -c1-150)"
  fi
else
  bad "4: the file never reached its pause: $(tr '\n' ' ' < "$TMP/4.m.err" | cut -c1-300)"
fi
wait "$mpid"

# ── 5. Unchanged ─────────────────────────────────────────────────────────
AFTER="$(q "$STATE_SQL")"
if [ "$AFTER" = "$BEFORE" ]; then
  ok "5: the stack is unchanged (reopen_picking's body, comment and grants as before)"
else
  bad "5: the stack changed: $AFTER"
fi

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"; exit 1
