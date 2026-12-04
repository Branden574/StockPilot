-- 0495_pick_rack_choice.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- The picker confirms or changes the rack at pick time (owner-approved).
--
-- Today complete_picking draws each line with adjust_stock(item, -batch,
-- 'transfer', NULL, ...): the draw engine (ledger.apply_level_delta_for, 0373)
-- picks the holdings itself, racks, crates, areas and Sites by location age,
-- Unplaced last, never Staging. The picker cannot say "I took these from rack
-- B-02". With this file they can, per line, and split a line across racks.
-- With no choice nothing changes: complete_picking(uuid) is not touched, and
-- the new function given no choice runs its exact body.
--
-- WHAT THIS FILE DOES
--   1. public.complete_picking_with_racks(p_order_id, p_racks jsonb): a NEW
--      function (an overload of complete_picking would break every check that
--      reads the function by name, and its md5 is pinned by six suites). Its
--      body is complete_picking(uuid)'s body VERBATIM plus lines tagged
--      '-- pick-rack': the same SECURITY DEFINER, search_path, gates
--      (unauthenticated, order_request_not_found, forbidden through
--      user_can_access_inventory write, not_assigned_picker, the status
--      check), the same one-click and explicit batches, the same reason text,
--      the same movement capture and order stamp, the same hold release and
--      status write. pgTAP 0495 P2 proves that removing the tagged lines gives
--      complete_picking(uuid)'s live body exactly, so the two cannot drift
--      apart unnoticed. p_racks NULL or [] is no choice: the call is
--      complete_picking.
--   2. Two helpers no API role may execute, called only from (1):
--      public._pick_racks_parse reads p_racks as a whole (shape, lines on the
--      order, quantities, duplicates) before any stock moves;
--      public._pick_racks_flag, per line, after the item row is locked, checks
--      the racks against the line's batch and holdings (holdings locked FOR
--      UPDATE in location id order) and returns the value of the transaction
--      flag stockpilot.pick_from: '<transaction id>/<item>/<locations>/<quantities>'.
--   3. ledger.apply_level_delta_for (the one draw engine) is restated with
--      lines tagged '-- pick-rack': when stockpilot.pick_from is raised for
--      this transaction and this item, a recorded 'placed' decrement draws
--      exactly the named holdings, in the order given, recorded as 'placed'
--      steps, before the automatic order (which then has nothing left to take).
--      The flag is raised by (1) around its one adjust_stock call per line and
--      put back right after. So the movement row, its draw, the holdings and
--      the order stamp are written by the same engine, the same recorder
--      (ledger.adjust_stock) and the same statements as an automatic draw that
--      happened to take those holdings: the returns original-rack reader
--      (0394) and public.stock_movement_holdings read them the same way.
--      pgTAP 0495 P1 proves the engine minus its tagged lines is the 0373
--      body (md5 9c3301fe); with no flag every existing draw is unchanged.
--   4. public.pick_rack_options(p_order_id): the pick screen's read. Per order
--      line, the places the caller may choose: holdings of the item
--      (quantity > 0, not Staging) at live locations in the order's
--      warehouse that the caller may see (location_holdings_visible, the
--      item_stock_levels_select rule), for items the caller may read
--      (caller_can_read_item), in the engine's order (Unplaced last, then
--      location age; location id breaks ties), numbered among themselves
--      (list_order). The automatic split is worked out HERE, for the line's
--      owed quantity (suggested_for): each listed place's suggested_take, and
--      ONE number a line, unlisted_take, for what the automatic draw would
--      take from every place not listed (another warehouse, the organization
--      level, a deleted rack, a holding the caller may not see). No rank or
--      running total over holdings the caller may not see leaves the
--      function: per location, the caller learns only about places it may
--      see (0371/0377: totals only, never per location). STABLE, SECURITY
--      DEFINER (INV-33: no API-executable INVOKER function may read
--      item_stock_levels).
--
-- THE RULES FOR A CHOSEN RACK (each refusal its own code; see ERRORS)
--   - p_racks: a JSON array of {line_id, racks: [{location_id, quantity}]};
--     at most 500 lines and 50 racks a line; every line on this order, once;
--   - a quantity above zero with at most four decimals; no location twice in
--     one line; a line's quantities add up to the batch the line draws (its
--     saved picked quantity, at most what it still owes; in a one-click pick,
--     what is available);
--   - the location exists, is not deleted and belongs to the order's
--     organization (otherwise not found, the same answer for another
--     organization's location as for no location), and sits in the order's
--     warehouse (an organization-level location does not: a known gap, kept
--     for now, see 3) and 5));
--   - it is a place the engine draws from today: anything but Staging (racks,
--     crates, areas, Sites with kind NULL, and Unplaced, which the automatic
--     order takes last and a picker may name);
--   - it holds the item now, and at least the quantity chosen.
--   Two lines of one item that name one rack draw from it in line order, each
--   checked against what is left.
--
-- PERMISSIONS AND LOCKS: exactly complete_picking's (body verbatim). Locks, in
-- order: the order row; the items of its lines by item id (FOR UPDATE OF ii);
-- per line, the chosen holdings by location id; then the engine's own updates.
-- Every ledger writer takes the item row before its holdings, so no new lock
-- order exists. No error here is 40001 or 40P01 (PostgREST retries those).
--
-- ERRORS (message / SQLSTATE / detail, a JSON object):
--   pick_racks_invalid            22023  {reason} or {entry} or {entry, line_id}
--   pick_rack_quantity_invalid    22023  {line_id, location_id}
--   pick_racks_duplicate_line     P0001  {line_id}
--   pick_racks_line_not_on_order  P0001  {line_id}
--   pick_rack_duplicate           P0001  {line_id, location_id}
--   pick_racks_sum_mismatch       P0001  {line_id, chosen, picking}
--   pick_rack_not_found           P0002  {line_id, location_id}
--   pick_rack_wrong_warehouse     P0001  {line_id, location_id}
--   pick_rack_staging             P0001  {line_id, location_id}
--   pick_rack_not_holding         P0001  {line_id, location_id}
--   pick_rack_short               P0001  {line_id, location_id, holds, chosen}
-- The engine raises pick_rack_short / pick_racks_sum_mismatch (no detail) only
-- if a raised flag ever disagreed with the holdings it names, which (1)'s
-- checks under lock rule out. Everything complete_picking raises is unchanged.
--
-- LIVE APPLY. No table is created, altered or rewritten and no row changes.
-- CREATE OR REPLACE keeps each function's owner and grants; a call already
-- running finishes on the body it started with. Compiling a body that names
-- public.order_requests%rowtype takes an AccessShareLock on order_requests,
-- released at once, which waits only behind an ACCESS EXCLUSIVE lock held or
-- queued there; lock_timeout 900ms then stops the file with 55P03 and nothing
-- applied, and it can simply be run again. COMMENT and GRANT take locks on
-- the functions only. The preflight refuses (55000) if the engine or
-- complete_picking is not the body this file was built from.
--
-- ORDER: after the purchase-order branch's 0491-0493 (0494 is reserved for
-- it too); nothing here reads or changes a purchase order. Both restate a
-- ledger body (0491 reverse_receipt, this file the draw engine), so the
-- ledger.* fingerprints other suites pin are computed with both applied. The web that calls
-- complete_picking_with_racks and pick_rack_options ships after this file.
-- REVERT: rollout-0495/revert/ (outside the repo) restores the 0373 engine
-- body and drops the four new functions.

set lock_timeout = '900ms';

-- ═══════════════════════════════════════════════════════════════════════════
-- 0) Preflight: the engine is the 0373 body (or this file's, on a re-run) and
--    complete_picking(uuid) is the 0365 body; the header of both as built on.
-- ═══════════════════════════════════════════════════════════════════════════
do $pre$
declare
  r record;
begin
  for r in
    select v.sig, v.want, v.secdef, v.cfg, p.oid as poid,
           md5(regexp_replace(p.prosrc, '\n[^\n]*-- pick-rack[^\n]*', '', 'g')) as got,
           p.prosecdef, p.proconfig::text as got_cfg, pg_catalog.pg_get_userbyid(p.proowner) as own
      from (values
        ('ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)', '9c3301fedd607398dccc72c7b4cfe371', true, '{search_path=public}'),
        ('public.complete_picking(uuid)',                                'b8f1ef1fb01efa5c04c916c178129541', true, '{"search_path=public, extensions"}')
      ) v(sig, want, secdef, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null or r.got is distinct from r.want or r.prosecdef is distinct from r.secdef
       or r.got_cfg is distinct from r.cfg or r.own is distinct from 'postgres' then
      raise exception '0495: % is not the body or header this file was built from (md5 without pick-rack lines %, definer %, config %, owner %)',
        r.sig, coalesce(r.got, '<missing>'), r.prosecdef, r.got_cfg, r.own
        using errcode = '55000';
    end if;
  end loop;
  if (select md5(p.prosrc) from pg_proc p where p.oid = 'public.complete_picking(uuid)'::regprocedure)
     is distinct from 'b8f1ef1fb01efa5c04c916c178129541' then
    raise exception '0495: public.complete_picking(uuid) has changed' using errcode = '55000';
  end if;
end $pre$;


-- ═══════════════════════════════════════════════════════════════════════════
-- 1) ledger.apply_level_delta_for: the 0373 body plus the lines tagged
--    '-- pick-rack'. Signature, OUT parameter, SECURITY DEFINER, search_path,
--    owner and ACL unchanged (CREATE OR REPLACE keeps the ACL; restated below
--    as 0373 granted it).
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
  '0373: the null-location draw engine (the 0359 apply_level_delta body verbatim plus eleven lines tagged -- 0373). + lands in the item''s warehouse Staging; - draws by mode: placed (default; racks/areas/crates/Sites by location age, Unplaced last, never Staging), staging_first (Staging largest first, then placed), any (0341: placed, then Staging); anything else draws as placed. With p_record it returns the draw (holdings touched, draw-time facts, the scope of p_uid through ledger._seal) for the caller to write into the stock_movements row it inserts next; without, it returns NULL. SECURITY DEFINER; for a signed-in caller: staff+ of the item''s org (42501 forbidden), then ledger.active() (42501 ledger_only). P0001 insufficient_placed_stock when holdings cannot cover a draw. Since 0495 (lines tagged -- pick-rack): a recorded placed decrement for an item named by the transaction flag stockpilot.pick_from (raised only by public.complete_picking_with_racks, for its own transaction) draws exactly the holdings the flag names, in its order, as placed steps; P0001 pick_rack_short / pick_racks_sum_mismatch if they cannot cover it exactly. Without the flag every draw is the 0373 draw.';


-- ═══════════════════════════════════════════════════════════════════════════
-- 2) public._pick_racks_parse: p_racks read as a whole. SECURITY INVOKER, no
--    API role may execute it; it runs only under (4), as its owner.
-- ═══════════════════════════════════════════════════════════════════════════
create or replace function public._pick_racks_parse(p_order_id uuid, p_racks jsonb)
returns jsonb
language plpgsql
stable
set search_path = public
as $function$
declare
  c_uuid constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_out  jsonb := '{}'::jsonb;
  v_list jsonb;
  v_locs uuid[];
  v_line uuid;
  v_loc  uuid;
  v_q    numeric;
  v_i    integer := 0;
  e      jsonb;
  r      jsonb;
begin
  -- No choice: the caller runs complete_picking's body unchanged.
  if p_racks is null or jsonb_typeof(p_racks) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_racks) <> 'array' then
    raise exception 'pick_racks_invalid' using errcode = '22023',
      detail = jsonb_build_object('reason', 'not_an_array')::text;
  end if;
  if jsonb_array_length(p_racks) = 0 then
    return null;
  end if;
  if jsonb_array_length(p_racks) > 500 then
    raise exception 'pick_racks_invalid' using errcode = '22023',
      detail = jsonb_build_object('reason', 'too_many_lines')::text;
  end if;

  for e in select x.value from jsonb_array_elements(p_racks) with ordinality as x(value, n) order by x.n loop
    v_i := v_i + 1;
    -- One test per statement: SQL does not promise the order of OR's terms,
    -- and jsonb_array_length raises on anything but an array.
    if jsonb_typeof(e) <> 'object' then
      raise exception 'pick_racks_invalid' using errcode = '22023',
        detail = jsonb_build_object('entry', v_i)::text;
    end if;
    if jsonb_typeof(e -> 'line_id') is distinct from 'string' or (e ->> 'line_id') !~ c_uuid
       or jsonb_typeof(e -> 'racks') is distinct from 'array' then
      raise exception 'pick_racks_invalid' using errcode = '22023',
        detail = jsonb_build_object('entry', v_i)::text;
    end if;
    if jsonb_array_length(e -> 'racks') not between 1 and 50 then
      raise exception 'pick_racks_invalid' using errcode = '22023',
        detail = jsonb_build_object('entry', v_i)::text;
    end if;
    v_line := (e ->> 'line_id')::uuid;
    if v_out ? v_line::text then
      raise exception 'pick_racks_duplicate_line' using errcode = 'P0001',
        detail = jsonb_build_object('line_id', v_line)::text;
    end if;
    if not exists (select 1 from public.order_request_lines l
                    where l.id = v_line and l.order_request_id = p_order_id) then
      raise exception 'pick_racks_line_not_on_order' using errcode = 'P0001',
        detail = jsonb_build_object('line_id', v_line)::text;
    end if;

    v_list := '[]'::jsonb;
    v_locs := '{}'::uuid[];
    for r in select x.value from jsonb_array_elements(e -> 'racks') with ordinality as x(value, n) order by x.n loop
      if jsonb_typeof(r) <> 'object' then
        raise exception 'pick_racks_invalid' using errcode = '22023',
          detail = jsonb_build_object('entry', v_i, 'line_id', v_line)::text;
      end if;
      if jsonb_typeof(r -> 'location_id') is distinct from 'string' or (r ->> 'location_id') !~ c_uuid
         or jsonb_typeof(r -> 'quantity') is distinct from 'number' then
        raise exception 'pick_racks_invalid' using errcode = '22023',
          detail = jsonb_build_object('entry', v_i, 'line_id', v_line)::text;
      end if;
      v_loc := (r ->> 'location_id')::uuid;
      v_q := (r ->> 'quantity')::numeric;
      -- numeric(14,4), the holdings' type: above zero, at most four decimals.
      if v_q <= 0 or v_q <> round(v_q, 4) or v_q >= 10000000000 then
        raise exception 'pick_rack_quantity_invalid' using errcode = '22023',
          detail = jsonb_build_object('line_id', v_line, 'location_id', v_loc)::text;
      end if;
      if v_loc = any (v_locs) then
        raise exception 'pick_rack_duplicate' using errcode = 'P0001',
          detail = jsonb_build_object('line_id', v_line, 'location_id', v_loc)::text;
      end if;
      v_locs := v_locs || v_loc;
      v_list := v_list || jsonb_build_array(jsonb_build_object('location_id', v_loc, 'quantity', v_q));
    end loop;
    v_out := v_out || jsonb_build_object(v_line::text, v_list);
  end loop;
  return v_out;
end;
$function$;

revoke all on function public._pick_racks_parse(uuid, jsonb) from public, anon, authenticated, service_role;

comment on function public._pick_racks_parse(uuid, jsonb) is
  '0495: reads complete_picking_with_racks''s p_racks as a whole before any stock moves: NULL, JSON null or [] is no choice (NULL); otherwise {line id: [{location_id, quantity}]} after checking the shape (22023 pick_racks_invalid), each line once and on the order (P0001 pick_racks_duplicate_line / pick_racks_line_not_on_order), each quantity above zero with at most four decimals (22023 pick_rack_quantity_invalid) and no location twice in a line (P0001 pick_rack_duplicate). Details are JSON. No API role may execute it.';


-- ═══════════════════════════════════════════════════════════════════════════
-- 3) public._pick_racks_flag: one line's racks against its batch and holdings,
--    under lock; returns the stockpilot.pick_from value (NULL: no choice).
--    SECURITY INVOKER, no API role may execute it; runs only under (4).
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

revoke all on function public._pick_racks_flag(uuid, uuid, uuid, uuid, numeric, jsonb) from public, anon, authenticated, service_role;

comment on function public._pick_racks_flag(uuid, uuid, uuid, uuid, numeric, jsonb) is
  '0495: one line''s chosen racks, checked after the caller locked the item: the quantities add up to the line''s batch (P0001 pick_racks_sum_mismatch); the chosen holdings are locked FOR UPDATE in location id order; each location exists, is live and in the order''s organization (P0002 pick_rack_not_found), in the order''s warehouse (P0001 pick_rack_wrong_warehouse), not Staging (P0001 pick_rack_staging), holds the item (P0001 pick_rack_not_holding) and at least the quantity chosen (P0001 pick_rack_short). Returns the stockpilot.pick_from value <transaction id>/<item>/<locations>/<quantities> for the draw engine, or NULL when the line has no choice. No API role may execute it.';


-- ═══════════════════════════════════════════════════════════════════════════
-- 4) public.complete_picking_with_racks: complete_picking(uuid)'s body plus
--    the lines tagged '-- pick-rack'. Header as complete_picking's.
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
      perform public.adjust_stock(
        v_line.item_id,
        -v_batch,
        'transfer',
        null,
        v_reason,
        null
      );
      if v_pick is not null then perform set_config('stockpilot.pick_from', coalesce(v_pick_prev, ''), true); end if;  -- pick-rack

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

revoke all on function public.complete_picking_with_racks(uuid, jsonb) from public, anon;
grant execute on function public.complete_picking_with_racks(uuid, jsonb) to authenticated, service_role;

comment on function public.complete_picking_with_racks(uuid, jsonb) is
  '0495: complete_picking(uuid) with the racks the picker took each line from. Body = complete_picking''s verbatim plus lines tagged -- pick-rack (pgTAP 0495 P2): same gates (unauthenticated, order_request_not_found, forbidden, not_assigned_picker, invalid_status_transition), batches, reason, movement capture and stamp, hold release and status. p_racks: [{line_id, racks: [{location_id, quantity}]}]; NULL or [] is complete_picking exactly; a line not listed draws in the automatic order. A listed line''s racks are checked by _pick_racks_parse and _pick_racks_flag (codes in their comments) and drawn by the engine through the transaction flag stockpilot.pick_from, raised only around that line''s adjust_stock call, so its one movement row carries a placed draw of exactly those holdings.';


-- ═══════════════════════════════════════════════════════════════════════════
-- 5) public.pick_rack_options: the places the caller may choose for each line,
--    in the engine's draw order, with the automatic split worked out here.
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

revoke all on function public.pick_rack_options(uuid) from public, anon;
grant execute on function public.pick_rack_options(uuid) to authenticated, service_role;

comment on function public.pick_rack_options(uuid) is
  '0495: the pick screen''s racks. Per order line, the places the caller may choose: holdings of the item (quantity > 0, not Staging) at live locations in the order''s warehouse the caller may see (location_holdings_visible), for items the caller may read (caller_can_read_item), in the engine''s placed order (Unplaced last, then location age; id breaks ties), numbered among themselves (list_order). The automatic split is worked out here for the line''s owed quantity (suggested_for): suggested_take per listed place and one unlisted_take a line for every place not listed. No rank or running total over holdings the caller may not see is returned. Organization-level racks and Sites are not listed (a known gap). 42501 unauthenticated; P0002 order_request_not_found (also another organization''s order); P0001 module_disabled.';


-- ═══════════════════════════════════════════════════════════════════════════
-- 6) Post-check: the two bodies minus their tagged lines are the bodies they
--    were built from.
-- ═══════════════════════════════════════════════════════════════════════════
do $post$
begin
  if (select md5(regexp_replace(p.prosrc, '\n[^\n]*-- pick-rack[^\n]*', '', 'g')) from pg_proc p
       where p.oid = 'ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)'::regprocedure)
     is distinct from '9c3301fedd607398dccc72c7b4cfe371'
  or (select md5(regexp_replace(p.prosrc, '\n[^\n]*-- pick-rack[^\n]*', '', 'g')) from pg_proc p
       where p.oid = 'public.complete_picking_with_racks(uuid,jsonb)'::regprocedure)
     is distinct from (select md5(p.prosrc) from pg_proc p where p.oid = 'public.complete_picking(uuid)'::regprocedure) then
    raise exception '0495 post-check: a restated body is not its source plus tagged lines' using errcode = '55000';
  end if;
end $post$;

reset lock_timeout;
