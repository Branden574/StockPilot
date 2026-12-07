#!/usr/bin/env bash
#
# Two-session proof for migration 0517 (the portal's order submission key).
# pgTAP runs in ONE session, so it cannot show what a second send of a key
# does while the first is still open. Every call is a real service_role call
# of place_portal_order_request, as the portal's server makes it.
#
#   1. Same key, same cart. The first send places the order and keeps its
#      transaction open; the second waits on the key's lock, and once the
#      first commits it answers that order as a replay. One order, one line,
#      one key row, one notification.
#   2. Same key, another cart. The second send waits the same way, then is
#      P0001 idempotency_conflict with no detail (no order is named), and
#      writes nothing.
#   3. A key held past lock_timeout (5 s): the second send answers 55P03 and
#      writes nothing; sent again after the first commits, it replays.
#   4. Twelve sends of one key and cart at once: one places, eleven replay,
#      all answer one order. One order, one key row.
#   5. The same key from another customer account of the same organization
#      (its own user), while the first holds: it does not wait on the key
#      (the key is the account's). It waits only where every new order of an
#      organization waits for one still open, on the organization's order
#      number (0254), then places that customer's own order; the first
#      customer's order is not in its answer.
#   6. The same key from the same account under another customer of the
#      same organization, while the first holds: it waits (one account, one
#      key), then is a conflict with no detail, and writes nothing.
#   7. The same key from a customer account of another organization, while
#      the first holds: it does not wait, and places its own order in its
#      own organization.
#   8. No session ever sees 40001 or 40P01, and no order is left without a
#      line or a portal order without its key row.
#
# LOCAL stack only (CONTAINER, default supabase_db_stockpilot; the migration
# scratch stack is supabase_db_spmig, run it holding that stack's slot) with
# 0517 applied. Fixtures are committed under the 05172222-... namespace and
# removed at the start, at the end and by the EXIT trap. Exit status 0 =
# every check passed.
#
# Usage: CONTAINER=supabase_db_spmig bash scripts/db-concurrency/0517_same_key_two_sessions.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
TMP="$(mktemp -d)"

ORGX='05172222-0000-4000-8000-00000000000a'
ORGY='05172222-0000-4000-8000-00000000000b'
OWNX='05172222-0000-4000-8000-0000000000a9'
OWNY='05172222-0000-4000-8000-0000000000b9'
CUA='05172222-0000-4000-8000-0000000000a1'   # customer A's account (also invited to A2)
CUC='05172222-0000-4000-8000-0000000000a2'   # customer C's account, same organization
CUB='05172222-0000-4000-8000-0000000000b1'   # customer B's account, the other organization
CUSTA='05172222-0000-4000-8000-0000000000c1'
CUSTA2='05172222-0000-4000-8000-0000000000c2'
CUSTC='05172222-0000-4000-8000-0000000000c3'
CUSTB='05172222-0000-4000-8000-0000000000c4'
WHX='05172222-0000-4000-8000-0000000000d1'
WHY='05172222-0000-4000-8000-0000000000d2'
IX1='05172222-0000-4000-8000-000000000f01'
IX2='05172222-0000-4000-8000-000000000f02'
IY1='05172222-0000-4000-8000-000000000f03'

FAILS=0
ok()   { printf 'ok     %s\n' "$*"; }
bad()  { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
check() { # check <label> <actual> <expected>
  if [ "$2" = "$3" ]; then ok "$1 ($2)"; else bad "$1: got '$2', want '$3'"; fi
}
q() { "${PSQL[@]}" -c "$1"; }
now_ms() { python3 -c 'import time; print(int(time.time() * 1000))'; }
key() { printf '05173333-0000-4000-8000-%012d' "$1"; }

# wait_for <application_name> <wait_event_type> [wait_event]: until that
# session waits on it.
wait_for() {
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
# as_service <application_name> <statements>: one transaction as the service
# role (the portal's server write), committed.
as_service() {
  printf '%s\n' "set application_name to '$1';" "begin;" "set local role service_role;" "$2" "commit;" \
    | "${PSQL[@]}" -v VERBOSITY=verbose 2>&1
}
# place_sql <org> <warehouse> <customer> <user> <key> <item> <quantity> [notes]:
# the header and the line as the portal service builds them.
place_sql() {
  local notes="null"
  [ -n "${8:-}" ] && notes="'$8'"
  printf "select 'R=' || public.place_portal_order_request(jsonb_build_object('organization_id', '%s', 'warehouse_id', '%s', 'status', 'pending_approval', 'source', 'portal', 'customer_id', '%s', 'requester_user_id', '%s', 'requester_email', 'buyer@example.org', 'requester_name', 'School office', 'notes', %s, 'fulfillment_type', 'pickup'), jsonb_build_array(jsonb_build_object('item_id', '%s', 'quantity_requested', %s, 'unit_cost_at_request', 2, 'unit_price_at_request', null)), '%s')::text;" \
    "$1" "$2" "$3" "$4" "$notes" "$6" "$7" "$5"
}
ans() { sed -n 's/^R=//p' "$1"; }
jget() {
  python3 -c '
import json, sys
d = json.loads(sys.stdin.read() or "null")
out = []
for path in sys.argv[1:]:
    v = d.get(path) if isinstance(d, dict) else None
    out.append("-" if v is None else json.dumps(v) if isinstance(v, bool) else str(v))
print("/".join(out))
' "$@"
}
# counts <key>: orders/lines/key rows/notifications of the two organizations,
# and the key rows under this key.
counts() {
  q "select (select count(*) from public.order_requests where organization_id in ('$ORGX', '$ORGY'))
     || '/' || (select count(*) from public.order_request_lines l join public.order_requests o on o.id = l.order_request_id where o.organization_id in ('$ORGX', '$ORGY'))
     || '/' || (select count(*) from public.order_submissions where organization_id in ('$ORGX', '$ORGY'))
     || '/' || (select count(*) from public.notifications where organization_id in ('$ORGX', '$ORGY'))
     || '/' || (select count(*) from public.order_submissions where key = '$1')"
}

cleanup() {
  if ! "${PSQL[@]}" >/dev/null 2>"$TMP/cleanup.err" <<SQL
delete from public.order_submissions where organization_id in ('$ORGX', '$ORGY');
delete from public.order_request_lines where order_request_id in (select id from public.order_requests where organization_id in ('$ORGX', '$ORGY'));
delete from public.order_requests where organization_id in ('$ORGX', '$ORGY');
delete from public.organizations where id in ('$ORGX', '$ORGY');
delete from auth.users where id in ('$OWNX', '$OWNY', '$CUA', '$CUC', '$CUB');
SQL
  then
    echo "cleanup failed:"; cat "$TMP/cleanup.err"; return 1
  fi
  local left
  left="$(q "select (select count(*) from public.order_requests where organization_id in ('$ORGX', '$ORGY')) + (select count(*) from public.inventory_items where organization_id in ('$ORGX', '$ORGY')) + (select count(*) from public.order_submissions where organization_id in ('$ORGX', '$ORGY'))")"
  if [ "$left" != "0" ]; then echo "cleanup left $left fixture rows"; return 1; fi
}

# shellcheck disable=SC2329 # called from the EXIT trap below
on_exit() {
  wait 2>/dev/null
  cleanup >/dev/null 2>&1
  if [ -n "${KEEP_TMP:-}" ]; then echo "kept $TMP"; else rm -rf "$TMP"; fi
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

cleanup || exit 1

if [ "$(q "select count(*) from pg_proc where proname = 'place_portal_order_request' and pronamespace = 'public'::regnamespace")" != "1" ]; then
  echo "0517 is not applied on this stack (no public.place_portal_order_request)"; exit 1
fi
echo "local head $(q "select max(version) from supabase_migrations.schema_migrations")"

# ═══ Fixture ═══════════════════════════════════════════════════════════════
if ! "${PSQL[@]}" >/dev/null <<SQL
insert into auth.users (id, email, raw_user_meta_data) values
  ('$OWNX', '0517-2s-ownx@test.local', '{}'::jsonb),
  ('$OWNY', '0517-2s-owny@test.local', '{}'::jsonb),
  ('$CUA',  '0517-2s-cua@test.local',  '{}'::jsonb),
  ('$CUC',  '0517-2s-cuc@test.local',  '{}'::jsonb),
  ('$CUB',  '0517-2s-cub@test.local',  '{}'::jsonb);
insert into public.organizations (id, name, slug) values
  ('$ORGX', '0517 Two Session X', '0517-two-session-x'),
  ('$ORGY', '0517 Two Session Y', '0517-two-session-y');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  ('$ORGX', '$OWNX', 'owner', now()),
  ('$ORGY', '$OWNY', 'owner', now());
insert into public.warehouses (id, organization_id, name, code, status) values
  ('$WHX', '$ORGX', '0517 2S X main', 'WH-0517-2SX', 'active'),
  ('$WHY', '$ORGY', '0517 2S Y main', 'WH-0517-2SY', 'active');
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status) values
  ('$IX1', '$ORGX', '$WHX', '0517-2S-X1', '2S notebook',   400, 'active'),
  ('$IX2', '$ORGX', '$WHX', '0517-2S-X2', '2S pencil box', 400, 'active'),
  ('$IY1', '$ORGY', '$WHY', '0517-2S-Y1', '2S glue stick', 400, 'active');
insert into public.customers (id, organization_id, name) values
  ('$CUSTA',  '$ORGX', '0517 2S Customer A'),
  ('$CUSTA2', '$ORGX', '0517 2S Customer A2'),
  ('$CUSTC',  '$ORGX', '0517 2S Customer C'),
  ('$CUSTB',  '$ORGY', '0517 2S Customer B');
insert into public.customer_users (customer_id, user_id, email, accepted_at) values
  ('$CUSTA',  '$CUA', '0517-2s-cua@test.local', now()),
  ('$CUSTA2', '$CUA', '0517-2s-cua@test.local', now()),
  ('$CUSTC',  '$CUC', '0517-2s-cuc@test.local', now()),
  ('$CUSTB',  '$CUB', '0517-2s-cub@test.local', now());
SQL
then
  echo "fixture setup failed"; exit 1
fi

A_CART=("$ORGX" "$WHX" "$CUSTA" "$CUA")

# ═══ 1. Same key, same cart ═══════════════════════════════════════════════
echo "== 1. same key, same cart: the second send waits, then answers the first order"
K="$(key 1)"
as_service a1 "$(place_sql "${A_CART[@]}" "$K" "$IX1" 2) select pg_sleep(3);" > "$TMP/1.a.out" &
AP=$!
wait_for a1 Timeout PgSleep || bad "1: the first send never reached its pause"
as_service b1 "$(place_sql "${A_CART[@]}" "$K" "$IX1" 2)" > "$TMP/1.b.out" &
BP=$!
if wait_for b1 Lock advisory; then ok "1: the second send waits on the key's lock while the first is open"; else bad "1: the second send never waited"; fi
wait "$AP" "$BP"
check "1: the first send placed the order" "$(ans "$TMP/1.a.out" | jget outcome replay)" "placed/false"
check "1: the second send replays it" "$(ans "$TMP/1.b.out" | jget outcome replay)" "placed/true"
check "1: both answer one order" "$([ "$(ans "$TMP/1.a.out" | jget order_id)" = "$(ans "$TMP/1.b.out" | jget order_id)" ] && echo same || echo different)" "same"
check "1: one order, one line, one key row, one notification, one row under the key" "$(counts "$K")" "1/1/1/1/1"

# ═══ 2. Same key, another cart ════════════════════════════════════════════
echo "== 2. same key, another cart: the second send waits, then is a conflict that names nothing"
K="$(key 2)"
BEFORE="$(counts "$K")"
as_service a2 "$(place_sql "${A_CART[@]}" "$K" "$IX1" 3) select pg_sleep(3);" > "$TMP/2.a.out" &
AP=$!
wait_for a2 Timeout PgSleep || bad "2: the first send never reached its pause"
as_service b2 "$(place_sql "${A_CART[@]}" "$K" "$IX1" 4)" > "$TMP/2.b.out" &
BP=$!
if wait_for b2 Lock advisory; then ok "2: the second send waits on the key's lock"; else bad "2: the second send never waited"; fi
wait "$AP" "$BP"
check "2: the first send placed the order" "$(ans "$TMP/2.a.out" | jget outcome replay)" "placed/false"
check "2: the second send is P0001 idempotency_conflict, with no detail and no answer" \
  "$(grep -c 'ERROR:  P0001' "$TMP/2.b.out")/$(grep -c 'HINT:  idempotency_conflict' "$TMP/2.b.out")/$(grep -c 'DETAIL:' "$TMP/2.b.out")/$(grep -c '^R=' "$TMP/2.b.out")" "1/1/0/0"
check "2: the first order's id is nowhere in the second send's output" \
  "$(grep -c "$(ans "$TMP/2.a.out" | jget order_id)" "$TMP/2.b.out")" "0"
check "2: one more order, line, key row and notification (was $BEFORE)" "$(counts "$K")" "2/2/2/2/1"

# ═══ 3. A key held past lock_timeout ══════════════════════════════════════
echo "== 3. a key held for 7 s: the second send gives up with 55P03 and writes nothing"
K="$(key 3)"
as_service a3 "$(place_sql "${A_CART[@]}" "$K" "$IX1" 5) select pg_sleep(7);" > "$TMP/3.a.out" &
AP=$!
wait_for a3 Timeout PgSleep || bad "3: the first send never reached its pause"
T0="$(now_ms)"
as_service b3 "$(place_sql "${A_CART[@]}" "$K" "$IX1" 5)" > "$TMP/3.b.out"
T1="$(now_ms)"
check "3: the second send answers 55P03 with no answer" "$(grep -c 'ERROR:  55P03' "$TMP/3.b.out")/$(grep -c '^R=' "$TMP/3.b.out")" "1/0"
if [ $((T1 - T0)) -ge 4500 ] && [ $((T1 - T0)) -lt 6800 ]; then ok "3: after $((T1 - T0)) ms (lock_timeout 5 s), while the first was still open"; else bad "3: after $((T1 - T0)) ms"; fi
wait "$AP"
check "3: the first send placed the order" "$(ans "$TMP/3.a.out" | jget outcome replay)" "placed/false"
check "3: one more order only" "$(counts "$K")" "3/3/3/3/1"
as_service c3 "$(place_sql "${A_CART[@]}" "$K" "$IX1" 5)" > "$TMP/3.c.out"
check "3: sent again after the first committed, it replays that order" \
  "$(ans "$TMP/3.c.out" | jget outcome replay)/$([ "$(ans "$TMP/3.a.out" | jget order_id)" = "$(ans "$TMP/3.c.out" | jget order_id)" ] && echo same || echo different)" "placed/true/same"
check "3: and writes nothing" "$(counts "$K")" "3/3/3/3/1"

# ═══ 4. Twelve at once ════════════════════════════════════════════════════
echo "== 4. twelve sends of one key and cart at once"
K="$(key 4)"
PIDS=()
for i in $(seq 1 12); do
  as_service "p4-$i" "$(place_sql "${A_CART[@]}" "$K" "$IX2" 6)" > "$TMP/4.$i.out" &
  PIDS+=($!)
done
wait "${PIDS[@]}"
PLACED=0; REPLAYED=0; ORDERS=""
for i in $(seq 1 12); do
  r="$(ans "$TMP/4.$i.out" | jget outcome replay)"
  [ "$r" = "placed/false" ] && PLACED=$((PLACED + 1))
  [ "$r" = "placed/true" ] && REPLAYED=$((REPLAYED + 1))
  ORDERS="$ORDERS$(ans "$TMP/4.$i.out" | jget order_id)
"
done
check "4: one send placed, eleven replayed" "$PLACED/$REPLAYED" "1/11"
check "4: all twelve answer one order" "$(printf '%s' "$ORDERS" | sort -u | grep -c .)" "1"
check "4: one more order, line, key row and notification" "$(counts "$K")" "4/4/4/4/1"

# ═══ 5. Another customer account of the same organization ═════════════════
echo "== 5. the same key from another customer account of the organization, while the first holds"
K="$(key 5)"
as_service a5 "$(place_sql "${A_CART[@]}" "$K" "$IX1" 7) select pg_sleep(3);" > "$TMP/5.a.out" &
AP=$!
wait_for a5 Timeout PgSleep || bad "5: the first send never reached its pause"
as_service b5 "$(place_sql "$ORGX" "$WHX" "$CUSTC" "$CUC" "$K" "$IX1" 7)" > "$TMP/5.b.out" &
BP=$!
wait_for b5 Lock advisory || bad "5: it never reached the organization's order number"
# The advisory lock it waits for, as the 64-bit value it was asked with.
check "5: it waits for the organization's order number, not for the key" \
  "$(q "select string_agg(case ((l.classid::bigint << 32) | l.objid::bigint)
                           when hashtext('order_number:$ORGX')::bigint then 'order_number'
                           when hashtextextended('order_submission:$ORGX:$CUC:$K', 0) then 'its_key'
                           when hashtextextended('order_submission:$ORGX:$CUA:$K', 0) then 'the_first_key'
                           else 'other' end, ',')
          from pg_locks l join pg_stat_activity a on a.pid = l.pid
         where a.application_name = 'b5' and l.locktype = 'advisory' and not l.granted")" "order_number"
wait "$BP"
wait "$AP"
check "5: it placed an order of its own" "$(ans "$TMP/5.b.out" | jget outcome replay)" "placed/false"
check "5: its order is its own customer's, and the first customer's order is not in its answer" \
  "$(q "select customer_id from public.order_requests where id = '$(ans "$TMP/5.b.out" | jget order_id)'")/$(grep -c "$(ans "$TMP/5.a.out" | jget order_id)" "$TMP/5.b.out")" "$CUSTC/0"
check "5: two orders under the key, one per account" \
  "$(q "select count(*) || '/' || count(distinct user_id) from public.order_submissions where key = '$K'")" "2/2"

# ═══ 6. The same account under another customer of the organization ═══════
echo "== 6. the same key from the same account under another customer, while the first holds"
K="$(key 6)"
BEFORE="$(counts "$K")"
as_service a6 "$(place_sql "${A_CART[@]}" "$K" "$IX1" 8) select pg_sleep(3);" > "$TMP/6.a.out" &
AP=$!
wait_for a6 Timeout PgSleep || bad "6: the first send never reached its pause"
as_service b6 "$(place_sql "$ORGX" "$WHX" "$CUSTA2" "$CUA" "$K" "$IX1" 8)" > "$TMP/6.b.out" &
BP=$!
if wait_for b6 Lock advisory; then ok "6: it waits on the key's lock (one account, one key)"; else bad "6: it never waited"; fi
wait "$AP" "$BP"
check "6: it is P0001 idempotency_conflict, with no detail and no answer" \
  "$(grep -c 'ERROR:  P0001' "$TMP/6.b.out")/$(grep -c 'HINT:  idempotency_conflict' "$TMP/6.b.out")/$(grep -c 'DETAIL:' "$TMP/6.b.out")/$(grep -c '^R=' "$TMP/6.b.out")" "1/1/0/0"
check "6: the first order's id is nowhere in its output, and the other customer has no order" \
  "$(grep -c "$(ans "$TMP/6.a.out" | jget order_id)" "$TMP/6.b.out")/$(q "select count(*) from public.order_requests where customer_id = '$CUSTA2'")" "0/0"
check "6: one row under the key (was $BEFORE)" "$(counts "$K" | awk -F/ '{print $5}')" "1"

# ═══ 7. A customer account of another organization ════════════════════════
echo "== 7. the same key from a customer account of another organization, while the first holds"
K="$(key 7)"
as_service a7 "$(place_sql "${A_CART[@]}" "$K" "$IX1" 9) select pg_sleep(3);" > "$TMP/7.a.out" &
AP=$!
wait_for a7 Timeout PgSleep || bad "7: the first send never reached its pause"
T0="$(now_ms)"
as_service b7 "$(place_sql "$ORGY" "$WHY" "$CUSTB" "$CUB" "$K" "$IY1" 9)" > "$TMP/7.b.out"
T1="$(now_ms)"
if [ $((T1 - T0)) -lt 1500 ]; then ok "7: it did not wait for the other organization's key ($((T1 - T0)) ms)"; else bad "7: it took $((T1 - T0)) ms"; fi
wait "$AP"
check "7: it placed an order of its own" "$(ans "$TMP/7.b.out" | jget outcome replay)" "placed/false"
check "7: its order is in its own organization, and the first order is not in its answer" \
  "$(q "select organization_id || '/' || customer_id from public.order_requests where id = '$(ans "$TMP/7.b.out" | jget order_id)'")/$(grep -c "$(ans "$TMP/7.a.out" | jget order_id)" "$TMP/7.b.out")" "$ORGY/$CUSTB/0"
check "7: two rows under the key, one per organization" \
  "$(q "select count(*) || '/' || count(distinct organization_id) from public.order_submissions where key = '$K'")" "2/2"

# ═══ 8. Never 40001 / 40P01, nothing orphaned ═════════════════════════════
echo "== 8. no retryable class, no orphan"
if grep -lE 'ERROR:  (40001|40P01)' "$TMP"/*.out >/dev/null 2>&1; then
  bad "8: some session saw 40001 or 40P01: $(grep -lE 'ERROR:  (40001|40P01)' "$TMP"/*.out | tr '\n' ' ')"
else
  ok "8: no session saw 40001 or 40P01"
fi
check "8: no order without a line, and no portal order without its key row" \
  "$(q "select (select count(*) from public.order_requests r where r.organization_id in ('$ORGX', '$ORGY') and not exists (select 1 from public.order_request_lines l where l.order_request_id = r.id)) || '/' || (select count(*) from public.order_requests r where r.organization_id in ('$ORGX', '$ORGY') and not exists (select 1 from public.order_submissions s where s.order_request_id = r.id))")" "0/0"

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; else echo "$FAILS CHECK(S) FAILED"; fi
exit $(( FAILS > 0 ))
