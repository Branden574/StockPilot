-- 0498_pick_same_item_racks.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- The racks a pick suggests when one order has the same item on two lines.
--
-- THE FLAW (since 0495; phone walk R1, 2026-12-03, step 8). pick_rack_options
-- works each line's suggestion out on its own, as if the line were its item's
-- only one. An item on two lines (2, then 1) whose first rack holds 1: both
-- lines were offered that rack, suggested for each. The pick draws the lines
-- one after the other (in line id order since 0497), so the first line takes
-- the rack's only unit. A picker who sent the second line's suggestion was
-- refused ("A rack you chose no longer holds this item") and nothing moved.
-- Left alone, the pick completed.
--
-- THE SAME CASE FROM THE OTHER SIDE. Two lines of one item choosing one rack:
-- 1 and 1 from a rack holding 2 is drawn, as it always was. 1 and 2 is
-- refused on the second line with pick_rack_short (it asks 2 of the 1 left).
-- But 2 and 1 was refused with pick_rack_not_holding, which tells the picker
-- to reload a page that is not out of date.
--
-- WHAT THIS FILE DOES (every added line is tagged '-- item-walk'; two
-- existing lines read walked instead of drawable):
--   1. pick_rack_options walks an item's lines one after the other, in line
--      id order, as the pick draws them: a later line starts where the
--      earlier lines' owed quantities end. Its quantity is what is left of
--      each place after them, its suggested_take and unlisted_take are its
--      own share, and a place they empty is not listed for it (list_order
--      numbers only the places shown). The example: the first line A 1 (holds
--      1) and B 1 (holds 5); the second line B 1 (holds 4), A not listed.
--      Why what is left and not the whole holding: the web chooser and core
--      read quantity as what a rack can give the line. A radio is disabled
--      below the line's quantity, a split box stops at it, the pre-check
--      refuses above it, and suggestedPickRacks walks it for a smaller pick.
--      With the whole holding, each of those would still offer the second
--      line the rack the first line empties.
--   2. _pick_racks_flag: a place this pick's earlier lines of the item
--      emptied (by chosen racks or the automatic draw) is refused as a rack
--      short for this line, as when they leave some but too little:
--      pick_rack_short with what is left for it (0) and the line's quantity,
--      not pick_rack_not_holding. The numbers stay per line, as 0495 has them
--      (its C6: "checked against the 2 the first left"), which is also what
--      a later line's options now show. The added block runs only when the
--      place holds nothing for the line, so only the code changes, never
--      whether there is a refusal.
--
-- HIDDEN STOCK (0371/0377: no per-location figure of a place the caller may
-- not see). Every number a later line returns is the difference of two
-- answers one line of the item could get: one owing l_before, one owing
-- l_before plus the line's own. No row, rank or running total of a hidden
-- place is returned, and nothing more than such single-line answers show.
-- pgTAP 0498 L1 checks the differences.
--
-- UNCHANGED: signatures, SECURITY DEFINER (pick_rack_options) and INVOKER
-- (_pick_racks_flag), search_path, owners and grants; the draw itself; every
-- other refusal and its order. A line nothing comes before (its item's only
-- line, or the first by id) gets drawable's own rows and numbers, by
-- construction. So orders whose items are each on one line get byte-identical
-- answers: pgTAP 0498 S1, and the side-by-side added to the 0495, 0496 and
-- 0497 tests over their fixtures.
--
-- CLIENTS. The pick screen needs no change, the phone branch included. The
-- chooser, its pre-check and suggestedPickRacks read one line's rows. The pick
-- slip reads each item's first line, which still shows the whole holdings.
-- One core function reads several lines' rows together: completionRackTakes,
-- for the "Mark picking complete" confirm on the order page. It tries each of
-- an item's lines as if its rows walked from the item's first unit. With
-- entered (saved) quantities whose total is at most a later line's owed
-- quantity, it can then give that later line's share as the item's split.
-- One-click is unaffected: with two lines owing something, the total is more
-- than either line owes. Its fix: use only the rows of the item's line with
-- the lowest id.
--
-- PROOF (pgTAP 0498 P1): pick_rack_options minus its '-- item-walk' lines,
-- with 'from walked d' read as 'from drawable d', IS 0496's body (2e35b2fc);
-- _pick_racks_flag minus its '-- item-walk' lines IS 0495's (019190f9). The
-- post-check below checks the same.
--
-- PERMISSIONS AND LOCKS: permissions unchanged. pick_rack_options takes no
-- lock (stable, reads only). _pick_racks_flag reads stock_movements on a
-- refusal path only, under the item lock the pick already holds.
--
-- LIVE APPLY. No table is created, altered or rewritten and no row changes.
-- CREATE OR REPLACE keeps owners, grants and comments (both comments are
-- restated with a 0498 note). A call already running finishes on the body it
-- started with. lock_timeout 900ms: 55P03 stops the file with nothing
-- applied, and it can be run again. The preflight refuses (55000) unless each
-- body and header is the one this file was built from.
--
-- ORDER: after 0497. The web needs nothing to run with it. The core change
-- above should ship with it or before it. Until then, the confirm can give
-- the wrong split in the saved-quantity case. The draw is right either way.
-- REVERT: rollout-0497/revert/0498_pick_same_item_racks_revert.sql (outside
-- the repo) puts back both bodies and comments as 0497 left them. Revert 0498
-- before reverting 0497.

set lock_timeout = '900ms';

-- ═══════════════════════════════════════════════════════════════════════════
-- 0) Preflight: each body is the one this file was built from, with its header.
-- ═══════════════════════════════════════════════════════════════════════════
do $pre$
declare
  r record;
begin
  for r in
    select v.sig, v.want, v.definer, v.cfg, p.oid as poid, md5(p.prosrc) as got,
           p.prosecdef, p.proconfig::text as got_cfg, pg_catalog.pg_get_userbyid(p.proowner) as own
      from (values
        ('public.pick_rack_options(uuid)',                            '2e35b2fcf092a9709e7454e9e5a5a411', true,  '{"search_path=public, pg_temp"}'),
        ('public._pick_racks_flag(uuid,uuid,uuid,uuid,numeric,jsonb)', '019190f96bc2612f830e0fc9986a152b', false, '{search_path=public}')
      ) v(sig, want, definer, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null or r.got is distinct from r.want or r.prosecdef is distinct from r.definer
       or r.got_cfg is distinct from r.cfg or r.own is distinct from 'postgres' then
      raise exception '0498: % is not the body or header this file was built from (md5 %, definer %, config %, owner %)',
        r.sig, coalesce(r.got, '<missing>'), r.prosecdef, r.got_cfg, r.own
        using errcode = '55000';
    end if;
  end loop;
end $pre$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 1) public.pick_rack_options(uuid): 0496's body plus the lines tagged
--    '-- item-walk' (the walked step), and the two reads of drawable after it
--    read walked. Header, owner and ACL unchanged; comment restated with a
--    0498 note.
-- ═══════════════════════════════════════════════════════════════════════════
create or replace function public.pick_rack_options(p_order_id uuid)
returns table (
  line_id         uuid,
  item_id         uuid,
  location_id     uuid,
  location_name   text,
  location_kind   text,
  parent_name     text,
  quantity        numeric,
  list_order      integer,
  suggested_for   numeric,
  suggested_take  numeric,
  unlisted_take   numeric
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $function$
declare
  v_uid uuid := auth.uid();
  v_org uuid;
  v_wh  uuid;
begin
  if v_uid is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  -- One answer for a missing order and another organization's (no probing).
  select o.organization_id, o.warehouse_id into v_org, v_wh
    from public.order_requests o where o.id = p_order_id;
  if v_org is null or not public.is_org_member(v_org) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  if not public.module_enabled(v_org, 'orders') then
    raise exception 'module_disabled' using errcode = 'P0001', hint = 'module_disabled';
  end if;

  -- Holdings the caller may not see reach the answer only through two
  -- numbers: a listed place's suggested_take (what the automatic draw of the
  -- owed quantity takes from it) and the line's one unlisted_take. No row,
  -- rank or running total of such a holding is returned (0371/0377: totals
  -- only, never per location); list_order numbers the listed places among
  -- themselves, by their own kind, age and id.
  -- Known gap, kept for now: organization-level racks and Sites (no
  -- warehouse) are never listed (and _pick_racks_flag refuses them), though
  -- the automatic draw takes from them; their share is in unlisted_take.
  -- item-walk: since 0498 an item's lines are walked one after the other, in line id order, as the pick
  -- item-walk: draws them (0497): a later line starts where the earlier lines' owed quantities end. Its
  -- item-walk: quantity is what is left of a place after them, its takes are its own share, and a place
  -- item-walk: they empty is not listed for it. Every number it returns is the difference of two answers
  -- item-walk: one line of the item could get (owing l_before, and l_before plus l_owed), so nothing more
  -- item-walk: about places not listed reaches the caller than such a line shows.
  return query
  with lines as (
    select ol.id as l_id, ol.item_id as l_item,
           greatest(coalesce(ol.quantity_requested, 0) - coalesce(ol.quantity_fulfilled, 0), 0) as l_owed
           -- item-walk: what the order's earlier lines of the item (lower line id) owe together.
         , coalesce(sum(greatest(coalesce(ol.quantity_requested, 0) - coalesce(ol.quantity_fulfilled, 0), 0)) over (  -- item-walk
             partition by ol.item_id order by ol.id rows between unbounded preceding and 1 preceding), 0) as l_before  -- item-walk
      from public.order_request_lines ol
     where ol.order_request_id = p_order_id
       and public.caller_can_read_item(ol.item_id)
  ),
  -- Every holding the engine's placed draw would use for the item, in its
  -- order (ledger.apply_level_delta_for: no warehouse or deleted filter), and
  -- what the automatic draw of the line's owed quantity takes from it.
  -- pick-local: since 0496 a pick draws only live places in the order's warehouse or at
  -- pick-local: organization level, so only those count here (the join below).
  drawable as (
    select ln.l_id, ln.l_item, ln.l_owed,
           s.location_id as d_loc, s.quantity as d_qty,
           l.name as d_name, l.kind as d_kind, l.parent_id as d_parent, l.created_at as d_created,
           -- coalesce: an organization-level place (warehouse_id NULL) is
           -- not listed, and its share must count in unlisted_take.
           coalesce(l.warehouse_id = v_wh and l.deleted_at is null
                    and public.location_holdings_visible(l.id), false) as d_listed,
           least(s.quantity,
                 greatest(0, ln.l_owed - coalesce(sum(s.quantity) over (
                   partition by ln.l_id
                   order by (case when l.kind = 'unplaced' then 1 else 0 end), l.created_at, l.id
                   rows between unbounded preceding and 1 preceding), 0))) as d_take
           -- item-walk: d_take above walks from the item's first unit, as if the line were the item's only one;
           -- item-walk: walked (below) starts the line's walk l_before units in. d_ahead: what the places ahead
           -- item-walk: of this one hold (d_take's running total).
         , ln.l_before as d_before  -- item-walk
         , coalesce(sum(s.quantity) over (  -- item-walk
             partition by ln.l_id  -- item-walk
             order by (case when l.kind = 'unplaced' then 1 else 0 end), l.created_at, l.id  -- item-walk
             rows between unbounded preceding and 1 preceding), 0) as d_ahead  -- item-walk
      from lines ln
      join public.item_stock_levels s on s.item_id = ln.l_item and s.quantity > 0
      join public.locations l on l.id = s.location_id and l.kind is distinct from 'staging'
       and (l.warehouse_id is null or l.warehouse_id = v_wh) and l.deleted_at is null  -- pick-local
  ),
  -- item-walk: per line, the places with something left for it once the item's earlier lines have taken what
  -- item-walk: they owe, in the draw order above: what is left there (d_qty) and what this line's walk takes
  -- item-walk: there (d_take). A line nothing comes before (l_before 0: its item's only line, or the first) gets
  -- item-walk: drawable's own rows and numbers, the answer before 0498 exactly.
  walked as (  -- item-walk
    select d.l_id, d.l_item, d.l_owed, d.d_loc, d.d_name, d.d_kind, d.d_parent, d.d_created, d.d_listed,  -- item-walk
           case when d.d_before = 0 then d.d_qty  -- item-walk
                else d.d_qty - least(d.d_qty, greatest(0, d.d_before - d.d_ahead)) end as d_qty,  -- item-walk
           case when d.d_before = 0 then d.d_take  -- item-walk
                else least(d.d_qty, greatest(0, d.d_before + d.l_owed - d.d_ahead))  -- item-walk
                     - least(d.d_qty, greatest(0, d.d_before - d.d_ahead)) end as d_take  -- item-walk
      from drawable d  -- item-walk
     where d.d_before = 0 or d.d_qty > least(d.d_qty, greatest(0, d.d_before - d.d_ahead))  -- item-walk
  ),  -- item-walk
  unlisted as (
    select d.l_id as u_line, coalesce(sum(d.d_take) filter (where not d.d_listed), 0) as u_take
      from walked d
     group by d.l_id
  )
  select d.l_id, d.l_item, d.d_loc, d.d_name, d.d_kind,
         (select p.name from public.locations p where p.id = d.d_parent and p.deleted_at is null),
         d.d_qty,
         (row_number() over (partition by d.l_id
                             order by (case when d.d_kind = 'unplaced' then 1 else 0 end), d.d_created, d.d_loc))::integer,
         d.l_owed, d.d_take, u.u_take
    from walked d
    join unlisted u on u.u_line = d.l_id
   where d.d_listed
   order by 1, 8;
end;
$function$;

comment on function public.pick_rack_options(uuid) is
  '0495: the pick screen''s racks. Per order line, the places the caller may choose: holdings of the item (quantity > 0, not Staging) at live locations in the order''s warehouse the caller may see (location_holdings_visible), for items the caller may read (caller_can_read_item), in the engine''s placed order (Unplaced last, then location age; id breaks ties), numbered among themselves (list_order). The automatic split is worked out here for the line''s owed quantity (suggested_for): suggested_take per listed place and one unlisted_take a line for every place not listed. No rank or running total over holdings the caller may not see is returned. Organization-level racks and Sites are not listed (a known gap). 42501 unauthenticated; P0002 order_request_not_found (also another organization''s order); P0001 module_disabled. Since 0496 the sums count only the places a pick draws from (live, in the order''s warehouse or at organization level), so unlisted_take is what the pick takes from organization-level places and local places the caller may not see; other warehouses'' and archived holdings count nowhere. Since 0498 an order''s lines of one item are walked one after the other in line id order, as the pick draws them (0497): a later line starts where the earlier lines'' owed quantities end, so its quantity is what is left of each place after them, its suggested_take and unlisted_take are its own share, and a place they empty is not listed for it (list_order numbers only the places shown). An item''s only or first line is answered exactly as before. Every number a later line returns is the difference of two answers a single line of the item could get, so nothing more about places not listed is returned.';

-- ═══════════════════════════════════════════════════════════════════════════
-- 2) public._pick_racks_flag: 0495's body plus the lines tagged
--    '-- item-walk'. Header, owner and ACL (no API role) unchanged; comment
--    restated with a 0498 note.
-- ═══════════════════════════════════════════════════════════════════════════
create or replace function public._pick_racks_flag(
  p_org     uuid,
  p_wh      uuid,
  p_line_id uuid,
  p_item_id uuid,
  p_batch   numeric,
  p_racks   jsonb
)
returns text
language plpgsql
set search_path = public
as $function$
declare
  v_sum  numeric;
  v_have numeric;
  v_took numeric;  -- item-walk
  v_loc  record;
  v_locs uuid[] := '{}'::uuid[];
  v_qtys numeric[] := '{}'::numeric[];
  r      record;
begin
  if p_racks is null then
    return null;
  end if;

  select coalesce(sum((x ->> 'quantity')::numeric), 0) into v_sum
    from jsonb_array_elements(p_racks) x;
  if v_sum <> coalesce(p_batch, 0) then
    raise exception 'pick_racks_sum_mismatch' using errcode = 'P0001',
      detail = jsonb_build_object('line_id', p_line_id, 'chosen', trim_scale(v_sum), 'picking', trim_scale(coalesce(p_batch, 0)))::text;
  end if;

  -- The chosen holdings, locked in one fixed order (location id). The caller
  -- already holds the item row, which every ledger writer takes first.
  perform 1
     from public.item_stock_levels s
    where s.item_id = p_item_id
      and s.location_id in (select (x ->> 'location_id')::uuid from jsonb_array_elements(p_racks) x)
    order by s.location_id
      for update of s;

  for r in
    select (t.x ->> 'location_id')::uuid as location_id, (t.x ->> 'quantity')::numeric as quantity
      from jsonb_array_elements(p_racks) with ordinality as t(x, n)
     order by t.n
  loop
    select l.organization_id, l.warehouse_id, l.kind, l.deleted_at into v_loc
      from public.locations l where l.id = r.location_id;
    -- Another organization's location answers as no location at all.
    if not found or v_loc.organization_id is distinct from p_org or v_loc.deleted_at is not null then
      raise exception 'pick_rack_not_found' using errcode = 'P0002',
        detail = jsonb_build_object('line_id', p_line_id, 'location_id', r.location_id)::text;
    end if;
    -- Known gap, kept for now: an organization-level rack or Site (no
    -- warehouse) is refused here and never listed by pick_rack_options,
    -- though the automatic draw takes from it (its share counts in
    -- pick_rack_options.unlisted_take). Choosing one needs its own rule for
    -- who may draw stock that belongs to no warehouse.
    if v_loc.warehouse_id is distinct from p_wh then
      raise exception 'pick_rack_wrong_warehouse' using errcode = 'P0001',
        detail = jsonb_build_object('line_id', p_line_id, 'location_id', r.location_id)::text;
    end if;
    -- The engine's rule (0292: kind NULL is a Site, and is drawn from).
    if v_loc.kind is not distinct from 'staging' then
      raise exception 'pick_rack_staging' using errcode = 'P0001',
        detail = jsonb_build_object('line_id', p_line_id, 'location_id', r.location_id)::text;
    end if;
    select s.quantity into v_have
      from public.item_stock_levels s
     where s.item_id = p_item_id and s.location_id = r.location_id;
    -- item-walk: a place this pick's earlier lines of the item (drawn first, in line id order) emptied is
    -- item-walk: refused as a rack short for this line, as when they left some but too little: pick_rack_short
    -- item-walk: with what is left for it (0) and its quantity, not pick_rack_not_holding ("reload the page").
    -- item-walk: What they took is in their movement rows, written in this transaction and stamped with the
    -- item-walk: order only after the last line. Entered only when this line is refused anyway: only the code
    -- item-walk: changes.
    if coalesce(v_have, 0) <= 0 then  -- item-walk
      select coalesce(-sum(h.quantity), 0) into v_took  -- item-walk
        from public.stock_movements m  -- item-walk
        cross join lateral unnest((m.draw).holdings) h  -- item-walk
       where m.organization_id = p_org and m.item_id = p_item_id and m.created_at = now()  -- item-walk
         and m.movement_type = 'transfer' and m.user_id = auth.uid() and m.reference_type is null  -- item-walk
         and h.location_id = r.location_id and h.quantity < 0;  -- item-walk
      if v_took > 0 then  -- item-walk
        raise exception 'pick_rack_short' using errcode = 'P0001',  -- item-walk
          detail = jsonb_build_object('line_id', p_line_id, 'location_id', r.location_id,  -- item-walk
                                      'holds', trim_scale(coalesce(v_have, 0)), 'chosen', trim_scale(r.quantity))::text;  -- item-walk
      end if;  -- item-walk
    end if;  -- item-walk
    if v_have is null or v_have <= 0 then
      raise exception 'pick_rack_not_holding' using errcode = 'P0001',
        detail = jsonb_build_object('line_id', p_line_id, 'location_id', r.location_id)::text;
    end if;
    if v_have < r.quantity then
      raise exception 'pick_rack_short' using errcode = 'P0001',
        detail = jsonb_build_object('line_id', p_line_id, 'location_id', r.location_id,
                                    'holds', trim_scale(coalesce(v_have, 0)), 'chosen', trim_scale(r.quantity))::text;
    end if;
    v_locs := v_locs || r.location_id;
    v_qtys := v_qtys || r.quantity;
  end loop;

  return pg_current_xact_id()::text || '/' || p_item_id::text || '/'
         || array_to_string(v_locs, ',') || '/' || array_to_string(v_qtys, ',');
end;
$function$;

comment on function public._pick_racks_flag(uuid, uuid, uuid, uuid, numeric, jsonb) is
  '0495: one line''s chosen racks, checked after the caller locked the item: the quantities add up to the line''s batch (P0001 pick_racks_sum_mismatch); the chosen holdings are locked FOR UPDATE in location id order; each location exists, is live and in the order''s organization (P0002 pick_rack_not_found), in the order''s warehouse (P0001 pick_rack_wrong_warehouse), not Staging (P0001 pick_rack_staging), holds the item (P0001 pick_rack_not_holding) and at least the quantity chosen (P0001 pick_rack_short). Returns the stockpilot.pick_from value <transaction id>/<item>/<locations>/<quantities> for the draw engine, or NULL when the line has no choice. No API role may execute it. Since 0498 a place this pick''s earlier lines of the item emptied (chosen or automatic draws) is refused as a rack short for this line, as when they left some but too little: P0001 pick_rack_short with holds = what is left for it (0) and chosen = its quantity, not pick_rack_not_holding.';

-- ═══════════════════════════════════════════════════════════════════════════
-- 3) Post-check: the bodies are this file's, and minus their tagged lines
--    (pick_rack_options' two reads of walked read as drawable) 0496's and
--    0495's; EXECUTE as before.
-- ═══════════════════════════════════════════════════════════════════════════
do $post$
declare
  r record;
begin
  for r in
    select v.sig, v.whole, v.base, md5(p.prosrc) as got_whole,
           md5(replace(regexp_replace(p.prosrc, '\n[^\n]*-- item-walk[^\n]*', '', 'g'), 'from walked d', 'from drawable d')) as got_base,
           v.api, has_function_privilege('anon', p.oid, 'execute') as anon,
           has_function_privilege('authenticated', p.oid, 'execute') as authn,
           has_function_privilege('service_role', p.oid, 'execute') as svc
      from (values
        ('public.pick_rack_options(uuid)',                            '37584d30ba6a949c374d8a89677a80e8', '2e35b2fcf092a9709e7454e9e5a5a411', true),
        ('public._pick_racks_flag(uuid,uuid,uuid,uuid,numeric,jsonb)', 'caa5d39f4abcf5cbf4f53c5171aa4efd', '019190f96bc2612f830e0fc9986a152b', false)
      ) v(sig, whole, base, api)
      join pg_proc p on p.oid = v.sig::regprocedure
  loop
    if r.got_whole is distinct from r.whole or r.got_base is distinct from r.base
       or r.anon or r.authn is distinct from r.api or r.svc is distinct from r.api then
      raise exception '0498 post-check: % is not this file''s body or its EXECUTE changed (md5 %, without item-walk lines %, anon %, authenticated %, service_role %)',
        r.sig, r.got_whole, r.got_base, r.anon, r.authn, r.svc
        using errcode = '55000';
    end if;
  end loop;
end $post$;

reset lock_timeout;
