#!/usr/bin/env bash
#
# Lock footprint of migration 0528 (docket B85): one new table with a foreign
# key to public.organizations, an index on it, and three new functions,
# between a catalog-only preflight and post-check. The foreign key takes
# SHARE ROW EXCLUSIVE on organizations; the file's prelude takes that lock
# NOWAIT with retries, so the file never waits while holding anything.
#
#   1.  The whole file holds SHARE ROW EXCLUSIVE (and the weaker ACCESS
#       SHARE) on public.organizations, its own new table, and no lock on
#       any other table outside the catalogs.
#   2a. While another session holds ACCESS EXCLUSIVE on purchase_orders,
#       receipts, returns, order_requests and outbox_events, and a second one
#       is reading organizations, the file runs to the end at once: it never
#       queues behind them, and they finish too.
#   2b. Behind a writer that holds organizations for about half a second the
#       prelude retries and the file finishes.
#   2c. Behind a writer that holds organizations for 12 seconds the file
#       gives up with 55P03 after its 40 attempts and applies nothing.
#   3.  While the file's transaction is still open (its changes made, not yet
#       committed), a new reader of organizations and a new session asking
#       for ACCESS EXCLUSIVE NOWAIT on purchase_orders, receipts, returns,
#       order_requests and outbox_events go ahead at once.
#   4.  A second run is refused by the preflight (55000, hint mee_preflight).
#   5.  The stack is unchanged afterwards (every migration session rolls back).
#
# Needs the head before 0528 (no table public.missed_export_events). LOCAL
# stack only (docker container supabase_db_stockpilot unless CONTAINER names
# another). Exit status 0 = every check passed.
#
# Usage: bash scripts/db-concurrency/0528_migration_lock_footprint.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="$(find "$REPO/supabase/migrations" -name '0528_*.sql' 2>/dev/null | head -n 1)"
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

[ -n "$MIG" ] && [ -f "$MIG" ] || { echo "missing supabase/migrations/0528_*.sql"; exit 1; }
STATE_SQL="select coalesce(to_regclass('public.missed_export_events')::text, 'no table') || '|'
  || (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like '%missed_export_event%')"
BEFORE="$(q "$STATE_SQL")"
if [ "$BEFORE" != "no table|0" ]; then
  echo "needs the head before 0528 (supabase db reset --local --version <the migration before 0528>); state: $BEFORE"
  exit 1
fi
echo "file $(basename "$MIG"); local head $(q "select max(version) from supabase_migrations.schema_migrations")"

LOCKS_SQL="select string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode)
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')
   and c.relname <> 'missed_export_events'"

# ── 1. The locks the file ends with ──────────────────────────────────────
{ echo "begin;"; cat "$MIG"; echo "select 'END|' || coalesce(($LOCKS_SQL), 'none');"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/1.out" 2> "$TMP/1.err"
rc=$?
got="$(sed -n 's/^END|//p' "$TMP/1.out")"
if [ $rc -ne 0 ]; then
  bad "1: the file failed: $(tr '\n' ' ' < "$TMP/1.err" | cut -c1-300)"
elif [ "$got" = "public.organizations:AccessShareLock,public.organizations:ShareRowExclusiveLock" ]; then
  ok "1: besides its own new table, the whole file holds SHARE ROW EXCLUSIVE (and the weaker ACCESS SHARE) on public.organizations and no other table lock"
else
  bad "1: the file holds: $got"
fi

# ── 2. Behind other sessions ─────────────────────────────────────────────
holders=()
hold() { # hold <label> <seconds> <sql>
  local app="0528-lock-holder-$1"
  printf "set application_name = '%s';\nbegin;\n%s\nselect pg_sleep(%s);\ncommit;\nselect 'HOLDER_DONE';\n" "$app" "$3" "$2" \
    | "${PSQL[@]}" > "$TMP/2-$1.out" 2>&1 &
  holders+=($!)
  wait_sleeping "$app" || bad "2 $1: the holder never reached pg_sleep"
}
run_file() { # run_file <label>; sets rc and ms
  local t0 t1
  t0="$(now_ms)"
  { echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/$1.m.out" 2> "$TMP/$1.m.err"
  rc=$?
  t1="$(now_ms)"
  ms=$((t1 - t0))
}

hold reader 4 "select count(*) from public.organizations;"
hold exclusive 4 "lock table public.purchase_orders, public.receipts, public.returns, public.order_requests, public.outbox_events in access exclusive mode;"
run_file 2a
if [ $rc -eq 0 ] && [ "$ms" -lt 1500 ]; then
  ok "2a: with a reader of organizations and ACCESS EXCLUSIVE held on purchase_orders, receipts, returns, order_requests and outbox_events, the file ran to the end in $ms ms (rolled back)"
else
  bad "2a: rc $rc after $ms ms: $(tr '\n' ' ' < "$TMP/2a.m.err" | cut -c1-300)"
fi
for p in "${holders[@]}"; do wait "$p"; done
for f in "$TMP"/2-reader.out "$TMP"/2-exclusive.out; do
  if grep -q 'HOLDER_DONE' "$f"; then ok "2a: $(basename "$f" .out) finished"; else bad "2a: $(basename "$f" .out) did not finish: $(tr '\n' ' ' < "$f" | cut -c1-200)"; fi
done

holders=()
hold short 0.6 "lock table public.organizations in row exclusive mode;"
run_file 2b
if [ $rc -eq 0 ] && [ "$ms" -gt 300 ] && [ "$ms" -lt 3000 ]; then
  ok "2b: behind a writer holding organizations for 0.6 s the prelude retried and the file finished in $ms ms (rolled back)"
else
  bad "2b: rc $rc after $ms ms: $(tr '\n' ' ' < "$TMP/2b.m.err" | cut -c1-300)"
fi
for p in "${holders[@]}"; do wait "$p"; done

holders=()
hold long 12 "lock table public.organizations in row exclusive mode;"
run_file 2c
if [ $rc -ne 0 ] && grep -q '55P03' "$TMP/2c.m.err" && [ "$ms" -lt 9000 ]; then
  ok "2c: behind a writer holding organizations for 12 s the file gave up with 55P03 after $ms ms"
else
  bad "2c: rc $rc after $ms ms: $(tr '\n' ' ' < "$TMP/2c.m.err" | cut -c1-300)"
fi
if [ "$(q "$STATE_SQL")" = "$BEFORE" ]; then ok "2c: nothing was applied"; else bad "2c: something was applied"; fi
for p in "${holders[@]}"; do wait "$p"; done

# ── 3. Nothing but a writer of organizations queues behind the file ──────
{ echo "set application_name = '0528-migration';"; echo "begin;"; cat "$MIG"; echo "select pg_sleep(3);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/3.m.out" 2> "$TMP/3.m.err" &
mpid=$!
if wait_sleeping "0528-migration"; then
  t0="$(now_ms)"
  n="$(q "select count(*) from public.organizations" 2> "$TMP/3.r.err")"
  rrc=$?
  w="$(q "begin; lock table public.purchase_orders, public.receipts, public.returns, public.order_requests, public.outbox_events in access exclusive mode nowait; rollback; select 'locked'" 2> "$TMP/3.w.err")"
  wrc=$?
  t1="$(now_ms)"
  if [ $rrc -eq 0 ] && [ -n "$n" ] && [ $wrc -eq 0 ] && [ "$w" = "locked" ] && [ $((t1 - t0)) -lt 1000 ]; then
    ok "3: while the file's transaction was open with its changes made, a new reader read organizations and a new session took ACCESS EXCLUSIVE NOWAIT on purchase_orders, receipts, returns, order_requests and outbox_events, in $((t1 - t0)) ms"
  else
    bad "3: reader rc $rrc, locker rc $wrc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3.r.err" | cut -c1-150) $(tr '\n' ' ' < "$TMP/3.w.err" | cut -c1-150)"
  fi
else
  bad "3: the file never reached its pause: $(tr '\n' ' ' < "$TMP/3.m.err" | cut -c1-300)"
fi
wait "$mpid"

# ── 4. A second run is refused ───────────────────────────────────────────
{ echo "begin;"; cat "$MIG"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/4.out" 2> "$TMP/4.err"
rc=$?
if [ $rc -ne 0 ] && grep -q 'mee_preflight' "$TMP/4.err" && grep -q '55000' "$TMP/4.err"; then
  ok "4: a second run is refused by the preflight (55000, mee_preflight)"
else
  bad "4: rc $rc: $(tr '\n' ' ' < "$TMP/4.err" | cut -c1-300)"
fi

# ── 5. Unchanged ─────────────────────────────────────────────────────────
AFTER="$(q "$STATE_SQL")"
if [ "$AFTER" = "$BEFORE" ]; then
  ok "5: the stack is unchanged (no table, no function of this file)"
else
  bad "5: the stack changed: $AFTER"
fi

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"; exit 1
