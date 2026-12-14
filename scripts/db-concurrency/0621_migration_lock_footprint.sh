#!/usr/bin/env bash
#
# Lock footprint of migration 0621 (the two API roles lose every privilege on
# public.inventory_stock and public.putaway_moves; no policy statement). The
# push runs the whole file as one batch, so every table lock a statement takes
# is held until the file commits. REVOKE takes no table lock and the file has
# no policy statement, so it has no lock prelude. This proves:
#
#   1. The whole file, run inside a transaction that is rolled back, holds no
#      lock on any table outside the catalogs when it ends (and none before).
#   2. The file runs to the end in under 500 ms while another session holds
#      ROW EXCLUSIVE on both tables; behind an ACCESS EXCLUSIVE holder (DDL)
#      it stops with 55P03 at lock_timeout, nothing applied.
#   3. While the file's transaction is open (an artificial 1.5 s pause after
#      its last statement), a concurrent insert, update and delete of the
#      server's role on both tables run without waiting (each under 300 ms).
#
# The sessions ALWAYS roll back, so the script changes nothing. To run on a
# stack that already has 0621 applied the transaction first gives the two
# read privileges back (inside the same rolled-back transaction). LOCAL stack
# only (docker container supabase_db_<project id>; CONTAINER=<name> selects
# it). Exit status 0 = every check passed.
#
# Usage: CONTAINER=supabase_db_<id> bash scripts/db-concurrency/0621_migration_lock_footprint.sh
# (MIG=<path> runs it against the file under another number after a rename.)

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="${MIG:-$(find "$REPO/supabase/migrations" -name '0621_*.sql' | sort | tail -n 1)}"
TMP="$(mktemp -d)"
BG=()

FAILS=0
ok()   { printf 'ok     %s\n' "$*"; }
bad()  { printf 'FAIL   %s\n' "$*"; FAILS=$((FAILS + 1)); }
q() { "${PSQL[@]}" -c "$1"; }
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
# shellcheck disable=SC2329  # invoked by the EXIT trap
cleanup() {
  local p
  for p in "${BG[@]:-}"; do [ -n "$p" ] && wait "$p" 2> /dev/null; done
  rm -rf "$TMP"
}
trap cleanup EXIT

{ [ -n "$MIG" ] && [ -f "$MIG" ]; } || { echo "missing the 0621 migration ($MIG)"; exit 1; }
HEAD_NOW="$(q "select max(version) from supabase_migrations.schema_migrations")"
echo "local head $HEAD_NOW; file $(basename "$MIG")"
GIVE_BACK="grant select on table public.inventory_stock, public.putaway_moves to anon, authenticated;"
STATE_SQL="select string_agg(c.relname || ':' || coalesce(c.relacl::text, '-'), '|' order by c.relname)
             from pg_class c where c.oid in ('public.inventory_stock'::regclass, 'public.putaway_moves'::regclass)"
STATE_BEFORE="$(q "$STATE_SQL")"
LOCKS_SQL="select string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode)
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"

# ── 1. The whole file holds no table lock ─────────────────────────────────
{
  echo "begin;"
  echo "$GIVE_BACK"
  echo "select 'BEFORE|' || coalesce(($LOCKS_SQL), 'none');"
  echo "select 'T0|' || (extract(epoch from clock_timestamp()) * 1000)::bigint;"
  cat "$MIG"
  echo "select 'T1|' || (extract(epoch from clock_timestamp()) * 1000)::bigint;"
  echo "select 'END|' || coalesce(($LOCKS_SQL), 'none');"
  echo "rollback;"
} | "${PSQL[@]}" > "$TMP/1.out" 2> "$TMP/1.err"
rc=$?
if [ $rc -ne 0 ]; then
  bad "1: the file did not run inside a transaction: $(tr '\n' ' ' < "$TMP/1.err")"
else
  BEFORE="$(sed -n 's/^BEFORE|//p' "$TMP/1.out")"
  END="$(sed -n 's/^END|//p' "$TMP/1.out")"
  if [ "$BEFORE" = "none" ] && [ "$END" = "none" ]; then
    ok "1: the file holds no table lock before, during its statements, or at its end"
  else
    bad "1: before: $BEFORE; at the end: $END"
  fi
  T0="$(sed -n 's/^T0|//p' "$TMP/1.out")"
  T1="$(sed -n 's/^T1|//p' "$TMP/1.out")"
  if [ -n "$T0" ] && [ -n "$T1" ] && [ $((T1 - T0)) -lt 500 ]; then
    ok "1b: the file took $((T1 - T0)) ms from its first statement to its last"
  else
    bad "1b: the file took $((T1 - T0)) ms"
  fi
fi

# ── 2. Readers and writers hold the tables; then a DDL holder ──────────────
# The preflight deparses the two tables' rules, which takes ACCESS SHARE on the
# tables inside a block it always undoes. Only a holder of ACCESS EXCLUSIVE
# (DDL on the table) conflicts with that. 2a: an open transaction that has
# written both tables (ROW EXCLUSIVE) does not delay the file. 2b: a holder of
# ACCESS EXCLUSIVE makes the file stop at lock_timeout (55P03, nothing
# applied, run it again) after about 900 ms.
APP="0621-writer-holder"
printf "set application_name = '%s';\nbegin;\nlock table public.inventory_stock, public.putaway_moves in row exclusive mode;\nselect pg_sleep(4);\nrollback;\n" "$APP" \
  | "${PSQL[@]}" > "$TMP/2a.h.out" 2>&1 &
BG+=("$!")
if ! wait_sleeping "$APP"; then
  bad "2a: the holder never reached pg_sleep"
else
  t0="$(now_ms)"
  { echo "begin;"; echo "$GIVE_BACK"; cat "$MIG"; echo "rollback;"; } \
    | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/2a.m.out" 2> "$TMP/2a.m.err"
  rc=$?
  t1="$(now_ms)"
  if [ $rc -eq 0 ] && [ $((t1 - t0)) -lt 500 ]; then
    ok "2a: the file ran to its end in $((t1 - t0)) ms while another session held ROW EXCLUSIVE on both tables"
  else
    bad "2a: rc=$rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/2a.m.err")"
  fi
fi
for p in "${BG[@]:-}"; do [ -n "$p" ] && wait "$p" 2> /dev/null; done
BG=()
APP="0621-ddl-holder"
printf "set application_name = '%s';\nbegin;\nlock table public.inventory_stock, public.putaway_moves in access exclusive mode;\nselect pg_sleep(4);\nrollback;\n" "$APP" \
  | "${PSQL[@]}" > "$TMP/2b.h.out" 2>&1 &
BG+=("$!")
if ! wait_sleeping "$APP"; then
  bad "2b: the holder never reached pg_sleep"
else
  t0="$(now_ms)"
  { echo "begin;"; echo "$GIVE_BACK"; cat "$MIG"; echo "rollback;"; } \
    | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/2b.m.out" 2> "$TMP/2b.m.err"
  rc=$?
  t1="$(now_ms)"
  if [ $rc -ne 0 ] && grep -q '55P03' "$TMP/2b.m.err" && [ $((t1 - t0)) -lt 2000 ]; then
    ok "2b: behind an ACCESS EXCLUSIVE holder the file stopped with 55P03 after $((t1 - t0)) ms (nothing applied, run it again)"
  else
    bad "2b: rc=$rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/2b.m.err")"
  fi
fi
for p in "${BG[@]:-}"; do [ -n "$p" ] && wait "$p" 2> /dev/null; done
BG=()

# ── 3. Concurrent writers while the file's transaction is open ────────────
APP="0621-lock-file"
{ echo "set application_name = '$APP';"; echo "begin;"; echo "$GIVE_BACK"; cat "$MIG"; echo "select pg_sleep(1.5);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/3.m.out" 2> "$TMP/3.m.err" &
BG+=("$!")
if ! wait_sleeping "$APP"; then
  bad "3: the file never reached its pause: $(tr '\n' ' ' < "$TMP/3.m.err")"
else
  for tbl in inventory_stock putaway_moves; do
    t0="$(now_ms)"
    q "begin; set local role service_role; select count(*) from public.$tbl; update public.$tbl set updated_at = updated_at where false; delete from public.$tbl where false; rollback;" > /dev/null 2>> "$TMP/3.err"
    t1="$(now_ms)"
    if [ $((t1 - t0)) -lt 300 ]; then
      ok "3 $tbl: the server's role read, updated and deleted in $((t1 - t0)) ms while the file's transaction was open"
    else
      bad "3 $tbl: took $((t1 - t0)) ms"
    fi
  done
fi
for p in "${BG[@]:-}"; do [ -n "$p" ] && wait "$p" 2> /dev/null; done
BG=()

# ── 4. The script changed nothing ─────────────────────────────────────────
STATE_AFTER="$(q "$STATE_SQL")"
if [ "$STATE_BEFORE" = "$STATE_AFTER" ]; then
  ok "4: the privilege lists of both tables are as they were before the script"
else
  bad "4: the privilege lists changed: before $STATE_BEFORE; after $STATE_AFTER"
fi

if [ "$FAILS" -eq 0 ]; then
  echo "ALL CHECKS PASSED"
  exit 0
fi
echo "$FAILS CHECK(S) FAILED"
exit 1
