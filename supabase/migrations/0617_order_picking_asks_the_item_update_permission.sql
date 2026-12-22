-- 0617_order_picking_asks_the_item_update_permission.sql
--
-- Claiming a pick (claim_picking), releasing it (release_picking), recording a
-- picked quantity (partial_pick_line) and completing the picking
-- (complete_picking, and complete_picking_with_racks when racks are chosen)
-- also ask the permission items:update for the order's organization, the
-- permission the web service asks for the same four actions. A member whose
-- items:update was taken away (a per-person or per-role setting) is refused
-- with 42501 'forbidden', the refusal the neighbouring order functions give
-- for a missing permission. Nothing else about the five functions changes.
--
-- NUMBER. The number may change at stacking. No function body, comment or
-- preflight carries it; the pgTAP file finds the statements the CLI recorded
-- by this migration's name (order_picking_asks_the_item_update_permission).
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. A lock prelude takes ACCESS SHARE on public.order_request_lines,
--      public.order_requests and public.role_default_permissions, NOWAIT,
--      retrying up to 40 times (see LOCKS).
--   0b. A preflight stops with 55000 (hint item_update_preflight),
--      naming what differs, before anything changes, unless each of the five
--      functions is the body the previous migrations left (md5 pinned below),
--      has one overload only and the same posture (PL/pgSQL, SECURITY DEFINER,
--      volatile, its search_path and settings, owner postgres, its EXECUTE
--      list, its comment), unless public.has_permission(uuid, text) is a
--      SECURITY DEFINER function, and unless the role defaults that the
--      refusal relies on are in place: items:update is a default of exactly
--      admin, manager and staff (the roles that can pick today; the owner
--      is answered true by has_permission itself). A second run stops here:
--      the bodies are no longer the pinned ones.
--   1. Each function is restated whole from its newest body with one block
--      added directly after its warehouse-access check and nothing else
--      changed:
--          if not public.has_permission(v_req.organization_id, 'items:update') then
--            raise exception 'forbidden' using errcode = '42501';
--          end if;
--      v_req is the order row the function has already read and locked, so
--      the permission is asked for the order's own organization. The
--      signature, language, SECURITY DEFINER, settings, owner and comment
--      are unchanged (CREATE OR REPLACE keeps the owner and the comment); the
--      grants are restated below as they are.
--   2. The grants of each function are restated explicitly as they stand: no
--      EXECUTE for PUBLIC or anon; EXECUTE for authenticated and service_role.
--   3. A post-check stops with 55000 (hint item_update_postcheck), rolling the
--      file back, unless each body is the pinned new body, is the old body
--      exactly once the added block is taken out, carries the block directly
--      after the warehouse check, and has the same posture, ACL and comment
--      as before.
--   4. reset lock_timeout, so the bound does not carry to a later file.
--
-- WHO CHANGES: a member who holds warehouse write access to the order's
-- warehouse and does not hold items:update is refused for these five calls.
-- Every default role that can pick holds items:update by default (owner,
-- admin, manager, staff); a viewer has no warehouse write access and is
-- refused as before. A call with no account on the request is refused as
-- before, by the first check.
--
-- DATA SAFETY: no row changes. The file writes catalog rows only.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- Three tables, ACCESS SHARE, for a few milliseconds: public.order_requests,
-- public.order_request_lines and public.role_default_permissions (the
-- preflight reads the role defaults that the new refusal relies on, as a
-- lock-out guard). The bodies declare variables as
-- public.order_requests%rowtype (all five) and public.order_request_lines%rowtype
-- (partial_pick_line, complete_picking, complete_picking_with_racks), and
-- CREATE OR REPLACE of a PL/pgSQL function reads those tables' row types when
-- it checks the body. ACCESS SHARE conflicts only with a schema change on the
-- table (ACCESS EXCLUSIVE); order reads and writes do not wait for it. The
-- post-check reads catalogs only. So the prelude, the first statement of the
-- file, takes the three locks in one statement, NOWAIT, retrying up to 40
-- times with a 50 to 150 ms pause that holds nothing (the 0514 pattern),
-- before the preflight and the first CREATE OR REPLACE, and no later
-- statement takes a new table lock: the file
-- never waits while holding one, so it cannot deadlock. After the 40th busy
-- attempt the 55P03 is raised as it is and nothing is applied. No role,
-- schema or function lock is held to commit. A call already running finishes
-- on the text it started with. Another open transaction that has changed one
-- of the five functions and not committed holds its catalog row: the replace
-- of that function waits for it and, at lock_timeout (900ms), ends with 55P03
-- with nothing applied. scripts/db-concurrency/0617_migration_lock_footprint.sh
-- checks each of these.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 (drift or a second run: nothing applied) or 55P03
-- (busy: nothing applied). Never 40001 or 40P01 (PostgREST retries those
-- forever, 0367). The new refusal is 42501 'forbidden'.

set lock_timeout = '900ms';

-- ═══ 0. Lock prelude: ACCESS SHARE on the three tables the file reads, NOWAIT, retried ═
-- A busy table fails the attempt at once; the rollback of the attempt releases
-- what it took and the next attempt starts after 50 to 150 ms holding no
-- table lock. After the 40th busy attempt the 55P03 is raised as it is.
do $item_lock$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.order_request_lines, public.order_requests, public.role_default_permissions in access share mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $item_lock$;

-- ═══ 0b. Preflight: catalogs and the role defaults, nothing applied on drift ══
do $item_pre$
declare
  v_bad text := '';
  r     record;
begin
  for r in
    select v.sig, v.want, p.oid as poid,
           md5(p.prosrc) || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|'
             || coalesce(array_to_string(p.proconfig, ';'), '') || '|' || l.lanname || '|'
             || pg_get_userbyid(p.proowner) || '|' || coalesce(p.proacl::text, '') || '|'
             || coalesce(md5(obj_description(p.oid, 'pg_proc')), '') as got
      from (values
        ('public.claim_picking(uuid)',
         'e1329412b97a4f9607a1fb74e05fe175|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|'),
        ('public.release_picking(uuid)',
         'aff6a6db7c9639469b91695e03e71001|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|'),
        ('public.partial_pick_line(uuid,numeric)',
         '9e5f2eb13fb654a7629b2abdbe51d131|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|b545546d65da1bded6a34581a8f564c9'),
        ('public.complete_picking(uuid)',
         '3f70b04d8f684de1c162f7db2caf4ec3|true|v|search_path=public, extensions|plpgsql|postgres|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|0ce6e221c2dd6e0550c3977b1d1275de'),
        ('public.complete_picking_with_racks(uuid,jsonb)',
         'e451f778cfba5b929daec7e59dd92488|true|v|search_path=public, extensions|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|24d94847e7984ffb7095920886c720f0')
      ) v(sig, want)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
      left join pg_language l on l.oid = p.prolang
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want then
      v_bad := v_bad || format(' %s drifted (%s);', r.sig, r.got);
    end if;
  end loop;

  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname in ('claim_picking', 'release_picking', 'partial_pick_line', 'complete_picking', 'complete_picking_with_racks')) <> 5 then
    v_bad := v_bad || ' one of the five functions has another overload;';
  end if;

  -- The helper the new block calls, and the defaults it answers from.
  if to_regprocedure('public.has_permission(uuid,text)') is null then
    v_bad := v_bad || ' public.has_permission(uuid,text) missing;';
  elsif not (select p.prosecdef from pg_proc p
              where p.oid = to_regprocedure('public.has_permission(uuid,text)')) then
    v_bad := v_bad || ' public.has_permission(uuid,text) is not SECURITY DEFINER;';
  end if;
  if coalesce((select string_agg(rdp.role::text, ',' order by rdp.role::text)
                 from public.role_default_permissions rdp
                where rdp.permission = 'items:update'), '') <> 'admin,manager,staff' then
    v_bad := v_bad || ' the role defaults of items:update are not admin, manager and staff;';
  end if;

  if v_bad <> '' then
    raise exception 'item_update_preflight:%', v_bad
      using errcode = '55000', hint = 'item_update_preflight';
  end if;
end
$item_pre$;

-- ═══ 1. claim_picking: its newest body, the check added after the warehouse check ═
-- md5(prosrc) e1329412b97a4f9607a1fb74e05fe175 -> 441d317457b5c0b191dfa241df9fd904.
CREATE OR REPLACE FUNCTION public.claim_picking(p_order_id uuid)
 RETURNS order_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_req  public.order_requests%rowtype;
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;

  -- Row lock: two concurrent claims serialize here; the second waits, then
  -- reads the now-assigned row below and is rejected. This is the race guard —
  -- no frontend check is trusted.
  -- S88: the order is looked up first in the organizations the caller is
  -- an active member of (is_org_member, the rule that reads orders). An
  -- order outside them gets the answer an id that does not exist gets,
  -- with nothing locked; the status and permission checks below come
  -- after this one.
  if not exists (
    select 1
      from public.order_requests o
     where o.id = p_order_id
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  select * into v_req from public.order_requests where id = p_order_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  if not public.user_can_access_inventory(v_user, v_req.warehouse_id, null, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- The permission the web asks for this action: items:update, through
  -- has_permission (a per-person or per-role setting applies), as well as
  -- the warehouse access above.
  if not public.has_permission(v_req.organization_id, 'items:update') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_req.status not in ('pick_slip_generated', 'picking_in_progress') then
    raise exception 'invalid_status_transition' using errcode = 'P0001', detail = v_req.status;
  end if;
  if v_req.assigned_picker_id is not null then
    -- Already claimed — the loser of the race. DETAIL carries the current picker.
    raise exception 'already_claimed' using errcode = 'P0001',
      detail = v_req.assigned_picker_id::text;
  end if;

  update public.order_requests
    set assigned_picker_id = v_user,
        picking_claimed_at = now(),
        picking_claimed_by = v_user
    where id = p_order_id;

  select * into v_req from public.order_requests where id = p_order_id;
  return v_req;
end;
$function$;

revoke all on function public.claim_picking(uuid) from public, anon;
grant execute on function public.claim_picking(uuid) to service_role, authenticated;

-- ═══ 2. release_picking: its newest body, the check added after the warehouse check ═
-- md5(prosrc) aff6a6db7c9639469b91695e03e71001 -> 2212fb51d8a653424be0ecb327f526f4.
CREATE OR REPLACE FUNCTION public.release_picking(p_order_id uuid)
 RETURNS order_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_req  public.order_requests%rowtype;
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;

  -- S88: the order is looked up first in the organizations the caller is
  -- an active member of (is_org_member, the rule that reads orders). An
  -- order outside them gets the answer an id that does not exist gets,
  -- with nothing locked; the status and permission checks below come
  -- after this one.
  if not exists (
    select 1
      from public.order_requests o
     where o.id = p_order_id
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  select * into v_req from public.order_requests where id = p_order_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  if not public.user_can_access_inventory(v_user, v_req.warehouse_id, null, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- The permission the web asks for this action: items:update, through
  -- has_permission (a per-person or per-role setting applies), as well as
  -- the warehouse access above.
  if not public.has_permission(v_req.organization_id, 'items:update') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Self-release (I am the CURRENT, non-null picker) OR a manager+. Written so a
  -- NULL assigned_picker_id can never satisfy the self-release branch.
  if not (
    (v_req.assigned_picker_id is not null and v_req.assigned_picker_id = v_user)
    or public.has_org_role(v_req.organization_id, 'manager')
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Picked quantities are preserved (work stays); only the assignment clears.
  update public.order_requests
    set assigned_picker_id = null,
        picking_claimed_at = null,
        picking_claimed_by = null
    where id = p_order_id;

  select * into v_req from public.order_requests where id = p_order_id;
  return v_req;
end;
$function$;

revoke all on function public.release_picking(uuid) from public, anon;
grant execute on function public.release_picking(uuid) to service_role, authenticated;

-- ═══ 3. partial_pick_line: its newest body, the check added after the warehouse check ═
-- md5(prosrc) 9e5f2eb13fb654a7629b2abdbe51d131 -> dcf9652b8a1032b6e2e6954fe2ec5e9d.
CREATE OR REPLACE FUNCTION public.partial_pick_line(p_line_id uuid, p_qty numeric)
 RETURNS order_request_lines
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_line public.order_request_lines%rowtype;
  v_req  public.order_requests%rowtype;
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if p_qty is null or p_qty < 0 then
    raise exception 'invalid_quantity' using errcode = 'P0001';
  end if;

  -- S88: the line is looked up first in the organizations the caller is
  -- an active member of (is_org_member, the rule that reads order lines).
  -- A line outside them gets the answer an id that does not exist gets,
  -- with nothing locked; the status and permission checks below come
  -- after this one.
  if not exists (
    select 1
      from public.order_request_lines l
      join public.order_requests o on o.id = l.order_request_id
     where l.id = p_line_id
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_line_not_found' using errcode = 'P0002';
  end if;
  select * into v_line from public.order_request_lines where id = p_line_id for update;
  if not found then
    raise exception 'order_request_line_not_found' using errcode = 'P0002';
  end if;
  select * into v_req from public.order_requests where id = v_line.order_request_id for update;

  if not public.user_can_access_inventory(v_user, v_req.warehouse_id, null, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- The permission the web asks for this action: items:update, through
  -- has_permission (a per-person or per-role setting applies), as well as
  -- the warehouse access above.
  if not public.has_permission(v_req.organization_id, 'items:update') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Picker lock: a non-manager may not pick an order claimed by ANOTHER user.
  -- Unassigned is allowed (auto-claims below); own claim is allowed.
  if not public.has_org_role(v_req.organization_id, 'manager')
     and v_req.assigned_picker_id is not null
     and v_req.assigned_picker_id <> v_user then
    raise exception 'not_assigned_picker' using errcode = '42501';
  end if;
  if v_req.status not in ('pick_slip_generated', 'picking_in_progress') then
    raise exception 'invalid_status_transition'
      using errcode = 'P0001', detail = v_req.status;
  end if;
  if p_qty > v_line.quantity_requested then
    raise exception 'over_pick' using errcode = 'P0001',
      detail = format('Picked %s exceeds requested %s', p_qty, v_line.quantity_requested);
  end if;

  update public.order_request_lines
    set quantity_picked = p_qty,
        picked_at       = now(),
        picked_by       = v_user
    where id = p_line_id;

  if v_req.status = 'pick_slip_generated' and p_qty > 0 then
    update public.order_requests
      set status             = 'picking_in_progress',
          assigned_picker_id = coalesce(assigned_picker_id, v_user)
      where id = v_req.id;
  elsif p_qty > 0 and v_req.assigned_picker_id is null then
    update public.order_requests
      set assigned_picker_id = v_user
      where id = v_req.id;
  end if;

  select * into v_line from public.order_request_lines where id = p_line_id;
  return v_line;
end;
$function$;

revoke all on function public.partial_pick_line(uuid, numeric) from public, anon;
grant execute on function public.partial_pick_line(uuid, numeric) to service_role, authenticated;

-- ═══ 4. complete_picking: its newest body, the check added after the warehouse check ═
-- md5(prosrc) 3f70b04d8f684de1c162f7db2caf4ec3 -> f00b10fee7f753db314532f880175ff7.
CREATE OR REPLACE FUNCTION public.complete_picking(p_order_id uuid)
 RETURNS order_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;

  -- S88: the order is looked up first in the organizations the caller is
  -- an active member of (is_org_member, the rule that reads orders). An
  -- order outside them gets the answer an id that does not exist gets,
  -- with nothing locked; the status and permission checks below come
  -- after this one.
  if not exists (
    select 1
      from public.order_requests o
     where o.id = p_order_id
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  select * into v_req from public.order_requests where id = p_order_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  if not public.user_can_access_inventory(v_user, v_req.warehouse_id, null, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- The permission the web asks for this action: items:update, through
  -- has_permission (a per-person or per-role setting applies), as well as
  -- the warehouse access above.
  if not public.has_permission(v_req.organization_id, 'items:update') then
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

revoke all on function public.complete_picking(uuid) from public, anon;
grant execute on function public.complete_picking(uuid) to service_role, authenticated;

-- ═══ 5. complete_picking_with_racks: its newest body, the check added after the warehouse check ═
-- md5(prosrc) e451f778cfba5b929daec7e59dd92488 -> bbaaee512e470117a6cc3a5509bc7bc8.
CREATE OR REPLACE FUNCTION public.complete_picking_with_racks(p_order_id uuid, p_racks jsonb)
 RETURNS order_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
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
  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;

  -- S88: the order is looked up first in the organizations the caller is
  -- an active member of (is_org_member, the rule that reads orders). An
  -- order outside them gets the answer an id that does not exist gets,
  -- with nothing locked; the status and permission checks below come
  -- after this one.
  if not exists (
    select 1
      from public.order_requests o
     where o.id = p_order_id
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  select * into v_req from public.order_requests where id = p_order_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  if not public.user_can_access_inventory(v_user, v_req.warehouse_id, null, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- The permission the web asks for this action: items:update, through
  -- has_permission (a per-person or per-role setting applies), as well as
  -- the warehouse access above.
  if not public.has_permission(v_req.organization_id, 'items:update') then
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

revoke all on function public.complete_picking_with_racks(uuid, jsonb) from public, anon;
grant execute on function public.complete_picking_with_racks(uuid, jsonb) to authenticated, service_role;

-- ═══ 6. Post-check: nothing kept unless exactly the intended change is there ═
do $item_post$
declare
  v_bad   text := '';
  v_pre   constant text := E'  if not public.user_can_access_inventory(v_user, v_req.warehouse_id, null, ''write'') then\n'
                           || E'    raise exception ''forbidden'' using errcode = ''42501'';\n'
                           || E'  end if;\n';
  v_block constant text := E'  -- The permission the web asks for this action: items:update, through\n'
                           || E'  -- has_permission (a per-person or per-role setting applies), as well as\n'
                           || E'  -- the warehouse access above.\n'
                           || E'  if not public.has_permission(v_req.organization_id, ''items:update'') then\n'
                           || E'    raise exception ''forbidden'' using errcode = ''42501'';\n'
                           || E'  end if;\n';
  r       record;
  v_src   text;
begin
  for r in
    select v.sig, v.old_md5, v.new_md5, v.want, p.oid as poid, p.prosrc,
           md5(p.prosrc) || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|'
             || coalesce(array_to_string(p.proconfig, ';'), '') || '|' || l.lanname || '|'
             || pg_get_userbyid(p.proowner) || '|' || coalesce(p.proacl::text, '') || '|'
             || coalesce(md5(obj_description(p.oid, 'pg_proc')), '') as got
      from (values
        ('public.claim_picking(uuid)',
         'e1329412b97a4f9607a1fb74e05fe175', '441d317457b5c0b191dfa241df9fd904', '441d317457b5c0b191dfa241df9fd904|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|'),
        ('public.release_picking(uuid)',
         'aff6a6db7c9639469b91695e03e71001', '2212fb51d8a653424be0ecb327f526f4', '2212fb51d8a653424be0ecb327f526f4|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|'),
        ('public.partial_pick_line(uuid,numeric)',
         '9e5f2eb13fb654a7629b2abdbe51d131', 'dcf9652b8a1032b6e2e6954fe2ec5e9d', 'dcf9652b8a1032b6e2e6954fe2ec5e9d|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|b545546d65da1bded6a34581a8f564c9'),
        ('public.complete_picking(uuid)',
         '3f70b04d8f684de1c162f7db2caf4ec3', 'f00b10fee7f753db314532f880175ff7', 'f00b10fee7f753db314532f880175ff7|true|v|search_path=public, extensions|plpgsql|postgres|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|0ce6e221c2dd6e0550c3977b1d1275de'),
        ('public.complete_picking_with_racks(uuid,jsonb)',
         'e451f778cfba5b929daec7e59dd92488', 'bbaaee512e470117a6cc3a5509bc7bc8', 'bbaaee512e470117a6cc3a5509bc7bc8|true|v|search_path=public, extensions|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|24d94847e7984ffb7095920886c720f0')
      ) v(sig, old_md5, new_md5, want)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
      left join pg_language l on l.oid = p.prolang
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
      continue;
    end if;
    if r.got <> r.want then
      v_bad := v_bad || format(' %s is not the intended function (%s);', r.sig, r.got);
    end if;
    v_src := r.prosrc;
    if position(v_pre || v_block in v_src) = 0 then
      v_bad := v_bad || format(' %s does not carry the check after the warehouse check;', r.sig);
    end if;
    if (length(v_src) - length(replace(v_src, v_block, ''))) <> length(v_block)
       or md5(replace(v_src, v_block, '')) <> r.old_md5 then
      v_bad := v_bad || format(' %s differs from its old body by more than the check;', r.sig);
    end if;
  end loop;

  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname in ('claim_picking', 'release_picking', 'partial_pick_line', 'complete_picking', 'complete_picking_with_racks')) <> 5 then
    v_bad := v_bad || ' one of the five functions has another overload;';
  end if;

  if v_bad <> '' then
    raise exception 'item_update_postcheck:%', v_bad
      using errcode = '55000', hint = 'item_update_postcheck';
  end if;
end
$item_post$;

-- The 900 ms bound applies to this file only.
reset lock_timeout;
