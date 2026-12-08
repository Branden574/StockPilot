#!/usr/bin/env bash
#
# Two-session proofs for migration 0526 (docket B9: an industry template is
# applied in one transaction by public.apply_industry_pack). pgTAP runs in
# ONE session, so it cannot show an apply next to other work in flight for
# the same organization.
#
# The function takes the organization's row FOR NO KEY UPDATE, the lock a
# plain UPDATE of the row takes. A row added for the organization elsewhere
# holds FOR KEY SHARE on that row through its foreign key, and the two do
# not conflict.
#
#   1.  Rows being added for the organization, and an apply:
#       1a. a transaction that has added a warehouse for the organization is
#           still open: the apply runs to the end at once, and both are kept;
#       1b. an apply's transaction is still open: a warehouse is added for
#           the organization at once.
#   2.  Two admins apply two different templates at the same moment: the
#       second waits for the first on the organization's row, then runs. The
#       organization ends with the second one's name, the labels of the
#       first (the second finds them already changed and keeps them), and
#       the modules of both. Neither fails.
#   3.  An apply and a module switched on from the Modules page (an upsert
#       of the module's row as the admin), for a module the template lists
#       and that has no row yet:
#       3a. the switch-on is open when the apply starts: the apply waits for
#           that row, then runs, and leaves the stamp of the switch-on;
#       3b. the apply is open when the switch-on starts: the switch-on waits
#           for the row, then runs; the module is on.
#       3c. the apply is open: a switch-on of ANOTHER module, one the
#           template does not list, goes ahead at once.
#   4.  No session ever saw 40001 or 40P01.
#
# Runs against the LOCAL stack only (CONTAINER, default
# supabase_db_stockpilot) with 0526 applied. Fixtures live under the
# 05260000-... namespace and are removed at the start, at the end and by the
# EXIT trap. Exit status 0 = every check passed.
#
# Usage: bash scripts/db-concurrency/0526_apply_races.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
TMP="$(mktemp -d)"

ORG='05260000-0000-0000-0000-00000000000a'
ADM1='05260000-0000-0000-0000-0000000000a1'
ADM2='05260000-0000-0000-0000-0000000000a2'
WH1='05260000-0000-0000-0000-0000000000c1'
WH2='05260000-0000-0000-0000-0000000000c2'
USERS="'$ADM1','$ADM2'"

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
wait_locked() { # wait_locked <application_name>: until it waits on a lock
  local _
  for _ in $(seq 1 200); do
    [ "$(q "select count(*) from pg_stat_activity where application_name = '$1' and wait_event_type = 'Lock'")" = "1" ] && return 0
    sleep 0.05
  done
  return 1
}
# One session: <app> <sub or empty for postgres> <sql> [seconds to hold before commit]
# As `authenticated` with that JWT subject when a sub is given.
session() {
  local as=""
  [ -n "$2" ] && as="set local role authenticated; select set_config('request.jwt.claim.sub', '$2', true); select set_config('request.jwt.claim.role', 'authenticated', true);"
  printf "set application_name to '%s';\nbegin;\n%s\n%s\nselect pg_sleep(%s);\ncommit;\nselect 'SESSION_DONE';\n" "$1" "$as" "$3" "${4:-0}" \
    | "${PSQL[@]}" > "$TMP/$1.out" 2>&1
}
done_ok() { # done_ok <label> <app>: the session committed without an error
  if grep -q 'SESSION_DONE' "$TMP/$2.out" && ! grep -q 'ERROR' "$TMP/$2.out"; then
    ok "$1"
  else
    bad "$1: $(tr '\n' ' ' < "$TMP/$2.out" | cut -c1-300)"
  fi
}
apply_sql() { # apply_sql <template> <modules json> <labels json>
  echo "select public.apply_industry_pack('$ORG', '$1', '$2'::jsonb, '$3'::jsonb) is not null;"
}
switch_on_sql() { # switch_on_sql <module> <user>: the Modules page's upsert
  echo "insert into public.organization_modules (organization_id, module_id, enabled, tier, enabled_at, enabled_by)
        values ('$ORG', '$1', true, 'optional', now(), '$2')
        on conflict (organization_id, module_id) do update
          set enabled = true, tier = excluded.tier, enabled_at = excluded.enabled_at, enabled_by = excluded.enabled_by;"
}
warehouse_sql() { # warehouse_sql <id> <code>
  echo "insert into public.warehouses (id, organization_id, name, code, status) values ('$1', '$ORG', 'B9 $2', '$2', 'active');"
}
module_state() { # module_state <module>: on|off|none, and who switched it on
  q "select coalesce((select case when m.enabled then 'on' else 'off' end || ':' || coalesce(m.enabled_by::text, 'null')
                        from public.organization_modules m
                       where m.organization_id = '$ORG' and m.module_id = '$1'), 'none')"
}

cleanup() {
  if ! "${PSQL[@]}" >/dev/null 2>"$TMP/cleanup.err" <<SQL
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

if [ "$(q "select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'apply_industry_pack'")" != "1" ]; then
  echo "needs 0526 applied (the function public.apply_industry_pack)"; exit 1
fi
cleanup || exit 1

# The fixture, made again from nothing before each case: one organization on
# the default template and labels with two admins; planning OFF, and no row
# at all for live_tracking and suppliers (so a switch-on adds a new row).
fixture() {
  "${PSQL[@]}" >/dev/null <<SQL || { echo "the fixture failed"; exit 1; }
insert into auth.users (id, email, raw_user_meta_data) values
  ('$ADM1', 'r526-adm1@b9.test', '{}'), ('$ADM2', 'r526-adm2@b9.test', '{}')
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug, plan) values ('$ORG', 'R526', 'r526', 'business')
  on conflict (id) do nothing;
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  ('$ORG', '$ADM1', 'admin', now()), ('$ORG', '$ADM2', 'admin', now())
  on conflict (organization_id, user_id) do nothing;
SQL
}
reset_org() {
  cleanup || exit 1
  fixture
  "${PSQL[@]}" >/dev/null <<SQL || { echo "the reset failed"; exit 1; }
delete from public.organization_modules where organization_id = '$ORG' and module_id in ('live_tracking', 'suppliers');
insert into public.organization_modules (organization_id, module_id, enabled, tier) values ('$ORG', 'planning', false, 'optional')
  on conflict (organization_id, module_id) do update set enabled = false, enabled_by = null;
update public.organizations
   set domain_pack = 'charter_school',
       terminology = jsonb_build_object('charter_singular', 'Charter', 'charter_plural', 'Charters',
                                        'warehouse_singular', 'Warehouse', 'warehouse_plural', 'Warehouses')
 where id = '$ORG';
SQL
}
org_state() { q "select domain_pack || '|' || (terminology->>'charter_singular') || '|' || (terminology->>'warehouse_singular') from public.organizations where id = '$ORG'"; }

DIST_MODULES='[{"module_id":"planning","tier":"optional"}]'
DIST_LABELS='{"charter_singular":"Account","charter_plural":"Accounts"}'
TPL_MODULES='[{"module_id":"live_tracking","tier":"optional"}]'
TPL_LABELS='{"charter_singular":"Client","charter_plural":"Clients","warehouse_singular":"Depot"}'

# ── 1a. A row is being added for the organization; the apply does not wait ─
reset_org
session "r526-1a-add" "" "$(warehouse_sql "$WH1" WH-R526-1)" 3 &
wait_event "r526-1a-add" PgSleep || bad "1a: the session adding a warehouse never reached its pause"
t0="$(now_ms)"
session "r526-1a-apply" "$ADM1" "$(apply_sql distribution "$DIST_MODULES" "$DIST_LABELS")"
t1="$(now_ms)"
done_ok "1a: the apply ran to the end while a warehouse was being added for the organization" "r526-1a-apply"
if [ $((t1 - t0)) -lt 1500 ]; then ok "1a: in $((t1 - t0)) ms, without waiting for it"; else bad "1a: the apply took $((t1 - t0)) ms"; fi
wait
done_ok "1a: the warehouse was added" "r526-1a-add"
check "1a: the organization carries the template and its labels" "$(org_state)" "distribution|Account|Warehouse"
check "1a: the template's module is on, switched on by the admin" "$(module_state planning)" "on:$ADM1"
check "1a: the warehouse is there" "$(q "select count(*) from public.warehouses where id = '$WH1'")" "1"

# ── 1b. An apply is open; a row is added for the organization at once ──────
reset_org
session "r526-1b-apply" "$ADM1" "$(apply_sql distribution "$DIST_MODULES" "$DIST_LABELS")" 3 &
wait_event "r526-1b-apply" PgSleep || bad "1b: the apply never reached its pause"
t0="$(now_ms)"
session "r526-1b-add" "" "$(warehouse_sql "$WH2" WH-R526-2)"
t1="$(now_ms)"
done_ok "1b: a warehouse was added while the apply's transaction was open" "r526-1b-add"
if [ $((t1 - t0)) -lt 1500 ]; then ok "1b: in $((t1 - t0)) ms, without waiting for it"; else bad "1b: adding the warehouse took $((t1 - t0)) ms"; fi
wait
done_ok "1b: the apply committed" "r526-1b-apply"
check "1b: the organization carries the template" "$(org_state)" "distribution|Account|Warehouse"

# ── 2. Two templates at the same moment ───────────────────────────────────
reset_org
session "r526-2-first" "$ADM1" "$(apply_sql distribution "$DIST_MODULES" "$DIST_LABELS")" 2 &
wait_event "r526-2-first" PgSleep || bad "2: the first apply never reached its pause"
session "r526-2-second" "$ADM2" "$(apply_sql light_3pl "$TPL_MODULES" "$TPL_LABELS")" &
if wait_locked "r526-2-second"; then ok "2: the second apply waits for the first on the organization's row"; else bad "2: the second apply did not wait"; fi
wait
done_ok "2: the first apply committed" "r526-2-first"
done_ok "2: the second apply ran after it, without an error" "r526-2-second"
check "2: the second one's name, the first one's label kept, the label only the second offers filled" \
  "$(org_state)" "light_3pl|Account|Depot"
check "2: the first template's module is on, by the first admin" "$(module_state planning)" "on:$ADM1"
check "2: the second template's module is on, by the second admin" "$(module_state live_tracking)" "on:$ADM2"

# ── 3a. A switch-on is open when the apply starts ─────────────────────────
reset_org
session "r526-3a-switch" "$ADM2" "$(switch_on_sql live_tracking "$ADM2")" 2 &
wait_event "r526-3a-switch" PgSleep || bad "3a: the switch-on never reached its pause"
session "r526-3a-apply" "$ADM1" "$(apply_sql light_3pl "$TPL_MODULES" "$TPL_LABELS")" &
if wait_locked "r526-3a-apply"; then ok "3a: the apply waits for the module row being added"; else bad "3a: the apply did not wait"; fi
wait
done_ok "3a: the switch-on committed" "r526-3a-switch"
done_ok "3a: the apply ran after it, without an error" "r526-3a-apply"
check "3a: the module is on with the stamp of the switch-on, not stamped again" "$(module_state live_tracking)" "on:$ADM2"
check "3a: the organization carries the template" "$(org_state)" "light_3pl|Client|Depot"

# ── 3b. The apply is open when the switch-on starts ───────────────────────
reset_org
session "r526-3b-apply" "$ADM1" "$(apply_sql light_3pl "$TPL_MODULES" "$TPL_LABELS")" 2 &
wait_event "r526-3b-apply" PgSleep || bad "3b: the apply never reached its pause"
session "r526-3b-switch" "$ADM2" "$(switch_on_sql live_tracking "$ADM2")" &
if wait_locked "r526-3b-switch"; then ok "3b: the switch-on waits for the module row the apply added"; else bad "3b: the switch-on did not wait"; fi
wait
done_ok "3b: the apply committed" "r526-3b-apply"
done_ok "3b: the switch-on ran after it, without an error" "r526-3b-switch"
check "3b: the module is on" "$(module_state live_tracking)" "on:$ADM2"

# ── 3c. The apply is open; another module is switched on at once ──────────
reset_org
session "r526-3c-apply" "$ADM1" "$(apply_sql light_3pl "$TPL_MODULES" "$TPL_LABELS")" 3 &
wait_event "r526-3c-apply" PgSleep || bad "3c: the apply never reached its pause"
t0="$(now_ms)"
session "r526-3c-switch" "$ADM2" "$(switch_on_sql suppliers "$ADM2")"
t1="$(now_ms)"
done_ok "3c: a module the template does not list was switched on while the apply was open" "r526-3c-switch"
if [ $((t1 - t0)) -lt 1500 ]; then ok "3c: in $((t1 - t0)) ms, without waiting for it"; else bad "3c: the switch-on took $((t1 - t0)) ms"; fi
wait
done_ok "3c: the apply committed" "r526-3c-apply"
check "3c: both modules are on" "$(module_state live_tracking) $(module_state suppliers)" "on:$ADM1 on:$ADM2"

# ── 4. No serialization failure, no deadlock ──────────────────────────────
if grep -lE '40001|40P01|deadlock detected|could not serialize' "$TMP"/r526-*.out > /dev/null 2>&1; then
  bad "4: a session saw 40001 or 40P01: $(grep -lE '40001|40P01|deadlock detected|could not serialize' "$TMP"/r526-*.out | xargs -n1 basename | tr '\n' ' ')"
else
  ok "4: no session saw 40001 or 40P01"
fi

cleanup || bad "cleanup"
echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"; exit 1
