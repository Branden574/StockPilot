#!/usr/bin/env bash
#
# Two runs of the export drain's cron settle the same noted event at the same
# time (migration 0528, docket B85): queue_missed_export_event is called for
# one pending row by two sessions at once. Exactly one records the event.
#
#   1.  The first session records it and keeps its transaction open; the
#       second waits on the row (it does not read the row as pending and
#       record a second event).
#   2.  When the first commits, the second answers 'settled' and records
#       nothing: the export queue holds one event for the key, with the
#       first session's payload, and the noted row is 'queued'.
#   3.  The same when the first session rolls back instead: the second
#       then records it itself ('queued'), once.
#   4.  The made-up rows are removed afterwards.
#
# Needs 0528 applied. LOCAL stack only (docker container
# supabase_db_stockpilot unless CONTAINER names another). Made-up rows in the
# namespace 0528c000, committed for the run and deleted at the end. Exit
# status 0 = every check passed.
#
# Usage: bash scripts/db-concurrency/0528_two_runs_one_event.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
TMP="$(mktemp -d)"

ORG='0528c000-0000-0000-0000-00000000000a'
PO1='0528c000-0000-0000-0000-000000000201'
PO2='0528c000-0000-0000-0000-000000000202'
M1='0528c000-0000-0000-0000-000000000301'
M2='0528c000-0000-0000-0000-000000000302'

FAILS=0
ok()   { printf 'ok     %s\n' "$*"; }
bad()  { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
q() { "${PSQL[@]}" -c "$1"; }
wait_event() { # wait_event <application_name> <wait_event or wait_event_type>
  local _ n
  for _ in $(seq 1 100); do
    n="$(q "select count(*) from pg_stat_activity where application_name = '$1' and (wait_event = '$2' or wait_event_type = '$2')")"
    [ "$n" = "1" ] && return 0
    sleep 0.1
  done
  return 1
}
remove_rows() {
  q "delete from public.outbox_events where organization_id = '$ORG';
     delete from public.missed_export_events where organization_id = '$ORG';
     delete from public.purchase_orders where organization_id = '$ORG';
     delete from public.organizations where id = '$ORG';" > /dev/null 2>&1
}
# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() { wait 2> /dev/null; remove_rows; rm -rf "$TMP"; }
trap cleanup EXIT

if [ "$(q "select coalesce(to_regprocedure('public.queue_missed_export_event(uuid,jsonb)')::text, 'none')")" = "none" ]; then
  echo "needs migration 0528 applied"; exit 1
fi

remove_rows
q "insert into public.organizations (id, name, slug) values ('$ORG', 'B85 Two Runs', 'b85-two-runs');
   insert into public.purchase_orders (id, organization_id, po_number, status, ordered_at) values
     ('$PO1', '$ORG', 'B85-TR-01', 'ordered', now()), ('$PO2', '$ORG', 'B85-TR-02', 'ordered', now());
   insert into public.missed_export_events (id, organization_id, topic, aggregate_id, missed_at) values
     ('$M1', '$ORG', 'purchase_order.ordered', '$PO1', now()), ('$M2', '$ORG', 'purchase_order.ordered', '$PO2', now());" \
  || { echo "could not write the made-up rows"; exit 1; }

# As the service role's request reaches the database: the role and its claim.
AS_SERVICE="select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', true), set_config('request.jwt.claim.role', 'service_role', true), set_config('role', 'service_role', true);"

two_runs() { # two_runs <label> <marker id> <commit|rollback>
  local label="$1" mid="$2" end="$3" first second
  printf "set application_name = '0528-first-%s';\nbegin;\n%s\nselect 'FIRST|' || public.queue_missed_export_event('%s', '{\"by\": \"first\"}'::jsonb);\nreset role;\nselect pg_sleep(2);\n%s;\n" \
    "$label" "$AS_SERVICE" "$mid" "$end" | "${PSQL[@]}" > "$TMP/$label.first.out" 2>&1 &
  first=$!
  wait_event "0528-first-$label" PgSleep || bad "$label: the first session never reached its pause"
  printf "set application_name = '0528-second-%s';\nbegin;\n%s\nselect 'SECOND|' || public.queue_missed_export_event('%s', '{\"by\": \"second\"}'::jsonb);\ncommit;\n" \
    "$label" "$AS_SERVICE" "$mid" | "${PSQL[@]}" > "$TMP/$label.second.out" 2>&1 &
  second=$!
  if wait_event "0528-second-$label" Lock; then
    ok "$label: while the first session's transaction is open, the second waits on the noted row"
  else
    bad "$label: the second session did not wait on the row: $(tr '\n' ' ' < "$TMP/$label.second.out" | cut -c1-200)"
  fi
  wait "$first" "$second"
}

# ── 1, 2. The first commits ──────────────────────────────────────────────
two_runs commit "$M1" commit
a="$(grep -o 'FIRST|.*' "$TMP/commit.first.out")"; b="$(grep -o 'SECOND|.*' "$TMP/commit.second.out")"
got="$a $b $(q "select count(*) || '|' || min(payload::text) from public.outbox_events where organization_id = '$ORG' and aggregate_id = '$PO1'") $(q "select status from public.missed_export_events where id = '$M1'")"
want='FIRST|queued SECOND|settled 1|{"by": "first"} queued'
if [ "$got" = "$want" ]; then
  ok "commit: the first recorded the event, the second answered settled; one event, the first payload; the row is queued"
else
  bad "commit: got: $got"
fi

# ── 3. The first rolls back ──────────────────────────────────────────────
two_runs rollback "$M2" rollback
a="$(grep -o 'FIRST|.*' "$TMP/rollback.first.out")"; b="$(grep -o 'SECOND|.*' "$TMP/rollback.second.out")"
got="$a $b $(q "select count(*) || '|' || min(payload::text) from public.outbox_events where organization_id = '$ORG' and aggregate_id = '$PO2'") $(q "select status from public.missed_export_events where id = '$M2'")"
want='FIRST|queued SECOND|queued 1|{"by": "second"} queued'
if [ "$got" = "$want" ]; then
  ok "rollback: the first's work was undone and the second recorded the event itself; one event; the row is queued"
else
  bad "rollback: got: $got"
fi

# ── 4. Clean ─────────────────────────────────────────────────────────────
remove_rows
left="$(q "select (select count(*) from public.organizations where id = '$ORG') + (select count(*) from public.outbox_events where organization_id = '$ORG') + (select count(*) from public.missed_export_events where organization_id = '$ORG')")"
if [ "$left" = "0" ]; then ok "clean: the made-up rows are removed"; else bad "clean: $left row(s) left"; fi

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"; exit 1
