-- supabase/tests/0493_po_import_approval_follows_purchase_order_access.test.sql
-- pgTAP proof for migration 0493: approving a PO import
-- (approve_po_import_commit) asks Manage and View purchase orders and, below
-- manager, write access to the warehouse of the destination, the rule
-- purchase_orders_insert applies (0491). The signature, settings, owner and
-- grants are the 0360 ones, the comment names the checks the function makes,
-- and the body is 0360's text plus the two marked additions.
--
-- Personas (as in the 0491 suite; organization A with warehouses A1 and A2,
-- and a place in no warehouse; organization B):
--   own        owner                       mgr       manager
--   mgrNoMan   manager, purchase_orders:manage revoked
--   mgrNoRd    manager, purchase_orders:read revoked
--   admNoRd    admin, purchase_orders:read revoked
--   stf        staff in A1 (default set: read, no manage)
--   stfMan     staff in A1 with a purchase_orders:manage override
--   vwrMan     viewer in A1 with a purchase_orders:manage override
--   stfManNoRd staff in A1 with manage granted and read revoked
--   loneMan    staff in no warehouse with a purchase_orders:manage override
--   bAdm       admin of organization B only
-- and the service role (no user) and anon.
--
-- C.   The catalog: one function, the same signature, SECURITY DEFINER,
--      search_path, owner and grants; the comment 0493 gives it; the body is
--      0360's text plus the two 0493 additions.
-- A.   Every persona approves one import into a place in A1, in A2 and in no
--      warehouse: 'ok' (the purchase order is written to that place with the
--      import's line, and the import is approved) or the error.
-- D.   The destination checks that come first are unchanged.
--
-- Roles: fixtures as the test superuser. Every approval runs through
-- pg_temp.ap, which switches role and claims with set_config inside a
-- subtransaction and ALWAYS undoes it, so each persona meets the same parsed
-- import and pgTAP's own statements never run as an API role.
-- begin/rollback: nothing leaks. Namespace 04930000.

begin;
select plan(22);

\set orgA       '\'04930000-0000-0000-0000-0000000000a0\''
\set orgB       '\'04930000-0000-0000-0000-0000000000b0\''
\set whA1       '\'04930000-0000-0000-0000-0000000001a1\''
\set whA2       '\'04930000-0000-0000-0000-0000000001a2\''
\set whB1       '\'04930000-0000-0000-0000-0000000001b1\''
\set locA1      '\'04930000-0000-0000-0000-0000000002a1\''
\set locA2      '\'04930000-0000-0000-0000-0000000002a2\''
\set locOrg     '\'04930000-0000-0000-0000-0000000002a9\''
\set locB1      '\'04930000-0000-0000-0000-0000000002b1\''
\set itA1       '\'04930000-0000-0000-0000-0000000003a1\''
\set supA       '\'04930000-0000-0000-0000-0000000006a1\''
\set impA       '\'04930000-0000-0000-0000-0000000007a1\''
\set impLn      '\'04930000-0000-0000-0000-0000000007b1\''
\set own        '\'04930000-0000-0000-0000-000000000901\''
\set mgr        '\'04930000-0000-0000-0000-000000000902\''
\set stf        '\'04930000-0000-0000-0000-000000000903\''
\set stfMan     '\'04930000-0000-0000-0000-000000000904\''
\set vwrMan     '\'04930000-0000-0000-0000-000000000905\''
\set mgrNoRd    '\'04930000-0000-0000-0000-000000000906\''
\set admNoRd    '\'04930000-0000-0000-0000-000000000907\''
\set stfManNoRd '\'04930000-0000-0000-0000-000000000908\''
\set loneMan    '\'04930000-0000-0000-0000-000000000909\''
\set mgrNoMan   '\'04930000-0000-0000-0000-00000000090a\''
\set bAdm       '\'04930000-0000-0000-0000-00000000090b\''

-- Approves import A into p_loc as p_sub under p_role, then ALWAYS undoes it.
-- 'ok' when the purchase order is written to p_loc with the import's one line
-- and the import is approved and linked to it (read as the superuser);
-- otherwise what went wrong, or 'err:<SQLSTATE>:<message>'.
create function pg_temp.ap(p_sub uuid, p_loc uuid, p_role text default 'authenticated')
returns text language plpgsql as $f$
declare
  v_po uuid; v_res text; st text; msg text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_role, true);
    perform set_config('role', p_role, true);
    v_po := public.approve_po_import_commit(
      '04930000-0000-0000-0000-0000000007a1', 'PO-0493-IMPORT', '04930000-0000-0000-0000-0000000006a1',
      p_loc, null, null, null,
      jsonb_build_array(jsonb_build_object('line_id', '04930000-0000-0000-0000-0000000007b1',
                                           'item_id', '04930000-0000-0000-0000-0000000003a1',
                                           'line_type', 'inventory')));
    perform set_config('role', 'none', true);
    select case
             when po.id is null then 'no purchase order'
             when po.destination_location_id is distinct from p_loc then 'another destination'
             when (select count(*) from public.purchase_order_items li where li.purchase_order_id = v_po) <> 1 then 'lines differ'
             when i.status <> 'approved' or i.approved_po_id is distinct from v_po then 'import not approved'
             else 'ok' end
      into v_res
      from public.po_imports i
      left join public.purchase_orders po on po.id = v_po
     where i.id = '04930000-0000-0000-0000-0000000007a1';
    raise exception using errcode = 'XX499', message = coalesce(v_res, 'null');
  exception when others then
    get stacked diagnostics st = returned_sqlstate, msg = message_text;
    if st = 'XX499' then return msg; end if;
    return 'err:' || st || ':' || msg;
  end;
end $f$;

-- One persona into A1, A2 and the place in no warehouse.
create function pg_temp.ap3(p_sub uuid) returns text language sql as $f$
  select pg_temp.ap(p_sub, '04930000-0000-0000-0000-0000000002a1') || ' | '
      || pg_temp.ap(p_sub, '04930000-0000-0000-0000-0000000002a2') || ' | '
      || pg_temp.ap(p_sub, '04930000-0000-0000-0000-0000000002a9')
$f$;

-- As pg_temp.ap, with p_sub assigned to warehouse p_wh as well for that one
-- approval (the assignment is undone with it).
create function pg_temp.ap_assigned(p_sub uuid, p_wh uuid, p_loc uuid) returns text language plpgsql as $f$
declare v text; st text; msg text;
begin
  begin
    insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary)
    values ('04930000-0000-0000-0000-0000000000a0', p_sub, p_wh, false);
    v := pg_temp.ap(p_sub, p_loc);
    raise exception using errcode = 'XX499', message = v;
  exception when others then
    get stacked diagnostics st = returned_sqlstate, msg = message_text;
    if st = 'XX499' then return msg; end if;
    return 'scenario-err:' || st || ':' || msg;
  end;
end $f$;

-- 0360's text comes back when the two marked additions are taken out, each
-- present exactly once.
create function pg_temp.strip_md5(p_fn regprocedure, p_ins text[]) returns text language plpgsql as $f$
declare v text; i text; n int := 0;
begin
  select p.prosrc into v from pg_proc p where p.oid = p_fn;
  foreach i in array p_ins loop
    n := n + 1;
    if length(v) - length(replace(v, i, '')) <> length(i) then
      return 'addition ' || n || ' not found once';
    end if;
    v := replace(v, i, '');
  end loop;
  return md5(v);
end $f$;

-- ── Fixtures (superuser) ────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:own, 'po-import-own@example.test', '{}'::jsonb), (:mgr, 'po-import-mgr@example.test', '{}'::jsonb),
  (:stf, 'po-import-stf@example.test', '{}'::jsonb), (:stfMan, 'po-import-stfman@example.test', '{}'::jsonb),
  (:vwrMan, 'po-import-vwrman@example.test', '{}'::jsonb), (:mgrNoRd, 'po-import-mgrnord@example.test', '{}'::jsonb),
  (:admNoRd, 'po-import-admnord@example.test', '{}'::jsonb), (:stfManNoRd, 'po-import-stfmannord@example.test', '{}'::jsonb),
  (:loneMan, 'po-import-loneman@example.test', '{}'::jsonb), (:mgrNoMan, 'po-import-mgrnoman@example.test', '{}'::jsonb),
  (:bAdm, 'po-import-badm@example.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'PO Import Probe A', 'po-import-probe-a'), (:orgB, 'PO Import Probe B', 'po-import-probe-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own, 'owner', now()), (:orgA, :mgr, 'manager', now()),
  (:orgA, :stf, 'staff', now()), (:orgA, :stfMan, 'staff', now()),
  (:orgA, :vwrMan, 'viewer', now()), (:orgA, :mgrNoRd, 'manager', now()),
  (:orgA, :admNoRd, 'admin', now()), (:orgA, :stfManNoRd, 'staff', now()),
  (:orgA, :loneMan, 'staff', now()), (:orgA, :mgrNoMan, 'manager', now()),
  (:orgB, :bAdm, 'admin', now());
insert into public.organization_modules (organization_id, module_id, enabled, tier, settings) values
  (:orgA, 'purchase_orders', true, 'optional', '{}'::jsonb), (:orgA, 'po_imports', true, 'optional', '{}'::jsonb),
  (:orgB, 'purchase_orders', true, 'optional', '{}'::jsonb), (:orgB, 'po_imports', true, 'optional', '{}'::jsonb)
on conflict (organization_id, module_id) do update set enabled = excluded.enabled, settings = excluded.settings;
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA1, :orgA, 'PO Import A1', 'POIMA1', 'active'), (:whA2, :orgA, 'PO Import A2', 'POIMA2', 'active'),
  (:whB1, :orgB, 'PO Import B1', 'POIMB1', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  (:orgA, :stf, :whA1, true), (:orgA, :stfMan, :whA1, true), (:orgA, :vwrMan, :whA1, true),
  (:orgA, :stfManNoRd, :whA1, true);
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :stfMan, 'purchase_orders:manage', true),
  (:orgA, :vwrMan, 'purchase_orders:manage', true),
  (:orgA, :mgrNoRd, 'purchase_orders:read', false),
  (:orgA, :admNoRd, 'purchase_orders:read', false),
  (:orgA, :stfManNoRd, 'purchase_orders:manage', true),
  (:orgA, :stfManNoRd, 'purchase_orders:read', false),
  (:orgA, :loneMan, 'purchase_orders:manage', true),
  (:orgA, :mgrNoMan, 'purchase_orders:manage', false);
insert into public.locations (id, organization_id, warehouse_id, name, type, kind) values
  (:locA1, :orgA, :whA1, 'PO Import Bin A1', 'bin', null),
  (:locA2, :orgA, :whA2, 'PO Import Bin A2', 'bin', null),
  (:locOrg, :orgA, null, 'PO Import Org Site', 'warehouse', null),
  (:locB1, :orgB, :whB1, 'PO Import Bin B1', 'bin', null);
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type) values
  (:itA1, :orgA, :whA1, 'PO-IMPORT-A1', 'PO import item A1', 0, 'active', 'none');
insert into public.suppliers (id, organization_id, name) values (:supA, :orgA, 'PO Import Supplier A');
insert into public.po_imports (id, organization_id, uploaded_by, source_type, file_name, file_mime_type,
                               file_size, storage_path, sha256, status) values
  (:impA, :orgA, :own, 'pdf', 'import-a.pdf', 'application/pdf', 1, 'org/import-a.pdf', 'sha-0493-a', 'parsed');
insert into public.po_import_lines (id, po_import_id, line_number, line_type, qty_ordered_original, unit_cost, line_total, description) values
  (:impLn, :impA, 1, 'inventory', 2, 5, 10, 'Widget');

select is(
  (select status from public.po_imports where id = :impA)
  || ' ' || (select count(*)::text from public.purchase_orders where organization_id = :orgA),
  'parsed 0',
  'F1: import A is parsed and organization A holds no purchase order yet');

-- ═══ C. The catalog ═════════════════════════════════════════════════════════
select is(
  (select string_agg(pg_get_function_identity_arguments(p.oid) || ' -> ' || p.prorettype::regtype::text
                     || ' ' || l.lanname::text || ' ' || p.provolatile::text, ',')
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.pronamespace = 'public'::regnamespace and p.proname = 'approve_po_import_commit'),
  'p_import_id uuid, p_po_number text, p_supplier_id uuid, p_destination_location_id uuid, p_charter_id uuid, p_expected_at timestamp with time zone, p_notes text, p_lines jsonb -> uuid plpgsql v',
  'C1: one approve_po_import_commit, with the 0360 signature, return type, language and volatility');
select is(
  (select p.prosecdef::text || ' ' || coalesce(p.proconfig::text, '') || ' ' || pg_get_userbyid(p.proowner)
     from pg_proc p where p.oid = 'public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb)'::regprocedure),
  'true {search_path=public} postgres',
  'C2: SECURITY DEFINER, search_path public, owned by postgres');
select is(
  (select coalesce(p.proacl::text, '') from pg_proc p
    where p.oid = 'public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb)'::regprocedure)
  || ' ' || has_function_privilege('anon', 'public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb)', 'execute')::text
  || ' ' || has_function_privilege('authenticated', 'public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb)', 'execute')::text
  || ' ' || has_function_privilege('service_role', 'public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb)', 'execute')::text,
  '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres} false true true',
  'C3: EXECUTE to authenticated and service_role only, as 0360 granted it');
select is(
  obj_description('public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb)'::regprocedure, 'pg_proc'),
  'PO-import approval in one transaction (0360, 0493): claim, PO, lines, '
  'charges, link. Asks membership, Manage and View purchase orders and, below '
  'manager, write access to the destination''s warehouse (a place in no '
  'warehouse is open to every approver), as purchase_orders_insert does. '
  'Amounts come from po_import_lines; the caller supplies only the reviewed '
  'item and type per kept line. Threshold on goods + positive charges.',
  'C4: the comment names the checks the function makes');
select is(
  pg_temp.strip_md5('public.approve_po_import_commit(uuid,text,uuid,uuid,uuid,timestamptz,text,jsonb)'::regprocedure,
    array[$a1$
     -- 0493: View purchase orders as well, as purchase_orders_insert asks.
     or not public.has_permission(v_org, 'purchase_orders:read')$a1$, $a2$  -- 0493: below manager, the destination's warehouse is one the caller may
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
$a2$, $a3$  if not gate.session_meets_mfa() then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
$a3$]),
  -- Re-pinned by 0578: the third addition is the check 0578 adds first to the body.
  '6d582c364f287b89d40281dd0b344869',
  'C5: the body is 0360''s text (md5 6d582c36) plus the two marked 0493 additions and nothing else');

-- ═══ A. Every persona, into A1 | A2 | a place in no warehouse ═══════════════
select is(pg_temp.ap3(:own), 'ok | ok | ok',
  'A1: the owner approves into every warehouse and the place in no warehouse');
select is(pg_temp.ap3(:mgr), 'ok | ok | ok',
  'A2: a manager approves into every warehouse and the place in no warehouse');
select is(pg_temp.ap3(:stfMan),
  'ok | err:42501:destination_warehouse_forbidden | ok',
  'A3: staff in A1 holding Manage approve into A1 and the place in no warehouse, not into A2');
select is(pg_temp.ap3(:vwrMan),
  'err:42501:destination_warehouse_forbidden | err:42501:destination_warehouse_forbidden | ok',
  'A4: a viewer in A1 holding Manage approves only into the place in no warehouse');
select is(pg_temp.ap3(:loneMan),
  'err:42501:destination_warehouse_forbidden | err:42501:destination_warehouse_forbidden | ok',
  'A5: staff in no warehouse holding Manage approve only into the place in no warehouse');
select is(pg_temp.ap3(:mgrNoRd),
  'err:42501:forbidden | err:42501:forbidden | err:42501:forbidden',
  'A6: a manager without View purchase orders approves nothing');
select is(pg_temp.ap3(:admNoRd),
  'err:42501:forbidden | err:42501:forbidden | err:42501:forbidden',
  'A7: an admin without View purchase orders approves nothing');
select is(pg_temp.ap3(:stfManNoRd),
  'err:42501:forbidden | err:42501:forbidden | err:42501:forbidden',
  'A8: staff in A1 holding Manage without View approve nothing, A1 included');
select is(pg_temp.ap3(:stf),
  'err:42501:forbidden | err:42501:forbidden | err:42501:forbidden',
  'A9: staff with the default set (View, no Manage) approve nothing');
select is(pg_temp.ap3(:mgrNoMan),
  'err:42501:forbidden | err:42501:forbidden | err:42501:forbidden',
  'A10: a manager without Manage purchase orders approves nothing');
select is(pg_temp.ap3(:bAdm),
  'err:P0002:po_import_not_found | err:P0002:po_import_not_found | err:P0002:po_import_not_found',
  'A11: an admin of another organization does not find the import');
select is(pg_temp.ap(null, :locA1, 'service_role'),
  'err:42501:forbidden',
  'A12: the service role (no user) is refused by the first check, as in 0360');
select ok(pg_temp.ap(null, :locA1, 'anon') like 'err:42501:permission denied%',
  'A13: anon may not call it');
select is(pg_temp.ap_assigned(:stfMan, :whA2, :locA2) || ' | ' || pg_temp.ap_assigned(:vwrMan, :whA2, :locA2)
          || ' | ' || pg_temp.ap(:stfMan, :locA2),
  'ok | err:42501:destination_warehouse_forbidden | err:42501:destination_warehouse_forbidden',
  'A14: the warehouse assignment decides: staff holding Manage approve into A2 once assigned to it, a viewer does not, and the assignment is undone with the approval');

-- ═══ D. The destination checks that come first ══════════════════════════════
select is(pg_temp.ap(:own, null) || ' | ' || pg_temp.ap(:stfMan, null),
  'err:22023:destination_invalid | err:22023:destination_invalid',
  'D1: no destination is destination_invalid for everyone, before the warehouse rule');
select is(pg_temp.ap(:own, :locB1) || ' | ' || pg_temp.ap(:stfMan, :locB1) || ' | ' || pg_temp.ap(:vwrMan, :locB1),
  'err:22023:destination_invalid | err:22023:destination_invalid | err:22023:destination_invalid',
  'D2: a place of another organization is destination_invalid, before the warehouse rule');

select * from finish();
rollback;
