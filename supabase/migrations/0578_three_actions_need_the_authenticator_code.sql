-- 0578_three_actions_need_the_authenticator_code.sql
--
-- Approving a PO import (approve_po_import_commit), checking out a rental
-- (create_rental) and replacing a member's category access
-- (set_user_category_access) are refused for a session that has not met its
-- account's sign-in factors: 42501 with the hint aal2_required and the message
-- 'Enter your authenticator code to continue.', the pair the web's step-up
-- prompt and the phone's code screen already act on.
--
-- NUMBER. The number may change at stacking. No function body, comment or
-- preflight carries it; the pgTAP file finds the statements the CLI recorded
-- by this migration's name (three_actions_need_the_authenticator_code).
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. A catalog preflight stops with 55000 (hint authenticator_code_preflight),
--      naming what differs, before anything changes, unless each of the three
--      functions is the body the previous migration left (md5 pinned below:
--      0493 for approve_po_import_commit, 0524 for create_rental, 0503 for
--      set_user_category_access), has one overload only and the same posture
--      (PL/pgSQL, SECURITY DEFINER, volatile, search_path public, owner
--      postgres, EXECUTE for authenticated and service_role only, its
--      comment), and unless the helper gate.session_meets_mfa() is the 0571
--      body with EXECUTE for authenticated only. A second run stops here: the
--      bodies are no longer the pinned ones.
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
--      The signature, language, SECURITY DEFINER, search_path, owner, comment
--      and every later line are unchanged (CREATE OR REPLACE keeps the owner
--      and the comment); the grants are restated below as they are.
--   2. The grants of each function are restated explicitly: no EXECUTE for
--      PUBLIC or anon; EXECUTE for authenticated and service_role.
--   3. A post-check stops with 55000 (hint authenticator_code_postcheck),
--      rolling the file back, unless each body is the pinned new body, is the
--      old body exactly once the added block is taken out, starts with the
--      block as its first statement, and carries the same posture, ACL and
--      comment as before.
--   4. reset lock_timeout, so the bound does not carry to a later file.
--
-- WHO CHANGES: a session that has a verified authenticator factor and has not
-- entered its code (an aal1 token) is refused for these three calls. Every
-- other call is unchanged: a session at aal2, an account with no verified
-- factor, and a call with no account on the request.
--
-- DATA SAFETY: no row changes. The file writes catalog rows only.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- No table lock, at any point, and no role, schema or function lock held to
-- commit. The preflight and the post-check read catalogs only. CREATE OR
-- REPLACE of a PL/pgSQL function checks the body by parsing it, without
-- opening a table; a call already running finishes on the text it started
-- with. Another open transaction that has changed one of the three functions
-- and not committed holds its catalog row: the replace of that function waits
-- for it and, at lock_timeout (900ms), ends with 55P03 with nothing applied.
-- scripts/db-concurrency/0578_migration_lock_footprint.sh checks each of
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
        ('public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb)',
         'ff4fb7b4dfd3600f9a1d2df91dedf261|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|dbd5b36ed480c658d8b6e4e7a73c940c'),
        ('public.create_rental(uuid,uuid,text,text,timestamptz,text,jsonb)',
         'd4f0e577a5b0f7782420fba040060a71|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|39816eacbbd8b1d4d981d912280adffc'),
        ('public.set_user_category_access(uuid,uuid,uuid,uuid[])',
         '72a6e6c232ae4e0ef823b5c61fac1d0c|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|9ad168021a5d5dac531a2120f5f6429e')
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
         and p.proname in ('approve_po_import_commit', 'create_rental', 'set_user_category_access')) <> 3 then
    v_bad := v_bad || ' one of the three functions has another overload;';
  end if;

  -- The helper the new first statement calls: the 0571 body and ACL, callable
  -- by the owner of the three functions (they run as it).
  if to_regprocedure('gate.session_meets_mfa()') is null then
    v_bad := v_bad || ' gate.session_meets_mfa() missing;';
  else
    if (select md5(p.prosrc) || '|' || p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '')
               || '|' || pg_get_userbyid(p.proowner) || '|' || coalesce(p.proacl::text, '')
          from pg_proc p where p.oid = to_regprocedure('gate.session_meets_mfa()'))
       <> '85bf4ab1b6a710b1bb8a5595bb0ffff7|true|search_path=""|postgres|{postgres=X/postgres,authenticated=X/postgres}' then
      v_bad := v_bad || ' gate.session_meets_mfa() is not the 0571 helper;';
    end if;
    if not has_function_privilege('postgres', to_regprocedure('gate.session_meets_mfa()'), 'EXECUTE')
       or not has_schema_privilege('postgres', 'gate', 'USAGE') then
      v_bad := v_bad || ' postgres may not call gate.session_meets_mfa();';
    end if;
  end if;

  if v_bad <> '' then
    raise exception 'authenticator_code_preflight:%', v_bad
      using errcode = '55000', hint = 'authenticator_code_preflight';
  end if;
end
$code_pre$;

-- ═══ 1. approve_po_import_commit: 0493's body, the block first ═══════════════
-- md5(prosrc) ff4fb7b4dfd3600f9a1d2df91dedf261 -> 89fbcaac9bd0ab0ca76839f7ef9445c7.
create or replace function public.approve_po_import_commit(
  p_import_id uuid,
  p_po_number text,
  p_supplier_id uuid,
  p_destination_location_id uuid,
  p_charter_id uuid,
  p_expected_at timestamptz,
  p_notes text,
  p_lines jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as 
$$
declare
  v_uid       uuid := auth.uid();
  v_org       uuid;
  v_status    text;
  v_po        uuid;
  v_subtotal  numeric;
  v_goods     numeric;
  v_charges   numeric;
  v_spend_charges numeric;
  v_threshold numeric;
begin
  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
  if v_uid is null then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select i.organization_id, i.status into v_org, v_status
    from public.po_imports i
   where i.id = p_import_id
     for update;
  if v_org is null or not public.is_org_member(v_org) then
    raise exception 'po_import_not_found' using errcode = 'P0002';
  end if;
  if not public.module_enabled(v_org, 'po_imports')
     or not public.has_permission(v_org, 'purchase_orders:manage')
     -- 0493: View purchase orders as well, as purchase_orders_insert asks.
     or not public.has_permission(v_org, 'purchase_orders:read') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_status not in ('parsed', 'needs_review') then
    raise exception 'po_import_not_claimable' using errcode = 'P0001';
  end if;

  if p_po_number is null or btrim(p_po_number) = '' then
    raise exception 'po_number_required' using errcode = '22023';
  end if;
  if p_destination_location_id is null
     or not public.location_in_org(p_destination_location_id, v_org) then
    raise exception 'destination_invalid' using errcode = '22023';
  end if;
  -- 0493: below manager, the destination's warehouse is one the caller may
  -- change (purchase_orders_insert's warehouse rule: user_can_access_warehouse
  -- 'write', staff assigned to it, never a viewer). A place in no warehouse
  -- is open to every approver.
  if not public.has_org_role(v_org, 'manager')
     and exists (select 1
                   from public.locations l
                  where l.id = p_destination_location_id
                    and l.warehouse_id is not null
                    and not public.user_can_access_warehouse(v_uid, l.warehouse_id, 'write')) then
    raise exception 'destination_warehouse_forbidden' using errcode = '42501';
  end if;
  if not public.supplier_in_org(p_supplier_id, v_org)
     or not public.charter_in_org(p_charter_id, v_org) then
    raise exception 'header_reference_invalid' using errcode = '22023';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'lines_invalid' using errcode = '22023';
  end if;

  -- Every decision names a distinct line of THIS import, with a known type,
  -- and every inventory line maps to a live item of this org.
  if exists (
       with d as (
         select e.value ->> 'line_id' as line_id
           from jsonb_array_elements(p_lines) e
       )
       select 1 from d
        where d.line_id is null
           or not exists (select 1 from public.po_import_lines l
                           where l.id::text = d.line_id and l.po_import_id = p_import_id)
     )
     or (select count(*) from jsonb_array_elements(p_lines))
        <> (select count(distinct e.value ->> 'line_id') from jsonb_array_elements(p_lines) e)
     or exists (
       select 1 from jsonb_array_elements(p_lines) e
        where coalesce(e.value ->> 'line_type', '') not in
              ('inventory', 'tax', 'freight', 'service', 'fee', 'discount', 'unknown')
     ) then
    raise exception 'lines_invalid' using errcode = '22023';
  end if;
  if exists (
       select 1 from jsonb_array_elements(p_lines) e
        where e.value ->> 'line_type' = 'inventory'
          and (nullif(e.value ->> 'item_id', '') is null
               or not exists (select 1 from public.inventory_items it
                               where it.id::text = e.value ->> 'item_id'
                                 and it.organization_id = v_org
                                 and it.deleted_at is null))
     ) then
    raise exception 'line_item_invalid' using errcode = '22023';
  end if;

  if exists (
       select 1 from jsonb_array_elements(p_lines) e
         join public.po_import_lines l on l.id = (e.value ->> 'line_id')::uuid
        where e.value ->> 'line_type' = 'inventory'
          and (coalesce(l.qty_ordered_original, 1) <= 0
               or coalesce(l.unit_cost, 0) < 0
               or coalesce(l.line_total, 0) < 0)) then
    raise exception 'line_amount_invalid' using errcode = '22023';
  end if;

  -- Amounts, from the stored lines.
  select coalesce(sum(coalesce(l.line_total, 0)), 0),
         coalesce(sum(coalesce(l.qty_ordered_original, 1) * coalesce(l.unit_cost, 0)), 0)
    into v_subtotal, v_goods
    from jsonb_array_elements(p_lines) e
    join public.po_import_lines l on l.id = (e.value ->> 'line_id')::uuid
   where e.value ->> 'line_type' = 'inventory';

  -- buildPoCharges: a discount always reduces the total; every other type
  -- keeps the parser's sign; Math.round(signed * 100) / 100 on doubles, which
  -- float8 reproduces bit for bit (a numeric half-up would differ by a cent on
  -- values like 1.005). v_charges is the PO's charge total; v_spend_charges
  -- is the part the threshold counts (positive charges only).
  select coalesce(sum(c.amount), 0), coalesce(sum(greatest(c.amount, 0)), 0)
    into v_charges, v_spend_charges
    from (
      select (floor((case when e.value ->> 'line_type' = 'discount'
                          then -abs(coalesce(l.line_total, 0))
                          else coalesce(l.line_total, 0) end)::float8 * 100 + 0.5) / 100)::numeric as amount
        from jsonb_array_elements(p_lines) e
        join public.po_import_lines l on l.id = (e.value ->> 'line_id')::uuid
       where e.value ->> 'line_type' <> 'inventory'
    ) c;

  if not public.has_org_role(v_org, 'admin') then
    v_threshold := public._po_approval_threshold(v_org);
    if v_threshold is not null and greatest(v_subtotal, v_goods) + v_spend_charges >= v_threshold then
      raise exception 'po_over_approval_threshold' using errcode = '42501';
    end if;
  end if;

  -- The claim, then the PO and everything under it.
  update public.po_imports
     set status = 'approved', approved_at = now(), approved_by = v_uid
   where id = p_import_id;

  insert into public.purchase_orders (
    organization_id, po_number, supplier_id, destination_location_id, charter_id,
    expected_at, notes, subtotal, total, status, created_by, updated_by)
  values (
    v_org, btrim(p_po_number), p_supplier_id, p_destination_location_id, p_charter_id,
    p_expected_at, p_notes, v_subtotal, v_subtotal + v_charges, 'expected_inbound', v_uid, v_uid)
  returning id into v_po;

  insert into public.purchase_order_items (
    organization_id, purchase_order_id, item_id, quantity_ordered, quantity_received, unit_cost)
  select v_org, v_po, (e.value ->> 'item_id')::uuid,
         coalesce(l.qty_ordered_original, 1), 0, coalesce(l.unit_cost, 0)
    from jsonb_array_elements(p_lines) with ordinality e(value, ord)
    join public.po_import_lines l on l.id = (e.value ->> 'line_id')::uuid
   where e.value ->> 'line_type' = 'inventory'
   order by e.ord;

  insert into public.purchase_order_charges (
    organization_id, purchase_order_id, charge_type, label, quantity, unit_cost,
    amount, source_line_number, sort_order)
  select v_org, v_po,
         case when c.line_type in ('tax', 'freight', 'service', 'fee', 'discount')
              then c.line_type else 'other' end,
         -- JS trim(): any surrounding whitespace, not just spaces.
         case when c.description is not null
               and regexp_replace(c.description, '^\s+|\s+$', '', 'g') <> ''
              then c.description else null end,
         case when c.qty is not null and c.qty <> 1 then c.qty else null end,
         case when c.qty is not null and c.qty <> 1 then c.unit_cost else null end,
         (floor((case when c.line_type = 'discount'
                     then -abs(coalesce(c.line_total, 0))
                     else coalesce(c.line_total, 0) end)::float8 * 100 + 0.5) / 100)::numeric,
         c.line_number,
         (row_number() over (order by c.ord) - 1)::int
    from (
      select e.ord, e.value ->> 'line_type' as line_type, l.description,
             l.qty_ordered_original as qty, l.unit_cost, l.line_total, l.line_number
        from jsonb_array_elements(p_lines) with ordinality e(value, ord)
        join public.po_import_lines l on l.id = (e.value ->> 'line_id')::uuid
       where e.value ->> 'line_type' <> 'inventory'
    ) c;

  update public.po_imports
     set approved_po_id = v_po
   where id = p_import_id;

  return v_po;
end;
$$;

revoke all on function public.approve_po_import_commit(uuid, text, uuid, uuid, uuid, timestamptz, text, jsonb) from public, anon;
grant execute on function public.approve_po_import_commit(uuid, text, uuid, uuid, uuid, timestamptz, text, jsonb) to authenticated, service_role;

-- ═══ 2. create_rental: 0524's body, the block first ══════════════════════════
-- md5(prosrc) d4f0e577a5b0f7782420fba040060a71 -> 00eaea4030f56c28935f8d5a179d8b05.
CREATE OR REPLACE FUNCTION public.create_rental(p_warehouse_id uuid, p_borrower_user_id uuid, p_borrower_name text, p_borrower_email text, p_expected_return_at timestamp with time zone, p_notes text, p_lines jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS 
$function$
declare
  v_uid       uuid := auth.uid();
  v_org       uuid;
  v_rental    uuid;
  v_item      record;
  v_reserved  numeric;
  v_available numeric;
begin
  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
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
          and not exists (select 1 from public.user_profiles up                                     -- B112
                           where up.id = m.user_id and up.disabled_at is not null)                  -- B112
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
$function$;

revoke all on function public.create_rental(uuid, uuid, text, text, timestamptz, text, jsonb) from public, anon;
grant execute on function public.create_rental(uuid, uuid, text, text, timestamptz, text, jsonb) to authenticated, service_role;

-- ═══ 3. set_user_category_access: 0503's body, the block first ═══════════════
-- md5(prosrc) 72a6e6c232ae4e0ef823b5c61fac1d0c -> 3251daa1f543ab81d60dd840b75cfeff.
create or replace function public.set_user_category_access(
  p_org_id        uuid,
  p_user_id       uuid,
  p_caller_id     uuid,
  p_category_ids  uuid[]
) returns void
  language plpgsql
  security definer
  set search_path = public
as 
$$
begin
  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
  -- Authorization is enforced at the service layer (assertPermission),
  -- but defense in depth: caller must be manager+ in THIS org.
  if not public.has_org_role(p_org_id, 'manager') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Target user must be a member of THIS org.
  if not exists (
    select 1 from public.organization_members
    where user_id = p_user_id
      and organization_id = p_org_id
  ) then
    raise exception 'not_found' using errcode = 'P0002';
  end if;

  -- Every category given is THIS org's (the rule's category_in_org term;
  -- this body runs past the rules).
  if exists (
    select 1 from unnest(p_category_ids) as c(id)
    where not public.category_in_org(c.id, p_org_id)
  ) then
    raise exception 'A category is not part of this organization.' using errcode = '42501';
  end if;

  -- Atomic replace, writing only what changes: the grants not in the list
  -- go, the listed categories not yet held come in. A grant that is kept is
  -- not touched (each change is recorded in audit_logs by the table's
  -- trigger). An empty or null list clears every grant.
  delete from public.user_category_assignments u
  where u.user_id = p_user_id and u.organization_id = p_org_id
    and not (u.category_id = any (coalesce(p_category_ids, '{}'::uuid[])));

  -- assigned_by is the signed-in caller (the manager the check above
  -- found), not p_caller_id, which is kept for the signature only.
  if p_category_ids is not null and array_length(p_category_ids, 1) > 0 then
    insert into public.user_category_assignments
      (organization_id, user_id, category_id, assigned_by)
    select p_org_id, p_user_id, c.id, auth.uid()
      from unnest(p_category_ids) as c(id)
     where not exists (
       select 1 from public.user_category_assignments u
        where u.user_id = p_user_id and u.organization_id = p_org_id
          and u.category_id = c.id
     );
  end if;
end;
$$;

revoke all on function public.set_user_category_access(uuid, uuid, uuid, uuid[]) from public, anon;
grant execute on function public.set_user_category_access(uuid, uuid, uuid, uuid[]) to authenticated, service_role;

-- ═══ 4. Post-check: nothing kept unless exactly the intended change is there ═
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
        ('public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb)',
         'ff4fb7b4dfd3600f9a1d2df91dedf261', '89fbcaac9bd0ab0ca76839f7ef9445c7', '89fbcaac9bd0ab0ca76839f7ef9445c7|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|dbd5b36ed480c658d8b6e4e7a73c940c'),
        ('public.create_rental(uuid,uuid,text,text,timestamptz,text,jsonb)',
         'd4f0e577a5b0f7782420fba040060a71', '00eaea4030f56c28935f8d5a179d8b05', '00eaea4030f56c28935f8d5a179d8b05|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|39816eacbbd8b1d4d981d912280adffc'),
        ('public.set_user_category_access(uuid,uuid,uuid,uuid[])',
         '72a6e6c232ae4e0ef823b5c61fac1d0c', '3251daa1f543ab81d60dd840b75cfeff', '3251daa1f543ab81d60dd840b75cfeff|true|v|search_path=public|plpgsql|postgres|{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}|9ad168021a5d5dac531a2120f5f6429e')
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
         and p.proname in ('approve_po_import_commit', 'create_rental', 'set_user_category_access')) <> 3 then
    v_bad := v_bad || ' one of the three functions has another overload;';
  end if;

  if v_bad <> '' then
    raise exception 'authenticator_code_postcheck:%', v_bad
      using errcode = '55000', hint = 'authenticator_code_postcheck';
  end if;
end
$code_post$;

-- The 900 ms bound applies to this file only.
reset lock_timeout;
