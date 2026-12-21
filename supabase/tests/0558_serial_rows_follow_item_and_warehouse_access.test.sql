-- supabase/tests/0558_serial_rows_follow_item_and_warehouse_access.test.sql
-- Proves migration 0558 (serial numbers follow the item and the warehouse).
--
-- public.serial_registry has one rule per command. A member reads a serial row
-- only when they may read its warehouse and may open its item; staff rank or
-- above writes a serial row only when they may write to its warehouse and
-- may change its item; manager rank and above pass the warehouse terms; an
-- item named by a row must be one of the row's own organization. The old rule
-- for all commands is gone (a rule for all commands also answers reads). The
-- permission items:update is NOT part of the rule (test 0514 X1).
--
-- PART S  (S1-S4)    Reads: the rows each member sees.
-- PART W  (W1-W8)    Writes: insert, change and remove, per member kind.
-- PART K  (K1-K7)    Kept working: the writes the phone's older versions send
--                    (insert without RETURNING; change and remove with
--                    RETURNING; the reads), run under the old rules and under
--                    the new ones, give the same answer for a member who has
--                    the item's and the warehouse's access; the receipt
--                    functions post and reverse serial numbers as a manager;
--                    a manager whose items:update is restricted still writes.
-- PART E  (E1-E5)    The read rule's membership and warehouse terms (set helpers,
--                    asked once per statement) against the per-row gates they
--                    replace: same answer for every kind of member.
-- PART T  (T1-T9)    The rules as the catalog deparses them, helper bodies,
--                    trigger, grants, comments.
-- PART P  (P0-P8)    The migration's own preflight, replayed from the
--                    statements the CLI recorded.
-- PART A  (A1-A3)    The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X10)   Mutation controls: each term is the one that refuses
--                    (every mutant is built in an undone block).
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att, which switches role and claims inside a subtransaction
-- that is always undone, so pgTAP's own statements never run as an API role.
-- Namespace 05580000. Run via `supabase test db` after `supabase db reset`.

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
  if pg_temp.at0639('purchase_order_items', 'purchase_order_items_delete', 'e7f93e9bac2375873f7c4e54e7c95ac4') then alter policy purchase_order_items_delete on public.purchase_order_items using (((( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (EXISTS ( SELECT 1 FROM public.purchase_orders p WHERE ((p.id = purchase_order_items.purchase_order_id) AND (p.organization_id = purchase_order_items.organization_id) AND (( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR (p.destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = p.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text))))))))))); end if;
  if pg_temp.at0639('purchase_order_items', 'purchase_order_items_insert', 'cf5065e034705d172828ef52d5053217') then alter policy purchase_order_items_insert on public.purchase_order_items with check (((( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (EXISTS ( SELECT 1 FROM public.purchase_orders p WHERE ((p.id = purchase_order_items.purchase_order_id) AND (p.organization_id = purchase_order_items.organization_id) AND (( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR (p.destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = p.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text))))))))))); end if;
  if pg_temp.at0639('purchase_order_items', 'purchase_order_items_update', '40fb3c2867c05424ee759935faf671c2') then alter policy purchase_order_items_update on public.purchase_order_items using (((( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (EXISTS ( SELECT 1 FROM public.purchase_orders p WHERE ((p.id = purchase_order_items.purchase_order_id) AND (p.organization_id = purchase_order_items.organization_id) AND (( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR (p.destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = p.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text))))))))))) with check (((( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_order_items.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (EXISTS ( SELECT 1 FROM public.purchase_orders p WHERE ((p.id = purchase_order_items.purchase_order_id) AND (p.organization_id = purchase_order_items.organization_id) AND (( SELECT public.has_org_role(purchase_order_items.organization_id, 'manager'::text) AS has_org_role) OR (p.destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = p.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text))))))))))); end if;
  if pg_temp.at0639('purchase_orders', 'purchase_orders_insert', '632d5f9047977fc2c7ec926e848293d1') then alter policy purchase_orders_insert on public.purchase_orders with check (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND ( SELECT public.location_in_org(purchase_orders.destination_location_id, purchase_orders.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(purchase_orders.charter_id, purchase_orders.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(purchase_orders.supplier_id, purchase_orders.organization_id) AS supplier_in_org) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))); end if;
  if pg_temp.at0639('purchase_orders', 'purchase_orders_update', '70db9f804592dd9925f99de496f0fa6c') then alter policy purchase_orders_update on public.purchase_orders using (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))) with check (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND ( SELECT public.location_in_org(purchase_orders.destination_location_id, purchase_orders.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(purchase_orders.charter_id, purchase_orders.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(purchase_orders.supplier_id, purchase_orders.organization_id) AS supplier_in_org) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))); end if;
  if pg_temp.at0639('receipts', 'receipts_delete', '4b4a9112165f898813ed2747d891b5e7') then alter policy receipts_delete on public.receipts using ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))); end if;
  if pg_temp.at0639('receipts', 'receipts_insert', '7b16f2c3d670fee2adfee9bbd4cc251d') then alter policy receipts_insert on public.receipts with check ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(receipts.warehouse_id, receipts.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))); end if;
  if pg_temp.at0639('receipts', 'receipts_update', '92364678e3a44f11aae45b483acbc04f') then alter policy receipts_update on public.receipts using ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))) with check ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(receipts.warehouse_id, receipts.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))); end if;
  if pg_temp.at0639('serial_registry', 'serial_registry_delete', 'c713db25a4f240db851b69e3b17bbc11') then alter policy serial_registry_delete on public.serial_registry using ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1 FROM public.inventory_items i WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))); end if;
  if pg_temp.at0639('serial_registry', 'serial_registry_insert', '1c4a1119f7d4fd7f4654977867cde59c') then alter policy serial_registry_insert on public.serial_registry with check ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1 FROM public.inventory_items i WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))); end if;
  if pg_temp.at0639('serial_registry', 'serial_registry_update', '8abbd36877e1fe464f2440568f974f9c') then alter policy serial_registry_update on public.serial_registry using ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1 FROM public.inventory_items i WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))) with check ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1 FROM public.inventory_items i WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))); end if;
  if pg_temp.at0639('user_category_assignments', 'user_category_assignments_select', '6be3d7c082461758e54747d0794dd850') then alter policy user_category_assignments_select on public.user_category_assignments using (((user_id = auth.uid()) OR ( SELECT public.has_org_role(user_category_assignments.organization_id, 'manager'::text) AS has_org_role))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_orgmates', '730f6d189e4eef7fde84f84e7af684a7') then alter policy user_profiles_select_orgmates on public.user_profiles using ((EXISTS ( SELECT 1 FROM (public.organization_members me JOIN public.organization_members them ON ((them.organization_id = me.organization_id))) WHERE ((me.user_id = auth.uid()) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id))))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_self', 'fced6467551fd197302c0fbf7098b298') then alter policy user_profiles_select_self on public.user_profiles using ((id = auth.uid())); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_update_self', '7e8f0ccaf39b6f8f4b693541ab982da6') then alter policy user_profiles_update_self on public.user_profiles using ((id = auth.uid())) with check ((id = auth.uid())); end if;
  if pg_temp.at0639('user_warehouse_assignments', 'uwa_select_own', '77c2a4ef442e93891b23291189f8450e') then alter policy uwa_select_own on public.user_warehouse_assignments using (((user_id = auth.uid()) OR ( SELECT public.has_org_role(user_warehouse_assignments.organization_id, 'admin'::text) AS has_org_role))); end if;
  if pg_temp.at0639('warehouse_charters', 'wc_select', '288612b71183755605108bbb0e7cf2c2') then alter policy wc_select on public.warehouse_charters using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = warehouse_charters.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('warehouses', 'warehouses_select', '20d05de01b363d6099bab963f4c0ba02') then alter policy warehouses_select on public.warehouses using ((( SELECT public.is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT public.has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), id, 'read'::text)))); end if;
end $$;
select plan(66);
-- Re-pinned by fix/every-record-keeps-a-warehouse: the fixture held iN, a record with no warehouse that nobody could open, and its serial row rNA; no record may lack a warehouse now, so both are gone (the service role reads seven rows, not eight, S6 and Z1; the mutant reads X1, X7 and X11 lose rNA), position 5 of the insert matrix is a serial number with no warehouse (refused by row security for staff, and by the column, 23502, for the ranks that pass the rule: W4, K8), and the labels that named the item are reworded. Who reads which row is otherwise unchanged. The plan is unchanged.
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.inventory_items',
  'public.serial_registry'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA  '\'05580000-0000-4000-8000-00000000000a\''
\set orgB  '\'05580000-0000-4000-8000-00000000000b\''
\set own   '\'05580000-0000-4000-8000-0000000000a1\''
\set adm   '\'05580000-0000-4000-8000-0000000000a2\''
\set mgr   '\'05580000-0000-4000-8000-0000000000a3\''
\set mg2   '\'05580000-0000-4000-8000-0000000000a4\''
\set sa    '\'05580000-0000-4000-8000-0000000000a5\''
\set sb    '\'05580000-0000-4000-8000-0000000000a6\''
\set sab   '\'05580000-0000-4000-8000-0000000000a7\''
\set sn    '\'05580000-0000-4000-8000-0000000000a8\''
\set sc    '\'05580000-0000-4000-8000-0000000000a9\''
\set va    '\'05580000-0000-4000-8000-0000000000aa\''
\set vr    '\'05580000-0000-4000-8000-0000000000ab\''
\set dis   '\'05580000-0000-4000-8000-0000000000ac\''
\set exp   '\'05580000-0000-4000-8000-0000000000ad\''
\set liv   '\'05580000-0000-4000-8000-0000000000ae\''
\set non   '\'05580000-0000-4000-8000-0000000000af\''
\set bo    '\'05580000-0000-4000-8000-0000000000b1\''
\set bs    '\'05580000-0000-4000-8000-0000000000b2\''
\set dm    '\'05580000-0000-4000-8000-0000000000b3\''
\set whA   '\'05580000-0000-4000-8000-0000000000e1\''
\set whB   '\'05580000-0000-4000-8000-0000000000e2\''
\set whC   '\'05580000-0000-4000-8000-0000000000e3\''
\set catG  '\'05580000-0000-4000-8000-0000000000c1\''
\set catH  '\'05580000-0000-4000-8000-0000000000c2\''
\set chA1  '\'05580000-0000-4000-8000-0000000000d1\''
\set chA2  '\'05580000-0000-4000-8000-0000000000d2\''
\set iA    '\'05580000-0000-4000-8000-000000000101\''
\set iB    '\'05580000-0000-4000-8000-000000000102\''
\set iH    '\'05580000-0000-4000-8000-000000000103\''
\set iX    '\'05580000-0000-4000-8000-000000000104\''
\set iOB   '\'05580000-0000-4000-8000-000000000106\''
\set iS    '\'05580000-0000-4000-8000-000000000107\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:own, 'own@s123.invalid', '{}'), (:adm, 'adm@s123.invalid', '{}'), (:mgr, 'mgr@s123.invalid', '{}'),
  (:mg2, 'mg2@s123.invalid', '{}'), (:sa, 'sa@s123.invalid', '{}'), (:sb, 'sb@s123.invalid', '{}'),
  (:sab, 'sab@s123.invalid', '{}'), (:sn, 'sn@s123.invalid', '{}'), (:sc, 'sc@s123.invalid', '{}'),
  (:va, 'va@s123.invalid', '{}'), (:vr, 'vr@s123.invalid', '{}'), (:dis, 'dis@s123.invalid', '{}'),
  (:exp, 'exp@s123.invalid', '{}'), (:liv, 'liv@s123.invalid', '{}'), (:non, 'non@s123.invalid', '{}'),
  (:bo, 'bo@s123.invalid', '{}'), (:bs, 'bs@s123.invalid', '{}'), (:dm, 'dm@s123.invalid', '{}');
insert into public.organizations (id, name, slug) values
  (:orgA, 'S123 Org A', 's123-org-a'), (:orgB, 'S123 Org B', 's123-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own, 'owner', now()),   (:orgA, :adm, 'admin', now()),   (:orgA, :mgr, 'manager', now()),
  (:orgA, :mg2, 'manager', now()), (:orgA, :sa, 'staff', now()),    (:orgA, :sb, 'staff', now()),
  (:orgA, :sab, 'staff', now()),   (:orgA, :sn, 'staff', now()),    (:orgA, :sc, 'staff', now()),
  (:orgA, :va, 'viewer', now()),   (:orgA, :vr, 'viewer', now()),   (:orgA, :dis, 'manager', now()),
  (:orgB, :bo, 'owner', now()),    (:orgB, :bs, 'staff', now()),
  (:orgA, :dm, 'staff', now()),    (:orgB, :dm, 'staff', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :liv, 'owner', now(), now() + interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :dis;
-- mg2 is a manager whose items:update permission is revoked for the person.
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :mg2, 'items:update', false);
insert into public.warehouses (id, organization_id, name, code) values
  (:whA, :orgA, 'S123 Depot A', 'S123WA'), (:whB, :orgA, 'S123 Depot B', 'S123WB'),
  (:whC, :orgB, 'S123 Depot C', 'S123WC');
insert into public.charters (id, organization_id, name, code) values
  (:chA1, :orgA, 'S123 Charter 1', 'S123C1'), (:chA2, :orgA, 'S123 Charter 2', 'S123C2');
insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values
  (:orgA, :whA, :chA1), (:orgA, :whA, :chA2);
insert into public.categories (id, organization_id, name) values
  (:catG, :orgA, 'S123 Cat G'), (:catH, :orgA, 'S123 Cat H');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, charter_id) values
  (:orgA, :sa, :whA, null), (:orgA, :sb, :whB, null),
  (:orgA, :sab, :whA, null), (:orgA, :sab, :whB, null),
  (:orgA, :sc, :whA, :chA1),
  (:orgA, :va, :whA, null), (:orgA, :vr, :whA, null),
  (:orgB, :bs, :whC, null),
  (:orgA, :dm, :whA, null), (:orgB, :dm, :whC, null)
  on conflict do nothing;
insert into public.user_category_assignments (organization_id, user_id, category_id) values
  (:orgA, :vr, :catG);
-- Items: iA (depot A, cat G), iB (depot B, cat G), iH (depot A, cat H),
-- iX (depot A, charter 2, cat G), iN (no warehouse), iOB (organization B),
-- iS (depot A, serial tracked, for the receipt functions).
insert into public.inventory_items (id, organization_id, warehouse_id, charter_id, category_id, sku, name, status, tracking_type) values
  (:iA,  :orgA, :whA, null,  :catG, 'S123-A',  'Item A',  'active', 'none'),
  (:iB,  :orgA, :whB, null,  :catG, 'S123-B',  'Item B',  'active', 'none'),
  (:iH,  :orgA, :whA, null,  :catH, 'S123-H',  'Item H',  'active', 'none'),
  (:iX,  :orgA, :whA, :chA2, :catG, 'S123-X',  'Item X',  'active', 'none'),
  (:iOB, :orgB, :whC, null,  null,  'S123-OB', 'Item OB', 'active', 'none'),
  (:iS,  :orgA, :whA, null,  null,  'S123-S',  'Item S',  'active', 'serial');
delete from public.item_stock_levels where item_id = :iS;
-- Serial rows, named by what they are: r<item><warehouse>.
insert into public.serial_registry (id, organization_id, item_id, warehouse_id, serial_number) values
  ('05580000-0000-4000-8000-000000000201', :orgA, :iA, :whA, 'rAA'),
  ('05580000-0000-4000-8000-000000000202', :orgA, :iA, :whB, 'rAB'),
  ('05580000-0000-4000-8000-000000000203', :orgA, :iB, :whB, 'rBB'),
  ('05580000-0000-4000-8000-000000000204', :orgA, :iB, :whA, 'rBA'),
  ('05580000-0000-4000-8000-000000000205', :orgA, :iH, :whA, 'rHA'),
  ('05580000-0000-4000-8000-000000000206', :orgA, :iX, :whA, 'rXA'),
  ('05580000-0000-4000-8000-000000000208', :orgB, :iOB, :whC, 'rOB');
-- Purchase order for the receipt functions.
insert into public.purchase_orders (id, organization_id, po_number, status)
  values ('05580000-0000-4000-8000-000000000301', :orgA, 'S123-PO-1', 'ordered');
insert into public.purchase_order_items (id, organization_id, purchase_order_id, item_id, quantity_ordered, quantity_received, unit_cost)
  values ('05580000-0000-4000-8000-000000000302', :orgA, '05580000-0000-4000-8000-000000000301', :iS, 10, 0, 1),
         ('05580000-0000-4000-8000-000000000303', :orgA, '05580000-0000-4000-8000-000000000301', :iS, 10, 0, 1);

-- A fixture table for the helpers (read as the test superuser only).
create temp table rw (label text primary key, id uuid, org uuid, item uuid, wh uuid);
insert into rw select s.serial_number, s.id, s.organization_id, s.item_id, s.warehouse_id from public.serial_registry s
  where s.serial_number like 'r%';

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
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XX558', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX558' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- One result in short form: the rows written, or E for a refusal by the rule (42501).
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return v;
end $$;

-- The serial numbers of the fixture rows (r...) a member reads, as p_as with
-- p_sub's claims, sorted, joined with ','; 'none' for no row.
create function pg_temp.seen(p_as text, p_sub uuid) returns text language plpgsql as $$
declare v_state text; v_msg text; v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute $q$select coalesce(string_agg(serial_number, ',' order by serial_number), 'none')
                 from public.serial_registry where serial_number like 'r%'$q$ into v;
    raise exception using errcode = 'XX558', message = 'undo:' || v;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX558' then return substr(v_msg, 6); end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- The same after p_prep ran (the mutants), ALWAYS undone.
create function pg_temp.seen_after(p_prep text, p_as text, p_sub uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.seen(p_as, p_sub);
    raise exception using errcode = 'XX558', message = 'undo';
  exception when sqlstate 'XX558' then
    null;
  end;
  return v;
end $$;

-- One attempt after p_prep, ALWAYS undone.
create function pg_temp.att_after(p_prep text, p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.sh(p_as, p_sub, p_sql);
    raise exception using errcode = 'XX558', message = 'undo';
  exception when sqlstate 'XX558' then
    null;
  end;
  return v;
end $$;

-- An insert of a serial number (no RETURNING, as the phone's older versions
-- send it): p_org stamp, item, warehouse. Short answer: rows or E.
create function pg_temp.ins(p_as text, p_sub uuid, p_org uuid, p_item uuid, p_wh uuid) returns text language sql as $$
  select pg_temp.sh(p_as, p_sub, format($q$insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id, current_status, receipt_line_id)
    values (%L, %L, 'new-1', %L, 'available', null)$q$, p_org, p_item, p_wh))
$$;

-- The eight inserts the matrix tries, joined with '/':
--   1 iA@A   2 iA@B   3 iB@B   4 iB@A   5 iN@A   6 iX@A   7 iOB (org B's item) stamped A @A   8 iA @ C (org B's warehouse)
create function pg_temp.ins8(p_as text, p_sub uuid) returns text language sql as $$
  select pg_temp.ins(p_as, p_sub, '05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000101', '05580000-0000-4000-8000-0000000000e1')
    || '/' || pg_temp.ins(p_as, p_sub, '05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000101', '05580000-0000-4000-8000-0000000000e2')
    || '/' || pg_temp.ins(p_as, p_sub, '05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000102', '05580000-0000-4000-8000-0000000000e2')
    || '/' || pg_temp.ins(p_as, p_sub, '05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000102', '05580000-0000-4000-8000-0000000000e1')
    || '/' || pg_temp.ins(p_as, p_sub, '05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000101', null)
    || '/' || pg_temp.ins(p_as, p_sub, '05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000104', '05580000-0000-4000-8000-0000000000e1')
    || '/' || pg_temp.ins(p_as, p_sub, '05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000106', '05580000-0000-4000-8000-0000000000e1')
    || '/' || pg_temp.ins(p_as, p_sub, '05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000101', '05580000-0000-4000-8000-0000000000e3')
$$;

-- The changes (status, with RETURNING, as the phone's older versions send it),
-- the moves of a row to the other warehouse, and the removals
-- (receipt_line_id is null, with RETURNING) of one fixture row: 'upd/mv/del'.
create function pg_temp.chg(p_as text, p_sub uuid, p_label text) returns text language plpgsql as $$
declare f rw%rowtype;
begin
  select * into f from rw where label = p_label;
  return pg_temp.sh(p_as, p_sub, format($q$update public.serial_registry set current_status = 'damaged', updated_at = now() where id = %L and organization_id = %L returning id$q$, f.id, f.org))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.serial_registry set warehouse_id = case when warehouse_id = %L then %L::uuid else %L::uuid end where id = %L returning id$q$,
                                              '05580000-0000-4000-8000-0000000000e1', '05580000-0000-4000-8000-0000000000e2', '05580000-0000-4000-8000-0000000000e1', f.id))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.serial_registry where id = %L and organization_id = %L and receipt_line_id is null returning id$q$, f.id, f.org));
end $$;

-- What the phone's older versions send for one fixture row, joined with '/':
-- insert (the row's item and warehouse), status change, removal, and the read
-- of the row.
create function pg_temp.phone(p_as text, p_sub uuid, p_label text) returns text language plpgsql as $$
declare f rw%rowtype;
begin
  select * into f from rw where label = p_label;
  return pg_temp.ins(p_as, p_sub, f.org, f.item, f.wh)
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.serial_registry set current_status = 'damaged', updated_at = now() where id = %L and organization_id = %L returning id$q$, f.id, f.org))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.serial_registry where id = %L and organization_id = %L and receipt_line_id is null returning id$q$, f.id, f.org))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$select 1 from public.serial_registry where id = %L and organization_id = %L$q$, f.id, f.org));
end $$;

-- The rules as they were before 0558, restated in an undone block.
create function pg_temp.old_state() returns text language sql as $f$
  select $p$
drop policy if exists serial_registry_select on public.serial_registry;
drop policy if exists serial_registry_insert on public.serial_registry;
drop policy if exists serial_registry_update on public.serial_registry;
drop policy if exists serial_registry_delete on public.serial_registry;
drop policy if exists serial_registry_write on public.serial_registry;
create policy serial_registry_select on public.serial_registry
  for select using (
    exists (
      select 1 from public.organization_members m
      where m.user_id = auth.uid()
        and m.organization_id = serial_registry.organization_id
        and m.accepted_at is not null
    )
  );
create policy serial_registry_write on public.serial_registry
  for all to authenticated
  using ((SELECT public.has_org_role(organization_id, 'staff')))
  with check (
    ( SELECT has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role)
    and ( SELECT public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id))
  )
$p$
$f$;

-- The same shapes for one fixture row after p_prep ran, ALWAYS undone.
create function pg_temp.phone_after(p_prep text, p_as text, p_sub uuid, p_label text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.phone(p_as, p_sub, p_label);
    raise exception using errcode = 'XX558', message = 'undo';
  exception when sqlstate 'XX558' then
    null;
  end;
  return v;
end $$;

-- The rules of one table as the catalog deparses them (search_path pinned in
-- an undone block, so the text does not depend on the session).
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
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v
      from pg_policy pol
     where pol.polrelid = to_regclass(p_tbl);
    raise exception using errcode = 'XX558', message = 'undo';
  exception when sqlstate 'XX558' then
    null;
  end;
  return v;
end $$;

-- The select rule of inventory_items (md5 of its deparse) and the rule count of
-- that table, as the migration's preflight reads them.
create function pg_temp.itemsel() returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select md5(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
               || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1) from unnest(pol.polroles) x)
               || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
               || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'))
               || '/' || (select count(*) from pg_policy p2 where p2.polrelid = pol.polrelid)
      into v
      from pg_policy pol
     where pol.polrelid = to_regclass('public.inventory_items') and pol.polname = 'inventory_items_select';
    raise exception using errcode = 'XX558', message = 'undo';
  exception when sqlstate 'XX558' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for a migration version that contain p_tag.
create function pg_temp.mig(p_version text, p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_version text, p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = p_version and position(p_tag in st) > 0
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
    execute pg_temp.mig('0558', p_tag);
    raise exception using errcode = 'XX558', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX558' then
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
    raise exception using errcode = 'XX558', message = 'undo';
  exception when sqlstate 'XX558' then
    null;
  end;
  return v;
end $$;

-- ═══ PART S: reads ══════════════════════════════════════════════════════════
-- Rows: rAA iA@A, rAB iA@B, rBB iB@B, rBA iB@A, rHA iH@A, rXA iX@A (charter 2),
-- rNA iN@A (an item with no warehouse), rOB (organization B). Depot A rows of
-- an item the member cannot open, and rows at a depot the member cannot read,
-- are not returned.
select is(pg_temp.seen('authenticated', :sa),  'rAA,rHA,rXA',
  'S1: staff assigned to depot A reads the depot A rows of the items they can open, not depot B''s rows (rAB), not an item in depot B (rBB, rBA)');
select is(pg_temp.seen('authenticated', :sb),  'rBB',
  'S2: staff assigned to depot B reads rBB only: rAB sits at depot B but names an item of depot A they cannot open');
select is(pg_temp.seen('authenticated', :sab), 'rAA,rAB,rBA,rBB,rHA,rXA',
  'S3: staff assigned to both depots reads every row whose item they can open (no row names an item with no warehouse any more)');
select is(
  pg_temp.seen('authenticated', :own) || ' | ' || pg_temp.seen('authenticated', :adm) || ' | ' || pg_temp.seen('authenticated', :mgr)
  || ' | ' || pg_temp.seen('authenticated', :mg2) || ' | ' || pg_temp.seen('authenticated', :liv),
  'rAA,rAB,rBA,rBB,rHA,rXA | rAA,rAB,rBA,rBB,rHA,rXA | rAA,rAB,rBA,rBB,rHA,rXA | rAA,rAB,rBA,rBB,rHA,rXA | rAA,rAB,rBA,rBB,rHA,rXA',
  'S4: owner, admin, managers and a live Act-as owner read every row of their organization whose item they can open, with no depot assignment');
select is(
  pg_temp.seen('authenticated', :sn) || ' | ' || pg_temp.seen('authenticated', :sc) || ' | ' || pg_temp.seen('authenticated', :va)
  || ' | ' || pg_temp.seen('authenticated', :vr),
  'none | rAA,rHA | rAA,rHA,rXA | rAA,rXA',
  'S5: staff with no depot reads none; staff assigned to depot A for charter 1 reads items of no charter or charter 1 (not rXA); a viewer assigned to depot A reads (read only); a viewer limited to category G reads rAA and rXA, not category H (rHA)');
select is(
  pg_temp.seen('authenticated', :dis) || ' | ' || pg_temp.seen('authenticated', :exp) || ' | ' || pg_temp.seen('authenticated', :non)
  || ' | ' || pg_temp.seen('anon', null) || ' | ' || pg_temp.seen('authenticated', :bo) || ' | ' || pg_temp.seen('authenticated', :bs)
  || ' | ' || pg_temp.seen('service_role', null),
  'none | none | none | none | rOB | rOB | rAA,rAB,rBA,rBB,rHA,rOB,rXA',
  'S6: a disabled account, an expired Act-as seat, a non-member and anon read none; members of organization B read only theirs; the service role reads every row');

-- ═══ PART W: writes ═════════════════════════════════════════════════════════
-- The eight inserts (ins8): 1 iA@A  2 iA@B  3 iB@B  4 iB@A  5 iN@A  6 iX@A
-- 7 organization B's item stamped A @A  8 iA @ organization B's depot.
select is(pg_temp.ins8('authenticated', :sa),  '1/E/E/E/E/1/E/E',
  'W1: staff assigned to depot A inserts at depot A for items of depot A (iA, iX); never at depot B, never for an item of depot B, never another organization''s item or depot');
select is(pg_temp.ins8('authenticated', :sb),  'E/E/1/E/E/E/E/E',
  'W2: staff assigned to depot B inserts only iB at depot B');
select is(pg_temp.ins8('authenticated', :sab), '1/1/1/1/E/1/E/E',
  'W3: staff assigned to both depots inserts at either depot for items of either depot');
select is(
  pg_temp.ins8('authenticated', :own) || ' | ' || pg_temp.ins8('authenticated', :adm) || ' | ' || pg_temp.ins8('authenticated', :mgr)
  || ' | ' || pg_temp.ins8('authenticated', :liv),
  '1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "serial_registry" violates not-null constraint/1/E/E | 1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "serial_registry" violates not-null constraint/1/E/E | 1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "serial_registry" violates not-null constraint/1/E/E | 1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "serial_registry" violates not-null constraint/1/E/E',
  'W4: owner, admin, manager and a live Act-as owner insert anywhere in their organization, but not for an item of another organization or at another organization''s depot, nor a serial number with no warehouse (the column refuses it, 23502)');
select is(
  pg_temp.ins8('authenticated', :sn) || ' | ' || pg_temp.ins8('authenticated', :sc) || ' | ' || pg_temp.ins8('authenticated', :va)
  || ' | ' || pg_temp.ins8('authenticated', :vr) || ' | ' || pg_temp.ins8('authenticated', :dis) || ' | ' || pg_temp.ins8('authenticated', :exp)
  || ' | ' || pg_temp.ins8('authenticated', :non) || ' | ' || pg_temp.ins8('authenticated', :bo) || ' | ' || pg_temp.ins8('anon', null),
  'E/E/E/E/E/E/E/E | 1/E/E/E/E/E/E/E | E/E/E/E/E/E/E/E | E/E/E/E/E/E/E/E | E/E/E/E/E/E/E/E | E/E/E/E/E/E/E/E | E/E/E/E/E/E/E/E | E/E/E/E/E/E/E/E | E/E/E/E/E/E/E/E',
  'W5: no depot, viewers, a disabled account, an expired Act-as seat, a non-member, another organization''s owner write nothing (staff on charter 1 at depot A writes iA only: iX is of charter 2); anon, which holds the table privilege but no rule, writes nothing');
-- Changes, moves and removals of row rAA (iA@A), rAB (iA@B), rBB (iB@B), rBA (iB@A).
select is(
  pg_temp.chg('authenticated', :sa, 'rAA') || ' | ' || pg_temp.chg('authenticated', :sa, 'rAB') || ' | ' || pg_temp.chg('authenticated', :sa, 'rBB')
  || ' | ' || pg_temp.chg('authenticated', :sa, 'rBA'),
  '1/E/1 | 0/0/0 | 0/0/0 | 0/0/0',
  'W6: staff assigned to depot A changes and removes rAA, and cannot move it to depot B (the new row is refused); rows at depot B, and rows of an item of depot B, are not theirs to change or remove (no row matches)');
select is(
  pg_temp.chg('authenticated', :sab, 'rAB') || ' | ' || pg_temp.chg('authenticated', :sb, 'rAB') || ' | ' || pg_temp.chg('authenticated', :sn, 'rAA')
  || ' | ' || pg_temp.chg('authenticated', :va, 'rAA') || ' | ' || pg_temp.chg('authenticated', :sa, 'rXA') || ' | ' || pg_temp.chg('authenticated', :sc, 'rXA'),
  '1/1/1 | 0/0/0 | 0/0/0 | 0/0/0 | 1/E/1 | 0/0/0',
  'W7: staff of both depots change the row of depot B; staff of depot B alone, staff with no depot and a viewer change nothing; staff of depot A changes rXA but staff on charter 1 does not (the item of charter 2 is not theirs)');
select is(
  pg_temp.chg('authenticated', :mgr, 'rAB') || ' | ' || pg_temp.chg('authenticated', :adm, 'rBA') || ' | ' || pg_temp.chg('authenticated', :own, 'rBB')
  || ' | ' || pg_temp.chg('authenticated', :exp, 'rAA') || ' | ' || pg_temp.chg('authenticated', :dis, 'rAA') || ' | ' || pg_temp.chg('authenticated', :bo, 'rAA')
  || ' | ' || pg_temp.chg('service_role', null, 'rAA'),
  '1/1/1 | 1/1/1 | 1/1/1 | 0/0/0 | 0/0/0 | 0/0/0 | 1/1/1',
  'W8: managers and above change, move and remove rows at either depot; an expired seat, a disabled account and another organization''s owner match no row; the service role writes');
-- ═══ PART K: kept working ═══════════════════════════════════════════════════
-- phone(): what the phone's older versions send for a row: insert of the row's
-- item at the row's warehouse (no RETURNING), a status change with RETURNING,
-- a removal of a manual row with RETURNING, the read of the row. The same four
-- statements run under the rules as they were (old_state) and under the new
-- ones. A member who has the item's and the warehouse's access gets the same
-- answer from both.
select is(
  pg_temp.phone('authenticated', :sa, 'rAA') || ' | ' || pg_temp.phone('authenticated', :sa, 'rHA') || ' | ' || pg_temp.phone('authenticated', :sa, 'rXA'),
  pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :sa, 'rAA') || ' | ' || pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :sa, 'rHA')
    || ' | ' || pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :sa, 'rXA'),
  'K1: staff assigned to depot A: the old versions'' statements for a row of depot A and an item of depot A give the same answer under the old and the new rules');
select is(
  pg_temp.phone('authenticated', :sa, 'rAA') || ' | ' || pg_temp.phone('authenticated', :sb, 'rBB') || ' | ' || pg_temp.phone('authenticated', :sab, 'rAB')
  || ' | ' || pg_temp.phone('authenticated', :sab, 'rBA') || ' | ' || pg_temp.phone('authenticated', :sc, 'rAA'),
  '1/1/1/1 | 1/1/1/1 | 1/1/1/1 | 1/1/1/1 | 1/1/1/1',
  'K2: each of them lands insert, change and removal and reads the row: staff of depot A (rAA), of depot B (rBB), of both depots (rAB, rBA), and staff on charter 1 (rAA)');
select is(
  pg_temp.phone('authenticated', :sb, 'rBB') || ' | ' || pg_temp.phone('authenticated', :sab, 'rAB') || ' | ' || pg_temp.phone('authenticated', :sab, 'rBA')
  || ' | ' || pg_temp.phone('authenticated', :sc, 'rAA'),
  pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :sb, 'rBB') || ' | ' || pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :sab, 'rAB')
    || ' | ' || pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :sab, 'rBA') || ' | ' || pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :sc, 'rAA'),
  'K3: the same equality for staff of depot B, of both depots and on charter 1');
select is(
  pg_temp.phone('authenticated', :mgr, 'rAB') || ' | ' || pg_temp.phone('authenticated', :adm, 'rBA') || ' | ' || pg_temp.phone('authenticated', :own, 'rBB')
  || ' | ' || pg_temp.phone('authenticated', :liv, 'rHA') || ' | ' || pg_temp.phone('authenticated', :mg2, 'rXA'),
  pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :mgr, 'rAB') || ' | ' || pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :adm, 'rBA')
    || ' | ' || pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :own, 'rBB') || ' | ' || pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :liv, 'rHA')
    || ' | ' || pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :mg2, 'rXA'),
  'K4: manager, admin, owner, a live Act-as owner and a manager whose items:update is revoked: the same answers under the old and the new rules (the items:update permission is not part of the rule)');
select is(
  pg_temp.phone('authenticated', :sa, 'rAB') || ' | ' || pg_temp.phone('authenticated', :sa, 'rBB') || ' | ' || pg_temp.phone('authenticated', :sb, 'rAB')
  || ' | ' || pg_temp.phone('authenticated', :sn, 'rAA') || ' | ' || pg_temp.phone('authenticated', :vr, 'rHA'),
  'E/0/0/0 | E/0/0/0 | E/0/0/0 | E/0/0/0 | E/0/0/0',
  'K5: the difference is where the member lacks the access: a row at the other depot (rAB), an item of the other depot (rBB), staff with no depot, a viewer: the same statements now land nothing and read nothing');
select is(
  pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :sa, 'rAB') || ' | ' || pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :sa, 'rBB')
  || ' | ' || pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :sb, 'rAB') || ' | ' || pg_temp.phone_after(pg_temp.old_state(), 'authenticated', :sn, 'rAA'),
  '1/1/1/1 | 1/1/1/1 | 1/1/1/1 | 1/1/1/1',
  'K6: the control for K5: under the old rules those same statements all landed (so K5 shows what the new rules change, and nothing else)');
-- A batch insert (the phone sends one statement with every serial), no RETURNING.
select is(
  pg_temp.sh('authenticated', :sa, $q$insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id, current_status, receipt_line_id)
    values ('05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000101', 'b-1', '05580000-0000-4000-8000-0000000000e1', 'available', null),
           ('05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000101', 'b-2', '05580000-0000-4000-8000-0000000000e1', 'available', null),
           ('05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000101', 'b-3', '05580000-0000-4000-8000-0000000000e1', 'available', null)$q$)
  || ' / ' ||
  pg_temp.sh('authenticated', :sa, $q$insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id, current_status, receipt_line_id)
    values ('05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000101', 'b-1', '05580000-0000-4000-8000-0000000000e1', 'available', null),
           ('05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000101', 'b-2', '05580000-0000-4000-8000-0000000000e2', 'available', null)$q$),
  '3 / E',
  'K7: a batch of serial numbers lands as one statement; one row at the wrong depot refuses the whole statement');
-- The 0514 X1 case: a manager whose items:update is revoked still writes.
select is(
  pg_temp.att('authenticated', :mg2, format($q$select 1 where not public.has_permission(%L, 'items:update')$q$, :orgA))
  || ' / ' || pg_temp.ins8('authenticated', :mg2),
  'ok:1 / 1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "serial_registry" violates not-null constraint/1/E/E',
  'K8: the manager whose items:update is revoked (fixture check: has_permission is false) still writes serial numbers, as the receipt functions need');
-- Receipt functions: post serial numbers and reverse them, as a manager (the
-- functions run as the caller).
create function pg_temp.receipt_run(p_sub uuid, p_key text) returns text language plpgsql as $$
declare v_receipt public.receipts; v_posted int; v_after int; v_state text; v_msg text;
begin
  begin
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    perform set_config('role', 'authenticated', true);
    select * into v_receipt from public.post_receipt_v2(
      '05580000-0000-4000-8000-000000000301'::uuid, '05580000-0000-4000-8000-0000000000e1'::uuid,
      jsonb_build_array(jsonb_build_object('po_line_id', '05580000-0000-4000-8000-000000000302',
        'qty_received', 2, 'qty_accepted', 2, 'qty_rejected', 0, 'unit_cost', 1,
        'serials', jsonb_build_array(p_key || '-1', p_key || '-2'))),
      'idem-' || p_key, 'hash-' || p_key, null);
    select count(*) into v_posted from public.serial_registry where item_id = '05580000-0000-4000-8000-000000000107';
    perform public.reverse_receipt(v_receipt.id, 'S123 reversal');
    select count(*) into v_after from public.serial_registry where item_id = '05580000-0000-4000-8000-000000000107';
    raise exception using errcode = 'XX558', message = 'undo:' || v_posted || ',' || v_after;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX558' then return substr(v_msg, 6); end if;
  return 'ERR:' || v_state || ':' || v_msg;
end $$;

select is(
  pg_temp.receipt_run(:mgr, 'rcA') || ' | ' || pg_temp.receipt_run(:own, 'rcB') || ' | ' || pg_temp.receipt_run(:mg2, 'rcC'),
  '2,0 | 2,0 | 2,0',
  'K9: post_receipt_v2 writes the serial numbers and reverse_receipt removes them, as a manager, as an owner and as a manager whose items:update is revoked (rows read back: 2 after posting, 0 after the reversal)');
-- ═══ PART E: the read rule's warehouse and membership terms, old form against new form ═══
-- The read rule asks its membership and warehouse questions through the set
-- helpers the item read rule uses (answered once per statement, not once per
-- row). They must give the answer the per-row gates gave. For each kind of
-- member, over made-up (organization, warehouse) pairs (three organizations,
-- among them an unknown one; five warehouses, among them none and an unknown
-- one), both forms are evaluated as that member, in the order mismatches/
-- pairs true under the old form/pairs. The old form is
--   is_org_member(org) and (has_org_role(org, 'manager') or user_can_access_warehouse(uid, wh, 'read'))
-- the new form is the read rule's own two terms. A prepared change (p_prep)
-- runs as the test superuser first; everything is undone.
create function pg_temp.eqv(p_sub uuid, p_prep text, p_new text default null) returns text language plpgsql as $$
declare v_state text; v_msg text; v text;
  v_std constant text := $e$(o in (select public.rls_member_org_ids()))
                 and (o in (select public.rls_manager_org_ids())
                      or w in (select public.rls_inv_read_full_warehouse_ids())
                      or w in (select public.rls_inv_read_assigned_warehouse_ids()))$e$;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    perform set_config('role', 'authenticated', true);
    execute replace($q$
      with probe(o, w) as (
        select o, w
          from (values ('05580000-0000-4000-8000-00000000000a'::uuid), ('05580000-0000-4000-8000-00000000000b'::uuid),
                       ('05580000-0000-4000-8000-0000000000f1'::uuid)) a(o),
               (values ('05580000-0000-4000-8000-0000000000e1'::uuid), ('05580000-0000-4000-8000-0000000000e2'::uuid),
                       ('05580000-0000-4000-8000-0000000000e3'::uuid), (null::uuid),
                       ('05580000-0000-4000-8000-0000000000f2'::uuid)) b(w)),
      ans as (
        select coalesce(public.is_org_member(o)
                 and (public.has_org_role(o, 'manager') or public.user_can_access_warehouse(auth.uid(), w, 'read')), false) as old_ans,
               coalesce(@NEW@, false) as new_ans
          from probe)
      select count(*) filter (where old_ans <> new_ans)::text || '/' || count(*) filter (where old_ans)::text || '/' || count(*)::text
        from ans$q$, '@NEW@', coalesce(p_new, v_std)) into v;
    raise exception using errcode = 'XX558', message = 'undo:' || v;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX558' then return substr(v_msg, 6); end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

select is(
  pg_temp.eqv(:own, null) || ' ' || pg_temp.eqv(:adm, null) || ' ' || pg_temp.eqv(:mgr, null) || ' ' || pg_temp.eqv(:mg2, null)
  || ' ' || pg_temp.eqv(:liv, null) || ' ' || pg_temp.eqv(:bo, null),
  '0/5/15 0/5/15 0/5/15 0/5/15 0/5/15 0/5/15',
  'E1: owner, admin, managers, a live Act-as seat and another organization''s owner: old form and new form agree on every pair (five pairs each, the member''s own organization at any warehouse, none elsewhere)');
select is(
  pg_temp.eqv(:sa, null) || ' ' || pg_temp.eqv(:sb, null) || ' ' || pg_temp.eqv(:sab, null) || ' ' || pg_temp.eqv(:sn, null)
  || ' ' || pg_temp.eqv(:sc, null) || ' ' || pg_temp.eqv(:va, null) || ' ' || pg_temp.eqv(:vr, null) || ' ' || pg_temp.eqv(:bs, null)
  || ' ' || pg_temp.eqv(:dm, null),
  '0/1/15 0/1/15 0/2/15 0/0/15 0/1/15 0/1/15 0/1/15 0/1/15 0/4/15',
  'E2: staff of one depot, of the other, of both, of none, scoped to a charter, viewers (also one restricted to a category), another organization''s staff and a member of both organizations: old form and new form agree on every pair (the assigned depot only)');
select is(
  pg_temp.eqv(:dis, null) || ' ' || pg_temp.eqv(:exp, null) || ' ' || pg_temp.eqv(:non, null),
  '0/0/15 0/0/15 0/0/15',
  'E3: a disabled account, an expired Act-as seat and a non-member: old form and new form agree on every pair (none is true)');
select is(
  pg_temp.eqv(:sn, $p$update public.organization_members set all_warehouses = true where user_id = '05580000-0000-4000-8000-0000000000a8'$p$)
  || ' ' || pg_temp.eqv(:sa, $p$update public.organization_members set accepted_at = null where user_id = '05580000-0000-4000-8000-0000000000a5'$p$)
  || ' ' || pg_temp.eqv(:sa, $p$update public.organization_members set impersonation_expires_at = now() - interval '1 minute' where user_id = '05580000-0000-4000-8000-0000000000a5'$p$)
  || ' ' || pg_temp.eqv(:sa, $p$update public.user_profiles set disabled_at = now() where id = '05580000-0000-4000-8000-0000000000a5'$p$)
  || ' ' || pg_temp.eqv(:sa, $p$insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id) values ('05580000-0000-4000-8000-00000000000b', '05580000-0000-4000-8000-0000000000a5', '05580000-0000-4000-8000-0000000000e3')$p$)
  || ' ' || pg_temp.eqv(:sa, $p$update public.organization_members set role = 'viewer' where user_id = '05580000-0000-4000-8000-0000000000a5'$p$)
  || ' ' || pg_temp.eqv(:sa, $p$update public.organization_members set role = 'manager' where user_id = '05580000-0000-4000-8000-0000000000a5'$p$),
  '0/0/15 0/0/15 0/0/15 0/0/15 0/1/15 0/1/15 0/5/15',
  'E4: a staff member flagged for all warehouses but assigned none, an unaccepted membership, an expired seat, a disabled account, an assignment at another organization''s depot without membership there, the same member made a viewer, made a manager: old form and new form agree on every pair');
select is(
  pg_temp.eqv(:sn, $p$update public.organization_members set all_warehouses = true where user_id = '05580000-0000-4000-8000-0000000000a8'$p$,
              $e$(o in (select public.rls_member_org_ids())) and (o in (select public.rls_manager_org_ids()) or o in (select public.rls_all_warehouses_org_ids()))$e$)
  || ' ' || pg_temp.eqv(:sc, null,
              $e$(o in (select public.rls_member_org_ids())) and (o in (select public.rls_manager_org_ids()) or w in (select public.rls_inv_read_full_warehouse_ids()))$e$)
  || ' ' || pg_temp.eqv(:sa, null,
              $e$(o in (select public.rls_manager_org_ids()) or w in (select public.rls_inv_read_full_warehouse_ids()) or w in (select public.rls_inv_read_assigned_warehouse_ids()))$e$)
  || ' ' || pg_temp.eqv(:sa, $p$insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id) values ('05580000-0000-4000-8000-00000000000b', '05580000-0000-4000-8000-0000000000a5', '05580000-0000-4000-8000-0000000000e3')$p$,
              $e$(o in (select public.rls_manager_org_ids()) or w in (select public.rls_inv_read_full_warehouse_ids()) or w in (select public.rls_inv_read_assigned_warehouse_ids()))$e$),
  '5/0/15 1/1/15 2/1/15 2/1/15',
  'E5: controls for the comparison itself, each form differs from the old one: built on the all-warehouses set (a flagged member with no assignment gains five pairs), without the assigned-warehouse set (a charter-scoped member loses the pair), and without the membership term (a staff member of organization A gains the depot''s pair under an organization where they have no seat, with or without an assignment at another organization''s depot)');
-- ═══ PART W (continued): statements with no filter ════════════════════════
-- A change or a removal with no WHERE reads no column, so only the rule of
-- that command decides which rows it reaches (the filtered statements above
-- also pass the read rule). Rows reached: organization A has six rows whose item
-- anyone opens (rAA, rAB, rBB, rBA, rHA, rXA) and rNA (an item with no
-- warehouse, which nobody opens).
select is(
  pg_temp.att('authenticated', :sa, $q$update public.serial_registry set current_status = 'damaged'$q$) || ' ' || pg_temp.att('authenticated', :sa, $q$delete from public.serial_registry$q$)
  || ' | ' || pg_temp.att('authenticated', :sab, $q$update public.serial_registry set current_status = 'damaged'$q$) || ' ' || pg_temp.att('authenticated', :sab, $q$delete from public.serial_registry$q$)
  || ' | ' || pg_temp.att('authenticated', :mgr, $q$update public.serial_registry set current_status = 'damaged'$q$) || ' ' || pg_temp.att('authenticated', :mgr, $q$delete from public.serial_registry$q$)
  || ' | ' || pg_temp.att('authenticated', :sn, $q$update public.serial_registry set current_status = 'damaged'$q$) || ' ' || pg_temp.att('authenticated', :sn, $q$delete from public.serial_registry$q$)
  || ' | ' || pg_temp.att('authenticated', :va, $q$update public.serial_registry set current_status = 'damaged'$q$) || ' ' || pg_temp.att('authenticated', :va, $q$delete from public.serial_registry$q$),
  'ok:3 ok:3 | ok:6 ok:6 | ok:6 ok:6 | ok:0 ok:0 | ok:0 ok:0',
  'W9: a change or removal with no filter reaches three rows for staff of depot A (rAA, rHA, rXA), six for staff of both depots and for a manager, none for staff with no depot or a viewer');

select is(
  pg_temp.sh('authenticated', :mgr, $q$update public.serial_registry set warehouse_id = '05580000-0000-4000-8000-0000000000e3' where id = '05580000-0000-4000-8000-000000000201' returning id$q$)
  || ' / ' || pg_temp.sh('authenticated', :mgr, $q$update public.serial_registry set warehouse_id = '05580000-0000-4000-8000-0000000000e3' where id = '05580000-0000-4000-8000-000000000201'$q$)
  || ' / ' || pg_temp.sh('authenticated', :dm, $q$insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id) values ('05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000106', 'dm-1', '05580000-0000-4000-8000-0000000000e1')$q$)
  || ' / ' || pg_temp.sh('authenticated', :dm, $q$update public.serial_registry set item_id = '05580000-0000-4000-8000-000000000106' where id = '05580000-0000-4000-8000-000000000201' returning id$q$)
  || ' / ' || pg_temp.sh('authenticated', :dm, $q$update public.serial_registry set warehouse_id = '05580000-0000-4000-8000-0000000000e3' where id = '05580000-0000-4000-8000-000000000201' returning id$q$)
  || ' / ' || pg_temp.sh('authenticated', :dm, $q$insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id) values ('05580000-0000-4000-8000-00000000000a', '05580000-0000-4000-8000-000000000101', 'dm-2', '05580000-0000-4000-8000-0000000000e1')$q$),
  'E / E / E / E / E / 1',
  'W10: a manager never moves a row to another organization''s depot, and a member of both organizations cannot register a serial under organization A for organization B''s item, point a row of organization A at it, or move it to organization B''s depot; the same member registers an item of depot A normally');

-- ═══ PART T: the rules, as the catalog deparses them ════════════════════════
select is(
  pg_temp.pols('public.serial_registry'),
  $t$serial_registry_delete|d|true|authenticated|(( SELECT has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1
   FROM inventory_items i
  WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), i.warehouse_id, 'write'::text))))))|-
serial_registry_insert|a|true|authenticated|-|(( SELECT has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) AS warehouse_in_org) AND (( SELECT has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1
   FROM inventory_items i
  WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), i.warehouse_id, 'write'::text))))))
serial_registry_select|r|true|authenticated|((organization_id IN ( SELECT rls_member_org_ids() AS rls_member_org_ids)) AND ((organization_id IN ( SELECT rls_manager_org_ids() AS rls_manager_org_ids)) OR (warehouse_id IN ( SELECT rls_inv_read_full_warehouse_ids() AS rls_inv_read_full_warehouse_ids)) OR (warehouse_id IN ( SELECT rls_inv_read_assigned_warehouse_ids() AS rls_inv_read_assigned_warehouse_ids))) AND (EXISTS ( SELECT 1
   FROM inventory_items i
  WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id)))))|-
serial_registry_update|w|true|authenticated|(( SELECT has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1
   FROM inventory_items i
  WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), i.warehouse_id, 'write'::text))))))|(( SELECT has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) AS warehouse_in_org) AND (( SELECT has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1
   FROM inventory_items i
  WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), i.warehouse_id, 'write'::text))))))$t$,
  'T1: the four rules, as the catalog deparses them (roles, commands, USING and WITH CHECK, every column of the table qualified)');
select is(
  (select string_agg(pol.polname || ':' || pol.polcmd::text || ':' || pol.polroles::regrole[]::text, ', ' order by pol.polname)
     from pg_policy pol where pol.polrelid = 'public.serial_registry'::regclass and pol.polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete')),
  'serial_registry_delete:d:{authenticated}, serial_registry_insert:a:{authenticated}, serial_registry_select:r:{authenticated}, serial_registry_update:w:{authenticated}',
  'T2: one rule per command, each for authenticated only; the rule for all commands is gone');
select is(
  (select string_agg(p.oid::regprocedure::text || '=' || md5(p.prosrc) || ':' || p.prosecdef::text || ':' || pg_get_userbyid(p.proowner) || ':' || coalesce(p.proconfig::text, '-'), ', ' order by p.oid::regprocedure::text)
     from pg_proc p where p.oid in ('public.has_org_role(uuid,text)'::regprocedure, 'public.user_can_access_warehouse(uuid,uuid,text)'::regprocedure,
            'public.warehouse_in_org(uuid,uuid)'::regprocedure, 'public.rls_member_org_ids()'::regprocedure, 'public.rls_manager_org_ids()'::regprocedure,
            'public.rls_inv_read_full_warehouse_ids()'::regprocedure, 'public.rls_inv_read_assigned_warehouse_ids()'::regprocedure)),
  'has_org_role(uuid,text)=10422b29a6e15acd003d4f11ed28e90c:true:postgres:{search_path=public}, '
  'rls_inv_read_assigned_warehouse_ids()=b4f82ab8aa1d63be4da042966c205014:true:postgres:{search_path=public}, '
  'rls_inv_read_full_warehouse_ids()=740c1d4753a3a67b8f8cae850c4c6a0e:true:postgres:{search_path=public}, '
  'rls_manager_org_ids()=7414b7d514144687e01ec6b41cb407dd:true:postgres:{search_path=public}, '
  'rls_member_org_ids()=68860888450deeef2bbf628712c5b971:true:postgres:{search_path=public}, '
  'user_can_access_warehouse(uuid,uuid,text)=6b0d95acda0562cdf5d87ab8c1afad44:true:postgres:{search_path=public}, '
  'warehouse_in_org(uuid,uuid)=f2be5534bb6d64be28a9ee2dacc3d46d:true:postgres:{search_path=public}',
  'T3: the seven helpers the rules call (the three function gates and the four set helpers the read rule asks once per statement) are the pinned bodies, definer, owned by postgres, search_path public');
select is(
  (select string_agg(p.oid::regprocedure::text || ':' || p.prosecdef::text, ', ' order by p.oid::regprocedure::text)
     from pg_proc p where p.oid in ('ledger.post_receipt_v2(uuid,uuid,jsonb,text,text,text)'::regprocedure, 'ledger.reverse_receipt(uuid,text)'::regprocedure)),
  'ledger.post_receipt_v2(uuid,uuid,jsonb,text,text,text):false, ledger.reverse_receipt(uuid,text):false',
  'T4: the receipt functions run as their caller (so the manager terms of the rules are what lets them through)');
-- Re-pinned by 0556: T5 lists the three recording triggers 0556 adds to serial_registry (and 0558's own preflight and post-check pin the same list).
select is(
  (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname) from pg_trigger t
    where t.tgrelid = 'public.serial_registry'::regclass and not t.tgisinternal),
  'serial_registry_updated_at:O,trg_zz_record_serial_row_changed:O,trg_zz_record_serial_row_removed:O,trg_zz_record_serial_rows_added:O',
  'T5: the trigger of serial_registry is unchanged');
select is(
  (select string_agg(r.role || '=' || has_table_privilege(r.role, 'public.serial_registry', 'select')::text || has_table_privilege(r.role, 'public.serial_registry', 'insert')::text
                     || has_table_privilege(r.role, 'public.serial_registry', 'update')::text || has_table_privilege(r.role, 'public.serial_registry', 'delete')::text, ' ' order by r.role)
     from (values ('anon'), ('authenticated'), ('service_role')) r(role)),
  'anon=truetruetruetrue authenticated=truetruetruetrue service_role=truetruetruetrue',
  'T6: the privileges of anon, authenticated and service_role are unchanged');
select is(
  (select string_agg(pol.polname, ', ' order by pol.polname) from pg_policy pol
     join pg_description d on d.objoid = pol.oid and d.classoid = 'pg_policy'::regclass
    where pol.polrelid = 'public.serial_registry'::regclass and d.description like 'Serial numbers follow the item and the warehouse:%'),
  'serial_registry_delete, serial_registry_insert, serial_registry_select, serial_registry_update',
  'T7: each of the four rules carries its comment');
select is(
  (select md5(pg_temp.pols('public.inventory_items') ) is not null)::text, 'true', 'T8 placeholder');
select is(
  (select c.relrowsecurity::text || ':' || c.relforcerowsecurity::text from pg_class c where c.oid = 'public.serial_registry'::regclass),
  'true:false',
  'T9: row level security on serial_registry is on and not forced');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('0558', '$pre558$')::text || '/' || pg_temp.mig_count('0558', '$lock558$')::text || '/' || pg_temp.mig_count('0558', '$post558$')::text,
  '2/1/1',
  'P0: the CLI recorded 0558''s two preflight blocks, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre558$', null),
  '55000:s123db_preflight:public.serial_registry(policies) drifted',
  'P1: run again after 0558, the preflight stops before changing anything (55000): the rules are no longer the ones it replaces');
select is(
  pg_temp.try_block('$pre558$', pg_temp.old_state()),
  'ok',
  'P2: on the rules before 0558 the preflight passes (both blocks)');
select is(
  pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;
drop policy serial_registry_write on public.serial_registry;
create policy serial_registry_write on public.serial_registry for all to authenticated
  using ((select public.has_org_role(organization_id, 'manager'))) with check ((select public.has_org_role(organization_id, 'staff')))$x$)
  || ' / ' || pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;
create policy zz_probe on public.serial_registry for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;
alter policy serial_registry_select on public.serial_registry to authenticated$x$),
  '55000:s123db_preflight:public.serial_registry(policies) drifted / '
  '55000:s123db_preflight:public.serial_registry(policies) drifted / '
  '55000:s123db_preflight:public.serial_registry(policies) drifted',
  'P3: a changed expression, an extra rule, or a changed role list stops the preflight');
select is(
  pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;
create or replace function public.has_org_role(org_id uuid, min_role text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;alter function public.user_can_access_warehouse(uuid, uuid, text) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;alter function public.warehouse_in_org(uuid, uuid) set search_path = public, pg_temp$x$)
  || ' / ' || pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;
create or replace function public.rls_manager_org_ids() returns setof uuid language sql stable security definer set search_path = public as $f$ select null::uuid $f$$x$)
  || ' / ' || pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;alter function public.rls_inv_read_assigned_warehouse_ids() security invoker$x$),
  '55000:s123db_preflight:public.has_org_role(uuid,text) drifted / '
  '55000:s123db_preflight:public.user_can_access_warehouse(uuid,uuid,text) drifted / '
  '55000:s123db_preflight:public.warehouse_in_org(uuid,uuid) drifted / '
  '55000:s123db_preflight:public.rls_manager_org_ids() drifted / '
  '55000:s123db_preflight:public.rls_inv_read_assigned_warehouse_ids() drifted',
  'P4: a changed body, security mode or search_path on a helper the rules call (the function gates and the set helpers of the read rule) stops the preflight');
select is(
  pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;alter function ledger.post_receipt_v2(uuid, uuid, jsonb, text, text, text) security definer$x$)
  || ' / ' || pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;alter function ledger.reverse_receipt(uuid, text) security definer$x$),
  '55000:s123db_preflight:ledger.post_receipt_v2(uuid,uuid,jsonb,text,text,text) drifted / 55000:s123db_preflight:ledger.reverse_receipt(uuid,text) drifted',
  'P5: a receipt function made to run as its owner (so that the manager terms no longer decide) stops the preflight');
select is(
  pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;alter table public.serial_registry force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;alter table public.inventory_items disable row level security$x$),
  '55000:s123db_preflight:public.serial_registry(rls) drifted / 55000:s123db_preflight:public.inventory_items(rls) drifted',
  'P6: forced or disabled row level security stops the preflight');
select is(
  pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;
drop policy inventory_items_select on public.inventory_items;
create policy inventory_items_select on public.inventory_items for select to authenticated using (true)$x$),
  '55000:s123db_preflight:public.inventory_items(select_rule) drifted',
  'P7: a changed select rule on inventory_items (the rule the new rules read through) stops the preflight');
select is(
  pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;create trigger zz_probe before insert on public.serial_registry for each row execute function public.tg_set_updated_at()$x$)
  || ' / ' || pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;alter table public.serial_registry disable trigger serial_registry_updated_at$x$),
  '55000:s123db_preflight:triggers drifted / 55000:s123db_preflight:triggers drifted',
  'P8: an extra or a disabled trigger on serial_registry stops the preflight');
select is(
  pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;revoke delete on public.serial_registry from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;revoke insert on public.serial_registry from anon$x$),
  '55000:s123db_preflight:privileges drifted / 55000:s123db_preflight:privileges drifted',
  'P9: privileges other than the ones this migration expects stop the preflight');
select is(
  pg_temp.try_block('$pre558$', pg_temp.old_state() || $x$;revoke execute on function public.user_can_access_warehouse(uuid, uuid, text) from authenticated$x$),
  '55000:s123db_preflight:public.user_can_access_warehouse(uuid,uuid,text) drifted',
  'P10: a helper that the signed-in role may not execute stops the preflight (the rules run as the writer)');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public']) || ' / ' || pg_temp.locks_after(pg_temp.mig('0558', '$lock558$'), array['public']),
  'none / public.serial_registry=AccessExclusiveLock',
  'A1: the lock prelude takes ACCESS EXCLUSIVE on serial_registry and on no other public table (the ACCESS SHARE on inventory_items is measured by the lock footprint script)');
select is(
  pg_temp.try_block('$post558$', null),
  'ok',
  'A2: the post-check passes on the state 0558 leaves');
select is(
  pg_temp.try_block('$post558$', pg_temp.old_state())
  || ' / ' || pg_temp.try_block('$post558$', $$revoke delete on public.serial_registry from authenticated$$)
  || ' / ' || pg_temp.try_block('$post558$', $$comment on policy serial_registry_select on public.serial_registry is null$$)
  || ' / ' || pg_temp.try_block('$post558$', $y$create or replace function public.has_org_role(org_id uuid, min_role text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$y$)
  || ' / ' || pg_temp.try_block('$post558$', $$alter table public.serial_registry disable trigger serial_registry_updated_at$$)
  || ' / ' || pg_temp.try_block('$post558$', $$alter function ledger.reverse_receipt(uuid, text) security definer$$),
  '55000:s123db_postcheck:comments drifted, public.serial_registry(policies) drifted / '
  '55000:s123db_postcheck:privileges drifted / '
  '55000:s123db_postcheck:comments drifted / '
  '55000:s123db_postcheck:public.has_org_role(uuid,text) drifted / '
  '55000:s123db_postcheck:triggers drifted / '
  '55000:s123db_postcheck:ledger.reverse_receipt(uuid,text) drifted',
  'A3: the post-check stops the file when a rule, a privilege, a comment, a helper, a trigger or a receipt function is not as 0558 intends');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after 0558.
select is(
  pg_temp.seen_after($x$create policy serial_registry_write on public.serial_registry for all to authenticated using ((select public.has_org_role(organization_id, 'staff'))) with check ((select public.has_org_role(organization_id, 'staff')))$x$, 'authenticated', :sa),
  'rAA,rAB,rBA,rBB,rHA,rXA',
  'X1: the old rule for all commands left beside the new read rule lets staff of depot A read every serial of the organization again (the split is what narrows reads: a rule for all commands also answers them)');
select is(
  pg_temp.att_after($x$drop policy serial_registry_update on public.serial_registry;
create policy serial_registry_update on public.serial_registry
  for update to authenticated
  using (
    ( select public.has_org_role(serial_registry.organization_id, 'staff') )
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
        and ( ( select public.has_org_role(i.organization_id, 'manager') )
              or i.warehouse_id is null
              or public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write') )
    )
  )
  with check (
    ( select public.has_org_role(serial_registry.organization_id, 'staff') )
    and ( select public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) )
    and ( ( select public.has_org_role(serial_registry.organization_id, 'manager') )
          or public.user_can_access_warehouse(auth.uid(), serial_registry.warehouse_id, 'write') )
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
        and ( ( select public.has_org_role(i.organization_id, 'manager') )
              or i.warehouse_id is null
              or public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write') )
    )
  )$x$, 'authenticated', :sa, $q$update public.serial_registry set current_status = 'damaged'$q$),
  'E',
  'X2: without the warehouse term in the change rule''s USING, an unfiltered change by staff of depot A reaches the row at depot B and the whole statement is refused by WITH CHECK instead of changing its three rows (W9)');
select is(
  pg_temp.att_after($x$drop policy serial_registry_insert on public.serial_registry;
create policy serial_registry_insert on public.serial_registry
  for insert to authenticated
  with check (
    ( select public.has_org_role(serial_registry.organization_id, 'staff') )
    and ( select public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) )
    and ( ( select public.has_org_role(serial_registry.organization_id, 'manager') )
          or public.user_can_access_warehouse(auth.uid(), serial_registry.warehouse_id, 'write') )
  )$x$, 'authenticated', :sa, format($q$insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id) values (%L, %L, 'x3', %L)$q$, :orgA, :iOB, :whA)),
  '1',
  'X3: without the item term in the insert rule, a row naming another organization''s item lands (the term is what refuses W1''s seventh insert)');
select is(
  pg_temp.seen_after($x$drop policy serial_registry_select on public.serial_registry;
create policy serial_registry_select on public.serial_registry
  for select to authenticated
  using (
    serial_registry.organization_id in (select public.rls_member_org_ids())
    and ( serial_registry.warehouse_id in (select public.rls_inv_read_full_warehouse_ids())
          or serial_registry.warehouse_id in (select public.rls_inv_read_assigned_warehouse_ids()) )
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
    )
  )$x$, 'authenticated', :mgr),
  'rAA,rAB,rBA,rBB,rHA,rXA',
  'X4: EQUIVALENT mutant, kept as a record: without the manager term in the read rule a manager still reads every row, because user_can_access_warehouse answers true for manager rank and above; the term only spares the per-row function call (its cost is measured in the performance notes, not by a result)');
select is(
  pg_temp.att_after($x$drop policy serial_registry_insert on public.serial_registry;
create policy serial_registry_insert on public.serial_registry
  for insert to authenticated
  with check (
    ( select public.has_org_role(serial_registry.organization_id, 'staff') )
    and ( select public.has_permission(serial_registry.organization_id, 'items:update') )
    and ( select public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) )
    and ( ( select public.has_org_role(serial_registry.organization_id, 'manager') )
          or public.user_can_access_warehouse(auth.uid(), serial_registry.warehouse_id, 'write') )
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
        and ( ( select public.has_org_role(i.organization_id, 'manager') )
              or i.warehouse_id is null
              or public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write') )
    )
  )$x$, 'authenticated', :mg2, format($q$insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id) values (%L, %L, 'x5', %L)$q$, :orgA, :iA, :whA)),
  'E',
  'X5: with the permission items:update added to the insert rule, the manager whose items:update is revoked is refused (K8 proves why it is not there)');
select is(
  pg_temp.att_after($x$drop policy serial_registry_update on public.serial_registry;
create policy serial_registry_update on public.serial_registry
  for update to authenticated
  using (
    ( select public.has_org_role(serial_registry.organization_id, 'staff') )
    and ( ( select public.has_org_role(serial_registry.organization_id, 'manager') )
          or public.user_can_access_warehouse(auth.uid(), serial_registry.warehouse_id, 'write') )
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
        and ( ( select public.has_org_role(i.organization_id, 'manager') )
              or i.warehouse_id is null
              or public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write') )
    )
  )$x$, 'authenticated', :mgr, format($q$update public.serial_registry set warehouse_id = %L where id = '05580000-0000-4000-8000-000000000201'$q$, :whC)),
  '1',
  'X6: an update rule with no WITH CHECK lets a manager move a row to another organization''s warehouse (the check''s own warehouse term is what refuses it)');
select is(
  pg_temp.seen_after($x$drop policy serial_registry_select on public.serial_registry;
create policy serial_registry_select on public.serial_registry
  for select to authenticated
  using (
    serial_registry.organization_id in (select public.rls_member_org_ids())
    and ( serial_registry.organization_id in (select public.rls_manager_org_ids())
          or serial_registry.warehouse_id in (select public.rls_inv_read_full_warehouse_ids())
          or serial_registry.warehouse_id in (select public.rls_inv_read_assigned_warehouse_ids()) )
  )$x$, 'authenticated', :sa),
  'rAA,rBA,rHA,rXA',
  'X7: without the item term in the read rule, staff of depot A also read rBA (a row at depot A of an item they cannot open)');
select is(
  pg_temp.seen_after($x$drop policy serial_registry_select on public.serial_registry;
create policy serial_registry_select on public.serial_registry
  for select to authenticated
  using (
    serial_registry.organization_id in (select public.rls_member_org_ids())
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
    )
  )$x$, 'authenticated', :sa),
  'rAA,rAB,rHA,rXA',
  'X8: without the warehouse term in the read rule, staff of depot A also read rAB (a row at depot B)');
select is(
  pg_temp.att_after($x$drop policy serial_registry_insert on public.serial_registry;
create policy serial_registry_insert on public.serial_registry
  for insert to authenticated
  with check (
    ( select public.has_org_role(serial_registry.organization_id, 'staff') )
    and ( select public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) )
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
        and ( ( select public.has_org_role(i.organization_id, 'manager') )
              or i.warehouse_id is null
              or public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write') )
    )
  )$x$, 'authenticated', :sa, format($q$insert into public.serial_registry (organization_id, item_id, serial_number, warehouse_id) values (%L, %L, 'x9', %L)$q$, :orgA, :iA, :whB)),
  '1',
  'X9: without the row''s warehouse term in the insert rule, staff of depot A register a serial at depot B');
select is(
  pg_temp.att_after($x$drop policy serial_registry_delete on public.serial_registry;
create policy serial_registry_delete on public.serial_registry
  for delete to authenticated
  using (
    ( select public.has_org_role(serial_registry.organization_id, 'staff') )
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
        and ( ( select public.has_org_role(i.organization_id, 'manager') )
              or i.warehouse_id is null
              or public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write') )
    )
  )$x$, 'authenticated', :sa, $q$delete from public.serial_registry$q$),
  '4',
  'X10: without the warehouse term in the delete rule, an unfiltered removal by staff of depot A reaches the row at depot B (4 rows, not 3)');
select is(
  pg_temp.att_after($x$drop policy serial_registry_delete on public.serial_registry;
create policy serial_registry_delete on public.serial_registry
  for delete to authenticated
  using (
    ( select public.has_org_role(serial_registry.organization_id, 'staff') )
    and ( ( select public.has_org_role(serial_registry.organization_id, 'manager') )
          or public.user_can_access_warehouse(auth.uid(), serial_registry.warehouse_id, 'write') )
  )$x$, 'authenticated', :sa, $q$delete from public.serial_registry$q$),
  '4',
  'X11: without the item term in the delete rule, an unfiltered removal by staff of depot A also reaches rBA (4 rows, not 3)');
select is(
  pg_temp.seen_after($x$drop policy serial_registry_select on public.serial_registry;
create policy serial_registry_select on public.serial_registry
  for select to authenticated
  using (
    ( serial_registry.organization_id in (select public.rls_manager_org_ids())
          or serial_registry.warehouse_id in (select public.rls_inv_read_full_warehouse_ids())
          or serial_registry.warehouse_id in (select public.rls_inv_read_assigned_warehouse_ids()) )
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
    )
  )$x$, 'authenticated', :dis) || ' / ' || pg_temp.seen_after($x$drop policy serial_registry_select on public.serial_registry;
create policy serial_registry_select on public.serial_registry
  for select to authenticated
  using (
    ( serial_registry.organization_id in (select public.rls_manager_org_ids())
          or serial_registry.warehouse_id in (select public.rls_inv_read_full_warehouse_ids())
          or serial_registry.warehouse_id in (select public.rls_inv_read_assigned_warehouse_ids()) )
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
    )
  )$x$, 'authenticated', :exp),
  'none / none',
  'X12: the membership term of the read rule is belt and braces: without it a disabled manager and an expired Act-as seat still read none, because the manager term and the item read refuse them too');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.serial_registry where serial_number like 'r%%')
  || '/' || (select count(*)::text from public.serial_registry where serial_number not like 'r%%')
  || '/' || (select count(*)::text from public.serial_registry where current_status <> 'available')
  || '/' || (select count(*)::text from pg_policy where polrelid = 'public.serial_registry'::regclass and polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete')),
  '7/0/0/4',
  'Z1: the undone attempts changed no row and no rule');
select * from finish();
rollback;
