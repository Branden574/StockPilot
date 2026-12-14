-- 0613_order_and_return_actions_need_the_authenticator_code.sql
--
-- Approving an order (approve_order_request), approving it in part
-- (approve_partial), completing its picking (complete_picking, and
-- complete_picking_with_racks when racks are chosen), approving,
-- receiving and creating a return (approve_return, receive_return,
-- create_return_request) and applying a stock level change
-- (apply_level_delta) are refused for a session that has not met its
-- account's sign-in factors: 42501 with the hint aal2_required and the message
-- 'Enter your authenticator code to continue.', the pair the web's step-up
-- prompt and the phone's code screen already act on.
--
-- NUMBER. The number may change at stacking. No function body, comment or
-- preflight carries it; the pgTAP file finds the statements the CLI recorded
-- by this migration's name (order_and_return_actions_need_the_authenticator_code).
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. A catalog preflight stops with 55000 (hint authenticator_code_preflight),
--      naming what differs, before anything changes, unless each of the eight
--      functions is the body the previous migration left (md5 pinned below),
--      has one overload only and the same posture (PL/pgSQL, SECURITY DEFINER,
--      volatile, its search_path and settings, owner postgres, its EXECUTE
--      list, its comment), and unless the helper gate.session_meets_mfa() is
--      the 0571 body with EXECUTE for authenticated only. A second run stops
--      here: the bodies are no longer the pinned ones.
--   0b. A lock prelude takes ACCESS SHARE on public.order_requests, NOWAIT,
--      retrying up to 40 times (see LOCKS).
--   1. Each function is restated from its latest body with one block added as
--      the first statement and nothing else changed:
--          if not gate.session_meets_mfa() then
--            raise exception 'Enter your authenticator code to continue.'
--              using errcode = '42501', hint = 'aal2_required';
--          end if;
--      The helper answers true when the request carries no account (the
--      service role, a cron job, a trigger fired by a service write), when the
--      token's aal claim is aal2, and when the account has no verified factor;
--      so those calls reach the function's own first check exactly as before.
--      The signature, language, SECURITY DEFINER, settings, owner, comment
--      and every later line are unchanged (CREATE OR REPLACE keeps the owner
--      and the comment); the grants are restated below as they are.
--   2. The grants of each function are restated explicitly as they stand: no
--      EXECUTE for PUBLIC or anon; EXECUTE for the roles it has today.
--   3. A post-check stops with 55000 (hint authenticator_code_postcheck),
--      rolling the file back, unless each body is the pinned new body, is the
--      old body exactly once the added block is taken out, starts with the
--      block as its first statement, and carries the same posture, ACL and
--      comment as before.
--   4. reset lock_timeout, so the bound does not carry to a later file.
--
-- WHO CHANGES: a session that has a verified authenticator factor and has not
-- entered its code (an aal1 token) is refused for these eight calls. Every
-- other call is unchanged: a session at aal2, an account with no verified
-- factor, and a call with no account on the request.
--
-- INSIDE THE DATABASE: approve_return reaches approve_partial through the
-- replacement helper, and ledger.post_cycle_count calls apply_level_delta;
-- both run in the caller's request, so a session that owes its code is
-- refused at the first of the calls, before anything changes. A trigger or a
-- job that writes with no account on the request is not refused.
--
-- DATA SAFETY: no row changes. The file writes catalog rows only.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- One table, ACCESS SHARE, for a few milliseconds: public.order_requests.
-- Four of the eight bodies (approve_order_request, approve_partial,
-- complete_picking, complete_picking_with_racks) declare a variable as public.order_requests%rowtype, and
-- CREATE OR REPLACE of a PL/pgSQL function reads that table's row type when
-- it checks the body. ACCESS SHARE conflicts only with a schema change on the
-- table (ACCESS EXCLUSIVE); order reads and writes do not wait for it. The
-- other bodies read no table when they are checked. The preflight and the
-- post-check read catalogs only. So the prelude below takes that one lock,
-- NOWAIT, retrying up to 40 times with a 50 to 150 ms pause that holds
-- nothing (the 0514 pattern), before the first CREATE OR REPLACE, and no later
-- statement takes a new table lock: the file never waits while holding one,
-- so it cannot deadlock. After the 40th busy attempt the 55P03 is raised as it
-- is and nothing is applied. No role, schema or function lock is held to
-- commit. A call already running finishes on the text it started with.
-- Another open transaction that has changed one of the eight functions and
-- not committed holds its catalog row: the replace of that function waits for
-- it and, at lock_timeout (900ms), ends with 55P03 with nothing applied.
-- scripts/db-concurrency/0613_migration_lock_footprint.sh checks each of
-- these.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 (drift or a second run: nothing applied) or 55P03
-- (busy: nothing applied). Never 40001 or 40P01 (PostgREST retries those
-- forever, 0367). The new refusal is 42501 with the hint aal2_required.

set lock_timeout = '900ms';

-- ═══ 0. Preflight: catalogs only, nothing applied on drift ═══════════════════
do $code_pre$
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
        ('public.approve_order_request(uuid)',
         '96e1b3bac997a88e9ac7e230d14f43af|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|2d99a26967214db61d278756ae5f8032'),
        ('public.approve_partial(uuid)',
         '155e9e7985033b6030248760261a6a9c|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|4ab28cebd41c41d75b5e27b63209ddf7'),
        ('public.approve_return(uuid,integer,jsonb,boolean)',
         'edf25c49264c74d8597fa87d6260112b|true|v|search_path=public, pg_temp;lock_timeout=5s|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres}|0af8176a73d3c65a673d3f97897b02ec'),
        ('public.receive_return(uuid)',
         'c44f3942d4ae1028ed86e6ad305866d0|true|v|search_path=public, pg_temp;lock_timeout=5s|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres}|818f96bf6505a07752aeec5cb401ec1d'),
        ('public.create_return_request(uuid,jsonb,uuid)',
         '36596e93f472b0f831a6a43bb316a294|true|v|search_path=public, pg_temp;lock_timeout=5s|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres}|c5d40b35e03c4eb5f014d02d031fcafa'),
        ('public.complete_picking(uuid)',
         '5fa9ac1daa95f6d803287baf478c3f79|true|v|search_path=public, extensions|plpgsql|postgres|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|0ce6e221c2dd6e0550c3977b1d1275de'),
        ('public.apply_level_delta(uuid,numeric,text)',
         '7fcd9e854bc09f27ce0b09dbbd05d852|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|627ae82e5211f10ca9e5ede9723cdfe8'),
        ('public.complete_picking_with_racks(uuid,jsonb)',
         'e0c4f78444e5e07789b529574216826f|true|v|search_path=public, extensions|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|24d94847e7984ffb7095920886c720f0')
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
         and p.proname in ('approve_order_request', 'approve_partial', 'approve_return', 'receive_return', 'create_return_request', 'complete_picking', 'complete_picking_with_racks', 'apply_level_delta')) <> 8 then
    v_bad := v_bad || ' one of the eight functions has another overload;';
  end if;

  -- The helper the new first statement calls: the 0571 body and ACL, callable
  -- by the owner of the eight functions (they run as it).
  if to_regprocedure('gate.session_meets_mfa()') is null then
    v_bad := v_bad || ' gate.session_meets_mfa() missing;';
  else
    if (select md5(p.prosrc) || '|' || p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '')
               || '|' || pg_get_userbyid(p.proowner) || '|' || coalesce(p.proacl::text, '')
          from pg_proc p where p.oid = to_regprocedure('gate.session_meets_mfa()'))
       <> '85bf4ab1b6a710b1bb8a5595bb0ffff7|true|search_path=""|postgres|{postgres=X/postgres,authenticated=X/postgres}' then
      v_bad := v_bad || ' gate.session_meets_mfa() is not the 0571 helper;';
    end if;
    if not has_schema_privilege('postgres', 'gate', 'USAGE') then
      v_bad := v_bad || ' postgres may not use schema gate;';
    end if;
  end if;

  if v_bad <> '' then
    raise exception 'authenticator_code_preflight:%', v_bad
      using errcode = '55000', hint = 'authenticator_code_preflight';
  end if;
end
$code_pre$;

-- ═══ 0b. Lock prelude: ACCESS SHARE on public.order_requests, NOWAIT, retried ═
-- A busy table fails the attempt at once; the rollback of the attempt releases
-- what it took and the next attempt starts after 50 to 150 ms holding no
-- table lock. After the 40th busy attempt the 55P03 is raised as it is.
do $lock_actions$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.order_requests in access share mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock_actions$;

-- ═══ 1. approve_order_request: 0499's body, the block first ═══════════════
-- md5(prosrc) 96e1b3bac997a88e9ac7e230d14f43af -> 44afdfe7c3952a7eea4a9bf39a90a203.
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

revoke all on function public.approve_order_request(uuid) from public, anon;
grant execute on function public.approve_order_request(uuid) to service_role, authenticated;

-- ═══ 2. approve_partial: 0499's body, the block first ═════════════════════
-- md5(prosrc) 155e9e7985033b6030248760261a6a9c -> e83771e70fc3a8448f3f7a541c60eb83.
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

revoke all on function public.approve_partial(uuid) from public, anon;
grant execute on function public.approve_partial(uuid) to service_role, authenticated;

-- ═══ 3. approve_return: 0394's body, the block first ══════════════════════
-- md5(prosrc) edf25c49264c74d8597fa87d6260112b -> d3f28b100754c129381f0fa0a783ac91.
CREATE OR REPLACE FUNCTION public.approve_return(p_return_id uuid, p_expected_revision integer, p_decision jsonb, p_receive_now boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
declare
  c_scope   constant text := 'return_approval';
  v_user    uuid := auth.uid();
  v_org     uuid;
  v_wh      uuid;
  v_status  text;
  v_rev     integer;
  v_canon   jsonb;
  v_hash    text;
  v_key     text;
  v_key_id  uuid;
  v_prev    record;
  v_repl    jsonb;
  v_exch    jsonb := '[]'::jsonb;
  v_chan    text := case when coalesce(p_receive_now, false) then 'counter' else 'staff' end;
begin
  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501', hint = 'unauthenticated';
  end if;

  select r.organization_id, o.warehouse_id into v_org, v_wh
    from public.returns r join public.order_requests o on o.id = r.order_request_id
   where r.id = p_return_id;
  if v_org is null or not public.is_org_member(v_org) then
    raise exception 'return_not_found' using errcode = 'P0002', hint = 'return_not_found';
  end if;
  if not public.module_enabled(v_org, 'returns') then
    raise exception 'module_disabled' using errcode = 'P0001', hint = 'module_disabled';
  end if;
  if not public.has_permission(v_org, 'returns:manage') then
    raise exception 'returns_manage' using errcode = '42501', hint = 'returns_manage';
  end if;
  if not public.user_can_access_inventory(v_user, v_wh, null, 'write') then
    raise exception 'warehouse_write' using errcode = '42501', hint = 'warehouse_write';
  end if;
  if p_decision is null or jsonb_typeof(p_decision) <> 'object'
     or (coalesce(p_decision->'exchange', 'null'::jsonb) <> 'null'::jsonb
         and jsonb_typeof(p_decision->'exchange') <> 'array') then
    raise exception 'return_invalid' using errcode = '22023', hint = 'return_invalid', detail = 'decision';
  end if;
  if jsonb_typeof(p_decision->'exchange') = 'array' then
    v_exch := p_decision->'exchange';
  end if;
  -- An exchange approved or added touches a replacement order: the orders
  -- module and orders:approve (security slice D's precedence), checked here
  -- so the refusal is clean before any row is locked.
  if exists (select 1 from jsonb_array_elements(v_exch) as x where x->>'action' in ('approve', 'add')) then
    if not public.module_enabled(v_org, 'orders') then
      raise exception 'module_disabled' using errcode = 'P0001', hint = 'module_disabled';
    end if;
    if not public.has_permission(v_org, 'orders:approve') then
      raise exception 'orders_approve' using errcode = '42501', hint = 'orders_approve';
    end if;
  end if;
  if p_expected_revision is null then
    raise exception 'return_invalid' using errcode = '22023', hint = 'return_invalid', detail = 'expectedRevision';
  end if;

  select r.status into v_status from public.returns r where r.id = p_return_id for update;

  -- Idempotency: one key per (RMA, revision); the hash is the decision.
  select jsonb_build_object(
           'lines', coalesce((select jsonb_agg(jsonb_build_object(
                                       'returnLineId', lower(x->>'returnLineId'),
                                       'disposition', x->'disposition',
                                       'target', coalesce(x->'restock'->'target', 'null'::jsonb),
                                       'locationId', coalesce(x->'restock'->'locationId', 'null'::jsonb))
                                     order by lower(x->>'returnLineId'))
                                from jsonb_array_elements(case when jsonb_typeof(p_decision->'lines') = 'array'
                                                              then p_decision->'lines' else '[]'::jsonb end) as x), '[]'::jsonb),
           'exchange', coalesce((select jsonb_agg(x order by coalesce(x->>'exchangeLineId', x->>'returnLineId', ''), x::text)
                                   from jsonb_array_elements(v_exch) as x), '[]'::jsonb),
           'replacement', coalesce(p_decision->'replacement', 'null'::jsonb),
           'receiveNow', coalesce(p_receive_now, false))
    into v_canon;
  v_hash := md5(c_scope || ':v1|' || v_canon::text);
  v_key := p_return_id::text || ':' || p_expected_revision::text;

  insert into public.idempotency_keys as k (organization_id, scope, key, request_hash, status, resource_type, resource_id)
  values (v_org, c_scope, v_key, v_hash, 'in_progress', 'return', p_return_id)
  on conflict (organization_id, scope, key) do nothing
  returning k.id into v_key_id;

  -- A key row this function did not complete is not trusted (desk check
  -- F11). Every approval it completes appends the approved decision at the
  -- next revision in the same transaction, and it holds the RMA row lock, so
  -- no approval of this RMA is in flight now: a key row with no such
  -- decision was written by someone else (idempotency_keys is writable by
  -- managers through the API) and would wedge this approval (return_changed)
  -- or fake its replay. Take it over and approve normally. return_decisions
  -- has no API write path, so the decision cannot be planted.
  if v_key_id is null
     and not exists (select 1 from public.return_decisions d
                      where d.return_id = p_return_id and d.kind = 'approved'
                        and d.revision = p_expected_revision + 1) then
    update public.idempotency_keys k
       set request_hash = v_hash, status = 'in_progress', response = null,
           resource_type = 'return', resource_id = p_return_id, updated_at = now()
     where k.organization_id = v_org and k.scope = c_scope and k.key = v_key
    returning k.id into v_key_id;
  end if;

  if v_key_id is null then
    select k.request_hash, k.status, k.response into v_prev
      from public.idempotency_keys k
     where k.organization_id = v_org and k.scope = c_scope and k.key = v_key;
    if not found or v_prev.request_hash is distinct from v_hash or v_prev.status is distinct from 'completed' then
      raise exception 'return_changed' using errcode = 'P0001', hint = 'return_changed';
    end if;
    -- The answer comes from what this function wrote, never from the stored
    -- response (a manager may edit it through the API; review fix): the
    -- approved decision at the next revision exists (checked above, under
    -- the RMA lock), and the replacement is read by the exchange hook.
    return jsonb_build_object('changed', false, 'replay', true, 'returnId', p_return_id,
                              'revision', p_expected_revision + 1,
                              'status', v_status,
                              'replacement', coalesce(public._return_exchange_replay(p_return_id, p_expected_revision + 1), 'null'::jsonb));
  end if;

  if v_status <> 'requested' then
    raise exception 'invalid_status_transition' using errcode = 'P0001', hint = 'invalid_status_transition',
      detail = v_status;
  end if;
  select coalesce(max(d.revision), 0) into v_rev
    from public.return_decisions d
   where d.return_id = p_return_id
     and d.kind in ('approved', 'replacement_changed', 'replacement_cancelled', 'cancelled');
  if v_rev <> p_expected_revision then
    raise exception 'return_changed' using errcode = 'P0001', hint = 'return_changed', detail = v_rev::text;
  end if;

  -- Every line has its decision (no silent default); targets are validated
  -- against the resolver now. Approval moves no stock.
  perform public._return_plan_lines(p_return_id, v_org,
                                    case when jsonb_typeof(p_decision->'lines') = 'array'
                                         then p_decision->'lines' else null end,
                                    v_user, v_chan, true, true);

  v_repl := public._return_exchange_approve(p_return_id, p_decision, v_user, p_expected_revision);

  update public.returns
     set status = 'approved', approved_by = v_user, approved_at = now()
   where id = p_return_id;
  insert into public.return_decisions (organization_id, return_id, kind, channel, revision, actor_user_id, actor_kind)
  values (v_org, p_return_id, 'approved', v_chan, p_expected_revision + 1, v_user, 'staff');

  if coalesce(p_receive_now, false) then
    -- The counter (G1): approve and receive in one transaction. The switch is
    -- off by default on every screen.
    update public.returns
       set status = 'received', received_by = v_user, received_at = now()
     where id = p_return_id;
    insert into public.return_decisions (organization_id, return_id, kind, channel, actor_user_id, actor_kind)
    values (v_org, p_return_id, 'received', 'counter', v_user, 'staff');
  end if;

  update public.idempotency_keys
     set status = 'completed',
         response = jsonb_build_object('returnId', p_return_id, 'revision', p_expected_revision + 1,
                                       'replacement', coalesce(v_repl, 'null'::jsonb)),
         updated_at = now()
   where id = v_key_id;

  return jsonb_build_object('changed', true, 'replay', false, 'returnId', p_return_id,
                            'revision', p_expected_revision + 1,
                            'status', case when coalesce(p_receive_now, false) then 'received' else 'approved' end,
                            'replacement', coalesce(v_repl, 'null'::jsonb));
end;
$function$;

revoke all on function public.approve_return(uuid, integer, jsonb, boolean) from public, anon;
grant execute on function public.approve_return(uuid, integer, jsonb, boolean) to authenticated;

-- ═══ 4. receive_return: 0394's body, the block first ══════════════════════
-- md5(prosrc) c44f3942d4ae1028ed86e6ad305866d0 -> 02a0e576963fc41002094396eefff051.
CREATE OR REPLACE FUNCTION public.receive_return(p_return_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
declare
  v_user uuid := auth.uid();
  v_org  uuid;
  v_wh   uuid;
  v_row  record;
begin
  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501', hint = 'unauthenticated';
  end if;
  select r.organization_id, o.warehouse_id into v_org, v_wh
    from public.returns r join public.order_requests o on o.id = r.order_request_id
   where r.id = p_return_id;
  if v_org is null or not public.is_org_member(v_org) then
    raise exception 'return_not_found' using errcode = 'P0002', hint = 'return_not_found';
  end if;
  if not public.module_enabled(v_org, 'returns') then
    raise exception 'module_disabled' using errcode = 'P0001', hint = 'module_disabled';
  end if;
  if not public.has_permission(v_org, 'returns:manage') then
    raise exception 'returns_manage' using errcode = '42501', hint = 'returns_manage';
  end if;
  if not public.user_can_access_inventory(v_user, v_wh, null, 'write') then
    raise exception 'warehouse_write' using errcode = '42501', hint = 'warehouse_write';
  end if;

  select r.status, r.received_by, r.received_at into v_row
    from public.returns r where r.id = p_return_id for update;
  if v_row.status in ('received', 'closed') then
    return jsonb_build_object('changed', false, 'status', v_row.status,
                              'receivedBy', v_row.received_by, 'receivedAt', v_row.received_at);
  end if;
  if v_row.status <> 'approved' then
    raise exception 'invalid_status_transition' using errcode = 'P0001', hint = 'invalid_status_transition',
      detail = v_row.status;
  end if;

  update public.returns
     set status = 'received', received_by = v_user, received_at = now()
   where id = p_return_id;
  insert into public.return_decisions (organization_id, return_id, kind, channel, actor_user_id, actor_kind)
  values (v_org, p_return_id, 'received', 'staff', v_user, 'staff');

  return jsonb_build_object('changed', true, 'status', 'received', 'receivedBy', v_user, 'receivedAt', now());
end;
$function$;

revoke all on function public.receive_return(uuid) from public, anon;
grant execute on function public.receive_return(uuid) to authenticated;

-- ═══ 5. create_return_request: 0394's body, the block first ═══════════════
-- md5(prosrc) 36596e93f472b0f831a6a43bb316a294 -> 53174e1cc9d2afcc76c7f15e1d89adfb.
CREATE OR REPLACE FUNCTION public.create_return_request(p_order_id uuid, p_request jsonb, p_key uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET lock_timeout TO '5s'
AS $function$
declare
  c_scope  constant text := 'return_create';
  c_uuid   constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_user   uuid := auth.uid();
  v_org    uuid;
  v_wh     uuid;
  v_canon  jsonb;
  v_hash   text;
  v_key    text;
  v_key_id uuid;
  v_prev   record;
  v_core   jsonb;
  v_status text;
  v_number text;
  v_chan   text;
begin
  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
  if v_user is null then
    raise exception 'unauthenticated' using errcode = '42501', hint = 'unauthenticated';
  end if;

  select o.organization_id, o.warehouse_id into v_org, v_wh
    from public.order_requests o where o.id = p_order_id;
  if v_org is null or not public.is_org_member(v_org) then
    raise exception 'order_not_found' using errcode = 'P0002', hint = 'order_not_found';
  end if;
  if not public.module_enabled(v_org, 'returns') then
    raise exception 'module_disabled' using errcode = 'P0001', hint = 'module_disabled';
  end if;
  if not public.has_permission(v_org, 'returns:manage') then
    raise exception 'returns_manage' using errcode = '42501', hint = 'returns_manage';
  end if;
  if not public.user_can_access_inventory(v_user, v_wh, null, 'write') then
    raise exception 'warehouse_write' using errcode = '42501', hint = 'warehouse_write';
  end if;
  if p_key is null then
    raise exception 'idempotency_key_required' using errcode = '22023', hint = 'idempotency_key_required';
  end if;

  v_canon := public._return_normalize_request(p_request, 'staff');
  v_chan := case when (v_canon->>'itemIsHere')::boolean then 'counter' else 'staff' end;
  v_hash := md5(c_scope || ':v1|' || p_order_id::text || '|' || v_canon::text);
  v_key := v_user::text || ':' || p_key::text;

  insert into public.idempotency_keys as k (organization_id, scope, key, request_hash, status, resource_type)
  values (v_org, c_scope, v_key, v_hash, 'in_progress', 'return')
  on conflict (organization_id, scope, key) do nothing
  returning k.id into v_key_id;

  if v_key_id is null then
    select k.request_hash, k.status, k.response into v_prev
      from public.idempotency_keys k
     where k.organization_id = v_org and k.scope = c_scope and k.key = v_key;
    if not found or v_prev.request_hash is distinct from v_hash or v_prev.status is distinct from 'completed'
       or jsonb_typeof(v_prev.response->'returnId') is distinct from 'string'
       or (v_prev.response->>'returnId') !~ c_uuid then
      raise exception 'idempotency_conflict' using errcode = 'P0001', hint = 'idempotency_conflict';
    end if;
    -- The stored answer must name an RMA of this organization and this order
    -- (desk check F11): idempotency_keys is writable by managers through the
    -- API, so a row this function did not write could name any RMA. Anything
    -- else is a conflict, never a replay.
    -- And it must be the caller's own staff RMA (review fix): a manager could
    -- plant a row under another member's key naming the manager's RMA on the
    -- same order. The created decision this function writes names the actor.
    select r.status, r.return_number into v_status, v_number
      from public.returns r
     where r.id = (v_prev.response->>'returnId')::uuid
       and r.organization_id = v_org
       and r.order_request_id = p_order_id
       and r.source = 'internal'
       and r.requested_by = v_user
       and exists (select 1 from public.return_decisions d
                    where d.return_id = r.id and d.kind = 'created' and d.actor_user_id = v_user);
    if not found then
      raise exception 'idempotency_conflict' using errcode = 'P0001', hint = 'idempotency_conflict';
    end if;
    return jsonb_build_object('changed', false, 'replay', true,
                              'returnId', v_prev.response->>'returnId', 'returnNumber', v_number,
                              'status', v_status, 'channel', v_chan);
  end if;

  v_core := public._return_create_core(
    v_org, p_order_id, v_canon, 'internal', v_user, null, null, v_chan, 'staff', v_user,
    jsonb_build_object('kind', 'staff', 'userId', v_user, 'channel', v_chan));

  update public.idempotency_keys
     set status = 'completed', resource_id = (v_core->>'returnId')::uuid,
         response = jsonb_build_object('returnId', v_core->>'returnId'), updated_at = now()
   where id = v_key_id;

  return jsonb_build_object('changed', true, 'replay', false,
                            'returnId', v_core->>'returnId', 'returnNumber', v_core->>'returnNumber',
                            'status', 'requested', 'channel', v_chan);
end;
$function$;

revoke all on function public.create_return_request(uuid, jsonb, uuid) from public, anon;
grant execute on function public.create_return_request(uuid, jsonb, uuid) to authenticated;

-- ═══ 6. complete_picking: 0499's body, the block first ════════════════════
-- md5(prosrc) 5fa9ac1daa95f6d803287baf478c3f79 -> 3f70b04d8f684de1c162f7db2caf4ec3.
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

-- ═══ 7. apply_level_delta: 0373's body, the block first ═══════════════════
-- md5(prosrc) 7fcd9e854bc09f27ce0b09dbbd05d852 -> 0619a26c2255c3ccf69bcab3162e9364.
CREATE OR REPLACE FUNCTION public.apply_level_delta(p_item_id uuid, p_qty numeric, p_mode text DEFAULT 'placed'::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_org uuid;
begin
  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
  if p_qty = 0 or p_qty is null then return; end if;
  select organization_id into v_org
    from public.inventory_items where id = p_item_id;

  -- The 0331/0359 gate, verbatim in effect: a signed-in caller must be staff+
  -- of the org that OWNS the item, and inside a ledger RPC. It runs before the
  -- not-found return (no existence probing).
  if auth.uid() is not null then
    if v_org is null or not public.has_org_role(v_org, 'staff') then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    if not ledger.active() then
      raise exception 'ledger_only' using errcode = '42501';
    end if;
  end if;
  if v_org is null then return; end if;

  -- Since 0373: record = false moves holdings exactly as before and returns
  -- no draw. The only caller left is ledger.post_cycle_count (INV-37).
  perform ledger.apply_level_delta_for(p_item_id, p_qty, p_mode, false, null);
end;
$function$;

revoke all on function public.apply_level_delta(uuid, numeric, text) from public, anon;
grant execute on function public.apply_level_delta(uuid, numeric, text) to authenticated, service_role;

-- ═══ 8. complete_picking_with_racks: 0499's body, the block first ════════
-- md5(prosrc) e0c4f78444e5e07789b529574216826f -> e451f778cfba5b929daec7e59dd92488.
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

-- ═══ 9. Post-check: nothing kept unless exactly the intended change is there ═
do $code_post$
declare
  v_bad   text := '';
  v_block constant text := E'  if not gate.session_meets_mfa() then\n'
                           || E'    raise exception ''Enter your authenticator code to continue.''\n'
                           || E'      using errcode = ''42501'', hint = ''aal2_required'';\n'
                           || E'  end if;\n';
  r       record;
  v_src   text;
  v_at    int;
begin
  for r in
    select v.sig, v.old_md5, v.new_md5, v.want, p.oid as poid, p.prosrc,
           md5(p.prosrc) || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|'
             || coalesce(array_to_string(p.proconfig, ';'), '') || '|' || l.lanname || '|'
             || pg_get_userbyid(p.proowner) || '|' || coalesce(p.proacl::text, '') || '|'
             || coalesce(md5(obj_description(p.oid, 'pg_proc')), '') as got
      from (values
        ('public.approve_order_request(uuid)',
         '96e1b3bac997a88e9ac7e230d14f43af', '44afdfe7c3952a7eea4a9bf39a90a203', '44afdfe7c3952a7eea4a9bf39a90a203|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|2d99a26967214db61d278756ae5f8032'),
        ('public.approve_partial(uuid)',
         '155e9e7985033b6030248760261a6a9c', 'e83771e70fc3a8448f3f7a541c60eb83', 'e83771e70fc3a8448f3f7a541c60eb83|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|4ab28cebd41c41d75b5e27b63209ddf7'),
        ('public.approve_return(uuid,integer,jsonb,boolean)',
         'edf25c49264c74d8597fa87d6260112b', 'd3f28b100754c129381f0fa0a783ac91', 'd3f28b100754c129381f0fa0a783ac91|true|v|search_path=public, pg_temp;lock_timeout=5s|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres}|0af8176a73d3c65a673d3f97897b02ec'),
        ('public.receive_return(uuid)',
         'c44f3942d4ae1028ed86e6ad305866d0', '02a0e576963fc41002094396eefff051', '02a0e576963fc41002094396eefff051|true|v|search_path=public, pg_temp;lock_timeout=5s|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres}|818f96bf6505a07752aeec5cb401ec1d'),
        ('public.create_return_request(uuid,jsonb,uuid)',
         '36596e93f472b0f831a6a43bb316a294', '53174e1cc9d2afcc76c7f15e1d89adfb', '53174e1cc9d2afcc76c7f15e1d89adfb|true|v|search_path=public, pg_temp;lock_timeout=5s|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres}|c5d40b35e03c4eb5f014d02d031fcafa'),
        ('public.complete_picking(uuid)',
         '5fa9ac1daa95f6d803287baf478c3f79', '3f70b04d8f684de1c162f7db2caf4ec3', '3f70b04d8f684de1c162f7db2caf4ec3|true|v|search_path=public, extensions|plpgsql|postgres|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|0ce6e221c2dd6e0550c3977b1d1275de'),
        ('public.apply_level_delta(uuid,numeric,text)',
         '7fcd9e854bc09f27ce0b09dbbd05d852', '0619a26c2255c3ccf69bcab3162e9364', '0619a26c2255c3ccf69bcab3162e9364|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|627ae82e5211f10ca9e5ede9723cdfe8'),
        ('public.complete_picking_with_racks(uuid,jsonb)',
         'e0c4f78444e5e07789b529574216826f', 'e451f778cfba5b929daec7e59dd92488', 'e451f778cfba5b929daec7e59dd92488|true|v|search_path=public, extensions|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|24d94847e7984ffb7095920886c720f0')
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
    v_at  := position(E'\nbegin\n' in v_src);
    if v_at = 0 or substr(v_src, v_at + 7, length(v_block)) <> v_block then
      v_bad := v_bad || format(' %s does not start with the check;', r.sig);
    end if;
    if (length(v_src) - length(replace(v_src, v_block, ''))) <> length(v_block)
       or md5(replace(v_src, v_block, '')) <> r.old_md5 then
      v_bad := v_bad || format(' %s differs from its old body by more than the check;', r.sig);
    end if;
  end loop;

  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace
         and p.proname in ('approve_order_request', 'approve_partial', 'approve_return', 'receive_return', 'create_return_request', 'complete_picking', 'complete_picking_with_racks', 'apply_level_delta')) <> 8 then
    v_bad := v_bad || ' one of the eight functions has another overload;';
  end if;

  if v_bad <> '' then
    raise exception 'authenticator_code_postcheck:%', v_bad
      using errcode = '55000', hint = 'authenticator_code_postcheck';
  end if;
end
$code_post$;

-- The 900 ms bound applies to this file only.
reset lock_timeout;
