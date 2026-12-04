-- 0499_order_functions_member_lookup.sql
--
-- Thirteen order functions look the order (or, for partial_pick_line, the
-- order line) up in the organizations the caller is an active member of
-- first, and answer one outside them as they answer an id that does not
-- exist: P0002 order_request_not_found (order_request_line_not_found for a
-- line), no detail, no hint (docket item S88). The status and permission
-- checks come after that lookup, unchanged. No row of any table changes.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (block $s88_pre$): each function must be the one this file
--    was written against (md5(prosrc), arguments, result, language, SECURITY
--    DEFINER, volatility, search_path, owner, EXECUTE grantees), or the file
--    stops with 55000 (hint s88_pre) before changing anything. A second run
--    is a difference: the bodies are this file's then.
-- 1. Each body is restated from its live definition with one block tagged
--    "S88" inserted right before its row lock (select ... for update);
--    taking that block out gives the body it replaced exactly (pgTAP R1).
--    The block is:
--      if the order does not exist in an organization where
--      is_org_member(organization_id) holds -> P0002 order_request_not_found.
--    is_org_member (0310) is the rule that reads order_requests and
--    order_request_lines: an accepted membership whose "act as" seat has not
--    expired, of an account that is not disabled. The lookup takes no row
--    lock. Bodies (md5(prosrc) before -> after):
--      approve_order_request        0fb614dd15db280a97641ae0ac2673b0 -> 96e1b3bac997a88e9ac7e230d14f43af
--      approve_partial              897c53295f88b0bac7dcc03edd07211f -> 155e9e7985033b6030248760261a6a9c
--      assign_picking               d6e8dc7c2f92863a88ed381dc883637c -> d7dd701430f6e6835d9fbe73cff5df45
--      cancel_order_request         dfbd31ed1083df82ae6de3cbb13b6c27 -> bf4aefeecb77b031edfda0414a507be8
--      claim_picking                8a7b50496e509034589757d1836a5276 -> e1329412b97a4f9607a1fb74e05fe175
--      close_partial                44852737eedc1959e887b8621925d157 -> f0097da454213eaad6e384b3b0e59e4a
--      complete_picking             9d9eb27f250340a129eb121ae13b1c2a -> 5fa9ac1daa95f6d803287baf478c3f79
--      complete_picking_with_racks  7ae7dcb184f062e4cc5606ab09fcaf4b -> e0c4f78444e5e07789b529574216826f
--      confirm_physical_signature   c0d1c11d31dd86e072f05b72f299535c -> 2954db8b4084e9700afa224bfda85612
--      release_picking              3bc3fd32fc55140863258c74d00b5546 -> aff6a6db7c9639469b91695e03e71001
--      reopen_picking               b62fbb68ee0d0eb44a9e641921a757e5 -> 83afabedd62b92a87569d1fd31dbdeb6
--      resume_fulfillment           ce593a9203c41c1a7311b1af27d4cbd3 -> 2358dd33a5230f3719bb9d72c52f01fb
--      partial_pick_line            b52a9877d54f13fb17ba44dafe5645c9 -> 9e5f2eb13fb654a7629b2abdbe51d131
--    complete_picking and complete_picking_with_racks are restated from
--    0497_pick_same_item_lines.sql, the rest from their latest migrations.
--    Signature, result, volatility, SECURITY DEFINER, search_path, owner and
--    comments are unchanged (CREATE OR REPLACE keeps the owner, the ACL and
--    the comment).
-- 2. Grants, restated as they are today (the preflight checks that): EXECUTE
--    revoked from PUBLIC and anon, granted to authenticated and service_role.
-- 3. Post-check (block $s88_post$): each body's md5 is the one listed above
--    and its grants are unchanged, or the file stops with 55000.
--
-- ── WHO CHANGES ───────────────────────────────────────────────────────────
-- A member of the order's organization gets every answer they got before
-- (has_org_role, has_permission, user_can_access_warehouse and
-- user_can_access_inventory are each false without an accepted membership
-- of an account that is not disabled, so no member's success changes). A
-- caller who is not an active member of the order's organization (another
-- organization's member, a member removed from it, a disabled account, an
-- expired "act as" seat, an invitation not yet accepted, a portal customer,
-- an account with no organization) gets P0002 not found from each function,
-- where before some got 42501 forbidden or P0001 invalid_status_transition.
-- An expired "act as" seat was let through by user_can_access_inventory
-- (it does not read the seat's expiry) in claim_picking, release_picking,
-- complete_picking, complete_picking_with_racks and partial_pick_line; it
-- is now refused there as not found. The server client (service_role, no
-- signed-in user) is refused as unauthenticated first, as before. The web
-- and phone map order_request_not_found to "Order not found."
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- The preflight and post-check read catalogs only. CREATE OR REPLACE and
-- REVOKE / GRANT write the functions' catalog rows; compiling a body that
-- declares a %rowtype takes an AccessShareLock on order_requests or
-- order_request_lines and releases it. Only other DDL on the same functions
-- or an ACCESS EXCLUSIVE lock on those tables waits; a call already running
-- finishes on the body it started with. lock_timeout 900ms ends the file
-- with 55P03 and nothing applied if such a lock is held or queued.
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: thirteen bodies and their unchanged grants are restated. No row
-- is written; no table, view, sequence or policy is created, dropped or
-- changed. Revert: rollout kit revert/0499 (restores the bodies above).
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- The push raises 55000 hint s88_pre (drift or a second run: nothing
-- applied), 55000 hint s88_post, or 55P03 (busy: nothing applied). Never
-- 40001 or 40P01 (PostgREST retries those forever).

set local lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $s88_pre$
declare
  v_bad text := '';
  v_n   integer;
  r     record;
  e     record;
begin
  for e in
    select * from (values
      ('approve_order_request', 'public.approve_order_request(uuid)',
       '0fb614dd15db280a97641ae0ac2673b0', 'p_id uuid', 'order_requests', 'search_path=public'),
      ('approve_partial', 'public.approve_partial(uuid)',
       '897c53295f88b0bac7dcc03edd07211f', 'p_id uuid', 'order_requests', 'search_path=public'),
      ('assign_picking', 'public.assign_picking(uuid,uuid)',
       'd6e8dc7c2f92863a88ed381dc883637c', 'p_order_id uuid, p_user_id uuid', 'order_requests', 'search_path=public'),
      ('cancel_order_request', 'public.cancel_order_request(uuid,text)',
       'dfbd31ed1083df82ae6de3cbb13b6c27', 'p_id uuid, p_reason text', 'order_requests', 'search_path=public, extensions'),
      ('claim_picking', 'public.claim_picking(uuid)',
       '8a7b50496e509034589757d1836a5276', 'p_order_id uuid', 'order_requests', 'search_path=public'),
      ('close_partial', 'public.close_partial(uuid)',
       '44852737eedc1959e887b8621925d157', 'p_id uuid', 'order_requests', 'search_path=public'),
      ('complete_picking', 'public.complete_picking(uuid)',
       '9d9eb27f250340a129eb121ae13b1c2a', 'p_order_id uuid', 'order_requests', 'search_path=public, extensions'),
      ('complete_picking_with_racks', 'public.complete_picking_with_racks(uuid,jsonb)',
       '7ae7dcb184f062e4cc5606ab09fcaf4b', 'p_order_id uuid, p_racks jsonb', 'order_requests', 'search_path=public, extensions'),
      ('confirm_physical_signature', 'public.confirm_physical_signature(uuid,text)',
       'c0d1c11d31dd86e072f05b72f299535c', 'p_id uuid, p_signer_name text', 'order_requests', 'search_path=public'),
      ('release_picking', 'public.release_picking(uuid)',
       '3bc3fd32fc55140863258c74d00b5546', 'p_order_id uuid', 'order_requests', 'search_path=public'),
      ('reopen_picking', 'public.reopen_picking(uuid,text)',
       'b62fbb68ee0d0eb44a9e641921a757e5', 'p_id uuid, p_reason text', 'order_requests', 'search_path=public, extensions'),
      ('resume_fulfillment', 'public.resume_fulfillment(uuid)',
       'ce593a9203c41c1a7311b1af27d4cbd3', 'p_id uuid', 'order_requests', 'search_path=public'),
      ('partial_pick_line', 'public.partial_pick_line(uuid,numeric)',
       'b52a9877d54f13fb17ba44dafe5645c9', 'p_line_id uuid, p_qty numeric', 'order_request_lines', 'search_path=public')
    ) t(want_name, want_sig, want_src, want_args, want_res, want_cfg)
  loop
    select count(*) into v_n
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname = e.want_name;
    if v_n <> 1 then
      v_bad := v_bad || format(' %s functions named public.%s;', v_n, e.want_name);
    end if;

    select md5(p.prosrc) as got_src, pg_get_function_identity_arguments(p.oid) as got_args,
           pg_get_function_result(p.oid) as got_res, l.lanname as got_lang, p.prokind::text as got_kind,
           p.prosecdef as got_secdef, p.provolatile::text as got_vol,
           coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
           pg_get_userbyid(p.proowner) as got_owner,
           coalesce((select string_agg(g.v, ',' order by g.v)
                       from (select case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
                                    || ':' || a.privilege_type as v
                               from aclexplode(p.proacl) a) g), '') as got_acl
      into r
      from pg_proc p
      join pg_language l on l.oid = p.prolang
     where p.oid = to_regprocedure(e.want_sig);
    if not found then
      v_bad := v_bad || format(' %s missing;', e.want_sig);
      continue;
    end if;
    if r.got_src <> e.want_src or r.got_args <> e.want_args or r.got_res <> e.want_res
       or r.got_lang <> 'plpgsql' or r.got_kind <> 'f' or not r.got_secdef or r.got_vol <> 'v'
       or r.got_cfg <> e.want_cfg or r.got_owner <> 'postgres' then
      v_bad := v_bad || format(' %s differs (md5 %s, arguments %L, returns %s, language %s, kind %s,'
                               ' definer %s, volatility %s, %s, owner %s);',
                               e.want_sig, r.got_src, r.got_args, r.got_res, r.got_lang, r.got_kind,
                               r.got_secdef, r.got_vol, r.got_cfg, r.got_owner);
    end if;
    if r.got_acl <> 'authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE' then
      v_bad := v_bad || format(' %s grants differ (%s);', e.want_sig, r.got_acl);
    end if;
  end loop;

  if v_bad <> '' then
    raise exception 's88_pre:%', v_bad
      using errcode = '55000', hint = 's88_pre';
  end if;
end
$s88_pre$;

-- ═══ 1. The bodies ═════════════════════════════════════════════════════════
-- approve_order_request: md5(prosrc) 0fb614dd15db280a97641ae0ac2673b0 -> 96e1b3bac997a88e9ac7e230d14f43af.
CREATE OR REPLACE FUNCTION public.approve_order_request(p_id uuid)
 RETURNS order_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_req public.order_requests%rowtype;
  v_line record;
  v_active_reserved numeric(14,4);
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
     where o.id = p_id
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  select * into v_req from public.order_requests where id = p_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  -- *** 0348 grant-aware approval gate — see the migration header. ***
  -- has_org_role is a pure ROLE-RANK lookup; it never reads
  -- user_permission_overrides / role_permission_overrides. has_permission is
  -- the only helper that does, so an admin who grants 'orders:approve' to
  -- staff in the matrix reaches this body. The has_org_role term is RETAINED
  -- so a manager with an explicit granted=false override keeps today's
  -- behaviour and no existing role test changes.
  if not (public.has_permission(v_req.organization_id, 'orders:approve')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Slice E: an approver acts on an order only in a warehouse they may
  -- write to: user_can_access_warehouse 'write', the rule the order update
  -- policy applies (0395) and the app asks first. It gives an owner, admin
  -- or manager of the order's organization every warehouse, staff only an
  -- assigned one, and a viewer none. Decided on the row locked above.
  if not public.user_can_access_warehouse(v_user, v_req.warehouse_id, 'write') then
    raise exception 'forbidden'
      using errcode = '42501',
            hint    = 'warehouse_write',
            detail  = 'This order is in a warehouse you don''t work in, so you can''t change it. Ask a manager.';
  end if;
  if v_req.status <> 'pending_approval' then
    raise exception 'invalid_status_transition'
      using errcode = 'P0001', detail = v_req.status;
  end if;
  -- 0365: an order with nothing on it is never approved (none exists; a
  -- failed create used to leave one behind).
  if not exists (select 1 from public.order_request_lines where order_request_id = p_id) then
    raise exception 'order_has_no_lines' using errcode = 'P0001';
  end if;

  for v_line in
    select l.id as line_id, l.item_id, l.quantity_requested,
           ii.quantity_on_hand, ii.warehouse_id as item_warehouse
    from public.order_request_lines l
    join public.inventory_items ii on ii.id = l.item_id
    where l.order_request_id = p_id
    order by l.item_id
    for update of ii
  loop
    if v_line.item_warehouse is distinct from v_req.warehouse_id then
      raise exception 'item_warehouse_mismatch'
        using errcode = 'P0001', detail = v_line.item_id::text;
    end if;
    select coalesce(sum(quantity), 0) into v_active_reserved
    from public.stock_reservations
    where item_id = v_line.item_id and released_at is null;
    -- 0365: an order may carry several lines for one item. Every check ran
    -- before any hold was written, so each line passed against the same free
    -- stock and together they held more than exists. Compare the item's TOTAL
    -- on this order. (The loop stays per line: it holds the FOR UPDATE locks,
    -- which cannot be combined with GROUP BY; a repeated item repeats the check.)
    if (select sum(l2.quantity_requested) from public.order_request_lines l2
         where l2.order_request_id = p_id and l2.item_id = v_line.item_id) >
       greatest(0, v_line.quantity_on_hand - v_active_reserved) then
      raise exception 'insufficient_stock'
        using errcode = 'P0001', detail = v_line.item_id::text;
    end if;
  end loop;

  insert into public.stock_reservations (
    organization_id, item_id, warehouse_id, order_request_id, quantity
  )
  select v_req.organization_id, l.item_id, v_req.warehouse_id, p_id, l.quantity_requested
  from public.order_request_lines l
  where l.order_request_id = p_id;

  update public.order_requests
    set status              = 'approved',
        approved_by         = v_user,
        approved_at         = now()
    where id = p_id;

  select * into v_req from public.order_requests where id = p_id;
  return v_req;
end;
$function$;

-- approve_partial: md5(prosrc) 897c53295f88b0bac7dcc03edd07211f -> 155e9e7985033b6030248760261a6a9c.
CREATE OR REPLACE FUNCTION public.approve_partial(p_id uuid)
 RETURNS order_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_req             public.order_requests%rowtype;
  v_line            record;
  v_active_reserved numeric(14,4);
  v_available       numeric(14,4);
  v_reserve         numeric(14,4);
  v_user            uuid := auth.uid();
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
     where o.id = p_id
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  select * into v_req from public.order_requests where id = p_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  -- *** 0348 grant-aware approval gate — see the migration header. ***
  -- has_org_role is a pure ROLE-RANK lookup; it never reads
  -- user_permission_overrides / role_permission_overrides. has_permission is
  -- the only helper that does, so an admin who grants 'orders:approve' to
  -- staff in the matrix reaches this body. The has_org_role term is RETAINED
  -- so a manager with an explicit granted=false override keeps today's
  -- behaviour and no existing role test changes.
  if not (public.has_permission(v_req.organization_id, 'orders:approve')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Slice E: an approver acts on an order only in a warehouse they may
  -- write to: user_can_access_warehouse 'write', the rule the order update
  -- policy applies (0395) and the app asks first. It gives an owner, admin
  -- or manager of the order's organization every warehouse, staff only an
  -- assigned one, and a viewer none. Decided on the row locked above.
  if not public.user_can_access_warehouse(v_user, v_req.warehouse_id, 'write') then
    raise exception 'forbidden'
      using errcode = '42501',
            hint    = 'warehouse_write',
            detail  = 'This order is in a warehouse you don''t work in, so you can''t change it. Ask a manager.';
  end if;
  -- 0365: as approve_order_request, an order with no lines is never approved.
  if not exists (select 1 from public.order_request_lines where order_request_id = p_id) then
    raise exception 'order_has_no_lines' using errcode = 'P0001';
  end if;
  if v_req.status <> 'pending_approval' then
    raise exception 'invalid_status_transition'
      using errcode = 'P0001', detail = v_req.status;
  end if;

  for v_line in
    select l.id as line_id, l.item_id, l.quantity_requested,
           ii.quantity_on_hand, ii.warehouse_id as item_warehouse
    from public.order_request_lines l
    join public.inventory_items ii on ii.id = l.item_id
    where l.order_request_id = p_id
    order by l.item_id
    for update of ii
  loop
    if v_line.item_warehouse is distinct from v_req.warehouse_id then
      raise exception 'item_warehouse_mismatch'
        using errcode = 'P0001', detail = v_line.item_id::text;
    end if;

    select coalesce(sum(quantity), 0) into v_active_reserved
      from public.stock_reservations
      where item_id = v_line.item_id and released_at is null;

    -- Reserve only what's actually available; the rest becomes backorder.
    v_available := greatest(0, v_line.quantity_on_hand - v_active_reserved);
    v_reserve   := least(v_line.quantity_requested, v_available);
    if v_reserve > 0 then
      insert into public.stock_reservations
        (organization_id, item_id, warehouse_id, order_request_id, quantity)
        values (v_req.organization_id, v_line.item_id, v_req.warehouse_id, p_id, v_reserve);
    end if;
  end loop;

  update public.order_requests
    set status      = 'approved',
        approved_by = v_user,
        approved_at = now()
    where id = p_id;

  select * into v_req from public.order_requests where id = p_id;
  return v_req;
end;
$function$;

-- assign_picking: md5(prosrc) d6e8dc7c2f92863a88ed381dc883637c -> d7dd701430f6e6835d9fbe73cff5df45.
CREATE OR REPLACE FUNCTION public.assign_picking(p_order_id uuid, p_user_id uuid)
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
  -- Only a manager+ — or a member explicitly granted 'orders:approve'
  -- (0348) — with warehouse write may assign/reassign a picker.
  -- *** 0348 grant-aware approval gate — see the migration header. ***
  -- has_org_role is a pure ROLE-RANK lookup; it never reads
  -- user_permission_overrides / role_permission_overrides. has_permission is
  -- the only helper that does, so an admin who grants 'orders:approve' to
  -- staff in the matrix reaches this body. The has_org_role term is RETAINED
  -- so a manager with an explicit granted=false override keeps today's
  -- behaviour and no existing role test changes.
  if not (public.has_permission(v_req.organization_id, 'orders:approve')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if not public.user_can_access_inventory(v_user, v_req.warehouse_id, null, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_req.status not in ('pick_slip_generated', 'picking_in_progress') then
    raise exception 'invalid_status_transition' using errcode = 'P0001', detail = v_req.status;
  end if;
  -- The target must be an accepted member of the same org…
  if not exists (
    select 1 from public.organization_members
    where organization_id = v_req.organization_id
      and user_id = p_user_id
      and accepted_at is not null
  ) then
    raise exception 'invalid_picker' using errcode = 'P0001';
  end if;
  -- …AND must have write access to the order's warehouse, so we never lock an
  -- order to a picker the pick RPCs would then reject (bricking it for everyone).
  if not public.user_can_access_inventory(p_user_id, v_req.warehouse_id, null, 'write') then
    raise exception 'invalid_picker' using errcode = 'P0001';
  end if;

  update public.order_requests
    set assigned_picker_id = p_user_id,
        picking_claimed_at = now(),
        picking_claimed_by = v_user
    where id = p_order_id;

  select * into v_req from public.order_requests where id = p_order_id;
  return v_req;
end;
$function$;

-- cancel_order_request: md5(prosrc) dfbd31ed1083df82ae6de3cbb13b6c27 -> bf4aefeecb77b031edfda0414a507be8.
CREATE OR REPLACE FUNCTION public.cancel_order_request(p_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS order_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_req public.order_requests%rowtype;
  v_user uuid := auth.uid();
  v_is_manager boolean;
  v_is_owner boolean;
  v_line record;
  v_stock_drawn boolean;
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
     where o.id = p_id
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  select * into v_req from public.order_requests where id = p_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  if v_req.status in ('completed', 'denied', 'cancelled') then
    raise exception 'invalid_status_transition'
      using errcode = 'P0001', detail = v_req.status;
  end if;

  -- *** 0348 grant-aware approval gate — see the migration header. The name
  -- stays v_is_manager (it feeds the manager-or-requester rule below); it now
  -- means "may act on someone else's order", which an explicit
  -- 'orders:approve' grant also confers. ***
  v_is_manager := public.has_permission(v_req.organization_id, 'orders:approve');
  v_is_owner   := v_req.requester_user_id = v_user;
  -- Slice E: an order with no requester account (placed through a public
  -- link, or its requester's account was deleted) is nobody's own order.
  -- The comparison above is NULL for it, and an IF treats NULL as false,
  -- so the rule below refused no one: any signed-in caller could cancel
  -- such an order while it waited for approval.
  v_is_owner := coalesce(v_is_owner, false);
  -- Slice E: the requester's cancel is for someone who may still place
  -- orders in the order's organization: has_permission 'orders:request',
  -- which place_order_request asks to place one and the service asserts
  -- before every cancel. It is false without an accepted membership of an
  -- account that is not disabled, and when orders:request is revoked.
  -- Without it, a member removed from the organization, a disabled account
  -- (its access token outlives the disable) and a member whose
  -- orders:request was revoked could each cancel their own pending order
  -- by calling this function. An approver among them cancels only as an
  -- approver, in their warehouses (below).
  if v_is_owner then
    v_is_owner := public.has_permission(v_req.organization_id, 'orders:request');
  end if;
  if not v_is_manager and not v_is_owner then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- S2 (N1): the person who placed the order cancels it only while it is
  -- pending approval. After that only someone who approves orders cancels
  -- it: an approved order holds stock, a picked one has drawn it and an
  -- order in transit is on the truck. The web service already refused this
  -- before calling here; now every caller gets the same answer.
  if not v_is_manager and v_req.status <> 'pending_approval' then
    raise exception 'forbidden'
      using errcode = '42501',
            hint    = 'requester_pending_only',
            detail  = 'Only a pending order can be cancelled by the person who placed it.';
  end if;

  -- Slice E: an approver's cancel asks write access to the order's
  -- warehouse, as every other approver action does (the order update
  -- policy, 0395; the app asks it first). Cancelling your own order while
  -- it waits for approval is the requester's cancel and asks no warehouse.
  -- Decided on the row locked above: an order that moved on from pending
  -- approval after the caller last read it is an approver's cancel here.
  if v_is_manager
     and not (v_is_owner and v_req.status = 'pending_approval')
     and not public.user_can_access_warehouse(v_user, v_req.warehouse_id, 'write') then
    raise exception 'forbidden'
      using errcode = '42501',
            hint    = 'warehouse_write',
            detail  = 'This order is in a warehouse you don''t work in, so you can''t change it. Ask a manager.';
  end if;

  -- Are this order's quantity_picked units currently OUT of quantity_on_hand?
  -- See the status table at the top of this migration.
  --
  -- EXHAUSTIVE BY CONSTRUCTION. Every value of order_requests_status_check is
  -- classified explicitly and an unrecognised one RAISES — see the note on
  -- asymmetric failure at the top of this migration.
  case v_req.status
    -- DRAWN. complete_picking is the only writer of 'picking_complete' and it
    -- calls adjust_stock(-batch) in the same transaction; nothing between there
    -- and the signature touches quantity_picked or stock.
    when 'picking_complete', 'packing_slip_generated', 'staged_for_pickup',
         'staged_for_delivery', 'in_transit' then
      v_stock_drawn := true;

    -- NOT DRAWN. pending_confirmation / pending_approval / approved /
    -- pick_slip_generated carry no batch yet, so the loop no-ops regardless.
    -- picking_in_progress is the exclusion that matters: partial_pick_line
    -- never drew, and reopen_picking already gave its draw back. backordered
    -- had quantity_picked nulled at hand-over.
    when 'pending_confirmation', 'pending_approval', 'approved',
         'pick_slip_generated', 'picking_in_progress', 'backordered' then
      v_stock_drawn := false;

    -- completed / denied / cancelled never reach here — the
    -- invalid_status_transition refusal above rejects them first — so this
    -- branch fires only for a status that did not exist when this was written.
    else
      raise exception 'unclassified_order_status_for_restock'
        using errcode = 'P0001',
              detail  = v_req.status,
              hint    = 'order_requests has a status that cancel_order_request '
                        'does not classify. Decide whether an order in this '
                        'status has its quantity_picked units OUT of '
                        'quantity_on_hand, then add it to the drawn or the '
                        'not-drawn branch of the case in cancel_order_request '
                        '(latest definition: supabase/migrations/'
                        '0290_cancel_restock_guard.sql) and cover it in '
                        'supabase/tests/0290_cancel_restock_guard.test.sql. Do '
                        'not let it fall through to the not-drawn branch '
                        'without checking: skipping a restock that was owed '
                        'destroys stock with no stock_movements row.';
  end case;

  -- Restock the CURRENT staged batch (quantity_picked) — units complete_picking
  -- pulled off the shelf that are still in the building. quantity_fulfilled
  -- (already handed to the customer across prior batches) is NEVER restocked and
  -- is preserved as the record of what was provided. A backordered order has
  -- quantity_picked = null on every line, so this loop no-ops for it — the
  -- backorder-aware branch the spec calls for, expressed by the column split.
  for v_line in
    select l.id as line_id, l.item_id, l.quantity_picked
    from public.order_request_lines l
    where l.order_request_id = p_id
      and coalesce(l.quantity_picked, 0) > 0
    order by l.item_id
  loop
    if v_stock_drawn then
      perform public.adjust_stock(
        v_line.item_id,
        v_line.quantity_picked,
        'return',
        null,
        'Order cancelled (order_request ' || p_id::text || ')',
        null
      );
    end if;
    -- Clear the staged batch so the restock can never be replayed. Runs in BOTH
    -- branches: a cancelled order never carries a live staged batch.
    update public.order_request_lines
      set quantity_picked = null
      where id = v_line.line_id;
  end loop;

  -- S2 (L115): link the restock movements this call just wrote to the
  -- order, as complete_picking links its own. adjust_stock takes no
  -- reference, so the rows are found by what only these restocks share:
  -- this organization, this transaction's time, a 'return' by this caller
  -- with no reference yet, and the reason that names this order. An order
  -- is cancelled once, so nothing else in the transaction matches.
  update public.stock_movements
     set reference_type = 'order_request',
         reference_id   = p_id
   where organization_id = v_req.organization_id
     and created_at      = now()
     and movement_type   = 'return'
     and user_id         = v_user
     and reference_type is null
     and reason          = 'Order cancelled (order_request ' || p_id::text || ')';

  update public.stock_reservations
    set released_at = now(), released_reason = 'cancelled'
    where order_request_id = p_id and released_at is null;

  -- I1 from 0077: clear-or-replace. NEVER preserve a prior denied_reason when a
  -- later cancel arrives without its own reason — the prior text is leaked via
  -- the public track endpoint otherwise.
  update public.order_requests
    set status = 'cancelled',
        cancelled_at = now(),
        cancelled_by = v_user,
        denied_reason = p_reason
    where id = p_id;

  select * into v_req from public.order_requests where id = p_id;
  return v_req;
end;
$function$;

-- claim_picking: md5(prosrc) 8a7b50496e509034589757d1836a5276 -> e1329412b97a4f9607a1fb74e05fe175.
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

-- close_partial: md5(prosrc) 44852737eedc1959e887b8621925d157 -> f0097da454213eaad6e384b3b0e59e4a.
CREATE OR REPLACE FUNCTION public.close_partial(p_id uuid)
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
     where o.id = p_id
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  select * into v_req from public.order_requests where id = p_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  -- *** 0348 grant-aware approval gate — see the migration header. ***
  -- has_org_role is a pure ROLE-RANK lookup; it never reads
  -- user_permission_overrides / role_permission_overrides. has_permission is
  -- the only helper that does, so an admin who grants 'orders:approve' to
  -- staff in the matrix reaches this body. The has_org_role term is RETAINED
  -- so a manager with an explicit granted=false override keeps today's
  -- behaviour and no existing role test changes.
  if not (public.has_permission(v_req.organization_id, 'orders:approve')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Slice E: an approver acts on an order only in a warehouse they may
  -- write to: user_can_access_warehouse 'write', the rule the order update
  -- policy applies (0395) and the app asks first. It gives an owner, admin
  -- or manager of the order's organization every warehouse, staff only an
  -- assigned one, and a viewer none. Decided on the row locked above.
  if not public.user_can_access_warehouse(v_user, v_req.warehouse_id, 'write') then
    raise exception 'forbidden'
      using errcode = '42501',
            hint    = 'warehouse_write',
            detail  = 'This order is in a warehouse you don''t work in, so you can''t change it. Ask a manager.';
  end if;
  if v_req.status <> 'backordered' then
    raise exception 'invalid_status_transition'
      using errcode = 'P0001', detail = v_req.status;
  end if;

  -- Release any hold on the un-shipped remainder. No stock moves — the shipped
  -- goods already left and quantity_fulfilled stays as the record of what was
  -- provided.
  update public.stock_reservations
    set released_at = now(), released_reason = 'closed_partial'
    where order_request_id = p_id and released_at is null;

  update public.order_requests
    set status       = 'completed',
        completed_at = now(),
        completed_by = v_user
    where id = p_id;

  select * into v_req from public.order_requests where id = p_id;
  return v_req;
end;
$function$;

-- complete_picking: md5(prosrc) 9d9eb27f250340a129eb121ae13b1c2a -> 5fa9ac1daa95f6d803287baf478c3f79.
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

-- complete_picking_with_racks: md5(prosrc) 7ae7dcb184f062e4cc5606ab09fcaf4b -> e0c4f78444e5e07789b529574216826f.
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

-- confirm_physical_signature: md5(prosrc) c0d1c11d31dd86e072f05b72f299535c -> 2954db8b4084e9700afa224bfda85612.
CREATE OR REPLACE FUNCTION public.confirm_physical_signature(p_id uuid, p_signer_name text)
 RETURNS order_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_req        public.order_requests%rowtype;
  v_user       uuid := auth.uid();
  v_owed       numeric(14,4);
  v_new_status text;
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if coalesce(length(trim(p_signer_name)), 0) = 0 then
    raise exception 'signer_name_required' using errcode = 'P0001';
  end if;

  -- S88: the order is looked up first in the organizations the caller is
  -- an active member of (is_org_member, the rule that reads orders). An
  -- order outside them gets the answer an id that does not exist gets,
  -- with nothing locked; the status and permission checks below come
  -- after this one.
  if not exists (
    select 1
      from public.order_requests o
     where o.id = p_id
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  select * into v_req from public.order_requests where id = p_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;

  -- Who may record a paper signature: manager+ (same floor as the other order
  -- actions) OR the assigned delivery driver (they're the one holding the pen
  -- at the door). Mirrors who the UI shows Collect-signature to.
  if not public.has_org_role(v_req.organization_id, 'manager')
     and (v_req.assigned_delivery_user_id is null or v_req.assigned_delivery_user_id <> v_user
          -- S2 (L129b): the driver must still be a member, with Orders on.
          or not public.is_org_member(v_req.organization_id)
          or not public.module_enabled(v_req.organization_id, 'orders')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_req.signed_at is not null then
    raise exception 'already_signed' using errcode = 'P0001';
  end if;
  if v_req.status not in ('staged_for_pickup', 'in_transit') then
    raise exception 'invalid_status_transition'
      using errcode = 'P0001', detail = v_req.status;
  end if;

  -- Identical hand-over accounting to the digital RPC: ship the staged batch…
  update public.order_request_lines
    set quantity_fulfilled = coalesce(quantity_fulfilled, 0) + coalesce(quantity_picked, 0),
        quantity_picked    = null
    where order_request_id = p_id;

  -- …then fork on what's still owed.
  select coalesce(sum(greatest(coalesce(quantity_requested, 0) - coalesce(quantity_fulfilled, 0), 0)), 0)
    into v_owed
    from public.order_request_lines
    where order_request_id = p_id;

  v_new_status := case when v_owed > 0 then 'backordered' else 'completed' end;

  update public.order_requests
     set status              = v_new_status,
         signed_by_name      = trim(p_signer_name),
         signed_by_email     = null,
         signature_data_url  = null,
         signature_method    = 'physical',
         signed_at           = now(),
         completed_at        = case when v_new_status = 'completed' then now() else null end,
         completed_by        = v_user
   where id = p_id;

  select * into v_req from public.order_requests where id = p_id;
  return v_req;
end;
$function$;

-- release_picking: md5(prosrc) 3bc3fd32fc55140863258c74d00b5546 -> aff6a6db7c9639469b91695e03e71001.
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

-- reopen_picking: md5(prosrc) b62fbb68ee0d0eb44a9e641921a757e5 -> 83afabedd62b92a87569d1fd31dbdeb6.
CREATE OR REPLACE FUNCTION public.reopen_picking(p_id uuid, p_reason text)
 RETURNS order_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare
  v_req  public.order_requests%rowtype;
  v_user uuid := auth.uid();
  v_line record;
  v_loc  uuid;
begin
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'reopen_reason_required' using errcode = 'P0001';
  end if;

  -- S88: the order is looked up first in the organizations the caller is
  -- an active member of (is_org_member, the rule that reads orders). An
  -- order outside them gets the answer an id that does not exist gets,
  -- with nothing locked; the status and permission checks below come
  -- after this one.
  if not exists (
    select 1
      from public.order_requests o
     where o.id = p_id
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  select * into v_req from public.order_requests where id = p_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  -- *** 0348 grant-aware approval gate — see the migration header. ***
  -- has_org_role is a pure ROLE-RANK lookup; it never reads
  -- user_permission_overrides / role_permission_overrides. has_permission is
  -- the only helper that does, so an admin who grants 'orders:approve' to
  -- staff in the matrix reaches this body. The has_org_role term is RETAINED
  -- so a manager with an explicit granted=false override keeps today's
  -- behaviour and no existing role test changes.
  if not (public.has_permission(v_req.organization_id, 'orders:approve')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Slice E: an approver acts on an order only in a warehouse they may
  -- write to: user_can_access_warehouse 'write', the rule the order update
  -- policy applies (0395) and the app asks first. It gives an owner, admin
  -- or manager of the order's organization every warehouse, staff only an
  -- assigned one, and a viewer none. Decided on the row locked above.
  if not public.user_can_access_warehouse(v_user, v_req.warehouse_id, 'write') then
    raise exception 'forbidden'
      using errcode = '42501',
            hint    = 'warehouse_write',
            detail  = 'This order is in a warehouse you don''t work in, so you can''t change it. Ask a manager.';
  end if;
  -- signed_at is the ONLY correct is-signed predicate (physical signatures
  -- leave signature_data_url NULL). Defence in depth: these statuses are
  -- pre-signature already, but never let a signed order rewind.
  if v_req.signed_at is not null then
    raise exception 'already_signed' using errcode = 'P0001';
  end if;
  if v_req.status not in ('picking_complete', 'packing_slip_generated') then
    raise exception 'invalid_status_transition'
      using errcode = 'P0001', detail = v_req.status;
  end if;

  -- Reverse complete_picking's per-line stock draw. quantity_picked holds the
  -- exact drawn amount (complete_picking sets quantity_picked = v_batch after
  -- adjust_stock(-v_batch)). This writes a visible +movement, the inverse of
  -- the "Order pick" movement.
  --
  -- The units land in the item's Unplaced bucket, NOT the null-location default
  -- (see note (a) at the top): Staging is invisible to the 'placed' draw-down
  -- complete_picking uses, so a Staging reversal makes the order unfinishable.
  for v_line in
    select l.id                as line_id,
           l.item_id           as item_id,
           coalesce(l.quantity_picked, 0) as picked,
           ii.organization_id  as item_org,
           ii.warehouse_id     as item_warehouse
    from public.order_request_lines l
    join public.inventory_items ii on ii.id = l.item_id
    where l.order_request_id = p_id
    order by l.item_id
  loop
    if v_line.picked > 0 then
      v_loc := null;
      if v_line.item_warehouse is not null then
        perform public.ensure_warehouse_placement_locations(v_line.item_warehouse);
        select id into v_loc from public.locations
          where warehouse_id = v_line.item_warehouse
            and kind = 'unplaced'
            and deleted_at is null
          limit 1;
      end if;
      if v_loc is null then
        perform public.ensure_org_placement_locations(v_line.item_org);
        select id into v_loc from public.locations
          where organization_id = v_line.item_org
            and warehouse_id is null
            and kind = 'unplaced'
            and deleted_at is null
          limit 1;
      end if;

      -- Both lookups failed to resolve an Unplaced bucket: refuse instead of
      -- falling through to adjust_stock's null-location default, which would
      -- silently land the reversal in Staging (see note (a) at the top) — the
      -- exact unfinishable-order failure mode this migration exists to prevent.
      if v_loc is null then
        raise exception 'unplaced_location_not_found'
          using errcode = 'P0002', detail = v_line.item_id::text;
      end if;

      perform public.adjust_stock(
        v_line.item_id,
        v_line.picked,
        'transfer',
        v_loc,
        'Reopen picking (order_request ' || p_id::text || ')',
        null
      );
    end if;
  end loop;

  -- S2 (L115): link the movements this call just wrote back to the order,
  -- as cancel_order_request and complete_picking link theirs: this
  -- organization, this transaction's time, a 'transfer' by this caller with
  -- no reference yet, and the reason that names this order. An order leaves
  -- picking_complete once per transaction, so nothing else matches.
  update public.stock_movements
     set reference_type = 'order_request',
         reference_id   = p_id
   where organization_id = v_req.organization_id
     and created_at      = now()
     and movement_type   = 'transfer'
     and user_id         = v_user
     and reference_type is null
     and reason          = 'Reopen picking (order_request ' || p_id::text || ')';

  -- Restore the reservations complete_picking released for THIS picking cycle.
  -- Scoped by picking_completed_at (see note (b) at the top) so a previously
  -- superseded generation of holds — left behind by a backorder resume — is not
  -- resurrected on top of the current one.
  update public.stock_reservations
    set released_at = null
    where order_request_id = p_id
      and released_at is not null
      and (v_req.picking_completed_at is null
           or released_at >= v_req.picking_completed_at);

  -- Rewind to picking_in_progress; preserve quantity_picked + assigned_picker_id;
  -- clear the packing-slip / signature-token cycle (voids the packing slip when
  -- reopening from packing_slip_generated; no-op columns are already NULL when
  -- reopening from picking_complete).
  update public.order_requests
    set status                     = 'picking_in_progress',
        picking_completed_at       = null,
        picking_completed_by       = null,
        packing_slip_generated_at  = null,
        packing_slip_generated_by  = null,
        signature_token            = null,
        signature_token_expires_at = null
    where id = p_id;

  select * into v_req from public.order_requests where id = p_id;
  return v_req;
end;
$function$;

-- resume_fulfillment: md5(prosrc) ce593a9203c41c1a7311b1af27d4cbd3 -> 2358dd33a5230f3719bb9d72c52f01fb.
CREATE OR REPLACE FUNCTION public.resume_fulfillment(p_id uuid)
 RETURNS order_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_req             public.order_requests%rowtype;
  v_user            uuid := auth.uid();
  v_line            record;
  v_active_reserved numeric(14,4);
  v_available       numeric(14,4);
  v_reserve         numeric(14,4);
  v_total_reserved  numeric(14,4) := 0;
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
     where o.id = p_id
       and public.is_org_member(o.organization_id)
  ) then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  select * into v_req from public.order_requests where id = p_id for update;
  if not found then
    raise exception 'order_request_not_found' using errcode = 'P0002';
  end if;
  -- *** 0348 grant-aware approval gate — see the migration header. ***
  -- has_org_role is a pure ROLE-RANK lookup; it never reads
  -- user_permission_overrides / role_permission_overrides. has_permission is
  -- the only helper that does, so an admin who grants 'orders:approve' to
  -- staff in the matrix reaches this body. The has_org_role term is RETAINED
  -- so a manager with an explicit granted=false override keeps today's
  -- behaviour and no existing role test changes.
  if not (public.has_permission(v_req.organization_id, 'orders:approve')) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Slice E: an approver acts on an order only in a warehouse they may
  -- write to: user_can_access_warehouse 'write', the rule the order update
  -- policy applies (0395) and the app asks first. It gives an owner, admin
  -- or manager of the order's organization every warehouse, staff only an
  -- assigned one, and a viewer none. Decided on the row locked above.
  if not public.user_can_access_warehouse(v_user, v_req.warehouse_id, 'write') then
    raise exception 'forbidden'
      using errcode = '42501',
            hint    = 'warehouse_write',
            detail  = 'This order is in a warehouse you don''t work in, so you can''t change it. Ask a manager.';
  end if;
  if v_req.status <> 'backordered' then
    raise exception 'invalid_status_transition'
      using errcode = 'P0001', detail = v_req.status;
  end if;

  for v_line in
    select l.id as line_id, l.item_id, ii.warehouse_id as item_warehouse,
           greatest(coalesce(l.quantity_requested, 0) - coalesce(l.quantity_fulfilled, 0), 0) as owed
    from public.order_request_lines l
    join public.inventory_items ii on ii.id = l.item_id
    where l.order_request_id = p_id
    order by l.item_id
    for update of ii
  loop
    -- Same warehouse guard the approve paths enforce: an item moved to another
    -- warehouse while backordered can't be fulfilled from this order's warehouse.
    if v_line.item_warehouse is distinct from v_req.warehouse_id then
      raise exception 'item_warehouse_mismatch'
        using errcode = 'P0001', detail = v_line.item_id::text;
    end if;

    -- Fresh pick cycle for the next batch.
    update public.order_request_lines set quantity_picked = null where id = v_line.line_id;

    if v_line.owed > 0 then
      select coalesce(sum(quantity), 0) into v_active_reserved
        from public.stock_reservations
        where item_id = v_line.item_id and released_at is null;
      select quantity_on_hand into v_available
        from public.inventory_items where id = v_line.item_id;
      v_available := greatest(0, coalesce(v_available, 0) - v_active_reserved);
      v_reserve := least(v_line.owed, v_available);
      if v_reserve > 0 then
        insert into public.stock_reservations
          (organization_id, item_id, warehouse_id, order_request_id, quantity)
          values (v_req.organization_id, v_line.item_id, v_req.warehouse_id, p_id, v_reserve);
        v_total_reserved := v_total_reserved + v_reserve;
      end if;
    end if;
  end loop;

  if v_total_reserved <= 0 then
    raise exception 'no_fulfillable_stock' using errcode = 'P0001';
  end if;

  -- Re-open the signature cycle AND release the picker claim so the resumed
  -- batch is a fresh, unassigned pick anyone eligible can take. Also clear the
  -- PREVIOUS cycle's completion stamps: this order has nothing picked yet, so
  -- carrying forward "picking completed at <old timestamp>" from the
  -- superseded cycle is stale data, not history.
  update public.order_requests
    set status                     = 'pick_slip_generated',
        pick_slip_generated_at     = now(),
        pick_slip_generated_by     = v_user,
        assigned_picker_id         = null,
        signed_at                  = null,
        signature_token            = null,
        signature_token_expires_at = null,
        signed_by_name             = null,
        signed_by_email            = null,
        signature_data_url         = null,
        completed_at               = null,
        completed_by               = null,
        picking_completed_at       = null,
        picking_completed_by       = null
    where id = p_id;

  select * into v_req from public.order_requests where id = p_id;
  return v_req;
end;
$function$;

-- partial_pick_line: md5(prosrc) b52a9877d54f13fb17ba44dafe5645c9 -> 9e5f2eb13fb654a7629b2abdbe51d131.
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

-- ═══ 2. Grants, as they are today ═════════════════════════════════════════
revoke execute on function public.approve_order_request(uuid) from public, anon;
grant  execute on function public.approve_order_request(uuid) to authenticated, service_role;
revoke execute on function public.approve_partial(uuid) from public, anon;
grant  execute on function public.approve_partial(uuid) to authenticated, service_role;
revoke execute on function public.assign_picking(uuid,uuid) from public, anon;
grant  execute on function public.assign_picking(uuid,uuid) to authenticated, service_role;
revoke execute on function public.cancel_order_request(uuid,text) from public, anon;
grant  execute on function public.cancel_order_request(uuid,text) to authenticated, service_role;
revoke execute on function public.claim_picking(uuid) from public, anon;
grant  execute on function public.claim_picking(uuid) to authenticated, service_role;
revoke execute on function public.close_partial(uuid) from public, anon;
grant  execute on function public.close_partial(uuid) to authenticated, service_role;
revoke execute on function public.complete_picking(uuid) from public, anon;
grant  execute on function public.complete_picking(uuid) to authenticated, service_role;
revoke execute on function public.complete_picking_with_racks(uuid,jsonb) from public, anon;
grant  execute on function public.complete_picking_with_racks(uuid,jsonb) to authenticated, service_role;
revoke execute on function public.confirm_physical_signature(uuid,text) from public, anon;
grant  execute on function public.confirm_physical_signature(uuid,text) to authenticated, service_role;
revoke execute on function public.release_picking(uuid) from public, anon;
grant  execute on function public.release_picking(uuid) to authenticated, service_role;
revoke execute on function public.reopen_picking(uuid,text) from public, anon;
grant  execute on function public.reopen_picking(uuid,text) to authenticated, service_role;
revoke execute on function public.resume_fulfillment(uuid) from public, anon;
grant  execute on function public.resume_fulfillment(uuid) to authenticated, service_role;
revoke execute on function public.partial_pick_line(uuid,numeric) from public, anon;
grant  execute on function public.partial_pick_line(uuid,numeric) to authenticated, service_role;

-- ═══ 3. Post-check ═════════════════════════════════════════════════════════
do $s88_post$
declare
  v_bad text := '';
  v_n   integer;
  r     record;
  e     record;
begin
  for e in
    select * from (values
      ('approve_order_request', 'public.approve_order_request(uuid)',
       '96e1b3bac997a88e9ac7e230d14f43af', 'p_id uuid', 'order_requests', 'search_path=public'),
      ('approve_partial', 'public.approve_partial(uuid)',
       '155e9e7985033b6030248760261a6a9c', 'p_id uuid', 'order_requests', 'search_path=public'),
      ('assign_picking', 'public.assign_picking(uuid,uuid)',
       'd7dd701430f6e6835d9fbe73cff5df45', 'p_order_id uuid, p_user_id uuid', 'order_requests', 'search_path=public'),
      ('cancel_order_request', 'public.cancel_order_request(uuid,text)',
       'bf4aefeecb77b031edfda0414a507be8', 'p_id uuid, p_reason text', 'order_requests', 'search_path=public, extensions'),
      ('claim_picking', 'public.claim_picking(uuid)',
       'e1329412b97a4f9607a1fb74e05fe175', 'p_order_id uuid', 'order_requests', 'search_path=public'),
      ('close_partial', 'public.close_partial(uuid)',
       'f0097da454213eaad6e384b3b0e59e4a', 'p_id uuid', 'order_requests', 'search_path=public'),
      ('complete_picking', 'public.complete_picking(uuid)',
       '5fa9ac1daa95f6d803287baf478c3f79', 'p_order_id uuid', 'order_requests', 'search_path=public, extensions'),
      ('complete_picking_with_racks', 'public.complete_picking_with_racks(uuid,jsonb)',
       'e0c4f78444e5e07789b529574216826f', 'p_order_id uuid, p_racks jsonb', 'order_requests', 'search_path=public, extensions'),
      ('confirm_physical_signature', 'public.confirm_physical_signature(uuid,text)',
       '2954db8b4084e9700afa224bfda85612', 'p_id uuid, p_signer_name text', 'order_requests', 'search_path=public'),
      ('release_picking', 'public.release_picking(uuid)',
       'aff6a6db7c9639469b91695e03e71001', 'p_order_id uuid', 'order_requests', 'search_path=public'),
      ('reopen_picking', 'public.reopen_picking(uuid,text)',
       '83afabedd62b92a87569d1fd31dbdeb6', 'p_id uuid, p_reason text', 'order_requests', 'search_path=public, extensions'),
      ('resume_fulfillment', 'public.resume_fulfillment(uuid)',
       '2358dd33a5230f3719bb9d72c52f01fb', 'p_id uuid', 'order_requests', 'search_path=public'),
      ('partial_pick_line', 'public.partial_pick_line(uuid,numeric)',
       '9e5f2eb13fb654a7629b2abdbe51d131', 'p_line_id uuid, p_qty numeric', 'order_request_lines', 'search_path=public')
    ) t(want_name, want_sig, want_src, want_args, want_res, want_cfg)
  loop
    select count(*) into v_n
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname = e.want_name;
    if v_n <> 1 then
      v_bad := v_bad || format(' %s functions named public.%s;', v_n, e.want_name);
    end if;

    select md5(p.prosrc) as got_src, pg_get_function_identity_arguments(p.oid) as got_args,
           pg_get_function_result(p.oid) as got_res, l.lanname as got_lang, p.prokind::text as got_kind,
           p.prosecdef as got_secdef, p.provolatile::text as got_vol,
           coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
           pg_get_userbyid(p.proowner) as got_owner,
           coalesce((select string_agg(g.v, ',' order by g.v)
                       from (select case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
                                    || ':' || a.privilege_type as v
                               from aclexplode(p.proacl) a) g), '') as got_acl
      into r
      from pg_proc p
      join pg_language l on l.oid = p.prolang
     where p.oid = to_regprocedure(e.want_sig);
    if not found then
      v_bad := v_bad || format(' %s missing;', e.want_sig);
      continue;
    end if;
    if r.got_src <> e.want_src or r.got_args <> e.want_args or r.got_res <> e.want_res
       or r.got_lang <> 'plpgsql' or r.got_kind <> 'f' or not r.got_secdef or r.got_vol <> 'v'
       or r.got_cfg <> e.want_cfg or r.got_owner <> 'postgres' then
      v_bad := v_bad || format(' %s differs (md5 %s, arguments %L, returns %s, language %s, kind %s,'
                               ' definer %s, volatility %s, %s, owner %s);',
                               e.want_sig, r.got_src, r.got_args, r.got_res, r.got_lang, r.got_kind,
                               r.got_secdef, r.got_vol, r.got_cfg, r.got_owner);
    end if;
    if r.got_acl <> 'authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE' then
      v_bad := v_bad || format(' %s grants differ (%s);', e.want_sig, r.got_acl);
    end if;
  end loop;

  if v_bad <> '' then
    raise exception 's88_post:%', v_bad
      using errcode = '55000', hint = 's88_post';
  end if;
end
$s88_post$;
