#!/usr/bin/env bash
#
# Two-session proof for migration 0630 (quick adjust operation ids). pgTAP
# runs in ONE session, so it cannot show what adjust_stock_once does while
# another session holds the operation's advisory lock or the item's row.
#
#   1. Two sessions send one id with one request. 1a: session A applies and
#      keeps its transaction open; session B waits on the operation's lock,
#      then answers the replay: one movement, one record. 1b: A applies and
#      ROLLS BACK; B, which waited, then applies it itself (replay false): one
#      movement, one record.
#   2. Two different ids on one item at the same time: both apply (B waits on
#      the item's row, never in a cycle): two movements, two records, the sum
#      of both changes, no deadlock.
#   3. The operation's lock held past lock_timeout (5 s): B gets 55P03 and
#      writes nothing; A's adjustment then commits alone.
#   4. Eight sessions send the SAME id at once (no sleeps): exactly one
#      movement and one record, seven replays (a replay says replay true).
#   5. Eight sessions send eight DIFFERENT ids on one item at once: all eight
#      apply, the item holds the exact sum, no deadlock, no 40001.
#   6. No session ever sees 40001 or 40P01, and nothing deadlocks.
#
# Runs against the LOCAL stack only (docker container supabase_db_spops, or
# CONTAINER) with 0630 applied. Fixtures are committed under the 06301111-...
# namespace and removed at the start, at the end and by the EXIT trap. Exit
# status 0 = every check passed.
#
# Usage: CONTAINER=supabase_db_<project> bash scripts/db-concurrency/0630_adjust_once_races.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_spops}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
TMP="$(mktemp -d)"

ORG='06301111-0000-0000-0000-00000000000a'
STF='06301111-0000-0000-0000-0000000000a1'
WH='06301111-0000-0000-0000-0000000000b1'
ITEM='06301111-0000-0000-0000-0000000000c1'

FAILS=0
ok()   { printf 'ok     %s\n' "$*"; }
bad()  { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
check() { # check <label> <actual> <expected>
  if [ "$2" = "$3" ]; then ok "$1 ($2)"; else bad "$1: got '$2', want '$3'"; fi
}
q() { "${PSQL[@]}" -c "$1"; }
now_ms() { python3 -c 'import time; print(int(time.time() * 1000))'; }
opid() { printf '06302222-0000-4000-8000-%012d' "$1"; }
moves()  { q "select count(*) from public.stock_movements where item_id = '$ITEM'"; }
records() { q "select count(*) from public.stock_operations where organization_id = '$ORG'"; }
onhand() { q "select trim_scale(quantity_on_hand) from public.inventory_items where id = '$ITEM'"; }

once_sql() { printf "select 'R=' || public.adjust_stock_once('%s', '%s', %s, 'add', null, 'Count', null)::text;" "$1" "$ITEM" "$2"; }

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
delete from public.stock_operations where organization_id = '$ORG';
delete from public.stock_movements where organization_id = '$ORG';
delete from public.item_stock_levels where item_id = '$ITEM';
delete from public.inventory_items where organization_id = '$ORG';
delete from public.organizations where id = '$ORG';
delete from auth.users where id = '$STF';
SQL
  then
    echo "cleanup failed:"; cat "$TMP/cleanup.err"; return 1
  fi
  local left
  left="$("${PSQL[@]}" -c "select (select count(*) from public.inventory_items where organization_id = '$ORG') + (select count(*) from public.stock_operations where organization_id = '$ORG') + (select count(*) from public.organizations where id = '$ORG')")"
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

cleanup || exit 1

if [ "$(q "select count(*) from pg_proc where proname = 'adjust_stock_once'")" != "1" ]; then
  echo "0630 is not applied on this stack (no adjust_stock_once)"; exit 1
fi

if ! "${PSQL[@]}" >/dev/null <<SQL
insert into auth.users (id, email, raw_user_meta_data) values ('$STF', '0630-2s-stf@test.local', '{}'::jsonb);
insert into public.organizations (id, name, slug) values ('$ORG', '0630 Two Session Org', '0630-two-session');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values ('$ORG', '$STF', 'staff', now());
insert into public.warehouses (id, organization_id, name, code, status) values ('$WH', '$ORG', '0630 2S Main', 'WH-0630-2S', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values ('$ORG', '$STF', '$WH', true);
insert into public.inventory_items (id, organization_id, warehouse_id, name, sku, quantity_on_hand, status) values
  ('$ITEM', '$ORG', '$WH', '2S operation item', 'SKU-0630-2S', 100, 'active');
SQL
then
  echo "fixture setup failed"; exit 1
fi

# as_user <application_name|-> <statements> [end]: one transaction as the
# staff member (authenticated, with claims); end is commit or rollback.
as_user() {
  local app="$1" body="$2" end="${3:-commit}"
  printf '%s\n' \
    "$( [ "$app" != "-" ] && printf "set application_name to '%s';" "$app")" \
    "begin;" \
    "set local role authenticated;" \
    "set local \"request.jwt.claim.role\" to 'authenticated';" \
    "set local \"request.jwt.claim.sub\" to '$STF';" \
    "$body" \
    "$end;" | "${PSQL[@]}" -v VERBOSITY=verbose 2>&1
}

# race <tag> <A's statements> <A's end> <B's statements>: A runs, then sleeps
# 3 s holding its transaction (and the operation's lock); once A sits in
# pg_sleep, B runs. Records how long B took.
race() {
  local tag="$1" a="$2" aend="$3" b="$4"
  ( as_user "0630-race-$tag-A" "$a
select pg_sleep(3);" "$aend" > "$TMP/$tag.A.out" ) &
  local pid=$!
  wait_for "0630-race-$tag-A" Timeout PgSleep || bad "$tag: session A never reached its pg_sleep"
  local t0; t0=$(now_ms)
  as_user - "$b" > "$TMP/$tag.B.out"
  local t1; t1=$(now_ms)
  wait "$pid"
  echo $((t1 - t0)) > "$TMP/$tag.waited"
}
ans() { sed -n 's/^R=//p' "$TMP/$1.$2.out"; }
# jget <path> [more paths]: the values at those paths of the JSON on stdin,
# joined by '/' (booleans as true/false; a missing value is '-').
jget() {
  python3 -c '
import json, sys
d = json.loads(sys.stdin.read() or "null")
out = []
for path in sys.argv[1:]:
    v = d
    for part in path.split("."):
        v = v.get(part) if isinstance(v, dict) else None
    out.append("-" if v is None else json.dumps(v) if isinstance(v, bool) else str(v))
print("/".join(out))
' "$@"
}

# ═══ 1. Two sessions, one id ══════════════════════════════════════════════
echo "== 1a. one id from two sessions: B waits, then replays"
M0="$(moves)"; R0="$(records)"; Q0="$(onhand)"
race sameid "$(once_sql "$(opid 1)" 4)" commit "$(once_sql "$(opid 1)" 4)"
check "1a: A applied (replay false)" "$(ans sameid A | jget replay)" "false"
check "1a: B replayed (replay true)" "$(ans sameid B | jget replay)" "true"
WAITED="$(cat "$TMP/sameid.waited")"
if [ "$WAITED" -ge 1500 ]; then ok "1a: B waited for the operation's lock ($WAITED ms)"; else bad "1a: B did not wait ($WAITED ms)"; fi
check "1a: one movement, one record, +4" "$(( $(moves) - M0 ))/$(( $(records) - R0 ))/$(( $(onhand) - Q0 ))" "1/1/4"

echo "== 1b. A applies and rolls back; B, which waited, applies it"
M0="$(moves)"; R0="$(records)"; Q0="$(onhand)"
race rollback "$(once_sql "$(opid 2)" 3)" rollback "$(once_sql "$(opid 2)" 3)"
check "1b: A answered a first run, then rolled back" "$(ans rollback A | jget replay)" "false"
check "1b: B applied it (replay false)" "$(ans rollback B | jget replay)" "false"
check "1b: one movement, one record, +3" "$(( $(moves) - M0 ))/$(( $(records) - R0 ))/$(( $(onhand) - Q0 ))" "1/1/3"

# ═══ 2. Two different ids on one item ═════════════════════════════════════
echo "== 2. two different ids on one item: both apply, no deadlock"
M0="$(moves)"; R0="$(records)"; Q0="$(onhand)"
race twoids "$(once_sql "$(opid 3)" 5)" commit "$(once_sql "$(opid 4)" 7)"
check "2: both applied (replay false each)" "$(ans twoids A | jget replay)/$(ans twoids B | jget replay)" "false/false"
check "2: two movements, two records, +12" "$(( $(moves) - M0 ))/$(( $(records) - R0 ))/$(( $(onhand) - Q0 ))" "2/2/12"
WAITED="$(cat "$TMP/twoids.waited")"
if [ "$WAITED" -ge 1500 ]; then ok "2: B queued behind A's item row ($WAITED ms)"; else bad "2: B did not wait for the item row ($WAITED ms)"; fi

# ═══ 3. The operation's lock held past lock_timeout ═══════════════════════
echo "== 3. the operation's lock held past 5 s"
M0="$(moves)"; R0="$(records)"; Q0="$(onhand)"
( as_user "0630-long-A" "$(once_sql "$(opid 5)" 2)
select pg_sleep(7);" > "$TMP/long.A.out" ) &
PID=$!
wait_for "0630-long-A" Timeout PgSleep || bad "3: session A never reached its pg_sleep"
T0=$(now_ms)
as_user - "$(once_sql "$(opid 5)" 2)" > "$TMP/long.B.out"
T1=$(now_ms)
check "3: B is refused 55P03 (lock_not_available)" "$(grep -c 'ERROR:  55P03' "$TMP/long.B.out")" "1"
if [ $((T1 - T0)) -ge 4500 ] && [ $((T1 - T0)) -lt 6900 ]; then ok "3: after about 5 s ($((T1 - T0)) ms)"; else bad "3: B returned after $((T1 - T0)) ms"; fi
wait "$PID"
check "3: A's adjustment committed alone; B wrote nothing" "$(( $(moves) - M0 ))/$(( $(records) - R0 ))/$(( $(onhand) - Q0 ))" "1/1/2"

# ═══ 4. Eight sessions, the same id, at once ══════════════════════════════
echo "== 4. eight sessions send one id at once"
M0="$(moves)"; R0="$(records)"; Q0="$(onhand)"
for n in 1 2 3 4 5 6 7 8; do
  ( as_user - "$(once_sql "$(opid 6)" 1)" > "$TMP/same8.$n.out" ) &
done
wait
FIRST=0; REPLAY=0
for n in 1 2 3 4 5 6 7 8; do
  case "$(ans same8 "$n" | jget replay)" in false) FIRST=$((FIRST + 1));; true) REPLAY=$((REPLAY + 1));; esac
done
check "4: exactly one first run and seven replays" "$FIRST/$REPLAY" "1/7"
check "4: one movement, one record, +1" "$(( $(moves) - M0 ))/$(( $(records) - R0 ))/$(( $(onhand) - Q0 ))" "1/1/1"

# ═══ 5. Eight sessions, eight ids, one item ═══════════════════════════════
echo "== 5. eight different ids on one item at once"
M0="$(moves)"; R0="$(records)"; Q0="$(onhand)"
for n in 1 2 3 4 5 6 7 8; do
  ( as_user - "$(once_sql "$(opid $((100 + n)))" "$n")" > "$TMP/diff8.$n.out" ) &
done
wait
APPLIED=0
for n in 1 2 3 4 5 6 7 8; do
  [ "$(ans diff8 "$n" | jget replay)" = "false" ] && APPLIED=$((APPLIED + 1))
done
check "5: all eight applied" "$APPLIED" "8"
check "5: eight movements, eight records, +36 (1+...+8)" "$(( $(moves) - M0 ))/$(( $(records) - R0 ))/$(( $(onhand) - Q0 ))" "8/8/36"

# ═══ 6. No retryable SQLSTATE anywhere ════════════════════════════════════
echo "== 6. no 40001 / 40P01, no deadlock"
check "6: no session saw 40001 or 40P01 or a deadlock" \
  "$(cat "$TMP"/*.out | grep -cE '40001|40P01|deadlock')" "0"

echo
if [ "$FAILS" -eq 0 ]; then
  echo "ALL CHECKS PASSED"
  exit 0
fi
echo "$FAILS CHECK(S) FAILED"
exit 1
