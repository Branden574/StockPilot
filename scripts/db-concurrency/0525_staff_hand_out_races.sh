#!/usr/bin/env bash
#
# Two-session proof for migration 0525 (staff hand out kits, docket B160 step
# 2): stock is drawn once when two hand-outs of the same thing run at the same
# moment. pgTAP runs in ONE session, so it cannot show what the second
# session does while the first has not yet committed.
#
#   1. Two completions of the same event at once, a staff member's and a
#      manager's. The first has handed the kit out and not yet committed; the
#      second waits (for the kit row, which the first holds), then goes on and
#      is refused as the duplicate (23505 bundle_distributions_event_uniq, the
#      answer the Schedule reads as "already handed out"), and its own draw is
#      undone with it. One hand-out, each part drawn once.
#   2. The same with the manager first and the staff member second.
#   3. The same request sent twice at once by a staff member with one retry
#      key: the second send waits for the kit row, then reads the completed
#      key and is answered with the first hand-out, as a later send is. One
#      hand-out and one draw.
#   4. Two different hand-outs of the same kit at once by two staff members
#      (no event, no key): both go through, one after the other, and stock
#      goes down by exactly the two of them.
#   5. A staff hand-out while a manager's assembly of the same kit holds the
#      kit row: the hand-out waits for the row (the helper's lock is the same
#      row lock the body takes for a manager) and then goes through.
#   6. No session ever sees 40001 or 40P01.
#
# Runs against a LOCAL stack only (docker container supabase_db_stockpilot by
# default; CONTAINER=<name> for another local stack) with 0525 applied.
# Fixtures are committed under the 05254444-... namespace and removed at the
# start, at the end and by the EXIT trap. Made-up data only. Exit status 0 =
# every check passed.
#
# Usage: bash scripts/db-concurrency/0525_staff_hand_out_races.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
TMP="$(mktemp -d)"

ORG='05254444-0000-0000-0000-00000000000a'
MGR='05254444-0000-0000-0000-0000000000a1'
STF='05254444-0000-0000-0000-0000000000a2'
STF2='05254444-0000-0000-0000-0000000000a3'
WH='05254444-0000-0000-0000-0000000000b1'
P1='05254444-0000-0000-0000-000000000101'
P2='05254444-0000-0000-0000-000000000102'
KIT='05254444-0000-0000-0000-0000000001b1'
EV1='05254444-0000-0000-0000-0000000001e1'
EV2='05254444-0000-0000-0000-0000000001e2'

FAILS=0
ok()   { printf 'ok     %s\n' "$*"; }
bad()  { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
check() { # check <label> <actual> <expected>
  if [ "$2" = "$3" ]; then ok "$1 ($2)"; else bad "$1: got '$2', want '$3'"; fi
}
q() { "${PSQL[@]}" -c "$1"; }

wait_for() { # wait_for <application_name> <wait_event_type> [wait_event]
  local _ cond="application_name = '$1' and wait_event_type = '$2'"
  if [ -n "${3:-}" ]; then cond="$cond and wait_event = '$3'"; fi
  for _ in $(seq 1 100); do
    if [ "$(q "select count(*) from pg_stat_activity where $cond")" = "1" ]; then
      return 0
    fi
    sleep 0.1
  done
  return 1
}

cleanup() {
  if ! "${PSQL[@]}" >/dev/null 2>"$TMP/cleanup.err" <<SQL
delete from public.bundle_distributions where organization_id = '$ORG';
delete from public.idempotency_keys where organization_id = '$ORG';
delete from public.schedule_events where organization_id = '$ORG';
delete from public.bundle_components where bundle_id = '$KIT';
delete from public.bundles where organization_id = '$ORG';
delete from public.stock_movements where organization_id = '$ORG';
delete from public.item_stock_levels where organization_id = '$ORG';
delete from public.inventory_items where organization_id = '$ORG';
delete from public.notifications where organization_id = '$ORG';
delete from public.audit_logs where organization_id = '$ORG';
delete from public.organizations where id = '$ORG';
delete from auth.users where id in ('$MGR', '$STF', '$STF2');
SQL
  then
    echo "cleanup failed:"; cat "$TMP/cleanup.err"; return 1
  fi
  local left
  left="$(q "select (select count(*) from public.inventory_items where organization_id = '$ORG') + (select count(*) from public.bundles where organization_id = '$ORG') + (select count(*) from public.bundle_distributions where organization_id = '$ORG') + (select count(*) from public.idempotency_keys where organization_id = '$ORG') + (select count(*) from public.organizations where id = '$ORG')")"
  if [ "$left" != "0" ]; then echo "cleanup left $left fixture rows"; return 1; fi
}

# shellcheck disable=SC2329 # called from the EXIT trap below
on_exit() {
  wait 2>/dev/null
  cleanup >/dev/null 2>&1
  rm -rf "$TMP"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

if [ "$(q "select count(*) from pg_proc where pronamespace = 'ledger'::regnamespace and proname = 'kit_for_staff_hand_out'")" != "1" ]; then
  echo "0525 is not applied on this stack"; exit 1
fi
cleanup || exit 1

# as_user <application_name> <user> <statements> [pause seconds before the
# commit]: one transaction as that member (authenticated, with claims).
as_user() {
  printf '%s\n' \
    "set application_name to '$1';" \
    "begin;" \
    "set local role authenticated;" \
    "set local \"request.jwt.claim.role\" to 'authenticated';" \
    "set local \"request.jwt.claim.sub\" to '$2';" \
    "$3" \
    "reset role;" \
    "select pg_sleep(${4:-0});" \
    "commit;" | "${PSQL[@]}" -v VERBOSITY=verbose 2>&1
}
qty() { q "select string_agg(quantity_on_hand::int::text, '/' order by sku) from public.inventory_items where id in ('$P1', '$P2')"; }
held() { q "select bool_and(i.quantity_on_hand = coalesce((select sum(l.quantity) from public.item_stock_levels l where l.item_id = i.id), 0)) from public.inventory_items i where i.organization_id = '$ORG'"; }
dists() { q "select count(*) from public.bundle_distributions where bundle_id = '$KIT' and $1"; }
moves() { q "select count(*) || ':' || coalesce(sum(quantity_change)::int, 0) from public.stock_movements where organization_id = '$ORG' and movement_type = 'bundle_distribution'"; }
has() { # has <tag> <text>: 1 when that session's output carries it
  if grep -q "$2" "$TMP/$1.out"; then printf 1; else printf 0; fi
}

"${PSQL[@]}" >/dev/null <<SQL || { echo "fixture failed"; exit 1; }
insert into auth.users (id, email, raw_user_meta_data) values
  ('$MGR',  '0525-race-mgr@test.local',  '{}'::jsonb),
  ('$STF',  '0525-race-stf@test.local',  '{}'::jsonb),
  ('$STF2', '0525-race-stf2@test.local', '{}'::jsonb);
insert into public.organizations (id, name, slug) values ('$ORG', '0525 Races', '0525-races');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  ('$ORG', '$MGR', 'manager', now()), ('$ORG', '$STF', 'staff', now()), ('$ORG', '$STF2', 'staff', now());
insert into public.warehouses (id, organization_id, name, code, status) values ('$WH', '$ORG', '0525 Race Main', 'WH-0525R', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  ('$ORG', '$STF', '$WH', true), ('$ORG', '$STF2', '$WH', true);
insert into public.organization_modules (organization_id, module_id, tier, enabled) values
  ('$ORG', 'bundles', 'optional', true), ('$ORG', 'schedule', 'optional', true)
  on conflict (organization_id, module_id) do update set enabled = true;
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type, is_bundle) values
  ('$P1', '$ORG', '$WH', '0525R-1', 'Race part one 0525', 100, 'active', 'none', false),
  ('$P2', '$ORG', '$WH', '0525R-2', 'Race part two 0525', 100, 'active', 'none', false);
insert into public.bundles (id, organization_id, name, sku, is_active, preassembly_enabled) values
  ('$KIT', '$ORG', 'Race kit 0525', 'KIT-0525-R', true, true);
insert into public.bundle_components (bundle_id, item_id, quantity, is_optional) values
  ('$KIT', '$P1', 1, false), ('$KIT', '$P2', 2, false);
insert into public.schedule_events
  (id, organization_id, title, starts_at, warehouse_id, status, bundle_id, bundle_quantity, bundle_warehouse_id, created_by, updated_by) values
  ('$EV1', '$ORG', 'Race day one 0525', now(), '$WH', 'completed', '$KIT', 1, '$WH', '$MGR', '$MGR'),
  ('$EV2', '$ORG', 'Race day two 0525', now(), '$WH', 'completed', '$KIT', 1, '$WH', '$MGR', '$MGR');
SQL

completion() { # the call the Schedule makes after saving the completion
  printf "select 'DIST|' || public.distribute_bundle('%s', 1, '%s', true, '%s', 'Auto-distributed on event completion');" "$KIT" "$WH" "$1"
}

# ── 1. Staff first, a manager at the same moment ─────────────────────────
as_user "0525-r1-first" "$STF" "$(completion "$EV1")" 2 > "$TMP/r1a.out" &
wait_for "0525-r1-first" "Timeout" "PgSleep" || bad "1: the first completion never reached its pause"
as_user "0525-r1-second" "$MGR" "$(completion "$EV1")" > "$TMP/r1b.out" &
wait_for "0525-r1-second" "Lock" || bad "1: the second completion did not wait for the first"
wait
check "1: the staff member's completion handed the kit out" "$(has r1a 'DIST|')" "1"
check "1: the manager's completion was refused as the duplicate" "$(has r1b 'bundle_distributions_event_uniq')/$(has r1b 'DIST|')" "1/0"
check "1: one hand-out for the event, in the staff member's name" "$(dists "schedule_event_id = '$EV1'")/$(dists "schedule_event_id = '$EV1' and distributed_by = '$STF'")" "1/1"
check "1: each part drawn once (1 and 2)" "$(qty) $(moves)" "99/98 2:-3"

# ── 2. A manager first, staff at the same moment ─────────────────────────
as_user "0525-r2-first" "$MGR" "$(completion "$EV2")" 2 > "$TMP/r2a.out" &
wait_for "0525-r2-first" "Timeout" "PgSleep" || bad "2: the first completion never reached its pause"
as_user "0525-r2-second" "$STF" "$(completion "$EV2")" > "$TMP/r2b.out" &
wait_for "0525-r2-second" "Lock" || bad "2: the second completion did not wait for the first"
wait
check "2: the manager's completion handed the kit out" "$(has r2a 'DIST|')" "1"
check "2: the staff member's completion was refused as the duplicate" "$(has r2b 'bundle_distributions_event_uniq')/$(has r2b 'DIST|')" "1/0"
check "2: one hand-out for the event, in the manager's name" "$(dists "schedule_event_id = '$EV2'")/$(dists "schedule_event_id = '$EV2' and distributed_by = '$MGR'")" "1/1"
check "2: each part drawn once more" "$(qty) $(moves)" "98/96 4:-6"

# ── 3. One retry key, sent twice at once by a staff member ───────────────
keyed="select 'DIST|' || public.distribute_bundle('$KIT', 1, '$WH', false, null, 'keyed', 'race-key-0525');"
as_user "0525-r3-first" "$STF" "$keyed" 2 > "$TMP/r3a.out" &
wait_for "0525-r3-first" "Timeout" "PgSleep" || bad "3: the first send never reached its pause"
as_user "0525-r3-second" "$STF" "$keyed" > "$TMP/r3b.out" &
wait_for "0525-r3-second" "Lock" || bad "3: the second send did not wait for the first"
wait
as_user "0525-r3-third" "$STF" "$keyed" > "$TMP/r3c.out"
first_id="$(sed -n 's/^DIST|//p' "$TMP/r3a.out")"
check "3: the first send handed the kit out" "$(has r3a 'DIST|')" "1"
check "3: the send that overlapped it is answered with the first hand-out" "$(sed -n 's/^DIST|//p' "$TMP/r3b.out")" "$first_id"
check "3: a later send of the same key is answered with the first hand-out" "$(sed -n 's/^DIST|//p' "$TMP/r3c.out")" "$first_id"
check "3: one hand-out with that key, its key row completed" "$(dists "idempotency_key = 'race-key-0525'")/$(q "select status from public.idempotency_keys where organization_id = '$ORG' and key = 'race-key-0525'")" "1/completed"
check "3: each part drawn once more" "$(qty) $(moves)" "97/94 6:-9"

# ── 4. Two different hand-outs at once, two staff members ────────────────
plain="select 'DIST|' || public.distribute_bundle('$KIT', 1, '$WH', false);"
as_user "0525-r4-first" "$STF" "$plain" 2 > "$TMP/r4a.out" &
wait_for "0525-r4-first" "Timeout" "PgSleep" || bad "4: the first hand-out never reached its pause"
as_user "0525-r4-second" "$STF2" "$plain" > "$TMP/r4b.out" &
wait_for "0525-r4-second" "Lock" || bad "4: the second hand-out did not wait for the first"
wait
check "4: both hand-outs went through" "$(has r4a 'DIST|')/$(has r4b 'DIST|')" "1/1"
check "4: stock went down by exactly the two of them" "$(qty) $(moves)" "95/90 10:-15"

# ── 5. A staff hand-out behind a manager's assembly of the same kit ──────
as_user "0525-r5-first" "$MGR" "select 'ASM|' || (select phantom_qty::int from public.assemble_bundle('$KIT', 2, '$WH'));" 2 > "$TMP/r5a.out" &
wait_for "0525-r5-first" "Timeout" "PgSleep" || bad "5: the assembly never reached its pause"
as_user "0525-r5-second" "$STF" "$plain" > "$TMP/r5b.out" &
wait_for "0525-r5-second" "Lock" || bad "5: the hand-out did not wait for the kit row"
wait
check "5: the assembly made 2 kits and the hand-out behind it went through" "$(has r5a 'ASM|2')/$(has r5b 'DIST|')" "1/1"
check "5: the hand-out took one of the 2 assembled kits, and no part beyond the assembly's" "$(qty) kits $(q "select i.quantity_on_hand::int from public.inventory_items i join public.bundles b on b.phantom_item_id = i.id where b.id = '$KIT'")" "93/86 kits 1"

# ── 6. Throughout ────────────────────────────────────────────────────────
check "6: every item's holdings add up to its on-hand" "$(held)" "t"
if grep -lE '40001|40P01' "$TMP"/r*.out >/dev/null 2>&1; then
  bad "6: a session saw 40001 or 40P01: $(grep -lE '40001|40P01' "$TMP"/r*.out | tr '\n' ' ')"
else
  ok "6: no session saw 40001 or 40P01"
fi

cleanup || bad "cleanup"
echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"
for f in "$TMP"/r*.out; do echo "--- $(basename "$f")"; cut -c1-300 "$f"; done
exit 1
