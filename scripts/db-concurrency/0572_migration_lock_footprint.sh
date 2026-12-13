#!/usr/bin/env bash
#
# Lock footprint of migration 0572 (password and authenticator changes
# recorded by the database: two functions and four triggers on auth.users and
# auth.mfa_factors). The push runs the whole file as one batch, so every table
# lock a statement takes is held until the file commits. CREATE TRIGGER takes
# SHARE ROW EXCLUSIVE on its table, so the file takes both tables in one
# NOWAIT prelude (`do $s92_lock$ ... end $s92_lock$;`) and never waits holding
# one. A busy table fails one attempt; the attempt's subtransaction rolls back
# (releasing what it took) and the prelude retries after a pause, up to 40
# times, holding no table lock in between. This proves:
#
#   1a. Before the prelude the file holds no lock on any table outside the
#       catalogs.
#   1b. The prelude takes SHARE ROW EXCLUSIVE on auth.users and
#       auth.mfa_factors and nothing else.
#   1c. After the prelude no statement locks a table the prelude did not.
#   2.  The hold, from the prelude to the end of the file, is under 100 ms.
#   3.  A holder that has auth.users (or auth.mfa_factors) open for writing,
#       held longer than the retries last: the file retries, holds NO table
#       lock whenever it is paused between attempts (sampled from pg_locks),
#       and fails 55P03 after its bounded retries, writing nothing.
#   3b. The same holder held only 0.6 s: the file retries past it and runs to
#       the end.
#   4.  While the file holds its locks (an artificial 1 s), a new reader of
#       auth.users and of auth.mfa_factors does not wait; a new writer waits
#       only for the hold; and sign-ins through the real auth server issued
#       during the hold all answer 200, the slowest within the hold plus 1.5 s.
#
# The migration sessions ALWAYS roll back, so the script changes nothing and
# writes no rows (the sign-ins of section 4 do what a sign-in does: they
# update the signed-in account's own last-sign-in time and write a session;
# the account is a made-up one the script creates and removes). It needs the
# head before the migration. LOCAL stack only (CONTAINER=<db container>,
# API=<api url>, KEYS=<the stack's start log>). Exit status 0 = every check
# passed.
#
# Usage: CONTAINER=supabase_db_secs92b bash scripts/db-concurrency/0572_migration_lock_footprint.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="${MIG:-$(find "$REPO/supabase/migrations" -name '0572_*.sql' | sort | tail -n 1)}"
TMP="$(mktemp -d)"
BG=()

FAILS=0
ok()   { printf 'ok     %s\n' "$*"; }
bad()  { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
q() { "${PSQL[@]}" -c "$1"; }
now_ms() { python3 -c 'import time; print(int(time.time() * 1000))'; }
# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() {
  local p
  for p in "${BG[@]:-}"; do [ -n "$p" ] && wait "$p" 2> /dev/null; done
  rm -rf "$TMP"
}
trap cleanup EXIT

{ [ -n "$MIG" ] && [ -f "$MIG" ]; } || { echo "missing the 0572 migration ($MIG)"; exit 1; }
HEAD_NOW="$(q "select max(version) from supabase_migrations.schema_migrations")"
NEW_PRESENT="$(q "select count(*)::text from pg_trigger where tgname like 'trg_zz_record_%' and tgrelid in ('auth.users'::regclass, 'auth.mfa_factors'::regclass)")"
echo "local head $HEAD_NOW; recording triggers already present: $NEW_PRESENT; file $(basename "$MIG")"
if [ "$NEW_PRESENT" != "0" ]; then
  echo "needs the head before 0572 (supabase db reset --local --version <the migration before it>)"
  exit 1
fi

# The file in three parts: before the prelude, the prelude, the rest.
# shellcheck disable=SC2016  # a literal $s92_lock$ dollar tag, not an expansion
P0="$(grep -n '^do \$s92_lock\$$' "$MIG" | head -n 1 | cut -d: -f1)"
# shellcheck disable=SC2016  # the same literal tag
P1="$(grep -n '^end \$s92_lock\$;$' "$MIG" | head -n 1 | cut -d: -f1)"
[ -n "$P0" ] && [ -n "$P1" ] || { echo "no lock prelude in $MIG"; exit 1; }
head -n $((P0 - 1)) "$MIG" > "$TMP/part1.sql"
sed -n "${P0},${P1}p" "$MIG" > "$TMP/prelude.sql"
tail -n +$((P1 + 1)) "$MIG" > "$TMP/part3.sql"
LOCKS_SQL="select string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode)
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"

# ── 1 and 2. What the prelude takes, and that nothing comes after it ──────
{
  echo "begin;"
  cat "$TMP/part1.sql"
  echo "select 'BEFORE|' || coalesce(($LOCKS_SQL), 'none');"
  echo "select 'T0|' || (extract(epoch from clock_timestamp()) * 1000)::bigint;"
  cat "$TMP/prelude.sql"
  echo "select 'PRELUDE|' || coalesce(($LOCKS_SQL), 'none');"
  cat "$TMP/part3.sql"
  echo "select 'AFTER|' || coalesce(($LOCKS_SQL), 'none');"
  echo "select 'T1|' || (extract(epoch from clock_timestamp()) * 1000)::bigint;"
  echo "rollback;"
} > "$TMP/run1.sql"
OUT1="$("${PSQL[@]}" < "$TMP/run1.sql" 2>&1)"
WANT='auth.mfa_factors:ShareRowExclusiveLock,auth.users:ShareRowExclusiveLock'
B="$(printf '%s\n' "$OUT1" | sed -n 's/^BEFORE|//p')"
P="$(printf '%s\n' "$OUT1" | sed -n 's/^PRELUDE|//p')"
A="$(printf '%s\n' "$OUT1" | sed -n 's/^AFTER|//p')"
T0="$(printf '%s\n' "$OUT1" | sed -n 's/^T0|//p')"
T1="$(printf '%s\n' "$OUT1" | sed -n 's/^T1|//p')"
[ "$B" = "none" ] && ok "1a before the prelude the file holds no table lock" || bad "1a before the prelude: '$B' ($OUT1)"
[ "$P" = "$WANT" ] && ok "1b the prelude takes exactly: $P" || bad "1b the prelude took '$P' (wanted $WANT)"
[ "$A" = "$WANT" ] && ok "1c after the whole file the locks held are the prelude's own" || bad "1c after the file: '$A'"
if [ -n "$T0" ] && [ -n "$T1" ] && [ $((T1 - T0)) -lt 100 ]; then
  ok "2 the hold, prelude to end, is $((T1 - T0)) ms (under 100)"
else
  bad "2 the hold is '${T0:-?}' to '${T1:-?}'"
fi

# ── 3. A holder longer than the retries: bounded retries, no lock while paused
for TBL in auth.users auth.mfa_factors; do
  {
    echo "begin;"
    echo "set application_name = 'hold92';"
    echo "lock table $TBL in row exclusive mode;"
    echo "select pg_sleep(9);"
    echo "rollback;"
  } > "$TMP/hold.sql"
  "${PSQL[@]}" < "$TMP/hold.sql" > /dev/null 2>&1 &
  BG+=($!)
  sleep 0.6
  {
    echo "set application_name = 'mig92';"
    echo "begin;"
    cat "$TMP/part1.sql"
    cat "$TMP/prelude.sql"
    cat "$TMP/part3.sql"
    echo "rollback;"
  } > "$TMP/run3.sql"
  "${PSQL[@]}" < "$TMP/run3.sql" > "$TMP/out3.txt" 2>&1 &
  MP=$!
  BG+=("$MP")
  # sample the migration session's table locks while it is paused between tries
  held=0; samples=0
  for _ in $(seq 1 30); do
    sleep 0.1
    r="$(q "select count(*) filter (where l.granted and c.relkind in ('r','p') and n.nspname not in ('pg_catalog','pg_toast','information_schema'))::text || '|' || count(distinct a.pid)::text
            from pg_stat_activity a left join pg_locks l on l.pid = a.pid and l.locktype = 'relation'
            left join pg_class c on c.oid = l.relation left join pg_namespace n on n.oid = c.relnamespace
           where a.application_name = 'mig92' and a.wait_event = 'PgSleep'")"
    case "$r" in
      *"|1") samples=$((samples + 1)); [ "${r%%|*}" != "0" ] && held=$((held + 1)) ;;
    esac
  done
  wait "$MP"
  if [ "$held" = "0" ] && [ "$samples" -ge 3 ]; then
    ok "3 holder on $TBL: $samples samples while the file was paused, none held a table lock"
  else
    bad "3 holder on $TBL: samples=$samples held=$held"
  fi
  if grep -q '55P03\|could not obtain lock' "$TMP/out3.txt"; then
    ok "3 holder on $TBL: the file ends with 55P03 after its bounded retries"
  else
    bad "3 holder on $TBL: expected 55P03, got: $(head -c 300 "$TMP/out3.txt")"
  fi
  wait "${BG[0]}" 2> /dev/null
  BG=()
  sleep 9.5
done
[ "$(q "select count(*) from pg_trigger where tgname like 'trg_zz_record_%' and tgrelid in ('auth.users'::regclass, 'auth.mfa_factors'::regclass)")" = "0" ] \
  && ok "3 the failed runs wrote nothing (no recording trigger exists)" || bad "3 a trigger exists after the failed runs"

# ── 3b. A short holder: the file retries past it ──────────────────────────
{
  echo "begin;"
  echo "lock table auth.users in row exclusive mode;"
  echo "select pg_sleep(0.6);"
  echo "rollback;"
} > "$TMP/hold2.sql"
"${PSQL[@]}" < "$TMP/hold2.sql" > /dev/null 2>&1 &
BG+=($!)
sleep 0.2
{ echo "begin;"; cat "$TMP/part1.sql" "$TMP/prelude.sql" "$TMP/part3.sql"; echo "select 'DONE';"; echo "rollback;"; } > "$TMP/run3b.sql"
OUT3B="$("${PSQL[@]}" < "$TMP/run3b.sql" 2>&1)"
grep -q '^DONE$' <<< "$OUT3B" && ok "3b a 0.6 s holder: the file retried past it and ran to the end" || bad "3b: $OUT3B"
wait; BG=()

# ── 4. Readers, a writer and real sign-ins during an artificial 1 s hold ──
API="${API:-}"; KEYS="${KEYS:-}"
{
  echo "begin;"
  cat "$TMP/part1.sql" "$TMP/prelude.sql"
  echo "select pg_sleep(1);"
  cat "$TMP/part3.sql"
  echo "rollback;"
} > "$TMP/run4.sql"
if [ -n "$API" ] && [ -n "$KEYS" ]; then
  ANON="$(python3 - "$KEYS" <<'PY'
import json, re, sys
t = open(sys.argv[1]).read()
print(json.loads(re.search(r'^\{"DB_URL".*$', t, re.M).group(0))['ANON_KEY'])
PY
)"
  SVC="$(python3 - "$KEYS" <<'PY'
import json, re, sys
t = open(sys.argv[1]).read()
print(json.loads(re.search(r'^\{"DB_URL".*$', t, re.M).group(0))['SERVICE_ROLE_KEY'])
PY
)"
  EMAIL="s92-footprint@s92.test"
  UID_="$(curl -s -X POST "$API/auth/v1/admin/users" -H "apikey: $SVC" -H "Authorization: Bearer $SVC" -H 'Content-Type: application/json' \
          -d "{\"email\":\"$EMAIL\",\"password\":\"Aa1-footprint-one\",\"email_confirm\":true}" | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')"
fi
"${PSQL[@]}" < "$TMP/run4.sql" > "$TMP/out4.txt" 2>&1 &
BG+=($!)
sleep 0.3
t0="$(now_ms)"; q "select count(*) from auth.users" > /dev/null; t1="$(now_ms)"
[ $((t1 - t0)) -lt 400 ] && ok "4 a new reader of auth.users did not wait ($((t1 - t0)) ms)" || bad "4 reader of auth.users waited $((t1 - t0)) ms"
t0="$(now_ms)"; q "select count(*) from auth.mfa_factors" > /dev/null; t1="$(now_ms)"
[ $((t1 - t0)) -lt 400 ] && ok "4 a new reader of auth.mfa_factors did not wait ($((t1 - t0)) ms)" || bad "4 reader of auth.mfa_factors waited $((t1 - t0)) ms"
if [ -n "${UID_:-}" ]; then
  MAXMS=0; CODES=""
  for _ in 1 2 3; do
    s="$(now_ms)"
    code="$(curl -s -o /dev/null -w '%{http_code}' -X POST "$API/auth/v1/token?grant_type=password" -H "apikey: $ANON" -H 'Content-Type: application/json' \
            -d "{\"email\":\"$EMAIL\",\"password\":\"Aa1-footprint-one\"}")"
    e="$(now_ms)"; d=$((e - s)); [ "$d" -gt "$MAXMS" ] && MAXMS=$d; CODES="$CODES $code"
  done
  wait; BG=()
  case "$CODES" in " 200 200 200") ok "4 sign-ins through the real auth server during the hold all answered 200 (slowest ${MAXMS} ms)" ;; *) bad "4 sign-in answers:$CODES" ;; esac
  [ "$MAXMS" -lt 2500 ] && ok "4 the slowest sign-in was within the hold plus 1.5 s" || bad "4 slowest sign-in ${MAXMS} ms"
  curl -s -o /dev/null -X DELETE "$API/auth/v1/admin/users/$UID_" -H "apikey: $SVC" -H "Authorization: Bearer $SVC"
else
  wait; BG=()
  echo "skip   4 sign-ins (API and KEYS not given)"
fi
grep -qi 'error' "$TMP/out4.txt" && bad "4 the file with the artificial hold failed: $(head -c 300 "$TMP/out4.txt")" || ok "4 the file with the artificial hold ran to the end"

echo
if [ "$FAILS" = "0" ]; then echo "ALL CHECKS PASSED"; exit 0; else echo "$FAILS CHECK(S) FAILED"; exit 1; fi
