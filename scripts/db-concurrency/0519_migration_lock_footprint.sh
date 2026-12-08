#!/usr/bin/env bash
#
# Lock footprint and second run of migration 0519: seven functions restated
# (CREATE OR REPLACE, the same grants), one new read-only function, and one
# data change: inventory_value, item_count and low_out_count on the stored
# days of organizations that hold rental items.
#
#   1.  The table locks the whole file holds when it ends: ACCESS SHARE on the
#       tables its SQL bodies read, and on org_daily_stats also ROW EXCLUSIVE
#       (the UPDATE) and SHARE UPDATE EXCLUSIVE (the comment). Nothing
#       stronger, on any table.
#   2.  While the file's transaction is still open (its changes made, not yet
#       committed), a reader of org_daily_stats and of inventory_items reads at
#       once, and a writer can take its lock on inventory_items and
#       stock_movements at once: nothing queues behind the file.
#   3.  The data change, run by the file's own block on made-up rows inside
#       one transaction that is rolled back. One organization holds a stapler
#       (10 x 2) and three rental items: a projector (3 x 100), a tripod at 0,
#       and a speaker (4 x 10) that has existed for 60 days. Its 120 stored
#       days hold the rental items of their own day (3 items, 340 and 1 low or
#       out for the last 60 days; 2 items, 300 and 1 before) on top of a part
#       that is not rental items and is different on every day. Every one of
#       the 120 days must end at exactly its own part: no two days correct to
#       the same figures, so a correction that landed on another day leaves
#       days at other figures. An organization with no rental item keeps
#       its 120 days; computed_at is unchanged on all 240.
#   4.  A second run of the file in that same transaction changes no row, and
#       the reader returns none.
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
MARKER='[0519: rental items taken out of the stored days]'
STATE_SQL="select (position('$MARKER' in coalesce(obj_description('public.org_daily_stats'::regclass, 'pg_class'), '')) > 0)::text
  || '|' || (select count(*) from pg_proc where proname = 'org_daily_stats_rental_correction')
  || '|' || (select md5(string_agg(md5(p.prosrc), ',' order by p.proname)) from pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and p.proname in ('get_dashboard_summary', 'inventory_value', 'low_stock_count', 'low_stock_items',
                                  'dashboard_history_series_reconstructed', 'dashboard_history_series',
                                  'dashboard_value_series'))
  || '|' || (select count(*) || '/' || coalesce(sum(inventory_value), 0) || '/' || coalesce(sum(item_count), 0) || '/' || coalesce(sum(low_out_count), 0) from public.org_daily_stats)"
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
  ('0519aaaa-0000-4000-8000-000000000a03', '0519aaaa-0000-4000-8000-00000000000a', '0519aaaa-0000-4000-8000-0000000000b1', 'FP-4', 'Tripod',     0,  50, 'active', 'none', true,  now() - interval '200 days'),
  ('0519aaaa-0000-4000-8000-000000000a04', '0519aaaa-0000-4000-8000-00000000000a', '0519aaaa-0000-4000-8000-0000000000b1', 'FP-5', 'Speaker',    4,  10, 'active', 'none', true,
   (((now() at time zone 'utc')::date)::timestamp at time zone 'utc') - interval '60 days' + interval '6 hours'),
  ('0519aaaa-0000-4000-8000-000000000b01', '0519aaaa-0000-4000-8000-00000000000b', '0519aaaa-0000-4000-8000-0000000000b2', 'FP-3', 'Stapler',   10,   2, 'active', 'none', false, now() - interval '200 days');
insert into public.org_daily_stats (organization_id, day, item_count, inventory_value, low_out_count, computed_at)
select '0519aaaa-0000-4000-8000-00000000000a', (now() at time zone 'utc')::date - k,
       (1 + k % 2) + case when k <= 60 then 3 else 2 end, (20 + k) + case when k <= 60 then 340 else 300 end,
       (case when k % 3 = 0 then 1 else 0 end) + 1,
       timestamptz '2026-01-01 00:10:00+00'
  from generate_series(1, 120) k;
insert into public.org_daily_stats (organization_id, day, item_count, inventory_value, low_out_count, computed_at)
select '0519aaaa-0000-4000-8000-00000000000b', (now() at time zone 'utc')::date - k, 1, 20, 0, timestamptz '2026-01-01 00:10:00+00'
  from generate_series(1, 120) k;"
# The part of organization a's stored days that is not rental items differs
# on every day (k days back: 1 + k % 2 items, 20 + k, 1 low or out every
# third day), so no two days correct to the same figures and a correction
# written to another day cannot go unseen.
# Per organization: days / sum of value / sum of items / sum of low or out /
# distinct (items, value, low or out) / distinct computed_at / days that
# hold exactly their own part that is not rental items.
SUM_SQL="select string_agg(format('%s:%s/%s/%s/%s/%s/%s/%s', right(g.o::text, 1), g.n, g.v, g.ic, g.lc, g.kinds, g.ca, g.own), ' ' order by g.o)
  from (select s.organization_id as o, count(*) as n, trim_scale(sum(s.inventory_value)) as v, sum(s.item_count) as ic,
               sum(s.low_out_count) as lc,
               count(distinct (s.item_count, trim_scale(s.inventory_value), s.low_out_count)) as kinds,
               count(distinct s.computed_at) as ca,
               count(*) filter (where (s.item_count, s.inventory_value, s.low_out_count) = (
                 case when right(s.organization_id::text, 1) = 'a' then 1 + k.k % 2 else 1 end,
                 case when right(s.organization_id::text, 1) = 'a' then (20 + k.k)::numeric else 20 end,
                 case when right(s.organization_id::text, 1) = 'a' and k.k % 3 = 0 then 1 else 0 end)) as own
          from public.org_daily_stats s
          cross join lateral (select ((now() at time zone 'utc')::date - s.day)::int as k) k
         where s.organization_id::text like '0519aaaa-%' group by 1) g"
READER_SQL="select count(*) from public.org_daily_stats_rental_correction()"
{
  echo "begin;"; echo "$SEED"
  echo "select 'SEEDED|' || ($SUM_SQL);"
  cat "$MIG"
  echo "select 'FIRST|' || ($SUM_SQL);"
  cat "$MIG"
  echo "select 'SECOND|' || ($SUM_SQL) || '|reader ' || ($READER_SQL);"
  echo "rollback;"
} | "${PSQL[@]}" > "$TMP/3.out" 2> "$TMP/3.err"
rc=$?
seeded="$(sed -n 's/^SEEDED|//p' "$TMP/3.out")"
first="$(sed -n 's/^FIRST|//p' "$TMP/3.out")"
second="$(sed -n 's/^SECOND|//p' "$TMP/3.out")"
if [ $rc -ne 0 ]; then
  bad "3: the file failed: $(tr '\n' ' ' < "$TMP/3.err" | cut -c1-300)"
else
  if [ "$seeded" = "a:120/48060/480/160/120/1/0 b:120/2400/120/0/1/1/120" ] && [ "$first" = "a:120/9660/180/40/120/1/120 b:120/2400/120/0/1/1/120" ]; then
    ok "3: each of the 120 stored days lost its own day's rental items (3 items and 340, or 2 and 300, and 1 low or out) and holds exactly its own part that is not rental items, different on every day; the other organization's 120 days and every computed_at are unchanged"
  else
    bad "3: seeded [$seeded] after the file [$first]"
  fi
  if [ -n "$second" ] && [ "$second" = "$first|reader 0" ] && grep -q 'corrected before; no row changed' "$TMP/3.err"; then
    ok "4: a second run of the file changed no row, and the reader returns none"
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
