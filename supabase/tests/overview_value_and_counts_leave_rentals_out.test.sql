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
-- H.  The stored days. The reader returns each day's rental share of the
--     value, the item count and the low/out count (an item counts from the
--     day it existed, at its quantity that day; archived and deleted rental
--     items add nothing) and corrected figures that never go below 0.
--     Applied, each day gets its own correction, computed_at is untouched,
--     N's stored days are untouched, and with the marker in the table's
--     comment the reader returns no row and a second application changes
--     nothing.
--
-- now() is transaction_timestamp(), constant for this begin/rollback block.
-- N and P place their movements relative to now() (the rebuilt path uses
-- rolling 24-hour windows from now()); H places them relative to today's UTC
-- midnight (stored days close at UTC midnight). Fixtures as the test
-- superuser. Namespace b7890000. Nothing leaks.

begin;

select plan(53);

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

-- H: two items that are not rental items (a stapler, 10 x 2 = 20, and a glue
-- stick at 0: 2 items, value 20, 1 low or out) and rental items. Times are
-- from today's UTC midnight (M). A stored day k days back closes at
-- M - (k - 1) days.
--   projector  cost 100, reorder point 2, 3 now; it gained 1 at M - 30h, so
--              it held 2 at every close up to M - 48h (k >= 3: low) and 3 at
--              the two after (k = 1, 2: not low)
--   speaker    cost 10, 4 now, created at M - 5 days + 6h with its stock and
--              no movement: it existed at the closes of k = 1..5 only, and
--              only its creation time says so
--   tripod     at 0 on every day: out
--   easel      cost 0: an item, no value
--   archived and deleted rental items: no share on any day
-- The rental share by days back:
--   value        340 for k = 1, 2; 240 for k = 3..5; 200 for k = 6..29
--   items          4 for k = 1..5;   3 for k = 6..29
--   low or out     1 for k = 1, 2;   2 for k = 3..29
insert into public.inventory_items
  (id, organization_id, warehouse_id, sku, name, quantity_on_hand, unit_cost, reorder_point,
   status, tracking_type, is_rental, created_at, deleted_at)
values
  ('b7890000-0000-4000-8000-000000000c01', 'b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000b3',
   'RRH-1', 'Stapler',          10,    2, 0, 'active',   'none', false, now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000c08', 'b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000b3',
   'RRH-8', 'Glue stick',        0,    5, 0, 'active',   'none', false, now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000c02', 'b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000b3',
   'RRH-2', 'Projector',         3,  100, 2, 'active',   'none', true,  now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000c03', 'b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000b3',
   'RRH-3', 'Speaker',           4,   10, 0, 'active',   'none', true,
   (((now() at time zone 'utc')::date)::timestamp at time zone 'utc') - interval '5 days' + interval '6 hours', null),
  ('b7890000-0000-4000-8000-000000000c04', 'b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000b3',
   'RRH-4', 'Archived screen',   5, 1000, 0, 'archived', 'none', true,  now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000c05', 'b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000b3',
   'RRH-5', 'Removed screen',    5, 1000, 0, 'active',   'none', true,  now() - interval '100 days', now()),
  ('b7890000-0000-4000-8000-000000000c06', 'b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000b3',
   'RRH-6', 'Donated easel',     5,    0, 0, 'active',   'none', true,  now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000c07', 'b7890000-0000-4000-8000-00000000000c', 'b7890000-0000-4000-8000-0000000000b3',
   'RRH-7', 'Tripod',            0,   50, 0, 'active',   'none', true,  now() - interval '100 days', null),
  -- C: rental items only: a projector, 3 x 100 today, and a tripod at 0.
  ('b7890000-0000-4000-8000-000000000d01', 'b7890000-0000-4000-8000-00000000000d', 'b7890000-0000-4000-8000-0000000000b4',
   'RRC-1', 'Projector',         3,  100, 0, 'active',   'none', true,  now() - interval '100 days', null),
  ('b7890000-0000-4000-8000-000000000d02', 'b7890000-0000-4000-8000-00000000000d', 'b7890000-0000-4000-8000-0000000000b4',
   'RRC-2', 'Tripod',            0,    0, 0, 'active',   'none', true,  now() - interval '100 days', null);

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
  position('[0519: rental items taken out of the stored days]'
           in obj_description('public.org_daily_stats'::regclass, 'pg_class')) > 0,
  'org_daily_stats'' comment carries the marker');

-- ══ H. The stored days ════════════════════════════════════════════════════
-- (H's and C's items and movements are in the fixtures at the top.)
-- H's 29 stored days as they were stored before 0519: a part that is not
-- rental items plus that day's rental share. The part that is not rental
-- items is different on every day (_rr_h_plain: the value is 20 + k, the
-- item count steps once, the low/out count changes every third day), so no
-- two days correct to the same figures and a correction written to another
-- day of the same organization cannot go unseen.
create function public._rr_h_plain(k int, out items int, out val numeric, out low_out int)
language sql immutable set search_path = public as $f$
  select case when k <= 12 then 2 else 1 end, (20 + k)::numeric, case when k % 3 = 0 then 0 else 1 end
$f$;
insert into public.org_daily_stats (organization_id, day, item_count, inventory_value, low_out_count, computed_at)
select 'b7890000-0000-4000-8000-00000000000c', (now() at time zone 'utc')::date - k,
       (public._rr_h_plain(k)).items + case when k <= 5 then 4 else 3 end,
       (public._rr_h_plain(k)).val + case when k <= 2 then 340 when k <= 5 then 240 else 200 end,
       (public._rr_h_plain(k)).low_out + case when k <= 2 then 1 else 2 end,
       timestamptz '2026-01-01 00:10:00+00'
  from generate_series(1, 29) k;
-- C: yesterday 1 item worth 250 (below today's 2 rental items worth 300: one
-- was added and a cost rose since), and the day before nothing at all.
insert into public.org_daily_stats (organization_id, day, item_count, inventory_value, low_out_count, computed_at)
values
  ('b7890000-0000-4000-8000-00000000000d', (now() at time zone 'utc')::date - 1, 1, 250, 0, timestamptz '2026-01-01 00:10:00+00'),
  ('b7890000-0000-4000-8000-00000000000d', (now() at time zone 'utc')::date - 2, 0,   0, 0, timestamptz '2026-01-01 00:10:00+00');

create temp table _rr_before on commit drop as
  select * from public.org_daily_stats where organization_id::text like 'b7890000-%';

-- 0519 has run on this database, so the marker is in place and the reader
-- must answer nothing, whatever is stored.
select is(
  (select count(*)::int from public.org_daily_stats_rental_correction()),
  0,
  'with the marker in the table''s comment the reader returns no row, whatever is stored');

-- From here the days above stand for days stored before 0519: the marker is
-- taken out (inside this transaction) so the reader answers for them.
comment on table public.org_daily_stats is 'marker removed for this test';

create temp table _rr_preview on commit drop as
  select * from public.org_daily_stats_rental_correction();

select is(
  (select count(*)::int from _rr_preview c where c.organization_id = 'b7890000-0000-4000-8000-00000000000c'),
  29,
  'H: the reader returns each of the 29 stored days');
select is(
  (select string_agg(format('%s-%s:%s', g.lo, g.hi, g.rv), ' ' order by g.lo)
     from (select min((now() at time zone 'utc')::date - c.day) as lo,
                  max((now() at time zone 'utc')::date - c.day) as hi,
                  trim_scale(c.rental_value) as rv
             from _rr_preview c
            where c.organization_id = 'b7890000-0000-4000-8000-00000000000c'
            group by trim_scale(c.rental_value)) g),
  '1-2:340 3-5:240 6-29:200',
  'H: the value share by days back: both priced items at today''s quantity, then the projector at 2, then the projector alone');
select is(
  (select string_agg(format('%s-%s:%s', g.lo, g.hi, g.n), ' ' order by g.lo)
     from (select min((now() at time zone 'utc')::date - c.day) as lo,
                  max((now() at time zone 'utc')::date - c.day) as hi,
                  c.rental_item_count as n
             from _rr_preview c
            where c.organization_id = 'b7890000-0000-4000-8000-00000000000c'
            group by c.rental_item_count) g),
  '1-5:4 6-29:3',
  'H: the item share by days back: four rental items while the speaker existed, three before; archived and deleted ones never');
select is(
  (select string_agg(format('%s-%s:%s', g.lo, g.hi, g.n), ' ' order by g.lo)
     from (select min((now() at time zone 'utc')::date - c.day) as lo,
                  max((now() at time zone 'utc')::date - c.day) as hi,
                  c.rental_low_out_count as n
             from _rr_preview c
            where c.organization_id = 'b7890000-0000-4000-8000-00000000000c'
            group by c.rental_low_out_count) g),
  '1-2:1 3-29:2',
  'H: the low/out share by days back: the tripod at 0 every day, and the projector on the days it held its reorder point of 2');
select is(
  (select format('%s of %s, %s different',
            count(*) filter (where (c.corrected_item_count, c.corrected_value, c.corrected_low_out_count)
                                   = (h.items, h.val, h.low_out)),
            count(*),
            count(distinct (c.corrected_item_count, c.corrected_value, c.corrected_low_out_count)))
     from _rr_preview c
     cross join lateral public._rr_h_plain(((now() at time zone 'utc')::date - c.day)::int) h
    where c.organization_id = 'b7890000-0000-4000-8000-00000000000c'),
  '29 of 29, 29 different',
  'H: every day corrects to its own part that is not rental items, and no two days to the same figures');
select is(
  (select count(*)::int from _rr_preview c
     join _rr_before b on b.organization_id = c.organization_id and b.day = c.day
    where c.stored_value = b.inventory_value
      and c.stored_item_count = b.item_count
      and c.stored_low_out_count = b.low_out_count),
  (select count(*)::int from _rr_preview),
  'the reader reports each day''s stored figures as they are');
select is(
  (select count(*)::int from _rr_preview c
    where c.organization_id in ('b7890000-0000-4000-8000-00000000000a', 'b7890000-0000-4000-8000-00000000000b')),
  0,
  'N (stored days, no rental items) has no row in the reader');
select is(
  (select string_agg(format('%s/%s/%s %s/%s/%s %s/%s/%s',
            trim_scale(c.stored_value), trim_scale(c.rental_value), trim_scale(c.corrected_value),
            c.stored_item_count, c.rental_item_count, c.corrected_item_count,
            c.stored_low_out_count, c.rental_low_out_count, c.corrected_low_out_count), ' | ')
     from _rr_preview c
    where c.organization_id = 'b7890000-0000-4000-8000-00000000000d'),
  '250/300/0 1/2/0 0/1/0',
  'C: a share above what is stored corrects to 0, never below, for the value and for a count; its day stored at 0 has no row');

-- The correction as 0519 applies it: the reader's corrected figures, each on
-- its own organization and day. (Restated here: 0519 ran before these rows
-- existed. Every rule it applies is in the reader, which the assertions
-- above read; scripts/db-concurrency/0519_migration_lock_footprint.sh runs
-- the file's own block on days whose shares differ.)
with c as materialized (
  select * from public.org_daily_stats_rental_correction()
)
update public.org_daily_stats s
   set inventory_value = c.corrected_value,
       item_count      = c.corrected_item_count,
       low_out_count   = c.corrected_low_out_count
  from c
 where s.organization_id = c.organization_id
   and s.day = c.day
   and s.organization_id::text like 'b7890000-%';

select is(
  (select count(*)::int from public.org_daily_stats s
     cross join lateral public._rr_h_plain(((now() at time zone 'utc')::date - s.day)::int) h
    where s.organization_id = 'b7890000-0000-4000-8000-00000000000c' and s.inventory_value = h.val),
  29,
  'H: every stored value is that day''s own value without the rental items (20 + days back) after the correction');
select is(
  (select count(*)::int from public.org_daily_stats s
     cross join lateral public._rr_h_plain(((now() at time zone 'utc')::date - s.day)::int) h
    where s.organization_id = 'b7890000-0000-4000-8000-00000000000c' and s.item_count = h.items),
  29,
  'H: every stored item count is that day''s own count without the rental items after the correction (4 or 3 fewer)');
select is(
  (select count(*)::int from public.org_daily_stats s
     cross join lateral public._rr_h_plain(((now() at time zone 'utc')::date - s.day)::int) h
    where s.organization_id = 'b7890000-0000-4000-8000-00000000000c' and s.low_out_count = h.low_out),
  29,
  'H: every stored low/out count is that day''s own count without the rental items after the correction (1 or 2 fewer)');
-- The right day: each stored day holds its own day's correction. No two
-- days of H correct to the same figures, so a correction that landed on
-- another day of the same organization leaves figures other than (before
-- less that day's share): this line and the three above turn red.
select is(
  (select count(*)::int from public.org_daily_stats s
     join _rr_before b on b.organization_id = s.organization_id and b.day = s.day
     left join _rr_preview c on c.organization_id = s.organization_id and c.day = s.day
    where s.inventory_value <> greatest(b.inventory_value - coalesce(c.rental_value, 0), 0)
       or s.item_count      <> greatest(b.item_count - coalesce(c.rental_item_count, 0), 0)
       or s.low_out_count   <> greatest(b.low_out_count - coalesce(c.rental_low_out_count, 0), 0)),
  0,
  'every stored day holds what it held before less its own day''s share, in all three columns; days with no share are as before');
select is(
  (select string_agg(format('%s/%s/%s', s.item_count, trim_scale(s.inventory_value), s.low_out_count), ' ' order by s.day desc)
     from public.org_daily_stats s where s.organization_id = 'b7890000-0000-4000-8000-00000000000d'),
  '0/0/0 0/0/0',
  'C: yesterday is now 0 items and 0; the day stored at 0 is unchanged');
select is(
  (select count(*)::int from public.org_daily_stats s
     join _rr_before b on b.organization_id = s.organization_id and b.day = s.day
    where s.organization_id = 'b7890000-0000-4000-8000-00000000000a'
      and s.inventory_value = b.inventory_value
      and s.item_count = b.item_count
      and s.low_out_count = b.low_out_count),
  29,
  'N: none of its 29 stored days changed in any column');
select is(
  (select count(*)::int from public.org_daily_stats s
     join _rr_before b on b.organization_id = s.organization_id and b.day = s.day
    where s.computed_at = b.computed_at),
  (select count(*)::int from _rr_before),
  'computed_at is unchanged on every stored day, and no day was added or removed');

-- A second application. With the marker back (as 0519 leaves it) the reader
-- returns nothing, so the same statement changes no row. Without the marker
-- it would take the rental items out again: that is what the marker stops.
select ok(
  (select count(*) from public.org_daily_stats_rental_correction()
    where organization_id = 'b7890000-0000-4000-8000-00000000000c') > 0,
  'without the marker the reader would answer for the corrected days again');
comment on table public.org_daily_stats is
  'as 0519 leaves it: [0519: rental items taken out of the stored days]';
create temp table _rr_after_first on commit drop as
  select * from public.org_daily_stats where organization_id::text like 'b7890000-%';
with c as materialized (
  select * from public.org_daily_stats_rental_correction()
)
update public.org_daily_stats s
   set inventory_value = c.corrected_value,
       item_count      = c.corrected_item_count,
       low_out_count   = c.corrected_low_out_count
  from c
 where s.organization_id = c.organization_id
   and s.day = c.day;
select is(
  (select count(*)::int from public.org_daily_stats s
     join _rr_after_first f on f.organization_id = s.organization_id and f.day = s.day
    where s.inventory_value = f.inventory_value
      and s.item_count = f.item_count
      and s.low_out_count = f.low_out_count),
  (select count(*)::int from _rr_after_first),
  'a second application, with the marker in place, changes no stored day');

-- H's manager reads the stored days: each line holds the stored days' part
-- that is not rental items (one figure per day back) and ends TODAY at 2
-- items, 20 and 1 low or out, with no rental item in any point.
set local "request.jwt.claim.sub" to 'b7890000-0000-4000-8000-0000000000a3';
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
select is(
  (select format('%s points, %s stored days as corrected, today %s',
            count(*),
            count(*) filter (where r.day_index < 29
              and (r.item_count, r.inventory_value, r.low_out_count) = (h.items, h.val, h.low_out)),
            max(format('%s/%s/%s', r.item_count, trim_scale(r.inventory_value), r.low_out_count))
              filter (where r.day_index = 29))
     from public.dashboard_history_series('b7890000-0000-4000-8000-00000000000c', null, 30) r
     cross join lateral public._rr_h_plain(29 - r.day_index) h),
  '30 points, 29 stored days as corrected, today 2/20/1',
  'H: the item, value and low/out lines hold each stored day''s corrected figures on its own day, and TODAY, with no rental item in any');
select is(
  (select format('%s/%s/%s/%s', s.item_count, s.out_of_stock_count, s.low_stock_count, trim_scale(s.inventory_value))
     from public.get_dashboard_summary('b7890000-0000-4000-8000-00000000000c') s),
  '2/1/0/20',
  'H: the summary is the two items that are not rental items: 1 out of stock, value 20');
reset role;

select * from finish();
rollback;
