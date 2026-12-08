-- Overview: Inventory value and the stock counts leave rental items out.
--
-- The Overview's Inventory value, its lines over time, its Compare views,
-- the assistant's total and the phone's VALUE added up every active item,
-- rental items (inventory_items.is_rental) included. The Value breakdown on
-- the same page (vw_inventory_valuation_*, 0179), the totals at the foot of
-- Items and Books (inventory_value_on_hand, 0227), the reports and the
-- exports leave rental items out, so an organization with rental items that
-- carry a unit cost saw two different totals for the same stock.
--
-- The counts had the same gap. Items on hand, out of stock and low stock on
-- the Overview counted rental items, and the links beside them open Items,
-- which leaves rental items out: a rental item at 0 was counted as out of
-- stock and could not be found in the list the count opens. (Renting an
-- item out reserves it and does not lower its quantity, 0131, so this
-- showed only for a rental item whose own quantity was low or 0.)
--
-- Seven functions repeated their own item rule and missed the one 0131 set
-- for every read path: an item is counted only when it is active, not
-- deleted and not a rental item.
--
-- ── WHAT THIS DOES ─────────────────────────────────────────────────────────
--   0. Preflight: the seven bodies are the ones this file was written
--      against (or already this file's), SECURITY INVOKER, search_path
--      public, owner postgres.
--   PART A, the functions. Each is its latest body with `is_rental = false`
--   added to its item rule and nothing else changed; the added lines carry
--   a '0519' comment, and taking them out gives the earlier body exactly.
--   Same name, arguments, result, language, STABLE, SECURITY INVOKER and
--   search_path; CREATE OR REPLACE keeps the owner and the grants.
--     1. get_dashboard_summary(uuid)                              from 0006
--        item, out-of-stock and low-stock counts and the value
--     2. inventory_value(uuid)                 from 0004 (search_path: 0329)
--     3. low_stock_count(uuid)                 from 0004 (search_path: 0329)
--     4. low_stock_items(uuid, int)            from 0004 (search_path: 0329)
--     5. dashboard_history_series_reconstructed(uuid, uuid, int)  from 0230
--        item count, value and low/out count of every day
--     6. dashboard_history_series(uuid, uuid, int)                from 0230
--        TODAY's item count, value and low/out count
--     7. dashboard_value_series(uuid, uuid, int, text)            from 0275
--   refresh_org_daily_stats is not changed: it reads function 5, so every
--   day it stores from now on leaves rental items out of all three columns.
--   PART B, the stored days (a data change; it stands alone below).
--     8. org_daily_stats_rental_correction(): a read-only function that
--        returns, for each stored day it would change, what is stored, the
--        rental items' share and the corrected figure, for the value and
--        for the two counts. It answers no row once the correction is in.
--     9. The correction: inventory_value, item_count and low_out_count of
--        those days lose the rental share, once. The table's comment
--        records it.
--   10. Postcheck.
--
-- An organization with no rental items gets the same answer from every one
-- of the seven functions as before, and none of its stored days changes.
--
-- ── PART B IN FULL ─────────────────────────────────────────────────────────
-- org_daily_stats holds one row per organization and closed UTC day (0230):
-- what the nightly refresh saw at 00:10 UTC or, for 0230's one-time 120-day
-- backfill and for a missed night, a reconstruction. Managers and above read
-- the Overview's lines from it. Every stored figure counted rental items.
-- Left alone, each line would drop by the organization's rental items on
-- the day this file is applied: the value by their value, Items on hand by
-- their number (100 items of which 20 are rental items would read 80 and
-- "-20%" with nothing changed in the warehouse), the low/out line by those
-- of them that are low or out. The comparison with 30 days ago would stay
-- wrong for 30 days (90 on the 90-day line).
--
-- Which rows: a stored day of an organization that holds at least one
-- active, not deleted rental item created before that day's close, (day +
-- 1) 00:00 UTC. A day of an organization with no rental items is never
-- read, let alone written.
--
-- How each share of a stored day is derived, from today's rental items
-- (active, not deleted) that were created before the day's close. An item's
-- quantity then is today's quantity less the sum of its movements since the
-- close.
--   inventory_value  less the sum of unit cost x quantity then (a quantity
--                    then below 0 counts as 0)
--   item_count       less the number of those items
--   low_out_count    less the number of them whose quantity then is at or
--                    below their reorder point (today's), or at or below 0
--                    when they have none: the test the history functions
--                    apply to every item
-- No result goes below 0. computed_at is not written.
--
-- It is an estimate, and this is its error:
--   * a rental item archived or deleted since that day is not in today's
--     set: its value, its 1 in the item count and its 1 in the low/out
--     count (if it was low or out) stay in the day. The line then steps
--     down on the day it was archived, which is what happened;
--   * a rental item restored or made active again since that day (it was
--     archived or deleted then) is taken out of a day it was not in: that
--     day loses its value, 1 item and, if it reads low or out, 1 too many;
--   * an item made a rental item since that day is taken out of days when
--     it was ordinary stock; an item that stopped being one stays in;
--   * value: a unit cost lowered since leaves a remainder; one raised (or
--     first entered) since takes out too much, down to 0 at the worst;
--   * low/out: the reorder point is today's, so a reorder point changed
--     since can miss or add 1 for that item on earlier days;
--   * stock set without a movement is read at today's quantity on every
--     day, and movements between 00:00 and the 00:10 UTC refresh fall on
--     the other side of the close;
--   * a rental item created between 00:00 and 00:10 UTC was observed in the
--     day that had just closed and stays in it; and on a day that was
--     rebuilt and not observed (the 120 days 0230 stored at once, a missed
--     night) the low/out count also held rental items not yet created,
--     which stay there.
-- The part of each stored figure that is not rental items stays as stored.
--
-- Once: the correction writes a marker into the table's comment in the same
-- statement as the rows. With the marker present the block changes no row
-- and the reader returns none, so the file can be run again (after a failed attempt, or by mistake) and
-- gives the same result: the functions are restated to the same bodies, the
-- grants are restated, the stored days are left as the first run left them.
--
-- How many rows: at most one per stored day of each organization that holds
-- a rental item. 0230 stored 120 days per organization when it was applied
-- (2026-07) and the nightly job adds one a day; nothing removes rows, so
-- that is about 275 rows per such organization in 2026-12 and one more each
-- day. Organizations with no rental items contribute none.
--   select count(*), count(distinct organization_id)
--     from public.org_daily_stats_rental_correction();
-- gives the exact number; before the file is applied, the function's
-- query run as a plain read gives the same.
--
-- ── LOCKS AND TIME ─────────────────────────────────────────────────────────
-- PART A writes the catalogs only. Checking the SQL bodies opens
-- inventory_items, stock_movements, locations and org_daily_stats in ACCESS
-- SHARE, which only a schema change conflicts with. PART B's UPDATE takes
-- ROW EXCLUSIVE on org_daily_stats and a row lock on each row it changes;
-- the comment takes SHARE UPDATE EXCLUSIVE on org_daily_stats. Nothing
-- reads behind either: the Overview keeps reading the table throughout. The
-- only writer of those rows is the nightly refresh (00:10 UTC), which would
-- wait for the commit; apply this file away from 00:10 UTC. No ACCESS
-- EXCLUSIVE lock is taken, so there is no lock prelude.
-- lock_timeout 900ms bounds every lock wait: a busy row fails the file with
-- 55P03 and nothing is applied; run it again. statement_timeout 30s bounds
-- the correction (one lookup per stored day and rental item, on
-- stock_movements_item_created_idx): past it the file fails with 57014 and
-- nothing is applied. The locks are held from the correction to the commit,
-- so for at most that long.
-- scripts/db-concurrency/0519_migration_lock_footprint.sh measures the locks
-- and the second run on the local stack.
--
-- ── GRANTS ─────────────────────────────────────────────────────────────────
-- This file creates no table, view or sequence. The seven functions keep
-- their grants (authenticated may execute each; anon and PUBLIC keep what
-- they had). The new function: REVOKE ALL from PUBLIC, anon, authenticated
-- and service_role, then EXECUTE to service_role only. No screen calls it.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- 55000 hint rental_rule_preflight (a body drifted, or the table's comment
-- says this file was reverted and the days stored since were not rebuilt:
-- nothing applied) or rental_rule_postcheck (nothing applied); 55P03 and
-- 57014 as above. Never 40001 or 40P01.
--
-- ── RELEASE ORDER ──────────────────────────────────────────────────────────
-- Database first, then the web. No name, argument or result changes, so
-- every web and phone build keeps working on either side; only the numbers
-- change. The phone's VALUE and LOW follow this file alone. Until a phone
-- update, the phone's ITEMS and OUT (counted on the phone) still include
-- rental items, so its Avg value / SKU divides a value without rental items
-- by a count with them.
--
-- ── ROLLBACK (the owner's call only) ───────────────────────────────────────
-- A forward migration: restate the seven functions from the files named in
-- PART A (with `set search_path = public` on each) and drop
-- org_daily_stats_rental_correction. The stored days: restore
-- inventory_value, item_count and low_out_count from a copy of the table
-- saved just before this file was applied, only for days stored before it,
-- and only then put 0230's table comment back. Never restore the
-- table whole (days stored after this file already leave rental items out),
-- and never remove the marker from the comment without restoring those
-- rows: the correction would run a second time.
-- AFTER A ROLLBACK, BEFORE THIS FILE IS APPLIED AGAIN: the days stored
-- between the two hold no rental items, and this file would take the rental
-- items out of them a second time (too low, down to 0). Delete those days
-- for every organization with a rental item and have refresh_org_daily_stats
-- rebuild them first. A rollback that leaves such days writes
-- '[0519 reverted' into the table's comment, and the preflight refuses
-- while those words are there.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═════════════════════════════════════════════════════════
-- Each body is the one this file builds on, or this file's own (a second
-- run); the helper is absent or this file's.
do $pre$
declare
  v_bad text := '';
  r     record;
begin
  for r in
    select v.sig, v.was, v.now_is, p.oid as poid, md5(p.prosrc) as got, p.prosecdef,
           pg_get_userbyid(p.proowner) as owner,
           coalesce('search_path=public' = any(p.proconfig), false) as pinned
      from (values
        ('public.get_dashboard_summary(uuid)',                              '8c44f6a9c524cee521ea131a1bcc3e45', '8e948f3252f088bc9847c0d022e8f359'),
        ('public.inventory_value(uuid)',                                    'a1927f2b8965068865d16efbd9734196', 'a5bef27deb890c8b9f72932271a7405c'),
        ('public.low_stock_count(uuid)',                                    'fd92a506af2005f93ba6e27bcaa2202e', '817d952493cd3084edef550cd0bbc01e'),
        ('public.low_stock_items(uuid,integer)',                            '492505577332cdc9ac5f46f22f30b3bd', 'b67cc6724608451b5cfff524a106cfa5'),
        ('public.dashboard_history_series_reconstructed(uuid,uuid,integer)', 'c0da45b42aeb2d8c3dc913c70d7eacac', '23bc2c2af2487e9d0c037ab8ae8a4de1'),
        ('public.dashboard_history_series(uuid,uuid,integer)',              'eada9ec3e2bf4f0efbbb26b90680dc9c', '7ea2c43a27c4d0b633be40426ccf89a1'),
        ('public.dashboard_value_series(uuid,uuid,integer,text)',           '08b8451d6fb2674182e7ff07a3cab59e', 'fd18a3ea889331e7e4c03726455adc93')
      ) v(sig, was, now_is)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got not in (r.was, r.now_is) or r.prosecdef or not r.pinned or r.owner <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, search_path public %s, owner %s);',
                               r.sig, r.got, r.prosecdef, r.pinned, r.owner);
    end if;
  end loop;

  if exists (
    select 1 from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname = 'org_daily_stats_rental_correction'
       and (p.pronargs <> 0 or md5(p.prosrc) <> 'e5dd5883dd8b59d01dedbc5062634236')
  ) then
    v_bad := v_bad || ' org_daily_stats_rental_correction exists with another body;';
  end if;

  -- A rollback that left days stored without rental items says so in the
  -- table's comment. Applied over them, PART B would subtract twice.
  if position('[0519 reverted' in coalesce(obj_description('public.org_daily_stats'::regclass, 'pg_class'), '')) > 0 then
    v_bad := v_bad || ' org_daily_stats comment says 0519 was reverted: rebuild the days stored since, then take those words out;';
  end if;

  if v_bad <> '' then
    raise exception 'rental_rule_preflight:%', v_bad using errcode = '55000', hint = 'rental_rule_preflight';
  end if;
end
$pre$;

-- ═══════════════════════════════════════════════════════════════════════════
-- PART A. The functions. No row is written in this part.
-- ═══════════════════════════════════════════════════════════════════════════

-- ═══ 1. get_dashboard_summary (0006) ══════════════════════════════════════
-- The Overview's four figures with no warehouse selected.
create or replace function public.get_dashboard_summary(p_org_id uuid)
returns table (
  item_count          int,
  out_of_stock_count  int,
  low_stock_count     int,
  inventory_value     numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    count(*) filter (
      where status = 'active' and deleted_at is null
    )::int as item_count,
    count(*) filter (
      where status = 'active' and deleted_at is null and quantity_on_hand <= 0
    )::int as out_of_stock_count,
    count(*) filter (
      where status = 'active'
        and deleted_at is null
        and reorder_point > 0
        and quantity_on_hand <= reorder_point
    )::int as low_stock_count,
    coalesce(
      sum(unit_cost * quantity_on_hand) filter (
        where status = 'active' and deleted_at is null
      ),
      0
    ) as inventory_value
  from public.inventory_items
  where organization_id = p_org_id
    -- 0519: rental items are in none of the four figures.
    and is_rental = false
$$;

comment on function public.get_dashboard_summary(uuid) is
  'The Overview''s four figures for one organization in one pass: active items, items at 0 or below, items at '
  'or below their reorder point, and cost-basis value (unit_cost x quantity_on_hand). Active, not deleted, and '
  'since 0519 not rental items, as the valuation views (0179) and inventory_value_on_hand (0227) have it. '
  'SECURITY INVOKER: inventory_items RLS binds the caller.';

-- ═══ 2. inventory_value (0004) ════════════════════════════════════════════
-- The phone's VALUE. 0329 pinned its search_path with ALTER; a restated
-- function keeps only what its CREATE says, so the SET is stated here.
create or replace function public.inventory_value(p_org_id uuid)
returns numeric
language sql
stable
security invoker
set search_path = public
as $$
  select coalesce(sum(unit_cost * quantity_on_hand), 0)
  from public.inventory_items
  where organization_id = p_org_id
    and status = 'active'
    and deleted_at is null
    -- 0519: rental items are left out.
    and is_rental = false
$$;

comment on function public.inventory_value(uuid) is
  'Cost-basis value (unit_cost x quantity_on_hand) of one organization''s active, not deleted items; since 0519 '
  'rental items are left out. SECURITY INVOKER: inventory_items RLS binds the caller.';

-- ═══ 3. low_stock_count (0004) ════════════════════════════════════════════
-- The phone's LOW.
create or replace function public.low_stock_count(p_org_id uuid)
returns int
language sql
stable
security invoker
set search_path = public
as $$
  select count(*)::int
  from public.inventory_items
  where organization_id = p_org_id
    and status = 'active'
    and deleted_at is null
    -- 0519: rental items are left out.
    and is_rental = false
    and reorder_point > 0
    and quantity_on_hand <= reorder_point
$$;

comment on function public.low_stock_count(uuid) is
  'How many of one organization''s active, not deleted items have a reorder point and are at or below it; since '
  '0519 rental items are left out. SECURITY INVOKER: inventory_items RLS binds the caller.';

-- ═══ 4. low_stock_items (0004) ════════════════════════════════════════════
-- The Overview's low stock list with no warehouse selected.
create or replace function public.low_stock_items(p_org_id uuid, p_limit int default 50)
returns table (
  id                uuid,
  name              text,
  sku               text,
  quantity_on_hand  numeric,
  reorder_point     numeric,
  reorder_quantity  numeric,
  primary_location  text
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    i.id,
    i.name,
    i.sku,
    i.quantity_on_hand,
    i.reorder_point,
    i.reorder_quantity,
    l.name as primary_location
  from public.inventory_items i
  left join public.locations l on l.id = i.primary_location_id
  where i.organization_id = p_org_id
    and i.status = 'active'
    and i.deleted_at is null
    -- 0519: rental items are left out.
    and i.is_rental = false
    and i.reorder_point > 0
    and i.quantity_on_hand <= i.reorder_point
  order by (i.quantity_on_hand - i.reorder_point) asc, i.name asc
  limit p_limit
$$;

comment on function public.low_stock_items(uuid, int) is
  'One organization''s active, not deleted items that have a reorder point and are at or below it, furthest '
  'below first; since 0519 rental items are left out. SECURITY INVOKER: inventory_items RLS binds the caller.';

-- ═══ 5. dashboard_history_series_reconstructed (0230) ═════════════════════
-- The rebuilt history: what the nightly refresh stores, and what the public
-- read function answers with for one warehouse, for a member who does not
-- read the stored days, and for a window with a day missing. Its item rule
-- (scope_items) feeds all three series, so one line leaves rental items out
-- of the item count, the value and the low/out count of every day.
create or replace function public.dashboard_history_series_reconstructed(
  p_organization_id uuid,
  p_warehouse_id uuid default null,
  p_days int default 30
)
returns table (
  day_index int,
  item_count int,
  inventory_value numeric,
  low_out_count int
)
language sql
stable
security invoker
set search_path = public
as $$
  with params as (
    select
      greatest(p_days, 1)                                    as days,
      greatest(p_days, 1) - 1                                as last_idx,
      now() - greatest(p_days, 1) * interval '24 hours'      as start_at
  ),
  -- Active, non-deleted, optionally warehouse-scoped items. RLS on
  -- inventory_items applies (SECURITY INVOKER) → per-warehouse/category scope.
  -- (Verbatim from 0224.)
  scope_items as (
    select
      it.id,
      coalesce(it.quantity_on_hand, 0)::numeric as qty,
      coalesce(it.unit_cost, 0)::numeric        as cost,
      coalesce(it.reorder_point, 0)::numeric    as reorder,
      it.created_at
    from public.inventory_items it
    where it.organization_id = p_organization_id
      and it.status = 'active'
      and it.deleted_at is null
      -- 0519: rental items are in none of the three series.
      and it.is_rental = false
      and (p_warehouse_id is null or it.warehouse_id = p_warehouse_id)
  ),
  totals as (
    select coalesce(sum(qty * cost), 0)::numeric as value_today
    from scope_items
  ),
  -- The day spine: one row per index 0..last_idx (days with no movement still
  -- need a series point). Everything below left-joins onto this.
  days as (
    select gs.d as day_index
    from params
    cross join generate_series(0, (select last_idx from params)) as gs(d)
  ),
  -- Per (item, day-bucket) net quantity_change, scope items only + in-window.
  -- Scope predicate + day-bucket clamp are VERBATIM from 0224.
  mov as (
    select
      sm.item_id,
      least(
        (select last_idx from params),
        greatest(
          0,
          (floor(extract(epoch from (sm.created_at - (select start_at from params))) / 86400))::int
        )
      ) as day_index,
      sum(coalesce(sm.quantity_change, 0))::numeric as qty_delta
    from public.stock_movements sm
    join scope_items si on si.id = sm.item_id
    where sm.organization_id = p_organization_id
      and sm.created_at >= (select start_at from params)
    group by 1, 2
  ),
  -- ── inventory value series (verbatim from 0224) ───────────────────────────
  day_value_delta as (
    select m.day_index, sum(m.qty_delta * si.cost)::numeric as value_delta
    from mov m
    join scope_items si on si.id = m.item_id
    group by m.day_index
  ),
  value_spine as (
    select d.day_index, coalesce(dvd.value_delta, 0)::numeric as value_delta
    from days d
    left join day_value_delta dvd on dvd.day_index = d.day_index
  ),
  value_series as (
    select
      vs.day_index,
      (
        (select value_today from totals)
        - coalesce(
            sum(vs.value_delta) over (
              order by vs.day_index desc
              rows between unbounded preceding and 1 preceding
            ),
            0
          )
      )::numeric as inventory_value
    from value_spine vs
  ),
  -- ── item count series (created_at forward sweep, verbatim from 0224) ──────
  -- First day index at which an item is counted (created_at ≤ start+(d+1)·24h).
  -- Items created before the window (x ≤ 0) land at day 0; every item is
  -- ≤ now() = start+days·24h so its bucket ≤ last_idx.
  item_bucket as (
    select greatest(
             0,
             ceil(extract(epoch from (si.created_at - (select start_at from params))) / 86400 - 1)::int
           ) as b
    from scope_items si
  ),
  item_bucket_counts as (
    select b as day_index, count(*)::int as c
    from item_bucket
    group by b
  ),
  item_count_series as (
    select
      d.day_index,
      coalesce(
        sum(ibc.c) over (order by d.day_index rows between unbounded preceding and current row),
        0
      )::int as item_count
    from days d
    left join item_bucket_counts ibc on ibc.day_index = d.day_index
  ),
  -- ── low / out-of-stock series (EVENT-BASED — the 0228 rewrite) ────────────
  -- Total in-window Δ per mover (nonmovers simply have no row → 0 below).
  mover_totals as (
    select m.item_id, sum(m.qty_delta)::numeric as total_delta
    from mov m
    group by m.item_id
  ),
  -- Window-start baseline: EVERY scope item's status at
  --   qty_i(before any in-window delta) = currentQty − total in-window Δ
  -- (0224's qty_i(d) formula evaluated below the item's first delta day; for
  -- nonmovers this is just currentQty — their constant status). Note: NO
  -- created_at filter, matching 0224 exactly (mid-window-created items count
  -- from day 0 with their reconstructed qty).
  base_lowout as (
    select count(*)::int as c
    from scope_items si
    left join mover_totals mt on mt.item_id = si.id
    where (si.qty - coalesce(mt.total_delta, 0))
          <= (case when si.reorder > 0 then si.reorder else 0 end)
  ),
  -- Per (mover, delta-day) suffix sum over the item's OWN delta rows (~k rows
  -- per item — never the day spine): delta_after = Σ Δ on the item's LATER
  -- delta days. The window runs over mov ALONE (narrow sort payload — joining
  -- scope_items here would drag qty/reorder through the big sort and spill);
  -- item qty/threshold join in afterwards, purely additively:
  --   qty_after  = currentQty − delta_after        (end-of-day qty from this
  --                delta day until the item's next delta day)
  --   qty_before = qty_after − Δ(this day)         (qty on the previous
  --                segment — telescopes to the baseline below the first day)
  mover_seg as (
    select
      m.item_id,
      m.day_index,
      m.qty_delta,
      coalesce(
        sum(m.qty_delta) over (
          partition by m.item_id
          order by m.day_index desc
          rows between unbounded preceding and 1 preceding
        ),
        0
      )::numeric as delta_after
    from mov m
  ),
  -- ±1 status-flip events, aggregated per day. Zero-net delta days (rows whose
  -- Δ sums to 0) yield qty_before = qty_after → event 0 → filtered out.
  day_status_delta as (
    select
      e.day_index,
      sum(e.status_change)::int as status_delta
    from (
      select
        ms.day_index,
        ((si.qty - ms.delta_after)
           <= (case when si.reorder > 0 then si.reorder else 0 end))::int
        - ((si.qty - ms.delta_after - ms.qty_delta)
           <= (case when si.reorder > 0 then si.reorder else 0 end))::int as status_change
      from mover_seg ms
      join scope_items si on si.id = ms.item_id
    ) e
    where e.status_change <> 0
    group by e.day_index
  ),
  -- Cumulative sum over the ~days-row spine: baseline + all events ≤ day d
  -- (events on day d take effect on day d — end-of-day, same as 0224).
  low_out_series as (
    select
      d.day_index,
      (
        (select c from base_lowout)
        + coalesce(
            sum(dsd.status_delta) over (
              order by d.day_index
              rows between unbounded preceding and current row
            ),
            0
          )
      )::int as low_out_count
    from days d
    left join day_status_delta dsd on dsd.day_index = d.day_index
  )
  select
    d.day_index,
    ics.item_count,
    vsr.inventory_value,
    los.low_out_count
  from days d
  join item_count_series ics on ics.day_index = d.day_index
  join value_series vsr       on vsr.day_index = d.day_index
  join low_out_series los     on los.day_index = d.day_index
  order by d.day_index
$$;

comment on function public.dashboard_history_series_reconstructed(uuid, uuid, int) is
  'Migration 0228''s dashboard_history_series body (0230 rename-copy) with one change since 0519: rental items '
  'are left out of its item scope, so out of all three series. Rolling now()-anchored 24h buckets, event-based '
  'low/out, backward reconstruction from current state. Internal: feeds refresh_org_daily_stats and the '
  'warehouse/missing-snapshot fallback paths of the public read function. SECURITY INVOKER: RLS binds the '
  'caller; authenticated may execute (required: the INVOKER read function delegates here under the caller''s '
  'role).';

-- ═══ 6. dashboard_history_series (0230) ═══════════════════════════════════
-- The Overview's lines. Only TODAY's row is computed here; closed days come
-- from org_daily_stats or from function 5.
create or replace function public.dashboard_history_series(
  p_organization_id uuid,
  p_warehouse_id uuid default null,
  p_days int default 30
)
returns table (
  day_index int,
  item_count int,
  inventory_value numeric,
  low_out_count int
)
language plpgsql
stable
security invoker
set search_path = public
as $$
declare
  v_days  int  := greatest(p_days, 1);
  v_today date := (now() at time zone 'utc')::date;
  v_have  int;
begin
  -- Snapshots are org-wide: a warehouse-scoped request takes the fully
  -- RLS-scoped reconstructed path (out of scope to snapshot per-warehouse).
  if p_warehouse_id is not null then
    return query
      select * from public.dashboard_history_series_reconstructed(
        p_organization_id, p_warehouse_id, p_days);
    return;
  end if;

  -- Completeness gate: all v_days−1 closed UTC days must be present UNDER
  -- THE CALLER'S RLS VIEW of org_daily_stats (SECURITY INVOKER). Two
  -- populations therefore ALWAYS count zero and take the reconstructed
  -- path: authenticated non-members (whose reconstruction RLS-zeroes —
  -- preserving 0224's all-zero cross-org contract) and warehouse/category-
  -- restricted members (staff/viewer — blocked by the manager+ snapshot
  -- policy; their reconstruction is fully caller-scoped, the pre-0230
  -- behavior). Degenerate v_days = 1 skips the gate (0 < 0 is false), but
  -- the snapshot branch then holds no closed days at all — only the live
  -- TODAY row, itself computed under the caller's RLS.
  select count(*) into v_have
  from public.org_daily_stats s
  where s.organization_id = p_organization_id
    and s.day >= v_today - (v_days - 1)
    and s.day <  v_today;

  if v_have < v_days - 1 then
    return query
      select * from public.dashboard_history_series_reconstructed(
        p_organization_id, null, p_days);
    return;
  end if;

  -- Snapshot hit: closed days from org_daily_stats (day D ↦ index
  -- v_days−1−(v_today−D)) + TODAY computed live from current item state
  -- (same aggregate the old function's last row reduced to). One row per
  -- day_index 0..v_days−1, oldest → newest — shape identical to 0224/0228.
  return query
  (
    select
      (v_days - 1 - (v_today - s.day))::int,
      s.item_count,
      s.inventory_value,
      s.low_out_count
    from public.org_daily_stats s
    where s.organization_id = p_organization_id
      and s.day >= v_today - (v_days - 1)
      and s.day <  v_today
    union all
    select
      v_days - 1,
      count(*)::int,
      coalesce(sum(coalesce(it.quantity_on_hand, 0)::numeric
                   * coalesce(it.unit_cost, 0)::numeric), 0)::numeric,
      count(*) filter (
        where coalesce(it.quantity_on_hand, 0)::numeric
              <= (case when coalesce(it.reorder_point, 0)::numeric > 0
                       then coalesce(it.reorder_point, 0)::numeric
                       else 0 end)
      )::int
    from public.inventory_items it
    where it.organization_id = p_organization_id
      and it.status = 'active'
      and it.deleted_at is null
      -- 0519: rental items are in none of TODAY's three figures.
      and it.is_rental = false
  )
  order by 1;
end;
$$;

comment on function public.dashboard_history_series(uuid, uuid, int) is
  'Per-day Overview series (item_count, inventory_value cost-basis, low_out_count) over a p_days window, '
  'day_index 0..N-1 oldest to newest. Closed days are read from org_daily_stats (managers and above); TODAY is '
  'computed live. Falls back to dashboard_history_series_reconstructed when p_warehouse_id is set or any closed '
  'day is missing from the caller''s RLS view of org_daily_stats. Since 0519 rental items are left out of TODAY '
  'and of the reconstructed path; stored days written before 0519 had the rental items'' share taken out of all '
  'three columns once (an estimate). SECURITY INVOKER, called with '
  'the user''s client; authenticated may execute; anon/public revoked.';

-- ═══ 7. dashboard_value_series (0275) ═════════════════════════════════════
-- The value card's Compare views and its Cost and Retail basis.
create or replace function public.dashboard_value_series(
  p_organization_id uuid,
  p_warehouse_id uuid default null,
  p_days int default 30,
  p_basis text default 'cost'
)
returns table (
  day_index int,
  value numeric
)
language sql
stable
security invoker
set search_path = public
as $$
  with params as (
    select
      greatest(p_days, 1) - 1                            as last_idx,
      now() - greatest(p_days, 1) * interval '24 hours'  as start_at
  ),
  -- Active, non-deleted, optionally warehouse-scoped items. RLS on
  -- inventory_items applies (SECURITY INVOKER) → per-warehouse/category scope.
  -- `basis` selects the per-item multiplier: retail_price for 'retail'
  -- (COALESCE null → 0), unit_cost for anything else ('cost' — parity with
  -- dashboard_history_series' cost value). Mirrors
  -- dashboard_history_series_reconstructed.scope_items verbatim otherwise.
  scope_items as (
    select
      it.id,
      coalesce(it.quantity_on_hand, 0)::numeric as qty,
      case
        when p_basis = 'retail' then coalesce(it.retail_price, 0)::numeric
        else coalesce(it.unit_cost, 0)::numeric
      end                                       as basis
    from public.inventory_items it
    where it.organization_id = p_organization_id
      and it.status = 'active'
      and it.deleted_at is null
      -- 0519: rental items are left out, for both bases.
      and it.is_rental = false
      and (p_warehouse_id is null or it.warehouse_id = p_warehouse_id)
  ),
  totals as (
    select coalesce(sum(qty * basis), 0)::numeric as value_today
    from scope_items
  ),
  -- Day spine: one row per index 0..last_idx (days with no movement still need
  -- a point). Value is linear in qty, so the same reverse-walk the cost series
  -- uses works for any basis: value[d] = value_today − Σ(basis·Δ) on days > d.
  days as (
    select gs.d as day_index
    from params
    cross join generate_series(0, (select last_idx from params)) as gs(d)
  ),
  mov as (
    select
      sm.item_id,
      least(
        (select last_idx from params),
        greatest(
          0,
          (floor(extract(epoch from (sm.created_at - (select start_at from params))) / 86400))::int
        )
      ) as day_index,
      sum(coalesce(sm.quantity_change, 0))::numeric as qty_delta
    from public.stock_movements sm
    join scope_items si on si.id = sm.item_id
    where sm.organization_id = p_organization_id
      and sm.created_at >= (select start_at from params)
    group by 1, 2
  ),
  day_value_delta as (
    select m.day_index, sum(m.qty_delta * si.basis)::numeric as value_delta
    from mov m
    join scope_items si on si.id = m.item_id
    group by m.day_index
  ),
  value_spine as (
    select d.day_index, coalesce(dvd.value_delta, 0)::numeric as value_delta
    from days d
    left join day_value_delta dvd on dvd.day_index = d.day_index
  )
  select
    vs.day_index,
    (
      (select value_today from totals)
      - coalesce(
          sum(vs.value_delta) over (
            order by vs.day_index desc
            rows between unbounded preceding and 1 preceding
          ),
          0
        )
    )::numeric as value
  from value_spine vs
  order by vs.day_index
$$;

comment on function public.dashboard_value_series(uuid, uuid, int, text) is
  'On-demand per-day inventory value series for the Overview value card''s Compare and basis controls (0275). '
  'Returns (day_index 0..N-1 oldest to newest, value) = SUM(basis x reconstructed per-day quantity), '
  'basis=''retail'' uses retail_price (COALESCE 0), anything else unit_cost. Since 0519 rental items are left '
  'out, for both bases. Reconstructed only: walks stock_movements back from current state with the price held '
  'constant, so history is approximate. SECURITY INVOKER: RLS binds the caller; authenticated may execute; '
  'anon/public revoked.';

-- ═══════════════════════════════════════════════════════════════════════════
-- PART B. The stored days. The only part of this file that writes rows:
-- org_daily_stats.inventory_value, item_count and low_out_count. See PART B
-- IN FULL in the header for what it changes, how many rows, and why it runs
-- once.
-- ═══════════════════════════════════════════════════════════════════════════

-- ═══ 8. The correction's reader ═══════════════════════════════════════════
-- Read-only. One row per stored day the correction changes, with what is
-- stored, the rental items' share and the corrected figure for each of the
-- three columns. It holds every rule of the correction, so a check before
-- the release, the block below and the tests all read the same thing. Once
-- the marker is in the table's comment it returns no row: kept rather than
-- dropped so the tests and the lock script run this text and not a copy,
-- and unable to feed a second application.
create or replace function public.org_daily_stats_rental_correction()
returns table (
  organization_id uuid,
  day             date,
  stored_value            numeric,
  rental_value            numeric,
  corrected_value         numeric,
  stored_item_count       int,
  rental_item_count       int,
  corrected_item_count    int,
  stored_low_out_count    int,
  rental_low_out_count    int,
  corrected_low_out_count int
)
language sql
stable
security invoker
set search_path = public
as $$
  with armed as (
    -- Once the correction is applied the table's comment holds the marker,
    -- and this function answers no row: its result cannot be applied twice.
    select position('[0519: rental items taken out of the stored days]'
                    in coalesce(obj_description('public.org_daily_stats'::regclass, 'pg_class'), '')) = 0 as yes
  ),
  rental_items as (
    -- Today's rental items: active and not deleted.
    select
      it.id,
      it.organization_id,
      coalesce(it.quantity_on_hand, 0)::numeric as qty,
      coalesce(it.unit_cost, 0)::numeric        as cost,
      coalesce(it.reorder_point, 0)::numeric    as reorder,
      it.created_at
    from public.inventory_items it
    where it.is_rental
      and it.status = 'active'
      and it.deleted_at is null
  ),
  at_close as (
    -- Per stored day D: each rental item created before D's close, (D + 1)
    -- 00:00 UTC, with its quantity then: today's less its movements since
    -- (one lookup on stock_movements_item_created_idx).
    select
      s.organization_id,
      s.day,
      s.inventory_value,
      s.item_count,
      s.low_out_count,
      ri.cost,
      ri.reorder,
      ri.qty - coalesce((
        select sum(sm.quantity_change)
        from public.stock_movements sm
        where sm.item_id = ri.id
          and sm.created_at >= ((s.day + 1)::timestamp at time zone 'utc')
      ), 0) as qty_then
    from public.org_daily_stats s
    join rental_items ri
      on ri.organization_id = s.organization_id
     and ri.created_at < ((s.day + 1)::timestamp at time zone 'utc')
    where (select yes from armed)
  ),
  shares as (
    select
      ac.organization_id,
      ac.day,
      ac.inventory_value as stored_value,
      ac.item_count      as stored_item_count,
      ac.low_out_count   as stored_low_out_count,
      -- Value: unit cost times the quantity then, never below 0.
      coalesce(sum(greatest(ac.cost, 0) * greatest(ac.qty_then, 0)), 0)::numeric as rental_value,
      -- Items: each rental item that existed then.
      count(*)::int as rental_item_count,
      -- Low or out: the history functions' own test, on the quantity then
      -- and today's reorder point.
      (count(*) filter (
        where ac.qty_then <= (case when ac.reorder > 0 then ac.reorder else 0 end)
      ))::int as rental_low_out_count
    from at_close ac
    group by ac.organization_id, ac.day, ac.inventory_value, ac.item_count, ac.low_out_count
  ),
  corrected as (
    select
      sh.*,
      greatest(sh.stored_value - sh.rental_value, 0)::numeric              as corrected_value,
      greatest(sh.stored_item_count - sh.rental_item_count, 0)::int        as corrected_item_count,
      greatest(sh.stored_low_out_count - sh.rental_low_out_count, 0)::int  as corrected_low_out_count
    from shares sh
  )
  select
    c.organization_id,
    c.day,
    c.stored_value,
    c.rental_value,
    c.corrected_value,
    c.stored_item_count,
    c.rental_item_count,
    c.corrected_item_count,
    c.stored_low_out_count,
    c.rental_low_out_count,
    c.corrected_low_out_count
  from corrected c
  where c.corrected_value <> c.stored_value
     or c.corrected_item_count <> c.stored_item_count
     or c.corrected_low_out_count <> c.stored_low_out_count
$$;

-- A new function starts with EXECUTE for PUBLIC plus the default grants.
revoke all on function public.org_daily_stats_rental_correction() from public, anon, authenticated, service_role;
grant execute on function public.org_daily_stats_rental_correction() to service_role;

comment on function public.org_daily_stats_rental_correction() is
  'Read-only (0519). One row per stored org_daily_stats day that still holds rental items: what is stored, the '
  'rental items'' share at that day''s close and the corrected figure (stored less share, never below 0) for '
  'inventory_value, item_count and low_out_count. The share is taken from today''s active, not deleted rental '
  'items created before (day + 1) 00:00 UTC, at their quantity then (today''s less their movements since). 0519 '
  'applied the corrected figures once and marked the table''s comment; with the marker there this function '
  'returns no row. EXECUTE: service_role only.';

-- ═══ 9. The correction, once ══════════════════════════════════════════════
set statement_timeout = '30s';

do $fix$
declare
  v_marker  constant text := '[0519: rental items taken out of the stored days]';
  v_comment text := coalesce(obj_description('public.org_daily_stats'::regclass, 'pg_class'), '');
  v_changed int;
  v_floored int;
  v_counts  int;
  v_orgs    int;
begin
  if position(v_marker in v_comment) > 0 then
    raise notice '0519: the stored days were corrected before; no row changed.';
    return;
  end if;

  -- One pass of the reader; its three columns, only its rows, each row on
  -- its own organization and day.
  with c as materialized (
    select * from public.org_daily_stats_rental_correction()
  ),
  upd as (
    update public.org_daily_stats s
       set inventory_value = c.corrected_value,
           item_count      = c.corrected_item_count,
           low_out_count   = c.corrected_low_out_count
      from c
     where s.organization_id = c.organization_id
       and s.day = c.day
    returning s.organization_id,
              (c.rental_value > c.stored_value) as floored,
              (c.rental_item_count > c.stored_item_count
               or c.rental_low_out_count > c.stored_low_out_count) as count_floored
  )
  select count(*), count(*) filter (where floored), count(*) filter (where count_floored),
         count(distinct upd.organization_id)
    into v_changed, v_floored, v_counts, v_orgs
    from upd;

  -- The marker, in the same statement as the rows. 0230's comment restated;
  -- the bracketed words are v_marker, letter for letter (the postcheck reads
  -- them back).
  comment on table public.org_daily_stats is
    'Close-of-UTC-day Overview snapshot per organization (0230): active item count, cost-basis inventory value, '
    'low/out-of-stock count. Written by refresh_org_daily_stats (nightly pg_cron 00:10 UTC, and a missed '
    'night''s days). A closed day is not rewritten by later edits, with one exception: '
    '[0519: rental items taken out of the stored days] on every day stored before it, in all three columns, an '
    'estimate from the rental items, quantities, costs and reorder points of that moment (a day can keep a '
    'small leftover, or stop at 0). Days stored since leave rental items out by rule. SELECT is for managers '
    'and above only (rls_manager_org_ids): the rows are organization-wide totals.';

  raise notice '0519: rental items taken out of % stored days in % organizations (% with a value stopped at 0, % with a count stopped at 0).',
    v_changed, v_orgs, v_floored, v_counts;
end
$fix$;

reset statement_timeout;

-- ═══ 10. Postcheck ════════════════════════════════════════════════════════
do $post$
declare
  v_bad text := '';
  r     record;
begin
  for r in
    select v.sig, v.now_is, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.provolatile,
           coalesce('search_path=public' = any(p.proconfig), false) as pinned
      from (values
        ('public.get_dashboard_summary(uuid)',                              '8e948f3252f088bc9847c0d022e8f359'),
        ('public.inventory_value(uuid)',                                    'a5bef27deb890c8b9f72932271a7405c'),
        ('public.low_stock_count(uuid)',                                    '817d952493cd3084edef550cd0bbc01e'),
        ('public.low_stock_items(uuid,integer)',                            'b67cc6724608451b5cfff524a106cfa5'),
        ('public.dashboard_history_series_reconstructed(uuid,uuid,integer)', '23bc2c2af2487e9d0c037ab8ae8a4de1'),
        ('public.dashboard_history_series(uuid,uuid,integer)',              '7ea2c43a27c4d0b633be40426ccf89a1'),
        ('public.dashboard_value_series(uuid,uuid,integer,text)',           'fd18a3ea889331e7e4c03726455adc93'),
        ('public.org_daily_stats_rental_correction()',                      'e5dd5883dd8b59d01dedbc5062634236')
      ) v(sig, now_is)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null or r.got <> r.now_is or r.prosecdef or r.provolatile <> 's' or not r.pinned then
      v_bad := v_bad || format(' %s;', r.sig);
    end if;
  end loop;

  if position('[0519: rental items taken out of the stored days]'
              in coalesce(obj_description('public.org_daily_stats'::regclass, 'pg_class'), '')) = 0 then
    v_bad := v_bad || ' org_daily_stats comment has no marker;';
  end if;

  if v_bad <> '' then
    raise exception 'rental_rule_postcheck:%', v_bad using errcode = '55000', hint = 'rental_rule_postcheck';
  end if;
end
$post$;

-- The seven still answer a signed-in member; the reader answers the service
-- role only. (Its own block: it reads no catalog table.)
do $post_grants$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.get_dashboard_summary(uuid)',
    'public.inventory_value(uuid)',
    'public.low_stock_count(uuid)',
    'public.low_stock_items(uuid,integer)',
    'public.dashboard_history_series_reconstructed(uuid,uuid,integer)',
    'public.dashboard_history_series(uuid,uuid,integer)',
    'public.dashboard_value_series(uuid,uuid,integer,text)']
  loop
    if not has_function_privilege('authenticated', v_sig, 'execute') then
      v_bad := v_bad || format(' %s lost authenticated;', v_sig);
    end if;
  end loop;
  if has_function_privilege('authenticated', 'public.org_daily_stats_rental_correction()', 'execute')
     or has_function_privilege('anon', 'public.org_daily_stats_rental_correction()', 'execute')
     or not has_function_privilege('service_role', 'public.org_daily_stats_rental_correction()', 'execute') then
    v_bad := v_bad || ' org_daily_stats_rental_correction grants are not service_role only;';
  end if;
  if v_bad <> '' then
    raise exception 'rental_rule_postcheck:%', v_bad using errcode = '55000', hint = 'rental_rule_postcheck';
  end if;
end
$post_grants$;

-- PostgREST learns nothing new: no name, argument or grant it serves changed.

reset lock_timeout;
