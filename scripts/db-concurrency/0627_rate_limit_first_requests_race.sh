#!/usr/bin/env bash
#
# Two-session checks of public.increment_rate_limit (the limiter's one
# counting step). Requests that are the first of a key arrive together: each
# must be answered and each must be counted. This proves, with real sessions:
#
#   1. A call that waits behind an open first call of the same key is
#      answered (no error), allowed, with a count of 2; one row, count 2.
#   2. Thirty sessions send the first request of one key at once, twenty
#      keys in a row: not one error, thirty answers each, every key ends at
#      a count of thirty (all counted), exactly one answer of count 1.
#   3. The same with the key's expired row still in the table (the window
#      ended, the row not yet removed): not one error, every call counted.
#   4. The cap holds: forty sessions at once on one new key with a limit of
#      ten: ten allowed, thirty refused, no error, a stored count of ten.
#
# LOCAL stack only (docker container supabase_db_stockpilot by default;
# CONTAINER=<name> for another local stack). Every key this script writes
# starts with race_check_0627: and is removed at the end.
# Exit status 0 = every check passed.
#
# Usage: bash scripts/db-concurrency/0627_rate_limit_first_requests_race.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -At)
TMP="$(mktemp -d)"

FAILS=0
ok()   { printf 'ok     %s\n' "$*"; }
bad()  { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
q() { "${PSQL[@]}" -c "$1" 2>&1; }
wait_sleeping() {
  local _ n
  for _ in $(seq 1 100); do
    n="$(q "select count(*) from pg_stat_activity where application_name = '$1' and wait_event = 'PgSleep'")"
    [ "$n" = "1" ] && return 0
    sleep 0.1
  done
  return 1
}
cleanup_rows() { q "delete from public.rate_limit_buckets where key like 'race_check_0627:%'" > /dev/null; }
# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() { cleanup_rows; rm -rf "$TMP"; }
trap cleanup EXIT

if [ "$(q "select to_regprocedure('public.increment_rate_limit(text, integer, integer)') is not null")" != "t" ]; then
  echo "needs public.increment_rate_limit"
  exit 1
fi
cleanup_rows
call_sql() { printf "set role service_role; select allowed || ':' || count from public.increment_rate_limit('%s', %s, %s);" "$1" "$2" "$3"; }

# ── 1. A call behind an open first call ────────────────────────────────────
K1="race_check_0627:1"
printf "set application_name = 'rl-holder-1';\nbegin;\n%s\nselect pg_sleep(2);\ncommit;\n" "$(call_sql "$K1" 10 60000)" \
  | "${PSQL[@]}" > "$TMP/1.h.out" 2>&1 &
H1=$!
if ! wait_sleeping rl-holder-1; then
  bad "1: the holder never reached pg_sleep"
else
  OUT="$(q "$(call_sql "$K1" 10 60000)" | tr '\n' ' ')"
  if [ "$OUT" = "true:2 " ]; then
    ok "1: the call behind an open first call was answered allowed with a count of 2"
  else
    bad "1: the call behind an open first call answered: $(printf '%s' "$OUT" | cut -c1-200)"
  fi
fi
wait "$H1"
ROW="$(q "select count from public.rate_limit_buckets where key = '$K1'")"
if [ "$ROW" = "2" ]; then ok "1: one row, count 2"; else bad "1: stored count '$ROW' (expected 2)"; fi

# ── 2. Thirty first requests at once, twenty keys ──────────────────────────
ERRS=0; WRONG=0; ONES_BAD=0
for k in $(seq 1 20); do
  K="race_check_0627:2:$k"
  PIDS=()
  for i in $(seq 1 30); do
    ( q "$(call_sql "$K" 1000 60000)" > "$TMP/2.$k.$i" ) &
    PIDS+=($!)
  done
  for p in "${PIDS[@]}"; do wait "$p"; done
  E="$(cat "$TMP"/2.$k.* | /usr/bin/grep -c 'ERROR' || true)"
  ERRS=$((ERRS + E))
  C="$(q "select count from public.rate_limit_buckets where key = '$K'")"
  [ "$C" = "30" ] || WRONG=$((WRONG + 1))
  N1="$(cat "$TMP"/2.$k.* | /usr/bin/grep -c '^true:1$' || true)"
  [ "$N1" = "1" ] || ONES_BAD=$((ONES_BAD + 1))
done
if [ "$ERRS" = "0" ] && [ "$WRONG" = "0" ] && [ "$ONES_BAD" = "0" ]; then
  ok "2: thirty first requests at once on each of twenty keys: no error, every key counted thirty, one answer of count 1 per key"
else
  bad "2: errors $ERRS, keys not at 30: $WRONG, keys without exactly one count-1 answer: $ONES_BAD"
fi

# ── 3. The expired row still in the table ──────────────────────────────────
ERRS=0; WRONG=0
for k in $(seq 1 10); do
  K="race_check_0627:3:$k"
  q "insert into public.rate_limit_buckets (key, count, window_started_at, window_ms, expires_at)
     values ('$K', 5, now() - interval '1 hour', 1000, now() - interval '1 hour')" > /dev/null
  PIDS=()
  for i in $(seq 1 30); do
    ( q "$(call_sql "$K" 1000 60000)" > "$TMP/3.$k.$i" ) &
    PIDS+=($!)
  done
  for p in "${PIDS[@]}"; do wait "$p"; done
  E="$(cat "$TMP"/3.$k.* | /usr/bin/grep -c 'ERROR' || true)"
  ERRS=$((ERRS + E))
  C="$(q "select count from public.rate_limit_buckets where key = '$K'")"
  [ "$C" = "30" ] || WRONG=$((WRONG + 1))
done
if [ "$ERRS" = "0" ] && [ "$WRONG" = "0" ]; then
  ok "3: thirty calls at once over an expired row, ten keys: no error, every key counted thirty"
else
  bad "3: errors $ERRS, keys not at 30: $WRONG"
fi

# ── 4. The cap holds ───────────────────────────────────────────────────────
K4="race_check_0627:4"
PIDS=()
for i in $(seq 1 40); do
  ( q "$(call_sql "$K4" 10 60000)" > "$TMP/4.$i" ) &
  PIDS+=($!)
done
for p in "${PIDS[@]}"; do wait "$p"; done
A="$(cat "$TMP"/4.* | /usr/bin/grep -c '^true:' || true)"
R="$(cat "$TMP"/4.* | /usr/bin/grep -c '^false:' || true)"
E="$(cat "$TMP"/4.* | /usr/bin/grep -c 'ERROR' || true)"
C="$(q "select count from public.rate_limit_buckets where key = '$K4'")"
if [ "$A" = "10" ] && [ "$R" = "30" ] && [ "$E" = "0" ] && [ "$C" = "10" ]; then
  ok "4: forty sessions at once, limit ten: ten allowed, thirty refused, no error, stored count ten"
else
  bad "4: allowed $A, refused $R, errors $E, stored count $C (expected 10:30:0:10)"
fi

if [ "$FAILS" -eq 0 ]; then
  echo "all checks passed"
else
  echo "$FAILS check(s) failed"
fi
exit "$FAILS"
