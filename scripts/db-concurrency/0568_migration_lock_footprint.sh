#!/usr/bin/env bash
#
# Lock footprint of the customer_users write-privilege migration (0568: INSERT
# and UPDATE on public.customer_users are revoked from anon and authenticated).
# The push runs the whole file as one batch, so every table lock a statement
# takes is held until the file commits. The file's statements: a catalog-only
# preflight, a REVOKE, and a catalog-only post-check. GRANT and REVOKE name the
# table without locking it. This proves:
#
#   1.  The whole file holds NO table lock in public, auth, storage or realtime
#       (the file's transaction is read from pg_locks before its rollback).
#   2.  The file takes a few milliseconds from start to end (under 250 ms).
#   3.  A writer holding customer_users open (a row lock, in a transaction for
#       2 s) does not make the file wait: it runs to the end at once.
#   4.  ACCESS EXCLUSIVE held on customer_users by another session does not make
#       the file wait either (it names the table, it does not lock it).
#   5.  Writers of customer_users that arrive while the file runs wait only
#       briefly: 200 single-statement updates (each its own transaction) run
#       while the file is applied (and rolled back) 5 times; the slowest is
#       under 1000 ms, none fails.
#   6.  While the file's transaction is open with its changes made, a reader of
#       customer_users reads at once, and a session taking ACCESS EXCLUSIVE
#       NOWAIT on organizations, customers, inventory_items, auth.users and
#       storage.objects is not blocked by the file.
#   7.  The stack is unchanged afterwards (every migration session rolls back).
#
# The migration sessions ALWAYS roll back. Needs the head before the file
# (anon and authenticated still hold INSERT and UPDATE). LOCAL stack only
# (docker container supabase_db_stockpilot by default; CONTAINER=<name> for
# another local stack). Exit status 0 = every check passed.
#
# Usage: CONTAINER=supabase_db_<project id> bash scripts/db-concurrency/<this file>

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="$(find "$REPO/supabase/migrations" -name '*_portal_user_rows_are_written_by_the_server.sql' 2> /dev/null | head -n 1)"
TMP="$(mktemp -d)"

ORG='a8400000-0000-4000-8000-0000000fffa0'
CUST='a8400000-0000-4000-8000-0000000fffa1'
USR='a8400000-0000-4000-8000-0000000fffa2'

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
  q "delete from auth.users where id = '$USR';
     delete from public.organizations where id = '$ORG'" > /dev/null 2>&1
}
# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() { wait 2> /dev/null; fixture_off; rm -rf "$TMP"; }
trap cleanup EXIT

[ -n "$MIG" ] && [ -f "$MIG" ] || { echo "missing supabase/migrations/*_portal_user_rows_are_written_by_the_server.sql"; exit 1; }
STATE_SQL="select has_table_privilege('anon', 'public.customer_users', 'INSERT')::text || ':' || has_table_privilege('anon', 'public.customer_users', 'UPDATE')::text
  || ':' || has_table_privilege('authenticated', 'public.customer_users', 'INSERT')::text || ':' || has_table_privilege('authenticated', 'public.customer_users', 'UPDATE')::text"
BEFORE="$(q "$STATE_SQL")"
[ "$BEFORE" = "true:true:true:true" ] || { echo "needs the head before the file (supabase db reset --local --version 0559); state: $BEFORE"; exit 1; }
echo "file $(basename "$MIG"); local head $(q "select max(version) from supabase_migrations.schema_migrations")"

fixture_off
q "insert into auth.users (id, email, raw_user_meta_data) values ('$USR', 'footprint-writes@test.local', '{}'::jsonb);
   insert into public.organizations (id, name, slug) values ('$ORG', 'Footprint Org Writes', 'footprint-org-writes');
   insert into public.customers (id, organization_id, name) values ('$CUST', '$ORG', 'Footprint Customer');
   insert into public.customer_users (customer_id, user_id, email) values ('$CUST', '$USR', 'footprint-writes@test.local')" > /dev/null || { echo "fixture failed"; exit 1; }
MV="update public.customer_users set email = email where customer_id = '$CUST' and user_id = '$USR'"

LOCKS_SQL="select coalesce(string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode), 'none')
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname in ('public', 'auth', 'storage', 'realtime') and c.relkind in ('r', 'p')"

# ── 1 and 2. The footprint, and how long the file takes ──────────────────
{ echo "begin;"; cat "$MIG"; echo "select 'END|' || ($LOCKS_SQL);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/1.out" 2> "$TMP/1.err"
rc=$?
if [ $rc -ne 0 ]; then
  bad "1: the file failed: $(tr '\n' ' ' < "$TMP/1.err" | cut -c1-300)"
elif [ "$(sed -n 's/^END|//p' "$TMP/1.out")" = "none" ]; then
  ok "1: the whole file holds no table lock in public, auth, storage or realtime"
else
  bad "1: the file holds: $(sed -n 's/^END|//p' "$TMP/1.out")"
fi
{ echo "begin;"; echo "select set_config('writes.t0', clock_timestamp()::text, true);"; cat "$MIG"
  echo "select 'HOLD|' || round(extract(epoch from clock_timestamp() - current_setting('writes.t0')::timestamptz) * 1000)::int;"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/2.out" 2> "$TMP/2.err"
hold="$(sed -n 's/^HOLD|//p' "$TMP/2.out")"
if [ -n "$hold" ] && [ "$hold" -lt 250 ]; then ok "2: the file takes $hold ms from start to end"; else bad "2: took '$hold' ms: $(tr '\n' ' ' < "$TMP/2.err" | cut -c1-200)"; fi

# ── 3. A writer holding a row lock does not make the file wait ───────────
app="writes-writer"
printf "set application_name = '%s';\nbegin;\n%s;\nselect pg_sleep(2);\ncommit;\nselect 'HOLDER_DONE';\n" "$app" "$MV" | "${PSQL[@]}" > "$TMP/3.h.out" 2>&1 &
hpid=$!
wait_sleeping "$app" || bad "3: the writer never reached pg_sleep"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" > "$TMP/3.out" 2> "$TMP/3.err"; rc=$?
t1="$(now_ms)"
wait "$hpid"
if [ $rc -eq 0 ] && [ $((t1 - t0)) -lt 1000 ]; then ok "3: with a writer holding customer_users open, the file ran to the end in $((t1 - t0)) ms"; else bad "3: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3.err" | cut -c1-300)"; fi

# ── 4. ACCESS EXCLUSIVE on customer_users does not make the file wait ────
app="writes-exclusive"
printf "set application_name = '%s';\nbegin;\nlock table public.customer_users in access exclusive mode;\nselect pg_sleep(2);\ncommit;\nselect 'HOLDER_DONE';\n" "$app" | "${PSQL[@]}" > "$TMP/4.h.out" 2>&1 &
hpid=$!
wait_sleeping "$app" || bad "4: the holder never reached pg_sleep"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" > "$TMP/4.out" 2> "$TMP/4.err"; rc=$?
t1="$(now_ms)"
wait "$hpid"
if [ $rc -eq 0 ] && [ $((t1 - t0)) -lt 1000 ]; then ok "4: with ACCESS EXCLUSIVE held on customer_users, the file ran to the end in $((t1 - t0)) ms"; else bad "4: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/4.err" | cut -c1-300)"; fi

# ── 5. Writers wait only briefly while the file runs ─────────────────────
{ echo "\\timing on"; for _ in $(seq 1 200); do echo "$MV;"; done; } > "$TMP/5.w.sql"
( "${PSQL[@]}" < "$TMP/5.w.sql" > "$TMP/5.w.out" 2> "$TMP/5.w.err" ) &
wpid=$!
for _ in 1 2 3 4 5; do
  { echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" > /dev/null 2>> "$TMP/5.m.err" || echo "migration attempt failed" >> "$TMP/5.m.err"
done
wait "$wpid"; wrc=$?
max="$(sed -n 's/^Time: \([0-9.]*\) ms.*/\1/p' "$TMP/5.w.out" | sort -n | tail -n 1)"
cnt="$(sed -n 's/^Time: .*/x/p' "$TMP/5.w.out" | wc -l | tr -d ' ')"
if [ "$wrc" -eq 0 ] && [ "$cnt" = "200" ] && ! [ -s "$TMP/5.m.err" ] && python3 -c "import sys; sys.exit(0 if float('${max:-99999}') < 1000 else 1)"; then
  ok "5: 200 updates ran while the file was applied 5 times: none failed, the slowest took ${max} ms"
else
  bad "5: writer rc $wrc, $cnt timed, slowest '${max}' ms, errors: $(tr '\n' ' ' < "$TMP/5.m.err" | cut -c1-200)"
fi

# ── 6. Nothing queues behind the file ────────────────────────────────────
{ echo "set application_name = 'writes-open';"; echo "begin;"; cat "$MIG"; echo "select pg_sleep(3);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/6.m.out" 2> "$TMP/6.m.err" &
mpid=$!
if wait_sleeping "writes-open"; then
  t0="$(now_ms)"
  n="$(q "select count(*) from public.customer_users" 2> "$TMP/6.r.err")"; rrc=$?
  w="$(q "begin; lock table public.organizations, public.customers, public.inventory_items, auth.users, storage.objects in access exclusive mode nowait; rollback; select 'locked'" 2> "$TMP/6.w.err")"; wrc=$?
  t1="$(now_ms)"
  if [ $rrc -eq 0 ] && [ -n "$n" ] && [ $wrc -eq 0 ] && [ "$w" = "locked" ] && [ $((t1 - t0)) -lt 1000 ]; then
    ok "6: while the file's transaction was open with its changes made, a reader read customer_users and a session took ACCESS EXCLUSIVE NOWAIT on organizations, customers, inventory_items, auth.users and storage.objects, in $((t1 - t0)) ms"
  else
    bad "6: reader rc $rrc, locker rc $wrc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/6.w.err" | cut -c1-200)"
  fi
else
  bad "6: the file never reached its pause: $(tr '\n' ' ' < "$TMP/6.m.err" | cut -c1-300)"
fi
wait "$mpid"

# ── 7. Unchanged ─────────────────────────────────────────────────────────
[ "$(q "$STATE_SQL")" = "$BEFORE" ] && ok "7: the stack is unchanged" || bad "7: the stack changed: $(q "$STATE_SQL")"

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"; exit 1
