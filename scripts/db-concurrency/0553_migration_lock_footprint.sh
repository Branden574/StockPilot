#!/usr/bin/env bash
#
# Lock footprint of migration 0553 (retry key retention) and of the purge it
# adds. The file creates two functions and checks the table's catalog entries;
# it deletes nothing and takes no table lock. The scheduled call
# (public.purge_retry_keys) deletes old rows of public.idempotency_keys in
# batches of 5,000. This proves:
#
#   1.  The whole file holds no table lock at its end, and applies over old
#       rows without changing one (row count and a digest of the rows).
#   2.  ACCESS EXCLUSIVE held on public.idempotency_keys by another session
#       does not make the file wait: it runs to the end at once.
#   3.  A purge call takes ROW EXCLUSIVE (its deletes) and ROW SHARE (its row
#       locks) on public.idempotency_keys and no other table lock.
#   4.  While a purge call is open (its deletes made, not committed), a new
#       key insert (a different row) and a read of the table finish at once.
#   5.  A row another transaction holds (SELECT FOR UPDATE) is skipped: the
#       call returns at once, removes the other old rows, leaves the held row.
#       Control: with SKIP LOCKED taken out of the function, the same check
#       fails.
#   6.  With ACCESS EXCLUSIVE held on the table, the call gives up after its
#       2 s lock wait with 55P03 and removes nothing.
#   7.  The first run is bounded: on 200,000 old rows each call removes
#       exactly 5,000 and the calls' times are printed; 50 single key
#       inserts run while four calls loop, the slowest is under 1000 ms and
#       none fails.
#   8.  The stack is as it was (the fixture rows are removed, the two
#       functions are dropped again so the file can be applied again).
#
# Needs the head before 0553 (neither function present). LOCAL stack only
# (CONTAINER=<db container of a local stack>). Exit status 0 = all passed.
#
# Usage: CONTAINER=supabase_db_sp-sec-s105 bash scripts/db-concurrency/0553_migration_lock_footprint.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
PSQL0=(docker exec -i "$CONTAINER" psql -U postgres -X -q -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="$(find "$REPO/supabase/migrations" -name '0553_*.sql' 2> /dev/null | head -n 1)"
TMP="$(mktemp -d)"
ORG='05530000-0000-4000-8000-0000000fffa0'

FAILS=0
ok()  { printf 'ok     %s\n' "$*"; }
bad() { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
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
fixture_off() {
  q "delete from public.idempotency_keys where organization_id = '$ORG';
     delete from public.organizations where id = '$ORG'" > /dev/null 2>&1
}
drop_functions() {
  q "drop function if exists public.purge_retry_keys(); drop function if exists public._retry_key_floors()" > /dev/null 2>&1
}
# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() { wait 2> /dev/null; fixture_off; drop_functions; rm -rf "$TMP"; }
trap cleanup EXIT

[ -n "$MIG" ] && [ -f "$MIG" ] || { echo "missing supabase/migrations/0553_*.sql"; exit 1; }
if [ "$(q "select (to_regprocedure('public.purge_retry_keys()') is not null)::text")" != "false" ]; then
  echo "needs the head before 0553 (neither function present)"; exit 1
fi
echo "file $(basename "$MIG"); local head $(q "select max(version) from supabase_migrations.schema_migrations")"

fixture_off
q "insert into public.organizations (id, name, slug) values ('$ORG', 'Footprint Org 0553', 'footprint-org-0553')" > /dev/null || { echo "fixture failed"; exit 1; }
seed_old() { # seed_old <n> : n receipt rows 3000 days old
  q "insert into public.idempotency_keys (organization_id, scope, key, request_hash, status, created_at, updated_at)
     select '$ORG', 'receipt', 'fp-' || g, 'h', 'completed', now() - interval '3000 days', now() - interval '3000 days' from generate_series(1, $1) g" > /dev/null
}
LOCKS_SQL="select coalesce(string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode), 'none')
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"
DIGEST_SQL="select count(*) || '/' || coalesce(md5(string_agg(t::text, '|' order by t.id)), 'none') from public.idempotency_keys t"

# 1. The footprint of the file, applied over old rows.
seed_old 20
BEFORE="$(q "$DIGEST_SQL")"
{ echo "begin;"; cat "$MIG"; echo "select 'END|' || ($LOCKS_SQL);"; echo "select 'ROWS|' || ($DIGEST_SQL);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/1.out" 2> "$TMP/1.err"
if [ $? -ne 0 ]; then
  bad "1: the file failed: $(tr '\n' ' ' < "$TMP/1.err" | cut -c1-300)"
else
  l="$(sed -n 's/^END|//p' "$TMP/1.out")"; r="$(sed -n 's/^ROWS|//p' "$TMP/1.out")"
  if [ "$l" = "none" ] && [ "$r" = "$BEFORE" ]; then
    ok "1: the whole file holds no table lock at its end and left the old rows exactly as they were ($BEFORE)"
  else
    bad "1: locks '$l'; rows '$r' (before '$BEFORE')"
  fi
fi
fixture_off

# 2. ACCESS EXCLUSIVE held by another session.
printf "set application_name = '0553-holder';\nbegin;\nlock table public.idempotency_keys in access exclusive mode;\nselect pg_sleep(6);\nrollback;\n" \
  | "${PSQL[@]}" > "$TMP/2h.out" 2>&1 &
holder=$!
wait_sleeping 0553-holder || bad "2: the holder never reached pg_sleep"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" > "$TMP/2.out" 2> "$TMP/2.err"
rc=$?; t1="$(now_ms)"
kill -0 "$holder" 2> /dev/null && ok "2: the holder was still holding ACCESS EXCLUSIVE when the file finished"
[ $rc -eq 0 ] && [ $((t1 - t0)) -lt 3000 ] && ok "2: the file ran to the end in $((t1 - t0)) ms with ACCESS EXCLUSIVE held on idempotency_keys" \
  || bad "2: rc $rc, $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/2.err" | cut -c1-200)"
wait "$holder" 2> /dev/null

q "insert into public.organizations (id, name, slug) values ('$ORG', 'Footprint Org 0553', 'footprint-org-0553')" > /dev/null
# From here the file is applied for real (the exit trap drops the two functions again).
"${PSQL[@]}" < "$MIG" > "$TMP/apply.out" 2>&1 || { echo "apply failed: $(cat "$TMP/apply.out")"; exit 1; }

# 3. The call's own locks.
seed_old 30
{ echo "begin;"; echo "select (public.purge_retry_keys())::text;"; echo "select 'END|' || ($LOCKS_SQL);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/3.out" 2> "$TMP/3.err"
if [ "$(sed -n 's/^END|//p' "$TMP/3.out")" = "public.idempotency_keys:RowExclusiveLock,public.idempotency_keys:RowShareLock" ]; then
  ok "3: a purge call holds ROW EXCLUSIVE and ROW SHARE (its row locks) on public.idempotency_keys and no other table lock ($(sed -n 1p "$TMP/3.out"))"
else
  bad "3: the call holds: $(sed -n 's/^END|//p' "$TMP/3.out") $(tr '\n' ' ' < "$TMP/3.err" | cut -c1-200)"
fi

# 4. A purge call that is open does not block an insert or a read.
printf "set application_name = '0553-purger';\nbegin;\nselect public.purge_retry_keys();\nselect pg_sleep(3);\ncommit;\n" \
  | "${PSQL[@]}" > "$TMP/4h.out" 2>&1 &
holder=$!
wait_sleeping 0553-purger || bad "4: the purger never reached pg_sleep"
t0="$(now_ms)"
q "insert into public.idempotency_keys (organization_id, scope, key, request_hash, status) values ('$ORG', 'receipt', 'fresh-1', 'h', 'completed');
   select count(*) from public.idempotency_keys where organization_id = '$ORG'" > "$TMP/4.out" 2> "$TMP/4.err"
rc=$?; t1="$(now_ms)"
[ $rc -eq 0 ] && [ $((t1 - t0)) -lt 1000 ] && ok "4: an insert and a read finished in $((t1 - t0)) ms while a purge call was open" \
  || bad "4: rc $rc, $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/4.err" | cut -c1-200)"
wait "$holder" 2> /dev/null
fixture_off

# 5. A held row is skipped. check_skip prints PASS/FAIL for the current function.
check_skip() {
  fixture_off
  q "insert into public.organizations (id, name, slug) values ('$ORG', 'Footprint Org 0553', 'footprint-org-0553')" > /dev/null
  seed_old 50
  local held
  held="$(q "select id from public.idempotency_keys where organization_id = '$ORG' order by key limit 1")"
  printf "set application_name = '0553-rowholder';\nbegin;\nselect 1 from public.idempotency_keys where id = '%s' for update;\nselect pg_sleep(5);\nrollback;\n" "$held" \
    | "${PSQL[@]}" > "$TMP/5h.out" 2>&1 &
  local h=$!
  wait_sleeping 0553-rowholder || { echo "FAIL holder"; return; }
  local t0 t1 out left
  t0="$(now_ms)"
  out="$("${PSQL0[@]}" -c "select public.purge_retry_keys()::text" 2>&1)"
  t1="$(now_ms)"
  left="$(q "select count(*) from public.idempotency_keys where organization_id = '$ORG' and id = '$held'")"
  wait "$h" 2> /dev/null
  if [ $((t1 - t0)) -lt 1500 ] && [ "$left" = "1" ] && [ "$(q "select count(*) from public.idempotency_keys where organization_id = '$ORG'")" = "1" ]; then
    echo "PASS $((t1 - t0)) ms: $out"
  else
    echo "FAIL $((t1 - t0)) ms: held row left=$left: $(echo "$out" | tr '\n' ' ' | cut -c1-160)"
  fi
}
res="$(check_skip)"
case "$res" in PASS*) ok "5: a row held FOR UPDATE by another transaction is skipped, the other 49 old rows removed (${res#PASS })" ;; *) bad "5: $res" ;; esac
# Control: the same function without SKIP LOCKED must fail the same check.
python3 - "$MIG" "$TMP" << 'PY'
import re, sys
s = open(sys.argv[1]).read()
i = s.index("create function public.purge_retry_keys()")
j = s.index("revoke all on function public.purge_retry_keys()")
f = s[i:j]
open(sys.argv[2] + "/orig_fn.sql", "w").write(f.replace("create function", "create or replace function", 1))
open(sys.argv[2] + "/mut_fn.sql", "w").write(f.replace("create function", "create or replace function", 1).replace(" skip locked", ""))
open(sys.argv[2] + "/mut2_fn.sql", "w").write(f.replace("create function", "create or replace function", 1).replace("       for update of k skip locked", ""))
PY
"${PSQL[@]}" < "$TMP/mut_fn.sql" > /dev/null 2>&1
res="$(check_skip)"
"${PSQL[@]}" < "$TMP/orig_fn.sql" > /dev/null 2>&1
case "$res" in FAIL*) ok "5 control: with SKIP LOCKED taken out the same check fails (${res})" ;; *) bad "5 control: the check passed without SKIP LOCKED: $res" ;; esac
"${PSQL[@]}" < "$TMP/mut2_fn.sql" > /dev/null 2>&1
res="$(check_skip)"
"${PSQL[@]}" < "$TMP/orig_fn.sql" > /dev/null 2>&1
case "$res" in FAIL*) ok "5 control 2: with the row lock (FOR UPDATE SKIP LOCKED) taken out the same check fails (${res})" ;; *) bad "5 control 2: the check passed without the row lock: $res" ;; esac
fixture_off
q "insert into public.organizations (id, name, slug) values ('$ORG', 'Footprint Org 0553', 'footprint-org-0553')" > /dev/null

# 6. The 2 s lock wait.
seed_old 20
printf "set application_name = '0553-holder';\nbegin;\nlock table public.idempotency_keys in access exclusive mode;\nselect pg_sleep(6);\nrollback;\n" \
  | "${PSQL[@]}" > "$TMP/6h.out" 2>&1 &
holder=$!
wait_sleeping 0553-holder || bad "6: the holder never reached pg_sleep"
t0="$(now_ms)"
"${PSQL0[@]}" -c "select public.purge_retry_keys()::text" > "$TMP/6.out" 2>&1
t1="$(now_ms)"
wait "$holder" 2> /dev/null
n="$(q "select count(*) from public.idempotency_keys where organization_id = '$ORG'")"
if grep -q "55P03\|lock timeout" "$TMP/6.out" && [ $((t1 - t0)) -ge 1800 ] && [ $((t1 - t0)) -lt 3500 ] && [ "$n" = "20" ]; then
  ok "6: with ACCESS EXCLUSIVE held the call gave up after $((t1 - t0)) ms (lock timeout, 55P03) and removed nothing (20 rows kept)"
else
  bad "6: $((t1 - t0)) ms, rows $n: $(tr '\n' ' ' < "$TMP/6.out" | cut -c1-200)"
fi
fixture_off
q "insert into public.organizations (id, name, slug) values ('$ORG', 'Footprint Org 0553', 'footprint-org-0553')" > /dev/null

# 7. The bounded first run on 200,000 old rows.
seed_old 200000
q "analyze public.idempotency_keys" > /dev/null
( for i in $(seq 1 50); do
    a="$(now_ms)"
    q "insert into public.idempotency_keys (organization_id, scope, key, request_hash, status) values ('$ORG', 'receipt', 'live-$i', 'h', 'completed')" > /dev/null 2>> "$TMP/7.errs" || echo "insertfail" >> "$TMP/7.errs"
    b="$(now_ms)"; echo $((b - a)) >> "$TMP/7.ins"
    sleep 0.05
  done ) &
inserter=$!
times=(); cnts=()
for i in 1 2 3 4; do
  a="$(now_ms)"
  c="$(q "select public.purge_retry_keys() ->> 'deleted'")"
  b="$(now_ms)"; times+=($((b - a))); cnts+=("$c")
done
wait "$inserter" 2> /dev/null
slow="$(sort -n "$TMP/7.ins" | tail -1)"
left="$(q "select count(*) from public.idempotency_keys where organization_id = '$ORG' and key like 'fp-%'")"
if [ "${cnts[*]}" = "5000 5000 5000 5000" ] && [ "$left" = "180000" ] && [ ! -s "$TMP/7.errs" ] && [ "$slow" -lt 1000 ]; then
  ok "7: on 200,000 old rows four calls removed 5,000 each (${times[*]} ms), 180,000 remain; 50 inserts during them: slowest $slow ms, none failed"
else
  bad "7: removed (${cnts[*]}), left $left, call times (${times[*]}) ms, slowest insert $slow ms, errors: $(cat "$TMP/7.errs" 2> /dev/null | head -2 | tr '\n' ' ')"
fi
fixture_off

# 8. The stack is as it was (the trap drops the functions).
if [ "$(q "select count(*) from public.idempotency_keys where organization_id = '$ORG'")" = "0" ]; then ok "8: the fixture rows are gone"; else bad "8: fixture rows remain"; fi

echo
if [ "$FAILS" -eq 0 ]; then echo "all checks passed"; else echo "$FAILS check(s) failed"; exit 1; fi
