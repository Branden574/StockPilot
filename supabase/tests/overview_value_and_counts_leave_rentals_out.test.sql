-- supabase/tests/overview_value_and_counts_leave_rentals_out.test.sql
-- pgTAP proof that the Overview's Inventory value and its stock counts leave
-- rental items out (migration 0519), as the Value breakdown and Items do.
--
-- Organizations (made-up):
--   N  no rental items: three active items (one healthy, one at 0, one at or
--      below its reorder point), one archived, one deleted.
--   P  the same items as N, plus four rental items (one healthy with a unit
--      cost, one at 0, one at or below its reorder point, one created inside
--      the window) and a movement on a rental item.
--   H  one item worth 20 and rental items, with 29 stored days that each hold
--      20 plus the rental share of that day.
--   C  rental items only, with a stored day below today's rental value.
--
-- N.  PINS. Every figure of N, written out. They hold before 0519 and after:
--     an organization with no rental items gets the same answers.
-- P.  P answers exactly what N answers from every function: the item,
--     out-of-stock and low-stock counts, the value, the low stock list, the
--     lines over time (stored path, rebuilt path, one warehouse), TODAY, and
--     the Compare series on both bases. Its value equals the Value
--     breakdown's source (vw_inventory_valuation_by_warehouse).
-- S.  Shape and grants: the seven functions keep SECURITY INVOKER, STABLE,
--     search_path public and a signed-in member's EXECUTE; the correction's
--     reader is for service_role only.
-- H.  The stored days. The reader returns each day's rental share (an item
--     counts from the day it existed, at its quantity that day; archived,
--     deleted and zero-cost rental items add nothing) and a corrected value
--     that never goes below 0. Applied, only inventory_value changes, only on
--     those days; N's stored days are untouched. The table's comment carries
--     the marker that makes the correction run once.
--
-- now() is transaction_timestamp(), constant for this begin/rollback block.
-- N and P place their movements relative to now() (the rebuilt path uses
-- rolling 24-hour windows from now()); H places them relative to today's UTC
-- midnight (stored days close at UTC midnight). Fixtures as the test
-- superuser. Namespace b7890000. Nothing leaks.

begin;

select plan(47);

-- ══ Fixtures ══════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  ('b7890000-0000-4000-8000-0000000000a1', 'rental-rule-n@test.local', '{}'::jsonb),
  ('b7890000-0000-4000-8000-0000000000a2', 'rental-rule-p@test.local', '{}'::jsonb),
  ('b7890000-0000-4000-8000-0000000000a3', 'rental-rule-h@test.local', '{}'::jsonb)
  on conflict (id) do nothing;

insert into public.organizations (id, name, slug) values
  ('b7890000-0000-4000-8000-00000000000a', 'Rental rule N', 'rental-rule-n'),
  ('b7890000-0000-4000-8000-00000000000b', 'Rental rule P', 'rental-rule-p'),
  ('b7890000-0000-4000-8000-00000000000c', 'Rental rule H', 'rental-rule-h'),
  ('b7890000-0000-4000-8000-00000000000d', 'Rental rule C', 'rental-rule-c');

insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  ('b7890000-0000-4000-8000-00000000000a', 'b7890000-0000-4000-8000-0000000000a1', 'manager', now()),
  ('b7890000-0000-4000-8000-00000000000b', 'b7890000-0000-4000-8000-0000000000a2', 'manager', now()),
  ('b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000a3', 'manager', now());

insert into public.warehouses (id, organization_id, name, code, status) values
  ('b7890000-0000-4000-8000-0000000000b1', 'b7890000-0000-4000-8000-00000000000a', 'Rental rule N main', 'WH-RRN', 'active'),
  ('b7890000-0000-4000-8000-0000000000b2', 'b7890000-0000-4000-8000-00000000000b', 'Rental rule P main', 'WH-RRP', 'active'),
  ('b7890000-0000-4000-8000-0000000000b3', 'b7890000-0000-4000-8000-00000000000c', 'Rental rule H main', 'WH-RRH', 'active'),
  ('b7890000-0000-4000-8000-0000000000b4', 'b7890000-0000-4000-8000-00000000000d', 'Rental rule C main', 'WH-RRC', 'active');

-- N and P: the same five items.
--   1 healthy   10 x 2 = 20 (retail 5: 50), reorder point 4
--   2 at 0       0 x 5 =  0 (retail 9:  0), no reorder point
--   3 low        3 x 1 =  3 (retail 2:  6), reorder point 5
--   4 archived, 5 deleted: never counted
-- So: 3 items, 1 out of stock, 1 low stock, value 23 (retail 56), and 2 on
-- the low/out line (items 2 and 3).
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, unit_cost, retail_price, reorder_point,
   status, tracking_type, is_rental, created_at, deleted_at)
values
  ('b7890000-0000-4000-8000-000000000a01', 'b7890000-0000-4000-8000-00000000000a', 'b7890000-0000-4000-8000-0000000000b1',
   'RRN-1', 'Stapler',        10, 2, 5, 4, 'active',   'none', false, now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000a02', 'b7890000-0000-4000-8000-00000000000a', 'b7890000-0000-4000-8000-0000000000b1',
   'RRN-2', 'Glue stick',      0, 5, 9, 0, 'active',   'none', false, now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000a03', 'b7890000-0000-4000-8000-00000000000a', 'b7890000-0000-4000-8000-0000000000b1',
   'RRN-3', 'Marker set',      3, 1, 2, 5, 'active',   'none', false, now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000a04', 'b7890000-0000-4000-8000-00000000000a', 'b7890000-0000-4000-8000-0000000000b1',
   'RRN-4', 'Old binder',      9, 9, 9, 0, 'archived', 'none', false, now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000a05', 'b7890000-0000-4000-8000-00000000000a', 'b7890000-0000-4000-8000-0000000000b1',
   'RRN-5', 'Removed binder',  9, 9, 9, 0, 'active',   'none', false, now() - interval '100 days', now()),
  ('b7890000-0000-4000-8000-000000000b01', 'b7890000-0000-4000-8000-00000000000b', 'b7890000-0000-4000-8000-0000000000b2',
   'RRP-1', 'Stapler',        10, 2, 5, 4, 'active',   'none', false, now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000b02', 'b7890000-0000-4000-8000-00000000000b', 'b7890000-0000-4000-8000-0000000000b2',
   'RRP-2', 'Glue stick',      0, 5, 9, 0, 'active',   'none', false, now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000b03', 'b7890000-0000-4000-8000-00000000000b', 'b7890000-0000-4000-8000-0000000000b2',
   'RRP-3', 'Marker set',      3, 1, 2, 5, 'active',   'none', false, now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000b04', 'b7890000-0000-4000-8000-00000000000b', 'b7890000-0000-4000-8000-0000000000b2',
   'RRP-4', 'Old binder',      9, 9, 9, 0, 'archived', 'none', false, now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000b05', 'b7890000-0000-4000-8000-00000000000b', 'b7890000-0000-4000-8000-0000000000b2',
   'RRP-5', 'Removed binder',  9, 9, 9, 0, 'active',   'none', false, now() - interval '100 days', now()),
  -- P only: rental items. Each would move a figure if it were counted.
  --   6 healthy   3 x 100 = 300 (retail 150): value, item count
  --   7 at 0:     out-of-stock count, low/out line
  --   8 low       1 x 10, reorder point 5: low-stock count and list, low/out line
  --   9 created 3 days ago: the item count line partway through the window
  ('b7890000-0000-4000-8000-000000000b06', 'b7890000-0000-4000-8000-00000000000b', 'b7890000-0000-4000-8000-0000000000b2',
   'RRP-6', 'Projector',       3, 100, 150, 0, 'active', 'none', true,  now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000b07', 'b7890000-0000-4000-8000-00000000000b', 'b7890000-0000-4000-8000-0000000000b2',
   'RRP-7', 'Tripod',          0,  50,  80, 0, 'active', 'none', true,  now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000b08', 'b7890000-0000-4000-8000-00000000000b', 'b7890000-0000-4000-8000-0000000000b2',
   'RRP-8', 'Folding table',   1,  10,  20, 5, 'active', 'none', true,  now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000b09', 'b7890000-0000-4000-8000-00000000000b', 'b7890000-0000-4000-8000-0000000000b2',
   'RRP-9', 'Speaker',         2,   7,  12, 0, 'active', 'none', true,  now() - interval '3 days',   null);

-- N and P: item 1 gained 3 thirty-six hours ago, so its value was 6 lower
-- (retail 15 lower) on every rolling day before the last two. P only: the
-- projector gained 2 sixty hours ago (200 of value if it were counted).
insert into public.stock_movements
  (organization_id, item_id, movement_type, quantity_change, previous_quantity, new_quantity, created_at)
values
  ('b7890000-0000-4000-8000-00000000000a', 'b7890000-0000-4000-8000-000000000a01', 'add', 3, 7, 10, now() - interval '36 hours'),
  ('b7890000-0000-4000-8000-00000000000b', 'b7890000-0000-4000-8000-000000000b01', 'add', 3, 7, 10, now() - interval '36 hours'),
  ('b7890000-0000-4000-8000-00000000000b', 'b7890000-0000-4000-8000-000000000b06', 'add', 2, 1, 3,  now() - interval '60 hours');

-- H: one item worth 20 (10 x 2) and rental items. Times are from today's UTC
-- midnight (M). A stored day k days back closes at M - (k - 1) days.
--   projector  cost 100, 3 now; it gained 1 at M - 30h, so it held 2 at every
--              close up to M - 48h (k >= 3) and 3 at the two after (k = 1, 2)
--   speaker    cost 10, 4 now, created at M - 5 days + 6h with its stock
--              and no movement: it existed at the closes of k = 1..5 only,
--              and only its creation time says so
--   archived, deleted and zero-cost rental items: no share on any day
-- So the rental share is 340 for k = 1, 2; 240 for k = 3..5; 200 for k = 6..29.
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, unit_cost, reorder_point,
   status, tracking_type, is_rental, created_at, deleted_at)
values
  ('b7890000-0000-4000-8000-000000000c01', 'b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000b3',
   'RRH-1', 'Stapler',          10,    2, 0, 'active',   'none', false, now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000c02', 'b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000b3',
   'RRH-2', 'Projector',         3,  100, 0, 'active',   'none', true,  now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000c03', 'b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000b3',
   'RRH-3', 'Speaker',           4,   10, 0, 'active',   'none', true,
   (((now() at time zone 'utc')::date)::timestamp at time zone 'utc') - interval '5 days' + interval '6 hours', null),
  ('b7890000-0000-4000-8000-000000000c04', 'b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000b3',
   'RRH-4', 'Archived screen',   5, 1000, 0, 'archived', 'none', true,  now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000c05', 'b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000b3',
   'RRH-5', 'Removed screen',    5, 1000, 0, 'active',   'none', true,  now() - interval '100 days', now()),
  ('b7890000-0000-4000-8000-000000000c06', 'b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000b3',
   'RRH-6', 'Donated easel',     5,    0, 0, 'active',   'none', true,  now() - interval '100 days', null),
  -- C: rental items only, 3 x 100 today.
  ('b7890000-0000-4000-8000-000000000d01', 'b7890000-0000-4000-8000-00000000000d', 'b7890000-0000-4000-8000-0000000000b4',
   'RRC-1', 'Projector',         3,  100, 0, 'active',   'none', true,  now() - interval '100 days', null);

insert into public.stock_movements
  (organization_id, item_id, movement_type, quantity_change, previous_quantity, new_quantity, created_at)
values
  ('b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-000000000c02', 'add', 1, 2, 3,
   (((now() at time zone 'utc')::date)::timestamp at time zone 'utc') - interval '30 hours');

-- One line per run of equal days: "first-last:items/value/low-or-out".
create function public._rr_lines(p_which text, p_org uuid, p_wh uuid)
returns text language sql stable security invoker set search_path = public as $f$
  select coalesce(string_agg(format('%s-%s:%s/%s/%s', g.lo, g.hi, g.ic, g.v, g.lc), ' ' order by g.lo), 'no rows')
  from (
    select min(r.day_index) as lo, max(r.day_index) as hi, r.item_count as ic,
           trim_scale(r.inventory_value) as v, r.low_out_count as lc
    from (
      select * from public.dashboard_history_series(p_org, p_wh, 30) where p_which = 'lines'
      union all
      select * from public.dashboard_history_series_reconstructed(p_org, p_wh, 30) where p_which = 'rebuilt'
    ) r
    group by r.item_count, trim_scale(r.inventory_value), r.low_out_count
  ) g
$f$;

-- The same for the Compare series: "first-last:value".
create function public._rr_compare(p_org uuid, p_wh uuid, p_basis text)
returns text language sql stable security invoker set search_path = public as $f$
  select coalesce(string_agg(format('%s-%s:%s', g.lo, g.hi, g.v), ' ' order by g.lo), 'no rows')
  from (
    select min(r.day_index) as lo, max(r.day_index) as hi, trim_scale(r.value) as v
    from public.dashboard_value_series(p_org, p_wh, 30, p_basis) r
    group by trim_scale(r.value)
  ) g
$f$;

-- ══ N. PINS: an organization with no rental items ═════════════════════════
set local "request.jwt.claim.sub" to 'b7890000-0000-4000-8000-0000000000a1';
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';

select is(
  (select format('%s/%s/%s/%s', s.item_count, s.out_of_stock_count, s.low_stock_count, trim_scale(s.inventory_value))
     from public.get_dashboard_summary('b7890000-0000-4000-8000-00000000000a') s),
  '3/1/1/23',
  'N pin: the summary is 3 items, 1 out of stock, 1 low stock, value 23');
select is(public.inventory_value('b7890000-0000-4000-8000-00000000000a'), 23::numeric,
  'N pin: inventory_value is 23');
select is(public.low_stock_count('b7890000-0000-4000-8000-00000000000a'), 1,
  'N pin: low_stock_count is 1');
select is(
  (select string_agg(l.sku, ',' order by l.sku)
     from public.low_stock_items('b7890000-0000-4000-8000-00000000000a', 50) l),
  'RRN-3',
  'N pin: the low stock list is the one item at or below its reorder point');
select is(public._rr_lines('rebuilt', 'b7890000-0000-4000-8000-00000000000a', null),
  '0-27:3/17/2 28-29:3/23/2',
  'N pin: the rebuilt lines are 3 items and 2 low or out every day, value 17 then 23');
select is(public._rr_lines('lines', 'b7890000-0000-4000-8000-00000000000a', null),
  '0-27:3/17/2 28-29:3/23/2',
  'N pin: the lines with no stored days are the rebuilt ones');
select is(public._rr_lines('lines', 'b7890000-0000-4000-8000-00000000000a', 'b7890000-0000-4000-8000-0000000000b1'),
  '0-27:3/17/2 28-29:3/23/2',
  'N pin: the lines for one warehouse are the same (its only warehouse)');
select is(public._rr_compare('b7890000-0000-4000-8000-00000000000a', null, 'cost'),
  '0-27:17 28-29:23',
  'N pin: the Compare series on cost is 17 then 23');
select is(public._rr_compare('b7890000-0000-4000-8000-00000000000a', null, 'retail'),
  '0-27:41 28-29:56',
  'N pin: the Compare series on retail is 41 then 56');
select is(
  (select trim_scale(sum(v.value)) from public.vw_inventory_valuation_by_warehouse v
    where v.organization_id = 'b7890000-0000-4000-8000-00000000000a'),
  23::numeric,
  'N pin: the Value breakdown source is 23, the summary''s value');

reset role;

-- N with 29 stored days (value 50 each, so a stored day is told from TODAY).
insert into public.org_daily_stats (organization_id, day, item_count, inventory_value, low_out_count, computed_at)
select 'b7890000-0000-4000-8000-00000000000a', (now() at time zone 'utc')::date - k, 3, 50, 2,
       timestamptz '2026-01-01 00:10:00+00'
  from generate_series(1, 29) k;

set local "request.jwt.claim.sub" to 'b7890000-0000-4000-8000-0000000000a1';
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
select is(public._rr_lines('lines', 'b7890000-0000-4000-8000-00000000000a', null),
  '0-28:3/50/2 29-29:3/23/2',
  'N pin: with stored days the lines are those days as stored, then TODAY (3 items, 23, 2 low or out)');
reset role;

-- ══ P. The same items plus rental items: the same answers as N ════════════
set local "request.jwt.claim.sub" to 'b7890000-0000-4000-8000-0000000000a2';
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';

select is(
  (select format('%s/%s/%s/%s', s.item_count, s.out_of_stock_count, s.low_stock_count, trim_scale(s.inventory_value))
     from public.get_dashboard_summary('b7890000-0000-4000-8000-00000000000b') s),
  '3/1/1/23',
  'P: the summary leaves the four rental items out of every figure (3 items, 1 out, 1 low, value 23)');
select is(
  (select s.inventory_value from public.get_dashboard_summary('b7890000-0000-4000-8000-00000000000b') s),
  (select sum(v.value) from public.vw_inventory_valuation_by_warehouse v
    where v.organization_id = 'b7890000-0000-4000-8000-00000000000b'),
  'P: Inventory value equals the Value breakdown''s total');
select is(
  (select s.item_count::bigint from public.get_dashboard_summary('b7890000-0000-4000-8000-00000000000b') s),
  (select sum(v.item_count)::bigint from public.vw_inventory_valuation_by_warehouse v
    where v.organization_id = 'b7890000-0000-4000-8000-00000000000b'),
  'P: the item count equals the Value breakdown''s item count');
select is(public.inventory_value('b7890000-0000-4000-8000-00000000000b'), 23::numeric,
  'P: inventory_value leaves the projector''s 300 out');
select is(public.low_stock_count('b7890000-0000-4000-8000-00000000000b'), 1,
  'P: low_stock_count leaves the low rental item out');
select is(
  (select string_agg(l.sku, ',' order by l.sku)
     from public.low_stock_items('b7890000-0000-4000-8000-00000000000b', 50) l),
  'RRP-3',
  'P: the low stock list leaves the low rental item out and keeps the other');
select is(public._rr_lines('rebuilt', 'b7890000-0000-4000-8000-00000000000b', null),
  '0-27:3/17/2 28-29:3/23/2',
  'P: the rebuilt lines leave rental items out of the item count, the value and the low/out count on every day');
select is(public._rr_lines('lines', 'b7890000-0000-4000-8000-00000000000b', null),
  '0-27:3/17/2 28-29:3/23/2',
  'P: the lines with no stored days do the same');
select is(public._rr_lines('lines', 'b7890000-0000-4000-8000-00000000000b', 'b7890000-0000-4000-8000-0000000000b2'),
  '0-27:3/17/2 28-29:3/23/2',
  'P: the lines for one warehouse do the same');
select is(public._rr_compare('b7890000-0000-4000-8000-00000000000b', null, 'cost'),
  '0-27:17 28-29:23',
  'P: the Compare series on cost leaves rental items out');
select is(public._rr_compare('b7890000-0000-4000-8000-00000000000b', null, 'retail'),
  '0-27:41 28-29:56',
  'P: the Compare series on retail leaves rental items out');
select is(public._rr_compare('b7890000-0000-4000-8000-00000000000b', 'b7890000-0000-4000-8000-0000000000b2', 'cost'),
  '0-27:17 28-29:23',
  'P: the Compare series for one warehouse leaves rental items out');

reset role;

-- P with 29 stored days: TODAY, computed live beside them, leaves rental
-- items out too.
insert into public.org_daily_stats (organization_id, day, item_count, inventory_value, low_out_count, computed_at)
select 'b7890000-0000-4000-8000-00000000000b', (now() at time zone 'utc')::date - k, 3, 50, 2,
       timestamptz '2026-01-01 00:10:00+00'
  from generate_series(1, 29) k;

set local "request.jwt.claim.sub" to 'b7890000-0000-4000-8000-0000000000a2';
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
select is(public._rr_lines('lines', 'b7890000-0000-4000-8000-00000000000b', null),
  '0-28:3/50/2 29-29:3/23/2',
  'P: with stored days, TODAY leaves rental items out of all three figures');
reset role;

-- What the nightly refresh stores for P from now on: no rental items.
delete from public.org_daily_stats where organization_id = 'b7890000-0000-4000-8000-00000000000b';
select public.refresh_org_daily_stats('b7890000-0000-4000-8000-00000000000b', 3);
select is(
  (select string_agg(format('%s/%s/%s', s.item_count, trim_scale(s.inventory_value), s.low_out_count), ' ' order by s.day)
     from public.org_daily_stats s where s.organization_id = 'b7890000-0000-4000-8000-00000000000b'),
  '3/17/2 3/23/2 3/23/2',
  'P: the days the refresh stores leave rental items out of all three columns');
delete from public.org_daily_stats where organization_id = 'b7890000-0000-4000-8000-00000000000b';

-- ══ S. Shape and grants ═══════════════════════════════════════════════════
select is(
  (select count(*)::int from pg_proc p
    where p.oid in (
      'public.get_dashboard_summary(uuid)'::regprocedure,
      'public.inventory_value(uuid)'::regprocedure,
      'public.low_stock_count(uuid)'::regprocedure,
      'public.low_stock_items(uuid, integer)'::regprocedure,
      'public.dashboard_history_series_reconstructed(uuid, uuid, integer)'::regprocedure,
      'public.dashboard_history_series(uuid, uuid, integer)'::regprocedure,
      'public.dashboard_value_series(uuid, uuid, integer, text)'::regprocedure)
      and not p.prosecdef
      and p.provolatile = 's'
      and 'search_path=public' = any(p.proconfig)
      and has_function_privilege('authenticated', p.oid, 'execute')),
  7,
  'the seven functions are SECURITY INVOKER, STABLE, search_path public, and a signed-in member may execute each');
select is(
  (select count(*)::int from pg_proc p
    where p.oid in (
      'public.inventory_value(uuid)'::regprocedure,
      'public.low_stock_count(uuid)'::regprocedure,
      'public.low_stock_items(uuid, integer)'::regprocedure,
      'public.dashboard_history_series_reconstructed(uuid, uuid, integer)'::regprocedure,
      'public.dashboard_history_series(uuid, uuid, integer)'::regprocedure,
      'public.dashboard_value_series(uuid, uuid, integer, text)'::regprocedure)
      and has_function_privilege('anon', p.oid, 'execute')),
  0,
  'a visitor may execute none of the six that were closed to visitors');
select is(
  (select count(*)::int from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('get_dashboard_summary', 'inventory_value', 'low_stock_count', 'low_stock_items',
                        'dashboard_history_series_reconstructed', 'dashboard_history_series',
                        'dashboard_value_series', 'org_daily_stats_rental_correction')),
  8,
  'each of the eight names has one definition (no second overload)');

select has_function('public', 'org_daily_stats_rental_correction', array[]::name[],
  'the correction''s reader exists');
select is(
  (select format('%s/%s/%s', p.prosecdef, p.provolatile, 'search_path=public' = any(p.proconfig))
     from pg_proc p where p.oid = 'public.org_daily_stats_rental_correction()'::regprocedure),
  'f/s/t',
  'the reader is SECURITY INVOKER, STABLE, search_path public');
select is(
  (select string_agg(case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                     order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
     from pg_proc p, aclexplode(p.proacl) a
    where p.oid = 'public.org_daily_stats_rental_correction()'::regprocedure
      and a.privilege_type = 'EXECUTE'
      and (a.grantee = 0 or a.grantee::regrole::text in ('anon', 'authenticated', 'service_role'))),
  'service_role',
  'of PUBLIC, anon, authenticated and service_role, only service_role may execute the reader');

set local "request.jwt.claim.sub" to 'b7890000-0000-4000-8000-0000000000a3';
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
select throws_ok(
  $$ select * from public.org_daily_stats_rental_correction() $$,
  '42501', null,
  'a signed-in member cannot call the reader');
reset role;

select ok(
  position('[0519: rental share taken out of inventory_value]'
           in obj_description('public.org_daily_stats'::regclass, 'pg_class')) > 0,
  'org_daily_stats'' comment carries the marker: the correction changes no row a second time');

-- ══ H. The stored days ════════════════════════════════════════════════════
-- (H's and C's items and movements are in the fixtures at the top.)
-- H's 29 stored days as they were stored before 0519: 20 plus that day's
-- rental share, 4 items, 1 low or out.
insert into public.org_daily_stats (organization_id, day, item_count, inventory_value, low_out_count, computed_at)
select 'b7890000-0000-4000-8000-00000000000c', (now() at time zone 'utc')::date - k, 4,
       20 + case when k <= 2 then 340 when k <= 5 then 240 else 200 end, 1,
       timestamptz '2026-01-01 00:10:00+00'
  from generate_series(1, 29) k;
-- C: yesterday 250 (below today's 300 of rental items: its costs rose
-- since), and the day before 0.
insert into public.org_daily_stats (organization_id, day, item_count, inventory_value, low_out_count, computed_at)
values
  ('b7890000-0000-4000-8000-00000000000d', (now() at time zone 'utc')::date - 1, 1, 250, 0, timestamptz '2026-01-01 00:10:00+00'),
  ('b7890000-0000-4000-8000-00000000000d', (now() at time zone 'utc')::date - 2, 1,   0, 0, timestamptz '2026-01-01 00:10:00+00');

create temp table _rr_before on commit drop as
  select * from public.org_daily_stats where organization_id::text like 'b7890000-%';

select is(
  (select count(*)::int from public.org_daily_stats_rental_correction() c
    where c.organization_id = 'b7890000-0000-4000-8000-00000000000c'),
  29,
  'H: the reader returns each of the 29 stored days');
select is(
  (select string_agg(format('%s-%s:%s', g.lo, g.hi, g.rv), ' ' order by g.lo)
     from (select min((now() at time zone 'utc')::date - c.day) as lo,
                  max((now() at time zone 'utc')::date - c.day) as hi,
                  trim_scale(c.rental_value) as rv
             from public.org_daily_stats_rental_correction() c
            where c.organization_id = 'b7890000-0000-4000-8000-00000000000c'
            group by trim_scale(c.rental_value)) g),
  '1-2:340 3-5:240 6-29:200',
  'H: the rental share by days back: both items at today''s quantity, then the projector at 2, then the projector alone');
select is(
  (select string_agg(distinct trim_scale(c.corrected_value)::text, ',')
     from public.org_daily_stats_rental_correction() c
    where c.organization_id = 'b7890000-0000-4000-8000-00000000000c'),
  '20',
  'H: every day''s corrected value is 20, the part that is not rental items');
select is(
  (select count(*)::int from public.org_daily_stats_rental_correction() c
    where c.stored_value <> (select b.inventory_value from _rr_before b
                              where b.organization_id = c.organization_id and b.day = c.day)),
  0,
  'the reader reports each day''s stored value as it is');
select is(
  (select count(*)::int from public.org_daily_stats_rental_correction() c
    where c.organization_id in ('b7890000-0000-4000-8000-00000000000a', 'b7890000-0000-4000-8000-00000000000b')),
  0,
  'N (stored days, no rental items) has no row in the reader');
select is(
  (select format('%s/%s/%s', trim_scale(c.stored_value), trim_scale(c.rental_value), trim_scale(c.corrected_value))
     from public.org_daily_stats_rental_correction() c
    where c.organization_id = 'b7890000-0000-4000-8000-00000000000d'),
  '250/300/0',
  'C: a share above the stored value corrects to 0, never below; its day stored at 0 has no row');

-- The correction as 0519 applies it: the reader's corrected_value, on the
-- reader's days. (Restated here: 0519 ran before these rows existed. Every
-- rule it applies is in the reader, which the assertions above call.)
with c as materialized (
  select * from public.org_daily_stats_rental_correction()
)
update public.org_daily_stats s
   set inventory_value = c.corrected_value
  from c
 where s.organization_id = c.organization_id
   and s.day = c.day
   and s.organization_id::text like 'b7890000-%';

select is(
  (select string_agg(distinct trim_scale(s.inventory_value)::text, ',')
     from public.org_daily_stats s where s.organization_id = 'b7890000-0000-4000-8000-00000000000c'),
  '20',
  'H: every stored day is 20 after the correction');
select is(
  (select string_agg(trim_scale(s.inventory_value)::text, ',' order by s.day desc)
     from public.org_daily_stats s where s.organization_id = 'b7890000-0000-4000-8000-00000000000d'),
  '0,0',
  'C: the day above 0 is now 0; the day at 0 is unchanged');
select is(
  (select count(*)::int from public.org_daily_stats s
     join _rr_before b on b.organization_id = s.organization_id and b.day = s.day
    where s.organization_id = 'b7890000-0000-4000-8000-00000000000a'
      and s.inventory_value = b.inventory_value),
  29,
  'N: none of its 29 stored values changed');
select is(
  (select count(*)::int from public.org_daily_stats s
     join _rr_before b on b.organization_id = s.organization_id and b.day = s.day
    where s.item_count = b.item_count
      and s.low_out_count = b.low_out_count
      and s.computed_at = b.computed_at),
  (select count(*)::int from _rr_before),
  'item_count, low_out_count and computed_at are unchanged on every stored day');
select is(
  (select count(*)::int from public.org_daily_stats s where s.organization_id::text like 'b7890000-%'),
  (select count(*)::int from _rr_before),
  'no stored day was added or removed');
select is(
  (select count(*)::int from public.org_daily_stats_rental_correction() c
    where c.organization_id = 'b7890000-0000-4000-8000-00000000000d'),
  0,
  'C: a day corrected to 0 is not returned again');

-- H's manager reads the stored days: the value line is flat at 20 through
-- TODAY (no drop on the day of the change). The stored item and low/out
-- counts are as they were stored (4 and 1, rental items included); TODAY's
-- leave rental items out (1 item, 0 low or out).
set local "request.jwt.claim.sub" to 'b7890000-0000-4000-8000-0000000000a3';
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
select is(public._rr_lines('lines', 'b7890000-0000-4000-8000-00000000000c', null),
  '0-28:4/20/1 29-29:1/20/0',
  'H: the value line is 20 on every stored day and TODAY; stored counts are as stored, TODAY''s leave rental items out');
select is(
  (select format('%s/%s/%s/%s', s.item_count, s.out_of_stock_count, s.low_stock_count, trim_scale(s.inventory_value))
     from public.get_dashboard_summary('b7890000-0000-4000-8000-00000000000c') s),
  '1/0/0/20',
  'H: the summary is the one item that is not a rental item, value 20');
reset role;

select * from finish();
rollback;
