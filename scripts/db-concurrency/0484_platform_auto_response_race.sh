#!/usr/bin/env bash
#
# Two-session checks of automatic response's decisions
# (supabase/migrations/*_platform_auto_response.sql). A decision of a kind
# that is not off, and the setter's unsafe directions, take one transaction
# advisory lock of their own, so one runs at a time and every cap is counted
# under it in the same transaction as the row it writes; each gives up a wait
# after 2 s (the functions' own lock_timeout). Pressing all-off, lowering a
# mode or a cap, an undo, a decision of a kind that is off and the reads take
# no such lock; the sweep and the purge only try their own. This proves, with
# real sessions:
#
#   1. A decision that waits behind another (still open) gives up with 55P03
#      after about 2 s, and neither stores anything.
#   2. Record only, one slot of a kind's hour left (end_unexplained_session:
#      a preservation's hour is one organization's, so it is not the kind for
#      this): twenty sessions decide at once on twenty targets; exactly one
#      takes the slot (would_have, record_only) and nineteen find the shadow
#      tally full (shadow_cap_kind_hour) without a slot; nothing is tripped.
#   3. A session's account cannot be read (another session holds
#      auth.sessions locked): the decision gives up that read after about
#      2 s and is skipped, cannot_tell; the same ask once the lock is gone is
#      clear.
#   4. The sources' pool: slow_public_source on, its hour lowered to 3, two
#      used: twenty sessions at once on twenty sources; exactly one acts, one
#      finds the kind's hour full and trips it, eighteen find it tripped; no
#      other kind is tripped.
#   5. The people's pool: prove_again_export_burst on, the people's hour
#      lowered to 3, two used: twenty at once; exactly one acts, one finds the
#      pool full and trips the people kinds that are on, eighteen find it
#      tripped. Only that kind is tripped (the source kind keeps its own trip
#      of check 4); a people kind in record only records shadow_cap_pool and
#      is not tripped; the member's own "not me" kind (in no pool) and a
#      preservation, both on, still act.
#   6. Break-glass never waits: while another session holds the decisions'
#      lock (as a slow or stuck decision would), a decision of a kind that is
#      off, an undo, lowering a cap, lowering a mode, pressing all-off, the
#      reads, the sweep and the purge each answer in under 500 ms; a decision
#      of a kind that is not off and a cap raised give up after about 2 s
#      (55P03). While another session holds the sweep's lock, the sweep and
#      the purge answer busy at once.
#   7. A preservation's hour is one organization's: keep_restore_point on,
#      its hour lowered to 1 (a preservation lowered needs a fresh code) and
#      its 24 hours raised to 2; twenty mass mutations of one organization at
#      once, and one of another organization among them: the flooding
#      organization gets one restore point and nineteen cap_kind_hour, the
#      other organization's is decided and acts; nothing trips or flags.
#   8. An undo and an applied of one decision: while one session's undo is
#      open, another's applied waits for it and is then refused
#      (already_undone); while one session's applied is open, another's undo
#      waits for it and then lands after it. Never an applied after an undo.
#   9. The membership read of a "not me" decision that names an
#      organization: while another session holds the account's membership
#      row locked (as an open change of the member's role would), the
#      decision answers at once and acts; only a table lock no API role can
#      take (ACCESS EXCLUSIVE on organization_members) makes it wait, and it
#      gives up after about 2 s: skipped, cannot_tell.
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

ask_pause()   { printf '{"kind": "pause_auto_delete", "signal_reason": "mass_mutation", "signal_ref": "%s", "target_org_id": "%s", "params": {}, "life_seconds": 604800}' "$(SIG "$1")" "$(ORG "$1")"; }
ask_keep()    { printf '{"kind": "keep_restore_point", "signal_reason": "mass_mutation", "signal_ref": "%s", "target_org_id": "%s", "target_object_id": "%s", "params": {}, "life_seconds": 2592000}' "$(SIG "$1")" "$(ORG "$1")" "$(OBJ "$1")"; }
ask_place()   { printf '{"kind": "prove_again_new_place", "signal_reason": "sign_in_new_device", "signal_ref": "%s", "target_user_id": "%s", "target_session_id": "%s", "params": {}, "life_seconds": 86400}' "$(SIG "$1")" "$(USR "$1")" "$(SES "$1")"; }
ask_end()     { printf '{"kind": "end_unexplained_session", "signal_reason": "passkey_unexplained_sign_in", "signal_ref": "%s", "target_user_id": "%s", "target_session_id": "%s", "params": {}, "life_seconds": 0}' "$(SIG "$1")" "$(USR "$1")" "$(SES "$1")"; }
ask_export()  { printf '{"kind": "prove_again_export_burst", "signal_reason": "security.export_rate_limited", "signal_ref": "%s", "target_user_id": "%s", "params": {}, "life_seconds": 3600}' "$(SIG "$1")" "$(USR "$1")"; }
ask_code()    { printf '{"kind": "require_code_after_not_me", "signal_reason": "sign_in_not_me", "signal_ref": "%s", "target_user_id": "%s", "params": {}, "life_seconds": 604800}' "$(SIG "$1")" "$(USR "$1")"; }
ask_hold()    { printf '{"kind": "hold_invites_after_not_me", "signal_reason": "sign_in_not_me", "signal_ref": "%s", "target_user_id": "%s", "params": {}, "life_seconds": 604800}' "$(SIG "$1")" "$(USR "$1")"; }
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
# A kind record only, its 7 days moved back (as the owner).
record_only() {
  local r
  r="$(q "$(setter_sql "'mode', '$1', '\"record_only\"'")" | grep -v '^SET$')"
  [ "$r" = "changed" ] || { echo "could not set $1 to record only: $r"; return 1; }
  q "$(owner_sql "update public.platform_auto_response_kinds set record_only_since = now() - interval '8 days' where kind = '$1';")" > /dev/null
}
# A kind on through the setter (a made-up signature: the database stores it,
# the web would check it), then its change moved 73 hours back so the next
# kind may go on too (one at a time).
turn_on() {
  local r
  record_only "$1" || return 1
  r="$(q "$(setter_sql "'mode', '$1', '\"on\"', null, now(), 'REVIEW-0484', repeat('a', 64), gen_random_uuid(), date_trunc('milliseconds', now())")" | grep -v '^SET$')"
  [ "$r" = "changed" ] || { echo "could not turn $1 on: $r"; return 1; }
  q "$(owner_sql "update public.platform_auto_response_changes set changed_at = changed_at - interval '73 hours' where actor_user_id = '$ACTOR' and name = 'mode' and new_value = '\"on\"';")" > /dev/null
}
# Twenty answers of a set as counts 'answer=n' sorted.
tally() { cat "$TMP"/"$1".* | grep -v '^SET$' | LC_ALL=C sort | uniq -c | awk '{ printf "%s=%s ", $2, $1 }' | sed 's/ $//'; }
# One call in a session of its own: its answer (first line) and how long it took.
timed() {
  local t0 t1 out
  t0="$(now_ms)"
  out="$(q "$1" | grep -v '^SET$' | head -1)"
  t1="$(now_ms)"
  printf '%s|%s' "$((t1 - t0))" "$out"
}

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
       or target_source_hash in (select md5('race-0484-' || g) from generate_series(1, 100) g))"
RACE_ORG='f0484996-0000-4000-8000-000000000001' 
cleanup_rows() {
  q "$(owner_sql "delete from public.platform_auto_responses where $MINE;
                  delete from public.platform_auto_response_changes where actor_user_id = '$ACTOR';
                  delete from public.platform_auto_response_overflow where hour >= date_trunc('hour', now()) - interval '2 hours';")" > /dev/null
  q "delete from auth.users where id::text like 'f048499%'" > /dev/null
  q "delete from public.organizations where id = '$RACE_ORG'" > /dev/null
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

# A known start: all kinds off, none tripped, all-off not pressed and never
# released, the default caps; the made-up console account and sixty
# accounts, each with a session.
q "$(owner_sql "update public.platform_auto_response_kinds
                   set mode = 'off', mode_changed_at = null, mode_changed_by = null, mode_change_id = null,
                       mode_signature = null, mode_epoch = null, review_ref = null, record_only_since = null,
                       tripped_at = null, tripped_cap = null, runaway_at = null;
                update public.platform_auto_response_state
                   set all_off = false, all_off_at = null, all_off_by = null, all_off_via = null, all_off_released_at = null,
                       caps = '{\"org_people_per_day\": 10, \"people_per_hour\": 20, \"preserve_runaway_per_hour\": 100, \"source_per_hour\": 250}';")" > /dev/null
q "insert into auth.users (id, email, raw_user_meta_data)
     select '$ACTOR'::uuid, 'race-console-0484@example.test', '{}'::jsonb
     union all
     select ('f0484993-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, 'race-person-' || g || '-0484@example.test', '{}'::jsonb
       from generate_series(1, 60) g;
   insert into auth.sessions (id, user_id, created_at, updated_at)
     select ('f0484994-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
            ('f0484993-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, now(), now()
       from generate_series(1, 60) g;" > /dev/null
BUSY="$(q "select count(*) from public.platform_auto_responses where took_slot and decided_at > now() - interval '1 hour'")"
if [ "$BUSY" != "0" ]; then
  echo "the stack already has $BUSY decisions with a slot in the last hour: run on a fresh stack"
  exit 1
fi
for k in pause_auto_delete end_unexplained_session prove_again_new_place; do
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

# ── 2. Record only, the last slot of a kind's hour: the shadow tally ───────
for n in 3 4; do q "$(decide_sql "$(ask_end "$n")")" > /dev/null; done
PIDS=()
for i in $(seq 1 20); do
  ( q "$(decide_sql "$(ask_end $((10 + i)))")" > "$TMP/2.$i" ) &
  PIDS+=($!)
done
for p in "${PIDS[@]}"; do wait "$p"; done
T2="$(tally 2)"
ROWS="$(q "select count(*) filter (where took_slot) || ':' || count(*) || ':' || (select count(*) from public.platform_auto_response_kinds where tripped_at is not null)
            from public.platform_auto_responses where kind = 'end_unexplained_session' and $MINE")"
if [ "$T2" = "would_have/record_only/true/-=1 would_have/shadow_cap_kind_hour/false/-=19" ] && [ "$ROWS" = "3:22:0" ]; then
  ok "2: record only, one slot left of 3: twenty at once, one took it, nineteen found the shadow tally full; 3 slots, 22 rows, nothing tripped"
else
  bad "2: answers $T2 (expected one record_only with a slot, nineteen shadow_cap_kind_hour); slots:rows:tripped $ROWS (expected 3:22:0)"
fi

# ── 3. An account that cannot be read is cannot_tell ───────────────────────
printf "set application_name = 'auto-response-holder-3';\nbegin;\nlock table auth.sessions in access exclusive mode;\nselect pg_sleep(4);\nrollback;\n" \
  | "${PSQL[@]}" > "$TMP/3.h.out" 2>&1 &
H3=$!
if ! wait_sleeping auto-response-holder-3; then
  bad "3: the holder never reached pg_sleep: $(tr '\n' ' ' < "$TMP/3.h.out" | cut -c1-160)"
  wait "$H3"
else
  T0="$(now_ms)"
  OUT="$(q "$(decide_sql "$(ask_place 2)")" | grep -v '^SET$')"
  T1="$(now_ms)"
  wait "$H3"
  AFTER="$(q "$(decide_sql "$(ask_place 2)")" | grep -v '^SET$')"
  OTHER="$(q "$(decide_sql "$(ask_place 1)")" | grep -v '^SET$')"
  if [ "$OUT" = "skipped/cannot_tell/false/-" ] && [ $((T1 - T0)) -ge 1800 ] && [ $((T1 - T0)) -le 3500 ] \
     && [ "$AFTER" = "would_have/record_only/true/-" ] && [ "$OTHER" = "would_have/record_only/true/-" ]; then
    ok "3: with auth.sessions locked the decision gave up the read after $((T1 - T0)) ms: skipped, cannot_tell; once free the same ask and another were clear (record_only)"
  else
    bad "3: locked: '$OUT' after $((T1 - T0)) ms (expected skipped/cannot_tell/false/- after about 2 s); after: '$AFTER'; another: '$OTHER'"
  fi
fi

# ── 4. The sources' pool: the kind's own hour trips the kind only ──────────
if ! turn_on slow_public_source; then
  bad "4: could not turn slow_public_source on"
else
  R="$(q "$(setter_sql "'per_hour', 'slow_public_source', '3'")" | grep -v '^SET$')"
  for n in 1 2; do q "$(decide_sql "$(ask_source "$n")" "$WEB_SRC")" > /dev/null; done
  PIDS=()
  for i in $(seq 1 20); do
    ( q "$(decide_sql "$(ask_source $((10 + i)))" "$WEB_SRC")" > "$TMP/4.$i" ) &
    PIDS+=($!)
  done
  for p in "${PIDS[@]}"; do wait "$p"; done
  T4="$(tally 4)"
  ROWS="$(q "select count(*) filter (where outcome = 'acted') || ':' || count(*) from public.platform_auto_responses where kind = 'slow_public_source' and $MINE")"
  KINDS="$(q "select string_agg(kind || '=' || mode || '/' || tripped_cap, ',' order by kind) from public.platform_auto_response_kinds where tripped_at is not null")"
  if [ "$R" = "changed" ] && [ "$T4" = "acted/-/true/-=1 would_have/cap_kind_hour/false/kind=1 would_have/kind_tripped/false/-=18" ] \
     && [ "$ROWS" = "3:22" ] && [ "$KINDS" = "slow_public_source=on/cap_kind_hour" ]; then
    ok "4: sources, one slot left of the kind's 3: twenty at once, one acted, one tripped the kind, eighteen kind_tripped; 3 acted of 22 rows; no other kind tripped"
  else
    bad "4: lowered: $R; answers $T4; acted:rows $ROWS (expected 3:22); tripped $KINDS (expected slow_public_source=on/cap_kind_hour)"
  fi
fi

# ── 5. The people's pool: its hour trips its kinds that are on, only ───────
if ! turn_on prove_again_export_burst || ! turn_on keep_restore_point || ! turn_on require_code_after_not_me; then
  bad "5: could not set the kinds up"
else
  R="$(q "$(setter_sql "'people_per_hour', null, '3'")" | grep -v '^SET$')"
  for n in 1 2; do q "$(decide_sql "$(ask_export "$n")")" > /dev/null; done
  PIDS=()
  for i in $(seq 1 20); do
    ( q "$(decide_sql "$(ask_export $((10 + i)))")" > "$TMP/5.$i" ) &
    PIDS+=($!)
  done
  for p in "${PIDS[@]}"; do wait "$p"; done
  T5="$(tally 5)"
  SHADOW="$(q "$(decide_sql "$(ask_place 39)")" | grep -v '^SET$')"
  CODE="$(q "$(decide_sql "$(ask_code 40)")" | grep -v '^SET$')"
  KEEP="$(q "$(decide_sql "$(ask_keep 41)")" | grep -v '^SET$')"
  ROWS="$(q "select count(*) filter (where outcome = 'acted') || ':' || count(*) from public.platform_auto_responses where kind = 'prove_again_export_burst' and $MINE")"
  KINDS="$(q "select string_agg(kind || '=' || mode || '/' || tripped_cap, ',' order by kind) from public.platform_auto_response_kinds where tripped_at is not null")"
  if [ "$R" = "changed" ] && [ "$T5" = "acted/-/true/-=1 would_have/cap_pool/false/pool=1 would_have/kind_tripped/false/-=18" ] \
     && [ "$SHADOW" = "would_have/shadow_cap_pool/false/-" ] && [ "$CODE" = "acted/-/true/-" ] && [ "$KEEP" = "acted/-/true/-" ] \
     && [ "$ROWS" = "3:22" ] && [ "$KINDS" = "prove_again_export_burst=on/cap_pool,slow_public_source=on/cap_kind_hour" ]; then
    ok "5: people, one slot left of the pool's 3: twenty at once, one acted, one tripped the pool, eighteen kind_tripped; a people kind in record only recorded shadow_cap_pool untripped; the not-me code requirement (in no pool) and a preservation acted; only the export kind newly tripped"
  else
    bad "5: lowered: $R; answers $T5; record only: $SHADOW; not me: $CODE; preservation: $KEEP; acted:rows $ROWS (expected 3:22); tripped $KINDS"
  fi
fi

# ── 6. Break-glass never waits on a decision ───────────────────────────────
UNDO_ID="$(q "select id from public.platform_auto_responses where kind = 'prove_again_export_burst' and outcome = 'acted' and $MINE order by decided_at limit 1")"
printf "set application_name = 'auto-response-holder-6';\nselect pg_advisory_lock(4840001);\nselect pg_sleep(12);\nselect pg_advisory_unlock(4840001);\n" \
  | "${PSQL[@]}" > "$TMP/6.h.out" 2>&1 &
H6=$!
if ! wait_sleeping auto-response-holder-6; then
  bad "6: the holder never reached pg_sleep: $(tr '\n' ' ' < "$TMP/6.h.out" | cut -c1-160)"
  wait "$H6"
else
  A_OFF="$(timed "$(decide_sql "$(ask_hold 42)")")"
  A_UNDO="$(timed "set role service_role; select coalesce('refused:' || (v ->> 'refused'), 'undone:' || (v ->> 'undone')) from public.platform_auto_response_undo('$ACTOR', '$UNDO_ID') v;")"
  A_CAP="$(timed "$(setter_sql "'per_target_day', 'prove_again_export_burst', '1'")")"
  A_MODE="$(timed "$(setter_sql "'mode', 'slow_public_source', '\"record_only\"'")")"
  A_READS="$(timed "set role service_role; select (public.platform_auto_response_in_force('prove_again_export_burst', '{\"user_id\": \"$(USR 1)\"}'::jsonb, $EMAILS) ->> 'refused') is null and (public.platform_auto_response_kinds_read() ->> 'refused') is null and (public.platform_auto_response_list() ->> 'refused') is null;")"
  A_SWEEP="$(timed "set role service_role; select (s ->> 'busy') from public.platform_auto_response_sweep() s;")"
  A_PURGE="$(timed "set role service_role; select (p ->> 'busy') from public.platform_auto_response_purge() p;")"
  A_PRESS="$(timed "$(setter_sql "'all_off', null, 'true'")")"
  W_DECIDE="$(timed "$(decide_sql "$(ask_code 43)")")"
  W_RAISE="$(timed "$(setter_sql "'people_per_hour', null, '20', null, now()")")"
  STATE="$(q "select all_off || '/' || all_off_via from public.platform_auto_response_state")"
  wait "$H6"
  FAST=1
  for a in "$A_OFF" "$A_UNDO" "$A_CAP" "$A_MODE" "$A_READS" "$A_SWEEP" "$A_PURGE" "$A_PRESS"; do
    [ "${a%%|*}" -lt 500 ] || FAST=0
  done
  ANS="${A_OFF#*|},${A_UNDO#*|},${A_CAP#*|},${A_MODE#*|},${A_READS#*|},${A_SWEEP#*|},${A_PURGE#*|},${A_PRESS#*|}"
  WAITED=1
  for w in "$W_DECIDE" "$W_RAISE"; do
    { [ "${w%%|*}" -ge 1800 ] && [ "${w%%|*}" -le 3500 ] && [[ "${w#*|}" == *"lock timeout"* ]]; } || WAITED=0
  done
  if [ "$FAST" = "1" ] && [ "$ANS" = "skipped/kind_off/false/-,undone:1,changed,changed,t,false,false,changed" ] \
     && [ "$WAITED" = "1" ] && [ "$STATE" = "true/console" ]; then
    ok "6: with the decisions' lock held elsewhere: an off kind's decision, an undo, a cap lowered, a mode lowered, the reads, the sweep, the purge and the all-off press answered in ${A_OFF%%|*}, ${A_UNDO%%|*}, ${A_CAP%%|*}, ${A_MODE%%|*}, ${A_READS%%|*}, ${A_SWEEP%%|*}, ${A_PURGE%%|*}, ${A_PRESS%%|*} ms; a decision of a kind that is on and a cap raised gave up after ${W_DECIDE%%|*} and ${W_RAISE%%|*} ms (55P03)"
  else
    bad "6: fast answers $ANS (expected skipped/kind_off/false/-,undone:1,changed,changed,t,false,false,changed) in ms ${A_OFF%%|*},${A_UNDO%%|*},${A_CAP%%|*},${A_MODE%%|*},${A_READS%%|*},${A_SWEEP%%|*},${A_PURGE%%|*},${A_PRESS%%|*}; waiting: '$W_DECIDE' '$W_RAISE'; state $STATE"
  fi
fi
printf "set application_name = 'auto-response-holder-6b';\nselect pg_advisory_lock(4840002);\nselect pg_sleep(4);\nselect pg_advisory_unlock(4840002);\n" \
  | "${PSQL[@]}" > "$TMP/6b.h.out" 2>&1 &
H6B=$!
if ! wait_sleeping auto-response-holder-6b; then
  bad "6: the sweep's holder never reached pg_sleep"
  wait "$H6B"
else
  B_SWEEP="$(timed "set role service_role; select (s ->> 'busy') || '/' || (s ->> 'lapsed') from public.platform_auto_response_sweep() s;")"
  B_PURGE="$(timed "set role service_role; select (p ->> 'busy') || '/' || (p ->> 'deleted') from public.platform_auto_response_purge() p;")"
  wait "$H6B"
  if [ "${B_SWEEP#*|}" = "true/0" ] && [ "${B_PURGE#*|}" = "true/0" ] && [ "${B_SWEEP%%|*}" -lt 500 ] && [ "${B_PURGE%%|*}" -lt 500 ]; then
    ok "6: with the sweep's lock held elsewhere, the sweep and the purge answered busy in ${B_SWEEP%%|*} and ${B_PURGE%%|*} ms and did nothing"
  else
    bad "6: sweep '$B_SWEEP', purge '$B_PURGE' (expected true/0 each, under 500 ms)"
  fi
fi

# ── 7. A preservation's hour is one organization's ─────────────────────────
ask_keep_obj() { printf '{"kind": "keep_restore_point", "signal_reason": "mass_mutation", "signal_ref": "%s", "target_org_id": "%s", "target_object_id": "%s", "params": {}, "life_seconds": 2592000}' "$(SIG "$3")" "$(ORG "$1")" "$(OBJ "$2")"; }
REL="$(q "$(setter_sql "'all_off', null, 'false', null, now()")" | grep -v '^SET$')"
LOWER_NO_CODE="$(q "$(setter_sql "'per_hour', 'keep_restore_point', '1'")" | grep -v '^SET$')"
LOWER="$(q "$(setter_sql "'per_hour', 'keep_restore_point', '1', null, now()")" | grep -v '^SET$')"
RAISE="$(q "$(setter_sql "'per_target_day', 'keep_restore_point', '2', null, now()")" | grep -v '^SET$')"
PIDS=()
for i in $(seq 1 20); do
  ( q "$(decide_sql "$(ask_keep_obj 70 $((700 + i)) $((700 + i)))")" > "$TMP/7.$i" ) &
  PIDS+=($!)
  if [ "$i" = "10" ]; then
    ( T0="$(now_ms)"; OUT="$(q "$(decide_sql "$(ask_keep_obj 71 799 799)")" | grep -v '^SET$')"; T1="$(now_ms)"
      printf '%s|%s' "$((T1 - T0))" "$OUT" > "$TMP/7v.out" ) &
    PIDS+=($!)
  fi
done
for p in "${PIDS[@]}"; do wait "$p"; done
T7="$(tally 7)"
VICTIM="$(cat "$TMP/7v.out")"
FLAGS="$(q "select coalesce(string_agg(kind, ','), 'none') from public.platform_auto_response_kinds where kind in ('keep_restore_point', 'pause_auto_delete') and (tripped_at is not null or runaway_at is not null)")"
INFORCE="$(q "set role service_role; select (public.platform_auto_response_in_force('keep_restore_point', '{\"organization_id\": \"$(ORG 71)\"}'::jsonb, $EMAILS) ->> 'in_force');" | grep -v '^SET$')"
if [ "$REL" = "changed" ] && [ "$LOWER_NO_CODE" = "refused:step_up_stale" ] && [ "$LOWER" = "changed" ] && [ "$RAISE" = "changed" ] \
   && [ "$T7" = "acted/-/true/-=1 would_have/cap_kind_hour/false/-=19" ] && [ "${VICTIM#*|}" = "acted/-/true/-" ] \
   && [ "${VICTIM%%|*}" -lt 1800 ] && [ "$FLAGS" = "none" ] && [ "$INFORCE" = "true" ]; then
  ok "7: one organization's twenty mass mutations at once: one restore point and nineteen cap_kind_hour (its own hour, 1); another organization's, decided among them, acted in ${VICTIM%%|*} ms and is in force; nothing tripped or flagged; lowering the preservation's hour needed a fresh code"
else
  bad "7: release $REL; lower without code $LOWER_NO_CODE, with $LOWER; raise $RAISE; flood $T7 (expected one acted, nineteen cap_kind_hour); other organization '$VICTIM'; flags $FLAGS; in force $INFORCE"
fi

# ── 8. An undo and an applied of one decision never cross ──────────────────
IDS="$(q "select string_agg(x.id::text, ' ' order by x.decided_at, x.id) from (select r.id, r.decided_at from public.platform_auto_responses r where r.kind = 'prove_again_export_burst' and r.outcome = 'acted' and $MINE and not exists (select 1 from public.platform_auto_response_followups f where f.response_id = r.id) order by r.decided_at, r.id limit 2) x")"
read -r ID_A ID_B <<< "$IDS"
if [ -z "${ID_A:-}" ] || [ -z "${ID_B:-}" ]; then
  bad "8: two acted decisions with no follow-up were not found: '$IDS'"
else
  printf "set application_name = 'auto-response-holder-8a';\nbegin;\nset role service_role;\nselect public.platform_auto_response_undo('%s', '%s');\nreset role;\nselect pg_sleep(1);\ncommit;\n" "$ACTOR" "$ID_A" \
    | "${PSQL[@]}" > "$TMP/8a.h.out" 2>&1 &
  H8A=$!
  wait_sleeping auto-response-holder-8a || bad "8: the undo's holder never reached pg_sleep"
  APPLIED="$(timed "set role service_role; select coalesce('refused:' || (v ->> 'refused'), 'recorded') from public.platform_auto_response_followup('$ID_A', 'applied') v;")"
  wait "$H8A"
  printf "set application_name = 'auto-response-holder-8b';\nbegin;\nset role service_role;\nselect public.platform_auto_response_followup('%s', 'applied');\nreset role;\nselect pg_sleep(1);\ncommit;\n" "$ID_B" \
    | "${PSQL[@]}" > "$TMP/8b.h.out" 2>&1 &
  H8B=$!
  wait_sleeping auto-response-holder-8b || bad "8: the applied's holder never reached pg_sleep"
  UNDONE="$(timed "set role service_role; select coalesce('refused:' || (v ->> 'refused'), 'undone:' || (v ->> 'undone')) from public.platform_auto_response_undo('$ACTOR', '$ID_B') v;")"
  wait "$H8B"
  STEPS="$(q "select string_agg(x.s, ' ' order by x.n) from (select 1 as n, coalesce(string_agg(f.step, ',' order by f.at, f.step), '-') as s from public.platform_auto_response_followups f where f.response_id = '$ID_A' union all select 2, coalesce(string_agg(f.step, ',' order by f.at, f.step), '-') from public.platform_auto_response_followups f where f.response_id = '$ID_B') x")"
  if [ "${APPLIED#*|}" = "refused:already_undone" ] && [ "${APPLIED%%|*}" -ge 500 ] && [ "${APPLIED%%|*}" -lt 1900 ] \
     && [ "${UNDONE#*|}" = "undone:1" ] && [ "${UNDONE%%|*}" -ge 500 ] && [ "${UNDONE%%|*}" -lt 1900 ] \
     && [ "$STEPS" = "undone applied,undone" ]; then
    ok "8: an applied behind an open undo waited ${APPLIED%%|*} ms and was refused (already_undone); an undo behind an open applied waited ${UNDONE%%|*} ms and landed after it; steps: $STEPS"
  else
    bad "8: applied behind an undo '$APPLIED' (expected refused:already_undone after about 1 s); undo behind an applied '$UNDONE' (expected undone:1 after about 1 s); steps '$STEPS' (expected 'undone applied,undone')"
  fi
fi

# ── 9. The membership read waits on no row lock ────────────────────────────
ask_code_org() { printf '{"kind": "require_code_after_not_me", "signal_reason": "sign_in_not_me", "signal_ref": "%s", "target_user_id": "%s", "target_org_id": "%s", "params": {}, "life_seconds": 604800}' "$(SIG "$1")" "$(USR "$1")" "$RACE_ORG"; }
q "insert into public.organizations (id, name, slug, mfa_policy) values ('$RACE_ORG', 'Race org 0484', 'f0484996-race-org', 'optional');
   insert into public.organization_members (organization_id, user_id, role, accepted_at)
     select '$RACE_ORG', ('f0484993-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid, 'staff', now() - interval '10 days'
       from generate_series(56, 58) g;" > /dev/null
printf "set application_name = 'auto-response-holder-9a';\nbegin;\nupdate public.organization_members set role = 'manager' where organization_id = '%s' and user_id = '%s';\nselect pg_sleep(3);\nrollback;\n" "$RACE_ORG" "$(USR 56)" \
  | "${PSQL[@]}" > "$TMP/9a.h.out" 2>&1 &
H9A=$!
wait_sleeping auto-response-holder-9a || bad "9: the row lock's holder never reached pg_sleep"
ROWLOCK="$(timed "$(decide_sql "$(ask_code_org 56)")")"
wait "$H9A"
printf "set application_name = 'auto-response-holder-9b';\nbegin;\nlock table public.organization_members in access exclusive mode;\nselect pg_sleep(4);\nrollback;\n" \
  | "${PSQL[@]}" > "$TMP/9b.h.out" 2>&1 &
H9B=$!
wait_sleeping auto-response-holder-9b || bad "9: the table lock's holder never reached pg_sleep"
TABLELOCK="$(timed "$(decide_sql "$(ask_code_org 57)")")"
NOORG="$(timed "$(decide_sql "$(ask_code 58)")")"
wait "$H9B"
if [ "${ROWLOCK#*|}" = "acted/-/true/-" ] && [ "${ROWLOCK%%|*}" -lt 500 ] \
   && [ "${TABLELOCK#*|}" = "skipped/cannot_tell/false/-" ] && [ "${TABLELOCK%%|*}" -ge 1800 ] && [ "${TABLELOCK%%|*}" -le 3500 ] \
   && [ "${NOORG#*|}" = "acted/-/true/-" ] && [ "${NOORG%%|*}" -lt 500 ]; then
  ok "9: with the member's row locked the decision acted in ${ROWLOCK%%|*} ms; with organization_members locked whole (the owner's lock only) it gave up the read after ${TABLELOCK%%|*} ms (skipped, cannot_tell) and one naming no organization acted in ${NOORG%%|*} ms"
else
  bad "9: row locked '$ROWLOCK' (expected acted at once); table locked '$TABLELOCK' (expected skipped/cannot_tell after about 2 s); no organization '$NOORG' (expected acted at once)"
fi

if [ "$FAILS" -eq 0 ]; then
  echo "all checks passed"
else
  echo "$FAILS check(s) failed"
fi
exit "$FAILS"
