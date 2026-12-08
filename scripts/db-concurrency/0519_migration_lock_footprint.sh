#!/usr/bin/env bash
#
# Lock footprint and second run of migration 0519: seven functions restated
# (CREATE OR REPLACE, the same grants), one new read-only function, and one
# data change, org_daily_stats.inventory_value on the stored days of
# organizations that hold rental items.
#
#   1.  The table locks the whole file holds when it ends: ACCESS SHARE on the
#       tables its SQL bodies read, and on org_daily_stats also ROW EXCLUSIVE
#       (the UPDATE) and SHARE UPDATE EXCLUSIVE (the comment). Nothing
#       stronger, on any table.
#   2.  While the file's transaction is still open (its changes made, not yet
#       committed), a reader of org_daily_stats and of inventory_items reads at
#       once, and a writer can take its lock on inventory_items and
#       stock_movements at once: nothing queues behind the file.
#   3.  The data change, on made-up rows inside one transaction that is rolled
#       back: an organization with a rental item (3 x 100) and 120 stored days
#       of 320 ends with 120 days of 20; an organization with no rental item
#       keeps its 120 days of 20; item_count, low_out_count and computed_at
#       are unchanged on all 240.
#   4.  A second run of the file in that same transaction changes no row.
#   5.  The stack is unchanged afterwards (every session rolls back).
#
# Needs the head before 0519 (org_daily_stats' comment without the marker).
# LOCAL stack only (docker container supabase_db_stockpilot unless CONTAINER
# names another). Exit status 0 = every check passed.
#
# Usage: bash scripts/db-concurrency/0519_migration_lock_footprint.sh

set -uo pipefail

CONTAINER="${CONTAINER:-supabase_db_stockpilot}"
PSQL=(docker exec -i "$CONTAINER" psql -U postgres -X -q -v ON_ERROR_STOP=1 -At)
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
MIG="$(find "$REPO/supabase/migrations" -name '0519_*.sql' 2>/dev/null | head -n 1)"
TMP="$(mktemp -d)"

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
cleanup() { wait 2> /dev/null; rm -rf "$TMP"; }
trap cleanup EXIT

[ -n "$MIG" ] && [ -f "$MIG" ] || { echo "missing supabase/migrations/0519_*.sql"; exit 1; }
MARKER='[0519: rental share taken out of inventory_value]'
STATE_SQL="select (position('$MARKER' in coalesce(obj_description('public.org_daily_stats'::regclass, 'pg_class'), '')) > 0)::text
  || '|' || (select count(*) from pg_proc where proname = 'org_daily_stats_rental_correction')
  || '|' || (select md5(string_agg(md5(p.prosrc), ',' order by p.proname)) from pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and p.proname in ('get_dashboard_summary', 'inventory_value', 'low_stock_count', 'low_stock_items',
                                  'dashboard_history_series_reconstructed', 'dashboard_history_series',
                                  'dashboard_value_series'))
  || '|' || (select count(*) || '/' || coalesce(sum(inventory_value), 0) from public.org_daily_stats)"
BEFORE="$(q "$STATE_SQL")"
case "$BEFORE" in
  "false|0|"*) ;;
  *) echo "needs the head before 0519 (supabase db reset --local --version <the migration before 0519>); state: $BEFORE"; exit 1 ;;
esac
echo "file $(basename "$MIG"); local head $(q "select max(version) from supabase_migrations.schema_migrations")"

LOCKS_SQL="select string_agg(distinct n.nspname || '.' || c.relname || ':' || l.mode, ',' order by n.nspname || '.' || c.relname || ':' || l.mode)
  from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
 where l.locktype = 'relation' and l.pid = pg_backend_pid() and l.granted
   and n.nspname not in ('pg_catalog', 'pg_toast', 'information_schema') and c.relkind in ('r', 'p')"

# ── 1. The table locks the file holds ────────────────────────────────────
{ echo "begin;"; cat "$MIG"; echo "select 'END|' || coalesce(($LOCKS_SQL), 'none');"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/1.out" 2> "$TMP/1.err"
rc=$?
held="$(sed -n 's/^END|//p' "$TMP/1.out")"
want="public.inventory_items:AccessShareLock,public.locations:AccessShareLock,public.org_daily_stats:AccessShareLock,public.org_daily_stats:RowExclusiveLock,public.org_daily_stats:ShareUpdateExclusiveLock,public.stock_movements:AccessShareLock"
if [ $rc -ne 0 ]; then
  bad "1: the file failed: $(tr '\n' ' ' < "$TMP/1.err" | cut -c1-300)"
elif [ "$held" = "$want" ]; then
  ok "1: the file ends holding ACCESS SHARE on inventory_items, locations, stock_movements and org_daily_stats, and on org_daily_stats ROW EXCLUSIVE and SHARE UPDATE EXCLUSIVE; nothing else"
else
  bad "1: the file holds: $held"
fi

# ── 2. Nothing queues behind the file ────────────────────────────────────
{ echo "set application_name = '0519-migration';"; echo "begin;"; cat "$MIG"; echo "select pg_sleep(3);"; echo "rollback;"; } \
  | "${PSQL[@]}" > "$TMP/2.m.out" 2> "$TMP/2.m.err" &
mpid=$!
if wait_sleeping "0519-migration"; then
  t0="$(now_ms)"
  n="$(q "select (select count(*) from public.org_daily_stats) + (select count(*) from public.inventory_items)" 2> "$TMP/2.r.err")"
  rrc=$?
  w="$(q "begin; lock table public.inventory_items, public.stock_movements in row exclusive mode nowait; rollback; select 'locked'" 2> "$TMP/2.w.err")"
  wrc=$?
  t1="$(now_ms)"
  if [ $rrc -eq 0 ] && [ -n "$n" ] && [ $wrc -eq 0 ] && [ "$w" = "locked" ] && [ $((t1 - t0)) -lt 1000 ]; then
    ok "2: while the file's transaction was open with its changes made, a new reader read org_daily_stats and inventory_items and a new writer took its lock on inventory_items and stock_movements, in $((t1 - t0)) ms"
  else
    bad "2: reader rc $rrc, writer rc $wrc after $((t1 - t0)) ms: $(tr '\n' ' ' < "$TMP/2.r.err" | cut -c1-150) $(tr '\n' ' ' < "$TMP/2.w.err" | cut -c1-150)"
  fi
else
  bad "2: the file never reached its pause: $(tr '\n' ' ' < "$TMP/2.m.err" | cut -c1-300)"
fi
wait "$mpid"

# ── 3 and 4. The data change, and a second run ───────────────────────────
SEED="insert into public.organizations (id, name, slug) values
  ('0519aaaa-0000-4000-8000-00000000000a', 'Footprint with rental items', 'footprint-0519-a'),
  ('0519aaaa-0000-4000-8000-00000000000b', 'Footprint without rental items', 'footprint-0519-b');
insert into public.warehouses (id, organization_id, name, code, status) values
  ('0519aaaa-0000-4000-8000-0000000000b1', '0519aaaa-0000-4000-8000-00000000000a', 'Footprint A', 'WH-0519A', 'active'),
  ('0519aaaa-0000-4000-8000-0000000000b2', '0519aaaa-0000-4000-8000-00000000000b', 'Footprint B', 'WH-0519B', 'active');
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, unit_cost, status, tracking_type, is_rental, created_at) values
  ('0519aaaa-0000-4000-8000-000000000a01', '0519aaaa-0000-4000-8000-00000000000a', '0519aaaa-0000-4000-8000-0000000000b1', 'FP-1', 'Stapler',   10,   2, 'active', 'none', false, now() - interval '200 days'),
  ('0519aaaa-0000-4000-8000-000000000a02', '0519aaaa-0000-4000-8000-00000000000a', '0519aaaa-0000-4000-8000-0000000000b1', 'FP-2', 'Projector',  3, 100, 'active', 'none', true,  now() - interval '200 days'),
  ('0519aaaa-0000-4000-8000-000000000b01', '0519aaaa-0000-4000-8000-00000000000b', '0519aaaa-0000-4000-8000-0000000000b2', 'FP-3', 'Stapler',   10,   2, 'active', 'none', false, now() - interval '200 days');
insert into public.org_daily_stats (organization_id, day, item_count, inventory_value, low_out_count, computed_at)
select x.o, (now() at time zone 'utc')::date - k, x.c, x.v, 0, timestamptz '2026-01-01 00:10:00+00'
  from generate_series(1, 120) k,
       (values ('0519aaaa-0000-4000-8000-00000000000a'::uuid, 2, 320), ('0519aaaa-0000-4000-8000-00000000000b'::uuid, 1, 20)) x(o, c, v);"
SUM_SQL="select string_agg(format('%s:%s/%s/%s/%s/%s', right(g.o::text, 1), g.n, g.v, g.ic, g.lc, g.ca), ' ' order by g.o)
  from (select s.organization_id as o, count(*) as n, trim_scale(sum(s.inventory_value)) as v, sum(s.item_count) as ic,
               sum(s.low_out_count) as lc, count(distinct s.computed_at) as ca
          from public.org_daily_stats s where s.organization_id::text like '0519aaaa-%' group by 1) g"
{
  echo "begin;"; echo "$SEED"
  echo "select 'SEEDED|' || ($SUM_SQL);"
  cat "$MIG"
  echo "select 'FIRST|' || ($SUM_SQL);"
  cat "$MIG"
  echo "select 'SECOND|' || ($SUM_SQL);"
  echo "rollback;"
} | "${PSQL[@]}" > "$TMP/3.out" 2> "$TMP/3.err"
rc=$?
seeded="$(sed -n 's/^SEEDED|//p' "$TMP/3.out")"
first="$(sed -n 's/^FIRST|//p' "$TMP/3.out")"
second="$(sed -n 's/^SECOND|//p' "$TMP/3.out")"
if [ $rc -ne 0 ]; then
  bad "3: the file failed: $(tr '\n' ' ' < "$TMP/3.err" | cut -c1-300)"
else
  if [ "$seeded" = "a:120/38400/240/0/1 b:120/2400/120/0/1" ] && [ "$first" = "a:120/2400/240/0/1 b:120/2400/120/0/1" ]; then
    ok "3: 120 stored days of 320 became 120 of 20 for the organization with a rental item; the other organization's 120 days, and every item_count, low_out_count and computed_at, are unchanged"
  else
    bad "3: seeded [$seeded] after the file [$first]"
  fi
  if [ -n "$second" ] && [ "$second" = "$first" ] && grep -q 'corrected before; no row changed' "$TMP/3.err"; then
    ok "4: a second run of the file changed no row"
  else
    bad "4: after a second run [$second]: $(tr '\n' ' ' < "$TMP/3.err" | cut -c1-200)"
  fi
fi

# ── 5. Unchanged ─────────────────────────────────────────────────────────
AFTER="$(q "$STATE_SQL")"
if [ "$AFTER" = "$BEFORE" ]; then
  ok "5: the stack is unchanged (the seven bodies, no reader function, no marker, the stored days as before)"
else
  bad "5: the stack changed: $AFTER"
fi

echo
if [ "$FAILS" -eq 0 ]; then echo "ALL CHECKS PASSED"; exit 0; fi
echo "$FAILS CHECK(S) FAILED"; exit 1
