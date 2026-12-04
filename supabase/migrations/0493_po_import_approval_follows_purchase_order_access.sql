-- 0493_po_import_approval_follows_purchase_order_access.sql
--
-- Approving a PO import (approve_po_import_commit) creates a purchase order,
-- so it asks what creating one asks (0491's purchase_orders_insert): Manage
-- and View purchase orders and, below manager, write access to the warehouse
-- of the destination. The web asks the same in PoImportsService.approve
-- before it calls this function.
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   approve_po_import_commit is restated from 0360 with two additions, each
--   marked "0493", and nothing else (pgTAP takes them out and gets 0360's
--   md5, 6d582c364f287b89d40281dd0b344869):
--     1. the permission check asks purchase_orders:read beside
--        purchase_orders:manage; without either the call raises 'forbidden'
--        (42501);
--     2. once the destination is known to be a place of the organization:
--        below manager (has_org_role 'manager'), a place in a warehouse the
--        caller may not change (user_can_access_warehouse 'write': staff
--        assigned to it, never a viewer) raises
--        'destination_warehouse_forbidden' (42501). A place in no warehouse
--        is open to every approver, as in purchase_orders_insert.
--   The signature, SECURITY DEFINER, search_path, owner and grants (EXECUTE
--   to authenticated and service_role) stay: CREATE OR REPLACE keeps them.
--   Every other check, error and write is the 0360 text. A call with no user
--   (auth.uid() null) is refused with 'forbidden' (42501) by the function's
--   first check. The function's comment is restated to name the checks it
--   makes.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- The preflight reads pg_proc only. Replacing a plpgsql function locks no
-- table (its names resolve when it runs), and a call already running
-- finishes on the text it started with. Measured on the local stacks inside a
-- transaction: the file locks system catalogs only (pg_proc, pg_class,
-- pg_namespace, pg_description and pg_proc's toast), the function itself as
-- an object for the comment (ShareUpdateExclusiveLock, which only other DDL on
-- this function waits for; a call takes no such lock) and, where pg_graphql is
-- installed, the sequence its DDL hook advances after every DDL statement
-- (graphql.seq_schema_version); no table of the app. lock_timeout 900ms
-- bounds anything unforeseen.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The two checks raise 42501 ('forbidden', 'destination_warehouse_forbidden');
-- the web says the second in the same sentence as its own refusal. The
-- preflight raises 55000 with hint po_import_approval_preflight (drift:
-- nothing applied). Never 40001 or 40P01.

set lock_timeout = '900ms';

-- ═══ 0. Preflight: catalogs only, nothing applied on drift ═══════════════════
-- The function this file restates must be the 0360 text, and the functions
-- its additions call the text 0491 was written against.
do $pre0493$
declare
  v_bad text := '';
  r record;
begin
  for r in
    select v.sig, v.want, p.oid as poid,
           md5(p.prosrc) || '|' || p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '') as got,
           pg_get_userbyid(p.proowner) as own
      from (values
        ('public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb)',
                                                             '6d582c364f287b89d40281dd0b344869|true|search_path=public'),
        ('public.has_permission(uuid,text)',                 'cc0accdad7e2fdf4f88aa82aa887e85f|true|search_path=public'),
        ('public.has_org_role(uuid,text)',                   '10422b29a6e15acd003d4f11ed28e90c|true|search_path=public'),
        ('public.user_can_access_warehouse(uuid,uuid,text)', '76b4170f3d393e8a1f293ca3d4895955|true|search_path=public')
      ) v(sig, want)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or r.own <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (%s, owner %s);', r.sig, r.got, r.own);
    end if;
  end loop;

  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.proname = 'approve_po_import_commit') <> 1 then
    v_bad := v_bad || ' approve_po_import_commit has another overload;';
  end if;

  if v_bad <> '' then
    raise exception 'po_import_approval_preflight: %', v_bad
      using errcode = '55000', hint = 'po_import_approval_preflight';
  end if;
end
$pre0493$;

-- ═══ 1. approve_po_import_commit: 0360's text plus the two 0493 additions ═══
-- approve_po_import_commit: restated from 0360_purchase_order_guards.sql; md5(prosrc) 6d582c364f287b89d40281dd0b344869 -> ff4fb7b4dfd3600f9a1d2df91dedf261.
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
as $$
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

comment on function public.approve_po_import_commit(uuid, text, uuid, uuid, uuid, timestamptz, text, jsonb) is
  'PO-import approval in one transaction (0360, 0493): claim, PO, lines, '
  'charges, link. Asks membership, Manage and View purchase orders and, below '
  'manager, write access to the destination''s warehouse (a place in no '
  'warehouse is open to every approver), as purchase_orders_insert does. '
  'Amounts come from po_import_lines; the caller supplies only the reviewed '
  'item and type per kept line. Threshold on goods + positive charges.';

reset lock_timeout;
