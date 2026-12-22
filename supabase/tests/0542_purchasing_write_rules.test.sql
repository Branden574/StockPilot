-- supabase/tests/0542_purchasing_write_rules.test.sql
-- Proves migration 0542 (purchasing write rules).
--
-- Vendor item numbers are written by a member who holds purchase_orders:manage
-- (the role is not asked), naming a supplier and an item of the organization.
-- PO imports and their lines keep their writer term (a manager, or a member
-- holding purchase_orders:manage) and add the po_imports module; lines name
-- only items of the parent's organization. The po-imports bucket is written
-- by a member holding purchase_orders:manage while the module is on, and the
-- first folder of a name that is not a uuid is refused (42501), not an error.
-- Reads, every grant and every trigger are unchanged.
--
-- PART K  (K1-K6)    Kept working: every default role that writes today
--                    (owner, admin, manager, a live Act-as seat, the service
--                    role, a manager of another organization in its own).
-- PART G  (G1-G6)    The permission decides: a grant for the person or for
--                    the role writes mappings and the bucket; a revoke stops
--                    them; imports and lines keep the manager-or-permission
--                    form (pinned in G4-G6 so a later change is deliberate).
-- PART R  (R1-R10)   Refused: staff and viewers without the permission, a
--                    disabled account, an expired Act-as seat, a manager of
--                    another organization, a non-member, anon, and the
--                    organization whose po_imports module is off.
-- PART C  (C1-C8)    Names of another organization (item, suggested item,
--                    supplier, warehouse) are refused; own and empty ones land.
-- PART B  (B1-B6)    The bucket: names whose first folder is not a uuid, is
--                    capitalised, is another organization's or belongs to the
--                    organization whose module is off.
-- PART S  (S1-S4)    Reads are unchanged.
-- PART T  (T1-T11)   The rules as the catalog deparses them, the helpers,
--                    triggers, grants, comments, defaults and module seeding.
-- PART P  (P0-P12)   The migration's own preflight, replayed from the
--                    statements the CLI recorded.
-- PART A  (A1-A3)    The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X13)   Mutation controls: each term and clause is the one that
--                    refuses (every mutant is built in an undone block).
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att, which switches role and claims inside a subtransaction
-- that is always undone, so pgTAP's own statements never run as an API role.
-- Objects of storage.objects are written as the Storage API writes them: an
-- insert, an update or a delete under the caller's role and claims (a delete
-- sets storage.allow_delete_query first, as the API does).
-- Namespace b11b0000. Run via `supabase test db` after `supabase db reset`.

begin;
-- Re-pinned by stack/0639: the pins follow the wrapped text of the rules; the replay of an earlier file's own checks (undone blocks only) runs on the rules as that file left them.
create function pg_temp.at0639(p_tbl text, p_pol text, p_md5 text) returns boolean language plpgsql as $$
declare v_sp text := current_setting('search_path'); v boolean;
begin
  perform set_config('search_path', '', true);
  select md5(coalesce(pg_get_expr(polqual, polrelid), '-') || '|' || coalesce(pg_get_expr(polwithcheck, polrelid), '-')) = p_md5 into v
    from pg_policy where polrelid = ('public.' || quote_ident(p_tbl))::regclass and polname = p_pol;
  perform set_config('search_path', v_sp, true);
  return coalesce(v, false);
end $$;
create function pg_temp.back0639() returns void language plpgsql as $$
begin
  if pg_temp.at0639('inventory_items', 'inventory_items_insert', '66c938d8b1327fd690c8ef1e9743c3da') then alter policy inventory_items_insert on public.inventory_items with check (((( SELECT public.has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT public.has_permission(inventory_items.organization_id, 'items:create'::text) AS has_permission)) AND (( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND ( SELECT public.location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT public.product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT public.warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT public.category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_inventory(auth.uid(), warehouse_id, charter_id, 'write'::text)))); end if;
  if pg_temp.at0639('inventory_items', 'inventory_items_update', '0b3072fcf81e4f2f08914e471669b959') then alter policy inventory_items_update on public.inventory_items using (((( SELECT public.has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT public.has_permission(inventory_items.organization_id, 'items:update'::text) AS has_permission)) AND (( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))) with check (((( SELECT public.has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT public.has_permission(inventory_items.organization_id, 'items:update'::text) AS has_permission)) AND (( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND ( SELECT public.location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT public.product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT public.warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT public.category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT public.has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_inventory(auth.uid(), warehouse_id, charter_id, 'write'::text)))); end if;
  if pg_temp.at0639('organization_members', 'organization_members_delete', 'cf184702c2bb3899bd2f1654aee9b710') then alter policy organization_members_delete on public.organization_members using (((user_id = auth.uid()) OR (( SELECT public.has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT public.has_permission(organization_members.organization_id, 'members:remove'::text) AS has_permission)))); end if;
  if pg_temp.at0639('po_import_lines', 'po_import_lines_select', '57820e672208554c9a663a3d61c8b71f') then alter policy po_import_lines_select on public.po_import_lines using ((EXISTS ( SELECT 1 FROM public.po_imports i WHERE ((i.id = po_import_lines.po_import_id) AND (EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = i.organization_id) AND (m.accepted_at IS NOT NULL)))))))); end if;
  if pg_temp.at0639('po_imports', 'po_imports_select', '8cabfc759e475e8b0548fc328c80d75d') then alter policy po_imports_select on public.po_imports using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = po_imports.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('purchase_orders', 'purchase_orders_insert', '632d5f9047977fc2c7ec926e848293d1') then alter policy purchase_orders_insert on public.purchase_orders with check (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND ( SELECT public.location_in_org(purchase_orders.destination_location_id, purchase_orders.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(purchase_orders.charter_id, purchase_orders.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(purchase_orders.supplier_id, purchase_orders.organization_id) AS supplier_in_org) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))); end if;
  if pg_temp.at0639('purchase_orders', 'purchase_orders_update', '70db9f804592dd9925f99de496f0fa6c') then alter policy purchase_orders_update on public.purchase_orders using (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))) with check (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND ( SELECT public.location_in_org(purchase_orders.destination_location_id, purchase_orders.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(purchase_orders.charter_id, purchase_orders.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(purchase_orders.supplier_id, purchase_orders.organization_id) AS supplier_in_org) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_orgmates', '730f6d189e4eef7fde84f84e7af684a7') then alter policy user_profiles_select_orgmates on public.user_profiles using ((EXISTS ( SELECT 1 FROM (public.organization_members me JOIN public.organization_members them ON ((them.organization_id = me.organization_id))) WHERE ((me.user_id = auth.uid()) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id))))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_self', 'fced6467551fd197302c0fbf7098b298') then alter policy user_profiles_select_self on public.user_profiles using ((id = auth.uid())); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_update_self', '7e8f0ccaf39b6f8f4b693541ab982da6') then alter policy user_profiles_update_self on public.user_profiles using ((id = auth.uid())) with check ((id = auth.uid())); end if;
  if pg_temp.at0639('vendor_item_mappings', 'vim_select', 'bb8717f5163315886e31edf7b2ca01e1') then alter policy vim_select on public.vendor_item_mappings using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = vendor_item_mappings.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('warehouses', 'warehouses_select', '20d05de01b363d6099bab963f4c0ba02') then alter policy warehouses_select on public.warehouses using ((( SELECT public.is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT public.has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), id, 'read'::text)))); end if;
end $$;
select plan(81);
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.po_import_lines',
  'public.po_imports',
  'public.vendor_item_mappings'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA  '\'b11b0000-0000-4000-8000-00000000000a\''
\set orgB  '\'b11b0000-0000-4000-8000-00000000000b\''
\set orgC  '\'b11b0000-0000-4000-8000-00000000000c\''
\set orgD  '\'b11b0000-0000-4000-8000-00000000000d\''
\set u_own '\'b11b0000-0000-4000-8000-0000000000a1\''
\set u_adm '\'b11b0000-0000-4000-8000-0000000000a2\''
\set u_m1  '\'b11b0000-0000-4000-8000-0000000000a3\''
\set u_m2  '\'b11b0000-0000-4000-8000-0000000000a4\''
\set u_s1  '\'b11b0000-0000-4000-8000-0000000000a5\''
\set u_s2  '\'b11b0000-0000-4000-8000-0000000000a6\''
\set u_v2  '\'b11b0000-0000-4000-8000-0000000000a7\''
\set u_vg  '\'b11b0000-0000-4000-8000-0000000000a8\''
\set u_dis '\'b11b0000-0000-4000-8000-0000000000a9\''
\set u_exp '\'b11b0000-0000-4000-8000-0000000000aa\''
\set u_liv '\'b11b0000-0000-4000-8000-0000000000ab\''
\set u_adr '\'b11b0000-0000-4000-8000-0000000000ac\''
\set u_mb  '\'b11b0000-0000-4000-8000-0000000000b1\''
\set u_mc  '\'b11b0000-0000-4000-8000-0000000000c1\''
\set u_oc  '\'b11b0000-0000-4000-8000-0000000000c2\''
\set u_m3  '\'b11b0000-0000-4000-8000-0000000000d1\''
\set u_v1  '\'b11b0000-0000-4000-8000-0000000000d2\''
\set u_s3  '\'b11b0000-0000-4000-8000-0000000000d3\''
\set u_od  '\'b11b0000-0000-4000-8000-0000000000d4\''
\set u_non '\'b11b0000-0000-4000-8000-0000000000e1\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || i || '@s11b.invalid', '{}'::jsonb
  from unnest(array[:u_own, :u_adm, :u_m1, :u_m2, :u_s1, :u_s2, :u_v2, :u_vg, :u_dis, :u_exp, :u_liv, :u_adr,
                    :u_mb, :u_mc, :u_oc, :u_m3, :u_v1, :u_s3, :u_od, :u_non]::uuid[]) with ordinality as t(u, i);
insert into public.organizations (id, name, slug) values
  (:orgA, 'S11B Org A', 's11b-org-a'), (:orgB, 'S11B Org B', 's11b-org-b'),
  (:orgC, 'S11B Org C', 's11b-org-c'), (:orgD, 'S11B Org D', 's11b-org-d');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()),   (:orgA, :u_adm, 'admin', now()),   (:orgA, :u_m1, 'manager', now()),
  (:orgA, :u_m2, 'manager', now()),  (:orgA, :u_s1, 'staff', now()),    (:orgA, :u_s2, 'staff', now()),
  (:orgA, :u_v2, 'viewer', now()),   (:orgA, :u_vg, 'viewer', now()),   (:orgA, :u_dis, 'manager', now()),
  (:orgA, :u_adr, 'admin', now()),
  (:orgB, :u_mb, 'manager', now()),
  (:orgC, :u_mc, 'manager', now()),  (:orgC, :u_oc, 'owner', now()),
  (:orgD, :u_m3, 'manager', now()),  (:orgD, :u_v1, 'viewer', now()),   (:orgD, :u_s3, 'staff', now()),
  (:orgD, :u_od, 'owner', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :u_liv, 'owner', now(), now() + interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :u_dis;
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :u_m2,  'purchase_orders:manage', false),  -- a manager whose permission is revoked for the person
  (:orgA, :u_adr, 'purchase_orders:manage', false),  -- an admin whose permission is revoked for the person
  (:orgA, :u_s1,  'purchase_orders:manage', true),   -- staff granted the permission for the person
  (:orgA, :u_vg,  'purchase_orders:manage', true),   -- a viewer granted the permission for the person
  (:orgA, :u_own, 'purchase_orders:manage', false);  -- a stray row on the owner
insert into public.role_permission_overrides (organization_id, role, permission, granted) values
  (:orgD, 'manager', 'purchase_orders:manage', false),  -- managers revoked role-wide
  (:orgD, 'viewer',  'purchase_orders:manage', true);   -- viewers granted role-wide
-- The organization whose po_imports module is off.
update public.organization_modules set enabled = false where organization_id = :orgC and module_id = 'po_imports';

insert into public.warehouses (id, organization_id, name, code) values
  ('b11b0000-0000-4000-8000-0000000000f1', :orgA, 'S11B Depot A', 'S11BA'),
  ('b11b0000-0000-4000-8000-0000000000f2', :orgB, 'S11B Depot B', 'S11BB'),
  ('b11b0000-0000-4000-8000-0000000000f3', :orgC, 'S11B Depot C', 'S11BC'),
  ('b11b0000-0000-4000-8000-0000000000f4', :orgD, 'S11B Depot D', 'S11BD');
insert into public.suppliers (id, organization_id, name) values
  ('b11b0000-0000-4000-8000-000000000051', :orgA, 'S11B Supplier A'),
  ('b11b0000-0000-4000-8000-000000000052', :orgB, 'S11B Supplier B'),
  ('b11b0000-0000-4000-8000-000000000053', :orgC, 'S11B Supplier C'),
  ('b11b0000-0000-4000-8000-000000000054', :orgD, 'S11B Supplier D');
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type) values
  ('b11b0000-0000-4000-8000-000000000071', :orgA, 'b11b0000-0000-4000-8000-0000000000f1', 'S11B-A1', 'S11B Item A', 0, 'active', 'none'),
  ('b11b0000-0000-4000-8000-000000000072', :orgB, 'b11b0000-0000-4000-8000-0000000000f2', 'S11B-B1', 'S11B Item B', 0, 'active', 'none'),
  ('b11b0000-0000-4000-8000-000000000073', :orgC, 'b11b0000-0000-4000-8000-0000000000f3', 'S11B-C1', 'S11B Item C', 0, 'active', 'none'),
  ('b11b0000-0000-4000-8000-000000000074', :orgD, 'b11b0000-0000-4000-8000-0000000000f4', 'S11B-D1', 'S11B Item D', 0, 'active', 'none');

-- One import per organization, two mappings (one to change, one to remove), two
-- lines (likewise) and two objects of the bucket (likewise).
insert into public.po_imports (id, organization_id, uploaded_by, source_type, file_name, file_mime_type, file_size, storage_path, sha256, warehouse_id, vendor_id) values
  ('b11b0000-0000-4000-8000-000000000a01', :orgA, :u_own, 'csv', 'a.csv', 'text/csv', 10, 'b11b0000-0000-4000-8000-00000000000a/po-imports/b11b0000-0000-4000-8000-0000000b0001.csv', md5('s11b-a'), 'b11b0000-0000-4000-8000-0000000000f1', 'b11b0000-0000-4000-8000-000000000051'),
  ('b11b0000-0000-4000-8000-000000000a02', :orgB, :u_mb,  'csv', 'b.csv', 'text/csv', 10, 'b11b0000-0000-4000-8000-00000000000b/po-imports/b11b0000-0000-4000-8000-0000000b0002.csv', md5('s11b-b'), 'b11b0000-0000-4000-8000-0000000000f2', 'b11b0000-0000-4000-8000-000000000052'),
  ('b11b0000-0000-4000-8000-000000000a03', :orgC, :u_oc,  'csv', 'c.csv', 'text/csv', 10, 'b11b0000-0000-4000-8000-00000000000c/po-imports/b11b0000-0000-4000-8000-0000000b0003.csv', md5('s11b-c'), 'b11b0000-0000-4000-8000-0000000000f3', 'b11b0000-0000-4000-8000-000000000053'),
  ('b11b0000-0000-4000-8000-000000000a04', :orgD, :u_od,  'csv', 'd.csv', 'text/csv', 10, 'b11b0000-0000-4000-8000-00000000000d/po-imports/b11b0000-0000-4000-8000-0000000b0004.csv', md5('s11b-d'), 'b11b0000-0000-4000-8000-0000000000f4', 'b11b0000-0000-4000-8000-000000000054');
insert into public.vendor_item_mappings (id, organization_id, vendor_id, item_id, vendor_item_number) values
  ('b11b0000-0000-4000-8000-000000000b01', :orgA, 'b11b0000-0000-4000-8000-000000000051', 'b11b0000-0000-4000-8000-000000000071', 'VIN-A-U'),
  ('b11b0000-0000-4000-8000-000000000b02', :orgA, 'b11b0000-0000-4000-8000-000000000051', 'b11b0000-0000-4000-8000-000000000071', 'VIN-A-D'),
  ('b11b0000-0000-4000-8000-000000000b03', :orgB, 'b11b0000-0000-4000-8000-000000000052', 'b11b0000-0000-4000-8000-000000000072', 'VIN-B-U'),
  ('b11b0000-0000-4000-8000-000000000b04', :orgB, 'b11b0000-0000-4000-8000-000000000052', 'b11b0000-0000-4000-8000-000000000072', 'VIN-B-D'),
  ('b11b0000-0000-4000-8000-000000000b05', :orgC, 'b11b0000-0000-4000-8000-000000000053', 'b11b0000-0000-4000-8000-000000000073', 'VIN-C-U'),
  ('b11b0000-0000-4000-8000-000000000b06', :orgC, 'b11b0000-0000-4000-8000-000000000053', 'b11b0000-0000-4000-8000-000000000073', 'VIN-C-D'),
  ('b11b0000-0000-4000-8000-000000000b07', :orgD, 'b11b0000-0000-4000-8000-000000000054', 'b11b0000-0000-4000-8000-000000000074', 'VIN-D-U'),
  ('b11b0000-0000-4000-8000-000000000b08', :orgD, 'b11b0000-0000-4000-8000-000000000054', 'b11b0000-0000-4000-8000-000000000074', 'VIN-D-D');
insert into public.po_import_lines (id, po_import_id, line_number, line_type, description) values
  ('b11b0000-0000-4000-8000-000000000c01', 'b11b0000-0000-4000-8000-000000000a01', 1, 'inventory', 'Line A update'),
  ('b11b0000-0000-4000-8000-000000000c02', 'b11b0000-0000-4000-8000-000000000a01', 2, 'inventory', 'Line A delete'),
  ('b11b0000-0000-4000-8000-000000000c03', 'b11b0000-0000-4000-8000-000000000a02', 1, 'inventory', 'Line B update'),
  ('b11b0000-0000-4000-8000-000000000c04', 'b11b0000-0000-4000-8000-000000000a02', 2, 'inventory', 'Line B delete'),
  ('b11b0000-0000-4000-8000-000000000c05', 'b11b0000-0000-4000-8000-000000000a03', 1, 'inventory', 'Line C update'),
  ('b11b0000-0000-4000-8000-000000000c06', 'b11b0000-0000-4000-8000-000000000a03', 2, 'inventory', 'Line C delete'),
  ('b11b0000-0000-4000-8000-000000000c07', 'b11b0000-0000-4000-8000-000000000a04', 1, 'inventory', 'Line D update'),
  ('b11b0000-0000-4000-8000-000000000c08', 'b11b0000-0000-4000-8000-000000000a04', 2, 'inventory', 'Line D delete');
insert into storage.objects (bucket_id, name)
select 'po-imports', o.org || '/po-imports/b11b0000-0000-4000-8000-0000000e00' || o.n || (case k when 1 then '1' else '2' end) || '.csv'
  from (values ('b11b0000-0000-4000-8000-00000000000a', 1), ('b11b0000-0000-4000-8000-00000000000b', 2),
               ('b11b0000-0000-4000-8000-00000000000c', 3), ('b11b0000-0000-4000-8000-00000000000d', 4)) o(org, n),
       generate_series(1, 2) k;

create temp table fx (org uuid, uploader uuid, sup uuid, item uuid, wh uuid, imp uuid, map_u uuid, map_d uuid,
                      line_u uuid, line_d uuid, obj_u text, obj_d text,
                      other_item uuid, other_sup uuid, other_wh uuid);
insert into fx values
  (:orgA, :u_own, 'b11b0000-0000-4000-8000-000000000051', 'b11b0000-0000-4000-8000-000000000071', 'b11b0000-0000-4000-8000-0000000000f1',
   'b11b0000-0000-4000-8000-000000000a01', 'b11b0000-0000-4000-8000-000000000b01', 'b11b0000-0000-4000-8000-000000000b02',
   'b11b0000-0000-4000-8000-000000000c01', 'b11b0000-0000-4000-8000-000000000c02',
   'b11b0000-0000-4000-8000-00000000000a/po-imports/b11b0000-0000-4000-8000-0000000e0011.csv',
   'b11b0000-0000-4000-8000-00000000000a/po-imports/b11b0000-0000-4000-8000-0000000e0012.csv',
   'b11b0000-0000-4000-8000-000000000072', 'b11b0000-0000-4000-8000-000000000052', 'b11b0000-0000-4000-8000-0000000000f2'),
  (:orgB, :u_mb, 'b11b0000-0000-4000-8000-000000000052', 'b11b0000-0000-4000-8000-000000000072', 'b11b0000-0000-4000-8000-0000000000f2',
   'b11b0000-0000-4000-8000-000000000a02', 'b11b0000-0000-4000-8000-000000000b03', 'b11b0000-0000-4000-8000-000000000b04',
   'b11b0000-0000-4000-8000-000000000c03', 'b11b0000-0000-4000-8000-000000000c04',
   'b11b0000-0000-4000-8000-00000000000b/po-imports/b11b0000-0000-4000-8000-0000000e0021.csv',
   'b11b0000-0000-4000-8000-00000000000b/po-imports/b11b0000-0000-4000-8000-0000000e0022.csv',
   'b11b0000-0000-4000-8000-000000000071', 'b11b0000-0000-4000-8000-000000000051', 'b11b0000-0000-4000-8000-0000000000f1'),
  (:orgC, :u_oc, 'b11b0000-0000-4000-8000-000000000053', 'b11b0000-0000-4000-8000-000000000073', 'b11b0000-0000-4000-8000-0000000000f3',
   'b11b0000-0000-4000-8000-000000000a03', 'b11b0000-0000-4000-8000-000000000b05', 'b11b0000-0000-4000-8000-000000000b06',
   'b11b0000-0000-4000-8000-000000000c05', 'b11b0000-0000-4000-8000-000000000c06',
   'b11b0000-0000-4000-8000-00000000000c/po-imports/b11b0000-0000-4000-8000-0000000e0031.csv',
   'b11b0000-0000-4000-8000-00000000000c/po-imports/b11b0000-0000-4000-8000-0000000e0032.csv',
   'b11b0000-0000-4000-8000-000000000072', 'b11b0000-0000-4000-8000-000000000052', 'b11b0000-0000-4000-8000-0000000000f2'),
  (:orgD, :u_od, 'b11b0000-0000-4000-8000-000000000054', 'b11b0000-0000-4000-8000-000000000074', 'b11b0000-0000-4000-8000-0000000000f4',
   'b11b0000-0000-4000-8000-000000000a04', 'b11b0000-0000-4000-8000-000000000b07', 'b11b0000-0000-4000-8000-000000000b08',
   'b11b0000-0000-4000-8000-000000000c07', 'b11b0000-0000-4000-8000-000000000c08',
   'b11b0000-0000-4000-8000-00000000000d/po-imports/b11b0000-0000-4000-8000-0000000e0041.csv',
   'b11b0000-0000-4000-8000-00000000000d/po-imports/b11b0000-0000-4000-8000-0000000e0042.csv',
   'b11b0000-0000-4000-8000-000000000072', 'b11b0000-0000-4000-8000-000000000052', 'b11b0000-0000-4000-8000-0000000000f2');

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- One statement as p_as with p_sub's claims, then ALWAYS undone: 'ok:<rows>'
-- or 'ERR:<sqlstate>:<message>'.
create function pg_temp.att(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_rows bigint;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('storage.allow_delete_query', 'true', true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XS11B', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XS11B' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- One result in short form: the rows written, E for a refusal by the rule
-- (42501), or ERR:<sqlstate> for anything else.
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return split_part(v, ':', 1) || ':' || split_part(v, ':', 2);
end $$;

-- The eleven write shapes of the Data API against one organization's rows (fx),
-- as p_as with p_sub's claims, joined with '/':
--   mapping insert, update, delete;  import insert, update;
--   line insert, update, delete;  object insert, update, delete.
create function pg_temp.shapes(p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare f fx%rowtype;
begin
  select * into f from fx where org = p_org;
  return pg_temp.sh(p_as, p_sub, format($q$insert into public.vendor_item_mappings (organization_id, vendor_id, item_id, vendor_item_number) values (%L, %L, %L, 'VIN-NEW') returning id$q$, f.org, f.sup, f.item))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.vendor_item_mappings set vendor_description = 'Renamed' where id = %L$q$, f.map_u))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.vendor_item_mappings where id = %L$q$, f.map_d))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.po_imports (organization_id, uploaded_by, source_type, file_name, file_mime_type, file_size, storage_path, sha256, warehouse_id, vendor_id) values (%L, %L, 'csv', 'n.csv', 'text/csv', 10, %L, md5('s11b-new'), %L, %L) returning id$q$, f.org, f.uploader, f.org || '/po-imports/b11b0000-0000-4000-8000-0000000b00ff.csv', f.wh, f.sup))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.po_imports set display_name = 'Renamed' where id = %L$q$, f.imp))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.po_import_lines (po_import_id, line_number, line_type, description) values (%L, 900, 'inventory', 'New line') returning id$q$, f.imp))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.po_import_lines set description = 'Renamed' where id = %L$q$, f.line_u))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.po_import_lines where id = %L$q$, f.line_d))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into storage.objects (bucket_id, name) values ('po-imports', %L)$q$, f.org || '/po-imports/b11b0000-0000-4000-8000-0000000e00ff.csv'))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update storage.objects set metadata = '{}'::jsonb where bucket_id = 'po-imports' and name = %L$q$, f.obj_u))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from storage.objects where bucket_id = 'po-imports' and name = %L$q$, f.obj_d));
end $$;

-- The same, after p_prep ran, ALWAYS undone (the mutants).
create function pg_temp.shapes_after(p_prep text, p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.shapes(p_as, p_sub, p_org);
    raise exception using errcode = 'XS11B', message = 'undo';
  exception when sqlstate 'XS11B' then
    null;
  end;
  return v;
end $$;

-- One attempt after p_prep, ALWAYS undone, in short form.
create function pg_temp.sh_after(p_prep text, p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.sh(p_as, p_sub, p_sql);
    raise exception using errcode = 'XS11B', message = 'undo';
  exception when sqlstate 'XS11B' then
    null;
  end;
  return v;
end $$;

-- The rules of one table as the catalog deparses them (search_path pinned in
-- an undone block, so the text does not depend on the session). For the
-- bucket, the rules that name it.
create function pg_temp.pols(p_tbl text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform pg_temp.s6p_gate_off();
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname collate "C")
      into v
      from pg_policy pol
     where pol.polrelid = to_regclass(p_tbl)
       and (p_tbl <> 'storage.objects' or pol.polname like 'po-imports%');
    raise exception using errcode = 'XS11B', message = 'undo';
  exception when sqlstate 'XS11B' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'purchasing_write_rules' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'purchasing_write_rules' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.back0639();
    perform pg_temp.s6p_gate_off();
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XS11B', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XS11B' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected)', 'g') m), v_msg);
end $$;

-- The table locks this backend holds on the public, auth, storage and
-- realtime tables after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text, p_schemas text[]) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_sql is not null then
      execute p_sql;
    end if;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p')
       and n.nspname = any (p_schemas)
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XS11B', message = 'undo';
  exception when sqlstate 'XS11B' then
    null;
  end;
  return v;
end $$;

-- The rules as they stood before the migration, restated in an undone block
-- (the new rules dropped first, so it also runs on the state after).
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
drop policy if exists vendor_item_mappings_insert on public.vendor_item_mappings;
drop policy if exists vendor_item_mappings_update on public.vendor_item_mappings;
drop policy if exists vendor_item_mappings_delete on public.vendor_item_mappings;
drop policy if exists vim_admin_write on public.vendor_item_mappings;
create policy vim_admin_write on public.vendor_item_mappings for all to authenticated
  using ((select public.has_org_role(vendor_item_mappings.organization_id, 'manager')))
  with check ((select public.has_org_role(vendor_item_mappings.organization_id, 'manager'))
              and (select public.supplier_in_org(vendor_item_mappings.vendor_id, vendor_item_mappings.organization_id)));
drop policy if exists po_imports_insert on public.po_imports;
create policy po_imports_insert on public.po_imports for insert to authenticated
  with check (
    ((select public.has_org_role(po_imports.organization_id, 'manager'))
      or (select public.has_permission(po_imports.organization_id, 'purchase_orders:manage')))
    and (select public.warehouse_in_org(po_imports.warehouse_id, po_imports.organization_id))
    and (select public.supplier_in_org(po_imports.vendor_id, po_imports.organization_id)));
drop policy if exists po_imports_update on public.po_imports;
create policy po_imports_update on public.po_imports for update to authenticated
  using (
    (select public.has_org_role(po_imports.organization_id, 'manager'))
    or (select public.has_permission(po_imports.organization_id, 'purchase_orders:manage')))
  with check (
    ((select public.has_org_role(po_imports.organization_id, 'manager'))
      or (select public.has_permission(po_imports.organization_id, 'purchase_orders:manage')))
    and (select public.warehouse_in_org(po_imports.warehouse_id, po_imports.organization_id))
    and (select public.supplier_in_org(po_imports.vendor_id, po_imports.organization_id)));
drop policy if exists po_import_lines_write on public.po_import_lines;
create policy po_import_lines_write on public.po_import_lines for all to authenticated
  using (exists (select 1 from public.po_imports pi where pi.id = po_import_lines.po_import_id
    and ((select public.has_org_role(pi.organization_id, 'manager'))
         or (select public.has_permission(pi.organization_id, 'purchase_orders:manage')))))
  with check (exists (select 1 from public.po_imports pi where pi.id = po_import_lines.po_import_id
    and ((select public.has_org_role(pi.organization_id, 'manager'))
         or (select public.has_permission(pi.organization_id, 'purchase_orders:manage')))
    and (select public.product_group_in_org(po_import_lines.suggested_group_id, pi.organization_id))));
drop policy if exists "po-imports purchasing write" on storage.objects;
drop policy if exists "po-imports purchasing update" on storage.objects;
drop policy if exists "po-imports purchasing delete" on storage.objects;
drop policy if exists "po-imports manager write" on storage.objects;
drop policy if exists "po-imports manager update" on storage.objects;
drop policy if exists "po-imports manager delete" on storage.objects;
create policy "po-imports manager write" on storage.objects for insert to authenticated
  with check (bucket_id = 'po-imports' and (select public.has_org_role(((storage.foldername(name))[1])::uuid, 'manager')));
create policy "po-imports manager update" on storage.objects for update to authenticated
  using (bucket_id = 'po-imports' and (select public.has_org_role(((storage.foldername(name))[1])::uuid, 'manager')))
  with check (bucket_id = 'po-imports' and (select public.has_org_role(((storage.foldername(name))[1])::uuid, 'manager')));
create policy "po-imports manager delete" on storage.objects for delete to authenticated
  using (bucket_id = 'po-imports' and (select public.has_org_role(((storage.foldername(name))[1])::uuid, 'manager')))
$p$
$f$;

-- ═══ PART K: kept working ═══════════════════════════════════════════════════
select is(pg_temp.shapes('authenticated', :u_own, :orgA), '1/1/1/1/1/1/1/1/1/1/1',
  'K1: the owner (with a stray override row of granted=false) lands every write shape: mappings, imports, lines and bucket objects, RETURNING included');
select is(pg_temp.shapes('authenticated', :u_adm, :orgA), '1/1/1/1/1/1/1/1/1/1/1',
  'K2: an admin holding the default permission lands every write shape');
select is(pg_temp.shapes('authenticated', :u_m1, :orgA), '1/1/1/1/1/1/1/1/1/1/1',
  'K3: a manager holding the default permission lands every write shape');
select is(pg_temp.shapes('authenticated', :u_liv, :orgA), '1/1/1/1/1/1/1/1/1/1/1',
  'K4: a live Act-as owner seat lands every write shape');
select is(pg_temp.shapes('service_role', null, :orgA), '1/1/1/1/1/1/1/1/1/1/1',
  'K5: the service role lands every write shape');
select is(pg_temp.shapes('authenticated', :u_mb, :orgB), '1/1/1/1/1/1/1/1/1/1/1',
  'K6: the manager of another organization lands every write shape in their own');

-- ═══ PART G: the permission decides ═════════════════════════════════════════
select is(pg_temp.shapes('authenticated', :u_s1, :orgA), '1/1/1/1/1/1/1/1/1/1/1',
  'G1: staff granted purchase_orders:manage for the person land every write shape');
select is(pg_temp.shapes('authenticated', :u_vg, :orgA), '1/1/1/1/1/1/1/1/1/1/1',
  'G2: a viewer granted the permission for the person lands every write shape');
select is(pg_temp.shapes('authenticated', :u_v1, :orgD), '1/1/1/1/1/1/1/1/1/1/1',
  'G3: a viewer under a role-wide grant lands every write shape');
select is(pg_temp.shapes('authenticated', :u_m2, :orgA), 'E/0/0/1/1/1/1/1/E/0/0',
  'G4: a manager whose permission is revoked for the person writes no mapping and no bucket object (insert refused, update and delete change 0 rows); imports and lines stay with the manager-or-permission form');
select is(pg_temp.shapes('authenticated', :u_adr, :orgA), 'E/0/0/1/1/1/1/1/E/0/0',
  'G5: an admin whose permission is revoked for the person: the same');
select is(pg_temp.shapes('authenticated', :u_m3, :orgD), 'E/0/0/1/1/1/1/1/E/0/0',
  'G6: a manager under a role-wide revoke: the same');

-- ═══ PART R: refused ════════════════════════════════════════════════════════
select is(pg_temp.shapes('authenticated', :u_s2, :orgA), 'E/0/0/E/0/E/0/0/E/0/0',
  'R1: staff without the permission are refused on every write shape');
select is(pg_temp.shapes('authenticated', :u_v2, :orgA), 'E/0/0/E/0/E/0/0/E/0/0',
  'R2: a viewer without the permission is refused');
select is(pg_temp.shapes('authenticated', :u_s3, :orgD), 'E/0/0/E/0/E/0/0/E/0/0',
  'R3: staff of an organization with role-wide changes for managers and viewers are refused');
select is(pg_temp.shapes('authenticated', :u_dis, :orgA), 'E/0/0/E/0/E/0/0/E/0/0',
  'R4: a disabled manager is refused');
select is(pg_temp.shapes('authenticated', :u_exp, :orgA), 'E/0/0/E/0/E/0/0/E/0/0',
  'R5: an expired Act-as owner seat is refused');
select is(pg_temp.shapes('authenticated', :u_mb, :orgA), 'E/0/0/E/0/E/0/0/E/0/0',
  'R6: a manager of another organization is refused in this one');
select is(pg_temp.shapes('authenticated', :u_non, :orgA), 'E/0/0/E/0/E/0/0/E/0/0',
  'R7: a signed-in person who is a member of nothing is refused');
select is(pg_temp.shapes('anon', null, :orgA), 'E/0/0/E/0/E/0/0/E/0/0',
  'R8: anon is refused');
select is(pg_temp.shapes('authenticated', :u_mc, :orgC), '1/1/1/E/0/E/0/0/E/0/0',
  'R9: in an organization whose po_imports module is off a manager writes mappings (they need no module) and no import, line or bucket object');
select is(pg_temp.shapes('authenticated', :u_oc, :orgC), '1/1/1/E/0/E/0/0/E/0/0',
  'R10: the owner of that organization: the same');

-- ═══ PART C: names of another organization ══════════════════════════════════
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.vendor_item_mappings (organization_id, vendor_id, item_id, vendor_item_number) values (%L, %L, %L, 'VIN-X1')$q$,
      :orgA, 'b11b0000-0000-4000-8000-000000000051'::uuid, 'b11b0000-0000-4000-8000-000000000072'::uuid))
  || '/' || pg_temp.sh('authenticated', :u_own, format($q$insert into public.vendor_item_mappings (organization_id, vendor_id, item_id, vendor_item_number) values (%L, %L, %L, 'VIN-X2')$q$,
      :orgA, 'b11b0000-0000-4000-8000-000000000051'::uuid, 'b11b0000-0000-4000-8000-000000000072'::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.vendor_item_mappings set item_id = %L where id = 'b11b0000-0000-4000-8000-000000000b01'$q$,
      'b11b0000-0000-4000-8000-000000000072'::uuid)),
  'E/E/E',
  'C1: a mapping, inserted by a manager or by the owner or changed by a manager, names an item of the organization only');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.vendor_item_mappings (organization_id, vendor_id, item_id, vendor_item_number) values (%L, %L, %L, 'VIN-X3')$q$,
      :orgA, 'b11b0000-0000-4000-8000-000000000052'::uuid, 'b11b0000-0000-4000-8000-000000000071'::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.vendor_item_mappings set vendor_id = %L where id = 'b11b0000-0000-4000-8000-000000000b01'$q$,
      'b11b0000-0000-4000-8000-000000000052'::uuid)),
  'E/E',
  'C2: a mapping names a supplier of the organization only (insert and update)');
select is(
  pg_temp.sh('authenticated', :u_s1, format($q$update public.vendor_item_mappings set organization_id = %L where id = 'b11b0000-0000-4000-8000-000000000b01'$q$, :orgB))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.vendor_item_mappings (organization_id, vendor_id, item_id, vendor_item_number) values (%L, %L, %L, 'VIN-X4')$q$,
      :orgB, 'b11b0000-0000-4000-8000-000000000052'::uuid, 'b11b0000-0000-4000-8000-000000000072'::uuid)),
  'E/E',
  'C3: a mapping is not moved into, nor added to, an organization where the caller does not hold the permission');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.po_import_lines (po_import_id, line_number, line_type, description, item_id) values (%L, 901, 'inventory', 'x', %L)$q$,
      'b11b0000-0000-4000-8000-000000000a01'::uuid, 'b11b0000-0000-4000-8000-000000000072'::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.po_import_lines (po_import_id, line_number, line_type, description, suggested_item_id) values (%L, 902, 'inventory', 'x', %L)$q$,
      'b11b0000-0000-4000-8000-000000000a01'::uuid, 'b11b0000-0000-4000-8000-000000000072'::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.po_import_lines set item_id = %L where id = 'b11b0000-0000-4000-8000-000000000c01'$q$,
      'b11b0000-0000-4000-8000-000000000072'::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.po_import_lines set suggested_item_id = %L where id = 'b11b0000-0000-4000-8000-000000000c01'$q$,
      'b11b0000-0000-4000-8000-000000000072'::uuid)),
  'E/E/E/E',
  'C4: an import line names items and suggested items of the import''s organization only (insert and update, both columns)');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.po_import_lines (po_import_id, line_number, line_type, description, item_id, suggested_item_id) values (%L, 903, 'inventory', 'x', %L, %L) returning id$q$,
      'b11b0000-0000-4000-8000-000000000a01'::uuid, 'b11b0000-0000-4000-8000-000000000071'::uuid, 'b11b0000-0000-4000-8000-000000000071'::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.po_import_lines (po_import_id, line_number, line_type, description) values (%L, 904, 'inventory', 'x') returning id$q$,
      'b11b0000-0000-4000-8000-000000000a01'::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.po_import_lines set item_id = %L, suggested_item_id = %L where id = 'b11b0000-0000-4000-8000-000000000c01'$q$,
      'b11b0000-0000-4000-8000-000000000071'::uuid, 'b11b0000-0000-4000-8000-000000000071'::uuid)),
  '1/1/1',
  'C5: lines naming the organization''s own items, or no item, land');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.po_imports (organization_id, uploaded_by, source_type, file_name, file_mime_type, file_size, storage_path, sha256, warehouse_id, vendor_id) values (%L, %L, 'csv', 'n.csv', 'text/csv', 10, 'b11b0000-0000-4000-8000-00000000000a/po-imports/b11b0000-0000-4000-8000-0000000b00f1.csv', md5('s11b-x'), %L, %L)$q$,
      :orgA, :u_own, 'b11b0000-0000-4000-8000-0000000000f1'::uuid, 'b11b0000-0000-4000-8000-000000000052'::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.po_imports (organization_id, uploaded_by, source_type, file_name, file_mime_type, file_size, storage_path, sha256, warehouse_id, vendor_id) values (%L, %L, 'csv', 'n.csv', 'text/csv', 10, 'b11b0000-0000-4000-8000-00000000000a/po-imports/b11b0000-0000-4000-8000-0000000b00f2.csv', md5('s11b-y'), %L, %L)$q$,
      :orgA, :u_own, 'b11b0000-0000-4000-8000-0000000000f2'::uuid, 'b11b0000-0000-4000-8000-000000000051'::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.po_imports set vendor_id = %L where id = 'b11b0000-0000-4000-8000-000000000a01'$q$,
      'b11b0000-0000-4000-8000-000000000052'::uuid)),
  'E/E/E',
  'C6: an import names a supplier and a warehouse of the organization only (insert and update)');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$update public.po_imports set organization_id = %L where id = 'b11b0000-0000-4000-8000-000000000a01'$q$, :orgB))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.po_import_lines set po_import_id = %L where id = 'b11b0000-0000-4000-8000-000000000c01'$q$,
      'b11b0000-0000-4000-8000-000000000a02'::uuid)),
  'E/E',
  'C7: an import is not moved to an organization where the caller is not a manager, nor a line to its import');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.vendor_item_mappings (organization_id, vendor_id, item_id, vendor_item_number) values (%L, %L, %L, 'VIN-OK')$q$,
      :orgA, 'b11b0000-0000-4000-8000-000000000051'::uuid, 'b11b0000-0000-4000-8000-000000000071'::uuid))
  || '/' || pg_temp.sh('authenticated', :u_s1, format($q$update public.vendor_item_mappings set item_id = %L, vendor_item_number = 'VIN-OK2' where id = 'b11b0000-0000-4000-8000-000000000b01'$q$,
      'b11b0000-0000-4000-8000-000000000071'::uuid)),
  '1/1',
  'C8: a mapping naming the organization''s own supplier and item lands, as an insert by a manager and as an update by a grantee');

-- ═══ PART B: the bucket ═════════════════════════════════════════════════════
select is(
  pg_temp.sh('authenticated', :u_own, $q$insert into storage.objects (bucket_id, name) values ('po-imports', 'not-a-uuid/po-imports/b11b0000-0000-4000-8000-0000000e00aa.csv')$q$)
  || '/' || pg_temp.sh('authenticated', :u_m1, $q$insert into storage.objects (bucket_id, name) values ('po-imports', 'not-a-uuid/po-imports/b11b0000-0000-4000-8000-0000000e00ab.csv')$q$)
  || '/' || pg_temp.sh('authenticated', :u_s1, $q$insert into storage.objects (bucket_id, name) values ('po-imports', 'not-a-uuid/po-imports/b11b0000-0000-4000-8000-0000000e00ac.csv')$q$)
  || '/' || pg_temp.sh('authenticated', :u_non, $q$insert into storage.objects (bucket_id, name) values ('po-imports', '/po-imports/b11b0000-0000-4000-8000-0000000e00ad.csv')$q$),
  'E/E/E/E',
  'B1: a name whose first folder is not a uuid is refused by the rule (42501) for an owner, a manager, a grantee and a non-member, and raises no cast error');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into storage.objects (bucket_id, name) values ('po-imports', %L)$q$,
      'b11b0000-0000-4000-8000-00000000000b/po-imports/b11b0000-0000-4000-8000-0000000e00ae.csv'))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into storage.objects (bucket_id, name) values ('po-imports', %L)$q$,
      upper('b11b0000-0000-4000-8000-00000000000a') || '/po-imports/b11b0000-0000-4000-8000-0000000e00af.csv')),
  'E/E',
  'B2: another organization''s folder is refused, and so is the caller''s own organization written in capitals (the folder is compared as the lower-case text of the organization id)');
select is(
  pg_temp.sh('authenticated', :u_mc, format($q$insert into storage.objects (bucket_id, name) values ('po-imports', %L)$q$,
      'b11b0000-0000-4000-8000-00000000000c/po-imports/b11b0000-0000-4000-8000-0000000e00b0.csv'))
  || '/' || pg_temp.sh('authenticated', :u_mc, format($q$update storage.objects set metadata = '{}'::jsonb where bucket_id = 'po-imports' and name = %L$q$,
      'b11b0000-0000-4000-8000-00000000000c/po-imports/b11b0000-0000-4000-8000-0000000e0031.csv'))
  || '/' || pg_temp.sh('authenticated', :u_mc, format($q$delete from storage.objects where bucket_id = 'po-imports' and name = %L$q$,
      'b11b0000-0000-4000-8000-00000000000c/po-imports/b11b0000-0000-4000-8000-0000000e0032.csv')),
  'E/0/0',
  'B3: the organization whose po_imports module is off uploads, overwrites and removes no object');
select is(
  pg_temp.sh('authenticated', :u_s1, format($q$insert into storage.objects (bucket_id, name) values ('po-imports', %L)$q$,
      'b11b0000-0000-4000-8000-00000000000a/po-imports/b11b0000-0000-4000-8000-0000000e00b1.csv'))
  || '/' || pg_temp.sh('authenticated', :u_m2, format($q$insert into storage.objects (bucket_id, name) values ('po-imports', %L)$q$,
      'b11b0000-0000-4000-8000-00000000000a/po-imports/b11b0000-0000-4000-8000-0000000e00b2.csv')),
  '1/E',
  'B4: a grantee uploads and a member whose permission is revoked does not');
select is(
  pg_temp.sh('authenticated', :u_s2, format($q$update storage.objects set metadata = '{}'::jsonb where bucket_id = 'po-imports' and name = %L$q$,
      'b11b0000-0000-4000-8000-00000000000a/po-imports/b11b0000-0000-4000-8000-0000000e0011.csv'))
  || '/' || pg_temp.sh('authenticated', :u_s2, format($q$delete from storage.objects where bucket_id = 'po-imports' and name = %L$q$,
      'b11b0000-0000-4000-8000-00000000000a/po-imports/b11b0000-0000-4000-8000-0000000e0012.csv')),
  '0/0',
  'B5: staff without the permission overwrite and remove nothing in their organization''s folder');
select is(
  pg_temp.sh('authenticated', :u_s1, format($q$update storage.objects set name = %L where bucket_id = 'po-imports' and name = %L$q$,
      'b11b0000-0000-4000-8000-00000000000b/po-imports/b11b0000-0000-4000-8000-0000000e00b3.csv',
      'b11b0000-0000-4000-8000-00000000000a/po-imports/b11b0000-0000-4000-8000-0000000e0011.csv'))
  || '/' || pg_temp.sh('authenticated', :u_s1, format($q$update storage.objects set name = %L where bucket_id = 'po-imports' and name = %L$q$,
      'not-a-uuid/po-imports/b11b0000-0000-4000-8000-0000000e00b4.csv',
      'b11b0000-0000-4000-8000-00000000000a/po-imports/b11b0000-0000-4000-8000-0000000e0011.csv')),
  'E/E',
  'B6: an object is not renamed into another organization''s folder or into a folder that is not a uuid');

-- ═══ PART S: reads are unchanged ════════════════════════════════════════════
create function pg_temp.counts(p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    perform set_config('role', 'authenticated', true);
    select (select count(*) from public.vendor_item_mappings where organization_id = p_org)::text
        || '/' || (select count(*) from public.po_imports where organization_id = p_org)::text
        || '/' || (select count(*) from public.po_import_lines l join public.po_imports i on i.id = l.po_import_id where i.organization_id = p_org)::text
        || '/' || (select count(*) from storage.objects where bucket_id = 'po-imports' and name like p_org::text || '/%')::text into v;
    raise exception using errcode = 'XS11B', message = 'undo';
  exception when sqlstate 'XS11B' then
    null;
  end;
  return v;
end $$;
create function pg_temp.counts_after(p_prep text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.counts(p_sub, p_org);
    raise exception using errcode = 'XS11B', message = 'undo';
  exception when sqlstate 'XS11B' then
    null;
  end;
  return v;
end $$;
select is(pg_temp.counts(:u_m1, :orgA), '2/1/2/2',
  'S1: a manager reads both mappings, the import, both lines and both bucket objects of the organization');
select is(pg_temp.counts(:u_m2, :orgA) || '/' || pg_temp.counts(:u_s2, :orgA) || '/' || pg_temp.counts(:u_v2, :orgA),
  '2/1/2/2/2/1/2/2/2/1/2/2',
  'S2: a manager whose permission is revoked, staff and a viewer read as many as the manager');
select is(pg_temp.counts(:u_mc, :orgC) || '/' || pg_temp.counts(:u_non, :orgA),
  '2/1/2/2/0/0/0/0',
  'S3: members of the organization whose module is off still read their rows; a non-member reads none');
select is(pg_temp.counts(:u_m1, :orgB), '0/0/0/0',
  'S4: a manager reads nothing of another organization');

-- ═══ PART T: the rules, the helpers, triggers, grants, comments ═════════════
select is(pg_temp.pols('public.vendor_item_mappings'), $t$vendor_item_mappings_delete|d|true|authenticated|(organization_id IN ( SELECT rls_orgs_with_permission('purchase_orders:manage'::text) AS rls_orgs_with_permission))|-
vendor_item_mappings_insert|a|true|authenticated|-|((organization_id IN ( SELECT rls_orgs_with_permission('purchase_orders:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT supplier_in_org(vendor_item_mappings.vendor_id, vendor_item_mappings.organization_id) AS supplier_in_org) AND ( SELECT item_in_org(vendor_item_mappings.item_id, vendor_item_mappings.organization_id) AS item_in_org))
vendor_item_mappings_update|w|true|authenticated|(organization_id IN ( SELECT rls_orgs_with_permission('purchase_orders:manage'::text) AS rls_orgs_with_permission))|((organization_id IN ( SELECT rls_orgs_with_permission('purchase_orders:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT supplier_in_org(vendor_item_mappings.vendor_id, vendor_item_mappings.organization_id) AS supplier_in_org) AND ( SELECT item_in_org(vendor_item_mappings.item_id, vendor_item_mappings.organization_id) AS item_in_org))
vim_select|r|true|public|(EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.organization_id = vendor_item_mappings.organization_id) AND (m.accepted_at IS NOT NULL))))|-$t$,
  'T1: vendor_item_mappings holds insert, update and delete rules on the hashed permission term (supplier and item terms in both checks) and vim_select as its one read rule');
select is(pg_temp.pols('public.po_imports'), $t$po_imports_insert|a|true|authenticated|-|((( SELECT has_org_role(po_imports.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(po_imports.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND ( SELECT warehouse_in_org(po_imports.warehouse_id, po_imports.organization_id) AS warehouse_in_org) AND ( SELECT supplier_in_org(po_imports.vendor_id, po_imports.organization_id) AS supplier_in_org) AND (organization_id IN ( SELECT rls_orgs_with_module('po_imports'::text) AS rls_orgs_with_module)))
po_imports_select|r|true|public|(EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.organization_id = po_imports.organization_id) AND (m.accepted_at IS NOT NULL))))|-
po_imports_update|w|true|authenticated|((( SELECT has_org_role(po_imports.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(po_imports.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('po_imports'::text) AS rls_orgs_with_module)))|((( SELECT has_org_role(po_imports.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(po_imports.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND ( SELECT warehouse_in_org(po_imports.warehouse_id, po_imports.organization_id) AS warehouse_in_org) AND ( SELECT supplier_in_org(po_imports.vendor_id, po_imports.organization_id) AS supplier_in_org) AND (organization_id IN ( SELECT rls_orgs_with_module('po_imports'::text) AS rls_orgs_with_module)))$t$,
  'T2: po_imports_insert and po_imports_update restate the manager-or-permission term, the warehouse and supplier terms and the hashed module term, whole; po_imports_select is unchanged');
select is(pg_temp.pols('public.po_import_lines'), $t$po_import_lines_select|r|true|public|(EXISTS ( SELECT 1
   FROM po_imports i
  WHERE ((i.id = po_import_lines.po_import_id) AND (EXISTS ( SELECT 1
           FROM organization_members m
          WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.organization_id = i.organization_id) AND (m.accepted_at IS NOT NULL)))))))|-
po_import_lines_write|*|true|authenticated|(EXISTS ( SELECT 1
   FROM po_imports pi
  WHERE ((pi.id = po_import_lines.po_import_id) AND (( SELECT has_org_role(pi.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(pi.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (pi.organization_id IN ( SELECT rls_orgs_with_module('po_imports'::text) AS rls_orgs_with_module)))))|(EXISTS ( SELECT 1
   FROM po_imports pi
  WHERE ((pi.id = po_import_lines.po_import_id) AND (( SELECT has_org_role(pi.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT has_permission(pi.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (pi.organization_id IN ( SELECT rls_orgs_with_module('po_imports'::text) AS rls_orgs_with_module)) AND ( SELECT product_group_in_org(po_import_lines.suggested_group_id, pi.organization_id) AS product_group_in_org) AND ( SELECT item_in_org(po_import_lines.item_id, pi.organization_id) AS item_in_org) AND ( SELECT item_in_org(po_import_lines.suggested_item_id, pi.organization_id) AS item_in_org))))$t$,
  'T3: po_import_lines_write carries the writer term and the hashed module term in USING and in WITH CHECK, and the group and two item terms in WITH CHECK; po_import_lines_select is unchanged');
select is(pg_temp.pols('storage.objects'), $t$po-imports authenticated read|r|true|authenticated|((bucket_id = 'po-imports'::text) AND ( SELECT is_org_member(((storage.foldername(objects.name))[1])::uuid) AS is_org_member))|-
po-imports purchasing delete|d|true|authenticated|((bucket_id = 'po-imports'::text) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_permission('purchase_orders:manage'::text) o(o))) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_module('po_imports'::text) o(o))))|-
po-imports purchasing update|w|true|authenticated|((bucket_id = 'po-imports'::text) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_permission('purchase_orders:manage'::text) o(o))) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_module('po_imports'::text) o(o))))|((bucket_id = 'po-imports'::text) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_permission('purchase_orders:manage'::text) o(o))) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_module('po_imports'::text) o(o))))
po-imports purchasing write|a|true|authenticated|-|((bucket_id = 'po-imports'::text) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_permission('purchase_orders:manage'::text) o(o))) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_module('po_imports'::text) o(o))))$t$,
  'T4: the po-imports bucket holds its unchanged read rule and the purchasing write, update and delete rules, which compare the first folder as text');
select is(
  (select string_agg(p.oid::regprocedure::text || '=' || md5(p.prosrc) || ':' || p.prosecdef::text || ':' || pg_get_userbyid(p.proowner) || ':' || p.proconfig::text, E'\n' order by p.oid::regprocedure::text)
     from pg_proc p
    where p.oid in ('public.has_org_role(uuid,text)'::regprocedure, 'public.has_permission(uuid,text)'::regprocedure,
                    'public.is_org_member(uuid)'::regprocedure, 'public.module_enabled(uuid,text)'::regprocedure,
                    'public.warehouse_in_org(uuid,uuid)'::regprocedure, 'public.supplier_in_org(uuid,uuid)'::regprocedure,
                    'public.item_in_org(uuid,uuid)'::regprocedure, 'public.product_group_in_org(uuid,uuid)'::regprocedure,
                    'public.rls_orgs_with_permission(text)'::regprocedure, 'public.rls_orgs_with_module(text)'::regprocedure)),
  E'has_org_role(uuid,text)=10422b29a6e15acd003d4f11ed28e90c:true:postgres:{search_path=public}\n'
  'has_permission(uuid,text)=cc0accdad7e2fdf4f88aa82aa887e85f:true:postgres:{search_path=public}\n'
  'is_org_member(uuid)=76492a6556e9f6a7c33d942aa9726f9f:true:postgres:{search_path=public}\n'
  'item_in_org(uuid,uuid)=28a1ed8cd1c2adec840215fd94ed5db1:true:postgres:{search_path=public}\n'
  'module_enabled(uuid,text)=df3260cbcd15f986798e5377d1e95dce:true:postgres:{"search_path=public, pg_temp"}\n'
  'product_group_in_org(uuid,uuid)=50312ed897995c458d09bc8ca08888e3:true:postgres:{search_path=public}\n'
  'rls_orgs_with_module(text)=ffe58d14e55e62bf5c8e98e67b1d3659:true:postgres:{"search_path=\\"\\""}\n'
  'rls_orgs_with_permission(text)=c346a5c3447b75be554030c0e505a497:true:postgres:{"search_path=\\"\\""}\n'
  'supplier_in_org(uuid,uuid)=e94f196ff88c5b272b8c974ff861d62d:true:postgres:{search_path=public}\n'
  'warehouse_in_org(uuid,uuid)=f2be5534bb6d64be28a9ee2dacc3d46d:true:postgres:{search_path=public}',
  'T5: the ten helper bodies the rules call are the ones the migration was written against (md5, definer, owner, search_path)');
select is(
  (select string_agg(c.relname || '=' || x.trg, E'\n' order by c.relname)
     from (select t.tgrelid, string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C") as trg
             from pg_trigger t where not t.tgisinternal group by t.tgrelid) x
     join pg_class c on c.oid = x.tgrelid
    where c.oid in ('public.vendor_item_mappings'::regclass, 'public.po_imports'::regclass, 'public.po_import_lines'::regclass)),
  E'po_import_lines=po_import_lines_updated_at:O\n'
  'po_imports=po_imports_updated_at:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O\n'
  'vendor_item_mappings=vendor_item_mappings_updated_at:O',
  'T6: the triggers of the three tables are unchanged');
select is(
  (select string_agg(r.role || '.' || c.t || '=' || has_table_privilege(r.role, 'public.' || c.t, 'select')::text || has_table_privilege(r.role, 'public.' || c.t, 'insert')::text
                     || has_table_privilege(r.role, 'public.' || c.t, 'update')::text || has_table_privilege(r.role, 'public.' || c.t, 'delete')::text, ' ' order by c.t collate "C", r.role collate "C")
     from (values ('anon'), ('authenticated'), ('service_role')) r(role), (values ('vendor_item_mappings'), ('po_imports'), ('po_import_lines')) c(t)),
  'anon.po_import_lines=truetruetruetrue authenticated.po_import_lines=truetruetruetrue service_role.po_import_lines=truetruetruetrue '
  'anon.po_imports=truetruetruetrue authenticated.po_imports=truetruetruetrue service_role.po_imports=truetruetruetrue '
  'anon.vendor_item_mappings=truetruetruetrue authenticated.vendor_item_mappings=truetruetruetrue service_role.vendor_item_mappings=truetruetruetrue',
  'T7: the privileges of anon, authenticated and service_role on the three tables are unchanged');
select is(
  (select string_agg(c.relname || '.' || pol.polname, ', ' order by c.relname, pol.polname collate "C")
     from pg_policy pol join pg_class c on c.oid = pol.polrelid
     join pg_description d on d.objoid = pol.oid and d.classoid = 'pg_policy'::regclass
    where c.oid in ('public.vendor_item_mappings'::regclass, 'public.po_imports'::regclass, 'public.po_import_lines'::regclass)
      and d.description like 'S11-B:%'),
  'po_import_lines.po_import_lines_write, po_imports.po_imports_insert, po_imports.po_imports_update, vendor_item_mappings.vendor_item_mappings_delete, vendor_item_mappings.vendor_item_mappings_insert, vendor_item_mappings.vendor_item_mappings_update',
  'T8: each of the six rules this migration writes carries its comment');
select is(
  (select string_agg(d.role, ',' order by d.role collate "C") from public.role_default_permissions d where d.permission = 'purchase_orders:manage'),
  'admin,manager',
  'T9: the admin and manager roles hold purchase_orders:manage by default (the owner holds every permission by role)');
select is(
  (select enabled::text from public.organization_modules where organization_id = :orgA and module_id = 'po_imports')
  || '/' || (select enabled::text from public.organization_modules where organization_id = :orgC and module_id = 'po_imports'),
  'true/false',
  'T10: an organization created now has the po_imports module on, and the fixture turned it off in organization C');
select is(
  (select count(*)::text from pg_policy pol where pol.polrelid in ('public.vendor_item_mappings'::regclass, 'public.po_imports'::regclass, 'public.po_import_lines'::regclass) and pol.polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete'))
  || '/' || (select count(*)::text from pg_policy pol where pol.polrelid = 'storage.objects'::regclass and pol.polname like 'po-imports%'),
  '9/4',
  'T11: nine rules on the three tables (four on mappings, three on imports, two on lines) and four on the bucket');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('$pre_s11b$')::text || '/' || pg_temp.mig_count('$lock_s11b$')::text || '/' || pg_temp.mig_count('post_s11b')::text,
  '2/1/2',
  'P0: the CLI recorded the migration''s two preflight blocks, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre_s11b$', null),
  '55000:s11b_preflight:new_rules exists, objects(policies) drifted, po_import_lines(policies) drifted, po_imports(policies) drifted, vendor_item_mappings(policies) drifted',
  'P1: run again after the migration, the preflight stops before changing anything (55000): the rules are no longer the ones it replaces and the names it creates exist');
select is(
  pg_temp.try_block('$pre_s11b$', pg_temp.pre_state()),
  'ok',
  'P2: on the rules before the migration the preflight passes (both blocks)');
select is(
  pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;
drop policy vim_select on public.vendor_item_mappings;
create policy vim_select on public.vendor_item_mappings for select using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;
create policy zz_probe on public.po_imports for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;
drop policy po_import_lines_select on public.po_import_lines$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;
drop policy vim_admin_write on public.vendor_item_mappings;
create policy vim_admin_write on public.vendor_item_mappings for all to authenticated
  using ((select public.has_org_role(vendor_item_mappings.organization_id, 'manager')))
  with check ((select public.has_org_role(vendor_item_mappings.organization_id, 'admin'))
              and (select public.supplier_in_org(vendor_item_mappings.vendor_id, vendor_item_mappings.organization_id)))$x$),
  '55000:s11b_preflight:vendor_item_mappings(policies) drifted / '
  '55000:s11b_preflight:po_imports(policies) drifted / '
  '55000:s11b_preflight:po_import_lines(policies) drifted / '
  '55000:s11b_preflight:vendor_item_mappings(policies) drifted',
  'P3: a changed read rule, an extra rule, a missing rule or a changed write expression on a table stops the preflight and names the table');
select is(
  pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;
drop policy "po-imports manager delete" on storage.objects;
create policy "po-imports manager delete" on storage.objects for delete to authenticated
  using (bucket_id = 'po-imports' and (select public.has_org_role(((storage.foldername(name))[1])::uuid, 'admin')))$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;
create policy "zz probe" on storage.objects for select to authenticated using (bucket_id = 'po-imports')$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;
drop policy "po-imports manager write" on storage.objects$x$),
  '55000:s11b_preflight:objects(policies) drifted / '
  '55000:s11b_preflight:objects(policies) drifted / '
  '55000:s11b_preflight:objects(policies) drifted',
  'P4: a changed bucket rule, an extra rule naming the bucket (whatever its name) or a missing bucket rule stops the preflight');
select is(
  pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;
create or replace function public.item_in_org(p_item_id uuid, p_org_id uuid) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;
create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;alter function public.has_org_role(uuid, text) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;alter function public.rls_orgs_with_module(text) set search_path = public$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;alter function public.module_enabled(uuid, text) set search_path = public$x$),
  '55000:s11b_preflight:public.item_in_org(uuid,uuid) drifted / '
  '55000:s11b_preflight:public.has_permission(uuid,text) drifted / '
  '55000:s11b_preflight:public.has_org_role(uuid,text) drifted / '
  '55000:s11b_preflight:public.rls_orgs_with_module(text) drifted / '
  '55000:s11b_preflight:public.module_enabled(uuid,text) drifted',
  'P5: a changed body, security mode or search_path on a helper the rules call stops the preflight');
select is(
  pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'manager' and permission = 'purchase_orders:manage'$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'admin' and permission = 'purchase_orders:manage'$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('staff', 'purchase_orders:manage')$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('owner', 'purchase_orders:manage')$x$),
  '55000:s11b_preflight:role_default_permissions drifted / 55000:s11b_preflight:role_default_permissions drifted / '
  '55000:s11b_preflight:role_default_permissions drifted / 55000:s11b_preflight:role_default_permissions drifted',
  'P6: the preflight stops unless the admin and manager roles hold purchase_orders:manage by default and no other role does (the guard against leaving the managers without it)');
select is(
  pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;alter table public.po_imports force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;alter table public.vendor_item_mappings disable row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;alter table public.po_import_lines force row level security$x$),
  '55000:s11b_preflight:public.po_imports(rls) drifted / 55000:s11b_preflight:public.vendor_item_mappings(rls) drifted / 55000:s11b_preflight:public.po_import_lines(rls) drifted',
  'P7: forced or disabled row level security stops the preflight');
select is(
  pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;create trigger zz_probe before insert on public.vendor_item_mappings for each row execute function public.tg_inventory_items_guard()$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;alter table public.po_imports disable trigger po_imports_updated_at$x$),
  '55000:s11b_preflight:triggers drifted / 55000:s11b_preflight:triggers drifted',
  'P8: an extra or a disabled trigger on the tables stops the preflight');
select is(
  pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;revoke insert on public.po_import_lines from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;revoke delete on public.vendor_item_mappings from anon$x$),
  '55000:s11b_preflight:privileges drifted / 55000:s11b_preflight:privileges drifted',
  'P9: privileges other than the ones this migration expects stop the preflight');
select is(
  pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;revoke execute on function public.rls_orgs_with_permission(text) from public, authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;revoke execute on function public.item_in_org(uuid, uuid) from public, authenticated$x$),
  '55000:s11b_preflight:public.rls_orgs_with_permission(text) drifted / 55000:s11b_preflight:public.item_in_org(uuid,uuid) drifted',
  'P10: a helper that the signed-in role may not execute stops the preflight (the rules run as the writer)');
select is(
  pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;alter function public.supplier_in_org(uuid, uuid) rename to supplier_in_org_gone$x$),
  '55000:s11b_preflight:po_imports(policies) drifted, public.supplier_in_org(uuid,uuid) missing, vendor_item_mappings(policies) drifted',
  'P11: a missing helper stops the preflight');
select is(
  pg_temp.try_block('$pre_s11b$', pg_temp.pre_state() || $x$;comment on table public.po_imports is 'unrelated change'$x$),
  'ok',
  'P12: a change the rules do not depend on does not stop the preflight');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public', 'auth', 'storage', 'realtime']) || ' / '
  || pg_temp.locks_after(pg_temp.mig('$lock_s11b$'), array['public', 'auth', 'storage', 'realtime']),
  'none / ' || (
    select string_agg(n.nspname || '.' || c.relname || '=AccessExclusiveLock', ', ' order by n.nspname, c.relname)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p')
       and c.oid in (select to_regclass(x) from (
             select jsonb_array_elements_text(current_setting('supautils.policy_grants')::jsonb -> current_user::text) as x
             union select 'public.vendor_item_mappings' union select 'public.po_imports'
             union select 'public.po_import_lines' union select 'storage.objects') l)),
  'A1: the lock prelude takes ACCESS EXCLUSIVE on the three tables, storage.objects and every existing table supautils.policy_grants lists for the role, and nothing before it');
select is(
  pg_temp.try_block('post_s11b', null),
  'ok',
  'A2: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('post_s11b', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('post_s11b', $$revoke delete on public.po_imports from authenticated$$)
  || ' / ' || pg_temp.try_block('post_s11b', $$comment on policy po_imports_insert on public.po_imports is null$$)
  || ' / ' || pg_temp.try_block('post_s11b', $y$create or replace function public.item_in_org(p_item_id uuid, p_org_id uuid) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$y$)
  || ' / ' || pg_temp.try_block('post_s11b', $$alter table public.po_import_lines disable trigger po_import_lines_updated_at$$)
  || ' / ' || pg_temp.try_block('post_s11b', $$drop policy "po-imports authenticated read" on storage.objects$$)
  || ' / ' || pg_temp.try_block('post_s11b', $$delete from public.role_default_permissions where role = 'manager' and permission = 'purchase_orders:manage'$$),
  '55000:s11b_postcheck:comments drifted, objects(policies) drifted, po_import_lines(policies) drifted, po_imports(policies) drifted, vendor_item_mappings(policies) drifted / '
  '55000:s11b_postcheck:privileges drifted / '
  '55000:s11b_postcheck:comments drifted / '
  '55000:s11b_postcheck:public.item_in_org(uuid,uuid) drifted / '
  '55000:s11b_postcheck:triggers drifted / '
  '55000:s11b_postcheck:objects(policies) drifted / '
  '55000:s11b_postcheck:role_default_permissions drifted',
  'A3: the post-check stops the file when a rule, a comment, a helper, a trigger, the bucket or the default permissions are not as the migration intends');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after the migration.
select is(
  pg_temp.shapes_after($x$
drop policy if exists vendor_item_mappings_insert on public.vendor_item_mappings;
create policy vendor_item_mappings_insert on public.vendor_item_mappings for insert to authenticated
  with check ((select public.supplier_in_org(vendor_item_mappings.vendor_id, vendor_item_mappings.organization_id))
          and (select public.item_in_org(vendor_item_mappings.item_id, vendor_item_mappings.organization_id))
          and (select public.is_org_member(vendor_item_mappings.organization_id)))$x$, 'authenticated', :u_m2, :orgA),
  '1/0/0/1/1/1/1/1/E/0/0',
  'X1: a mutant insert rule without the permission term lets the member whose permission is revoked add a mapping (the term is what refuses G4)');
select is(
  pg_temp.sh_after($x$
drop policy if exists vendor_item_mappings_insert on public.vendor_item_mappings;
create policy vendor_item_mappings_insert on public.vendor_item_mappings for insert to authenticated
  with check (vendor_item_mappings.organization_id in (select public.rls_orgs_with_permission('purchase_orders:manage'))
          and (select public.supplier_in_org(vendor_item_mappings.vendor_id, vendor_item_mappings.organization_id)))$x$,
    'authenticated', :u_m1, format($q$insert into public.vendor_item_mappings (organization_id, vendor_id, item_id, vendor_item_number) values (%L, %L, %L, 'VIN-X5')$q$,
      :orgA, 'b11b0000-0000-4000-8000-000000000051'::uuid, 'b11b0000-0000-4000-8000-000000000072'::uuid)),
  '1',
  'X2: a mutant insert rule without the item term lets a mapping name another organization''s item (C1 proves the term is kept)');
select is(
  pg_temp.sh_after($x$
drop policy if exists vendor_item_mappings_update on public.vendor_item_mappings;
create policy vendor_item_mappings_update on public.vendor_item_mappings for update to authenticated
  using (vendor_item_mappings.organization_id in (select public.rls_orgs_with_permission('purchase_orders:manage')))
  with check (true);
drop policy vim_select on public.vendor_item_mappings;
create policy vim_select on public.vendor_item_mappings for select to authenticated using (true)$x$,
    'authenticated', :u_s1, format($q$update public.vendor_item_mappings set organization_id = %L where id = 'b11b0000-0000-4000-8000-000000000b01'$q$, :orgB)),
  '1',
  'X3: a mutant update rule whose WITH CHECK asks nothing moves a mapping to another organization (the WITH CHECK is what refuses C3)');
select is(
  pg_temp.sh_after($x$
drop policy if exists po_imports_insert on public.po_imports;
create policy po_imports_insert on public.po_imports for insert to authenticated
  with check (((select public.has_org_role(po_imports.organization_id, 'manager'))
               or (select public.has_permission(po_imports.organization_id, 'purchase_orders:manage')))
          and (select public.warehouse_in_org(po_imports.warehouse_id, po_imports.organization_id))
          and (select public.supplier_in_org(po_imports.vendor_id, po_imports.organization_id)))$x$,
    'authenticated', :u_mc, format($q$insert into public.po_imports (organization_id, uploaded_by, source_type, file_name, file_mime_type, file_size, storage_path, sha256, warehouse_id, vendor_id) values (%L, %L, 'csv', 'n.csv', 'text/csv', 10, 'b11b0000-0000-4000-8000-00000000000c/po-imports/b11b0000-0000-4000-8000-0000000b00f3.csv', md5('s11b-m'), %L, %L)$q$,
      :orgC, :u_oc, 'b11b0000-0000-4000-8000-0000000000f3'::uuid, 'b11b0000-0000-4000-8000-000000000053'::uuid)),
  '1',
  'X4: a mutant import insert rule without the module term lets the organization whose module is off add an import');
select is(
  pg_temp.sh_after($x$
drop policy if exists po_import_lines_write on public.po_import_lines;
create policy po_import_lines_write on public.po_import_lines for all to authenticated
  using (exists (select 1 from public.po_imports pi where pi.id = po_import_lines.po_import_id
    and ((select public.has_org_role(pi.organization_id, 'manager')) or (select public.has_permission(pi.organization_id, 'purchase_orders:manage')))
    and pi.organization_id in (select public.rls_orgs_with_module('po_imports'))))
  with check (exists (select 1 from public.po_imports pi where pi.id = po_import_lines.po_import_id
    and ((select public.has_org_role(pi.organization_id, 'manager')) or (select public.has_permission(pi.organization_id, 'purchase_orders:manage')))
    and pi.organization_id in (select public.rls_orgs_with_module('po_imports'))
    and (select public.product_group_in_org(po_import_lines.suggested_group_id, pi.organization_id))
    and (select public.item_in_org(po_import_lines.item_id, pi.organization_id))))$x$,
    'authenticated', :u_m1, format($q$insert into public.po_import_lines (po_import_id, line_number, line_type, description, suggested_item_id) values (%L, 905, 'inventory', 'x', %L)$q$,
      'b11b0000-0000-4000-8000-000000000a01'::uuid, 'b11b0000-0000-4000-8000-000000000072'::uuid)),
  '1',
  'X5: a mutant lines rule without the suggested-item term lets a line suggest another organization''s item (C4 proves the term is kept)');
select is(
  pg_temp.sh_after($x$
drop policy if exists po_import_lines_write on public.po_import_lines;
create policy po_import_lines_write on public.po_import_lines for all to authenticated
  using (exists (select 1 from public.po_imports pi where pi.id = po_import_lines.po_import_id
    and ((select public.has_org_role(pi.organization_id, 'manager')) or (select public.has_permission(pi.organization_id, 'purchase_orders:manage')))))
  with check (exists (select 1 from public.po_imports pi where pi.id = po_import_lines.po_import_id
    and ((select public.has_org_role(pi.organization_id, 'manager')) or (select public.has_permission(pi.organization_id, 'purchase_orders:manage')))
    and (select public.product_group_in_org(po_import_lines.suggested_group_id, pi.organization_id))
    and (select public.item_in_org(po_import_lines.item_id, pi.organization_id))
    and (select public.item_in_org(po_import_lines.suggested_item_id, pi.organization_id))))$x$,
    'authenticated', :u_mc, format($q$insert into public.po_import_lines (po_import_id, line_number, line_type, description) values (%L, 906, 'inventory', 'x')$q$,
      'b11b0000-0000-4000-8000-000000000a03'::uuid)),
  '1',
  'X6: a mutant lines rule without the module term lets the organization whose module is off add a line');
select is(
  pg_temp.sh_after($x$
drop policy if exists "po-imports purchasing write" on storage.objects;
create policy "po-imports purchasing write" on storage.objects for insert to authenticated
  with check (objects.bucket_id = 'po-imports'
          and (select public.has_org_role(((storage.foldername(objects.name))[1])::uuid, 'manager'))
          and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('po_imports') o))$x$,
    'authenticated', :u_own, $q$insert into storage.objects (bucket_id, name) values ('po-imports', 'not-a-uuid/po-imports/b11b0000-0000-4000-8000-0000000e00cc.csv')$q$),
  'ERR:22P02',
  'X7: a mutant bucket rule that casts the first folder to a uuid raises the cast error for a name that is not a uuid (B1 proves the text comparison)');
select is(
  pg_temp.sh_after($x$
drop policy if exists "po-imports purchasing write" on storage.objects;
create policy "po-imports purchasing write" on storage.objects for insert to authenticated
  with check (objects.bucket_id = 'po-imports'
          and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('purchase_orders:manage') o))$x$,
    'authenticated', :u_mc, format($q$insert into storage.objects (bucket_id, name) values ('po-imports', %L)$q$,
      'b11b0000-0000-4000-8000-00000000000c/po-imports/b11b0000-0000-4000-8000-0000000e00cd.csv')),
  '1',
  'X8: a mutant bucket rule without the module term lets the organization whose module is off upload');
select is(
  pg_temp.sh_after(pg_temp.pre_state() || $x$;
alter policy po_import_lines_write on public.po_import_lines
  with check (exists (select 1 from public.po_imports pi where pi.id = po_import_lines.po_import_id
    and ((select public.has_org_role(pi.organization_id, 'manager')) or (select public.has_permission(pi.organization_id, 'purchase_orders:manage')))
    and pi.organization_id in (select public.rls_orgs_with_module('po_imports'))))$x$,
    'authenticated', :u_mc, $q$delete from public.po_import_lines where id = 'b11b0000-0000-4000-8000-000000000c06'$q$),
  '1',
  'X9: restating only WITH CHECK (an ALTER POLICY) leaves USING as it was, so the organization whose module is off removes a line (each clause is restated whole)');
select is(
  pg_temp.counts_after($x$drop policy vim_select on public.vendor_item_mappings$x$, :u_m1, :orgA),
  '0/1/2/2',
  'X10: without vim_select a manager reads no mapping (the read rule, not the write rules, shows the rows); imports, lines and objects are read through their own rules');
select is(
  pg_temp.sh_after($x$
drop policy if exists vendor_item_mappings_delete on public.vendor_item_mappings;
create policy vendor_item_mappings_delete on public.vendor_item_mappings for delete to authenticated
  using ((select public.is_org_member(vendor_item_mappings.organization_id)))$x$,
    'authenticated', :u_s2, $q$delete from public.vendor_item_mappings where id = 'b11b0000-0000-4000-8000-000000000b02'$q$),
  '1',
  'X11: a mutant delete rule that asks only membership lets staff without the permission remove a mapping');
select is(
  pg_temp.sh_after($x$
drop policy if exists "po-imports purchasing delete" on storage.objects;
create policy "po-imports purchasing delete" on storage.objects for delete to authenticated
  using (objects.bucket_id = 'po-imports'
         and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('po_imports') o))$x$,
    'authenticated', :u_s2, format($q$delete from storage.objects where bucket_id = 'po-imports' and name = %L$q$,
      'b11b0000-0000-4000-8000-00000000000a/po-imports/b11b0000-0000-4000-8000-0000000e0012.csv')),
  '1',
  'X12: a mutant bucket delete rule without the permission term lets staff without it remove an object');
select is(
  pg_temp.sh_after($x$
drop policy if exists po_imports_update on public.po_imports;
create policy po_imports_update on public.po_imports for update to authenticated
  using ((select public.has_org_role(po_imports.organization_id, 'manager'))
         or (select public.has_permission(po_imports.organization_id, 'purchase_orders:manage')))
  with check (((select public.has_org_role(po_imports.organization_id, 'manager'))
               or (select public.has_permission(po_imports.organization_id, 'purchase_orders:manage')))
          and (select public.warehouse_in_org(po_imports.warehouse_id, po_imports.organization_id))
          and (select public.supplier_in_org(po_imports.vendor_id, po_imports.organization_id))
          and po_imports.organization_id in (select public.rls_orgs_with_module('po_imports')))$x$,
    'authenticated', :u_mc, $q$update public.po_imports set display_name = 'Renamed' where id = 'b11b0000-0000-4000-8000-000000000a03'$q$),
  'E',
  'X13: a mutant import update rule whose USING lacks the module term lets the row through to the check, which refuses (the real rule changes 0 rows, R9)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.vendor_item_mappings where organization_id in (:orgA, :orgB, :orgC, :orgD))
  || '/' || (select count(*)::text from public.po_imports where organization_id in (:orgA, :orgB, :orgC, :orgD))
  || '/' || (select count(*)::text from public.po_import_lines l join public.po_imports i on i.id = l.po_import_id where i.organization_id in (:orgA, :orgB, :orgC, :orgD))
  || '/' || (select count(*)::text from storage.objects where bucket_id = 'po-imports' and name like 'b11b0000-%')
  || '/' || (select vendor_description is null from public.vendor_item_mappings where id = 'b11b0000-0000-4000-8000-000000000b01')::text,
  '8/4/8/8/true',
  'Z1: the undone attempts changed no row');

select * from finish();
rollback;
