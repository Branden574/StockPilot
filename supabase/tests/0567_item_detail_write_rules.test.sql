-- supabase/tests/0567_item_detail_write_rules.test.sql
-- Proves migration 0567 (item detail write rules).
--
-- Tags on items are added by a member who holds items:update in the item's
-- organization, naming a tag of that organization; or, for an item the member
-- created, by a member who holds items:create (the copy duplicate_inventory_item
-- makes); they are removed by a member who holds items:update; nobody changes a
-- tag row in place. Unit conversions are written by a manager who also holds
-- items:update, naming an item of the organization. Lot picks are recorded by a
-- member who holds items:update while lot_serial is on, naming the
-- organization's item, order and order line. Price observations are recorded by
-- a member who holds items:update while price_tracking is on, naming the
-- organization's item. Reads, every grant and every trigger are unchanged.
--
-- PART K  (K1-K9)    Kept working: every default role that writes today (owner,
--                    admin, manager, a live Act-as seat, staff, the service
--                    role), the copy of an item by a member who may create but
--                    not edit items, and the real flows end to end (a lot pick
--                    naming an order and its line, a price observation).
-- PART G  (G1-G5)    The permission decides: a revoke for the person or for the
--                    role stops the writes, a grant for the person or for the
--                    role gives them.
-- PART R  (R1-R9)    Refused: viewers without the permission, a disabled
--                    account, an expired Act-as seat, a manager of another
--                    organization, a non-member, anon, staff for unit
--                    conversions, the organization whose module is off.
-- PART C  (C1-C10)   Names of another organization (tag, item, order, order
--                    line) and an order line of another order are refused;
--                    own and empty ones land.
-- PART S  (S1-S4)    Reads are unchanged.
-- PART H  (H1-H3)    The helper function: answers, grants, volatility.
-- PART T  (T1-T9)    The rules as the catalog deparses them, helpers, triggers,
--                    grants, comments, defaults.
-- PART P  (P0-P9)    The migration's own preflight, replayed from the statements
--                    the CLI recorded.
-- PART A  (A1-A3)    The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X16)   Mutation controls: each term and clause is the one that
--                    refuses (every mutant is built in an undone block).
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att, which switches role and claims inside a subtransaction
-- that is always undone, so pgTAP's own statements never run as an API role.
-- Namespace c11c0000. Run via `supabase test db` after `supabase db reset`.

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
  if pg_temp.at0639('item_price_observations', 'item_price_observations_select', '57303991e5fece7c0de6cec9fd93a624') then alter policy item_price_observations_select on public.item_price_observations using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = item_price_observations.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('lot_pick_events', 'lot_pick_events_select', 'ca47b68994313b1be8fedc2801699c2e') then alter policy lot_pick_events_select on public.lot_pick_events using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = lot_pick_events.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('organization_members', 'organization_members_delete', 'cf184702c2bb3899bd2f1654aee9b710') then alter policy organization_members_delete on public.organization_members using (((user_id = auth.uid()) OR (( SELECT public.has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT public.has_permission(organization_members.organization_id, 'members:remove'::text) AS has_permission)))); end if;
  if pg_temp.at0639('serial_registry', 'serial_registry_delete', 'c713db25a4f240db851b69e3b17bbc11') then alter policy serial_registry_delete on public.serial_registry using ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1 FROM public.inventory_items i WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))); end if;
  if pg_temp.at0639('serial_registry', 'serial_registry_insert', '1c4a1119f7d4fd7f4654977867cde59c') then alter policy serial_registry_insert on public.serial_registry with check ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1 FROM public.inventory_items i WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))); end if;
  if pg_temp.at0639('serial_registry', 'serial_registry_update', '8abbd36877e1fe464f2440568f974f9c') then alter policy serial_registry_update on public.serial_registry using ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1 FROM public.inventory_items i WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))) with check ((( SELECT public.has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) AS warehouse_in_org) AND (( SELECT public.has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1 FROM public.inventory_items i WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT public.has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))); end if;
  if pg_temp.at0639('uom_conversions', 'uom_conversions_select', 'acac63fe0518391722ab2e6ca7360a8c') then alter policy uom_conversions_select on public.uom_conversions using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = uom_conversions.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_orgmates', '730f6d189e4eef7fde84f84e7af684a7') then alter policy user_profiles_select_orgmates on public.user_profiles using ((EXISTS ( SELECT 1 FROM (public.organization_members me JOIN public.organization_members them ON ((them.organization_id = me.organization_id))) WHERE ((me.user_id = auth.uid()) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id))))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_self', 'fced6467551fd197302c0fbf7098b298') then alter policy user_profiles_select_self on public.user_profiles using ((id = auth.uid())); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_update_self', '7e8f0ccaf39b6f8f4b693541ab982da6') then alter policy user_profiles_update_self on public.user_profiles using ((id = auth.uid())) with check ((id = auth.uid())); end if;
  if pg_temp.at0639('user_warehouse_assignments', 'uwa_select_own', '77c2a4ef442e93891b23291189f8450e') then alter policy uwa_select_own on public.user_warehouse_assignments using (((user_id = auth.uid()) OR ( SELECT public.has_org_role(user_warehouse_assignments.organization_id, 'admin'::text) AS has_org_role))); end if;
  if pg_temp.at0639('warehouses', 'warehouses_select', '20d05de01b363d6099bab963f4c0ba02') then alter policy warehouses_select on public.warehouses using ((( SELECT public.is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT public.has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), id, 'read'::text)))); end if;
end $$;
select plan(79);
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.inventory_items',
  'public.item_price_observations',
  'public.item_tags',
  'public.lot_pick_events',
  'public.tags',
  'public.uom_conversions'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA  '\'c11c0000-0000-4000-8000-00000000000a\''
\set orgB  '\'c11c0000-0000-4000-8000-00000000000b\''
\set orgC  '\'c11c0000-0000-4000-8000-00000000000c\''
\set orgD  '\'c11c0000-0000-4000-8000-00000000000d\''
\set u_own '\'c11c0000-0000-4000-8000-0000000000a1\''
\set u_adm '\'c11c0000-0000-4000-8000-0000000000a2\''
\set u_m1  '\'c11c0000-0000-4000-8000-0000000000a3\''
\set u_m2  '\'c11c0000-0000-4000-8000-0000000000a4\''
\set u_s1  '\'c11c0000-0000-4000-8000-0000000000a5\''
\set u_s2  '\'c11c0000-0000-4000-8000-0000000000a6\''
\set u_s3  '\'c11c0000-0000-4000-8000-0000000000a7\''
\set u_v1  '\'c11c0000-0000-4000-8000-0000000000a8\''
\set u_vg  '\'c11c0000-0000-4000-8000-0000000000a9\''
\set u_dis '\'c11c0000-0000-4000-8000-0000000000aa\''
\set u_exp '\'c11c0000-0000-4000-8000-0000000000ab\''
\set u_liv '\'c11c0000-0000-4000-8000-0000000000ac\''
\set u_adr '\'c11c0000-0000-4000-8000-0000000000ad\''
\set u_s5  '\'c11c0000-0000-4000-8000-0000000000ae\''
\set u_mb  '\'c11c0000-0000-4000-8000-0000000000b1\''
\set u_mc  '\'c11c0000-0000-4000-8000-0000000000c1\''
\set u_oc  '\'c11c0000-0000-4000-8000-0000000000c2\''
\set u_m3  '\'c11c0000-0000-4000-8000-0000000000d1\''
\set u_sd  '\'c11c0000-0000-4000-8000-0000000000d2\''
\set u_vd  '\'c11c0000-0000-4000-8000-0000000000d3\''
\set u_od  '\'c11c0000-0000-4000-8000-0000000000d4\''
\set u_non '\'c11c0000-0000-4000-8000-0000000000e1\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || i || '@s11c.invalid', '{}'::jsonb
  from unnest(array[:u_own, :u_adm, :u_m1, :u_m2, :u_s1, :u_s2, :u_s3, :u_v1, :u_vg, :u_dis, :u_exp, :u_liv, :u_adr,
                    :u_s5, :u_mb, :u_mc, :u_oc, :u_m3, :u_sd, :u_vd, :u_od, :u_non]::uuid[]) with ordinality as t(u, i);
insert into public.organizations (id, name, slug) values
  (:orgA, 'S11C Org A', 's11c-org-a'), (:orgB, 'S11C Org B', 's11c-org-b'),
  (:orgC, 'S11C Org C', 's11c-org-c'), (:orgD, 'S11C Org D', 's11c-org-d');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()),   (:orgA, :u_adm, 'admin', now()),   (:orgA, :u_m1, 'manager', now()),
  (:orgA, :u_m2, 'manager', now()),  (:orgA, :u_s1, 'staff', now()),    (:orgA, :u_s2, 'staff', now()),
  (:orgA, :u_s3, 'staff', now()),    (:orgA, :u_v1, 'viewer', now()),   (:orgA, :u_vg, 'viewer', now()),
  (:orgA, :u_dis, 'manager', now()), (:orgA, :u_adr, 'admin', now()),   (:orgA, :u_s5, 'staff', now()),
  (:orgB, :u_mb, 'manager', now()),
  (:orgC, :u_mc, 'manager', now()),  (:orgC, :u_oc, 'owner', now()),
  (:orgD, :u_m3, 'manager', now()),  (:orgD, :u_sd, 'staff', now()),    (:orgD, :u_vd, 'viewer', now()),
  (:orgD, :u_od, 'owner', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :u_liv, 'owner', now(), now() + interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :u_dis;
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :u_m2,  'items:update', false),  -- a manager whose permission is revoked for the person
  (:orgA, :u_adr, 'items:update', false),  -- an admin whose permission is revoked for the person
  (:orgA, :u_s2,  'items:update', false),  -- staff whose permission is revoked for the person
  (:orgA, :u_s3,  'items:update', false),  -- staff who may create items but not edit them
  (:orgA, :u_s5,  'items:update', false),  -- staff who may do neither
  (:orgA, :u_s5,  'items:create', false),
  (:orgA, :u_vg,  'items:update', true),   -- a viewer granted the permission for the person
  (:orgA, :u_own, 'items:update', false);  -- a stray row on the owner
insert into public.role_permission_overrides (organization_id, role, permission, granted) values
  (:orgD, 'staff',  'items:update', false),   -- staff revoked role-wide
  (:orgD, 'viewer', 'items:update', true);    -- viewers granted role-wide
-- lot_serial and price_tracking are off by default: on in A, B and D, off in C.
update public.organization_modules set enabled = true
 where organization_id in (:orgA, :orgB, :orgD) and module_id in ('lot_serial', 'price_tracking');
update public.organization_modules set enabled = false
 where organization_id = :orgC and module_id in ('lot_serial', 'price_tracking');

-- Per organization: a warehouse, an item (created by the organization's owner),
-- tags, two orders each with a line, two unit conversions, a lot pick, a price
-- observation, and two tags on the item (one to remove, one to change).
create temp table fx (org uuid, owner uuid, wh uuid, item uuid, item_own uuid, t1 uuid, t2 uuid, t3 uuid,
                      o1 uuid, o2 uuid, l1 uuid, l2 uuid, um_u uuid, um_d uuid, lot uuid, obs uuid);
insert into fx
select o.org, o.owner,
       md5('c11c-wh-' || o.org)::uuid, md5('c11c-item-' || o.org)::uuid, md5('c11c-itemown-' || o.org)::uuid,
       md5('c11c-t1-' || o.org)::uuid, md5('c11c-t2-' || o.org)::uuid, md5('c11c-t3-' || o.org)::uuid,
       md5('c11c-o1-' || o.org)::uuid, md5('c11c-o2-' || o.org)::uuid, md5('c11c-l1-' || o.org)::uuid,
       md5('c11c-l2-' || o.org)::uuid, md5('c11c-umu-' || o.org)::uuid, md5('c11c-umd-' || o.org)::uuid,
       md5('c11c-lot-' || o.org)::uuid, md5('c11c-obs-' || o.org)::uuid
  from (values (:orgA::uuid, :u_own::uuid), (:orgB::uuid, :u_mb::uuid), (:orgC::uuid, :u_oc::uuid),
               (:orgD::uuid, :u_od::uuid)) o(org, owner);
insert into public.warehouses (id, organization_id, name, code)
select wh, org, 'S11C Depot ' || right(org::text, 1), 'S11C' || right(org::text, 1) from fx;
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id)
select :orgA::uuid, u, (select wh from fx where org = :orgA) from unnest(array[:u_s1, :u_s2, :u_s3, :u_s5, :u_v1, :u_vg]::uuid[]) u
union all
select :orgD::uuid, u, (select wh from fx where org = :orgD) from unnest(array[:u_sd, :u_vd]::uuid[]) u;
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type, created_by)
select item, org, wh, 'S11C-ITEM-' || right(org::text, 1), 'S11C Item ' || right(org::text, 1), 0, 'active', 'none', owner from fx
union all
select item_own, org, wh, 'S11C-OWN-' || right(org::text, 1), 'S11C Own ' || right(org::text, 1), 0, 'active', 'none',
       case when org = :orgA then :u_s3::uuid else owner end from fx;
-- An item of organization A created by a member who may create but not edit
-- (s3, above) is item_own; one created by s5 (neither permission) is item_s5.
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type, created_by)
select 'c11c0000-0000-4000-8000-0000000007a5', :orgA, wh, 'S11C-S5', 'S11C S5 Item', 0, 'active', 'none', :u_s5 from fx where org = :orgA;
insert into public.tags (id, organization_id, name)
select t1, org, 'S11C tag one ' || right(org::text, 1) from fx union all
select t2, org, 'S11C tag two ' || right(org::text, 1) from fx union all
select t3, org, 'S11C tag three ' || right(org::text, 1) from fx;
insert into public.item_tags (item_id, tag_id)
select item, t1 from fx union all select item, t2 from fx
union all select item_own, t1 from fx where org = :orgA;
insert into public.order_requests (id, organization_id, warehouse_id, source, status, fulfillment_type, requester_user_id)
select o1, org, wh, 'internal', 'pending_approval', 'pickup', owner from fx
union all select o2, org, wh, 'internal', 'pending_approval', 'pickup', owner from fx;
insert into public.order_request_lines (id, order_request_id, item_id, quantity_requested)
select l1, o1, item, 1 from fx union all select l2, o2, item, 1 from fx;
insert into public.uom_conversions (id, organization_id, item_id, from_uom, to_uom, numerator, denominator, rounding_rule, created_by, approved_by)
select um_u, org, item, 'BX', 'EA', 6, 1, 'exact', owner, owner from fx
union all select um_d, org, item, 'CS', 'EA', 12, 1, 'exact', owner, owner from fx;
insert into public.lot_pick_events (id, organization_id, order_request_id, order_request_line_id, item_id, lot_number, qty, picked_by)
select lot, org, o1, l1, item, 'LOT-FX', 1, owner from fx;
insert into public.item_price_observations (id, organization_id, item_id, source)
select obs, org, item, 'google_books' from fx;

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
    raise exception using errcode = 'XS11C', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XS11C' then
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

-- The twelve write shapes of the Data API against one organization's rows (fx),
-- as p_as with p_sub's claims, joined with '/':
--   tag insert, delete, update;  unit conversion insert, update, delete;
--   lot pick insert, update, delete;  price observation insert, update, delete.
create function pg_temp.shapes(p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare f fx%rowtype;
begin
  select * into f from fx where org = p_org;
  return pg_temp.sh(p_as, p_sub, format($q$insert into public.item_tags (item_id, tag_id) values (%L, %L)$q$, f.item, f.t3))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.item_tags where item_id = %L and tag_id = %L$q$, f.item, f.t1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.item_tags set tag_id = %L where item_id = %L and tag_id = %L$q$, f.t3, f.item, f.t2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.uom_conversions (organization_id, item_id, from_uom, to_uom, numerator, denominator, rounding_rule) values (%L, %L, 'PK', 'EA', 4, 1, 'exact')$q$, f.org, f.item))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.uom_conversions set numerator = 7 where id = %L$q$, f.um_u))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.uom_conversions where id = %L$q$, f.um_d))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.lot_pick_events (organization_id, order_request_id, order_request_line_id, item_id, lot_number, qty, picked_by) values (%L, %L, %L, %L, 'LOT-NEW', 2, %L)$q$, f.org, f.o1, f.l1, f.item, p_sub))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.lot_pick_events set qty = 3 where id = %L$q$, f.lot))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.lot_pick_events where id = %L$q$, f.lot))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.item_price_observations (organization_id, item_id, source, list_price) values (%L, %L, 'google_books', 9.5)$q$, f.org, f.item))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.item_price_observations set list_price = 1 where id = %L$q$, f.obs))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.item_price_observations where id = %L$q$, f.obs));
end $$;

-- The same, after p_prep ran, ALWAYS undone (the mutants).
create function pg_temp.shapes_after(p_prep text, p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.shapes(p_as, p_sub, p_org);
    raise exception using errcode = 'XS11C', message = 'undo';
  exception when sqlstate 'XS11C' then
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
    raise exception using errcode = 'XS11C', message = 'undo';
  exception when sqlstate 'XS11C' then
    null;
  end;
  return v;
end $$;

-- A select that returns one text value, as p_as with p_sub's claims.
create function pg_temp.val(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XS11C', message = 'undo';
  exception when sqlstate 'XS11C' then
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
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname collate "C")
      into v
      from pg_policy pol
     where pol.polrelid = to_regclass(p_tbl);
    raise exception using errcode = 'XS11C', message = 'undo';
  exception when sqlstate 'XS11C' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'item_detail_write_rules' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'item_detail_write_rules' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.back0639();
    perform pg_temp.s6p_gate_off();
    -- Re-pinned by 0573: the tags rule for all commands is put back first (the preflight pins the tags read rule).
    execute $t$drop policy if exists tags_insert on public.tags;
drop policy if exists tags_update on public.tags;
drop policy if exists tags_delete on public.tags;
drop policy if exists tags_write on public.tags;
create policy tags_write on public.tags for all to authenticated
  using ((select public.has_org_role(tags.organization_id, 'manager')))
  with check ((select public.has_org_role(tags.organization_id, 'manager')))$t$;
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XS11C', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XS11C' then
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
    raise exception using errcode = 'XS11C', message = 'undo';
  exception when sqlstate 'XS11C' then
    null;
  end;
  return v;
end $$;

-- The rules as they stood before the migration, restated in an undone block
-- (the new rules and the helper dropped first, so it also runs on the state
-- after).
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
drop policy if exists item_tags_select on public.item_tags;
drop policy if exists item_tags_insert on public.item_tags;
drop policy if exists item_tags_delete on public.item_tags;
drop policy if exists item_tags_all on public.item_tags;
create policy item_tags_all on public.item_tags for all to authenticated
  using (exists (select 1 from public.inventory_items it where it.id = item_tags.item_id
                  and (select public.has_org_role(it.organization_id, 'staff'))))
  with check (exists (select 1 from public.inventory_items it where it.id = item_tags.item_id
                       and (select public.has_org_role(it.organization_id, 'staff'))));
drop policy if exists uom_conversions_insert on public.uom_conversions;
drop policy if exists uom_conversions_update on public.uom_conversions;
drop policy if exists uom_conversions_delete on public.uom_conversions;
drop policy if exists uom_conversions_write on public.uom_conversions;
create policy uom_conversions_write on public.uom_conversions for all to authenticated
  using ((select public.has_org_role(uom_conversions.organization_id, 'manager')));
drop policy if exists lot_pick_events_insert on public.lot_pick_events;
drop policy if exists lot_pick_events_write on public.lot_pick_events;
create policy lot_pick_events_write on public.lot_pick_events for all to public
  using (public.has_org_role(organization_id, 'staff'));
drop policy if exists item_price_observations_insert on public.item_price_observations;
drop policy if exists item_price_observations_write on public.item_price_observations;
create policy item_price_observations_write on public.item_price_observations for all to public
  using (public.has_org_role(organization_id, 'staff'));
drop function if exists public.order_request_line_in_org(uuid, uuid, uuid)
$p$
$f$;

-- A copy of the organization's item by p_sub through duplicate_inventory_item,
-- ALWAYS undone: '<tags on the copy>/<copies made>'.
create function pg_temp.try_dup(p_sub uuid, p_sku text) returns text language plpgsql as $$
declare v text; v_new uuid; v_orig uuid := md5('c11c-item-' || 'c11c0000-0000-4000-8000-00000000000a')::uuid;
begin
  begin
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    perform set_config('role', 'authenticated', true);
    v_new := public.duplicate_inventory_item(v_orig, jsonb_build_object('sku', p_sku));
    perform set_config('role', 'none', true);
    v := (select count(*)::text from public.item_tags where item_id = v_new) || '/'
         || (select count(*)::text from public.inventory_items where sku = p_sku);
    raise exception using errcode = 'XS11C', message = 'undo';
  exception when sqlstate 'XS11C' then
    null;
  end;
  return v;
end $$;

-- ═══ PART K: kept working ══════════════════════════════════════════════════
-- Row order: tag ins/del/upd, uom ins/upd/del, lot ins/upd/del, obs ins/upd/del.
select is(
  pg_temp.shapes('authenticated', :u_own, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_adm, :orgA)
  || ' | ' || pg_temp.shapes('authenticated', :u_m1, :orgA),
  '1/1/0/1/1/1/1/0/0/1/0/0 | 1/1/0/1/1/1/1/0/0/1/0/0 | 1/1/0/1/1/1/1/0/0/1/0/0',
  'K1: the owner (with a stray override row on it), an admin and a manager write tags, unit conversions, lot picks and price observations; a tag row, a lot pick and an observation are not changed or removed in place');
select is(
  pg_temp.shapes('authenticated', :u_liv, :orgA),
  '1/1/0/1/1/1/1/0/0/1/0/0',
  'K2: a live Act-as owner seat writes the same');
select is(
  pg_temp.shapes('authenticated', :u_s1, :orgA),
  '1/1/0/E/0/0/1/0/0/1/0/0',
  'K3: staff with the default permissions write tags, lot picks and price observations; unit conversions need the manager role as well');
select is(
  pg_temp.shapes('service_role', null, :orgA),
  '1/1/1/1/1/1/1/1/1/1/1/1',
  'K4: the service role is not row-secured: every shape lands (the cron price pull, the teardown, the server-side writers)');
select is(
  pg_temp.shapes('authenticated', :u_mb, :orgB) || ' | ' || pg_temp.shapes('authenticated', :u_m3, :orgD),
  '1/1/0/1/1/1/1/0/0/1/0/0 | 1/1/0/1/1/1/1/0/0/1/0/0',
  'K5: a manager of another organization writes its own rows the same way');
select is(
  pg_temp.try_dup(:u_s3, 'c11c-dup-1'),
  '2/1',
  'K6: a staff member who may create items but not edit them copies an item, tags and all (the second arm of the tag rule: the item is the member''s own and the member holds items:create)');
select is(
  pg_temp.try_dup(:u_s1, 'c11c-dup-2'),
  '2/1',
  'K7: staff with the default permissions copy an item and its tags');
select is(
  pg_temp.sh('authenticated', :u_s1, format($q$insert into public.lot_pick_events (organization_id, order_request_id, order_request_line_id, item_id, lot_number, qty, expiration_date, picked_by)
      values (%L, %L, %L, %L, 'LOT-FLOW', 1.5, '2027-01-31', %L)$q$, :orgA, md5('c11c-o1-' || :orgA::text)::uuid, md5('c11c-l1-' || :orgA::text)::uuid, md5('c11c-item-' || :orgA::text)::uuid, :u_s1))
  || '/' || pg_temp.sh('authenticated', :u_s1, format($q$insert into public.lot_pick_events (organization_id, order_request_id, order_request_line_id, item_id, lot_number, qty, picked_by)
      values (%L, null, null, %L, 'LOT-FLOW-2', 1, %L)$q$, :orgA, md5('c11c-item-' || :orgA::text)::uuid, :u_s1)),
  '1/1',
  'K8: the real flow of the lot pick (a pick naming its order and line; a pick naming neither) lands for staff');
select is(
  pg_temp.sh('authenticated', :u_s1, format($q$insert into public.item_price_observations (organization_id, item_id, source, isbn, list_price, retail_price, currency, title, authors, average_rating, ratings_count, categories, thumbnail_url, info_link, saleability)
      values (%L, %L, 'google_books', '9780000000002', 10, 9, 'USD', 'A Book', 'An Author', 4.5, 12, 'Fiction', 'https://example.test/t', 'https://example.test/i', 'FOR_SALE')$q$, :orgA, md5('c11c-item-' || :orgA::text)::uuid)),
  '1',
  'K9: the real flow of the price observation (the whole row the price pull writes) lands for staff');

-- ═══ PART G: the permission decides ════════════════════════════════════════
select is(
  pg_temp.shapes('authenticated', :u_m2, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_adr, :orgA),
  'E/0/0/E/0/0/E/0/0/E/0/0 | E/0/0/E/0/0/E/0/0/E/0/0',
  'G1: a manager and an admin whose items:update is revoked for the person write none of the four tables');
select is(
  pg_temp.shapes('authenticated', :u_s2, :orgA),
  'E/0/0/E/0/0/E/0/0/E/0/0',
  'G2: staff whose items:update is revoked for the person write none of the four tables');
select is(
  pg_temp.shapes('authenticated', :u_vg, :orgA),
  '1/0/0/E/0/0/1/0/0/1/0/0',
  'G3: a viewer granted items:update for the person adds tags, lot picks and price observations (the tag row is read through the staff-rank read rule, which is unchanged, so a viewer removes none; unit conversions need the manager role)');
select is(
  pg_temp.shapes('authenticated', :u_sd, :orgD) || ' | ' || pg_temp.shapes('authenticated', :u_vd, :orgD),
  'E/0/0/E/0/0/E/0/0/E/0/0 | 1/0/0/E/0/0/1/0/0/1/0/0',
  'G4: items:update revoked for the staff role of an organization stops its staff; granted to the viewer role it lets its viewers write what G3 shows');
select is(
  pg_temp.sh('authenticated', :u_s3, format($q$insert into public.item_tags (item_id, tag_id) values (%L, %L)$q$, md5('c11c-item-' || :orgA::text)::uuid, md5('c11c-t3-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_s3, format($q$insert into public.item_tags (item_id, tag_id) values (%L, %L)$q$, md5('c11c-itemown-' || :orgA::text)::uuid, md5('c11c-t3-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_s5, format($q$insert into public.item_tags (item_id, tag_id) values ('c11c0000-0000-4000-8000-0000000007a5', %L)$q$, md5('c11c-t3-' || :orgA::text)::uuid)),
  'E/1/E',
  'G5: a member who may create but not edit items tags only an item they created; one who holds neither permission tags nothing, not even their own item');

-- ═══ PART R: refused ═══════════════════════════════════════════════════════
select is(
  pg_temp.shapes('authenticated', :u_v1, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_dis, :orgA)
  || ' | ' || pg_temp.shapes('authenticated', :u_exp, :orgA),
  'E/0/0/E/0/0/E/0/0/E/0/0 | E/0/0/E/0/0/E/0/0/E/0/0 | E/0/0/E/0/0/E/0/0/E/0/0',
  'R1: a viewer without the permission, a disabled manager and an expired Act-as owner seat write nothing');
select is(
  pg_temp.shapes('authenticated', :u_mb, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_non, :orgA)
  || ' | ' || pg_temp.shapes('anon', null, :orgA),
  'E/0/0/E/0/0/E/0/0/E/0/0 | E/0/0/E/0/0/E/0/0/E/0/0 | E/0/0/E/0/0/E/0/0/E/0/0',
  'R2: a manager of another organization, a non-member and anon write nothing in organization A');
select is(
  pg_temp.shapes('authenticated', :u_oc, :orgC) || ' | ' || pg_temp.shapes('authenticated', :u_mc, :orgC),
  '1/1/0/1/1/1/E/0/0/E/0/0 | 1/1/0/1/1/1/E/0/0/E/0/0',
  'R3: where lot_serial and price_tracking are off, an owner and a manager still write tags and unit conversions and record no lot pick or price observation');
select is(
  pg_temp.sh('authenticated', :u_s1, format($q$insert into public.uom_conversions (organization_id, item_id, from_uom, to_uom, numerator, denominator, rounding_rule) values (%L, %L, 'PK', 'EA', 4, 1, 'exact')$q$, :orgA, md5('c11c-item-' || :orgA::text)::uuid)),
  'E',
  'R4: staff with items:update are refused a unit conversion (the manager role is also asked)');
select is(
  pg_temp.sh('authenticated', :u_m2, format($q$update public.uom_conversions set numerator = 8 where id = %L$q$, md5('c11c-umu-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_s1, format($q$update public.uom_conversions set numerator = 8 where id = %L$q$, md5('c11c-umu-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.uom_conversions set numerator = 8 where id = %L$q$, md5('c11c-umu-' || :orgA::text)::uuid)),
  '0/0/1',
  'R5: a change to a unit conversion reaches no row for a manager without the permission or for staff, and one row for a manager with it');
select is(
  pg_temp.sh('authenticated', :u_s1, format($q$update public.item_tags set tag_id = %L where item_id = %L and tag_id = %L$q$, md5('c11c-t3-' || :orgA::text)::uuid, md5('c11c-item-' || :orgA::text)::uuid, md5('c11c-t2-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_own, format($q$update public.lot_pick_events set qty = 9 where id = %L$q$, md5('c11c-lot-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_own, format($q$delete from public.item_price_observations where id = %L$q$, md5('c11c-obs-' || :orgA::text)::uuid)),
  '0/0/0',
  'R6: no member, owner included, changes a tag row, a lot pick or a price observation in place or removes one');
select is(
  pg_temp.sh('authenticated', :u_v1, format($q$delete from public.item_tags where item_id = %L$q$, md5('c11c-item-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_s2, format($q$delete from public.item_tags where item_id = %L$q$, md5('c11c-item-' || :orgA::text)::uuid)),
  '0/0',
  'R7: a viewer and staff without the permission remove no tag');
select is(
  pg_temp.sh('authenticated', :u_s1, format($q$insert into public.item_tags (item_id, tag_id) values (%L, %L)$q$, md5('c11c-item-' || :orgA::text)::uuid, md5('c11c-t3-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_s1, format($q$insert into public.item_tags (item_id, tag_id) values (%L, %L) on conflict do nothing$q$, md5('c11c-item-' || :orgA::text)::uuid, md5('c11c-t1-' || :orgA::text)::uuid)),
  '1/0',
  'R8: the bulk path of the web (an insert that ignores a pair already there) lands a new pair and reaches no row for an existing one');
select is(
  pg_temp.sh('authenticated', :u_s2, format($q$insert into public.item_tags (item_id, tag_id) values (%L, %L) on conflict do nothing$q$, md5('c11c-item-' || :orgA::text)::uuid, md5('c11c-t3-' || :orgA::text)::uuid)),
  'E',
  'R9: the same insert by staff whose permission is revoked is refused');

-- ═══ PART C: names of another organization ════════════════════════════════
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.item_tags (item_id, tag_id) values (%L, %L)$q$, md5('c11c-item-' || :orgA::text)::uuid, md5('c11c-t3-' || :orgB::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.item_tags (item_id, tag_id) values (%L, %L)$q$, md5('c11c-item-' || :orgB::text)::uuid, md5('c11c-t3-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.item_tags (item_id, tag_id) values (%L, %L)$q$, md5('c11c-item-' || :orgA::text)::uuid, md5('c11c-t3-' || :orgA::text)::uuid)),
  'E/E/1',
  'C1: a tag of another organization on an item, and a tag on another organization''s item, are refused; the organization''s own lands');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.uom_conversions (organization_id, item_id, from_uom, to_uom, numerator, denominator, rounding_rule) values (%L, %L, 'PK', 'EA', 4, 1, 'exact')$q$, :orgA, md5('c11c-item-' || :orgB::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.uom_conversions set item_id = %L where id = %L$q$, md5('c11c-item-' || :orgB::text)::uuid, md5('c11c-umu-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.uom_conversions set organization_id = %L where id = %L$q$, :orgB, md5('c11c-umu-' || :orgA::text)::uuid)),
  'E/E/E',
  'C2: a unit conversion naming another organization''s item (new or changed), or moved to another organization, is refused');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.lot_pick_events (organization_id, order_request_id, order_request_line_id, item_id, lot_number, qty) values (%L, %L, %L, %L, 'L', 1)$q$, :orgA, md5('c11c-o1-' || :orgA::text)::uuid, md5('c11c-l1-' || :orgA::text)::uuid, md5('c11c-item-' || :orgB::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.lot_pick_events (organization_id, order_request_id, order_request_line_id, item_id, lot_number, qty) values (%L, %L, null, %L, 'L', 1)$q$, :orgA, md5('c11c-o1-' || :orgB::text)::uuid, md5('c11c-item-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.lot_pick_events (organization_id, order_request_id, order_request_line_id, item_id, lot_number, qty) values (%L, null, %L, %L, 'L', 1)$q$, :orgA, md5('c11c-l1-' || :orgB::text)::uuid, md5('c11c-item-' || :orgA::text)::uuid)),
  'E/E/E',
  'C3: a lot pick naming another organization''s item, order or order line is refused');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.lot_pick_events (organization_id, order_request_id, order_request_line_id, item_id, lot_number, qty) values (%L, %L, %L, %L, 'L', 1)$q$, :orgA, md5('c11c-o1-' || :orgA::text)::uuid, md5('c11c-l2-' || :orgA::text)::uuid, md5('c11c-item-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.lot_pick_events (organization_id, order_request_id, order_request_line_id, item_id, lot_number, qty) values (%L, %L, %L, %L, 'L', 1)$q$, :orgA, md5('c11c-o2-' || :orgA::text)::uuid, md5('c11c-l2-' || :orgA::text)::uuid, md5('c11c-item-' || :orgA::text)::uuid)),
  'E/1',
  'C4: a line of another order than the one named is refused; the line with its own order lands');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.lot_pick_events (organization_id, order_request_id, order_request_line_id, item_id, lot_number, qty) values (%L, %L, null, %L, 'L', 1)$q$, :orgA, md5('c11c-o1-' || :orgA::text)::uuid, md5('c11c-item-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.lot_pick_events (organization_id, order_request_id, order_request_line_id, item_id, lot_number, qty) values (%L, null, %L, %L, 'L', 1)$q$, :orgA, md5('c11c-l2-' || :orgA::text)::uuid, md5('c11c-item-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.lot_pick_events (organization_id, order_request_id, order_request_line_id, item_id, lot_number, qty) values (%L, null, null, %L, 'L', 1)$q$, :orgA, md5('c11c-item-' || :orgA::text)::uuid)),
  '1/1/1',
  'C5: a pick naming an order only, a line only (of the organization) or neither lands');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.lot_pick_events (organization_id, order_request_id, item_id, lot_number, qty) values (%L, %L, %L, 'L', 1)$q$, :orgB, md5('c11c-o1-' || :orgB::text)::uuid, md5('c11c-item-' || :orgB::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.item_price_observations (organization_id, item_id, source) values (%L, %L, 'google_books')$q$, :orgA, md5('c11c-item-' || :orgB::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$insert into public.item_price_observations (organization_id, item_id, source) values (%L, %L, 'google_books')$q$, :orgB, md5('c11c-item-' || :orgB::text)::uuid)),
  'E/E/E',
  'C6: a member of organization A writes no lot pick or price observation in organization B and names no item of B in an observation of A');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$update public.item_price_observations set item_id = %L where id = %L$q$, md5('c11c-item-' || :orgB::text)::uuid, md5('c11c-obs-' || :orgA::text)::uuid)),
  '0',
  'C7: a price observation is not changed in place (no update rule), whatever it is changed to');
select is(
  public.order_request_line_in_org(null, null, :orgA)::text
  || '/' || pg_temp.val('authenticated', :u_m1, format($q$select public.order_request_line_in_org(%L, %L, %L)::text$q$, md5('c11c-l1-' || :orgA::text)::uuid, md5('c11c-o1-' || :orgA::text)::uuid, :orgA))
  || '/' || pg_temp.val('authenticated', :u_m1, format($q$select public.order_request_line_in_org(%L, %L, %L)::text$q$, md5('c11c-l1-' || :orgA::text)::uuid, md5('c11c-o2-' || :orgA::text)::uuid, :orgA))
  || '/' || pg_temp.val('authenticated', :u_m1, format($q$select public.order_request_line_in_org(%L, null, %L)::text$q$, md5('c11c-l1-' || :orgA::text)::uuid, :orgA))
  || '/' || pg_temp.val('authenticated', :u_m1, format($q$select public.order_request_line_in_org(%L, %L, %L)::text$q$, md5('c11c-l1-' || :orgB::text)::uuid, md5('c11c-o1-' || :orgB::text)::uuid, :orgB))
  || '/' || pg_temp.val('authenticated', :u_m1, format($q$select public.order_request_line_in_org(%L, %L, %L)::text$q$, md5('c11c-l1-' || :orgB::text)::uuid, md5('c11c-o1-' || :orgB::text)::uuid, :orgA))
  || '/' || pg_temp.val('authenticated', :u_non, format($q$select public.order_request_line_in_org(%L, %L, %L)::text$q$, md5('c11c-l1-' || :orgA::text)::uuid, md5('c11c-o1-' || :orgA::text)::uuid, :orgA)),
  'true/true/false/true/false/false/false',
  'C8: the helper answers true for no line, true for a line of the named order of the caller''s organization (or of any order when none is named), and false for a line of another order, of an organization the caller is not a member of (whatever organization is asked about) or asked by a non-member');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.item_tags (item_id, tag_id) select %L, md5('c11c-t3-' || %L)::uuid$q$, md5('c11c-item-' || :orgA::text)::uuid, :orgA::text)),
  '1',
  'C9: an insert that takes its tag from a select lands');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.item_tags (item_id, tag_id) values (%L, %L)$q$, md5('c11c-item-' || :orgA::text)::uuid, 'c11c0000-0000-4000-8000-00000000dead'::uuid)),
  'E',
  'C10: a tag that does not exist is refused by the rule (the foreign key is judged after it)');

-- ═══ PART S: reads are unchanged ═══════════════════════════════════════════
select is(
  pg_temp.val('authenticated', :u_s1, 'select count(*)::text from public.item_tags')
  || '/' || pg_temp.val('authenticated', :u_v1, 'select count(*)::text from public.item_tags')
  || '/' || pg_temp.val('authenticated', :u_m1, 'select count(*)::text from public.item_tags'),
  '3/0/3',
  'S1: staff and a manager read the tags of the items they can open; a viewer reads none (the staff-rank read rule, word for word as it was)');
select is(
  pg_temp.val('authenticated', :u_v1, 'select count(*)::text from public.uom_conversions')
  || '/' || pg_temp.val('authenticated', :u_v1, 'select count(*)::text from public.lot_pick_events')
  || '/' || pg_temp.val('authenticated', :u_v1, 'select count(*)::text from public.item_price_observations'),
  '2/1/1',
  'S2: every accepted member reads the unit conversions, lot picks and price observations of the organization');
select is(
  pg_temp.val('authenticated', :u_non, 'select count(*)::text from public.uom_conversions')
  || '/' || pg_temp.val('authenticated', :u_mb, 'select count(*)::text from public.lot_pick_events where organization_id = ' || quote_literal(:orgA)),
  '0/0',
  'S3: a non-member and a member of another organization read nothing of organization A');
select is(
  pg_temp.val('authenticated', :u_s1, $q$select count(*)::text from public.item_tags t join public.tags g on g.id = t.tag_id$q$),
  '3',
  'S4: the tag rows still join to their tags for staff (the tag read rule is untouched)');

-- ═══ PART H: the helper function ═══════════════════════════════════════════
select is(
  (select has_function_privilege('authenticated', f, 'execute')::text || '/' || has_function_privilege('anon', f, 'execute')::text
          || '/' || has_function_privilege('service_role', f, 'execute')::text
     from (select 'public.order_request_line_in_org(uuid,uuid,uuid)'::regprocedure as f) x),
  'true/false/false',
  'H1: authenticated may call the helper; anon and the service role may not');
select is(
  (select p.prosecdef::text || '/' || p.provolatile::text || '/' || p.proconfig::text || '/' || pg_get_userbyid(p.proowner)
     from pg_proc p where p.oid = 'public.order_request_line_in_org(uuid,uuid,uuid)'::regprocedure),
  'true/s/{"search_path=\"\""}/postgres',
  'H2: the helper is a stable security definer function owned by postgres with an empty search_path');
select is(
  (select md5(p.prosrc) from pg_proc p where p.oid = 'public.order_request_line_in_org(uuid,uuid,uuid)'::regprocedure),
  'c41515785e8dcf5c28badeae902d97ad',
  'H3: the helper''s body is the pinned text');

-- ═══ PART T: the rules as deparsed ═════════════════════════════════════════
select is(
  (select string_agg(c.relname || ':' || pol.polname || ':' || pol.polcmd::text || ':'
                     || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1) from unnest(pol.polroles) x),
                     ' ' order by c.relname, pol.polname collate "C")
     from pg_policy pol join pg_class c on c.oid = pol.polrelid
    where c.relname in ('item_tags', 'uom_conversions', 'lot_pick_events', 'item_price_observations') and c.relnamespace = 'public'::regnamespace and pol.polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete')),
  'item_price_observations:item_price_observations_insert:a:authenticated '
  'item_price_observations:item_price_observations_select:r:public '
  'item_tags:item_tags_delete:d:authenticated item_tags:item_tags_insert:a:authenticated item_tags:item_tags_select:r:authenticated '
  'lot_pick_events:lot_pick_events_insert:a:authenticated lot_pick_events:lot_pick_events_select:r:public '
  'uom_conversions:uom_conversions_delete:d:authenticated uom_conversions:uom_conversions_insert:a:authenticated '
  'uom_conversions:uom_conversions_select:r:public uom_conversions:uom_conversions_update:w:authenticated',
  'T1: the four tables hold exactly these rules (eleven: three on tags, three and a read rule on unit conversions, one and a read rule on lot picks and on price observations)');
select is(
  md5(pg_temp.pols('public.item_tags')) || '/' || md5(pg_temp.pols('public.uom_conversions')) || '/'
  || md5(pg_temp.pols('public.lot_pick_events')) || '/' || md5(pg_temp.pols('public.item_price_observations')),
  'be0eae7334e43016eab2c9a50557485a/b7d20b8e0fb383aefad50aa6aaf4deea/3c947dde31a41a88e2091f9827773441/86609b2e0f2a0574297488509b0b4b12',
  'T2: each table''s rules, deparsed, are the pinned text (the migration restates each whole)');
select is(
  (select count(*)::text from pg_policy pol
    where pol.polrelid in ('public.item_tags'::regclass, 'public.uom_conversions'::regclass, 'public.lot_pick_events'::regclass, 'public.item_price_observations'::regclass)
      and obj_description(pol.oid, 'pg_policy') like 'S11-C:%')
  || '/' || (obj_description('public.order_request_line_in_org(uuid,uuid,uuid)'::regprocedure, 'pg_proc') like 'RLS helper (S11-C):%')::text,
  '8/true',
  'T3: eight policy comments and the helper''s comment carry the S11-C marker');
select is(
  (select string_agg(r2.role || '.' || c.t || '='
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end, ' '
                     order by c.t collate "C", r2.role collate "C")
     from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
          (values ('item_tags'), ('uom_conversions'), ('lot_pick_events'), ('item_price_observations')) c(t)),
  'anon.item_price_observations=tttt authenticated.item_price_observations=tttt service_role.item_price_observations=tttt '
  'anon.item_tags=tttt authenticated.item_tags=tttt service_role.item_tags=tttt '
  'anon.lot_pick_events=tttt authenticated.lot_pick_events=tttt service_role.lot_pick_events=tttt '
  'anon.uom_conversions=tttt authenticated.uom_conversions=tttt service_role.uom_conversions=tttt',
  'T4: the table privileges are as they were (the migration changes none; a command without a rule is refused by row security)');
select is(
  (select string_agg(c.relname || '=' || coalesce((select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                                                    from pg_trigger t where t.tgrelid = c.oid and not t.tgisinternal), '-'),
                     ' ' order by c.relname)
     from pg_class c where c.relname in ('item_tags', 'uom_conversions', 'lot_pick_events', 'item_price_observations') and c.relnamespace = 'public'::regnamespace),
  'item_price_observations=- item_tags=- lot_pick_events=- uom_conversions=uom_conversions_updated_at:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O',
  'T5: the triggers of the four tables are as they were');
select is(
  (select string_agg(d.permission || '=' || d.roles, ' ' order by d.permission collate "C")
     from (select permission, string_agg(role, ',' order by role collate "C") as roles
             from public.role_default_permissions where permission in ('items:update', 'items:create') group by permission) d),
  'items:create=admin,manager,staff items:update=admin,manager,staff',
  'T6: admin, manager and staff hold items:update and items:create by default (the owner holds every permission by role)');
select is(
  (select string_agg(m.module_id || '=' || m.enabled::text, ' ' order by m.module_id)
     from public.organization_modules m where m.organization_id = :orgC and m.module_id in ('lot_serial', 'price_tracking')),
  'lot_serial=false price_tracking=false',
  'T7: an organization created now has lot_serial and price_tracking off (the fixture turned them on in A, B and D)');
select is(
  (select count(*)::text from pg_policy pol where pol.polrelid = 'public.serial_registry'::regclass and pol.polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete')),
  '4',
  'T8: serial_registry keeps the four rules 0558 gave it (this file does not touch it)');
select is(
  (select count(*)::text from pg_policy pol where pol.polrelid in ('public.item_tags'::regclass, 'public.uom_conversions'::regclass, 'public.lot_pick_events'::regclass, 'public.item_price_observations'::regclass)
     and pol.polname in ('item_tags_all', 'uom_conversions_write', 'lot_pick_events_write', 'item_price_observations_write')),
  '0',
  'T9: the four rules for all commands are gone');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('$pre_s11c$')::text || '/' || pg_temp.mig_count('$lock_s11c$')::text || '/' || pg_temp.mig_count('$post_s11c$')::text,
  '2/1/1',
  'P0: the CLI recorded the migration''s two preflight blocks, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre_s11c$', null),
  '55000:s11c_preflight:item_price_observations(policies) drifted, item_tags(policies) drifted, lot_pick_events(policies) drifted, new_rules exists, order_request_line_in_org exists, uom_conversions(policies) drifted',
  'P1: run again after the migration, the preflight stops before changing anything (55000): the rules are no longer the ones it replaces and the names it creates exist');
select is(
  pg_temp.try_block('$pre_s11c$', pg_temp.pre_state()),
  'ok',
  'P2: on the rules before the migration the preflight passes (both blocks)');
select is(
  pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;
drop policy uom_conversions_select on public.uom_conversions;
create policy uom_conversions_select on public.uom_conversions for select using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;
create policy zz_probe on public.item_tags for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;
drop policy lot_pick_events_select on public.lot_pick_events$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;
drop policy item_price_observations_write on public.item_price_observations;
create policy item_price_observations_write on public.item_price_observations for all to public
  using (public.has_org_role(organization_id, 'manager'))$x$),
  '55000:s11c_preflight:uom_conversions(policies) drifted / '
  '55000:s11c_preflight:item_tags(policies) drifted / '
  '55000:s11c_preflight:lot_pick_events(policies) drifted / '
  '55000:s11c_preflight:item_price_observations(policies) drifted',
  'P3: a changed read rule, an extra rule, a missing rule or a changed write expression on a table stops the preflight and names the table');
select is(
  pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;
create or replace function public.item_in_org(p_item_id uuid, p_org_id uuid) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;
create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;alter function public.has_org_role(uuid, text) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;alter function public.rls_orgs_with_module(text) set search_path = public$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;alter function public.order_request_in_org(uuid, uuid) set search_path = ''$x$),
  '55000:s11c_preflight:public.item_in_org(uuid,uuid) drifted / '
  '55000:s11c_preflight:public.has_permission(uuid,text) drifted / '
  '55000:s11c_preflight:public.has_org_role(uuid,text) drifted / '
  '55000:s11c_preflight:public.rls_orgs_with_module(text) drifted / '
  '55000:s11c_preflight:public.order_request_in_org(uuid,uuid) drifted',
  'P4: a changed body, security mode or search_path on a helper the rules call stops the preflight');
select is(
  pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'staff' and permission = 'items:update'$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'manager' and permission = 'items:create'$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('viewer', 'items:update')$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('owner', 'items:create')$x$),
  '55000:s11c_preflight:role_default_permissions drifted / 55000:s11c_preflight:role_default_permissions drifted / '
  '55000:s11c_preflight:role_default_permissions drifted / 55000:s11c_preflight:role_default_permissions drifted',
  'P5: the preflight stops unless admin, manager and staff hold items:update and items:create by default and no other role does (the guard against leaving a default role without them)');
select is(
  pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;alter table public.item_tags force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;alter table public.uom_conversions disable row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;alter table public.tags disable row level security$x$),
  '55000:s11c_preflight:public.item_tags(rls) drifted / 55000:s11c_preflight:public.uom_conversions(rls) drifted / 55000:s11c_preflight:public.tags(rls) drifted',
  'P6: forced or disabled row level security stops the preflight');
select is(
  pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;create trigger zz_probe before insert on public.item_tags for each row execute function public.tg_inventory_items_guard()$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;alter table public.uom_conversions disable trigger uom_conversions_updated_at$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;revoke delete on public.lot_pick_events from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;revoke insert on public.item_price_observations from anon$x$),
  '55000:s11c_preflight:triggers drifted / 55000:s11c_preflight:triggers drifted / 55000:s11c_preflight:privileges drifted / 55000:s11c_preflight:privileges drifted',
  'P7: an extra or a disabled trigger, and privileges other than the ones this migration expects, stop the preflight');
select is(
  pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;revoke execute on function public.rls_orgs_with_permission(text) from public, authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;revoke execute on function public.order_request_in_org(uuid, uuid) from public, authenticated$x$),
  '55000:s11c_preflight:public.rls_orgs_with_permission(text) drifted / 55000:s11c_preflight:public.order_request_in_org(uuid,uuid) drifted',
  'P8: a helper that the signed-in role may not execute stops the preflight (the rules run as the writer)');
select is(
  pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;drop policy tags_select on public.tags;
create policy tags_select on public.tags for select to authenticated using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_s11c$', pg_temp.pre_state() || $x$;comment on table public.uom_conversions is 'unrelated change'$x$),
  '55000:s11c_preflight:public.tags(select_rule) drifted / ok',
  'P9: a changed read rule of tags (which the new rules go through) stops the preflight; a change the rules do not depend on does not');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public', 'auth', 'storage', 'realtime']) || ' / '
  || pg_temp.locks_after(pg_temp.mig('$lock_s11c$'), array['public', 'auth', 'storage', 'realtime']),
  'none / ' || (
    select string_agg(n.nspname || '.' || c.relname || '=AccessExclusiveLock', ', ' order by n.nspname, c.relname)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p')
       and c.oid in (select to_regclass(x) from (
             select jsonb_array_elements_text(current_setting('supautils.policy_grants')::jsonb -> current_user::text) as x
             union select 'public.item_tags' union select 'public.uom_conversions'
             union select 'public.lot_pick_events' union select 'public.item_price_observations') l)),
  'A1: the lock prelude takes ACCESS EXCLUSIVE on the four tables and every existing table supautils.policy_grants lists for the role, and nothing before it');
select is(
  pg_temp.try_block('$post_s11c$', null),
  'ok',
  'A2: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('$post_s11c$', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post_s11c$', $$revoke delete on public.uom_conversions from authenticated$$)
  || ' / ' || pg_temp.try_block('$post_s11c$', $$comment on policy item_tags_insert on public.item_tags is null$$)
  || ' / ' || pg_temp.try_block('$post_s11c$', $y$create or replace function public.item_in_org(p_item_id uuid, p_org_id uuid) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$y$)
  || ' / ' || pg_temp.try_block('$post_s11c$', $$alter table public.uom_conversions disable trigger uom_conversions_updated_at$$)
  || ' / ' || pg_temp.try_block('$post_s11c$', $$grant execute on function public.order_request_line_in_org(uuid, uuid, uuid) to anon$$)
  || ' / ' || pg_temp.try_block('$post_s11c$', $y$create or replace function public.order_request_line_in_org(p_line uuid, p_order uuid, p_org uuid) returns boolean language sql stable security definer set search_path = '' as $f$ select true $f$$y$),
  '55000:s11c_postcheck:comments drifted, item_price_observations(policies) drifted, item_tags(policies) drifted, lot_pick_events(policies) drifted, order_request_line_in_org drifted, public.order_request_line_in_org(uuid,uuid,uuid) drifted, uom_conversions(policies) drifted / '
  '55000:s11c_postcheck:privileges drifted / '
  '55000:s11c_postcheck:comments drifted / '
  '55000:s11c_postcheck:public.item_in_org(uuid,uuid) drifted / '
  '55000:s11c_postcheck:triggers drifted / '
  '55000:s11c_postcheck:order_request_line_in_org drifted / '
  '55000:s11c_postcheck:public.order_request_line_in_org(uuid,uuid,uuid) drifted',
  'A3: the post-check stops the file when a rule, a comment, a helper, the new function, a trigger or a privilege is not as the migration intends');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after the migration.
select is(
  pg_temp.sh_after($x$
drop policy item_tags_insert on public.item_tags;
create policy item_tags_insert on public.item_tags for insert to authenticated
  with check (exists (select 1 from public.inventory_items it where it.id = item_tags.item_id
    and it.organization_id in (select public.rls_orgs_with_permission('items:update'))))$x$,
    'authenticated', :u_m1, format($q$insert into public.item_tags (item_id, tag_id) values (%L, %L)$q$, md5('c11c-item-' || :orgA::text)::uuid, md5('c11c-t3-' || :orgB::text)::uuid)),
  '1',
  'X1: a mutant tag insert rule without the tag-organization term lets a tag of another organization onto an item (C1 proves the term is kept)');
select is(
  pg_temp.sh_after($x$
drop policy item_tags_insert on public.item_tags;
create policy item_tags_insert on public.item_tags for insert to authenticated
  with check (exists (select 1 from public.inventory_items it join public.tags t on t.id = item_tags.tag_id
    where it.id = item_tags.item_id and t.organization_id = it.organization_id
      and (select public.is_org_member(it.organization_id))))$x$,
    'authenticated', :u_s2, format($q$insert into public.item_tags (item_id, tag_id) values (%L, %L)$q$, md5('c11c-item-' || :orgA::text)::uuid, md5('c11c-t3-' || :orgA::text)::uuid)),
  '1',
  'X2: a mutant tag insert rule that asks only membership lets staff whose permission is revoked add a tag (the permission term is what refuses G2)');
select is(
  pg_temp.sh_after($x$
drop policy item_tags_insert on public.item_tags;
create policy item_tags_insert on public.item_tags for insert to authenticated
  with check (exists (select 1 from public.inventory_items it join public.tags t on t.id = item_tags.tag_id
    where it.id = item_tags.item_id and t.organization_id = it.organization_id
      and it.organization_id in (select public.rls_orgs_with_permission('items:update'))))$x$,
    'authenticated', :u_s3, format($q$insert into public.item_tags (item_id, tag_id) values (%L, %L)$q$, md5('c11c-itemown-' || :orgA::text)::uuid, md5('c11c-t3-' || :orgA::text)::uuid)),
  'E',
  'X3: a mutant tag insert rule without the creator arm refuses the copy of a tagged item by a member who may create but not edit (K6 proves the arm)');
select is(
  pg_temp.sh_after($x$
drop policy item_tags_insert on public.item_tags;
create policy item_tags_insert on public.item_tags for insert to authenticated
  with check (exists (select 1 from public.inventory_items it join public.tags t on t.id = item_tags.tag_id
    where it.id = item_tags.item_id and t.organization_id = it.organization_id
      and (it.organization_id in (select public.rls_orgs_with_permission('items:update'))
           or it.organization_id in (select public.rls_orgs_with_permission('items:create')))))$x$,
    'authenticated', :u_s3, format($q$insert into public.item_tags (item_id, tag_id) values (%L, %L)$q$, md5('c11c-item-' || :orgA::text)::uuid, md5('c11c-t3-' || :orgA::text)::uuid)),
  '1',
  'X4: a mutant creator arm that does not ask who created the item lets a member who may only create items tag any item (G5 proves the creator term)');
select is(
  pg_temp.sh_after($x$
drop policy item_tags_delete on public.item_tags;
create policy item_tags_delete on public.item_tags for delete to authenticated
  using (exists (select 1 from public.inventory_items it where it.id = item_tags.item_id
    and (select public.has_org_role(it.organization_id, 'staff'))))$x$,
    'authenticated', :u_s2, format($q$delete from public.item_tags where item_id = %L and tag_id = %L$q$, md5('c11c-item-' || :orgA::text)::uuid, md5('c11c-t1-' || :orgA::text)::uuid)),
  '1',
  'X5: with the role in the delete rule, staff whose items:update is revoked remove a tag (the permission term is what refuses R7)');
select is(
  pg_temp.sh_after($x$
drop policy uom_conversions_insert on public.uom_conversions;
create policy uom_conversions_insert on public.uom_conversions for insert to authenticated
  with check (uom_conversions.organization_id in (select public.rls_orgs_with_permission('items:update'))
    and (select public.item_in_org(uom_conversions.item_id, uom_conversions.organization_id)))$x$,
    'authenticated', :u_s1, format($q$insert into public.uom_conversions (organization_id, item_id, from_uom, to_uom, numerator, denominator, rounding_rule) values (%L, %L, 'PK', 'EA', 4, 1, 'exact')$q$, :orgA, md5('c11c-item-' || :orgA::text)::uuid)),
  '1',
  'X6: a mutant unit conversion insert rule without the manager term lets staff add one (R4 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy uom_conversions_insert on public.uom_conversions;
create policy uom_conversions_insert on public.uom_conversions for insert to authenticated
  with check ((select public.has_org_role(uom_conversions.organization_id, 'manager'))
    and (select public.item_in_org(uom_conversions.item_id, uom_conversions.organization_id)))$x$,
    'authenticated', :u_m2, format($q$insert into public.uom_conversions (organization_id, item_id, from_uom, to_uom, numerator, denominator, rounding_rule) values (%L, %L, 'PK', 'EA', 4, 1, 'exact')$q$, :orgA, md5('c11c-item-' || :orgA::text)::uuid)),
  '1',
  'X7: a mutant unit conversion insert rule without the permission term lets a manager whose items:update is revoked add one (G1 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy uom_conversions_insert on public.uom_conversions;
create policy uom_conversions_insert on public.uom_conversions for insert to authenticated
  with check ((select public.has_org_role(uom_conversions.organization_id, 'manager'))
    and uom_conversions.organization_id in (select public.rls_orgs_with_permission('items:update')))$x$,
    'authenticated', :u_m1, format($q$insert into public.uom_conversions (organization_id, item_id, from_uom, to_uom, numerator, denominator, rounding_rule) values (%L, %L, 'PK', 'EA', 4, 1, 'exact')$q$, :orgA, md5('c11c-item-' || :orgB::text)::uuid)),
  '1',
  'X8: a mutant unit conversion insert rule without the item term lets a conversion name another organization''s item (C2 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy uom_conversions_update on public.uom_conversions;
create policy uom_conversions_update on public.uom_conversions for update to authenticated
  using ((select public.has_org_role(uom_conversions.organization_id, 'manager'))
    and uom_conversions.organization_id in (select public.rls_orgs_with_permission('items:update')))
  with check ((select public.has_org_role(uom_conversions.organization_id, 'manager'))
    and uom_conversions.organization_id in (select public.rls_orgs_with_permission('items:update')))$x$,
    'authenticated', :u_m1, format($q$update public.uom_conversions set item_id = %L where id = %L$q$, md5('c11c-item-' || :orgB::text)::uuid, md5('c11c-umu-' || :orgA::text)::uuid)),
  '1',
  'X9: a mutant unit conversion update rule whose WITH CHECK lacks the item term lets a conversion be moved to another organization''s item');
select is(
  pg_temp.sh_after($x$
drop policy lot_pick_events_insert on public.lot_pick_events;
create policy lot_pick_events_insert on public.lot_pick_events for insert to authenticated
  with check (lot_pick_events.organization_id in (select public.rls_orgs_with_permission('items:update'))
    and (select public.item_in_org(lot_pick_events.item_id, lot_pick_events.organization_id))
    and (select public.order_request_in_org(lot_pick_events.order_request_id, lot_pick_events.organization_id))
    and (select public.order_request_line_in_org(lot_pick_events.order_request_line_id, lot_pick_events.order_request_id, lot_pick_events.organization_id)))$x$,
    'authenticated', :u_oc, format($q$insert into public.lot_pick_events (organization_id, item_id, lot_number, qty) values (%L, %L, 'L', 1)$q$, :orgC, md5('c11c-item-' || :orgC::text)::uuid)),
  '1',
  'X10: a mutant lot pick rule without the module term lets the organization whose lot_serial module is off record a pick (R3 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy lot_pick_events_insert on public.lot_pick_events;
create policy lot_pick_events_insert on public.lot_pick_events for insert to authenticated
  with check (lot_pick_events.organization_id in (select public.rls_orgs_with_permission('items:update'))
    and lot_pick_events.organization_id in (select public.rls_orgs_with_module('lot_serial'))
    and (select public.item_in_org(lot_pick_events.item_id, lot_pick_events.organization_id))
    and (select public.order_request_in_org(lot_pick_events.order_request_id, lot_pick_events.organization_id)))$x$,
    'authenticated', :u_m1, format($q$insert into public.lot_pick_events (organization_id, order_request_id, order_request_line_id, item_id, lot_number, qty) values (%L, %L, %L, %L, 'L', 1)$q$, :orgA, md5('c11c-o1-' || :orgA::text)::uuid, md5('c11c-l2-' || :orgA::text)::uuid, md5('c11c-item-' || :orgA::text)::uuid)),
  '1',
  'X11: a mutant lot pick rule without the order line term lets a pick name a line of another order (C4 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy lot_pick_events_insert on public.lot_pick_events;
create policy lot_pick_events_insert on public.lot_pick_events for insert to authenticated
  with check (lot_pick_events.organization_id in (select public.rls_orgs_with_permission('items:update'))
    and lot_pick_events.organization_id in (select public.rls_orgs_with_module('lot_serial'))
    and (select public.item_in_org(lot_pick_events.item_id, lot_pick_events.organization_id)))$x$,
    'authenticated', :u_m1, format($q$insert into public.lot_pick_events (organization_id, order_request_id, item_id, lot_number, qty) values (%L, %L, %L, 'L', 1)$q$, :orgA, md5('c11c-o1-' || :orgB::text)::uuid, md5('c11c-item-' || :orgA::text)::uuid)),
  '1',
  'X12: a mutant lot pick rule without the order terms lets a pick name another organization''s order (C3 proves the terms)');
select is(
  pg_temp.sh_after($x$
create or replace function public.order_request_line_in_org(p_line uuid, p_order uuid, p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $f$
  select p_line is null or (public.is_org_member(p_org) and exists (
    select 1 from public.order_request_lines l join public.order_requests o on o.id = l.order_request_id
     where l.id = p_line and o.organization_id = p_org)) $f$$x$,
    'authenticated', :u_m1, format($q$insert into public.lot_pick_events (organization_id, order_request_id, order_request_line_id, item_id, lot_number, qty) values (%L, %L, %L, %L, 'L', 1)$q$, :orgA, md5('c11c-o1-' || :orgA::text)::uuid, md5('c11c-l2-' || :orgA::text)::uuid, md5('c11c-item-' || :orgA::text)::uuid)),
  '1',
  'X13: a mutant helper that ignores the named order accepts a line of another order (the order term of the helper is what refuses C4)');
select is(
  pg_temp.sh_after($x$
drop policy item_price_observations_insert on public.item_price_observations;
create policy item_price_observations_insert on public.item_price_observations for insert to authenticated
  with check (item_price_observations.organization_id in (select public.rls_orgs_with_permission('items:update'))
    and (select public.item_in_org(item_price_observations.item_id, item_price_observations.organization_id)))$x$,
    'authenticated', :u_oc, format($q$insert into public.item_price_observations (organization_id, item_id, source) values (%L, %L, 'google_books')$q$, :orgC, md5('c11c-item-' || :orgC::text)::uuid)),
  '1',
  'X14: a mutant price observation rule without the module term lets the organization whose price_tracking module is off record one (R3 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy item_price_observations_insert on public.item_price_observations;
create policy item_price_observations_insert on public.item_price_observations for insert to authenticated
  with check (item_price_observations.organization_id in (select public.rls_orgs_with_permission('items:update'))
    and item_price_observations.organization_id in (select public.rls_orgs_with_module('price_tracking')))$x$,
    'authenticated', :u_m1, format($q$insert into public.item_price_observations (organization_id, item_id, source) values (%L, %L, 'google_books')$q$, :orgA, md5('c11c-item-' || :orgB::text)::uuid)),
  '1',
  'X15: a mutant price observation rule without the item term lets an observation name another organization''s item (C6 proves the term)');
select is(
  pg_temp.shapes_after($x$
drop policy lot_pick_events_insert on public.lot_pick_events;
create policy lot_pick_events_write on public.lot_pick_events for all to public using (public.has_org_role(organization_id, 'staff'))$x$,
    'authenticated', :u_s2, :orgA),
  'E/0/0/E/0/0/1/1/1/E/0/0',
  'X16: with a rule for all commands in place of the insert rule, staff whose permission is revoked change and remove lot picks (the absence of update and delete rules is what refuses R6)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.item_tags where item_id in (select item from fx union select item_own from fx))
  || '/' || (select count(*)::text from public.uom_conversions where organization_id in (select org from fx))
  || '/' || (select count(*)::text from public.lot_pick_events where organization_id in (select org from fx))
  || '/' || (select count(*)::text from public.item_price_observations where organization_id in (select org from fx))
  || '/' || (select numerator::text from public.uom_conversions where id = md5('c11c-umu-' || :orgA::text)::uuid),
  '9/8/4/4/6',
  'Z1: the undone attempts changed no row');

select * from finish();
rollback;
