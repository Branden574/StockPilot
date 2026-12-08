#!/usr/bin/env bash
#
# Two-session proofs for migration 0521 (reopening picking leaves the order
# with no picker when its picker is no longer a member). pgTAP runs in ONE
# session, so it cannot show a reopen and the removal of the order's picker
# in two sessions. reopen_picking reads the picker's membership without
# locking it (0521's header says why), and the removal's trigger (0515)
# releases only picks at pick_slip_generated or picking_in_progress, so:
#
#   1.  The removal committed first, then the reopen: the reopen finds no
#       membership and returns the order with no picker and no claim, with
#       one release row (cause picker_not_member).
#   2.  The reopen committed first, then the removal: the picker kept the
#       reopened order, and the removal's trigger then releases it, with one
#       release row (cause member_removed).
#   3.  THE OVERLAP (documented in 0521's header), both ways round:
#       3a. the removal is open (the membership row deleted, not committed)
#           while the reopen runs and commits; then the removal commits;
#       3b. the reopen is open (done, not committed) while the removal runs
#           and commits; then the reopen commits.
#       Neither session waits for the other. The order is left in picking
#       with the removed picker and no release row: the state every such
#       reopen left before 0521. Asserted exactly, so the header's note stays
#       true. A manager's Release then clears the picker and the claim.
#   4.  No session ever saw 40001 or 40P01, and none is left waiting.
#
# Runs against the LOCAL stack only (CONTAINER, default
# supabase_db_stockpilot; name your own scratch stack) with 0515 and 0521
# applied. Fixtures live under the 05210000-... namespace and are removed at
# the start, at the end and by the EXIT trap. Exit status 0 = every check
# passed.
#
# Usage: CONTAINER=<your db container> bash scripts/db-concurrency/0521_reopen_vs_removal_race.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
TMP="$(mktemp -d)"

ORG='05210000-0000-0000-0000-00000000000a'
ADM='05210000-0000-0000-0000-0000000000a1'
MGR='05210000-0000-0000-0000-0000000000a2'
SUB='05210000-0000-0000-0000-0000000000a3'
WH='05210000-0000-0000-0000-0000000000c1'
ORD='05210000-0000-0000-0000-0000000000e1'
USERS="'$ADM','$MGR','$SUB'"

FAILS=0
ok()   { printf 'ok     %s\n' "$*"; }
bad()  { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
check() { # check <label> <actual> <expected>
  if [ "$2" = "$3" ]; then ok "$1 ($2)"; else bad "$1: got '$2', want '$3'"; fi
}
q() { "${PSQL[@]}" -c "$1"; }
now_ms() { python3 -c 'import time; print(int(time.time() * 1000))'; }
wait_event() { # wait_event <application_name> <wait_event>
  local _
  for _ in $(seq 1 200); do
    [ "$(q "select count(*) from pg_stat_activity where application_name = '$1' and wait_event = '$2'")" = "1" ] && return 0
    sleep 0.05
  done
  return 1
}
# One session: <app> <sub> <sql> [seconds to hold before commit]
# As `authenticated` with that JWT subject.
session() {
  local as="set local role authenticated; select set_config('request.jwt.claim.sub', '$2', true); select set_config('request.jwt.claim.role', 'authenticated', true);"
  printf "set application_name to '%s';\nbegin;\n%s\n%s\nselect pg_sleep(%s);\ncommit;\n" "$1" "$as" "$3" "${4:-0}" \
    | "${PSQL[@]}" > "$TMP/$1.out" 2>&1
}
errors_of() { grep -h ERROR "$@" 2>/dev/null | head -2 | tr '\n' ' '; }
REMOVE_SQL="delete from public.organization_members where organization_id = '$ORG' and user_id = '$SUB';"
REOPEN_SQL="select status from public.reopen_picking('$ORD', 'Miscount on line 1');"
RELEASE_SQL="select status from public.release_picking('$ORD');"
# The order and the picker's membership in one line:
# <member rows>/<picker or null>/<claimed by or null>/<status>/<release rows, as cause:count>
state() {
  q "select (select count(*) from public.organization_members where organization_id = '$ORG' and user_id = '$SUB')
            || '/' || coalesce(o.assigned_picker_id::text, 'null') || '/' || coalesce(o.picking_claimed_by::text, 'null')
            || '/' || o.status || '/'
            || coalesce((select string_agg(c.cause || ':' || c.n, ',' order by c.cause)
                           from (select coalesce(a.metadata ->> 'cause', 'none') as cause, count(*) as n
                                   from public.audit_logs a
                                  where a.organization_id = '$ORG' and a.event = 'order.picking_released'
                                    and a.metadata ->> 'entity_id' = '$ORD'
                                  group by 1) c), 'none')
       from public.order_requests o where o.id = '$ORD'"
}

cleanup() {
  if ! "${PSQL[@]}" >/dev/null 2>"$TMP/cleanup.err" <<SQL
delete from public.notifications where organization_id = '$ORG';
delete from public.audit_logs where organization_id = '$ORG';
delete from public.order_requests where organization_id = '$ORG';
delete from public.organizations where id = '$ORG';
delete from auth.users where id in ($USERS);
SQL
  then
    echo "cleanup failed:"; cat "$TMP/cleanup.err"; return 1
  fi
  local left
  left="$(q "select (select count(*) from public.organizations where id = '$ORG') + (select count(*) from auth.users where id in ($USERS))")"
  if [ "$left" != "0" ]; then echo "cleanup left $left fixture rows"; return 1; fi
}
# shellcheck disable=SC2329 # called from the EXIT trap below
on_exit() { wait 2>/dev/null; cleanup >/dev/null 2>&1; rm -rf "$TMP"; }
trap on_exit EXIT

if [ "$(q "select count(*) from pg_trigger where tgname = 'trg_organization_members_release_open_work'")" != "1" ]; then
  echo "needs 0515 applied (the trigger trg_organization_members_release_open_work)"; exit 1
fi
if [ "$(q "select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.reopen_picking(uuid,text)')")" != "a5db242dbec47f6e74404fbc9bae3fb6" ]; then
  echo "needs 0521 applied (reopen_picking is not its body)"; exit 1
fi
cleanup || exit 1

"${PSQL[@]}" >/dev/null <<SQL || { echo "the fixture failed"; exit 1; }
insert into auth.users (id, email, raw_user_meta_data) values
  ('$ADM', 'r521-adm@b114.test', '{}'), ('$MGR', 'r521-mgr@b114.test', '{}'), ('$SUB', 'r521-sub@b114.test', '{}')
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values ('$ORG', 'R521', 'r521') on conflict (id) do nothing;
insert into public.organization_modules (organization_id, module_id, enabled, tier) values ('$ORG', 'orders', true, 'optional')
  on conflict (organization_id, module_id) do update set enabled = true;
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  ('$ORG', '$ADM', 'admin', now()), ('$ORG', '$MGR', 'manager', now())
  on conflict (organization_id, user_id) do nothing;
insert into public.warehouses (id, organization_id, name, code, status) values ('$WH', '$ORG', 'R521', 'WH-R521', 'active')
  on conflict (id) do nothing;
SQL
# The picker a staff member of ORG again with warehouse access, and the order
# picked by them (no lines: no stock moves here; pgTAP section Q has the stock).
reset_case() {
  "${PSQL[@]}" >/dev/null <<SQL || { echo "the reset failed"; exit 1; }
insert into public.organization_members (organization_id, user_id, role, accepted_at) values ('$ORG', '$SUB', 'staff', now())
  on conflict (organization_id, user_id) do nothing;
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary)
  select '$ORG', '$SUB', '$WH', true
   where not exists (select 1 from public.user_warehouse_assignments where user_id = '$SUB' and warehouse_id = '$WH');
delete from public.audit_logs where organization_id = '$ORG';
delete from public.order_requests where organization_id = '$ORG';
insert into public.order_requests
  (id, organization_id, warehouse_id, status, requester_user_id, source, fulfillment_type,
   assigned_picker_id, picking_claimed_by, picking_claimed_at, picking_completed_at, picking_completed_by) values
  ('$ORD', '$ORG', '$WH', 'picking_complete', '$MGR', 'internal', 'pickup',
   '$SUB', '$SUB', now() - interval '2 hours', now() - interval '1 hour', '$SUB');
SQL
}

echo "== 1. the removal first, then the reopen"
reset_case
session 1-remove "$ADM" "$REMOVE_SQL"
check "1: the removal leaves a completed pick with its picker" "$(state)" "0/$SUB/$SUB/picking_complete/none"
session 1-reopen "$MGR" "$REOPEN_SQL"
check "1: no error" "$(errors_of "$TMP/1-remove.out" "$TMP/1-reopen.out")" ""
check "1: the reopen returns the order with no picker, one release row" "$(state)" "0/null/null/picking_in_progress/picker_not_member:1"

echo "== 2. the reopen first, then the removal"
reset_case
session 2-reopen "$MGR" "$REOPEN_SQL"
check "2: the reopen keeps a picker who is still a member" "$(state)" "1/$SUB/$SUB/picking_in_progress/none"
session 2-remove "$ADM" "$REMOVE_SQL"
check "2: no error" "$(errors_of "$TMP/2-reopen.out" "$TMP/2-remove.out")" ""
check "2: the removal then releases the reopened order, one release row" "$(state)" "0/null/null/picking_in_progress/member_removed:1"

# overlap <tag> <held app> <held sub> <held sql> <other app> <other sub> <other sql>
# The first session holds its transaction open for 2 s after its statement;
# the second runs and commits meanwhile.
overlap() {
  local tag="$1" t0 t1
  reset_case
  ( session "$2" "$3" "$4" 2 ) &
  local hpid=$!
  wait_event "$2" PgSleep || bad "$tag: the first session never reached its hold"
  t0=$(now_ms)
  session "$5" "$6" "$7"
  t1=$(now_ms)
  if [ $((t1 - t0)) -lt 1000 ]; then ok "$tag: the second session did not wait ($((t1 - t0)) ms)"; else bad "$tag: the second session waited $((t1 - t0)) ms"; fi
  wait "$hpid"
  check "$tag: no error" "$(errors_of "$TMP/$2.out" "$TMP/$5.out")" ""
  check "$tag: RESIDUAL (documented in 0521): the order is in picking with the removed picker and no release row, as before 0521" \
    "$(state)" "0/$SUB/$SUB/picking_in_progress/none"
  session "$tag-release" "$MGR" "$RELEASE_SQL"
  check "$tag: a manager's Release: no error" "$(errors_of "$TMP/$tag-release.out")" ""
  check "$tag: a manager's Release clears the picker and the claim (the app, not the database, writes that release's history row)" \
    "$(state)" "0/null/null/picking_in_progress/none"
}

echo "== 3. the overlap"
overlap 3a 3a-remove "$ADM" "$REMOVE_SQL" 3a-reopen "$MGR" "$REOPEN_SQL"
overlap 3b 3b-reopen "$MGR" "$REOPEN_SQL" 3b-remove "$ADM" "$REMOVE_SQL"

echo "== 4. no retry errors, nothing left waiting"
RETRY_HITS="$(cat "$TMP"/*.out | grep -cE '40001|40P01|deadlock|could not serialize')"
check "4: lines naming 40001, 40P01, a deadlock or a serialization failure, in $(find "$TMP" -name '*.out' | wc -l | tr -d ' ') session outputs" "$RETRY_HITS" "0"
check "4: no session of this script is left" \
  "$(q "select count(*) from pg_stat_activity where application_name ~ '^[1-3][ab]?-(remove|reopen|release)$'")" "0"

cleanup || bad "cleanup"
echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"; exit 1
