-- supabase/tests/0560_receipts_and_po_lines_follow_warehouse_access.test.sql
-- Proves migration 0560 (receipts and purchase order lines follow warehouse access).
--
-- A receipt is read by a member whose warehouses include the receipt's
-- warehouse (every warehouse for manager rank and above, the assigned
-- warehouses for staff and viewers); its lines and lots are read through it. A
-- purchase order line is read by a manager or above, or by a member who may
-- read its purchase order. Receipts, lines and lots are written by staff rank
-- or above who is manager rank or has write access to the receipt's warehouse.
-- The old rules for all commands are gone (a rule for all commands also
-- answers reads). A member with no assigned warehouse reads no receipt and
-- only the purchase orders (and so the lines) that have no warehouse.
--
-- PART S  (S1-S9)    Reads: the rows each member sees (receipts, lines, lots,
--                    purchase order lines).
-- PART W  (W1-W8)    Writes: insert, change and remove receipts, lines and
--                    lots, per member kind (inside the ledger flag, so that the
--                    row rules decide and not the ledger guard).
-- PART K  (K1-K6)    Kept working: the receipt functions post and reverse as a
--                    manager, an owner, an admin and a live Act-as owner; the
--                    statements the web and the phone send give the same
--                    answer under the old and the new rules for a member who
--                    has the warehouse; the ledger guard still refuses direct
--                    writes; the all-warehouses flag follows its rows.
-- PART E  (E1-E3)    The read rules' set terms against the per-row gates they
--                    replace: same answer for every kind of member.
-- PART T  (T1-T9)    The rules as the catalog deparses them, helper bodies,
--                    triggers, grants, comments.
-- PART P  (P0-P9)    The migration's own preflight, replayed from the
--                    statements the CLI recorded.
-- PART A  (A1-A4)    The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X13)   Mutation controls: each term is the one that refuses
--                    (every mutant is built in an undone block).
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Fixture labels. Receipts: rA (order A, depot A), rB (order B, depot B), rAB
-- (order A, received into depot B), rN (order with no destination, depot A),
-- rOB (organization B), rXO (organization B's receipt stamped with depot A, a
-- row no member of depot A may read). Lines lnX and lots lotX follow their
-- receipt. Purchase order lines are named by quantity: 11 = order A, 12 =
-- order B, 13 = order with no destination, 14 = order whose destination place
-- is in no warehouse, 15 = organization B.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att, which switches role and claims inside a subtransaction
-- that is always undone, so pgTAP's own statements never run as an API role.
-- Namespace 05600000. Run via `supabase test db` after `supabase db reset`.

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
  if pg_temp.at0639('receipt_line_lots', 'receipt_line_lots_delete', 'd90a247cab1fc94f5182ea49fd5d590f') then alter policy receipt_line_lots_delete on public.receipt_line_lots using ((EXISTS ( SELECT 1 FROM (public.receipt_lines rl JOIN public.receipts r ON ((r.id = rl.receipt_id))) WHERE ((rl.id = receipt_line_lots.receipt_line_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))); end if;
  if pg_temp.at0639('receipt_line_lots', 'receipt_line_lots_insert', 'd90bcfa40b6b332fb35c48ab9a65972d') then alter policy receipt_line_lots_insert on public.receipt_line_lots with check ((EXISTS ( SELECT 1 FROM (public.receipt_lines rl JOIN public.receipts r ON ((r.id = rl.receipt_id))) WHERE ((rl.id = receipt_line_lots.receipt_line_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))); end if;
  if pg_temp.at0639('receipt_line_lots', 'receipt_line_lots_update', 'f39a8c4ec938e81a29d6ceb0ac295ff3') then alter policy receipt_line_lots_update on public.receipt_line_lots using ((EXISTS ( SELECT 1 FROM (public.receipt_lines rl JOIN public.receipts r ON ((r.id = rl.receipt_id))) WHERE ((rl.id = receipt_line_lots.receipt_line_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))) with check ((EXISTS ( SELECT 1 FROM (public.receipt_lines rl JOIN public.receipts r ON ((r.id = rl.receipt_id))) WHERE ((rl.id = receipt_line_lots.receipt_line_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))); end if;
  if pg_temp.at0639('receipt_lines', 'receipt_lines_delete', '55d3cf431197ec8ab08ca7d6ebe94f92') then alter policy receipt_lines_delete on public.receipt_lines using ((EXISTS ( SELECT 1 FROM public.receipts r WHERE ((r.id = receipt_lines.receipt_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))); end if;
  if pg_temp.at0639('receipt_lines', 'receipt_lines_insert', '29e152e112d1aa2f37ab06809580b2ed') then alter policy receipt_lines_insert on public.receipt_lines with check ((EXISTS ( SELECT 1 FROM public.receipts r WHERE ((r.id = receipt_lines.receipt_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))); end if;
  if pg_temp.at0639('receipt_lines', 'receipt_lines_update', 'ffece65d8701ee46332221f9cb8d20aa') then alter policy receipt_lines_update on public.receipt_lines using ((EXISTS ( SELECT 1 FROM public.receipts r WHERE ((r.id = receipt_lines.receipt_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))) with check ((EXISTS ( SELECT 1 FROM public.receipts r WHERE ((r.id = receipt_lines.receipt_id) AND ( SELECT public.has_org_role(r.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(r.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'write'::text)))))); end if;
  if pg_temp.at0639('receipts', 'receipts_delete', '4b4a9112165f898813ed2747d891b5e7') then alter policy receipts_delete on public.receipts using ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))); end if;
  if pg_temp.at0639('receipts', 'receipts_insert', '7b16f2c3d670fee2adfee9bbd4cc251d') then alter policy receipts_insert on public.receipts with check ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(receipts.warehouse_id, receipts.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))); end if;
  if pg_temp.at0639('receipts', 'receipts_update', '92364678e3a44f11aae45b483acbc04f') then alter policy receipts_update on public.receipts using ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))) with check ((( SELECT public.has_org_role(receipts.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(receipts.warehouse_id, receipts.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(receipts.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_orgmates', '730f6d189e4eef7fde84f84e7af684a7') then alter policy user_profiles_select_orgmates on public.user_profiles using ((EXISTS ( SELECT 1 FROM (public.organization_members me JOIN public.organization_members them ON ((them.organization_id = me.organization_id))) WHERE ((me.user_id = auth.uid()) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id))))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_self', 'fced6467551fd197302c0fbf7098b298') then alter policy user_profiles_select_self on public.user_profiles using ((id = auth.uid())); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_update_self', '7e8f0ccaf39b6f8f4b693541ab982da6') then alter policy user_profiles_update_self on public.user_profiles using ((id = auth.uid())) with check ((id = auth.uid())); end if;
  if pg_temp.at0639('user_warehouse_assignments', 'uwa_select_own', '77c2a4ef442e93891b23291189f8450e') then alter policy uwa_select_own on public.user_warehouse_assignments using (((user_id = auth.uid()) OR ( SELECT public.has_org_role(user_warehouse_assignments.organization_id, 'admin'::text) AS has_org_role))); end if;
  if pg_temp.at0639('warehouse_charters', 'wc_select', '288612b71183755605108bbb0e7cf2c2') then alter policy wc_select on public.warehouse_charters using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = warehouse_charters.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('warehouses', 'warehouses_select', '20d05de01b363d6099bab963f4c0ba02') then alter policy warehouses_select on public.warehouses using ((( SELECT public.is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT public.has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), id, 'read'::text)))); end if;
end $$;
select plan(64);
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.purchase_order_items',
  'public.purchase_orders',
  'public.receipt_line_lots',
  'public.receipt_lines',
  'public.receipts'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA  '\'05600000-0000-4000-8000-00000000000a\''
\set orgB  '\'05600000-0000-4000-8000-00000000000b\''
\set own   '\'05600000-0000-4000-8000-0000000000a1\''
\set adm   '\'05600000-0000-4000-8000-0000000000a2\''
\set mgr   '\'05600000-0000-4000-8000-0000000000a3\''
\set mg2   '\'05600000-0000-4000-8000-0000000000a4\''
\set sa    '\'05600000-0000-4000-8000-0000000000a5\''
\set sb    '\'05600000-0000-4000-8000-0000000000a6\''
\set sab   '\'05600000-0000-4000-8000-0000000000a7\''
\set sn    '\'05600000-0000-4000-8000-0000000000a8\''
\set sc    '\'05600000-0000-4000-8000-0000000000a9\''
\set va    '\'05600000-0000-4000-8000-0000000000aa\''
\set vn    '\'05600000-0000-4000-8000-0000000000ab\''
\set dis   '\'05600000-0000-4000-8000-0000000000ac\''
\set exp   '\'05600000-0000-4000-8000-0000000000ad\''
\set liv   '\'05600000-0000-4000-8000-0000000000ae\''
\set sp    '\'05600000-0000-4000-8000-0000000000af\''
\set sf    '\'05600000-0000-4000-8000-0000000000b4\''
\set sfn   '\'05600000-0000-4000-8000-0000000000b5\''
\set bo    '\'05600000-0000-4000-8000-0000000000b1\''
\set bs    '\'05600000-0000-4000-8000-0000000000b2\''
\set whA   '\'05600000-0000-4000-8000-0000000000e1\''
\set whB   '\'05600000-0000-4000-8000-0000000000e2\''
\set whC   '\'05600000-0000-4000-8000-0000000000e3\''
\set dkA   '\'05600000-0000-4000-8000-0000000000f1\''
\set dkB   '\'05600000-0000-4000-8000-0000000000f2\''
\set dkW   '\'05600000-0000-4000-8000-0000000000f3\''
\set dkC   '\'05600000-0000-4000-8000-0000000000f4\''
\set iA    '\'05600000-0000-4000-8000-000000000101\''
\set iB    '\'05600000-0000-4000-8000-000000000102\''
\set iOB   '\'05600000-0000-4000-8000-000000000103\''
\set iL    '\'05600000-0000-4000-8000-000000000104\''
\set poA   '\'05600000-0000-4000-8000-000000000201\''
\set poB   '\'05600000-0000-4000-8000-000000000202\''
\set poN   '\'05600000-0000-4000-8000-000000000203\''
\set poW   '\'05600000-0000-4000-8000-000000000204\''
\set poOB  '\'05600000-0000-4000-8000-000000000205\''
\set poK   '\'05600000-0000-4000-8000-000000000206\''
\set plA   '\'05600000-0000-4000-8000-000000000301\''
\set plB   '\'05600000-0000-4000-8000-000000000302\''
\set plN   '\'05600000-0000-4000-8000-000000000303\''
\set plW   '\'05600000-0000-4000-8000-000000000304\''
\set plOB  '\'05600000-0000-4000-8000-000000000305\''
\set plK   '\'05600000-0000-4000-8000-000000000306\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:own, 'own@s10b.invalid', '{}'), (:adm, 'adm@s10b.invalid', '{}'), (:mgr, 'mgr@s10b.invalid', '{}'),
  (:mg2, 'mg2@s10b.invalid', '{}'), (:sa, 'sa@s10b.invalid', '{}'), (:sb, 'sb@s10b.invalid', '{}'),
  (:sab, 'sab@s10b.invalid', '{}'), (:sn, 'sn@s10b.invalid', '{}'), (:sc, 'sc@s10b.invalid', '{}'),
  (:va, 'va@s10b.invalid', '{}'), (:vn, 'vn@s10b.invalid', '{}'), (:dis, 'dis@s10b.invalid', '{}'),
  (:exp, 'exp@s10b.invalid', '{}'), (:liv, 'liv@s10b.invalid', '{}'), (:sp, 'sp@s10b.invalid', '{}'),
  (:sf, 'sf@s10b.invalid', '{}'), (:sfn, 'sfn@s10b.invalid', '{}'),
  (:bo, 'bo@s10b.invalid', '{}'), (:bs, 'bs@s10b.invalid', '{}');
insert into public.organizations (id, name, slug) values
  (:orgA, 'S10b Org A', 's10b-org-a'), (:orgB, 'S10b Org B', 's10b-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own, 'owner', now()),   (:orgA, :adm, 'admin', now()),   (:orgA, :mgr, 'manager', now()),
  (:orgA, :mg2, 'manager', now()), (:orgA, :sa, 'staff', now()),    (:orgA, :sb, 'staff', now()),
  (:orgA, :sab, 'staff', now()),   (:orgA, :sn, 'staff', now()),    (:orgA, :sc, 'staff', now()),
  (:orgA, :va, 'viewer', now()),   (:orgA, :vn, 'viewer', now()),   (:orgA, :dis, 'manager', now()),
  (:orgA, :sp, 'staff', now()),    (:orgA, :sf, 'staff', now()),    (:orgA, :sfn, 'staff', now()),
  (:orgB, :bo, 'owner', now()),    (:orgB, :bs, 'staff', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :liv, 'owner', now(), now() + interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :dis;
update public.organization_members set all_warehouses = true where user_id in (:sf, :sfn);
-- mg2 is a manager whose purchase_orders:read permission is revoked; sp is staff of depot A with the same revocation.
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :mg2, 'purchase_orders:read', false), (:orgA, :sp, 'purchase_orders:read', false);
insert into public.warehouses (id, organization_id, name, code) values
  (:whA, :orgA, 'S10b Depot A', 'S10BWA'), (:whB, :orgA, 'S10b Depot B', 'S10BWB'),
  (:whC, :orgB, 'S10b Depot C', 'S10BWC');
insert into public.charters (id, organization_id, name, code) values
  ('05600000-0000-4000-8000-0000000000d1', :orgA, 'S10b Charter 1', 'S10BC1');
insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values
  (:orgA, :whA, '05600000-0000-4000-8000-0000000000d1');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, charter_id) values
  (:orgA, :sa, :whA, null), (:orgA, :sb, :whB, null),
  (:orgA, :sab, :whA, null), (:orgA, :sab, :whB, null),
  (:orgA, :sc, :whA, '05600000-0000-4000-8000-0000000000d1'),
  (:orgA, :sp, :whA, null),
  (:orgA, :va, :whA, null),
  (:orgA, :sf, :whA, null), (:orgA, :sf, :whB, null),
  (:orgB, :bs, :whC, null)
  on conflict do nothing;
-- sfn: the flag is set and no assignment row exists (the flag materializes rows; none are left).
delete from public.user_warehouse_assignments where user_id = :sfn;
insert into public.locations (id, organization_id, name, warehouse_id) values
  (:dkA, :orgA, 'S10b Dock A', :whA), (:dkB, :orgA, 'S10b Dock B', :whB),
  (:dkW, :orgA, 'S10b Dock none', null), (:dkC, :orgB, 'S10b Dock C', :whC);
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, status, tracking_type) values
  (:iA,  :orgA, :whA, 'S10B-A',  'Item A',  'active', 'none'),
  (:iB,  :orgA, :whB, 'S10B-B',  'Item B',  'active', 'none'),
  (:iOB, :orgB, :whC, 'S10B-OB', 'Item OB', 'active', 'none'),
  (:iL,  :orgA, :whA, 'S10B-L',  'Item L',  'active', 'lot');
delete from public.item_stock_levels where item_id = :iL;
-- Purchase orders: A (destination depot A), B (depot B), N (no destination),
-- W (destination place in no warehouse), OB (organization B), K (for the
-- receipt functions; destination depot A).
insert into public.purchase_orders (id, organization_id, po_number, status, destination_location_id) values
  (:poA,  :orgA, 'S10B-PO-A', 'ordered', :dkA), (:poB, :orgA, 'S10B-PO-B', 'ordered', :dkB),
  (:poN,  :orgA, 'S10B-PO-N', 'ordered', null), (:poW, :orgA, 'S10B-PO-W', 'ordered', :dkW),
  (:poOB, :orgB, 'S10B-PO-OB', 'ordered', :dkC), (:poK, :orgA, 'S10B-PO-K', 'ordered', :dkA);
insert into public.purchase_order_items (id, organization_id, purchase_order_id, item_id, quantity_ordered, quantity_received, unit_cost) values
  (:plA,  :orgA, :poA,  :iA,  11, 0, 1), (:plB, :orgA, :poB, :iB, 12, 0, 1),
  (:plN,  :orgA, :poN,  :iA,  13, 0, 1), (:plW, :orgA, :poW, :iA, 14, 0, 1),
  (:plOB, :orgB, :poOB, :iOB, 15, 0, 1), (:plK, :orgA, :poK, :iL, 90, 0, 1);
insert into public.receipts (id, organization_id, purchase_order_id, warehouse_id, receipt_number, status, immutable_hash, received_by) values
  ('05600000-0000-4000-8000-000000000401', :orgA, :poA,  :whA, 'rA',  'posted', 'h1', :mgr),
  ('05600000-0000-4000-8000-000000000402', :orgA, :poB,  :whB, 'rB',  'posted', 'h2', :mgr),
  ('05600000-0000-4000-8000-000000000403', :orgA, :poA,  :whB, 'rAB', 'posted', 'h3', :mgr),
  ('05600000-0000-4000-8000-000000000404', :orgA, :poN,  :whA, 'rN',  'posted', 'h4', :mgr),
  ('05600000-0000-4000-8000-000000000405', :orgB, :poOB, :whC, 'rOB', 'posted', 'h5', :bo),
  ('05600000-0000-4000-8000-000000000406', :orgB, :poOB, :whA, 'rXO', 'posted', 'h6', :bo);
insert into public.receipt_lines (id, receipt_id, purchase_order_line_id, item_id, qty_received_base, qty_accepted_base, notes) values
  ('05600000-0000-4000-8000-000000000501', '05600000-0000-4000-8000-000000000401', :plA,  :iA,  1, 1, 'lnA'),
  ('05600000-0000-4000-8000-000000000502', '05600000-0000-4000-8000-000000000402', :plB,  :iB,  1, 1, 'lnB'),
  ('05600000-0000-4000-8000-000000000503', '05600000-0000-4000-8000-000000000403', :plA,  :iA,  1, 1, 'lnAB'),
  ('05600000-0000-4000-8000-000000000504', '05600000-0000-4000-8000-000000000404', :plN,  :iA,  1, 1, 'lnN'),
  ('05600000-0000-4000-8000-000000000505', '05600000-0000-4000-8000-000000000405', :plOB, :iOB, 1, 1, 'lnOB'),
  ('05600000-0000-4000-8000-000000000506', '05600000-0000-4000-8000-000000000406', :plOB, :iOB, 1, 1, 'lnXO');
insert into public.receipt_line_lots (id, receipt_line_id, lot_number, qty_base) values
  ('05600000-0000-4000-8000-000000000601', '05600000-0000-4000-8000-000000000501', 'lotA', 1),
  ('05600000-0000-4000-8000-000000000602', '05600000-0000-4000-8000-000000000502', 'lotB', 1),
  ('05600000-0000-4000-8000-000000000603', '05600000-0000-4000-8000-000000000503', 'lotAB', 1),
  ('05600000-0000-4000-8000-000000000604', '05600000-0000-4000-8000-000000000504', 'lotN', 1),
  ('05600000-0000-4000-8000-000000000605', '05600000-0000-4000-8000-000000000505', 'lotOB', 1),
  ('05600000-0000-4000-8000-000000000606', '05600000-0000-4000-8000-000000000506', 'lotXO', 1);

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- One statement as p_as with p_sub's claims, then ALWAYS undone: 'ok:<rows>'
-- or 'ERR:<sqlstate>:<message>'. With p_ledger the statement runs inside the
-- stock ledger's flag (so the ledger guard lets the API role's write reach the
-- row rules, as it does inside the receipt functions).
create function pg_temp.att(p_as text, p_sub uuid, p_sql text, p_ledger boolean default false) returns text language plpgsql as $$
declare v_state text; v_msg text; v_rows bigint;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    if p_ledger then
      perform set_config('stockpilot.ledger', pg_current_xact_id()::text, true);
    end if;
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XX560', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX560' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- One write in short form (inside the ledger flag): the rows written, or E for
-- a refusal by a row rule (42501).
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql, true);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return v;
end $$;

-- The labels p_sql selects (one text column, sorted) as p_as with p_sub's
-- claims, joined with ','; 'none' for no row.
create function pg_temp.seenq(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute 'select coalesce(string_agg(x, '','' order by x), ''none'') from (' || p_sql || ') q(x)' into v;
    raise exception using errcode = 'XX560', message = 'undo:' || v;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX560' then return substr(v_msg, 6); end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;
create function pg_temp.q_rc() returns text language sql as $$ select $q$select receipt_number from public.receipts where receipt_number ~ '^r[A-Z]'$q$ $$;
create function pg_temp.q_ln() returns text language sql as $$ select $q$select notes from public.receipt_lines where notes like 'ln%'$q$ $$;
create function pg_temp.q_lot() returns text language sql as $$ select $q$select lot_number from public.receipt_line_lots where lot_number like 'lot%'$q$ $$;
create function pg_temp.q_pl() returns text language sql as $$ select $q$select quantity_ordered::int::text from public.purchase_order_items where quantity_ordered between 11 and 15$q$ $$;
create function pg_temp.rc(p_as text, p_sub uuid) returns text language sql as $$ select pg_temp.seenq(p_as, p_sub, pg_temp.q_rc()) $$;
create function pg_temp.ln(p_as text, p_sub uuid) returns text language sql as $$ select pg_temp.seenq(p_as, p_sub, pg_temp.q_ln()) $$;
create function pg_temp.lot(p_as text, p_sub uuid) returns text language sql as $$ select pg_temp.seenq(p_as, p_sub, pg_temp.q_lot()) $$;
create function pg_temp.pl(p_as text, p_sub uuid) returns text language sql as $$ select pg_temp.seenq(p_as, p_sub, pg_temp.q_pl()) $$;

-- A prepared change (p_prep, run as the test superuser) first, then the
-- function, everything ALWAYS undone.
create function pg_temp.after(p_prep text, p_fn text, p_as text, p_sub uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    execute format('select pg_temp.%I(%L, %L)', p_fn, p_as, p_sub) into v;
    raise exception using errcode = 'XX560', message = 'undo';
  exception when sqlstate 'XX560' then
    null;
  end;
  return v;
end $$;
create function pg_temp.sh_after(p_prep text, p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.sh(p_as, p_sub, p_sql);
    raise exception using errcode = 'XX560', message = 'undo';
  exception when sqlstate 'XX560' then
    null;
  end;
  return v;
end $$;

-- The rules as they were before 0560 (statements; run by the test superuser).
create function pg_temp.old_state() returns text language sql as $f$
select $s$
drop policy receipts_select on public.receipts;
drop policy receipts_insert on public.receipts;
drop policy receipts_update on public.receipts;
drop policy receipts_delete on public.receipts;
drop policy receipt_lines_select on public.receipt_lines;
drop policy receipt_lines_insert on public.receipt_lines;
drop policy receipt_lines_update on public.receipt_lines;
drop policy receipt_lines_delete on public.receipt_lines;
drop policy receipt_line_lots_select on public.receipt_line_lots;
drop policy receipt_line_lots_insert on public.receipt_line_lots;
drop policy receipt_line_lots_update on public.receipt_line_lots;
drop policy receipt_line_lots_delete on public.receipt_line_lots;
drop policy purchase_order_items_select on public.purchase_order_items;
create policy receipts_select on public.receipts
  for select using (exists (select 1 from public.organization_members m
    where m.user_id = auth.uid() and m.organization_id = receipts.organization_id and m.accepted_at is not null));
create policy receipts_write on public.receipts for all to authenticated
  using ((select public.has_org_role(receipts.organization_id, 'staff')))
  with check ((select public.has_org_role(receipts.organization_id, 'staff'))
    and (select public.warehouse_in_org(receipts.warehouse_id, receipts.organization_id)));
create policy receipt_lines_select on public.receipt_lines
  for select using (exists (select 1 from public.receipts r where r.id = receipt_lines.receipt_id
    and exists (select 1 from public.organization_members m
      where m.user_id = auth.uid() and m.organization_id = r.organization_id and m.accepted_at is not null)));
create policy receipt_lines_write on public.receipt_lines for all to authenticated
  using (exists (select 1 from public.receipts r where r.id = receipt_lines.receipt_id
    and (select public.has_org_role(r.organization_id, 'staff'))))
  with check (exists (select 1 from public.receipts r where r.id = receipt_lines.receipt_id
    and (select public.has_org_role(r.organization_id, 'staff'))));
create policy receipt_line_lots_select on public.receipt_line_lots
  for select using (exists (select 1 from public.receipt_lines rl join public.receipts r on r.id = rl.receipt_id
    where rl.id = receipt_line_lots.receipt_line_id
      and exists (select 1 from public.organization_members m
        where m.user_id = auth.uid() and m.organization_id = r.organization_id and m.accepted_at is not null)));
create policy receipt_line_lots_write on public.receipt_line_lots for all to authenticated
  using (exists (select 1 from public.receipt_lines rl join public.receipts r on r.id = rl.receipt_id
    where rl.id = receipt_line_lots.receipt_line_id and (select public.has_org_role(r.organization_id, 'staff'))))
  with check (exists (select 1 from public.receipt_lines rl join public.receipts r on r.id = rl.receipt_id
    where rl.id = receipt_line_lots.receipt_line_id and (select public.has_org_role(r.organization_id, 'staff'))));
create policy purchase_order_items_select on public.purchase_order_items
  for select to authenticated using ((select public.is_org_member(purchase_order_items.organization_id)))
$s$
$f$;

-- The rules of one table as the migration's preflight reads them (fingerprint
-- of the deparse, and the count), with search_path pinned.
create function pg_temp.fp(p_tbl text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform pg_temp.s6p_gate_off();
    perform set_config('search_path', 'public, extensions', true);
    select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                          || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1) from unnest(pol.polroles) x)
                          || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                          || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
           || '/' || count(*)
      into v from pg_policy pol where pol.polrelid = to_regclass(p_tbl);
    raise exception using errcode = 'XX560', message = 'undo';
  exception when sqlstate 'XX560' then
    null;
  end;
  return v;
end $$;
-- The text of one rule.
create function pg_temp.pol(p_tbl text, p_name text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform pg_temp.s6p_gate_off();
    perform set_config('search_path', 'public, extensions', true);
    select coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-') || ' || ' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-')
      into v from pg_policy pol where pol.polrelid = to_regclass(p_tbl) and pol.polname = p_name;
    raise exception using errcode = 'XX560', message = 'undo';
  exception when sqlstate 'XX560' then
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
-- 'ok', or '<sqlstate>:<hint>:<names>'. With p_mid, the preflight blocks run,
-- then p_mid, then the post-check (the privilege comparison path).
create function pg_temp.try_block(p_tag text, p_prep text, p_mid text default null) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.back0639();
    perform pg_temp.s6p_gate_off();
    if p_prep is not null then
      execute p_prep;
    end if;
    if p_mid is not null then
      execute pg_temp.mig('0560', '$pre560$');
      execute p_mid;
    end if;
    execute pg_temp.mig('0560', p_tag);
    raise exception using errcode = 'XX560', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX560' then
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
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock', 'AccessShareLock')
       and c.relname in ('receipts', 'receipt_lines', 'receipt_line_lots', 'purchase_order_items', 'purchase_orders', 'inventory_items', 'locations', 'organization_members');
    raise exception using errcode = 'XX560', message = 'undo';
  exception when sqlstate 'XX560' then
    null;
  end;
  return v;
end $$;

-- ═══ PART S: reads ══════════════════════════════════════════════════════════
select is(pg_temp.rc('authenticated', :sa) || ' | ' || pg_temp.rc('authenticated', :sb) || ' | ' || pg_temp.rc('authenticated', :sab),
  'rA,rN | rAB,rB | rA,rAB,rB,rN',
  'S1: staff assigned to depot A reads the receipts into depot A (rA, rN); staff of depot B those into depot B (rAB, rB); staff of both depots read both; none reads organization B''s receipts');
select is(
  pg_temp.rc('authenticated', :own) || ' | ' || pg_temp.rc('authenticated', :adm) || ' | ' || pg_temp.rc('authenticated', :mgr)
  || ' | ' || pg_temp.rc('authenticated', :mg2) || ' | ' || pg_temp.rc('authenticated', :liv),
  'rA,rAB,rB,rN | rA,rAB,rB,rN | rA,rAB,rB,rN | rA,rAB,rB,rN | rA,rAB,rB,rN',
  'S2: owner, admin, managers (one with purchase_orders:read revoked) and a live Act-as owner read every receipt of their organization, with no depot assignment');
select is(
  pg_temp.rc('authenticated', :sn) || ' | ' || pg_temp.rc('authenticated', :vn) || ' | ' || pg_temp.rc('authenticated', :va)
  || ' | ' || pg_temp.rc('authenticated', :sc) || ' | ' || pg_temp.rc('authenticated', :sp),
  'none | none | rA,rN | rA,rN | rA,rN',
  'S3: staff and a viewer with no assigned depot read no receipt; a viewer of depot A, staff on a charter of depot A and staff of depot A without purchase_orders:read read the receipts into depot A (the rule is the warehouse)');
select is(
  pg_temp.rc('authenticated', :dis) || ' | ' || pg_temp.rc('authenticated', :exp) || ' | ' || pg_temp.rc('authenticated', :bo)
  || ' | ' || pg_temp.rc('authenticated', :bs) || ' | ' || pg_temp.rc('authenticated', null) || ' | ' || pg_temp.rc('anon', null),
  'none | none | rOB | rOB | none | none',
  'S4: a disabled account and an expired Act-as seat read nothing; organization B''s owner and staff read rOB only, not rXO (organization B''s receipt stamped with depot A) and not organization A''s; a request with no sign-in reads nothing');
select is(
  pg_temp.rc('authenticated', :sf) || ' | ' || pg_temp.rc('authenticated', :sfn),
  'rA,rAB,rB,rN | none',
  'S5: a member whose all-warehouses flag is set follows the assignment rows the flag materializes (rows at both depots: both; flag with no rows: none), as the other stock tables do');
select is(
  pg_temp.ln('authenticated', :sa) || ' / ' || pg_temp.ln('authenticated', :sb) || ' / ' || pg_temp.ln('authenticated', :sab) || ' / ' || pg_temp.ln('authenticated', :mgr)
  || ' / ' || pg_temp.ln('authenticated', :sn) || ' / ' || pg_temp.ln('authenticated', :va) || ' / ' || pg_temp.ln('authenticated', :dis) || ' / ' || pg_temp.ln('authenticated', :bs),
  'lnA,lnN / lnAB,lnB / lnA,lnAB,lnB,lnN / lnA,lnAB,lnB,lnN / none / lnA,lnN / none / lnOB',
  'S6: receipt lines follow their receipt: depot A staff, depot B staff, both, manager, no depot, viewer of depot A, disabled account, organization B');
select is(
  pg_temp.lot('authenticated', :sa) || ' / ' || pg_temp.lot('authenticated', :sb) || ' / ' || pg_temp.lot('authenticated', :sab) || ' / ' || pg_temp.lot('authenticated', :own)
  || ' / ' || pg_temp.lot('authenticated', :sn) || ' / ' || pg_temp.lot('authenticated', :va) || ' / ' || pg_temp.lot('authenticated', :exp) || ' / ' || pg_temp.lot('authenticated', :bs),
  'lotA,lotN / lotAB,lotB / lotA,lotAB,lotB,lotN / lotA,lotAB,lotB,lotN / none / lotA,lotN / none / lotOB',
  'S7: lots follow their receipt line (and so their receipt) the same way');
select is(
  pg_temp.pl('authenticated', :sa) || ' | ' || pg_temp.pl('authenticated', :sb) || ' | ' || pg_temp.pl('authenticated', :sab) || ' | ' || pg_temp.pl('authenticated', :sn)
  || ' | ' || pg_temp.pl('authenticated', :va) || ' | ' || pg_temp.pl('authenticated', :vn) || ' | ' || pg_temp.pl('authenticated', :sp)
  || ' | ' || pg_temp.pl('authenticated', :sfn),
  '11,13,14 | 12,13,14 | 11,12,13,14 | 13,14 | 11,13,14 | 13,14 | none | 13,14',
  'S8: purchase order lines (11 depot A, 12 depot B, 13 no destination, 14 place in no warehouse) follow their purchase order: staff by depot, with no depot only the orders with no warehouse (13, 14), a viewer by depot, staff without purchase_orders:read none');
select is(
  pg_temp.pl('authenticated', :own) || ' | ' || pg_temp.pl('authenticated', :adm) || ' | ' || pg_temp.pl('authenticated', :mgr) || ' | ' || pg_temp.pl('authenticated', :mg2)
  || ' | ' || pg_temp.pl('authenticated', :liv) || ' | ' || pg_temp.pl('authenticated', :dis) || ' | ' || pg_temp.pl('authenticated', :exp)
  || ' | ' || pg_temp.pl('authenticated', :bs) || ' | ' || pg_temp.pl('authenticated', :bo),
  '11,12,13,14 | 11,12,13,14 | 11,12,13,14 | 11,12,13,14 | 11,12,13,14 | none | none | 15 | 15',
  'S9: owner, admin, manager, a manager whose purchase_orders:read is revoked and a live Act-as owner read every line of their organization; a disabled account and an expired seat read none; organization B reads its own line (15) only');

-- ═══ PART W: writes (inside the ledger flag) ════════════════════════════════
-- The inserts the matrix tries: a receipt at depot A, at depot B, and at depot C
-- (organization B's depot, stamped organization A): '1/E/E' means the first lands.
create function pg_temp.ins3(p_as text, p_sub uuid) returns text language sql as $$
  select string_agg(pg_temp.sh(p_as, p_sub, format($q$insert into public.receipts (organization_id, purchase_order_id, warehouse_id, receipt_number, status, immutable_hash, received_by)
    values ('05600000-0000-4000-8000-00000000000a', '05600000-0000-4000-8000-000000000201', %L, 'new-1', 'posted', 'hn', '05600000-0000-4000-8000-0000000000a3')$q$, w)), '/' order by o)
  from (values (1, '05600000-0000-4000-8000-0000000000e1'), (2, '05600000-0000-4000-8000-0000000000e2'), (3, '05600000-0000-4000-8000-0000000000e3')) v(o, w)
$$;
select is(
  pg_temp.ins3('authenticated', :sa) || ' | ' || pg_temp.ins3('authenticated', :sb) || ' | ' || pg_temp.ins3('authenticated', :sab) || ' | ' || pg_temp.ins3('authenticated', :sc),
  '1/E/E | E/1/E | 1/1/E | 1/E/E',
  'W1: staff insert a receipt at the depots they work in and are refused at the others; a depot of another organization is refused for everyone (the receipt must name a depot of its own organization)');
select is(
  pg_temp.ins3('authenticated', :mgr) || ' | ' || pg_temp.ins3('authenticated', :adm) || ' | ' || pg_temp.ins3('authenticated', :own) || ' | ' || pg_temp.ins3('authenticated', :liv)
  || ' | ' || pg_temp.ins3('authenticated', :mg2),
  '1/1/E | 1/1/E | 1/1/E | 1/1/E | 1/1/E',
  'W2: manager rank and above insert a receipt at any depot of the organization');
select is(
  pg_temp.ins3('authenticated', :sn) || ' | ' || pg_temp.ins3('authenticated', :va) || ' | ' || pg_temp.ins3('authenticated', :vn) || ' | ' || pg_temp.ins3('authenticated', :exp)
  || ' | ' || pg_temp.ins3('authenticated', :dis) || ' | ' || pg_temp.ins3('authenticated', :bo) || ' | ' || pg_temp.ins3('authenticated', :sfn)
  || ' | ' || pg_temp.ins3('service_role', null),
  'E/E/E | E/E/E | E/E/E | E/E/E | E/E/E | E/E/E | E/E/E | 1/1/1',
  'W3: staff with no depot, viewers (even assigned), an expired seat, a disabled account, another organization''s owner and a flag member with no rows are refused everywhere; the service role writes');
-- Changes (a note, with RETURNING), moves of a receipt to the other depot, removals.
create function pg_temp.chg(p_as text, p_sub uuid, p_label text) returns text language sql as $$
  select pg_temp.sh(p_as, p_sub, format($q$update public.receipts set notes = 'x' where receipt_number = %L returning id$q$, p_label))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.receipts set warehouse_id = '05600000-0000-4000-8000-0000000000e2' where receipt_number = %L returning id$q$, p_label))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.receipts where receipt_number = %L returning id$q$, p_label))
$$;
select is(
  pg_temp.chg('authenticated', :sa, 'rA') || ' | ' || pg_temp.chg('authenticated', :sa, 'rB') || ' | ' || pg_temp.chg('authenticated', :sa, 'rAB')
  || ' | ' || pg_temp.chg('authenticated', :sb, 'rA') || ' | ' || pg_temp.chg('authenticated', :sab, 'rAB'),
  '1/E/1 | 0/0/0 | 0/0/0 | 0/0/0 | 1/1/1',
  'W4: staff of depot A change and remove a receipt into depot A and cannot move it to depot B (the new row is refused); the receipts into depot B are not theirs (no row matches); staff of depot B none of depot A''s; staff of both change a receipt of either');
select is(
  pg_temp.chg('authenticated', :mgr, 'rAB') || ' | ' || pg_temp.chg('authenticated', :adm, 'rB') || ' | ' || pg_temp.chg('authenticated', :own, 'rA')
  || ' | ' || pg_temp.chg('authenticated', :sn, 'rA') || ' | ' || pg_temp.chg('authenticated', :va, 'rA') || ' | ' || pg_temp.chg('authenticated', :bo, 'rA')
  || ' | ' || pg_temp.chg('authenticated', :exp, 'rA') || ' | ' || pg_temp.chg('service_role', null, 'rA'),
  '1/1/1 | 1/1/1 | 1/1/1 | 0/0/0 | 0/0/0 | 0/0/0 | 0/0/0 | 1/1/1',
  'W5: managers and above change, move and remove receipts at either depot; staff with no depot, a viewer, another organization''s owner and an expired seat match no row; the service role writes');
-- Lines and lots: insert under a receipt, change and remove one.
create function pg_temp.lnw(p_as text, p_sub uuid, p_rc text) returns text language sql as $$
  select pg_temp.sh(p_as, p_sub, format($q$insert into public.receipt_lines (receipt_id, purchase_order_line_id, item_id, qty_received_base, qty_accepted_base, notes)
      select r.id, '05600000-0000-4000-8000-000000000301', '05600000-0000-4000-8000-000000000101', 1, 1, 'new' from public.receipts r where r.receipt_number = %L$q$, p_rc))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.receipt_lines set notes = 'y' where notes = %L returning id$q$, 'ln' || substr(p_rc, 2)))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.receipt_lines where notes = %L returning id$q$, 'ln' || substr(p_rc, 2)))
$$;
create function pg_temp.lotw(p_as text, p_sub uuid, p_rc text) returns text language sql as $$
  select pg_temp.sh(p_as, p_sub, format($q$insert into public.receipt_line_lots (receipt_line_id, lot_number, qty_base)
      select l.id, 'new', 1 from public.receipt_lines l where l.notes = %L$q$, 'ln' || substr(p_rc, 2)))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.receipt_line_lots set qty_base = 2 where lot_number = %L returning id$q$, 'lot' || substr(p_rc, 2)))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.receipt_line_lots where lot_number = %L returning id$q$, 'lot' || substr(p_rc, 2)))
$$;
select is(
  pg_temp.lnw('authenticated', :sa, 'rA') || ' | ' || pg_temp.lnw('authenticated', :sa, 'rB') || ' | ' || pg_temp.lnw('authenticated', :sb, 'rA')
  || ' | ' || pg_temp.lnw('authenticated', :sab, 'rAB') || ' | ' || pg_temp.lnw('authenticated', :sn, 'rA') || ' | ' || pg_temp.lnw('authenticated', :va, 'rA'),
  '1/1/1 | 0/0/0 | 0/0/0 | 1/1/1 | 0/0/0 | E/0/0',
  'W6: receipt lines are written by staff who work in the receipt''s depot (insert, change, remove); not under a receipt into another depot; not by staff with no depot or a viewer (a line of a receipt the member cannot read matches nothing)');
select is(
  pg_temp.lnw('authenticated', :mgr, 'rB') || ' | ' || pg_temp.lnw('authenticated', :own, 'rAB') || ' | ' || pg_temp.lnw('authenticated', :adm, 'rA')
  || ' | ' || pg_temp.lnw('authenticated', :bo, 'rA') || ' | ' || pg_temp.lnw('service_role', null, 'rB'),
  '1/1/1 | 1/1/1 | 1/1/1 | 0/0/0 | 1/1/1',
  'W7: managers and above write lines under any receipt of their organization; another organization''s owner none; the service role writes');
select is(
  pg_temp.lotw('authenticated', :sa, 'rA') || ' | ' || pg_temp.lotw('authenticated', :sa, 'rB') || ' | ' || pg_temp.lotw('authenticated', :sb, 'rA')
  || ' | ' || pg_temp.lotw('authenticated', :sab, 'rAB') || ' | ' || pg_temp.lotw('authenticated', :sn, 'rA') || ' | ' || pg_temp.lotw('authenticated', :mgr, 'rB')
  || ' | ' || pg_temp.lotw('authenticated', :va, 'rA') || ' | ' || pg_temp.lotw('authenticated', :bo, 'rA'),
  '1/1/1 | 0/0/0 | 0/0/0 | 1/1/1 | 0/0/0 | 1/1/1 | E/0/0 | 0/0/0',
  'W8: lots follow the same rule through their line and receipt: staff of the depot and managers write; staff of another depot, with no depot, a viewer and another organization write none');

-- ═══ PART K: kept working ═══════════════════════════════════════════════════
-- The receipt functions run as the caller and need manager rank in their
-- bodies. Post a lot-tracked receipt of order K into depot A and reverse it;
-- read back the receipts, lines and lots of order K at each step.
create function pg_temp.receipt_run(p_sub uuid, p_key text) returns text language plpgsql as $$
declare v_receipt public.receipts; v_state text; v_msg text; v_a text; v_b text;
begin
  begin
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    perform set_config('role', 'authenticated', true);
    select * into v_receipt from public.post_receipt_v2(
      '05600000-0000-4000-8000-000000000206'::uuid, '05600000-0000-4000-8000-0000000000e1'::uuid,
      jsonb_build_array(jsonb_build_object('po_line_id', '05600000-0000-4000-8000-000000000306',
        'qty_received', 2, 'qty_accepted', 2, 'qty_rejected', 0, 'unit_cost', 1,
        'lots', jsonb_build_array(jsonb_build_object('lot_number', p_key || '-lot', 'qty_base', 2)))),
      'idem-' || p_key, 'hash-' || p_key, null);
    select (select count(*) from public.receipts where purchase_order_id = '05600000-0000-4000-8000-000000000206')
           || '/' || (select count(*) from public.receipt_lines l join public.receipts r on r.id = l.receipt_id where r.purchase_order_id = '05600000-0000-4000-8000-000000000206')
           || '/' || (select count(*) from public.receipt_line_lots where lot_number = p_key || '-lot') into v_a;
    perform public.reverse_receipt(v_receipt.id, 'S10b reversal');
    select (select count(*) from public.receipts where purchase_order_id = '05600000-0000-4000-8000-000000000206')
           || '/' || (select count(*) from public.receipt_lines l join public.receipts r on r.id = l.receipt_id where r.purchase_order_id = '05600000-0000-4000-8000-000000000206')
           || '/' || (select count(*) from public.receipt_line_lots where lot_number = p_key || '-lot') into v_b;
    raise exception using errcode = 'XX560', message = 'undo:' || v_a || ',' || v_b;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX560' then return substr(v_msg, 6); end if;
  return 'ERR:' || v_state || ':' || v_msg;
end $$;
select is(
  pg_temp.receipt_run(:mgr, 'k1') || ' | ' || pg_temp.receipt_run(:own, 'k2') || ' | ' || pg_temp.receipt_run(:adm, 'k3') || ' | ' || pg_temp.receipt_run(:liv, 'k4'),
  '1/1/1,2/2/0 | 1/1/1,2/2/0 | 1/1/1,2/2/0 | 1/1/1,2/2/0',
  'K1: post_receipt_v2 writes the receipt, its line and its lot and reverse_receipt writes the reversal, as a manager, an owner, an admin and a live Act-as owner (rows of order K read back: receipts/lines/lots after posting, then after the reversal)');
-- The same run after p_prep (the rules as they were), ALWAYS undone.
create function pg_temp.run_after(p_prep text, p_sub uuid, p_key text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.receipt_run(p_sub, p_key);
    raise exception using errcode = 'XX560', message = 'undo';
  exception when sqlstate 'XX560' then
    null;
  end;
  return v;
end $$;
select is(
  pg_temp.receipt_run(:sa, 'k6') || ' | ' || pg_temp.receipt_run(:sab, 'k7') || ' | ' || pg_temp.receipt_run(:va, 'k8') || ' | ' || pg_temp.receipt_run(:mg2, 'k9'),
  pg_temp.run_after(pg_temp.old_state(), :sa, 'k6') || ' | ' || pg_temp.run_after(pg_temp.old_state(), :sab, 'k7')
    || ' | ' || pg_temp.run_after(pg_temp.old_state(), :va, 'k8') || ' | ' || pg_temp.run_after(pg_temp.old_state(), :mg2, 'k9'),
  'K2: staff with write access to the depot, a viewer and a manager whose purchase_orders:read is revoked are stopped by the function bodies, with the same answer under the old rules and under the new ones');
-- Members who work in every depot of the organization read exactly what they
-- read before; staff and viewers read a subset.
select is(
  pg_temp.rc('authenticated', :own) || '|' || pg_temp.ln('authenticated', :own) || '|' || pg_temp.lot('authenticated', :own) || '|' || pg_temp.pl('authenticated', :own)
  || ' / ' || pg_temp.rc('authenticated', :mgr) || '|' || pg_temp.pl('authenticated', :mg2) || ' / ' || pg_temp.rc('authenticated', :sab) || '|' || pg_temp.ln('authenticated', :sab)
  || '|' || pg_temp.lot('authenticated', :sab) || '|' || pg_temp.pl('authenticated', :sab) || ' / ' || pg_temp.rc('authenticated', :sf) || '|' || pg_temp.pl('authenticated', :sf),
  pg_temp.after(pg_temp.old_state(), 'rc', 'authenticated', :own) || '|' || pg_temp.after(pg_temp.old_state(), 'ln', 'authenticated', :own)
    || '|' || pg_temp.after(pg_temp.old_state(), 'lot', 'authenticated', :own) || '|' || pg_temp.after(pg_temp.old_state(), 'pl', 'authenticated', :own)
  || ' / ' || pg_temp.after(pg_temp.old_state(), 'rc', 'authenticated', :mgr) || '|' || pg_temp.after(pg_temp.old_state(), 'pl', 'authenticated', :mg2)
  || ' / ' || pg_temp.after(pg_temp.old_state(), 'rc', 'authenticated', :sab) || '|' || pg_temp.after(pg_temp.old_state(), 'ln', 'authenticated', :sab)
    || '|' || pg_temp.after(pg_temp.old_state(), 'lot', 'authenticated', :sab) || '|' || pg_temp.after(pg_temp.old_state(), 'pl', 'authenticated', :sab)
  || ' / ' || pg_temp.after(pg_temp.old_state(), 'rc', 'authenticated', :sf) || '|' || pg_temp.after(pg_temp.old_state(), 'pl', 'authenticated', :sf),
  'K3: the owner, a manager, a manager whose purchase_orders:read is revoked, staff of both depots and a flag member with rows at both read, under the new rules, exactly the receipts, lines, lots and purchase order lines they read under the old ones (organization B''s rXO excepted: it is not theirs)');
-- What the web history page and the phone send for one purchase order.
create function pg_temp.hist(p_as text, p_sub uuid) returns text language sql as $$
  select pg_temp.seenq(p_as, p_sub, $q$select receipt_number from public.receipts where organization_id = '05600000-0000-4000-8000-00000000000a' and purchase_order_id = '05600000-0000-4000-8000-000000000201'$q$)
    || ' ; ' || pg_temp.seenq(p_as, p_sub, $q$select notes from public.receipt_lines where receipt_id in (select id from public.receipts where purchase_order_id = '05600000-0000-4000-8000-000000000201')$q$)
    || ' ; ' || pg_temp.seenq(p_as, p_sub, $q$select quantity_ordered::int::text from public.purchase_order_items where organization_id = '05600000-0000-4000-8000-00000000000a' and purchase_order_id = '05600000-0000-4000-8000-000000000201'$q$)
$$;
select is(
  pg_temp.hist('authenticated', :sa) || ' | ' || pg_temp.hist('authenticated', :sab) || ' | ' || pg_temp.hist('authenticated', :mgr) || ' | ' || pg_temp.hist('authenticated', :sb),
  'rA ; lnA ; 11 | rA,rAB ; lnA,lnAB ; 11 | rA,rAB ; lnA,lnAB ; 11 | rAB ; lnAB ; none',
  'K4: the purchase order page''s history (receipts of the order, their lines, the order''s lines): staff of depot A see the receipt into depot A, staff of both depots and managers see both receipts, staff of depot B (who cannot open the order) the receipt into depot B and no order line');
-- The ledger guard still stands in front of the rules for the API roles.
select is(
  pg_temp.att('authenticated', :sa, $q$insert into public.receipts (organization_id, purchase_order_id, warehouse_id, receipt_number, status, immutable_hash, received_by)
    values ('05600000-0000-4000-8000-00000000000a', '05600000-0000-4000-8000-000000000201', '05600000-0000-4000-8000-0000000000e1', 'new-g', 'posted', 'hn', '05600000-0000-4000-8000-0000000000a3')$q$),
  'ERR:42501:ledger_only',
  'K5: a direct insert by an API role outside the stock ledger is still refused by the ledger guard (the row rules apply inside the ledger functions)');
-- The rows the web and phone readers use for a label: a receipt into depot B of
-- an order a depot A member can open is not theirs.
select is(
  pg_temp.seenq('authenticated', :sa, $q$select r.receipt_number || ':' || coalesce(p.po_number, '-') from public.receipts r left join public.purchase_orders p on p.id = r.purchase_order_id where r.receipt_number ~ '^r[A-Z]'$q$)
  || ' | ' || pg_temp.seenq('authenticated', :mgr, $q$select r.receipt_number || ':' || coalesce(p.po_number, '-') from public.receipts r left join public.purchase_orders p on p.id = r.purchase_order_id where r.receipt_number ~ '^r[A-Z]'$q$),
  'rA:S10B-PO-A,rN:S10B-PO-N | rA:S10B-PO-A,rAB:S10B-PO-A,rB:S10B-PO-B,rN:S10B-PO-N',
  'K6: a receipt read with its purchase order (the label join the activity feed and the item history use) carries its order''s number for a member of the receipt''s depot');

-- ═══ PART E: the read rules' set terms, against the per-row gates ═══════════
-- For each kind of member the per-row form (as that member, without switching
-- role so that nothing is filtered) is computed over the fixture rows, and
-- compared with what the member reads under the rules.
create function pg_temp.exp_rc(p_sub uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    select coalesce(string_agg(r.receipt_number, ',' order by r.receipt_number), 'none') into v
      from public.receipts r
     where r.receipt_number ~ '^r[A-Z]'
       and public.is_org_member(r.organization_id)
       and public.user_can_access_warehouse(auth.uid(), r.warehouse_id, 'read')
       and exists (select 1 from public.warehouses w where w.id = r.warehouse_id and w.organization_id = r.organization_id);
    raise exception using errcode = 'XX560', message = 'undo:' || v;
  exception when others then
    if sqlstate = 'XX560' then v := substr(sqlerrm, 6); else raise; end if;
  end;
  return v;
end $$;
create function pg_temp.exp_pl(p_sub uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    select coalesce(string_agg(l.quantity_ordered::int::text, ',' order by l.quantity_ordered), 'none') into v
      from public.purchase_order_items l
      join public.purchase_orders p on p.id = l.purchase_order_id
      left join public.locations d on d.id = p.destination_location_id
     where l.quantity_ordered between 11 and 15
       and ( public.has_org_role(l.organization_id, 'manager')
             or ( public.is_org_member(p.organization_id)
                  and public.has_permission(p.organization_id, 'purchase_orders:read')
                  and ( p.destination_location_id is null or d.warehouse_id is null
                        or public.user_can_access_warehouse(auth.uid(), d.warehouse_id, 'read') ) ) );
    raise exception using errcode = 'XX560', message = 'undo:' || v;
  exception when others then
    if sqlstate = 'XX560' then v := substr(sqlerrm, 6); else raise; end if;
  end;
  return v;
end $$;
create function pg_temp.eqv(p_sub uuid) returns text language sql as $$
  select (pg_temp.rc('authenticated', p_sub) = pg_temp.exp_rc(p_sub))::text || '/' || (pg_temp.pl('authenticated', p_sub) = pg_temp.exp_pl(p_sub))::text
$$;
select is(
  pg_temp.eqv(:own) || ' ' || pg_temp.eqv(:adm) || ' ' || pg_temp.eqv(:mgr) || ' ' || pg_temp.eqv(:mg2) || ' ' || pg_temp.eqv(:liv) || ' ' || pg_temp.eqv(:sa) || ' ' || pg_temp.eqv(:sb),
  'true/true true/true true/true true/true true/true true/true true/true',
  'E1: owner, admin, managers, a live Act-as owner, staff of depot A and staff of depot B: the set form reads exactly the receipts and purchase order lines the per-row gates (is_org_member, user_can_access_warehouse, has_permission) give');
select is(
  pg_temp.eqv(:sab) || ' ' || pg_temp.eqv(:sn) || ' ' || pg_temp.eqv(:sc) || ' ' || pg_temp.eqv(:va) || ' ' || pg_temp.eqv(:vn) || ' ' || pg_temp.eqv(:sp) || ' ' || pg_temp.eqv(:sf) || ' ' || pg_temp.eqv(:sfn),
  'true/true true/true true/true true/true true/true true/true true/true true/true',
  'E2: staff of both depots, with no depot, on a charter, a viewer with and without a depot, staff without purchase_orders:read and the two flag members: the same equality');
select is(
  pg_temp.eqv(:dis) || ' ' || pg_temp.eqv(:exp) || ' ' || pg_temp.eqv(:bs) || ' ' || pg_temp.eqv(:bo),
  'true/true true/true true/true true/true',
  'E3: a disabled account, an expired Act-as seat and organization B''s staff and owner: the same equality');

-- ═══ PART T: the rules as the catalog has them ═════════════════════════════
select is(
  pg_temp.fp('public.receipts') || ' ' || pg_temp.fp('public.receipt_lines') || ' ' || pg_temp.fp('public.receipt_line_lots') || ' ' || pg_temp.fp('public.purchase_order_items')
  || ' ' || pg_temp.fp('public.purchase_orders'),
  'ffeb37d41be1f6127424d4eaa6031a5e/4 765e6abf0ecc6ff681ceaab1b03fa596/4 245bac5f54f25ec3100e54f5f0946581/4 8a54c15c78cf35b7fbd6898def92f722/4 2e4ecdeb24ffc1393d74d2ab93d38bad/3',
  'T1: the rules of the four tables, as the catalog deparses them (roles, commands, USING and WITH CHECK, every column of the table qualified), and the three rules of purchase_orders, which are not changed');
select is(
  (select string_agg(c.relname || ':' || pol.polname || ':' || pol.polcmd::text || ':' || pol.polroles::regrole[]::text, ', ' order by c.relname, pol.polname)
     from pg_policy pol join pg_class c on c.oid = pol.polrelid
    where c.oid in ('public.receipts'::regclass, 'public.receipt_lines'::regclass, 'public.receipt_line_lots'::regclass, 'public.purchase_order_items'::regclass) and pol.polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete')),
  'purchase_order_items:purchase_order_items_delete:d:{authenticated}, purchase_order_items:purchase_order_items_insert:a:{authenticated}, purchase_order_items:purchase_order_items_select:r:{authenticated}, purchase_order_items:purchase_order_items_update:w:{authenticated}, '
  'receipt_line_lots:receipt_line_lots_delete:d:{authenticated}, receipt_line_lots:receipt_line_lots_insert:a:{authenticated}, receipt_line_lots:receipt_line_lots_select:r:{authenticated}, receipt_line_lots:receipt_line_lots_update:w:{authenticated}, '
  'receipt_lines:receipt_lines_delete:d:{authenticated}, receipt_lines:receipt_lines_insert:a:{authenticated}, receipt_lines:receipt_lines_select:r:{authenticated}, receipt_lines:receipt_lines_update:w:{authenticated}, '
  'receipts:receipts_delete:d:{authenticated}, receipts:receipts_insert:a:{authenticated}, receipts:receipts_select:r:{authenticated}, receipts:receipts_update:w:{authenticated}',
  'T2: one rule per command on each receipt table, each for authenticated only (the rules for all commands are gone); purchase_order_items keeps its three write rules');
select is(
  md5(pg_temp.pol('public.receipts', 'receipts_select') || E'\n' || pg_temp.pol('public.purchase_order_items', 'purchase_order_items_select')),
  'ffa5f6cac2f0ed63dc5feb34470de1b5',
  'T3: the text of the receipts read rule (membership and the member''s warehouses, as sets) and of the purchase order line read rule (manager rank, or the purchase order readable)');
select is(
  (select string_agg(p.oid::regprocedure::text || '=' || md5(p.prosrc) || ':' || p.prosecdef::text || ':' || pg_get_userbyid(p.proowner) || ':' || coalesce(p.proconfig::text, '-'), ', ' order by p.oid::regprocedure::text)
     from pg_proc p where p.oid in ('public.has_org_role(uuid,text)'::regprocedure, 'public.user_can_access_warehouse(uuid,uuid,text)'::regprocedure,
            'public.warehouse_in_org(uuid,uuid)'::regprocedure, 'public.rls_member_org_ids()'::regprocedure, 'public.rls_manager_org_ids()'::regprocedure,
            'public.my_warehouse_ids()'::regprocedure)),
  'has_org_role(uuid,text)=10422b29a6e15acd003d4f11ed28e90c:true:postgres:{search_path=public}, '
  'my_warehouse_ids()=eacc28d3bd2d1ebd09242f61b8a094ad:true:postgres:{search_path=public}, '
  'rls_manager_org_ids()=7414b7d514144687e01ec6b41cb407dd:true:postgres:{search_path=public}, '
  'rls_member_org_ids()=68860888450deeef2bbf628712c5b971:true:postgres:{search_path=public}, '
  'user_can_access_warehouse(uuid,uuid,text)=6b0d95acda0562cdf5d87ab8c1afad44:true:postgres:{search_path=public}, '
  'warehouse_in_org(uuid,uuid)=f2be5534bb6d64be28a9ee2dacc3d46d:true:postgres:{search_path=public}',
  'T4: the six helpers the rules call (the function gates of the write rules and the set helpers of the read rules) are the pinned bodies, definer, owned by postgres, search_path public');
select is(
  (select string_agg(p.oid::regprocedure::text || ':' || p.prosecdef::text, ', ' order by p.oid::regprocedure::text)
     from pg_proc p where p.oid in ('ledger.post_receipt_v2(uuid,uuid,jsonb,text,text,text)'::regprocedure, 'ledger.reverse_receipt(uuid,text)'::regprocedure)),
  'ledger.post_receipt_v2(uuid,uuid,jsonb,text,text,text):false, ledger.reverse_receipt(uuid,text):false',
  'T5: the receipt functions run as their caller (so the manager terms of the rules are what lets them through)');
select is(
  (select string_agg(c.relname || '=' || t.names, '; ' order by c.relname)
     from (select tgrelid, string_agg(tgname || ':' || tgenabled::text, ',' order by tgname collate "C") as names
             from pg_trigger where tgrelid in ('public.receipts'::regclass, 'public.receipt_lines'::regclass, 'public.receipt_line_lots'::regclass, 'public.purchase_order_items'::regclass)
              and not tgisinternal group by tgrelid) t join pg_class c on c.oid = t.tgrelid),
  'purchase_order_items=trg_zz_purchase_order_items_guard:O; receipt_line_lots=trg_zz_receipt_line_lots_guard:O; receipt_lines=trg_zz_receipt_lines_guard:O; '
  'receipts=receipts_updated_at:O,trg_notify_receipt_posted:O,trg_zz_receipts_guard:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O',
  'T6: the triggers of the four tables are unchanged');
select is(
  (select string_agg(t.tbl || ':' || r.role || '=' || has_table_privilege(r.role, t.tbl, 'select')::text || has_table_privilege(r.role, t.tbl, 'insert')::text
                     || has_table_privilege(r.role, t.tbl, 'update')::text || has_table_privilege(r.role, t.tbl, 'delete')::text, ' ' order by t.tbl, r.role)
     from (values ('public.receipts'), ('public.receipt_lines'), ('public.receipt_line_lots'), ('public.purchase_order_items')) t(tbl),
          (values ('authenticated'), ('service_role')) r(role)),
  'public.purchase_order_items:authenticated=truetruetruetrue public.purchase_order_items:service_role=truetruetruetrue '
  'public.receipt_line_lots:authenticated=truetruetruetrue public.receipt_line_lots:service_role=truetruetruetrue '
  'public.receipt_lines:authenticated=truetruetruetrue public.receipt_lines:service_role=truetruetruetrue '
  'public.receipts:authenticated=truetruetruetrue public.receipts:service_role=truetruetruetrue',
  'T7: the privileges of authenticated and service_role on the four tables are unchanged (the rules decide, the grants stay)');
select is(
  (select count(*)::text || ' ' || count(distinct pol.polrelid)::text from pg_policy pol
     join pg_description d on d.objoid = pol.oid and d.classoid = 'pg_policy'::regclass
    where d.description like 'Receipts follow the warehouse:%'),
  '13 4',
  'T8: thirteen rules on the four tables carry their comment');
select is(
  (select string_agg(c.relname || ':' || c.relrowsecurity::text || ':' || c.relforcerowsecurity::text, ', ' order by c.relname) from pg_class c
    where c.oid in ('public.receipts'::regclass, 'public.receipt_lines'::regclass, 'public.receipt_line_lots'::regclass, 'public.purchase_order_items'::regclass, 'public.purchase_orders'::regclass)),
  'purchase_order_items:true:false, purchase_orders:true:false, receipt_line_lots:true:false, receipt_lines:true:false, receipts:true:false',
  'T9: row level security is on and not forced on the four tables and on purchase_orders');
select is(
  (select string_agg(pol.polname || ':' || md5(coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-') || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-')), ', ' order by pol.polname)
     from pg_policy pol where pol.polrelid = 'public.purchase_order_items'::regclass and pol.polname <> 'purchase_order_items_select' and pol.polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete')),
  'purchase_order_items_delete:3f4a936c7bc66e2184dac2f25d0e8af6, purchase_order_items_insert:9c10b6af882374569f5178c33d86b4ca, purchase_order_items_update:6fbd40caa516bfcc4ea3182cd58dc36d',
  'T10: the three write rules of purchase_order_items (0491) are not changed');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('0560', '$pre560$')::text || '/' || pg_temp.mig_count('0560', '$lock560$')::text || '/' || pg_temp.mig_count('0560', '$post560$')::text,
  '2/1/1',
  'P0: the CLI recorded 0560''s two preflight blocks, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre560$', null),
  '55000:s10b_preflight:public.purchase_order_items(policies) drifted, public.receipt_line_lots(policies) drifted, public.receipt_lines(policies) drifted, public.receipts(policies) drifted',
  'P1: run again after 0560, the preflight stops before changing anything (55000): the rules are no longer the ones it replaces');
select is(
  pg_temp.try_block('$pre560$', pg_temp.old_state()),
  'ok',
  'P2: on the rules before 0560 the preflight passes (both blocks)');
select is(
  pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;
alter policy receipts_write on public.receipts using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;
create policy zz_probe on public.receipt_lines for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;
alter policy receipt_line_lots_select on public.receipt_line_lots to authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;
alter policy purchase_order_items_select on public.purchase_order_items using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;
alter policy purchase_orders_select on public.purchase_orders using (true)$x$),
  '55000:s10b_preflight:public.receipts(policies) drifted / 55000:s10b_preflight:public.receipt_lines(policies) drifted / '
  '55000:s10b_preflight:public.receipt_line_lots(policies) drifted / 55000:s10b_preflight:public.purchase_order_items(policies) drifted / '
  '55000:s10b_preflight:public.purchase_orders(policies) drifted',
  'P3: a changed expression, an extra rule or a changed role list on any of the five tables stops the preflight');
select is(
  pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;
create or replace function public.has_org_role(org_id uuid, min_role text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;alter function public.user_can_access_warehouse(uuid, uuid, text) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;alter function public.warehouse_in_org(uuid, uuid) set search_path = public, pg_temp$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;
create or replace function public.rls_manager_org_ids() returns setof uuid language sql stable security definer set search_path = public as $f$ select null::uuid $f$$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;
create or replace function public.my_warehouse_ids() returns table(warehouse_id uuid) language sql stable security definer set search_path = public as $f$ select null::uuid $f$$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;alter function public.rls_member_org_ids() security invoker$x$),
  '55000:s10b_preflight:public.has_org_role(uuid,text) drifted / '
  '55000:s10b_preflight:public.user_can_access_warehouse(uuid,uuid,text) drifted / '
  '55000:s10b_preflight:public.warehouse_in_org(uuid,uuid) drifted / '
  '55000:s10b_preflight:public.rls_manager_org_ids() drifted / '
  '55000:s10b_preflight:public.my_warehouse_ids() drifted / '
  '55000:s10b_preflight:public.rls_member_org_ids() drifted',
  'P4: a changed body or security mode on a helper the rules call (the function gates and the set helpers) stops the preflight');
select is(
  pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;alter function ledger.post_receipt_v2(uuid, uuid, jsonb, text, text, text) security definer$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;alter function ledger.reverse_receipt(uuid, text) security definer$x$),
  '55000:s10b_preflight:ledger.post_receipt_v2(uuid,uuid,jsonb,text,text,text) drifted / 55000:s10b_preflight:ledger.reverse_receipt(uuid,text) drifted',
  'P5: a receipt function made to run as its owner (so that the manager terms no longer decide) stops the preflight');
select is(
  pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;alter table public.receipts force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;alter table public.purchase_order_items disable row level security$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;alter table public.purchase_orders force row level security$x$),
  '55000:s10b_preflight:public.receipts(rls) drifted / 55000:s10b_preflight:public.purchase_order_items(rls) drifted / 55000:s10b_preflight:public.purchase_orders(rls) drifted',
  'P6: forced or disabled row level security stops the preflight');
select is(
  pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;create trigger zz_probe before insert on public.receipts for each row execute function public.tg_set_updated_at()$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;alter table public.receipt_lines disable trigger trg_zz_receipt_lines_guard$x$),
  '55000:s10b_preflight:triggers drifted / 55000:s10b_preflight:triggers drifted',
  'P7: an extra or a disabled trigger on the receipt tables stops the preflight');
select is(
  pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;revoke delete on public.receipt_lines from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;revoke select on public.receipts from service_role$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;revoke insert on public.purchase_order_items from authenticated$x$),
  '55000:s10b_preflight:privileges drifted / 55000:s10b_preflight:privileges drifted / 55000:s10b_preflight:privileges drifted',
  'P8: an app role that lacks a privilege on one of the four tables (the rules would lock the app out) stops the preflight');
select is(
  pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;revoke execute on function public.my_warehouse_ids() from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre560$', pg_temp.old_state() || $x$;revoke execute on function public.user_can_access_warehouse(uuid, uuid, text) from authenticated$x$),
  '55000:s10b_preflight:public.my_warehouse_ids() drifted / 55000:s10b_preflight:public.user_can_access_warehouse(uuid,uuid,text) drifted',
  'P9: a helper that the signed-in role may not execute stops the preflight (the rules run as the member)');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public']) || ' / ' || pg_temp.locks_after(pg_temp.mig('0560', '$lock560$'), array['public']),
  'public.locations=AccessShareLock, public.organization_members=AccessShareLock, public.purchase_orders=AccessShareLock / public.locations=AccessShareLock, public.organization_members=AccessShareLock, public.purchase_order_items=AccessExclusiveLock, public.purchase_orders=AccessShareLock, public.receipt_line_lots=AccessExclusiveLock, public.receipt_lines=AccessExclusiveLock, public.receipts=AccessExclusiveLock',
  'A1: the lock prelude adds ACCESS EXCLUSIVE on the four tables and keeps ACCESS SHARE on purchase_orders (which the line rule reads); the two other ACCESS SHARE locks are the fixture''s own earlier reads, held before it');
select is(
  pg_temp.try_block('$post560$', null),
  'ok',
  'A2: the post-check passes on the state 0560 leaves');
select is(
  pg_temp.try_block('$post560$', pg_temp.old_state())
  || ' / ' || pg_temp.try_block('$post560$', $$revoke delete on public.receipt_line_lots from authenticated$$)
  || ' / ' || pg_temp.try_block('$post560$', $$comment on policy receipts_select on public.receipts is null$$)
  || ' / ' || pg_temp.try_block('$post560$', $y$create or replace function public.has_org_role(org_id uuid, min_role text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$y$)
  || ' / ' || pg_temp.try_block('$post560$', $$alter table public.receipts disable trigger receipts_updated_at$$)
  || ' / ' || pg_temp.try_block('$post560$', $$alter function ledger.reverse_receipt(uuid, text) security definer$$)
  || ' / ' || pg_temp.try_block('$post560$', $$alter policy purchase_orders_select on public.purchase_orders using (true)$$),
  '55000:s10b_postcheck:comments drifted, public.purchase_order_items(policies) drifted, public.receipt_line_lots(policies) drifted, public.receipt_lines(policies) drifted, public.receipts(policies) drifted / '
  '55000:s10b_postcheck:privileges drifted / '
  '55000:s10b_postcheck:comments drifted / '
  '55000:s10b_postcheck:public.has_org_role(uuid,text) drifted / '
  '55000:s10b_postcheck:triggers drifted / '
  '55000:s10b_postcheck:ledger.reverse_receipt(uuid,text) drifted / '
  '55000:s10b_postcheck:public.purchase_orders(policies) drifted',
  'A3: the post-check stops the file when a rule, a privilege, a comment, a helper, a trigger or a receipt function is not as 0560 intends');
select is(
  pg_temp.try_block('$post560$', $$select set_config('s10b.priv_before', 'anon=tttt/tttt/tttt/tttt authenticated=tttt/tttt/tttt/tttt service_role=tttt/tttt/tttt/tttt', true)$$)
  || ' / ' || pg_temp.try_block('$post560$', $$revoke select on public.receipts from anon; select set_config('s10b.priv_before', (select string_agg(r3.role || '=' || y.s, ' ' order by r3.role)
       from (values ('anon'), ('authenticated'), ('service_role')) r3(role)
       cross join lateral (select string_agg(case when has_table_privilege(r3.role, t.tbl, 'select') then 't' else 'f' end
                           || case when has_table_privilege(r3.role, t.tbl, 'insert') then 't' else 'f' end
                           || case when has_table_privilege(r3.role, t.tbl, 'update') then 't' else 'f' end
                           || case when has_table_privilege(r3.role, t.tbl, 'delete') then 't' else 'f' end, '/' order by t.tbl) as s
           from (values ('public.receipts'), ('public.receipt_lines'), ('public.receipt_line_lots'), ('public.purchase_order_items')) t(tbl)) y), true)$$),
  '55000:s10b_postcheck:privileges drifted / ok',
  'A4: the post-check compares every privilege (anon included) with what the preflight recorded: a privilege that changed since stops the file; the recorded state itself passes');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after 0560.
select is(
  pg_temp.after($x$drop policy receipts_select on public.receipts;
create policy receipts_select on public.receipts for select to authenticated
  using (receipts.warehouse_id in (select mw.warehouse_id from public.my_warehouse_ids() mw))$x$, 'rc', 'authenticated', :sa),
  'rA,rN,rXO',
  'X1: without the membership term, staff of depot A read organization B''s receipt that is stamped with depot A (rXO)');
select is(
  pg_temp.after($x$drop policy receipts_select on public.receipts;
create policy receipts_select on public.receipts for select to authenticated
  using (receipts.organization_id in (select public.rls_member_org_ids()))$x$, 'rc', 'authenticated', :sb),
  'rA,rAB,rB,rN',
  'X2: without the warehouse term, staff of depot B read every receipt of the organization');
select is(
  pg_temp.sh_after($x$drop policy receipts_insert on public.receipts;
create policy receipts_insert on public.receipts for insert to authenticated
  with check ((select public.has_org_role(receipts.organization_id, 'staff'))
    and (select public.warehouse_in_org(receipts.warehouse_id, receipts.organization_id)))$x$, 'authenticated', :sb,
    $q$insert into public.receipts (organization_id, purchase_order_id, warehouse_id, receipt_number, status, immutable_hash, received_by)
    values ('05600000-0000-4000-8000-00000000000a', '05600000-0000-4000-8000-000000000201', '05600000-0000-4000-8000-0000000000e1', 'new-1', 'posted', 'hn', '05600000-0000-4000-8000-0000000000a3')$q$),
  '1',
  'X3: without the warehouse write term, staff of depot B insert a receipt at depot A');
select is(
  pg_temp.sh_after($x$drop policy receipts_insert on public.receipts;
create policy receipts_insert on public.receipts for insert to authenticated
  with check ((select public.has_org_role(receipts.organization_id, 'staff'))
    and ((select public.has_org_role(receipts.organization_id, 'manager'))
         or public.user_can_access_warehouse(auth.uid(), receipts.warehouse_id, 'write')))$x$, 'authenticated', :mgr,
    $q$insert into public.receipts (organization_id, purchase_order_id, warehouse_id, receipt_number, status, immutable_hash, received_by)
    values ('05600000-0000-4000-8000-00000000000a', '05600000-0000-4000-8000-000000000201', '05600000-0000-4000-8000-0000000000e3', 'new-1', 'posted', 'hn', '05600000-0000-4000-8000-0000000000a3')$q$),
  '1',
  'X4: without the check that the depot is the organization''s own, a manager inserts a receipt stamped with another organization''s depot');
select is(
  pg_temp.sh_after($x$drop policy receipts_update on public.receipts;
create policy receipts_update on public.receipts for update to authenticated using (true) with check (true)$x$, 'authenticated', :va,
    $q$update public.receipts set notes = 'x' where receipt_number = 'rA' returning id$q$),
  '1',
  'X5: with an update rule that asks nothing, a viewer of depot A (who reads the receipt) changes it');
select is(
  pg_temp.sh_after($x$drop policy receipts_delete on public.receipts;
create policy receipts_delete on public.receipts for delete to authenticated using (true)$x$, 'authenticated', :va,
    $q$delete from public.receipts where receipt_number = 'rA' returning id$q$),
  '1',
  'X6: with a delete rule that asks nothing, a viewer of depot A removes the receipt');
select is(
  pg_temp.after($x$drop policy receipt_lines_select on public.receipt_lines;
create policy receipt_lines_select on public.receipt_lines for select to authenticated using (true)$x$, 'ln', 'authenticated', :sb),
  'lnA,lnAB,lnB,lnN,lnOB,lnXO',
  'X7: a line read rule that asks nothing shows staff of depot B every line (the parent receipt is what narrows it)');
select is(
  pg_temp.sh_after($x$drop policy receipt_lines_insert on public.receipt_lines;
create policy receipt_lines_insert on public.receipt_lines for insert to authenticated with check (true)$x$, 'authenticated', :sb,
    $q$insert into public.receipt_lines (receipt_id, purchase_order_line_id, item_id, qty_received_base, qty_accepted_base, notes)
      values ('05600000-0000-4000-8000-000000000401', '05600000-0000-4000-8000-000000000301', '05600000-0000-4000-8000-000000000101', 1, 1, 'new')$q$),
  '1',
  'X8: a line insert rule that asks nothing lets staff of depot B add a line under a receipt into depot A');
select is(
  pg_temp.after($x$drop policy receipt_line_lots_select on public.receipt_line_lots;
create policy receipt_line_lots_select on public.receipt_line_lots for select to authenticated using (true)$x$, 'lot', 'authenticated', :sb),
  'lotA,lotAB,lotB,lotN,lotOB,lotXO',
  'X9: a lot read rule that asks nothing shows staff of depot B every lot');
select is(
  pg_temp.sh_after($x$drop policy receipt_line_lots_insert on public.receipt_line_lots;
create policy receipt_line_lots_insert on public.receipt_line_lots for insert to authenticated with check (true)$x$, 'authenticated', :sb,
    $q$insert into public.receipt_line_lots (receipt_line_id, lot_number, qty_base)
      values ('05600000-0000-4000-8000-000000000501', 'new', 1)$q$),
  '1',
  'X10: a lot insert rule that asks nothing lets staff of depot B add a lot under a line of depot A');
select is(
  pg_temp.after($x$drop policy purchase_order_items_select on public.purchase_order_items;
create policy purchase_order_items_select on public.purchase_order_items for select to authenticated
  using ((select public.is_org_member(purchase_order_items.organization_id)))$x$, 'pl', 'authenticated', :sb),
  '11,12,13,14',
  'X11: a read rule that asks organization membership alone shows staff of depot B the lines of depot A''s order (the purchase order is what narrows it)');
select is(
  pg_temp.after($x$drop policy purchase_order_items_select on public.purchase_order_items;
create policy purchase_order_items_select on public.purchase_order_items for select to authenticated
  using (exists (select 1 from public.purchase_orders p where p.id = purchase_order_items.purchase_order_id and p.organization_id = purchase_order_items.organization_id))$x$, 'pl', 'authenticated', :mg2),
  'none',
  'X12: without the manager arm, a manager whose purchase_orders:read is revoked reads no line (the arm is what keeps managers reading every line)');
select is(
  pg_temp.after($x$create policy receipts_write on public.receipts for all to authenticated
  using ((select public.has_org_role(receipts.organization_id, 'staff'))) with check ((select public.has_org_role(receipts.organization_id, 'staff')))$x$, 'rc', 'authenticated', :sb),
  'rA,rAB,rB,rN',
  'X13: the old rule for all commands left beside the new read rule shows staff of depot B every receipt again (the split is what narrows reads: a rule for all commands also answers them)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.receipts where receipt_number ~ '^r[A-Z]') || '/' || (select count(*)::text from public.receipt_lines where notes like 'ln%')
  || '/' || (select count(*)::text from public.receipt_line_lots where lot_number like 'lot%') || '/' || (select count(*)::text from public.purchase_order_items where quantity_ordered between 11 and 15)
  || ' ' || pg_temp.fp('public.receipts') || ' ' || pg_temp.fp('public.purchase_order_items'),
  '6/6/6/5 ffeb37d41be1f6127424d4eaa6031a5e/4 8a54c15c78cf35b7fbd6898def92f722/4',
  'Z1: every undone attempt changed nothing (fixture row counts and the rules of two tables are as they were)');

select * from finish();
rollback;
