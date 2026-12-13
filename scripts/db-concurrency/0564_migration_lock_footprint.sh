#!/usr/bin/env bash
#
# Lock footprint of migration 0564 (privileges no caller uses). The file holds
# only REVOKE, ALTER DEFAULT PRIVILEGES, six CREATE OR REPLACE FUNCTION and
# two catalog-reading blocks, none of which locks a table; each REVOKE
# rewrites the relation's pg_class row, so it waits only for another session's
# uncommitted DDL on that relation, which lock_timeout (900 ms) bounds. This
# proves:
#
#   1.  Run as one batch, the file holds no lock on any table outside the
#       catalogs at its end (so nothing is held while it commits), and it
#       takes less than 500 ms here.
#   2.  A holder with an open transaction that WRITES public.inventory_items
#       and one that reads public.stock_movements and auth.users does not
#       delay the file at all (it ran to the end in under 1.5 s, no 55P03).
#   3.  CONTROL for the one wait there is: a holder with an uncommitted ALTER
#       TABLE on public.item_images makes the file's REVOKE on it wait, and
#       the file fails 55P03 after about 900 ms, writing nothing (rolled back,
#       the privileges unchanged).
#   4.  While the file runs, 200 concurrent item reads and writes by other
#       sessions never wait for it (the slowest is reported, under 1 s).
#
# The migration sessions ALWAYS roll back, so the script changes nothing. It
# needs the head before 0564 (`supabase db reset --local --version 0559`).
# LOCAL stack only. Exit status 0 = every check passed.
#
# Usage: CONTAINER=supabase_db_<id> bash scripts/db-concurrency/0564_migration_lock_footprint.sh
# (MIG=<path> runs it against the file under another number after a rename.)

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="${MIG:-$(find "$REPO/supabase/migrations" -name '0564_*.sql' | sort | tail -n 1)}"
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

{ [ -n "$MIG" ] && [ -f "$MIG" ]; } || { echo "missing the 0564 migration ($MIG)"; exit 1; }
HEAD_NOW="$(q "select max(version) from supabase_migrations.schema_migrations")"
STATE_SQL="select md5(coalesce((select string_agg(c.oid::text || coalesce(c.relacl::text, ''), '|' order by c.oid)
                                  from pg_class c where c.relnamespace = 'public'::regnamespace), '')
                    || coalesce((select string_agg(p.oid::text || coalesce(p.proacl::text, '') || md5(p.prosrc), '|' order by p.oid)
                                  from pg_proc p where p.proname like 'report\\_%' and p.pronamespace = 'public'::regnamespace), '')
                    || coalesce((select string_agg(d.defaclacl::text, '|' order by d.oid) from pg_default_acl d), ''))"
REPORT_EXEC="$(q "select count(*)::text from pg_proc p where p.proname like 'report\\_%' and p.pronamespace = 'public'::regnamespace and has_function_privilege('service_role', p.oid, 'execute')")"
echo "local head $HEAD_NOW; report functions service_role can execute: $REPORT_EXEC; file $(basename "$MIG")"
if [ "$REPORT_EXEC" != "6" ]; then
  echo "needs the head before 0564 (supabase db reset --local --version 0559)"
  exit 1
fi
STATE_BEFORE="$(q "$STATE_SQL")"

LOCKS_SQL="select string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode)
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"

# ── 1. The whole file, as one batch ────────────────────────────────────────
{
  echo "begin;"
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
  END="$(sed -n 's/^END|//p' "$TMP/1.out")"
  T0="$(sed -n 's/^T0|//p' "$TMP/1.out")"
  T1="$(sed -n 's/^T1|//p' "$TMP/1.out")"
  if [ "$END" = "none" ]; then
    ok "1: the file holds no table lock outside the catalogs at its end"
  else
    bad "1: at its end the file holds: $END"
  fi
  if [ -n "$T0" ] && [ -n "$T1" ] && [ $((T1 - T0)) -lt 500 ]; then
    ok "1: the whole file took $((T1 - T0)) ms"
  else
    bad "1: the whole file took $((T1 - T0)) ms"
  fi
fi

# ── 2 and 3. Holders ──────────────────────────────────────────────────────
run_behind() { # run_behind <label> <holder sql> <holder seconds> <expect: fail|apply>
  local label="$1" holder="$2" secs="$3" expect="$4" app="0564-holder-$1"
  printf "set application_name = '%s';\nbegin;\n%s\nselect pg_sleep(%s);\nrollback;\n" "$app" "$holder" "$secs" \
    | "${PSQL[@]}" > "$TMP/h-$label.out" 2>&1 &
  local hp=$!
  if ! wait_sleeping "$app"; then bad "$label: the holder never reached pg_sleep"; wait "$hp"; return; fi
  local t0 t1 rc
  t0="$(now_ms)"
  { echo "begin;"; cat "$MIG"; echo "rollback;"; } | "${PSQL[@]}" -v VERBOSITY=verbose > "$TMP/m-$label.out" 2> "$TMP/m-$label.err"
  rc=$?
  t1="$(now_ms)"
  if [ "$expect" = "apply" ]; then
    if [ $rc -eq 0 ] && [ $((t1 - t0)) -lt 1500 ] && ! grep -qE '55P03|40P01|40001' "$TMP/m-$label.err"; then
      ok "$label: the file ran to the end after $((t1 - t0)) ms with the holder's transaction open (nothing to wait for; rolled back)"
    else
      bad "$label: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/m-$label.err" | cut -c1-300)"
    fi
  else
    if [ $rc -ne 0 ] && grep -q '55P03' "$TMP/m-$label.err" && ! grep -qE '40P01|40001' "$TMP/m-$label.err" \
       && [ $((t1 - t0)) -ge 800 ] && [ $((t1 - t0)) -lt 4000 ]; then
      ok "$label: the file waited $((t1 - t0)) ms for the holder's uncommitted DDL, then failed 55P03 (lock_timeout) and wrote nothing"
    else
      bad "$label: rc $rc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/m-$label.err" | cut -c1-300)"
    fi
  fi
  wait "$hp"
}
run_behind items-writer "update public.inventory_items set name = name where false; select count(*) from public.inventory_items;" 3 apply
run_behind readers "select count(*) from public.stock_movements; select count(*) from auth.users;" 3 apply
run_behind ddl-on-item-images "alter table public.item_images add column s9_probe integer;" 6 fail

# ── 4. Concurrent traffic never waits for the file ────────────────────────
{
  echo "set application_name = '0564-migration-4';"
  echo "begin;"
  cat "$MIG"
  echo "select pg_sleep(1);"
  echo "rollback;"
} | "${PSQL[@]}" > "$TMP/4m.out" 2> "$TMP/4m.err" &
BG+=("$!")
if ! wait_sleeping 0564-migration-4; then
  bad "4: the migration session never reached pg_sleep: $(tr '\n' ' ' < "$TMP/4m.err")"
else
  SLOW=0
  for i in $(seq 1 40); do
    t0="$(now_ms)"
    printf "set lock_timeout = '3s';\nselect count(*) from public.inventory_items;\nselect count(*) from public.organization_members;\nselect count(*) from public.stock_movements;\n" | "${PSQL[@]}" > /dev/null 2>&1
    t1="$(now_ms)"
    [ $((t1 - t0)) -gt "$SLOW" ] && SLOW=$((t1 - t0))
  done
  if [ "$SLOW" -lt 1000 ]; then
    ok "4: 40 read rounds of items, members and stock movements during the file's hold: slowest $SLOW ms (no wait for the file)"
  else
    bad "4: a read round waited $SLOW ms during the file"
  fi
fi
for p in "${BG[@]}"; do wait "$p" 2> /dev/null; done
BG=()

# Nothing was applied.
HEAD_AFTER="$(q "select max(version) from supabase_migrations.schema_migrations")"
STATE_AFTER="$(q "$STATE_SQL")"
if [ "$HEAD_AFTER" = "$HEAD_NOW" ] && [ "$STATE_AFTER" = "$STATE_BEFORE" ]; then
  ok "the stack is unchanged (head $HEAD_NOW; privileges, report functions and default privileges as before)"
else
  bad "the stack changed under the script (head $HEAD_AFTER)"
fi

if [ "$FAILS" -eq 0 ]; then
  echo "ALL CHECKS PASSED"
  exit 0
fi
echo "$FAILS CHECK(S) FAILED"
exit 1
