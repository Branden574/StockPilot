-- 0496_pick_local_warehouse.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- A pick with no rack choice takes stock only from the order's own warehouse
-- and only from live locations (owner-approved).
--
-- Today complete_picking draws each line with adjust_stock(item, -batch,
-- 'transfer', NULL, ...), and the draw engine (ledger.apply_level_delta_for,
-- 0373) takes the item's holdings by location age with one filter: never
-- Staging. So a pick in warehouse One could take stock sitting on a rack in
-- warehouse Two, or on a rack that was archived (deleted_at set). After this
-- file, a pick takes only from places in the order's warehouse that are not
-- archived, plus organization-level places (warehouse_id NULL: 0343 and 0377
-- count those as local, never foreign). Sites (kind NULL) and Unplaced in the
-- order's warehouse stay drawable, in the same order as before.
--
-- ONLY THE PICK CHANGES. The engine is shared by shipments, manual
-- adjustments and write-offs, receipt reversals, kits, returns and cycle
-- counts; each of those draws exactly as before. The pick tells the engine
-- its warehouse the way 0495's rack choice tells it the racks: a transaction
-- flag, stockpilot.pick_local = '<transaction id>/<item>/<warehouse>',
-- raised by complete_picking and complete_picking_with_racks around each
-- line's one adjust_stock call and put back right after. The engine reads it
-- only for a recorded 'placed' decrement of that item in that transaction.
--
-- WHAT THIS FILE DOES (every added line is tagged '-- pick-local'):
--   1. ledger.apply_level_delta_for: when the flag is raised for this
--      transaction and item, and a recorded placed decrement still needs
--      stock after 0495's chosen racks, it draws the placed order filtered to
--      live locations in the flag's warehouse or at organization level. If
--      they hold less than the draw: P0001 pick_short_in_warehouse, detail
--      {item_id, available, picking, staging} (available: what this
--      warehouse's pickable places hold; staging: what its Staging holds),
--      and the statement fails, so nothing moves. The automatic loops below
--      then have nothing left to take. pgTAP 0496 P1: removing the tagged
--      lines gives 0495's engine (6a942013), and removing 0495's too gives
--      the 0373 body (9c3301fe).
--   2. public.complete_picking(uuid): raises and puts back the flag around
--      each line's draw (order_requests.warehouse_id is NOT NULL since 0044,
--      so every pick names one). P2: minus the tagged lines it is the 0365
--      body (b8f1ef1f).
--   3. public.complete_picking_with_racks: the same lines at the same places
--      (P2: minus them it is 0495's body, 21c1c86c; minus 0495's lines too it
--      is complete_picking's new body exactly). A line with chosen racks is
--      drawn from them as in 0495 (they are already this warehouse's live
--      places); the flag changes nothing for it.
--   4. public.pick_rack_options: counts only the places the pick may now
--      draw from, so unlisted_take is what the pick takes from
--      organization-level places and local places the caller may not see.
--      Other warehouses' and archived holdings no longer count anywhere.
--      P3: minus the tagged lines it is 0495's body.
--
-- PERMISSIONS AND LOCKS: unchanged. The flag is keyed to the transaction id
-- and the item, as 0495's is; a value left by anything else is ignored. No
-- new lock: the engine's own updates, in the same order. No error is 40001
-- or 40P01.
--
-- ERRORS (new): pick_short_in_warehouse  P0001  detail {item_id, available,
-- picking, staging}. insufficient_placed_stock is no longer raised by a
-- pick (its local short case is this code); every other caller keeps it.
--
-- LIVE APPLY. No table is created, altered or rewritten and no row changes.
-- CREATE OR REPLACE keeps owners, grants and comments (the engine's and
-- complete_picking_with_racks' comments are restated with the 0496 note); a
-- call already running finishes on the body it started with. Bodies naming
-- public.order_requests%rowtype take an AccessShareLock on order_requests
-- while compiling, released at once; lock_timeout 900ms stops the file with
-- 55P03 and nothing applied if that waits, and it can be run again. The
-- preflight refuses (55000) unless each body, minus this file's lines, is
-- the body it was built from.
--
-- ORDER: after 0495. Web: the pick screen and /api/v1 map
-- pick_short_in_warehouse to a sentence; they ship with or after this file
-- (before it, the code is never raised).
-- REVERT: rollout-0495/revert/0496_pick_local_warehouse_revert.sql (outside
-- the repo) puts back 0495's four bodies and comments. Revert 0496 before
-- reverting 0495.

set lock_timeout = '900ms';

-- ═══════════════════════════════════════════════════════════════════════════
-- 0) Preflight: each body minus this file's lines is the body it was built
--    from, with its header.
-- ═══════════════════════════════════════════════════════════════════════════
do $pre$
declare
  r record;
begin
  for r in
    select v.sig, v.want, v.secdef, v.cfg, p.oid as poid,
           md5(regexp_replace(p.prosrc, '\n[^\n]*-- pick-local[^\n]*', '', 'g')) as got,
           p.prosecdef, p.proconfig::text as got_cfg, pg_catalog.pg_get_userbyid(p.proowner) as own
      from (values
        ('ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)', '6a9420130554a73e02d6578c2845d46b', true, '{search_path=public}'),
        ('public.complete_picking(uuid)',                                'b8f1ef1fb01efa5c04c916c178129541', true, '{"search_path=public, extensions"}'),
        ('public.complete_picking_with_racks(uuid,jsonb)',               '21c1c86c683bf16f99be25ed8953b50a', true, '{"search_path=public, extensions"}'),
        ('public.pick_rack_options(uuid)',                               '7c2f7f7d065b14de294f966234bae4f5', true, '{"search_path=public, pg_temp"}')
      ) v(sig, want, secdef, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null or r.got is distinct from r.want or r.prosecdef is distinct from r.secdef
       or r.got_cfg is distinct from r.cfg or r.own is distinct from 'postgres' then
      raise exception '0496: % is not the body or header this file was built from (md5 without pick-local lines %, definer %, config %, owner %)',
        r.sig, coalesce(r.got, '<missing>'), r.prosecdef, r.got_cfg, r.own
        using errcode = '55000';
    end if;
  end loop;
end $pre$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 1) ledger.apply_level_delta_for: 0495's body plus the lines tagged
--    '-- pick-local'. Signature, OUT parameter, SECURITY DEFINER,
--    search_path, owner and ACL unchanged (grants restated as 0373 made them).
-- ═══════════════════════════════════════════════════════════════════════════
create or replace function ledger.apply_level_delta_for(
  p_item_id uuid,
  p_qty     numeric,
  p_mode    text,
  p_record  boolean,
  p_uid     uuid,
  out o_draw public.stock_draw
)
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_org    uuid;
  v_wh     uuid;
  v_loc    uuid;
  v_need   numeric;
  v_take   numeric;
  v_lvl    record;
  v_h      public.stock_draw_holding[];  -- 0373
  v_o      uuid[];  -- 0373
  v_q      numeric;  -- 0373
  v_pick   text;  -- pick-rack
  v_pr     record;  -- pick-rack
  v_local  text;  -- pick-local
  v_pl     record;  -- pick-local
begin
  if p_qty = 0 or p_qty is null then return; end if;
  select organization_id, warehouse_id into v_org, v_wh
    from public.inventory_items where id = p_item_id;

  -- *** 0331 authorization gate — see that migration's header. auth.uid() IS
  -- NULL means a service_role/postgres connection (anon and PUBLIC hold no
  -- EXECUTE; every authenticated request carries a sub claim). Everyone else
  -- must be an accepted, non-disabled, unexpired staff+ member of the org that
  -- OWNS the item (v_org comes from the item row above, never from the caller).
  -- The gate runs BEFORE the not-found early-return on purpose (existence
  -- probing). ***
  if auth.uid() is not null then
    if v_org is null or not public.has_org_role(v_org, 'staff') then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    -- *** 0359: only from inside a ledger RPC. A direct call would move
    -- holdings with no movement row and no on-hand change. ***
    if not ledger.active() then
      raise exception 'ledger_only' using errcode = '42501';
    end if;
  end if;
  if v_org is null then return; end if;

  -- ---- INCREMENT: land in Staging ----------------------------------------
  if p_qty > 0 then
    if v_wh is not null then
      perform public.ensure_warehouse_placement_locations(v_wh);
      select id into v_loc from public.locations
        where warehouse_id = v_wh and kind = 'staging' and deleted_at is null limit 1;
    else
      perform public.ensure_org_placement_locations(v_org);
      select id into v_loc from public.locations
        where organization_id = v_org and warehouse_id is null
          and kind = 'staging' and deleted_at is null limit 1;
    end if;
    insert into public.item_stock_levels(organization_id, item_id, location_id, quantity)
    values (v_org, p_item_id, v_loc, p_qty)
    on conflict (item_id, location_id) do update
      set quantity = public.item_stock_levels.quantity + excluded.quantity,
          updated_at = now();
    if p_record then v_q := floor(p_qty * 10000 + 0.5) / 10000; if v_q <> 0 then o_draw := ledger._seal(p_uid, v_org, v_wh, p_mode, array[row(v_loc, v_q, 'increment', 'staging', v_wh, null)::public.stock_draw_holding], array[null::uuid]); end if; end if;  -- 0373
    return;
  end if;

  -- ---- DECREMENT: draw down by mode --------------------------------------
  v_need := -p_qty;  -- positive amount to remove

  -- staging_first: drain the Staging level(s) before placed.
  if p_mode = 'staging_first' then
    for v_lvl in
      select s.location_id, s.quantity
           , l.kind, l.warehouse_id, l.organization_id  -- 0373
        from public.item_stock_levels s
        join public.locations l on l.id = s.location_id
       where s.item_id = p_item_id and s.quantity > 0 and l.kind = 'staging'
       order by s.quantity desc
    loop
      exit when v_need <= 0;
      v_take := least(v_lvl.quantity, v_need);
      update public.item_stock_levels set quantity = quantity - v_take, updated_at = now()
        where item_id = p_item_id and location_id = v_lvl.location_id;
      v_need := v_need - v_take;
      v_q := floor(-v_take * 10000 + 0.5) / 10000; if v_q <> 0 then v_h := v_h || row(v_lvl.location_id, v_q, 'staging_first', v_lvl.kind, v_lvl.warehouse_id, null)::public.stock_draw_holding; v_o := v_o || v_lvl.organization_id; end if;  -- 0373
    end loop;
  end if;
  -- pick-rack: the picker named the racks (public.complete_picking_with_racks raised
  -- pick-rack: stockpilot.pick_from for this transaction and this item): draw exactly
  -- pick-rack: those holdings, in the order given, as placed steps, before the automatic order.
  v_pick := current_setting('stockpilot.pick_from', true);  -- pick-rack
  if p_mode = 'placed' and p_record and starts_with(coalesce(v_pick, ''), pg_current_xact_id()::text || '/' || p_item_id::text || '/') then  -- pick-rack
    for v_pr in select c.location_id, c.take, l.kind, l.warehouse_id, l.organization_id  -- pick-rack
                  from unnest(string_to_array(split_part(v_pick, '/', 3), ',')::uuid[], string_to_array(split_part(v_pick, '/', 4), ',')::numeric[]) with ordinality as c(location_id, take, ord)  -- pick-rack
                  left join public.locations l on l.id = c.location_id  -- pick-rack
                 order by c.ord loop  -- pick-rack
      if v_pr.take is null or v_pr.take <= 0 or v_pr.kind is not distinct from 'staging' then raise exception 'pick_rack_short' using errcode = 'P0001'; end if;  -- pick-rack
      update public.item_stock_levels set quantity = quantity - v_pr.take, updated_at = now() where item_id = p_item_id and location_id = v_pr.location_id and quantity >= v_pr.take;  -- pick-rack
      if not found then raise exception 'pick_rack_short' using errcode = 'P0001'; end if;  -- pick-rack
      v_need := v_need - v_pr.take;  -- pick-rack
      v_q := floor(-v_pr.take * 10000 + 0.5) / 10000; if v_q <> 0 then v_h := v_h || row(v_pr.location_id, v_q, 'placed', v_pr.kind, v_pr.warehouse_id, null)::public.stock_draw_holding; v_o := v_o || v_pr.organization_id; end if;  -- pick-rack
    end loop;  -- pick-rack
    if v_need <> 0 then raise exception 'pick_racks_sum_mismatch' using errcode = 'P0001'; end if;  -- pick-rack
  end if;  -- pick-rack
  -- pick-local: a pick (public.complete_picking / complete_picking_with_racks raised
  -- pick-local: stockpilot.pick_local for this transaction and this item) takes only from live
  -- pick-local: places in the order's warehouse or at organization level, in the placed order below.
  v_local := current_setting('stockpilot.pick_local', true);  -- pick-local
  if p_mode = 'placed' and p_record and v_need > 0 and starts_with(coalesce(v_local, ''), pg_current_xact_id()::text || '/' || p_item_id::text || '/') then  -- pick-local
    for v_pl in select s.location_id, s.quantity, l.kind, l.warehouse_id, l.organization_id from public.item_stock_levels s join public.locations l on l.id = s.location_id  -- pick-local
                 where s.item_id = p_item_id and s.quantity > 0 and l.kind is distinct from 'staging' and (l.warehouse_id is null or l.warehouse_id = split_part(v_local, '/', 3)::uuid) and l.deleted_at is null  -- pick-local
                 order by (case when l.kind = 'unplaced' then 1 else 0 end), l.created_at loop  -- pick-local
      exit when v_need <= 0;  -- pick-local
      v_take := least(v_pl.quantity, v_need);  -- pick-local
      update public.item_stock_levels set quantity = quantity - v_take, updated_at = now() where item_id = p_item_id and location_id = v_pl.location_id;  -- pick-local
      v_need := v_need - v_take;  -- pick-local
      v_q := floor(-v_take * 10000 + 0.5) / 10000; if v_q <> 0 then v_h := v_h || row(v_pl.location_id, v_q, 'placed', v_pl.kind, v_pl.warehouse_id, null)::public.stock_draw_holding; v_o := v_o || v_pl.organization_id; end if;  -- pick-local
    end loop;  -- pick-local
    if v_need > 0 then raise exception 'pick_short_in_warehouse' using errcode = 'P0001', detail = jsonb_build_object('item_id', p_item_id, 'available', trim_scale(-p_qty - v_need), 'picking', trim_scale(-p_qty),  -- pick-local
      'staging', trim_scale(coalesce((select sum(s.quantity) from public.item_stock_levels s join public.locations l on l.id = s.location_id where s.item_id = p_item_id and s.quantity > 0 and l.kind = 'staging' and (l.warehouse_id is null or l.warehouse_id = split_part(v_local, '/', 3)::uuid) and l.deleted_at is null), 0)))::text; end if;  -- pick-local
  end if;  -- pick-local

  -- placed draw-down (racks/areas/crates first, Unplaced last; never Staging).
  -- IS DISTINCT FROM, not <>: locations.kind is nullable (0292).
  for v_lvl in
    select s.location_id, s.quantity
         , l.kind, l.warehouse_id, l.organization_id  -- 0373
      from public.item_stock_levels s
      join public.locations l on l.id = s.location_id
     where s.item_id = p_item_id and s.quantity > 0 and l.kind is distinct from 'staging'
     order by (case when l.kind = 'unplaced' then 1 else 0 end), l.created_at
  loop
    exit when v_need <= 0;
    v_take := least(v_lvl.quantity, v_need);
    update public.item_stock_levels set quantity = quantity - v_take, updated_at = now()
      where item_id = p_item_id and location_id = v_lvl.location_id;
    v_need := v_need - v_take;
    v_q := floor(-v_take * 10000 + 0.5) / 10000; if v_q <> 0 then v_h := v_h || row(v_lvl.location_id, v_q, 'placed', v_lvl.kind, v_lvl.warehouse_id, null)::public.stock_draw_holding; v_o := v_o || v_lvl.organization_id; end if;  -- 0373
  end loop;

  -- *** 0341: 'any' — the placed holdings did not cover a MANUAL removal;
  -- continue into Staging (largest level first, like staging_first). Reached
  -- only in this mode and only when v_need is still positive, so 'placed'
  -- callers keep never touching Staging. ***
  if p_mode = 'any' and v_need > 0 then
    for v_lvl in
      select s.location_id, s.quantity
           , l.kind, l.warehouse_id, l.organization_id  -- 0373
        from public.item_stock_levels s
        join public.locations l on l.id = s.location_id
       where s.item_id = p_item_id and s.quantity > 0 and l.kind = 'staging'
       order by s.quantity desc
    loop
      exit when v_need <= 0;
      v_take := least(v_lvl.quantity, v_need);
      update public.item_stock_levels set quantity = quantity - v_take, updated_at = now()
        where item_id = p_item_id and location_id = v_lvl.location_id;
      v_need := v_need - v_take;
      v_q := floor(-v_take * 10000 + 0.5) / 10000; if v_q <> 0 then v_h := v_h || row(v_lvl.location_id, v_q, 'any_staging', v_lvl.kind, v_lvl.warehouse_id, null)::public.stock_draw_holding; v_o := v_o || v_lvl.organization_id; end if;  -- 0373
    end loop;
  end if;

  if v_need > 0 then
    raise exception 'insufficient_placed_stock' using errcode = 'P0001';
  end if;
  if p_record and v_h is not null then o_draw := ledger._seal(p_uid, v_org, v_wh, p_mode, v_h, v_o); end if;  -- 0373
end;
$function$;
revoke all on function ledger.apply_level_delta_for(uuid, numeric, text, boolean, uuid) from public, anon;
grant execute on function ledger.apply_level_delta_for(uuid, numeric, text, boolean, uuid)
  to authenticated, service_role;

comment on function ledger.apply_level_delta_for(uuid, numeric, text, boolean, uuid) is
  '0373: the null-location draw engine (the 0359 apply_level_delta body verbatim plus eleven lines tagged -- 0373). + lands in the item''s warehouse Staging; - draws by mode: placed (default; racks/areas/crates/Sites by location age, Unplaced last, never Staging), staging_first (Staging largest first, then placed), any (0341: placed, then Staging); anything else draws as placed. With p_record it returns the draw (holdings touched, draw-time facts, the scope of p_uid through ledger._seal) for the caller to write into the stock_movements row it inserts next; without, it returns NULL. SECURITY DEFINER; for a signed-in caller: staff+ of the item''s org (42501 forbidden), then ledger.active() (42501 ledger_only). P0001 insufficient_placed_stock when holdings cannot cover a draw. Since 0495 (lines tagged -- pick-rack): a recorded placed decrement for an item named by the transaction flag stockpilot.pick_from (raised only by public.complete_picking_with_racks, for its own transaction) draws exactly the holdings the flag names, in its order, as placed steps; P0001 pick_rack_short / pick_racks_sum_mismatch if they cannot cover it exactly. Since 0496 (lines tagged -- pick-local): a recorded placed decrement for an item named by the transaction flag stockpilot.pick_local (raised only by public.complete_picking and public.complete_picking_with_racks, for their own transaction, with the order''s warehouse) that still needs stock after the chosen racks takes it only from live places (deleted_at NULL) in that warehouse or at organization level, in the placed order; P0001 pick_short_in_warehouse, detail {item_id, available, picking, staging}, if they hold less. Without either flag every draw is the 0373 draw.';

-- ═══════════════════════════════════════════════════════════════════════════
-- 2) public.complete_picking(uuid): the 0365 body plus the lines tagged
--    '-- pick-local'. Header, owner, ACL and comment unchanged.
-- ═══════════════════════════════════════════════════════════════════════════
create or replace function public.complete_picking(p_order_id uuid)
 returns order_requests
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
as $function$
declare
  v_req            public.order_requests%rowtype;
  v_line           record;
  v_user           uuid := auth.uid();
  v_all_null       boolean;
  v_owed           numeric(14,4);
  v_batch          numeric(14,4);
  v_other_reserved numeric(14,4);
  v_available      numeric(14,4);
  v_reason         text;
  -- Ledger rows that are NOT this call's: everything that already matched the
  -- probe before the first draw, plus every row this call has since claimed.
  v_seen_ids       uuid[];
  v_item_ids       uuid[];
  -- The rows this call created, captured one at a time. Only these get stamped.
  v_mv_ids         uuid[] := '{}'::uuid[];
  v_new_ids        uuid[];
  v_local_prev     text;  -- pick-local
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;

  select * into v_req from public.order_requests where id = p_order_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  if not public.user_can_access_inventory(v_user, v_req.warehouse_id, null, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not public.has_org_role(v_req.organization_id, 'manager')
     and v_req.assigned_picker_id is not null
     and v_req.assigned_picker_id <> v_user then
    raise exception 'not_assigned_picker' using errcode = '42501';
  end if;
  if v_req.status not in ('pick_slip_generated', 'picking_in_progress') then
    raise exception 'invalid_status_transition'
      using errcode = 'P0001', detail = v_req.status;
  end if;

  -- The words a human reads. Mirrors formatOrderNumber() exactly: 'SO-' plus
  -- the number zero-padded to AT LEAST six. greatest(6, length(...)) is what
  -- makes it padStart() and not truncation — `lpad(n, 6, '0')` would cut
  -- order 1,000,000 down to SO-100000, the label order 100,000 already owns,
  -- in a ledger that cannot be corrected afterwards. A null or non-positive
  -- number gets no label at all and falls back to the pre-0306 text, so the
  -- row stays traceable rather than being labelled 'SO-'.
  v_reason := case
    when coalesce(v_req.order_number, 0) > 0
      then 'Order pick (SO-'
           || lpad(v_req.order_number::text,
                   greatest(6, length(v_req.order_number::text)),
                   '0')
           || ')'
    else 'Order pick (order_request ' || p_order_id::text || ')'
  end;

  select bool_and(quantity_picked is null)
    into v_all_null
    from public.order_request_lines
    where order_request_id = p_order_id;
  v_all_null := coalesce(v_all_null, true);

  -- Every ledger row for this order's items that ALREADY answers to the probe
  -- below. None of them were written by this call — the transaction may have
  -- written a manual transfer for one of these items a statement ago, and it
  -- carries this same transaction timestamp — so they are remembered by id and
  -- excluded. The item ids are materialised into an array first because a
  -- `in (select …)` semi-join costs the planner the (organization_id,
  -- created_at) index and turns a bounded lookup into a seq scan of the whole
  -- ledger; with the array it is an index cond on org + this transaction's
  -- timestamp, which normally matches nothing at all.
  select coalesce(array_agg(item_id), '{}'::uuid[])
    into v_item_ids
    from public.order_request_lines
   where order_request_id = p_order_id;

  select coalesce(array_agg(m.id), '{}'::uuid[])
    into v_seen_ids
    from public.stock_movements m
   where m.organization_id = v_req.organization_id
     and m.created_at      = now()
     and m.item_id         = any(v_item_ids);

  for v_line in
    select l.id                  as line_id,
           l.item_id             as item_id,
           l.quantity_picked     as picked,
           l.quantity_requested  as requested,
           l.quantity_fulfilled  as fulfilled,
           ii.quantity_on_hand   as on_hand
    from public.order_request_lines l
    join public.inventory_items ii on ii.id = l.item_id
    where l.order_request_id = p_order_id
    order by l.item_id
    for update of ii
  loop
    v_owed := greatest(coalesce(v_line.requested, 0) - coalesce(v_line.fulfilled, 0), 0);

    if v_all_null then
      -- One-click: stage what's actually available so a short order backorders
      -- the remainder instead of crashing adjust_stock. available = on_hand net
      -- of OTHER orders' active holds (this order's own reservation is its to
      -- draw). Explicit per-line picks (else branch) trust the keyed qty.
      select coalesce(sum(quantity), 0) into v_other_reserved
        from public.stock_reservations
        where item_id = v_line.item_id
          and released_at is null
          -- 0365: IS DISTINCT FROM. A rental's hold has order_request_id
          -- NULL, and `NULL <> p_order_id` is NULL, so every rental hold fell
          -- out of this sum and a one-click pick could take units reserved
          -- for a rental that is out with a borrower.
          and order_request_id is distinct from p_order_id;
      v_available := greatest(0, coalesce(v_line.on_hand, 0) - v_other_reserved);
      v_batch := least(v_owed, v_available);
    else
      v_batch := least(coalesce(v_line.picked, 0), v_owed);
    end if;

    if v_batch > 0 then
      v_local_prev := current_setting('stockpilot.pick_local', true); perform set_config('stockpilot.pick_local', pg_current_xact_id()::text || '/' || v_line.item_id::text || '/' || v_req.warehouse_id::text, true);  -- pick-local
      perform public.adjust_stock(
        v_line.item_id,
        -v_batch,
        'transfer',
        null,
        v_reason,
        null
      );
      perform set_config('stockpilot.pick_local', coalesce(v_local_prev, ''), true);  -- pick-local

      -- Capture the ledger row that call just inserted, BY ID. Every column
      -- tested here is a property adjust_stock gives the row it writes (this
      -- item, this transaction's timestamp, 'transfer', auth.uid(), no
      -- reference yet), so the probe can never miss our own row; v_seen_ids is
      -- what turns it from "rows that look like mine" into "the row that was
      -- not there a moment ago".
      select coalesce(array_agg(m.id), '{}'::uuid[])
        into v_new_ids
        from public.stock_movements m
       where m.organization_id = v_req.organization_id
         and m.item_id         = v_line.item_id
         and m.created_at      = now()
         and m.movement_type   = 'transfer'
         and m.user_id         = v_user
         and m.reference_type is null
         and not (m.id = any(v_seen_ids));

      v_seen_ids := v_seen_ids || v_new_ids;
      -- Exactly one new row is the only outcome that identifies OUR row.
      -- Anything else leaves this line unstamped rather than guessing — see
      -- the header.
      if coalesce(array_length(v_new_ids, 1), 0) = 1 then
        v_mv_ids := v_mv_ids || v_new_ids;
      end if;
    end if;

    update public.order_request_lines
      set quantity_picked = v_batch
      where id = v_line.line_id;
  end loop;

  -- Stamp the machine link on exactly the rows captured above, BY ID — the one
  -- predicate that cannot reach a row this call did not write. An empty array
  -- (nothing drawn, or a probe that could not identify its row) matches
  -- nothing. See the header for why this is an UPDATE rather than an
  -- adjust_stock argument.
  update public.stock_movements
     set reference_type = 'order_request',
         reference_id   = p_order_id
   where id = any(v_mv_ids)
     and organization_id = v_req.organization_id;

  update public.stock_reservations
    set released_at = now()
    where order_request_id = p_order_id
      and released_at is null;

  update public.order_requests
    set status               = 'picking_complete',
        picking_completed_at = now(),
        picking_completed_by = v_user,
        assigned_picker_id   = coalesce(assigned_picker_id, v_user)
    where id = p_order_id;

  select * into v_req from public.order_requests where id = p_order_id;
  return v_req;
end;
$function$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 3) public.complete_picking_with_racks: 0495's body plus the same lines.
-- ═══════════════════════════════════════════════════════════════════════════
create or replace function public.complete_picking_with_racks(p_order_id uuid, p_racks jsonb)
 returns order_requests
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
as $function$
declare
  v_req            public.order_requests%rowtype;
  v_line           record;
  v_user           uuid := auth.uid();
  v_all_null       boolean;
  v_owed           numeric(14,4);
  v_batch          numeric(14,4);
  v_other_reserved numeric(14,4);
  v_available      numeric(14,4);
  v_reason         text;
  -- Ledger rows that are NOT this call's: everything that already matched the
  -- probe before the first draw, plus every row this call has since claimed.
  v_seen_ids       uuid[];
  v_item_ids       uuid[];
  -- The rows this call created, captured one at a time. Only these get stamped.
  v_mv_ids         uuid[] := '{}'::uuid[];
  v_new_ids        uuid[];
  v_racks          jsonb;  -- pick-rack
  v_pick           text;  -- pick-rack
  v_pick_prev      text;  -- pick-rack
  v_local_prev     text;  -- pick-local
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;

  select * into v_req from public.order_requests where id = p_order_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  if not public.user_can_access_inventory(v_user, v_req.warehouse_id, null, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not public.has_org_role(v_req.organization_id, 'manager')
     and v_req.assigned_picker_id is not null
     and v_req.assigned_picker_id <> v_user then
    raise exception 'not_assigned_picker' using errcode = '42501';
  end if;
  if v_req.status not in ('pick_slip_generated', 'picking_in_progress') then
    raise exception 'invalid_status_transition'
      using errcode = 'P0001', detail = v_req.status;
  end if;
  -- pick-rack: the racks the picker chose, read as a whole before anything moves.
  v_racks := public._pick_racks_parse(p_order_id, p_racks);  -- pick-rack

  -- The words a human reads. Mirrors formatOrderNumber() exactly: 'SO-' plus
  -- the number zero-padded to AT LEAST six. greatest(6, length(...)) is what
  -- makes it padStart() and not truncation — `lpad(n, 6, '0')` would cut
  -- order 1,000,000 down to SO-100000, the label order 100,000 already owns,
  -- in a ledger that cannot be corrected afterwards. A null or non-positive
  -- number gets no label at all and falls back to the pre-0306 text, so the
  -- row stays traceable rather than being labelled 'SO-'.
  v_reason := case
    when coalesce(v_req.order_number, 0) > 0
      then 'Order pick (SO-'
           || lpad(v_req.order_number::text,
                   greatest(6, length(v_req.order_number::text)),
                   '0')
           || ')'
    else 'Order pick (order_request ' || p_order_id::text || ')'
  end;

  select bool_and(quantity_picked is null)
    into v_all_null
    from public.order_request_lines
    where order_request_id = p_order_id;
  v_all_null := coalesce(v_all_null, true);

  -- Every ledger row for this order's items that ALREADY answers to the probe
  -- below. None of them were written by this call — the transaction may have
  -- written a manual transfer for one of these items a statement ago, and it
  -- carries this same transaction timestamp — so they are remembered by id and
  -- excluded. The item ids are materialised into an array first because a
  -- `in (select …)` semi-join costs the planner the (organization_id,
  -- created_at) index and turns a bounded lookup into a seq scan of the whole
  -- ledger; with the array it is an index cond on org + this transaction's
  -- timestamp, which normally matches nothing at all.
  select coalesce(array_agg(item_id), '{}'::uuid[])
    into v_item_ids
    from public.order_request_lines
   where order_request_id = p_order_id;

  select coalesce(array_agg(m.id), '{}'::uuid[])
    into v_seen_ids
    from public.stock_movements m
   where m.organization_id = v_req.organization_id
     and m.created_at      = now()
     and m.item_id         = any(v_item_ids);

  for v_line in
    select l.id                  as line_id,
           l.item_id             as item_id,
           l.quantity_picked     as picked,
           l.quantity_requested  as requested,
           l.quantity_fulfilled  as fulfilled,
           ii.quantity_on_hand   as on_hand
    from public.order_request_lines l
    join public.inventory_items ii on ii.id = l.item_id
    where l.order_request_id = p_order_id
    order by l.item_id
    for update of ii
  loop
    v_owed := greatest(coalesce(v_line.requested, 0) - coalesce(v_line.fulfilled, 0), 0);

    if v_all_null then
      -- One-click: stage what's actually available so a short order backorders
      -- the remainder instead of crashing adjust_stock. available = on_hand net
      -- of OTHER orders' active holds (this order's own reservation is its to
      -- draw). Explicit per-line picks (else branch) trust the keyed qty.
      select coalesce(sum(quantity), 0) into v_other_reserved
        from public.stock_reservations
        where item_id = v_line.item_id
          and released_at is null
          -- 0365: IS DISTINCT FROM. A rental's hold has order_request_id
          -- NULL, and `NULL <> p_order_id` is NULL, so every rental hold fell
          -- out of this sum and a one-click pick could take units reserved
          -- for a rental that is out with a borrower.
          and order_request_id is distinct from p_order_id;
      v_available := greatest(0, coalesce(v_line.on_hand, 0) - v_other_reserved);
      v_batch := least(v_owed, v_available);
    else
      v_batch := least(coalesce(v_line.picked, 0), v_owed);
    end if;
    -- pick-rack: this line's racks, checked against its batch and its holdings (locked by location id).
    v_pick := public._pick_racks_flag(v_req.organization_id, v_req.warehouse_id, v_line.line_id, v_line.item_id, v_batch, v_racks -> v_line.line_id::text);  -- pick-rack

    if v_batch > 0 then
      if v_pick is not null then v_pick_prev := current_setting('stockpilot.pick_from', true); perform set_config('stockpilot.pick_from', v_pick, true); end if;  -- pick-rack
      v_local_prev := current_setting('stockpilot.pick_local', true); perform set_config('stockpilot.pick_local', pg_current_xact_id()::text || '/' || v_line.item_id::text || '/' || v_req.warehouse_id::text, true);  -- pick-local
      perform public.adjust_stock(
        v_line.item_id,
        -v_batch,
        'transfer',
        null,
        v_reason,
        null
      );
      if v_pick is not null then perform set_config('stockpilot.pick_from', coalesce(v_pick_prev, ''), true); end if;  -- pick-rack
      perform set_config('stockpilot.pick_local', coalesce(v_local_prev, ''), true);  -- pick-local

      -- Capture the ledger row that call just inserted, BY ID. Every column
      -- tested here is a property adjust_stock gives the row it writes (this
      -- item, this transaction's timestamp, 'transfer', auth.uid(), no
      -- reference yet), so the probe can never miss our own row; v_seen_ids is
      -- what turns it from "rows that look like mine" into "the row that was
      -- not there a moment ago".
      select coalesce(array_agg(m.id), '{}'::uuid[])
        into v_new_ids
        from public.stock_movements m
       where m.organization_id = v_req.organization_id
         and m.item_id         = v_line.item_id
         and m.created_at      = now()
         and m.movement_type   = 'transfer'
         and m.user_id         = v_user
         and m.reference_type is null
         and not (m.id = any(v_seen_ids));

      v_seen_ids := v_seen_ids || v_new_ids;
      -- Exactly one new row is the only outcome that identifies OUR row.
      -- Anything else leaves this line unstamped rather than guessing — see
      -- the header.
      if coalesce(array_length(v_new_ids, 1), 0) = 1 then
        v_mv_ids := v_mv_ids || v_new_ids;
      end if;
    end if;

    update public.order_request_lines
      set quantity_picked = v_batch
      where id = v_line.line_id;
  end loop;

  -- Stamp the machine link on exactly the rows captured above, BY ID — the one
  -- predicate that cannot reach a row this call did not write. An empty array
  -- (nothing drawn, or a probe that could not identify its row) matches
  -- nothing. See the header for why this is an UPDATE rather than an
  -- adjust_stock argument.
  update public.stock_movements
     set reference_type = 'order_request',
         reference_id   = p_order_id
   where id = any(v_mv_ids)
     and organization_id = v_req.organization_id;

  update public.stock_reservations
    set released_at = now()
    where order_request_id = p_order_id
      and released_at is null;

  update public.order_requests
    set status               = 'picking_complete',
        picking_completed_at = now(),
        picking_completed_by = v_user,
        assigned_picker_id   = coalesce(assigned_picker_id, v_user)
    where id = p_order_id;

  select * into v_req from public.order_requests where id = p_order_id;
  return v_req;
end;
$function$;

comment on function public.complete_picking_with_racks(uuid, jsonb) is
  '0495: complete_picking(uuid) with the racks the picker took each line from. Body = complete_picking''s verbatim plus lines tagged -- pick-rack (pgTAP 0495 P2): same gates (unauthenticated, order_request_not_found, forbidden, not_assigned_picker, invalid_status_transition), batches, reason, movement capture and stamp, hold release and status. p_racks: [{line_id, racks: [{location_id, quantity}]}]; NULL or [] is complete_picking exactly; a line not listed draws in the automatic order. A listed line''s racks are checked by _pick_racks_parse and _pick_racks_flag (codes in their comments) and drawn by the engine through the transaction flag stockpilot.pick_from, raised only around that line''s adjust_stock call, so its one movement row carries a placed draw of exactly those holdings. Since 0496 (lines tagged -- pick-local, also in complete_picking): each line''s draw raises stockpilot.pick_local with the order''s warehouse, so a line without chosen racks takes only from live places in that warehouse or at organization level (P0001 pick_short_in_warehouse if they hold less; nothing moves).';

-- ═══════════════════════════════════════════════════════════════════════════
-- 4) public.pick_rack_options: 0495's body plus the lines tagged
--    '-- pick-local' (only the places a pick may draw from count).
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
  return query
  with lines as (
    select ol.id as l_id, ol.item_id as l_item,
           greatest(coalesce(ol.quantity_requested, 0) - coalesce(ol.quantity_fulfilled, 0), 0) as l_owed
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
      from lines ln
      join public.item_stock_levels s on s.item_id = ln.l_item and s.quantity > 0
      join public.locations l on l.id = s.location_id and l.kind is distinct from 'staging'
       and (l.warehouse_id is null or l.warehouse_id = v_wh) and l.deleted_at is null  -- pick-local
  ),
  unlisted as (
    select d.l_id as u_line, coalesce(sum(d.d_take) filter (where not d.d_listed), 0) as u_take
      from drawable d
     group by d.l_id
  )
  select d.l_id, d.l_item, d.d_loc, d.d_name, d.d_kind,
         (select p.name from public.locations p where p.id = d.d_parent and p.deleted_at is null),
         d.d_qty,
         (row_number() over (partition by d.l_id
                             order by (case when d.d_kind = 'unplaced' then 1 else 0 end), d.d_created, d.d_loc))::integer,
         d.l_owed, d.d_take, u.u_take
    from drawable d
    join unlisted u on u.u_line = d.l_id
   where d.d_listed
   order by 1, 8;
end;
$function$;

comment on function public.pick_rack_options(uuid) is
  '0495: the pick screen''s racks. Per order line, the places the caller may choose: holdings of the item (quantity > 0, not Staging) at live locations in the order''s warehouse the caller may see (location_holdings_visible), for items the caller may read (caller_can_read_item), in the engine''s placed order (Unplaced last, then location age; id breaks ties), numbered among themselves (list_order). The automatic split is worked out here for the line''s owed quantity (suggested_for): suggested_take per listed place and one unlisted_take a line for every place not listed. No rank or running total over holdings the caller may not see is returned. Organization-level racks and Sites are not listed (a known gap). 42501 unauthenticated; P0002 order_request_not_found (also another organization''s order); P0001 module_disabled. Since 0496 the sums count only the places a pick draws from (live, in the order''s warehouse or at organization level), so unlisted_take is what the pick takes from organization-level places and local places the caller may not see; other warehouses'' and archived holdings count nowhere.';

-- ═══════════════════════════════════════════════════════════════════════════
-- 5) Post-check: the four bodies are this file's, and minus their tagged
--    lines the bodies they were built from.
-- ═══════════════════════════════════════════════════════════════════════════
do $post$
declare
  r record;
begin
  for r in
    select v.sig, v.whole, v.base, md5(p.prosrc) as got_whole,
           md5(regexp_replace(p.prosrc, '\n[^\n]*-- pick-local[^\n]*', '', 'g')) as got_base
      from (values
        ('ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)', '27981dcc62c1210035f08ff646289295', '6a9420130554a73e02d6578c2845d46b'),
        ('public.complete_picking(uuid)',                                'ea829f9d3a7cfc797087b24d89f4beb9',     'b8f1ef1fb01efa5c04c916c178129541'),
        ('public.complete_picking_with_racks(uuid,jsonb)',               'e4df3856da22ab926d4f079ce4ce2d84',    '21c1c86c683bf16f99be25ed8953b50a'),
        ('public.pick_rack_options(uuid)',                               '2e35b2fcf092a9709e7454e9e5a5a411',    '7c2f7f7d065b14de294f966234bae4f5')
      ) v(sig, whole, base)
      join pg_proc p on p.oid = v.sig::regprocedure
  loop
    if r.got_whole is distinct from r.whole or r.got_base is distinct from r.base then
      raise exception '0496 post-check: % is not this file''s body (md5 %, without pick-local lines %)', r.sig, r.got_whole, r.got_base
        using errcode = '55000';
    end if;
  end loop;
end $post$;

reset lock_timeout;
