#!/usr/bin/env bash
#
# Lock footprint of migration 0524 (a cycle count is assigned only to someone
# who can count it; a disabled account is not a local owner or member
# borrower; docket B93, B112). The push runs the whole file as one
# transaction, so every table lock a statement takes is held until the file
# commits. CREATE TRIGGER takes SHARE ROW EXCLUSIVE on public.cycle_counts
# (count header writes wait, reads and count line writes do not), and the one
# SQL-language body reads five membership and permission tables when created
# (ACCESS SHARE). The file takes all of them in one NOWAIT prelude
# (`do $cae_lock$ ... end $cae_lock$;`) and retries a busy attempt up to 40
# times holding nothing in between, so it never waits with writers queued
# behind it. This proves:
#
#   1a. Before the prelude the file holds no lock on any table outside the
#       catalogs (the preflight reads catalogs only).
#   1b. The prelude takes SHARE ROW EXCLUSIVE on cycle_counts and ACCESS SHARE
#       on organization_members, user_profiles, user_permission_overrides,
#       role_permission_overrides and role_default_permissions, and nothing
#       else.
#   1c. No statement after the prelude locks a table the prelude did not
#       lock, and none takes a stronger lock than SHARE ROW EXCLUSIVE.
#   2.  The hold, from the prelude to the end of the file, is under 500 ms.
#   3.  A writer with an open transaction on cycle_counts held longer than
#       the retries last: the file fails 55P03 after its bounded retries,
#       writes nothing, and the writer finishes.
#   3b. The same writer held only 0.6 s: the file retries past it and runs
#       to the end.
#   4.  While the file's transaction is open with its changes made: a reader
#       of cycle_counts and of cycle_count_lines, and a writer of a count
#       LINE, go ahead at once; a writer of a count HEADER waits and
#       finishes once the file ends.
#   5.  The stack is unchanged afterwards (every migration session rolls
#       back).
#
# Needs the head before 0524 (the four restated bodies as 0513 and 0509 left
# them, none of the new names). LOCAL stack only (docker container
# supabase_db_stockpilot unless CONTAINER names another). Exit status 0 =
# every check passed.
#
# Usage: bash scripts/db-concurrency/0524_migration_lock_footprint.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="$(find "$REPO/supabase/migrations" -name '0524_*.sql' 2>/dev/null | head -n 1)"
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

[ -n "$MIG" ] && [ -f "$MIG" ] || { echo "missing supabase/migrations/0524_*.sql"; exit 1; }
STATE_SQL="select coalesce(string_agg(p.proname || '=' || md5(p.prosrc), ',' order by p.proname), '')
              || '|' || (select count(*) from pg_proc n where n.pronamespace = 'public'::regnamespace
                           and n.proname in ('_member_has_permission', '_cycle_count_assignee_block', '_cycle_count_scope',
                                             '_assert_cycle_count_assignee', 'cycle_count_assignee_block',
                                             'cycle_count_assignee_options', 'tg_cycle_counts_assignee_guard'))
              || '|' || (select count(*) from pg_trigger t where t.tgrelid = 'public.cycle_counts'::regclass
                           and t.tgname = 'trg_zz_cycle_counts_zz_assignee_guard')
  from pg_proc p
 where p.oid in (to_regprocedure('public.assign_cycle_count(uuid,uuid)'),
                 to_regprocedure('public.force_reassign_cycle_count(uuid,uuid,text)'),
                 to_regprocedure('public.tg_maintenance_requests_guard()'),
                 to_regprocedure('public.create_rental(uuid,uuid,text,text,timestamptz,text,jsonb)'))"
WANT="assign_cycle_count=a6465a1011c8a7daaae47668adad14e4,create_rental=64a66c444cd529bc5229f74eab4d7bc6,force_reassign_cycle_count=056c537203447f4cbc4fde19761f08e1,tg_maintenance_requests_guard=970dbf00d72b73216000a3af1616bf24|0|0"
BEFORE="$(q "$STATE_SQL")"
if [ "$BEFORE" != "$WANT" ]; then
  echo "needs the head before 0524 (supabase db reset --local --version <the migration before 0524>); state: $BEFORE"
  exit 1
fi
echo "file $(basename "$MIG"); local head $(q "select max(version) from supabase_migrations.schema_migrations")"

# The file in three parts: up to the prelude, the prelude, the rest.
python3 - "$MIG" "$TMP" <<'PY'
import sys
s = open(sys.argv[1]).read()
a = s.index('do $cae_lock$')
b = s.index('end $cae_lock$;') + len('end $cae_lock$;')
open(sys.argv[2] + '/pre.sql', 'w').write(s[:a])
open(sys.argv[2] + '/lock.sql', 'w').write(s[a:b] + '\n')
open(sys.argv[2] + '/rest.sql', 'w').write(s[b:])
PY

LOCKS_SQL="select coalesce(string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode), 'none')
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"
TABLES_SQL="select coalesce(string_agg(distinct n.nspname || '.' || c.relname, ',' order by n.nspname || '.' || c.relname), 'none')
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"
STRONG_SQL="select count(*) from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')
   and l.mode in ('ExclusiveLock', 'AccessExclusiveLock')"

# ── 1, 2. What is locked, when, and for how long ─────────────────────────
{
  echo "begin;"
  cat "$TMP/pre.sql"
  echo "select 'PRE|' || ($LOCKS_SQL);"
  echo "select 'T0|' || (extract(epoch from clock_timestamp()) * 1000)::bigint;"
  cat "$TMP/lock.sql"
  echo "select 'LOCK|' || ($LOCKS_SQL);"
  echo "select 'LOCKT|' || ($TABLES_SQL);"
  cat "$TMP/rest.sql"
  echo "select 'END|' || ($TABLES_SQL);"
  echo "select 'STRONG|' || ($STRONG_SQL);"
  echo "select 'T1|' || (extract(epoch from clock_timestamp()) * 1000)::bigint;"
  echo "rollback;"
} | "${PSQL[@]}" > "$TMP/1.out" 2> "$TMP/1.err"
rc=$?
get() { sed -n "s/^$1|//p" "$TMP/1.out"; }
WANT_LOCKS="public.cycle_counts:ShareRowExclusiveLock,public.organization_members:AccessShareLock,public.role_default_permissions:AccessShareLock,public.role_permission_overrides:AccessShareLock,public.user_permission_overrides:AccessShareLock,public.user_profiles:AccessShareLock"
if [ $rc -ne 0 ]; then
  bad "1: the file failed: $(tr '\n' ' ' < "$TMP/1.err" | cut -c1-300)"
else
  if [ "$(get PRE)" = "none" ]; then ok "1a: before the prelude the file holds no lock on any table outside the catalogs"; else bad "1a: before the prelude the file holds: $(get PRE)"; fi
  if [ "$(get LOCK)" = "$WANT_LOCKS" ]; then ok "1b: the prelude takes SHARE ROW EXCLUSIVE on cycle_counts and ACCESS SHARE on the five membership and permission tables, and nothing else"; else bad "1b: the prelude holds: $(get LOCK)"; fi
  if [ "$(get END)" = "$(get LOCKT)" ] && [ "$(get STRONG)" = "0" ]; then ok "1c: no statement after the prelude locks another table, and none takes EXCLUSIVE or ACCESS EXCLUSIVE"; else bad "1c: at the end the file holds: $(get END) (exclusive or stronger: $(get STRONG))"; fi
  hold=$(( $(get T1) - $(get T0) ))
  if [ "$hold" -lt 500 ]; then ok "2: from the prelude to the end of the file: $hold ms"; else bad "2: the hold was $hold ms"; fi
fi

# ── 3. A writer on cycle_counts ──────────────────────────────────────────
hold() { # hold <label> <seconds> <sql>
  local app="0524-lock-holder-$1"
  printf "set application_name = '%s';\nbegin;\n%s\nselect pg_sleep(%s);\nrollback;\nselect 'HOLDER_DONE';\n" "$app" "$3" "$2" \
    | "${PSQL[@]}" > "$TMP/h-$1.out" 2>&1 &
  HPID=$!
  wait_sleeping "$app" || bad "$1: the holder never reached pg_sleep"
}
hold long 12 "lock table public.cycle_counts in row exclusive mode;"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/3.out" 2> "$TMP/3.err"
rc=$?
t1="$(now_ms)"
if [ $rc -ne 0 ] && grep -q '55P03' "$TMP/3.err" && [ $((t1 - t0)) -lt 11000 ]; then
  ok "3: with a writer's transaction open on cycle_counts for 12 s the file gave up with 55P03 after $((t1 - t0)) ms of bounded retries"
else
  bad "3: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3.err" | cut -c1-300)"
fi
if [ "$(q "$STATE_SQL")" = "$BEFORE" ]; then ok "3: and wrote nothing"; else bad "3: the stack changed"; fi
wait "$HPID"
if grep -q 'HOLDER_DONE' "$TMP/h-long.out"; then ok "3: the writer finished"; else bad "3: the writer did not finish: $(tr '\n' ' ' < "$TMP/h-long.out" | cut -c1-200)"; fi

hold short 0.6 "lock table public.cycle_counts in row exclusive mode;"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/3b.out" 2> "$TMP/3b.err"
rc=$?
t1="$(now_ms)"
if [ $rc -eq 0 ]; then
  ok "3b: with the same writer open for 0.6 s the file retried past it and ran to the end in $((t1 - t0)) ms (rolled back)"
else
  bad "3b: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3b.err" | cut -c1-300)"
fi
wait "$HPID"

# ── 4. Who waits behind the file ─────────────────────────────────────────
{ echo "set application_name = '0524-migration';"; echo "begin;"; cat "$MIG"; echo "select pg_sleep(3);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/4.m.out" 2> "$TMP/4.m.err" &
mpid=$!
if wait_sleeping "0524-migration"; then
  t0="$(now_ms)"
  r="$(q "select (select count(*) from public.cycle_counts) + (select count(*) from public.cycle_count_lines) >= 0" 2> "$TMP/4.r.err")"
  rrc=$?
  # A count line writer's table locks (ROW EXCLUSIVE on the lines, ROW SHARE on
  # the header for its row lock), NOWAIT.
  w="$(q "begin; lock table public.cycle_count_lines in row exclusive mode nowait; lock table public.cycle_counts in row share mode nowait; rollback; select 'locked'" 2> "$TMP/4.w.err")"
  wrc=$?
  t1="$(now_ms)"
  if [ $rrc -eq 0 ] && [ "$r" = "t" ] && [ $wrc -eq 0 ] && [ "$w" = "locked" ] && [ $((t1 - t0)) -lt 1000 ]; then
    ok "4: while the file's transaction was open, a reader of both count tables and a count line writer's locks went ahead in $((t1 - t0)) ms"
  else
    bad "4: reader rc $rrc, line writer rc $wrc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/4.r.err" | cut -c1-150) $(tr '\n' ' ' < "$TMP/4.w.err" | cut -c1-150)"
  fi
  h="$(q "begin; lock table public.cycle_counts in row exclusive mode nowait; rollback; select 'locked'" 2>&1)"
  if grep -q 'could not obtain lock' <<< "$h"; then
    ok "4: a count header writer does not get its lock while the file is open (it waits for the file's commit)"
  else
    bad "4: a count header writer was not held: $h"
  fi
  t0="$(now_ms)"
  h2="$(q "begin; lock table public.cycle_counts in row exclusive mode; rollback; select 'locked'" 2>&1)"
  t1="$(now_ms)"
  if [ "$h2" = "locked" ] && [ $((t1 - t0)) -lt 5000 ]; then
    ok "4: and gets it once the file ends ($((t1 - t0)) ms)"
  else
    bad "4: the header writer after the file: $h2 ($((t1 - t0)) ms)"
  fi
else
  bad "4: the file never reached its pause: $(tr '\n' ' ' < "$TMP/4.m.err" | cut -c1-300)"
fi
wait "$mpid"

# ── 5. Unchanged ─────────────────────────────────────────────────────────
AFTER="$(q "$STATE_SQL")"
if [ "$AFTER" = "$BEFORE" ]; then
  ok "5: the stack is unchanged (the four bodies as before, none of the new names)"
else
  bad "5: the stack changed: $AFTER"
fi

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"; exit 1
