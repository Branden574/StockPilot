#!/usr/bin/env bash
#
# Lock footprint of migration 0613 (this script finds the file by its name,
# *_order_and_return_actions_need_the_authenticator_code.sql, not by its
# number). The file runs a catalog preflight, restates eight PL/pgSQL functions
# (approve_order_request, approve_partial, complete_picking,
# complete_picking_with_racks, approve_return, receive_return,
# create_return_request, apply_level_delta) with a
# check added as the first statement, restates their grants, and runs a
# catalog post-check. What it locks:
#
#   - One table, public.order_requests, ACCESS SHARE: four bodies
#     (approve_order_request, approve_partial, complete_picking,
#     complete_picking_with_racks) declare
#     public.order_requests%rowtype, and CREATE OR REPLACE of a PL/pgSQL
#     function reads that table's row type when it checks the body. The
#     prelude takes this lock NOWAIT, retried up to 40 times, before the first
#     replace; nothing else opens a table (the preflight and the post-check
#     read catalogs only); a call already running finishes on the text it
#     started with.
#   - No object lock held to commit either (the owner and the grantees are
#     the roles the functions already have). A function whose row another open
#     transaction has changed and not committed makes the replace wait for
#     that transaction.
#
# Checked:
#
#   0.  The stack is at the state before the file (the eight bodies as 0499,
#       0394 and 0373 left them), and the file has no transaction control of
#       its own.
#   1.  Run as one transaction, rolled back: after its preflight the file
#       holds no table lock outside the catalogs; at its end exactly one,
#       public.order_requests in AccessShareLock; and its object locks are
#       exactly the expected set (none).
#   2.  It runs in under 250 ms.
#   3.  No other table at any point: with ACCESS EXCLUSIVE held by another
#       session on every table in public, ledger, auth and extensions that
#       postgres may lock except public.order_requests, the file runs to its
#       end under its lock_timeout. Check 1 reads only the locks still held
#       at the end; this is the check that sees a lock the file takes and
#       releases.
#   3b. The one table is retried, not waited for: with ACCESS EXCLUSIVE held
#       on public.order_requests for about 1.5 s, the file (rolled back)
#       ends normally after that time; held for 9 s, the file ends with
#       55P03 after its 40 attempts and applies nothing.
#   4.  The preflight refuses a second run: with the file applied earlier in
#       the same transaction, a second copy stops with 55000 (hint
#       authenticator_code_preflight) naming the eight functions; nothing is
#       kept.
#   5.  A file that fails applies nothing: while another open transaction
#       has changed complete_picking and not committed (the row of the function
#       is held), the file run as the push runs it waits in its CREATE OR
#       REPLACE and
#       ends with 55P03 at its lock_timeout; the eight bodies are unchanged.
#   6.  No session in checks 1-3 saw 55P03, 40001 or 40P01.
#
# Every migration session rolls back or fails; the stack is left as it was.
# Runs against a LOCAL stack only (CONTAINER names the database container,
# default the dev stack's supabase_db_stockpilot), at the state before the
# file. It plants no row. Exit status 0 = every check passed.
#
# Usage: CONTAINER=supabase_db_<project> bash scripts/db-concurrency/0613_migration_lock_footprint.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
# MIG may name a mutated copy of the file, to prove a check sees what it says.
MIG="${MIG:-}"
if [ -z "$MIG" ]; then
  for f in "$REPO"/supabase/migrations/*_order_and_return_actions_need_the_authenticator_code.sql; do [ -f "$f" ] && MIG="$f" && break; done
fi
TMP="$(mktemp -d)"

BEFORE_WANT='apply_level_delta=7fcd9e854bc09f27ce0b09dbbd05d852,approve_order_request=96e1b3bac997a88e9ac7e230d14f43af,approve_partial=155e9e7985033b6030248760261a6a9c,approve_return=edf25c49264c74d8597fa87d6260112b,complete_picking=5fa9ac1daa95f6d803287baf478c3f79,complete_picking_with_racks=e0c4f78444e5e07789b529574216826f,create_return_request=36596e93f472b0f831a6a43bb316a294,receive_return=c44f3942d4ae1028ed86e6ad305866d0'

FAILS=0
ok()   { printf 'ok     %s\n' "$*"; }
bad()  { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
check() { # check <label> <actual> <expected>
  if [ "$2" = "$3" ]; then ok "$1 ($2)"; else bad "$1: got '$2', want '$3'"; fi
}
below() { # below <label> <actual ms> <limit ms>
  if [ -n "$2" ] && [ "$2" -lt "$3" ]; then ok "$1 ($2 ms < $3 ms)"; else bad "$1: got '$2' ms, want under $3 ms"; fi
}
q() { "${PSQL[@]}" -c "$1"; }
wait_event() { # wait_event <application_name> <wait_event>
  local _
  for _ in $(seq 1 200); do
    if [ "$(q "select count(*) from pg_stat_activity where application_name = '$1' and wait_event = '$2'")" = "1" ]; then
      return 0
    fi
    sleep 0.05
  done
  return 1
}
waiting_on_lock() { q "select count(*) from pg_stat_activity where application_name = '$1' and wait_event_type = 'Lock'"; }
wait_locked() {
  local _
  for _ in $(seq 1 200); do
    [ "$(waiting_on_lock "$1")" = "1" ] && return 0
    sleep 0.05
  done
  return 1
}
now_ms() { python3 -c 'import time; print(int(time.time() * 1000))'; }

# A session that runs <sql> and sleeps, then rolls back.
hold() { # hold <application_name> <sql> <seconds> <out>
  "${PSQL[@]}" > "$4" 2>&1 <<SQL
set application_name to '$1';
set lock_timeout = '2s';
begin;
$2
select 'H=locked';
select pg_sleep($3);
rollback;
SQL
}

bodies_state() {
  q "select string_agg(p.proname || '=' || md5(p.prosrc), ',' order by p.proname) from pg_proc p
      where p.pronamespace = 'public'::regnamespace
        and p.proname in ('apply_level_delta', 'approve_order_request', 'approve_partial', 'approve_return', 'complete_picking', 'complete_picking_with_racks', 'create_return_request', 'receive_return')"
}

# shellcheck disable=SC2329 # called from the EXIT trap below
on_exit() {
  wait 2>/dev/null
  rm -rf "$TMP"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# ═══ 0. Preconditions ═════════════════════════════════════════════════════
[ -n "$MIG" ] && [ -f "$MIG" ] || { echo "missing supabase/migrations/*_order_and_return_actions_need_the_authenticator_code.sql"; exit 1; }
if [ "$(bodies_state)" != "$BEFORE_WANT" ]; then
  echo "needs the state before the file: the eight bodies as 0499, 0394 and 0373 left them; found $(bodies_state)"; exit 1
fi
if grep -qiE '^[[:space:]]*(begin|commit|rollback|start transaction)[[:space:]]*;' "$MIG"; then
  echo "the file has its own transaction control: this script wraps it in one"; exit 1
fi
PRE_END="$(awk '/^\$code_pre\$;$/ { print NR; exit }' "$MIG")"
[ -n "$PRE_END" ] || { echo "could not find the end of the preflight block (\$code_pre\$;) in the file"; exit 1; }
echo "local head $(q "select max(version) from supabase_migrations.schema_migrations"); file $(basename "$MIG")"

TABLES_SQL="select 'tables=' || coalesce(string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode), 'none')
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema');"
# Object locks that are not on a relation, a virtual transaction or the
# transaction itself: the functions and roles the file records.
OBJECTS_SQL="select 'objects=' || coalesce(string_agg(x, ',' order by x), 'none')
  from (select l.locktype || ':' || coalesce(l.classid::regclass::text, '-') || ':'
               || coalesce(case when l.classid = 'pg_proc'::regclass then l.objid::regprocedure::text
                                when l.classid = 'pg_authid'::regclass then l.objid::regrole::text
                                when l.classid = 'pg_namespace'::regclass then l.objid::regnamespace::text end,
                           l.objid::text, '-')
               || ':' || l.mode as x
          from pg_locks l
         where l.pid = pg_backend_pid() and l.granted
           and l.locktype not in ('relation', 'virtualxid', 'transactionid')) s;"
MS_SQL="select 'ms=' || round(extract(epoch from clock_timestamp() - now()) * 1000);"

# The file in one transaction, its locks read after the preflight and at the
# end, rolled back.
run_file() { # run_file <application_name> <out>
  { echo "set application_name to '$1';"; echo "begin;"
    head -n "$PRE_END" "$MIG"
    echo "${TABLES_SQL/tables=/pre_tables=}"
    tail -n +"$((PRE_END + 1))" "$MIG"
    echo "$TABLES_SQL"; echo "$OBJECTS_SQL"; echo "$MS_SQL"; echo "rollback;"; } \
    | "${PSQL[@]}" -v VERBOSITY=verbose > "$2" 2>&1
}

# The file as the push runs it: one transaction, committed if it reaches its
# end (the CLI sends each migration file as one implicitly transactional
# batch). Used only where the file is expected to fail.
push_file() { # push_file <application_name> <out>
  { echo "set application_name to '$1';"; echo "begin;"; cat "$MIG"; echo "commit;"; } \
    | "${PSQL[@]}" -v VERBOSITY=verbose > "$2" 2>&1
}

# ═══ 1 and 2. The file alone ══════════════════════════════════════════════
echo "== 1-2. the file in one transaction, rolled back"
if run_file 0613-fp-alone "$TMP/alone.out"; then ok "1: the file ran"; else bad "1: the file failed: $(cat "$TMP/alone.out")"; fi
check "1: after the preflight, no table lock outside the catalogs" "$(grep '^pre_tables=' "$TMP/alone.out")" "pre_tables=none"
check "1: at the end, exactly the one table lock (ACCESS SHARE on public.order_requests)" "$(grep '^tables=' "$TMP/alone.out")" "tables=public.order_requests:AccessShareLock"
check "1: no object lock either at the end (no role, schema or function lock held to commit)" "$(grep '^objects=' "$TMP/alone.out")" "objects=none"
below "2: the file runs fast" "$(grep '^ms=' "$TMP/alone.out" | cut -d= -f2)" 250
check "2: rolled back: the eight bodies as before" "$(bodies_state)" "$BEFORE_WANT"

# ═══ 3. No table at any point ═════════════════════════════════════════════
echo "== 3. ACCESS EXCLUSIVE held on every table in public, ledger, auth and extensions that postgres may lock, but public.order_requests: the file, rolled back"
# LOCK ... ACCESS EXCLUSIVE needs UPDATE, DELETE, TRUNCATE or MAINTAIN on the table.
IN_SCHEMAS="c.relkind in ('r', 'p') and n.nspname in ('public', 'ledger', 'auth', 'extensions')"
# The one table the file locks, in ACCESS SHARE, with its own retry prelude (check 3b).
NOT_THE_ONE="not (n.nspname = 'public' and c.relname = 'order_requests')"
LOCKABLE="(has_table_privilege(c.oid, 'UPDATE') or has_table_privilege(c.oid, 'DELETE')
           or has_table_privilege(c.oid, 'TRUNCATE') or has_table_privilege(c.oid, 'MAINTAIN'))"
ALL="$(q "select string_agg(format('%I.%I', n.nspname, c.relname), ', ' order by n.nspname, c.relname)
            from pg_class c join pg_namespace n on n.oid = c.relnamespace where $IN_SCHEMAS and $LOCKABLE and $NOT_THE_ONE")"
NALL="$(q "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where $IN_SCHEMAS and $LOCKABLE and $NOT_THE_ONE")"
check "3: the only table there postgres may not lock is the auth server's own" \
  "$(q "select coalesce(string_agg(n.nspname || '.' || c.relname, ','), 'none')
          from pg_class c join pg_namespace n on n.oid = c.relnamespace where $IN_SCHEMAS and not $LOCKABLE")" "auth.schema_migrations"
hold 0613-fp-all-holder "lock table $ALL in access exclusive mode;" 3 "$TMP/all-holder.out" &
PH=$!
if wait_event 0613-fp-all-holder PgSleep; then
  ok "3: another session holds ACCESS EXCLUSIVE on $NALL tables (every one but public.order_requests)"
else
  bad "3: the holder never got its locks: $(cat "$TMP/all-holder.out")"
fi
if run_file 0613-fp-all "$TMP/all.out"; then ok "3: the file ran to its end"; else bad "3: the file failed: $(cat "$TMP/all.out")"; fi
below "3: under its lock_timeout" "$(grep '^ms=' "$TMP/all.out" | cut -d= -f2)" 900
check "3: the holder still held them when the file finished" "$(q "select count(*) from pg_stat_activity where application_name = '0613-fp-all-holder' and wait_event = 'PgSleep'")" "1"
wait "$PH"

# ═══ 3b. The one table: retried, not waited for ═══════════════════════════
echo "== 3b. ACCESS EXCLUSIVE held on public.order_requests: the file retries, then runs (1.5 s) or gives up (9 s)"
hold 0613-fp-one-holder "lock table only public.order_requests in access exclusive mode;" 1.5 "$TMP/one-holder.out" &
PH=$!
wait_event 0613-fp-one-holder PgSleep || bad "3b: the holder never got its lock: $(cat "$TMP/one-holder.out")"
T0="$(now_ms)"
if run_file 0613-fp-one "$TMP/one.out"; then ok "3b: the file ran to its end once the table was free"; else bad "3b: the file failed: $(cat "$TMP/one.out")"; fi
T1="$(now_ms)"
wait "$PH"
below "3b: it waited for the holder, in retries (not under 900 ms)" "$(( 100000 - (T1 - T0) ))" 99100
below "3b: and ended well before 40 attempts ran out" "$(( T1 - T0 ))" 6000
hold 0613-fp-long-holder "lock table only public.order_requests in access exclusive mode;" 9 "$TMP/long-holder.out" &
PH=$!
wait_event 0613-fp-long-holder PgSleep || bad "3b: the long holder never got its lock: $(cat "$TMP/long-holder.out")"
T0="$(now_ms)"
push_file 0613-fp-long "$TMP/long.x55"
T1="$(now_ms)"
wait "$PH"
check "3b: held for 9 s the file ends with 55P03 (one)" "$(grep -c 'ERROR:  55P03' "$TMP/long.x55")" "1"
below "3b: after about 40 attempts (over 1.5 s, under 8 s)" "$(( (T1 - T0) > 1500 && (T1 - T0) < 8000 ? 0 : 1 ))" 1
check "3b: nothing kept (the eight bodies as before)" "$(bodies_state)" "$BEFORE_WANT"

# ═══ 4. The preflight refuses a second run ════════════════════════════════
echo "== 4. a second run stops the file before it changes anything"
{ echo "begin;"; cat "$MIG"; cat "$MIG"; echo "select 'DONE';"; echo "rollback;"; } \
  | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/second.x55" 2>&1
if grep -q 'ERROR:  55000' "$TMP/second.x55" && grep -q 'HINT:  authenticator_code_preflight' "$TMP/second.x55" \
   && grep -qF 'public.apply_level_delta(' "$TMP/second.x55" && grep -qF 'public.approve_order_request(' "$TMP/second.x55" && grep -qF 'public.approve_partial(' "$TMP/second.x55" && grep -qF 'public.approve_return(' "$TMP/second.x55" && grep -qF 'public.complete_picking(' "$TMP/second.x55" && grep -qF 'public.complete_picking_with_racks(' "$TMP/second.x55" && grep -qF 'public.create_return_request(' "$TMP/second.x55" && grep -qF 'public.receive_return(' "$TMP/second.x55" && grep -qF 'drifted' "$TMP/second.x55" \
   && ! grep -q '^DONE$' "$TMP/second.x55"; then
  ok "4: 55000 authenticator_code_preflight naming the eight functions as drifted"
else
  bad "4: $(grep -E 'ERROR|HINT' "$TMP/second.x55" | head -3 | tr '\n' ' ')"
fi
check "4: nothing kept" "$(bodies_state)" "$BEFORE_WANT"

# ═══ 5. A file that fails applies nothing ═════════════════════════════════
echo "== 5. another open transaction has changed complete_picking and not committed: the file, run as the push runs it"
hold 0613-fp-fn-holder "alter function public.complete_picking(uuid) cost 101;" 4 "$TMP/fn-holder.log" &
PH=$!
wait_event 0613-fp-fn-holder PgSleep || bad "5: the holder never reached its pg_sleep: $(cat "$TMP/fn-holder.log")"
# Timed inside the database (T0 and T1 are server clock readings around the
# file), so the time of the docker call does not count.
{ echo "set application_name to '0613-fp-fn-file';"; echo "select 'T0|' || (extract(epoch from clock_timestamp()) * 1000)::bigint;"
  echo "begin;"; cat "$MIG"; echo "commit;"
  echo "rollback;"; echo "select 'T1|' || (extract(epoch from clock_timestamp()) * 1000)::bigint;"; } \
  | docker exec -i "$CONTAINER" psql -U postgres -X -q -At -v ON_ERROR_STOP=0 -v VERBOSITY=verbose > "$TMP/fn-file.x55" 2>&1
wait "$PH"
check "5: the file's statement waited and ended with 55P03 (one)" "$(grep -c 'ERROR:  55P03' "$TMP/fn-file.x55")" "1"
below "5: it gives up at its lock_timeout" "$(( $(sed -n 's/^T1|//p' "$TMP/fn-file.x55") - $(sed -n 's/^T0|//p' "$TMP/fn-file.x55") ))" 2000
check "5: nothing kept (the eight bodies as before)" "$(bodies_state)" "$BEFORE_WANT"

# ═══ 6. Never a lock timeout or a retryable error ═════════════════════════
echo "== 6. no session in checks 1-3 saw 55P03, 40001 or 40P01"
check "6: none in any session's output" "$(cat "$TMP/alone.out" "$TMP/all.out" "$TMP/all-holder.out" "$TMP/one.out" | grep -cE '55P03|40001|40P01|lock timeout|could not serialize|deadlock detected')" "0"

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; else echo "$FAILS CHECK(S) FAILED"; fi
exit "$FAILS"
