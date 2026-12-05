-- 0497_pick_same_item_lines.sql
-- ─────────────────────────────────────────────────────────────────────────────
-- Two lines of one item in one pick: the later line sees what the earlier took.
--
-- complete_picking and complete_picking_with_racks walk the order's lines in
-- one loop: select ... ii.quantity_on_hand as on_hand ... order by l.item_id
-- for update of ii. That query is read as the loop opens, so on_hand is the
-- item's before this pick drew anything, for every line.
--
-- THE FLAW (since 0365). One-click sets a line's available to on_hand minus
-- OTHER orders' active holds. A second line of an item the first line already
-- drew counted the first line's units again, so it could take units held for
-- other orders: on hand 10, other orders hold 6, this order's lines 3 and 3:
-- both took 3, on hand ended 4 with 6 held. adjust_stock refuses only below
-- zero.
--
-- A SECOND FLAW IN THE SAME LOOP (found while writing this file, proved on
-- the local stack). The loop locks each item row as it reads it: ten rows at
-- its first read, more as it goes on. Past those first ten rows, a line whose
-- item an earlier line of this pick already drew is a row this transaction has
-- since changed, and a locking read skips such a row. That line was neither
-- drawn nor touched: an entered quantity stayed on the line with nothing
-- drawn for it, a one-click line stayed unpicked, and the order completed
-- (eleven lines, the tenth and eleventh one item).
--
-- WHAT THIS FILE DOES (every added line is tagged '-- same-item'; one line,
-- the loop's 'for update of ii', is taken out), in both functions:
--   1. Just before the loop (where the loop took its first locks), the
--      order's items are locked all at once, in item id order, the order the
--      loop locked them in. The loop no longer locks, so it reads every line.
--   2. Lines of one item are read in line id order (order by l.item_id,
--      l.id), so which of them a one-click shortfall falls on, and so what
--      each line's chosen racks must add up to, is fixed: the later line.
--      Before, it was whatever order the plan gave.
--   3. One-click: a line's available is re-read from inventory_items under
--      that lock (on hand as the pick began, less what this pick's earlier
--      lines drew) minus other orders' holds, and 0496's local cap follows as
--      before. The example above: line 1 takes 3, line 2 takes 1 and 2 stay
--      owed (backordered); on hand ends 6 and other orders' 6 are still there.
--   Why a re-read and not a running per-item total: it is one added line per
--   function and no new variable, and it is exact, because the item row is
--   locked and only this pick's own draws change it. A running total needs a
--   declared variable, a line after each draw to add to it, and the same
--   override line, and it repeats what the item row already records.
--
-- UNCHANGED: other orders' holds (0365's IS DISTINCT FROM, rental holds
-- included); 0496's local cap (it reads current holdings, so it already saw
-- earlier lines' draws); entered quantities, trusted as keyed and never capped
-- by holds, and refused with P0001 pick_short_in_warehouse (nothing moves) when
-- live places in the order's warehouse or at organization level hold less
-- than the line asks after the earlier lines' draws; backorder (what a
-- one-click line cannot take stays owed); chosen racks (_pick_racks_flag reads
-- holdings as they are, and the rack quantities must still add up to the
-- line's batch); gates, reason text, movement capture and stamp, hold release,
-- status and audit. When every item is on one line, the re-read is on_hand
-- itself and the items are locked in the same order, so such a pick is the
-- 0496 pick exactly.
--
-- PROOF (pgTAP 0497 P1): each body minus its '-- same-item' lines, with
-- 'for update of ii' put back, IS 0496's body (complete_picking 52486d2d,
-- complete_picking_with_racks 530df9bd). The post-check below checks the same.
--
-- PERMISSIONS AND LOCKS: permissions unchanged. The pick takes the order row
-- first, then the order's items in id order, the order 0378 documents for
-- approve_order_request, approve_partial, resume_fulfillment, hold_order_stock
-- and complete_picking; the same rows as before, at the same point, except
-- that past ten lines the later items are locked before the first draw rather
-- than as reached. Writers that lock items in their payload's order, such as
-- post_receipt_v2, can still cross an id-ordered writer and end one of the two
-- with 40P01: a known crossing (0378's LOCK ORDER note), unchanged here. No
-- new error code, and no 40001.
--
-- LIVE APPLY. No table is created, altered or rewritten and no row changes.
-- CREATE OR REPLACE keeps owners, grants and comments (complete_picking_with_
-- racks' comment is restated with a 0497 note); a call already running
-- finishes on the body it started with. Bodies naming
-- public.order_requests%rowtype take an AccessShareLock on order_requests while
-- compiling, released at once; lock_timeout 900ms stops the file with 55P03 and
-- nothing applied if that waits, and it can be run again. The preflight
-- refuses (55000) unless each body is 0496's exactly.
--
-- ORDER: after 0496. THE DATABASE FIRST. The web runs as it is with or without
-- this file. A later web change that names the quantity for an item on two
-- one-click lines in the "Mark picking complete" confirmation (today it says
-- such an item is taken in the usual order, with no figure) is right only once
-- this file is live, so it ships after.
-- REVERT: rollout-0497/revert/0497_pick_same_item_lines_revert.sql (outside
-- the repo) puts back the two bodies and the comment as 0496 left them.
-- Revert 0497 before reverting 0496.

set lock_timeout = '900ms';

-- ═══════════════════════════════════════════════════════════════════════════
-- 0) Preflight: each body is 0496's exactly, with its header.
-- ═══════════════════════════════════════════════════════════════════════════
do $pre$
declare
  r record;
begin
  for r in
    select v.sig, v.want, p.oid as poid, md5(p.prosrc) as got,
           p.prosecdef, p.proconfig::text as got_cfg, pg_catalog.pg_get_userbyid(p.proowner) as own
      from (values
        ('public.complete_picking(uuid)',                  '52486d2d1661a8667ab3153c8b4e914a'),
        ('public.complete_picking_with_racks(uuid,jsonb)', '530df9bd601dc8a3eecd58a1366f3a0d')
      ) v(sig, want)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null or r.got is distinct from r.want or r.prosecdef is distinct from true
       or r.got_cfg is distinct from '{"search_path=public, extensions"}' or r.own is distinct from 'postgres' then
      raise exception '0497: % is not the body or header this file was built from (md5 %, definer %, config %, owner %)',
        r.sig, coalesce(r.got, '<missing>'), r.prosecdef, r.got_cfg, r.own
        using errcode = '55000';
    end if;
  end loop;
end $pre$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 1) public.complete_picking(uuid): 0496's body plus the lines tagged
--    '-- same-item', less the loop's `for update of ii`. Header, owner, ACL
--    and comment unchanged.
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

  -- same-item: the order's items are locked here, all at once and in item id order (the order the loop below
  -- same-item: locked them in as it read them), and the loop no longer locks. A loop that locks as it reads
  -- same-item: skipped a line whose item an earlier line of this pick had already drawn, once that line was
  -- same-item: read past the loop's first ten rows: nothing was drawn for it, the line was left as it was,
  -- same-item: and the order still completed.
  perform 1 from public.inventory_items ii where ii.id = any(v_item_ids) order by ii.id for update;  -- same-item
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
      -- same-item: then by line id, so two lines of one item are read in a fixed order and a shortfall falls on the later one
      , l.id  -- same-item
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
      -- same-item: on_hand above is the item's as the loop opened, before this pick drew anything. Re-read it
      -- same-item: (under the lock taken before the loop) so a second line of an item sees what the first
      -- same-item: took, and never takes units other orders hold.
      v_available := greatest(0, coalesce((select ii.quantity_on_hand from public.inventory_items ii where ii.id = v_line.item_id), 0) - v_other_reserved);  -- same-item
      -- pick-local: since 0496 a pick draws only live places in the order's warehouse or at organization
      -- pick-local: level, so one-click also takes at most what live places there hold and the rest is
      -- pick-local: backordered, as when on hand is short. Staging there is counted, so stock waiting in
      -- pick-local: Staging still stops the pick with its put-away sentence, as before 0496.
      v_available := least(v_available, (select coalesce(sum(s.quantity), 0) from public.item_stock_levels s join public.locations l on l.id = s.location_id where s.item_id = v_line.item_id and s.quantity > 0 and (l.warehouse_id is null or l.warehouse_id = v_req.warehouse_id) and l.deleted_at is null));  -- pick-local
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
-- 2) public.complete_picking_with_racks: 0496's body plus the same lines, less
--    the same one. Header, owner and ACL unchanged; comment restated with the
--    0497 note.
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

  -- same-item: the order's items are locked here, all at once and in item id order (the order the loop below
  -- same-item: locked them in as it read them), and the loop no longer locks. A loop that locks as it reads
  -- same-item: skipped a line whose item an earlier line of this pick had already drawn, once that line was
  -- same-item: read past the loop's first ten rows: nothing was drawn for it, the line was left as it was,
  -- same-item: and the order still completed.
  perform 1 from public.inventory_items ii where ii.id = any(v_item_ids) order by ii.id for update;  -- same-item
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
      -- same-item: then by line id, so two lines of one item are read in a fixed order and a shortfall falls on the later one
      , l.id  -- same-item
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
      -- same-item: on_hand above is the item's as the loop opened, before this pick drew anything. Re-read it
      -- same-item: (under the lock taken before the loop) so a second line of an item sees what the first
      -- same-item: took, and never takes units other orders hold.
      v_available := greatest(0, coalesce((select ii.quantity_on_hand from public.inventory_items ii where ii.id = v_line.item_id), 0) - v_other_reserved);  -- same-item
      -- pick-local: since 0496 a pick draws only live places in the order's warehouse or at organization
      -- pick-local: level, so one-click also takes at most what live places there hold and the rest is
      -- pick-local: backordered, as when on hand is short. Staging there is counted, so stock waiting in
      -- pick-local: Staging still stops the pick with its put-away sentence, as before 0496.
      v_available := least(v_available, (select coalesce(sum(s.quantity), 0) from public.item_stock_levels s join public.locations l on l.id = s.location_id where s.item_id = v_line.item_id and s.quantity > 0 and (l.warehouse_id is null or l.warehouse_id = v_req.warehouse_id) and l.deleted_at is null));  -- pick-local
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
  '0495: complete_picking(uuid) with the racks the picker took each line from. Body = complete_picking''s verbatim plus lines tagged -- pick-rack (pgTAP 0495 P2): same gates (unauthenticated, order_request_not_found, forbidden, not_assigned_picker, invalid_status_transition), batches, reason, movement capture and stamp, hold release and status. p_racks: [{line_id, racks: [{location_id, quantity}]}]; NULL or [] is complete_picking exactly; a line not listed draws in the automatic order. A listed line''s racks are checked by _pick_racks_parse and _pick_racks_flag (codes in their comments) and drawn by the engine through the transaction flag stockpilot.pick_from, raised only around that line''s adjust_stock call, so its one movement row carries a placed draw of exactly those holdings. Since 0496 (lines tagged -- pick-local, also in complete_picking): each line''s draw raises stockpilot.pick_local with the order''s warehouse, so a line without chosen racks takes only from live places in that warehouse or at organization level. One-click takes at most what live places there hold, Staging included, and the rest is backordered; an entered quantity above what those places hold, or one-click stock that waits in Staging there, is refused with P0001 pick_short_in_warehouse and nothing moves. Since 0497 (lines tagged -- same-item, also in complete_picking): the order''s items are locked before the line loop, which no longer locks, so no line is skipped; lines of one item are read in line id order, so a one-click shortfall falls on the later line and that is the batch its chosen racks must add up to; a one-click line''s available is on hand as it stands after this pick''s earlier lines (re-read under that lock) minus other orders'' holds, so two lines of one item never take what other orders hold.';

-- ═══════════════════════════════════════════════════════════════════════════
-- 3) Post-check: the two bodies are this file's, and minus their tagged lines,
--    with `for update of ii` put back, 0496's.
-- ═══════════════════════════════════════════════════════════════════════════
do $post$
declare
  r record;
begin
  for r in
    select v.sig, v.whole, v.base, md5(p.prosrc) as got_whole,
           md5(replace(regexp_replace(p.prosrc, '\n[^\n]*-- same-item[^\n]*', '', 'g'), E'\n    order by l.item_id\n  loop', E'\n    order by l.item_id\n    for update of ii\n  loop')) as got_base
      from (values
        ('public.complete_picking(uuid)',                  '9d9eb27f250340a129eb121ae13b1c2a', '52486d2d1661a8667ab3153c8b4e914a'),
        ('public.complete_picking_with_racks(uuid,jsonb)', '7ae7dcb184f062e4cc5606ab09fcaf4b', '530df9bd601dc8a3eecd58a1366f3a0d')
      ) v(sig, whole, base)
      join pg_proc p on p.oid = v.sig::regprocedure
  loop
    if r.got_whole is distinct from r.whole or r.got_base is distinct from r.base then
      raise exception '0497 post-check: % is not this file''s body (md5 %, without same-item lines %)', r.sig, r.got_whole, r.got_base
        using errcode = '55000';
    end if;
  end loop;
end $post$;

reset lock_timeout;
