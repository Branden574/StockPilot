#!/usr/bin/env bash
#
# Lock footprint of the migration that restates public.org_can_enable_module
# (docket S65): one CREATE OR REPLACE FUNCTION (sql), REVOKE and GRANT on it
# and on public.org_effective_tier, and a COMMENT, between a catalog-only
# preflight and post-check. The file has no lock prelude. Checking the new
# body compiles it, and the body reads public.organizations, so the one table
# lock is an AccessShareLock there.
#
#   1.  The whole file holds one lock on a table outside the catalogs:
#       AccessShareLock on organizations. Nothing on organization_modules or
#       organization_members.
#   2a. While other sessions hold ACCESS EXCLUSIVE on organization_modules, a
#       row lock from an update of an organization, and a read of both
#       tables, the file runs to the end at once: it never queues behind
#       them, and they finish too.
#   2b. While another session holds ACCESS EXCLUSIVE on organizations, the
#       file ends with 55P03 after its 900 ms lock_timeout, nothing applied,
#       and the holder finishes.
#   3.  While the file's transaction is still open (its changes made, not yet
#       committed), a new reader of both tables, a new update of an
#       organization and a new session asking for ACCESS EXCLUSIVE on
#       organization_modules go ahead at once. Only ACCESS EXCLUSIVE on
#       organizations waits for the file's commit.
#   4.  A second run on top of the first is refused by the preflight (55000,
#       hint s65_preflight) and changes nothing.
#   5.  The stack is unchanged afterwards (every migration session rolls back).
#
# Needs the head before this migration (the check still the body the
# preflight pins). LOCAL stack only (docker container supabase_db_stockpilot
# unless CONTAINER names another). Exit status 0 = every check passed.
#
# Usage: CONTAINER=<db container> bash scripts/db-concurrency/0543_migration_lock_footprint.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="$(find "$REPO/supabase/migrations" -name '0543_*.sql' 2>/dev/null | head -n 1)"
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

[ -n "$MIG" ] && [ -f "$MIG" ] || { echo "missing supabase/migrations/0543_*.sql"; exit 1; }
STATE_SQL="select md5(p.prosrc) || '|' || md5(coalesce(obj_description(p.oid, 'pg_proc'), ''))
       || '|' || (select t.proacl::text from pg_proc t where t.oid = to_regprocedure('public.org_effective_tier(uuid)'))
  from pg_proc p where p.oid = to_regprocedure('public.org_can_enable_module(uuid,text)')"
BEFORE="$(q "$STATE_SQL")"
if ! printf '%s' "$BEFORE" | grep -q '^9894689a4db8b2d29c5465bcf53b8a76|.*|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}$' ; then
  echo "needs the head before 0543 (supabase db reset --local --version <the migration before 0543>); state: $BEFORE"
  exit 1
fi
echo "file $(basename "$MIG"); local head $(q "select max(version) from supabase_migrations.schema_migrations")"

LOCKS_SQL="select string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode)
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"

# ── 1. The one table lock ────────────────────────────────────────────────
{ echo "begin;"; cat "$MIG"; echo "select 'END|' || coalesce(($LOCKS_SQL), 'none');"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/1.out" 2> "$TMP/1.err"
rc=$?
if [ $rc -ne 0 ]; then
  bad "1: the file failed: $(tr '\n' ' ' < "$TMP/1.err" | cut -c1-300)"
elif [ "$(sed -n 's/^END|//p' "$TMP/1.out")" = "public.organizations:AccessShareLock" ]; then
  ok "1: the whole file holds one table lock outside the catalogs: AccessShareLock on organizations"
else
  bad "1: the file holds: $(sed -n 's/^END|//p' "$TMP/1.out")"
fi

# ── 2. What it queues behind ─────────────────────────────────────────────
holders=()
hold() { # hold <label> <sql>
  local app="0543-lock-holder-$1"
  printf "set application_name = '%s';\nbegin;\n%s\nselect pg_sleep(4);\ncommit;\nselect 'HOLDER_DONE';\n" "$app" "$2" \
    | "${PSQL[@]}" > "$TMP/2-$1.out" 2>&1 &
  holders+=($!)
  wait_sleeping "$app" || bad "2 $1: the holder never reached pg_sleep"
}
hold reader "select count(*) from public.organizations; select count(*) from public.organization_modules;"
hold writer "update public.organizations set name = name where id = (select id from public.organizations order by id limit 1);"
hold exclusive "lock table public.organization_modules in access exclusive mode;"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/2.m.out" 2> "$TMP/2.m.err"
rc=$?
t1="$(now_ms)"
if [ $rc -eq 0 ] && [ $((t1 - t0)) -lt 800 ]; then
  ok "2a: with a reader of both tables, an open update of an organization and ACCESS EXCLUSIVE held on organization_modules, the file ran to the end in $((t1 - t0)) ms (rolled back)"
else
  bad "2a: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/2.m.err" | cut -c1-300)"
fi
for p in "${holders[@]}"; do wait "$p"; done
for f in "$TMP"/2-*.out; do
  if grep -q 'HOLDER_DONE' "$f"; then ok "2a: $(basename "$f" .out) finished"; else bad "2a: $(basename "$f" .out) did not finish: $(tr '\n' ' ' < "$f" | cut -c1-200)"; fi
done
# organizations under ACCESS EXCLUSIVE: the one lock the file waits for, and
# only for its lock_timeout.
holders=()
hold orgs-exclusive "lock table public.organizations in access exclusive mode;"
t0="$(now_ms)"
{ echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/2b.m.out" 2> "$TMP/2b.m.err"
rc=$?
t1="$(now_ms)"
if [ $rc -ne 0 ] && grep -q '55P03' "$TMP/2b.m.err" && [ $((t1 - t0)) -ge 800 ] && [ $((t1 - t0)) -lt 2500 ]; then
  ok "2b: with ACCESS EXCLUSIVE held on organizations, the file ended with 55P03 after $((t1 - t0)) ms"
else
  bad "2b: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/2b.m.err" | cut -c1-300)"
fi
MID="$(q "$STATE_SQL")"
if [ "$MID" = "$BEFORE" ]; then ok "2b: nothing was applied"; else bad "2b: the function changed: $MID"; fi
for p in "${holders[@]}"; do wait "$p"; done
if grep -q 'HOLDER_DONE' "$TMP/2-orgs-exclusive.out"; then ok "2b: orgs-exclusive finished"; else bad "2b: the holder did not finish"; fi

# ── 3. What queues behind the file ───────────────────────────────────────
{ echo "set application_name = '0543-migration';"; echo "begin;"; cat "$MIG"; echo "select pg_sleep(3);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/3.m.out" 2> "$TMP/3.m.err" &
mpid=$!
if wait_sleeping "0543-migration"; then
  t0="$(now_ms)"
  n="$(q "select (select count(*) from public.organizations) + (select count(*) from public.organization_modules)" 2> "$TMP/3.r.err")"
  rrc=$?
  u="$(q "begin; update public.organizations set name = name where id = (select id from public.organizations order by id limit 1); rollback; select 'updated'" 2> "$TMP/3.u.err")"
  urc=$?
  w="$(q "begin; lock table public.organization_modules in access exclusive mode nowait; rollback; select 'locked'" 2> "$TMP/3.w.err")"
  wrc=$?
  t1="$(now_ms)"
  if [ $rrc -eq 0 ] && [ -n "$n" ] && [ $urc -eq 0 ] && [ "$u" = "updated" ] && [ $wrc -eq 0 ] && [ "$w" = "locked" ] && [ $((t1 - t0)) -lt 1000 ]; then
    ok "3: while the file's transaction was open with its changes made, a new reader read both tables, a new session updated an organization and another took ACCESS EXCLUSIVE NOWAIT on organization_modules, in $((t1 - t0)) ms"
  else
    bad "3: reader rc $rrc, update rc $urc, locker rc $wrc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/3.r.err" | cut -c1-120) $(tr '\n' ' ' < "$TMP/3.u.err" | cut -c1-120) $(tr '\n' ' ' < "$TMP/3.w.err" | cut -c1-120)"
  fi
  q "begin; lock table public.organizations in access exclusive mode nowait; rollback;" > /dev/null 2> "$TMP/3.x.err"
  if grep -q 'could not obtain lock' "$TMP/3.x.err"; then
    ok "3: ACCESS EXCLUSIVE on organizations is the one request that waits for the file's commit"
  else
    bad "3: ACCESS EXCLUSIVE NOWAIT on organizations did not report the file's lock: $(tr '\n' ' ' < "$TMP/3.x.err" | cut -c1-200)"
  fi
else
  bad "3: the file never reached its pause: $(tr '\n' ' ' < "$TMP/3.m.err" | cut -c1-300)"
fi
wait "$mpid"

# ── 4. A second run is refused ───────────────────────────────────────────
{ echo "begin;"; cat "$MIG"; echo "select 'FIRST|' || md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.org_can_enable_module(uuid,text)');"; cat "$MIG"; echo "rollback;"; } \
  | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/4.out" 2> "$TMP/4.err"
rc=$?
if [ $rc -ne 0 ] && grep -q '^FIRST|2f5ff46e9079e8b2e41e05d4d6484b66$' "$TMP/4.out" \
   && grep -q '55000' "$TMP/4.err" && grep -q 's65_preflight' "$TMP/4.err"; then
  ok "4: the first run left the body the file states; the second run was refused by the preflight (55000, s65_preflight)"
else
  bad "4: rc $rc: $(tr '\n' ' ' < "$TMP/4.out" | cut -c1-150) $(tr '\n' ' ' < "$TMP/4.err" | cut -c1-300)"
fi

# ── 5. Unchanged ─────────────────────────────────────────────────────────
AFTER="$(q "$STATE_SQL")"
if [ "$AFTER" = "$BEFORE" ]; then
  ok "5: the stack is unchanged (the check, its comment and the helper's list of roles are as they were)"
else
  bad "5: the stack changed: $AFTER"
fi

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"; exit 1
