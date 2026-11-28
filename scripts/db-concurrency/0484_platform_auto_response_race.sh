#!/usr/bin/env bash
#
# Two-session checks of automatic response's decisions
# (supabase/migrations/*_platform_auto_response.sql). The decision, the
# follow-up, the undo, the setter, the sweep and the purge take one
# transaction advisory lock of their own, so one runs at a time, every cap is
# counted under it in the same transaction as the row it writes, and each
# gives up a wait after 2 s (the functions' own lock_timeout). This proves,
# with real sessions:
#
#   1. A decision that waits behind another (still open) gives up with 55P03
#      after about 2 s, and neither stores anything.
#   2. Record only, one slot of a kind's hour left: twenty sessions decide at
#      once on twenty targets; exactly one takes the slot (would_have,
#      record_only) and nineteen are would_have, cap_kind_hour without a
#      slot; the kind is not tripped (record only never trips).
#   3. On, one slot of a kind's hour left: twenty sessions at once; exactly
#      one acts, one finds the cap full and trips the kind (tripped: kind),
#      eighteen find it tripped (kind_tripped); the kind's trip is written
#      once; a later decision is kind_tripped; no mode and no all_off is
#      written, and no other kind is tripped.
#   4. A session's account cannot be read (another session holds auth.sessions
#      locked): the decision gives up that read after about 2 s and is
#      skipped, cannot_tell; the same ask once the lock is gone is clear.
#   5. Record only, one slot of all kinds' hour left (the global cap lowered
#      through the setter): twenty sessions at once on twenty sources; exactly
#      one takes the slot, nineteen are would_have, cap_global; no kind is
#      tripped.
#
# LOCAL stack only (docker container supabase_db_stockpilot by default;
# CONTAINER=<name> for another local stack, the migration scratch stack is
# supabase_db_spmig). It needs the head at or after this migration. The
# state row and the eight kinds are saved first and put back as they were at
# the end (as the tables' owner, the row guards set aside for that one
# transaction); every made-up id starts f048499, every source hash is
# md5('race-0484-' || n), and all of them (with their follow-ups, the change
# rows of the made-up console account, and the made-up accounts and
# sessions) are removed at the end.
# Exit status 0 = every check passed.
#
# Usage: bash scripts/db-concurrency/0484_platform_auto_response_race.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -At)
TMP="$(mktemp -d)"

FAILS=0
ok()   { printf 'ok     %s\n' "$*"; }
bad()  { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
q() { "${PSQL[@]}" -c "$1" 2>&1; }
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
# Made-up ids: organizations, restore points, accounts, sessions, signal rows.
ORG()  { printf 'f0484991-0000-4000-8000-%012d' "$1"; }
OBJ()  { printf 'f0484992-0000-4000-8000-%012d' "$1"; }
USR()  { printf 'f0484993-0000-4000-8000-%012d' "$1"; }
SES()  { printf 'f0484994-0000-4000-8000-%012d' "$1"; }
SIG()  { printf 'f0484995-0000-4000-8000-%012d' "$1"; }
ACTOR='f0484996-0000-4000-8000-000000000001'
WEB='{"armed": true, "signature_ok": true, "admin_clear": true}'
# md5 of a made-up text, as the SQL's md5() gives it.
md5hex() { python3 -c 'import hashlib, sys; print(hashlib.md5(sys.argv[1].encode()).hexdigest())' "$1"; }
WEB_SRC='{"armed": true, "signature_ok": true, "admin_clear": true, "admin_networks": ["'"$(md5hex race-0484-admin)"'"]}'
EMAILS="array['admin@example.test']"

ask_pause()   { printf '{"kind": "pause_auto_delete", "signal_reason": "sign_in_not_me", "signal_ref": "%s", "target_org_id": "%s", "params": {}, "life_seconds": 604800}' "$(SIG "$1")" "$(ORG "$1")"; }
ask_keep()    { printf '{"kind": "keep_restore_point", "signal_reason": "sign_in_not_me", "signal_ref": "%s", "target_org_id": "%s", "target_object_id": "%s", "params": {}, "life_seconds": 2592000}' "$(SIG "$1")" "$(ORG "$1")" "$(OBJ "$1")"; }
ask_end()     { printf '{"kind": "end_unexplained_session", "signal_reason": "sign_in_not_me", "signal_ref": "%s", "target_user_id": "%s", "target_session_id": "%s", "params": {}, "life_seconds": 0}' "$(SIG "$1")" "$(USR "$1")" "$(SES "$1")"; }
ask_source()  { printf '{"kind": "slow_public_source", "signal_reason": "public_order_paused", "signal_ref": "%s", "target_source_hash": "%s", "family": "public_order", "params": {"step": 1, "minutes": 5}, "life_seconds": 300}' "$MINUTE_REF" "$(HASH "$1")"; }
HASH() { md5hex "race-0484-$1"; }
# One decision as service_role, its answer as outcome/why_not/took_slot/tripped
# (or the error).
decide_sql() {
  printf "set role service_role; select (d ->> 'outcome') || '/' || coalesce(d ->> 'why_not', '-') || '/' || (d ->> 'took_slot') || '/' || coalesce(d ->> 'tripped', '-') from public.platform_auto_response_decide('%s'::jsonb, %s, '%s'::jsonb) d;" "$1" "$EMAILS" "${2:-$WEB}"
}
setter_sql() {
  printf "set role service_role; select coalesce('refused:' || (v ->> 'refused'), 'changed') from public.platform_auto_response_set('%s', %s) v;" "$ACTOR" "$1"
}
# The guards set aside for one transaction, as the tables' owner.
owner_sql() {
  printf "begin;
    alter table public.platform_auto_response_state disable trigger platform_auto_response_state_guard;
    alter table public.platform_auto_response_kinds disable trigger platform_auto_response_kinds_guard;
    alter table public.platform_auto_responses disable trigger platform_auto_responses_guard;
    alter table public.platform_auto_response_followups disable trigger platform_auto_response_followups_guard;
    alter table public.platform_auto_response_changes disable trigger platform_auto_response_changes_guard;
    alter table public.platform_auto_response_overflow disable trigger platform_auto_response_overflow_guard;
    %s
    alter table public.platform_auto_response_state enable trigger platform_auto_response_state_guard;
    alter table public.platform_auto_response_kinds enable trigger platform_auto_response_kinds_guard;
    alter table public.platform_auto_responses enable trigger platform_auto_responses_guard;
    alter table public.platform_auto_response_followups enable trigger platform_auto_response_followups_guard;
    alter table public.platform_auto_response_changes enable trigger platform_auto_response_changes_guard;
    alter table public.platform_auto_response_overflow enable trigger platform_auto_response_overflow_guard;
    commit;" "$1"
}
# Twenty answers of a set as counts 'answer=n' sorted.
tally() { cat "$TMP"/"$1".* | grep -v '^SET$' | LC_ALL=C sort | uniq -c | awk '{ printf "%s=%s ", $2, $1 }' | sed 's/ $//'; }

if [ "$(q "select to_regprocedure('public.platform_auto_response_decide(jsonb, text[], jsonb)') is not null")" != "t" ]; then
  echo "needs the head at or after the automatic response migration"
  exit 1
fi

SAVED_STATE="$(q "select to_jsonb(s) from public.platform_auto_response_state s")"
SAVED_KINDS="$(q "select jsonb_agg(to_jsonb(k)) from public.platform_auto_response_kinds k")"
case "$SAVED_STATE$SAVED_KINDS" in
  '{'*'}['*']') ;;
  *) echo "could not read the state row and the kinds: $SAVED_STATE $SAVED_KINDS"; exit 1 ;;
esac
MINE="(target_org_id::text like 'f048499%' or target_user_id::text like 'f048499%'
       or target_source_hash in (select md5('race-0484-' || g) from generate_series(1, 40) g))"
cleanup_rows() {
  q "$(owner_sql "delete from public.platform_auto_responses where $MINE;
                  delete from public.platform_auto_response_changes where actor_user_id = '$ACTOR';
                  delete from public.platform_auto_response_overflow where kind in ('pause_auto_delete', 'keep_restore_point', 'end_unexplained_session', 'slow_public_source') and hour >= date_trunc('hour', now()) - interval '2 hours';")" > /dev/null
  q "delete from auth.users where id::text like 'f048499%'" > /dev/null
}
# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() {
  cleanup_rows
  q "$(owner_sql "delete from public.platform_auto_response_kinds;
                  insert into public.platform_auto_response_kinds
                    select * from jsonb_populate_recordset(null::public.platform_auto_response_kinds, '$SAVED_KINDS'::jsonb);
                  delete from public.platform_auto_response_state;
                  insert into public.platform_auto_response_state
                    select * from jsonb_populate_record(null::public.platform_auto_response_state, '$SAVED_STATE'::jsonb);")" > /dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT
cleanup_rows

# A known start: all kinds off, none tripped, all-off not pressed, the
# default caps; the made-up console account and two accounts with a session.
q "$(owner_sql "update public.platform_auto_response_kinds
                   set mode = 'off', mode_changed_at = null, mode_changed_by = null, mode_change_id = null,
                       mode_signature = null, review_ref = null, record_only_since = null, tripped_at = null,
                       tripped_cap = null;
                update public.platform_auto_response_state
                   set all_off = false,
                       caps = '{\"account_per_day\": 2, \"global_per_hour\": 100, \"org_people_per_day\": 10, \"people_per_hour\": 20, \"record_rows_per_kind_hour\": 500}';")" > /dev/null
q "insert into auth.users (id, email, raw_user_meta_data) values
     ('$ACTOR', 'race-console-0484@example.test', '{}'::jsonb),
     ('$(USR 1)', 'race-person-1-0484@example.test', '{}'::jsonb),
     ('$(USR 2)', 'race-person-2-0484@example.test', '{}'::jsonb);
   insert into auth.sessions (id, user_id, created_at, updated_at) values
     ('$(SES 1)', '$(USR 1)', now(), now()), ('$(SES 2)', '$(USR 2)', now(), now());" > /dev/null
BUSY="$(q "select count(*) from public.platform_auto_responses where took_slot and decided_at > now() - interval '1 hour'")"
if [ "$BUSY" != "0" ]; then
  echo "the stack already has $BUSY decisions with a slot in the last hour: run on a fresh stack"
  exit 1
fi
for k in pause_auto_delete keep_restore_point end_unexplained_session slow_public_source; do
  R="$(q "$(setter_sql "'mode', '$k', '\"record_only\"'")" | grep -v '^SET$')"
  [ "$R" = "changed" ] || { echo "could not set $k to record only: $R"; exit 1; }
done
MINUTE_REF="$(q "select 'public_order_paused|' || to_char(date_trunc('minute', now()) at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI\"Z\"')")"

# ── 1. A waiting decision gives up after about 2 s ─────────────────────────
printf "set application_name = 'auto-response-holder-1';\nbegin;\n%s\nselect pg_sleep(4);\nrollback;\n" "$(decide_sql "$(ask_pause 1)")" \
  | "${PSQL[@]}" > "$TMP/1.h.out" 2>&1 &
H1=$!
if ! wait_sleeping auto-response-holder-1; then
  bad "1: the holder never reached pg_sleep"
else
  T0="$(now_ms)"
  OUT="$(q "$(decide_sql "$(ask_pause 2)")")"
  T1="$(now_ms)"
  if [[ "$OUT" == *"lock timeout"* ]] && [ $((T1 - T0)) -ge 1800 ] && [ $((T1 - T0)) -le 3500 ]; then
    ok "1: the waiting decision gave up after $((T1 - T0)) ms with a lock timeout"
  else
    bad "1: the waiting decision answered after $((T1 - T0)) ms: $(printf '%s' "$OUT" | tr '\n' ' ' | cut -c1-160)"
  fi
fi
wait "$H1"
HOLDER="$(grep -v '^SET$' "$TMP/1.h.out" | tr '\n' ' ')"
LEFT="$(q "select count(*) from public.platform_auto_responses where target_org_id in ('$(ORG 1)', '$(ORG 2)')")"
if [ "$LEFT" = "0" ] && [[ "$HOLDER" == "would_have/record_only/true/-"* ]]; then
  ok "1: the holder decided (would_have, record_only) and rolled back, the waiter gave up: no row stored"
else
  bad "1: holder answered '$HOLDER'; $LEFT rows stored"
fi

# ── 2. Record only, the last slot of a kind's hour ─────────────────────────
for n in 3 4; do q "$(decide_sql "$(ask_pause "$n")")" > /dev/null; done
PIDS=()
for i in $(seq 1 20); do
  ( q "$(decide_sql "$(ask_pause $((10 + i)))")" > "$TMP/2.$i" ) &
  PIDS+=($!)
done
for p in "${PIDS[@]}"; do wait "$p"; done
T2="$(tally 2)"
ROWS="$(q "select count(*) filter (where took_slot) || ':' || count(*) || ':' || (select coalesce(tripped_at::text, 'none') from public.platform_auto_response_kinds where kind = 'pause_auto_delete')
            from public.platform_auto_responses where kind = 'pause_auto_delete' and $MINE")"
if [ "$T2" = "would_have/cap_kind_hour/false/-=19 would_have/record_only/true/-=1" ] && [ "$ROWS" = "3:22:none" ]; then
  ok "2: record only, one slot left of 3: twenty at once, one took it, nineteen would_have cap_kind_hour; 3 slots, 22 rows, not tripped"
else
  bad "2: answers $T2 (expected one record_only with a slot, nineteen cap_kind_hour); slots:rows:tripped $ROWS (expected 3:22:none)"
fi

# ── 3. On, the last slot of a kind's hour: one acts, one trip ──────────────
q "$(owner_sql "update public.platform_auto_response_kinds set record_only_since = now() - interval '8 days' where kind = 'keep_restore_point';")" > /dev/null
CHANGED_AT="$(q "select to_char(date_trunc('milliseconds', now()) at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')")"
R="$(q "$(setter_sql "'mode', 'keep_restore_point', '\"on\"', null, now(), 'review-race-0484', repeat('a', 64), gen_random_uuid(), '$CHANGED_AT'::timestamptz")" | grep -v '^SET$')"
if [ "$R" != "changed" ]; then
  bad "3: could not turn keep_restore_point on: $R"
else
  for n in 1 2; do q "$(decide_sql "$(ask_keep "$n")")" > /dev/null; done
  PIDS=()
  for i in $(seq 1 20); do
    ( q "$(decide_sql "$(ask_keep $((10 + i)))")" > "$TMP/3.$i" ) &
    PIDS+=($!)
  done
  for p in "${PIDS[@]}"; do wait "$p"; done
  T3="$(tally 3)"
  LATER="$(q "$(decide_sql "$(ask_keep 40)")" | grep -v '^SET$')"
  ROWS="$(q "select count(*) filter (where outcome = 'acted') || ':' || count(*) filter (where took_slot) || ':' || count(*)
              from public.platform_auto_responses where kind = 'keep_restore_point' and $MINE")"
  KINDS="$(q "select string_agg(kind || '=' || mode || '/' || coalesce(tripped_cap, '-'), ',' order by kind) from public.platform_auto_response_kinds where tripped_at is not null or mode = 'on'")"
  ALLOFF="$(q "select all_off from public.platform_auto_response_state")"
  if [ "$T3" = "acted/-/true/-=1 would_have/cap_kind_hour/false/kind=1 would_have/kind_tripped/false/-=18" ] \
     && [ "$LATER" = "would_have/kind_tripped/false/-" ] && [ "$ROWS" = "3:3:23" ] \
     && [ "$KINDS" = "keep_restore_point=on/cap_kind_hour" ] && [ "$ALLOFF" = "f" ]; then
    ok "3: on, one slot left of 3: twenty at once, one acted, one tripped the kind, eighteen kind_tripped; later kind_tripped; 3 acted, 23 rows; only this kind tripped, still on, all-off not pressed"
  else
    bad "3: answers $T3; later $LATER; acted:slots:rows $ROWS (expected 3:3:23); kinds tripped or on $KINDS (expected keep_restore_point=on/cap_kind_hour); all_off $ALLOFF"
  fi
fi

# ── 4. An account that cannot be read is cannot_tell ───────────────────────
printf "set application_name = 'auto-response-holder-4';\nbegin;\nlock table auth.sessions in access exclusive mode;\nselect pg_sleep(4);\nrollback;\n" \
  | "${PSQL[@]}" > "$TMP/4.h.out" 2>&1 &
H4=$!
if ! wait_sleeping auto-response-holder-4; then
  bad "4: the holder never reached pg_sleep: $(tr '\n' ' ' < "$TMP/4.h.out" | cut -c1-160)"
  wait "$H4"
else
  T0="$(now_ms)"
  OUT="$(q "$(decide_sql "$(ask_end 2)")" | grep -v '^SET$')"
  T1="$(now_ms)"
  wait "$H4"
  AFTER="$(q "$(decide_sql "$(ask_end 2)")" | grep -v '^SET$')"
  OTHER="$(q "$(decide_sql "$(ask_end 1)")" | grep -v '^SET$')"
  if [ "$OUT" = "skipped/cannot_tell/false/-" ] && [ $((T1 - T0)) -ge 1800 ] && [ $((T1 - T0)) -le 3500 ] \
     && [ "$AFTER" = "would_have/record_only/true/-" ] && [ "$OTHER" = "would_have/record_only/true/-" ]; then
    ok "4: with auth.sessions locked the decision gave up the read after $((T1 - T0)) ms: skipped, cannot_tell; once free the same ask and another were clear (record_only)"
  else
    bad "4: locked: '$OUT' after $((T1 - T0)) ms (expected skipped/cannot_tell/false/- after about 2 s); after: '$AFTER'; another: '$OTHER'"
  fi
fi

# ── 5. Record only, the last slot of all kinds' hour ───────────────────────
SLOTS="$(q "select count(*) from public.platform_auto_responses where took_slot and decided_at > now() - interval '1 hour'")"
R="$(q "$(setter_sql "'global_per_hour', null, '$((SLOTS + 1))'")" | grep -v '^SET$')"
if [ "$R" != "changed" ]; then
  bad "5: could not lower the global cap to $((SLOTS + 1)): $R"
else
  PIDS=()
  for i in $(seq 1 20); do
    ( q "$(decide_sql "$(ask_source "$i")" "$WEB_SRC")" > "$TMP/5.$i" ) &
    PIDS+=($!)
  done
  for p in "${PIDS[@]}"; do wait "$p"; done
  T5="$(tally 5)"
  ROWS="$(q "select count(*) filter (where took_slot) || ':' || count(*) from public.platform_auto_responses where kind = 'slow_public_source' and $MINE")"
  TRIPS="$(q "select coalesce(string_agg(kind, ','), 'none') from public.platform_auto_response_kinds where tripped_at is not null and kind <> 'keep_restore_point'")"
  if [ "$T5" = "would_have/cap_global/false/-=19 would_have/record_only/true/-=1" ] && [ "$ROWS" = "1:20" ] && [ "$TRIPS" = "none" ]; then
    ok "5: record only, one slot left of all kinds' $((SLOTS + 1)): twenty sources at once, one took it, nineteen would_have cap_global; no new trip"
  else
    bad "5: answers $T5 (expected one record_only with a slot, nineteen cap_global); slots:rows $ROWS (expected 1:20); other kinds tripped $TRIPS"
  fi
fi

if [ "$FAILS" -eq 0 ]; then
  echo "all checks passed"
else
  echo "$FAILS check(s) failed"
fi
exit "$FAILS"
