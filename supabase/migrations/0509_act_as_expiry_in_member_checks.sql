-- 0509_act_as_expiry_in_member_checks.sql
--
-- Three membership lookups that check another member, or the caller, take
-- an expired "act as" seat as an active member no more: they get the expiry
-- term 0505 (S47) gave the access gates, copied exactly. No row of any table
-- changes.
--
-- An act-as seat is a platform admin's temporary owner membership: an
-- organization_members row whose impersonation_expires_at is 45 minutes
-- after it started. Until the sweep deletes an expired row it is still an
-- accepted membership, and 0177 made the expiry a database rule. The
-- 2026-12-04 review of 0505 listed three member checks that still read only
-- accepted_at.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (block $sxp_pre$): the three bodies restated below are the
--    ones this file was written against (md5(prosrc), SECURITY mode,
--    volatility, search_path, result, owner, STRICT, LEAKPROOF, PARALLEL,
--    the EXECUTE list and the comment), organization_members has
--    impersonation_expires_at as timestamptz, and the maintenance guard's
--    trigger calls the guard. Else 55000 (hint sxp_pre) before anything
--    changes. A second run stops here too.
-- 1-3. Three CREATE OR REPLACE FUNCTION statements, each copied byte for
--    byte from the live definition with ONE line added, tagged
--    '-- seat-expiry':
--      and (m.impersonation_expires_at is null or m.impersonation_expires_at > now())
--    Taking the tagged line out gives the live body exactly (pgTAP 0509 R1).
--    1. public.tg_maintenance_requests_guard (0505): the check that a new
--       local owner is an active member of the organization. An expired
--       seat is refused with the existing 42501 'That user is not an active
--       member of this organization.'
--         md5(prosrc) 276cf27bfc1f122b7604a17b4555b357
--                  -> 970dbf00d72b73216000a3af1616bf24
--    2. public.create_rental (0361): the check that a borrower who is a
--       member is an active member. An expired seat is refused with the
--       existing 22023 'borrower_not_member'.
--         md5(prosrc) 3afdf8a0120297a8cad8a8588c5efdc1
--                  -> 64a66c444cd529bc5229f74eab4d7bc6
--    3. public.caller_is_warehouse_scoped (0359): the caller's
--       all_warehouses lookup. An expired seat with all_warehouses set now
--       reads as scoped (true), as a seat without it already did.
--         md5(prosrc) 408da1354814d5dedbdab81e410775d0
--                  -> b816ef6f82911837f747b948b8e02ce3
-- 4. Post-check (block $sxp_post$): the three bodies, headers, EXECUTE
--    lists and comments are this file's; else 55000 (hint sxp_post).
-- Signature, result, volatility, SECURITY mode, SET clause, owner, EXECUTE
-- and comment are unchanged for all three (CREATE OR REPLACE keeps the
-- owner, the grants and the comment; the headers restate the live
-- attributes).
--
-- ── WHO CHANGES ───────────────────────────────────────────────────────────
-- Only a platform admin's act-as seat between its expiry and the sweep that
-- deletes it: it can no longer be named a maintenance request's local owner
-- or a rental's member borrower, and as a caller it no longer counts as an
-- all-warehouses member. Every live member, and every live seat, gets the
-- same answer as before (pgTAP 0509 C1-C6). The app already drops a
-- workspace the moment its seat expires. No new wording.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- None change: the guard keeps EXECUTE for service_role only (a trigger
-- function is never an RPC), create_rental and caller_is_warehouse_scoped
-- keep it for authenticated and service_role.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- The preflight reads catalogs only. caller_is_warehouse_scoped is a SQL
-- body, parsed when created: AccessShareLock on public.organization_members
-- until commit, which conflicts only with ACCESS EXCLUSIVE (no read, write,
-- row lock or autovacuum waits for it). The two plpgsql bodies are checked
-- for syntax only and lock no table. Replacing the guard takes no lock on
-- maintenance_requests (the trigger is not touched). A call already running
-- finishes on the body it started with. Only an ACCESS EXCLUSIVE on
-- organization_members, held or queued, makes the file wait; lock_timeout
-- 900ms then ends it with 55P03 and nothing applied, and the push can simply
-- be run again.
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: three functions restated. No row is written; no table, view,
-- sequence, trigger, policy or grant is created, dropped or changed. The CLI
-- applies the file as one transaction.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- The push raises 55000 (hint sxp_pre: drift or a second run, nothing
-- applied; hint sxp_post) or 55P03 (busy: nothing applied). The functions
-- raise nothing new: the guard and create_rental refuse an expired seat with
-- the words they already use for a non-member. Never 40001 or 40P01.
--
-- ── ROLLBACK ──────────────────────────────────────────────────────────────
-- The owner's call only: rollout kit revert/0509 restores the three 0508
-- bodies.


set local lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
-- The three bodies this file restates are the ones it was written against
-- (body, header, EXECUTE list, comment), the column the term reads is there,
-- and the guard's trigger calls the guard. Anything else is drift, or a
-- second run: 55000 (hint sxp_pre) before anything changes.
do $sxp_pre$
declare
  v_bad text := '';
  r record;
begin
  for r in
    select v.sig, v.want_src, v.want_secdef, v.want_vol, v.want_acl, v.want_cmt, p.oid as poid,
           md5(p.prosrc) as got_src, p.prosecdef as got_secdef, p.provolatile::text as got_vol,
           coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
           (p.prorettype = to_regtype(v.want_ret) and not p.proretset) as got_ret_ok,
           format_type(p.prorettype, null) as got_ret,
           pg_get_userbyid(p.proowner) as got_owner,
           p.proisstrict as got_strict, p.proleakproof as got_leak, p.proparallel::text as got_par,
           (select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text as got_acl,
           coalesce(md5(obj_description(p.oid, 'pg_proc')), '-') as got_cmt
      from (values
        ('public.tg_maintenance_requests_guard()',
         '276cf27bfc1f122b7604a17b4555b357', false, 'v', 'trigger', '{postgres=X/postgres,service_role=X/postgres}', 'acf996a01784eff52b7e957a19f51f26'),
        ('public.create_rental(uuid,uuid,text,text,timestamptz,text,jsonb)',
         '3afdf8a0120297a8cad8a8588c5efdc1', true,  'v', 'uuid', '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}', '39816eacbbd8b1d4d981d912280adffc'),
        ('public.caller_is_warehouse_scoped(uuid)',
         '408da1354814d5dedbdab81e410775d0', true,  's', 'boolean', '{authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres}', '2e4d37322e7ae496d8f8660d4abb1458')
      ) v(sig, want_src, want_secdef, want_vol, want_ret, want_acl, want_cmt)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got_src <> r.want_src or r.got_secdef <> r.want_secdef or r.got_vol <> r.want_vol
          or r.got_cfg <> 'search_path=public' or not r.got_ret_ok or r.got_owner <> 'postgres'
          or r.got_strict or r.got_leak or r.got_par <> 'u' or r.got_acl is distinct from r.want_acl
          or r.got_cmt <> r.want_cmt then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, volatility %s, %s, returns %s, owner %s, strict %s, leakproof %s, parallel %s, grants %s, comment %s);',
                               r.sig, r.got_src, r.got_secdef, r.got_vol, r.got_cfg, r.got_ret, r.got_owner,
                               r.got_strict, r.got_leak, r.got_par, r.got_acl, r.got_cmt);
    end if;
  end loop;
  -- The column the term reads.
  if (select format_type(a.atttypid, a.atttypmod) from pg_attribute a
       where a.attrelid = 'public.organization_members'::regclass
         and a.attname = 'impersonation_expires_at' and not a.attisdropped)
     is distinct from 'timestamp with time zone' then
    v_bad := v_bad || ' organization_members.impersonation_expires_at is missing or not timestamptz;';
  end if;
  -- The trigger that calls the guard.
  if (select count(*) from pg_trigger t
       where t.tgrelid = 'public.maintenance_requests'::regclass
         and t.tgname = 'trg_aa_maintenance_requests_guard'
         and t.tgfoid = to_regprocedure('public.tg_maintenance_requests_guard()')
         and t.tgenabled = 'O') <> 1 then
    v_bad := v_bad || ' trg_aa_maintenance_requests_guard is missing, disabled or calls another function;';
  end if;
  if v_bad <> '' then
    raise exception 'sxp_pre:%', v_bad
      using errcode = '55000', hint = 'sxp_pre';
  end if;
end
$sxp_pre$;


-- ═══ 1. The maintenance guard's local owner check ════════════════════════
-- Restated from 0505_act_as_expiry_in_access_gates.sql; md5(prosrc)
-- 276cf27bfc1f122b7604a17b4555b357 -> 970dbf00d72b73216000a3af1616bf24.
-- The trigger (trg_aa_maintenance_requests_guard) is untouched.
create or replace function public.tg_maintenance_requests_guard()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_manage   boolean;
  v_name     text;
  v_email    text;
  v_resolving  boolean;
  v_cancelling boolean;
  v_archiving  boolean;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.request_number is not null then
      raise exception 'Request numbers are assigned by the database.'
        using errcode = '42501';
    end if;
    if new.status is distinct from 'saved'
       or new.resolved_at is not null or new.resolved_by is not null
       or new.resolved_by_name_snapshot is not null or new.resolution_note is not null
       or new.cancelled_at is not null or new.archived_at is not null
       or new.local_owner_user_id is not null
       or new.outlook_draft_opened_at is not null
       or coalesce(new.outlook_draft_open_count, 0) <> 0
       or new.resolution_email_sent_at is not null or new.draft_reminder_sent_at is not null then
      raise exception 'A new maintenance request starts open and unassigned.'
        using errcode = '42501';
    end if;
    select c.full_name, c.email into v_name, v_email from public.caller_profile_name_email() c;
    new.requester_name_snapshot := coalesce(v_name, v_email, 'Unknown requester');
    new.requester_email_snapshot := v_email;
    -- When it was submitted is the database's to say (the MR-YYYY handle, the
    -- email's "Submitted" line and list order all read it).
    new.created_at := now();
    new.updated_at := now();
    if not (public.charter_in_org(new.charter_id, new.organization_id)
            and public.warehouse_in_org(new.warehouse_id, new.organization_id)
            and public.item_in_org(new.related_item_id, new.organization_id)
            and public.location_in_org(new.related_location_id, new.organization_id)
            and public.order_request_in_org(new.related_order_request_id, new.organization_id)
            and public.rental_in_org(new.related_rental_id, new.organization_id)) then
      raise exception 'A linked record is not part of this organization.'
        using errcode = '42501';
    end if;
    return new;
  end if;

  -- UPDATE ------------------------------------------------------------------
  if new.organization_id is distinct from old.organization_id
     or new.request_number is distinct from old.request_number
     or new.requester_user_id is distinct from old.requester_user_id
     or new.created_at is distinct from old.created_at
     or new.requester_name_snapshot is distinct from old.requester_name_snapshot
     or new.requester_email_snapshot is distinct from old.requester_email_snapshot
     or new.resolution_email_sent_at is distinct from old.resolution_email_sent_at
     or new.draft_reminder_sent_at is distinct from old.draft_reminder_sent_at then
    raise exception 'That part of a maintenance request cannot be changed.'
      using errcode = '42501';
  end if;

  -- Only references this update CHANGES are checked, so a row that predates
  -- the guard can still be resolved, cancelled or archived as it stands.
  if (new.charter_id is distinct from old.charter_id
        and not public.charter_in_org(new.charter_id, new.organization_id))
     or (new.warehouse_id is distinct from old.warehouse_id
        and not public.warehouse_in_org(new.warehouse_id, new.organization_id))
     or (new.related_item_id is distinct from old.related_item_id
        and not public.item_in_org(new.related_item_id, new.organization_id))
     or (new.related_location_id is distinct from old.related_location_id
        and not public.location_in_org(new.related_location_id, new.organization_id))
     or (new.related_order_request_id is distinct from old.related_order_request_id
        and not public.order_request_in_org(new.related_order_request_id, new.organization_id))
     or (new.related_rental_id is distinct from old.related_rental_id
        and not public.rental_in_org(new.related_rental_id, new.organization_id)) then
    raise exception 'A linked record is not part of this organization.'
      using errcode = '42501';
  end if;

  v_manage := public.has_permission(new.organization_id, 'maintenance_requests:manage');

  -- Closed-state stamps are history: set once, never cleared or rewritten.
  if (old.resolved_at is not null
      and (new.resolved_at, new.resolved_by, new.resolved_by_name_snapshot, new.resolution_note)
          is distinct from (old.resolved_at, old.resolved_by, old.resolved_by_name_snapshot, old.resolution_note))
     or (old.cancelled_at is not null and new.cancelled_at is distinct from old.cancelled_at)
     or (old.archived_at is not null and new.archived_at is distinct from old.archived_at) then
    raise exception 'A resolved, cancelled or archived request keeps that record.'
      using errcode = '42501';
  end if;

  v_resolving  := old.resolved_at is null and new.resolved_at is not null;
  v_cancelling := old.cancelled_at is null and new.cancelled_at is not null;
  v_archiving  := old.archived_at is null and new.archived_at is not null;

  if not v_resolving and old.resolved_at is null
     and (new.resolved_by, new.resolved_by_name_snapshot, new.resolution_note)
         is distinct from (old.resolved_by, old.resolved_by_name_snapshot, old.resolution_note) then
    raise exception 'Resolution details are recorded by resolving the request.'
      using errcode = '42501';
  end if;

  if v_resolving then
    if not v_manage then
      raise exception 'Only a maintenance manager can resolve a request.'
        using errcode = '42501';
    end if;
    if old.cancelled_at is not null or old.archived_at is not null or v_cancelling or v_archiving then
      raise exception 'Only an open request can be resolved.'
        using errcode = '42501';
    end if;
    select c.full_name, c.email into v_name, v_email from public.caller_profile_name_email() c;
    new.resolved_at := now();
    new.resolved_by := v_uid;
    new.resolved_by_name_snapshot := left(coalesce(v_name, v_email, 'Unknown'), 200);
  end if;

  if v_cancelling then
    if not (v_manage or coalesce(old.requester_user_id = v_uid, false)) then  -- S47
      raise exception 'Only the requester or a maintenance manager can cancel a request.'
        using errcode = '42501';
    end if;
    if old.resolved_at is not null or old.archived_at is not null or v_resolving or v_archiving then
      raise exception 'Only an open request can be cancelled.'
        using errcode = '42501';
    end if;
    new.cancelled_at := now();
  end if;

  if v_archiving then
    if not v_manage then
      raise exception 'Only a maintenance manager can archive a request.'
        using errcode = '42501';
    end if;
    new.archived_at := now();
  end if;

  if new.local_owner_user_id is distinct from old.local_owner_user_id then
    if not v_manage then
      raise exception 'Only a maintenance manager can assign a local owner.'
        using errcode = '42501';
    end if;
    if new.local_owner_user_id is not null and not exists (
         select 1 from public.organization_members m
          where m.organization_id = new.organization_id
            and m.user_id = new.local_owner_user_id
            and (m.impersonation_expires_at is null or m.impersonation_expires_at > now())  -- seat-expiry
            and m.accepted_at is not null) then
      raise exception 'That user is not an active member of this organization.'
        using errcode = '42501';
    end if;
  end if;

  if new.outlook_draft_opened_at is distinct from old.outlook_draft_opened_at
     and old.outlook_draft_opened_at is not null then
    raise exception 'The first draft-open time is kept.'
      using errcode = '42501';
  end if;
  if new.outlook_draft_open_count is distinct from old.outlook_draft_open_count
     and new.outlook_draft_open_count is distinct from coalesce(old.outlook_draft_open_count, 0) + 1 then
    raise exception 'Draft opens are counted one at a time.'
      using errcode = '42501';
  end if;

  -- Status follows the stamps.
  if new.status is distinct from old.status then
    if not (
         (new.status = 'resolved'     and v_resolving)
      or (new.status = 'cancelled'    and v_cancelling)
      or (new.status = 'archived'     and v_archiving)
      or (new.status = 'draft_opened' and old.status = 'saved')
    ) then
      raise exception 'That status change is not allowed.'
        using errcode = '42501';
    end if;
  elsif v_resolving or v_cancelling or v_archiving then
    raise exception 'That status change is not allowed.'
      using errcode = '42501';
  end if;
  if not (v_manage or coalesce(old.requester_user_id = v_uid, false)) then  -- S47
    raise exception 'Only the requester or a maintenance manager can change a request.'  -- S47
      using errcode = '42501';  -- S47
  end if;  -- S47

  return new;
end;
$$;

-- ═══ 2. create_rental's borrower check ═══════════════════════════════════
-- Restated from 0361_rental_rpcs.sql; md5(prosrc)
-- 3afdf8a0120297a8cad8a8588c5efdc1 -> 64a66c444cd529bc5229f74eab4d7bc6.
create or replace function public.create_rental(
  p_warehouse_id uuid,
  p_borrower_user_id uuid,
  p_borrower_name text,
  p_borrower_email text,
  p_expected_return_at timestamptz,
  p_notes text,
  p_lines jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid       uuid := auth.uid();
  v_org       uuid;
  v_rental    uuid;
  v_item      record;
  v_reserved  numeric;
  v_available numeric;
begin
  if v_uid is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select w.organization_id into v_org from public.warehouses w where w.id = p_warehouse_id;
  if v_org is null or not public.is_org_member(v_org) then
    raise exception 'warehouse_not_found' using errcode = 'P0002';
  end if;
  if not public.module_enabled(v_org, 'rentals')
     or not public.has_permission(v_org, 'rentals:create')
     or not public.user_can_access_warehouse(v_uid, p_warehouse_id, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_borrower_name is null or btrim(p_borrower_name) = '' then
    raise exception 'borrower_required' using errcode = '22023';
  end if;
  if p_borrower_user_id is not null and not exists (
       select 1 from public.organization_members m
        where m.organization_id = v_org and m.user_id = p_borrower_user_id
          and (m.impersonation_expires_at is null or m.impersonation_expires_at > now())  -- seat-expiry
          and m.accepted_at is not null) then
    raise exception 'borrower_not_member' using errcode = '22023';
  end if;
  if p_expected_return_at is null or p_expected_return_at < now() - interval '1 hour' then
    raise exception 'Expected return date must be in the future.'
      using errcode = '22023', hint = 'rental_invalid';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'lines_required' using errcode = '22023';
  end if;
  if exists (
       select 1 from jsonb_array_elements(p_lines) e
        where nullif(e.value ->> 'item_id', '') is null
           or jsonb_typeof(e.value -> 'quantity') <> 'number'
           or (e.value ->> 'quantity')::numeric <= 0
           or (e.value ->> 'quantity')::numeric > 10000) then
    raise exception 'lines_invalid' using errcode = '22023';
  end if;

  -- An item outside the caller's read scope is "not found", exactly as the
  -- old user-client read reported it, before its name or stock is read.
  if exists (
       select 1 from jsonb_array_elements(p_lines) e
        where not exists (select 1 from public.inventory_items it
                           where it.id = (e.value ->> 'item_id')::uuid
                             and it.organization_id = v_org
                             and it.deleted_at is null)
           or not public.caller_can_read_item((e.value ->> 'item_id')::uuid)) then
    raise exception 'One or more items were not found.'
      using errcode = 'P0002', hint = 'rental_invalid';
  end if;

  -- Lock the requested items in a fixed order, then check each one. Two
  -- checkouts of the same item now queue here instead of both passing.
  for v_item in
    select it.id, it.name, it.is_rental, it.warehouse_id, it.quantity_on_hand, req.requested
      from (select (e.value ->> 'item_id')::uuid as item_id,
                   sum((e.value ->> 'quantity')::numeric) as requested
              from jsonb_array_elements(p_lines) e
             group by 1) req
      join public.inventory_items it
        on it.id = req.item_id and it.organization_id = v_org
     order by it.id
       for update of it
  loop
    if not v_item.is_rental then
      raise exception 'One or more items are not rental items.'
        using errcode = '22023', hint = 'rental_invalid';
    end if;
    if v_item.warehouse_id is distinct from p_warehouse_id then
      raise exception 'All items must be in the rental warehouse.'
        using errcode = '22023', hint = 'rental_invalid';
    end if;
    v_reserved := coalesce((
      select sum(r.quantity) from public.stock_reservations r
       where r.item_id = v_item.id and r.organization_id = v_org and r.released_at is null), 0);
    v_available := greatest(0, coalesce(v_item.quantity_on_hand, 0) - v_reserved);
    if v_item.requested > v_available then
      raise exception '%: only % available to rent (% on hand, % already reserved) — % requested.',
        coalesce(v_item.name, 'Item'),
        trim_scale(v_available),
        trim_scale(coalesce(v_item.quantity_on_hand, 0)),
        trim_scale(v_reserved),
        trim_scale(v_item.requested)
        using errcode = '22023', hint = 'rental_invalid';
    end if;
  end loop;

  insert into public.rentals (
    organization_id, warehouse_id, borrower_user_id, borrower_name, borrower_email,
    expected_return_at, notes, created_by, status)
  values (
    v_org, p_warehouse_id, p_borrower_user_id, btrim(p_borrower_name), p_borrower_email,
    p_expected_return_at, p_notes, v_uid, 'out')
  returning id into v_rental;

  insert into public.rental_lines (rental_id, item_id, quantity, notes)
  select v_rental, (e.value ->> 'item_id')::uuid, (e.value ->> 'quantity')::numeric,
         nullif(e.value ->> 'notes', '')
    from jsonb_array_elements(p_lines) with ordinality e(value, ord)
   order by e.ord;

  insert into public.stock_reservations (organization_id, item_id, warehouse_id, quantity, rental_id)
  select v_org, (e.value ->> 'item_id')::uuid, p_warehouse_id, (e.value ->> 'quantity')::numeric, v_rental
    from jsonb_array_elements(p_lines) with ordinality e(value, ord)
   order by e.ord;

  return v_rental;
end;
$$;

-- ═══ 3. caller_is_warehouse_scoped's all-warehouses lookup ═══════════════
-- Restated from 0359_ledger_flag_carriers.sql; md5(prosrc)
-- 408da1354814d5dedbdab81e410775d0 -> b816ef6f82911837f747b948b8e02ce3.
create or replace function public.caller_is_warehouse_scoped(p_org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select not public.has_org_role(p_org_id, 'manager')
     and not coalesce((
       select m.all_warehouses
         from public.organization_members m
        where m.organization_id = p_org_id
          and m.user_id = auth.uid()
          and m.accepted_at is not null
          and (m.impersonation_expires_at is null or m.impersonation_expires_at > now())  -- seat-expiry
        limit 1
     ), false);
$$;

-- ═══ 4. Post-check ═════════════════════════════════════════════════════════
-- Every body, header, EXECUTE list and comment is this file's; else 55000
-- (hint sxp_post) and nothing stays.
do $sxp_post$
declare
  v_txt text;
begin
  select string_agg(p.oid::regprocedure::text || '|' || md5(p.prosrc) || '|' || p.prosecdef::text || '|'
                    || p.provolatile::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '') || '|'
                    || pg_get_userbyid(p.proowner) || '|'
                    || coalesce((select array_agg(a::text order by a::text) from unnest(p.proacl) a)::text, '-') || '|'
                    || coalesce(md5(obj_description(p.oid, 'pg_proc')), '-'),
                    E'\n' order by p.oid::regprocedure::text)
    into v_txt
    from pg_proc p
   where p.oid in (to_regprocedure('public.tg_maintenance_requests_guard()'),
                   to_regprocedure('public.create_rental(uuid,uuid,text,text,timestamptz,text,jsonb)'),
                   to_regprocedure('public.caller_is_warehouse_scoped(uuid)'));
  if md5(coalesce(v_txt, '')) is distinct from 'fdb5a9ee69150bf2abecfdb0a9b76ea4' then
    raise exception 'sxp_post: the functions are not this file''s (%)', coalesce(v_txt, 'none')
      using errcode = '55000', hint = 'sxp_post';
  end if;
end
$sxp_post$;
