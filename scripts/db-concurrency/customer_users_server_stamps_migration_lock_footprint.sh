#!/usr/bin/env bash
#
# Lock footprint of the customer_users server-stamps migration (a portal
# user's invitation and acceptance times, and the customer and account a row
# joins, are recorded by the server). The push runs the whole file as one
# batch, so every table lock a statement takes is held until the file commits.
# The file's statements: a catalog-only preflight, a NOWAIT prelude that takes
# SHARE ROW EXCLUSIVE on customer_users (40 tries, 50-150 ms apart), a function
# creation (no table lock), CREATE OR REPLACE TRIGGER on customer_users (the
# lock the prelude already holds), a revoke, comments and a post-check. This
# proves:
#
#   1.  The whole file holds locks on one table only, public.customer_users
#       (SHARE ROW EXCLUSIVE, plus an ACCESS SHARE): no table of auth, storage
#       or realtime (a DROP TRIGGER would lock those under supautils; the file
#       never drops one) and no other public table, in any mode.
#   2.  The hold, from the prelude to the end of the file, is short (under
#       250 ms; the file's own work measured, not an artificial pause).
#   3a. A writer that holds customer_users open for 0.6 s (an update in a
#       transaction): the file retries past it and runs to the end.
#   3b. A writer held longer than the retries last (8 s): the file fails 55P03
#       after its bounded retries and applies nothing; while it is paused
#       between attempts it holds no table lock (sampled from pg_locks).
#   4.  Writers of customer_users that arrive while the file runs wait only
#       briefly: 200 single-statement updates (each its own transaction) run
#       while the file is applied (and rolled back) 5 times; the slowest is
#       under 1000 ms, none fails.
#   5.  A new reader of customer_users and a new session asking for ACCESS
#       EXCLUSIVE NOWAIT on organizations, inventory_items, auth.users and
#       storage.objects arrive while the file's transaction is open with its
#       changes made: the reader reads at once and the others are not locked
#       by the file at all.
#   6.  ACCESS EXCLUSIVE held on tables the file does not read (organizations,
#       inventory_items, auth.users) does not make the file wait: it runs to
#       the end at once.
#   6b. ACCESS EXCLUSIVE held on customers, which the preflight reads (ACCESS
#       SHARE, only to deparse the two rules, in a block that is always
#       undone): the file stops at the 900 ms cap (55P03), applies nothing and
#       took no lock before it.
#   7.  The stack is unchanged afterwards (every migration session rolls back).
#
# The migration sessions ALWAYS roll back. Needs the head before the file (the
# trigger absent). LOCAL stack only (docker container supabase_db_stockpilot by
# default; CONTAINER=<name> for another local stack). Exit status 0 = every
# check passed.
#
# Usage: CONTAINER=supabase_db_<project id> bash scripts/db-concurrency/<this file>

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="$(find "$REPO/supabase/migrations" -name '*_customer_users_server_stamps.sql' 2> /dev/null | head -n 1)"
TMP="$(mktemp -d)"

ORG='a6400000-0000-4000-8000-0000000fffa0'
CUST='a6400000-0000-4000-8000-0000000fffa1'
USR='a6400000-0000-4000-8000-0000000fffa2'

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

[ -n "$MIG" ] && [ -f "$MIG" ] || { echo "missing supabase/migrations/*_customer_users_server_stamps.sql"; exit 1; }
STATE_SQL="select (select count(*) from pg_trigger where tgrelid = 'public.customer_users'::regclass and not tgisinternal)
  || '|' || (select count(*) from pg_proc where pronamespace = 'public'::regnamespace and proname = 'tg_customer_users_server_stamps')
  || '|' || (select count(*) from pg_policy where polrelid = 'public.customer_users'::regclass)"
BEFORE="$(q "$STATE_SQL")"
case "$BEFORE" in
  0\|0\|2) ;;
  *) echo "needs the head before the file (no trigger, no function; supabase db reset --local --version <the migration before it>); state: $BEFORE"; exit 1 ;;
esac
echo "file $(basename "$MIG"); local head $(q "select max(version) from supabase_migrations.schema_migrations")"

fixture_off
q "insert into auth.users (id, email, raw_user_meta_data) values ('$USR', 'footprint-stamps@test.local', '{}'::jsonb);
   insert into public.organizations (id, name, slug) values ('$ORG', 'Footprint Org Stamps', 'footprint-org-stamps');
   insert into public.customers (id, organization_id, name) values ('$CUST', '$ORG', 'Footprint Customer');
   insert into public.customer_users (customer_id, user_id, email) values ('$CUST', '$USR', 'footprint-stamps@test.local')" > /dev/null || { echo "fixture failed"; exit 1; }
MV="update public.customer_users set email = email where customer_id = '$CUST' and user_id = '$USR'"

LOCKS_SQL="select coalesce(string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode), 'none')
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"

# ── 1 and 2. The footprint, and how long it is held ─────────────────────
{ echo "begin;"; cat "$MIG"; echo "select 'END|' || ($LOCKS_SQL);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/1.out" 2> "$TMP/1.err"
rc=$?
if [ $rc -ne 0 ]; then
  bad "1: the file failed: $(tr '\n' ' ' < "$TMP/1.err" | cut -c1-300)"
elif [ "$(sed -n 's/^END|//p' "$TMP/1.out")" = "public.customer_users:AccessShareLock,public.customer_users:ShareRowExclusiveLock" ]; then
  ok "1: the whole file holds locks on public.customer_users only (SHARE ROW EXCLUSIVE, and an ACCESS SHARE that blocks nothing but ACCESS EXCLUSIVE): no auth, storage or realtime table, no other table"
else
  bad "1: the file holds: $(sed -n 's/^END|//p' "$TMP/1.out")"
fi
# The hold: from the first lock-taking statement (the prelude) to the end of the file, measured
# server side with clock_timestamp around a copy of the file split at the prelude tag.
python3 - "$MIG" "$TMP" << 'PY'
import re, sys
src = open(sys.argv[1]).read()
i = src.index("do $lock")
open(sys.argv[2] + "/head.sql", "w").write(src[:i])
open(sys.argv[2] + "/tail.sql", "w").write(src[i:])
PY
{ echo "begin;"; cat "$TMP/head.sql"; echo "select set_config('stamps.t0', clock_timestamp()::text, true);"; cat "$TMP/tail.sql"
  echo "select 'HOLD|' || round(extract(epoch from clock_timestamp() - current_setting('stamps.t0')::timestamptz) * 1000)::int;"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/2.out" 2> "$TMP/2.err"
hold="$(sed -n 's/^HOLD|//p' "$TMP/2.out")"
if [ -n "$hold" ] && [ "$hold" -lt 250 ]; then ok "2: the lock is held from the prelude to the end of the file for $hold ms"; else bad "2: hold '$hold' ms: $(tr '\n' ' ' < "$TMP/2.err" | cut -c1-200)"; fi

# ── 3. A busy customer_users table ─────────────────────────────────────────────
holders=()
hold_writer() { # hold_writer <label> <seconds>
  local app="stamps-writer-$1"
  printf "set application_name = '%s';\nbegin;\n%s;\nselect pg_sleep(%s);\ncommit;\nselect 'HOLDER_DONE';\n" "$app" "$MV" "$2" \
    | "${PSQL[@]}" > "$TMP/3-$1.out" 2>&1 &
  holders+=($!)
  wait_sleeping "$app" || bad "3 $1: the writer never reached pg_sleep"
}
hold_writer short 0.6
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" > "$TMP/3a.out" 2> "$TMP/3a.err"
rc=$?
t1="$(now_ms)"
for p in "${holders[@]}"; do wait "$p"; done
if [ $rc -eq 0 ] && [ $((t1 - t0)) -lt 3000 ]; then ok "3a: with a writer holding customer_users open for 0.6 s, the file retried past it and ran to the end in $((t1 - t0)) ms"; else bad "3a: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3a.err" | cut -c1-300)"; fi

holders=()
hold_writer long 8
{ echo "set application_name = 'stamps-migration';"; echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/3b.out" 2> "$TMP/3b.err" &
mpid=$!
held_while_paused=""
for _ in $(seq 1 30); do
  sleep 0.1
  n="$(q "select count(*) from pg_locks l join pg_stat_activity a on a.pid = l.pid where a.application_name = 'stamps-migration' and l.locktype = 'relation' and l.granted and l.relation = 'public.customer_users'::regclass and l.mode = 'ShareRowExclusiveLock'")"
  w="$(q "select count(*) from pg_stat_activity where application_name = 'stamps-migration' and wait_event = 'PgSleep'")"
  if [ "$w" = "1" ] && [ "$n" != "0" ]; then held_while_paused="yes"; fi
done
wait "$mpid"; rc=$?
for p in "${holders[@]}"; do wait "$p"; done
if [ $rc -ne 0 ] && grep -q '55P03' "$TMP/3b.err" && ! grep -qE '40P01|40001' "$TMP/3b.err" && [ -z "$held_while_paused" ]; then
  ok "3b: behind a writer held 8 s the file gave up with 55P03 after its bounded retries, holding no table lock while paused between attempts"
else
  bad "3b: rc $rc, held while paused '$held_while_paused': $(tr '\n' ' ' < "$TMP/3b.err" | cut -c1-300)"
fi
[ "$(q "$STATE_SQL")" = "$BEFORE" ] && ok "3b: nothing was applied" || bad "3b: the stack changed"

# ── 4. Writers wait only briefly while the file runs ─────────────────────
{ echo "\\timing on"; for _ in $(seq 1 200); do echo "$MV;"; done; } > "$TMP/4.w.sql"
( "${PSQL[@]}" < "$TMP/4.w.sql" > "$TMP/4.w.out" 2> "$TMP/4.w.err" ) &
wpid=$!
for _ in 1 2 3 4 5; do
  { echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" > /dev/null 2>> "$TMP/4.m.err" || echo "migration attempt failed" >> "$TMP/4.m.err"
done
wait "$wpid"; wrc=$?
max="$(sed -n 's/^Time: \([0-9.]*\) ms.*/\1/p' "$TMP/4.w.out" | sort -n | tail -n 1)"
cnt="$(sed -n 's/^Time: .*/x/p' "$TMP/4.w.out" | wc -l | tr -d ' ')"
if [ "$wrc" -eq 0 ] && [ "$cnt" = "200" ] && ! [ -s "$TMP/4.m.err" ] && python3 -c "import sys; sys.exit(0 if float('${max:-99999}') < 1000 else 1)"; then
  ok "4: 200 updates ran while the file was applied 5 times: none failed, the slowest took ${max} ms"
else
  bad "4: writer rc $wrc, $cnt timed, slowest '${max}' ms, errors: $(tr '\n' ' ' < "$TMP/4.m.err" | cut -c1-200)"
fi

# ── 5. Nothing queues behind the file ────────────────────────────────────
{ echo "set application_name = 'stamps-open';"; echo "begin;"; cat "$MIG"; echo "select pg_sleep(3);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/5.m.out" 2> "$TMP/5.m.err" &
mpid=$!
if wait_sleeping "stamps-open"; then
  t0="$(now_ms)"
  n="$(q "select count(*) from public.customer_users" 2> "$TMP/5.r.err")"; rrc=$?
  w="$(q "begin; lock table public.organizations, public.inventory_items, auth.users, storage.objects in access exclusive mode nowait; rollback; select 'locked'" 2> "$TMP/5.w.err")"; wrc=$?
  t1="$(now_ms)"
  if [ $rrc -eq 0 ] && [ -n "$n" ] && [ $wrc -eq 0 ] && [ "$w" = "locked" ] && [ $((t1 - t0)) -lt 1000 ]; then
    ok "5: while the file's transaction was open with its changes made, a reader read customer_users and a session took ACCESS EXCLUSIVE NOWAIT on organizations, inventory_items, auth.users and storage.objects, in $((t1 - t0)) ms"
  else
    bad "5: reader rc $rrc, locker rc $wrc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/5.w.err" | cut -c1-200)"
  fi
else
  bad "5: the file never reached its pause: $(tr '\n' ' ' < "$TMP/5.m.err" | cut -c1-300)"
fi
wait "$mpid"

# ── 6. Other tables held strongly do not make the file wait ──────────────
holders=()
app="stamps-other-exclusive"
printf "set application_name = '%s';\nbegin;\nlock table public.organizations, public.inventory_items, auth.users in access exclusive mode;\nselect pg_sleep(4);\ncommit;\nselect 'HOLDER_DONE';\n" "$app" \
  | "${PSQL[@]}" > "$TMP/6.h.out" 2>&1 &
holders+=($!)
wait_sleeping "$app" || bad "6: the holder never reached pg_sleep"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" > "$TMP/6.out" 2> "$TMP/6.err"; rc=$?
t1="$(now_ms)"
for p in "${holders[@]}"; do wait "$p"; done
if [ $rc -eq 0 ] && [ $((t1 - t0)) -lt 1500 ]; then ok "6: with ACCESS EXCLUSIVE held on organizations, inventory_items and auth.users, the file ran to the end in $((t1 - t0)) ms"; else bad "6: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/6.err" | cut -c1-300)"; fi

# ── 6b. customers is read (ACCESS SHARE) by the preflight's rule deparse ──
holders=()
app="stamps-customers-exclusive"
printf "set application_name = '%s';\nbegin;\nlock table public.customers in access exclusive mode;\nselect pg_sleep(4);\ncommit;\nselect 'HOLDER_DONE';\n" "$app" \
  | "${PSQL[@]}" > "$TMP/6b.h.out" 2>&1 &
holders+=($!)
wait_sleeping "$app" || bad "6b: the holder never reached pg_sleep"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" > "$TMP/6b.out" 2> "$TMP/6b.err"; rc=$?
t1="$(now_ms)"
for p in "${holders[@]}"; do wait "$p"; done
if [ $rc -ne 0 ] && grep -q 'lock timeout' "$TMP/6b.err" && [ $((t1 - t0)) -lt 2500 ] && [ "$(q "$STATE_SQL")" = "$BEFORE" ]; then
  ok "6b: with ACCESS EXCLUSIVE held on customers (read by the preflight's rule deparse) the file stopped at the 900 ms cap in $((t1 - t0)) ms and applied nothing"
else
  bad "6b: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/6b.err" | cut -c1-300)"
fi

# ── 7. Unchanged ─────────────────────────────────────────────────────────
[ "$(q "$STATE_SQL")" = "$BEFORE" ] && ok "7: the stack is unchanged" || bad "7: the stack changed: $(q "$STATE_SQL")"

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"; exit 1
