-- supabase/tests/0559_item_saves_need_the_charter_the_member_works_in.test.sql
-- Proves migration 0559 (item saves need the charter the member works in).
--
-- A member below manager saves an item (insert or update) only under a
-- charter they work in (an assignment to the whole warehouse, or to that
-- charter in that warehouse), or as generic stock. Managers, admins and
-- owners are not held. The rule is a ninth term in WITH CHECK of
-- inventory_items_insert and inventory_items_update; everything else on the
-- table is as it was.
--
-- PART K  (K1-K9)    Kept working: every default role and every assignment
--                    shape lands what it works in; the real flows (duplicate,
--                    opening stock, the kit hand-out) run for a member who
--                    works in the charter.
-- PART R  (R1-R12)   Refused: a charter the member does not work in, for
--                    insert and update, with and without RETURNING, a chartered
--                    row with no warehouse, a member of nothing, anon.
-- PART F  (F1-F3)    The all-warehouses flag: decided by assignment rows.
-- PART S  (S1-S3)    Reads are unchanged; an item with no warehouse.
-- PART T  (T1-T6)    The rules as the catalog deparses them, helper bodies,
--                    triggers, grants, comments.
-- PART P  (P0-P9)    The migration's own preflight, replayed from the
--                    statements the CLI recorded.
-- PART A  (A1-A3)    The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X7)    Mutation controls: each term is the one that refuses.
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Fixtures as the test superuser. Every attempt as an API role runs through
-- pg_temp.att, which switches role and claims inside a subtransaction that is
-- always undone, so pgTAP's own statements never run as an API role.
-- Namespace 05590000. Run via `supabase test db` after `supabase db reset`.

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
  if pg_temp.at0639('user_profiles', 'user_profiles_select_orgmates', '730f6d189e4eef7fde84f84e7af684a7') then alter policy user_profiles_select_orgmates on public.user_profiles using ((EXISTS ( SELECT 1 FROM (public.organization_members me JOIN public.organization_members them ON ((them.organization_id = me.organization_id))) WHERE ((me.user_id = auth.uid()) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id))))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_self', 'fced6467551fd197302c0fbf7098b298') then alter policy user_profiles_select_self on public.user_profiles using ((id = auth.uid())); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_update_self', '7e8f0ccaf39b6f8f4b693541ab982da6') then alter policy user_profiles_update_self on public.user_profiles using ((id = auth.uid())) with check ((id = auth.uid())); end if;
  if pg_temp.at0639('user_warehouse_assignments', 'uwa_select_own', '77c2a4ef442e93891b23291189f8450e') then alter policy uwa_select_own on public.user_warehouse_assignments using (((user_id = auth.uid()) OR ( SELECT public.has_org_role(user_warehouse_assignments.organization_id, 'admin'::text) AS has_org_role))); end if;
  if pg_temp.at0639('warehouse_charters', 'wc_select', '288612b71183755605108bbb0e7cf2c2') then alter policy wc_select on public.warehouse_charters using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = warehouse_charters.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('warehouses', 'warehouses_select', '20d05de01b363d6099bab963f4c0ba02') then alter policy warehouses_select on public.warehouses using ((( SELECT public.is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT public.has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), id, 'read'::text)))); end if;
end $$;
select plan(57);
-- Re-pinned by fix/every-record-keeps-a-warehouse: the fixture held I559-N, a chartered record with no warehouse that nobody could read; no record may lack a warehouse now, so it is gone (Z1 counts five rows, not six), the shapes with no warehouse (6 and 14) are still refused by the rule where it refuses them and now meet the column (23502) where the rule lets them through (K1-K7, R1-R3, F1-F3 and the mutants X1, X3, X4: only positions 6 and 14 change, every other position and every E is as before), and R12 pins the refusal of such an insert instead of an update that reached nothing. Who reads or writes what with a warehouse is unchanged. The plan is unchanged.
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.inventory_items'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA  '\'05590000-0000-4000-8000-00000000000a\''
\set orgB  '\'05590000-0000-4000-8000-00000000000b\''
\set u_own '\'05590000-0000-4000-8000-0000000000a1\''
\set u_ad  '\'05590000-0000-4000-8000-0000000000a2\''
\set u_mg  '\'05590000-0000-4000-8000-0000000000a3\''
\set u_sw  '\'05590000-0000-4000-8000-0000000000a4\''
\set u_sc  '\'05590000-0000-4000-8000-0000000000a5\''
\set u_sn  '\'05590000-0000-4000-8000-0000000000a6\''
\set u_sf  '\'05590000-0000-4000-8000-0000000000a7\''
\set u_sf0 '\'05590000-0000-4000-8000-0000000000a8\''
\set u_sfc '\'05590000-0000-4000-8000-0000000000a9\''
\set u_sx  '\'05590000-0000-4000-8000-0000000000aa\''
\set u_vw  '\'05590000-0000-4000-8000-0000000000ab\''
\set u_dis '\'05590000-0000-4000-8000-0000000000ac\''
\set u_liv '\'05590000-0000-4000-8000-0000000000ad\''
\set u_exp '\'05590000-0000-4000-8000-0000000000ae\''
\set u_sc2 '\'05590000-0000-4000-8000-0000000000af\''
\set u_bs  '\'05590000-0000-4000-8000-0000000000b1\''
\set u_non '\'05590000-0000-4000-8000-0000000000d1\''
\set whA   '\'05590000-0000-4000-8000-0000000000e1\''
\set whA2  '\'05590000-0000-4000-8000-0000000000e2\''
\set whB   '\'05590000-0000-4000-8000-0000000000e3\''
\set chA1  '\'05590000-0000-4000-8000-0000000000f1\''
\set chA2  '\'05590000-0000-4000-8000-0000000000f2\''
\set chB1  '\'05590000-0000-4000-8000-0000000000f3\''
\set iG    '\'05590000-0000-4000-8000-000000000101\''
\set iC1   '\'05590000-0000-4000-8000-000000000102\''
\set iC2   '\'05590000-0000-4000-8000-000000000103\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:u_own, 'own@i559.invalid', '{}'), (:u_ad, 'ad@i559.invalid', '{}'), (:u_mg, 'mg@i559.invalid', '{}'),
  (:u_sw, 'sw@i559.invalid', '{}'),  (:u_sc, 'sc@i559.invalid', '{}'),  (:u_sn, 'sn@i559.invalid', '{}'),
  (:u_sf, 'sf@i559.invalid', '{}'),  (:u_sf0, 'sf0@i559.invalid', '{}'), (:u_sfc, 'sfc@i559.invalid', '{}'),
  (:u_sx, 'sx@i559.invalid', '{}'),  (:u_vw, 'vw@i559.invalid', '{}'),  (:u_dis, 'dis@i559.invalid', '{}'),
  (:u_liv, 'liv@i559.invalid', '{}'), (:u_exp, 'exp@i559.invalid', '{}'), (:u_sc2, 'sc2@i559.invalid', '{}'),
  (:u_bs, 'bs@i559.invalid', '{}'),  (:u_non, 'non@i559.invalid', '{}');
insert into public.organizations (id, name, slug) values
  (:orgA, 'I559 Org A', 'i559-org-a'), (:orgB, 'I559 Org B', 'i559-org-b');
-- The three flagged members join BEFORE the warehouses exist, so the flag's
-- trigger writes one assignment row with no charter per warehouse for each
-- (0280), as it does for a real member.
insert into public.organization_members (organization_id, user_id, role, accepted_at, all_warehouses) values
  (:orgA, :u_sf, 'staff', now(), true), (:orgA, :u_sf0, 'staff', now(), true), (:orgA, :u_sfc, 'staff', now(), true);
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()), (:orgA, :u_ad, 'admin', now()), (:orgA, :u_mg, 'manager', now()),
  (:orgA, :u_sw, 'staff', now()),  (:orgA, :u_sc, 'staff', now()),  (:orgA, :u_sn, 'staff', now()),
  (:orgA, :u_sx, 'staff', now()),  (:orgA, :u_vw, 'viewer', now()), (:orgA, :u_dis, 'staff', now()),
  (:orgA, :u_sc2, 'staff', now()), (:orgB, :u_bs, 'staff', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :u_liv, 'owner', now(), now() + interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :u_dis;
insert into public.charters (id, organization_id, name, code) values
  (:chA1, :orgA, 'I559 Charter A1', 'I559CA1'), (:chA2, :orgA, 'I559 Charter A2', 'I559CA2'),
  (:chB1, :orgB, 'I559 Charter B1', 'I559CB1');
insert into public.warehouses (id, organization_id, name, code) values
  (:whA, :orgA, 'I559 Depot A', 'I559WA'), (:whA2, :orgA, 'I559 Depot A2', 'I559WA2'),
  (:whB, :orgB, 'I559 Depot B', 'I559WB');
insert into public.warehouse_charters (organization_id, warehouse_id, charter_id) values
  (:orgA, :whA, :chA1), (:orgA, :whA, :chA2), (:orgA, :whA2, :chA1), (:orgB, :whB, :chB1);
-- The flag's rows (one per warehouse of org A, whole warehouse) are there now.
-- sf: keeps them. sf0: flag and no row at all. sfc: flag and a row for one
-- charter only (an admin narrowed it).
delete from public.user_warehouse_assignments where user_id in (:u_sf0, :u_sfc);
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, charter_id) values
  (:orgA, :u_sw, :whA, null),
  (:orgA, :u_sc, :whA, :chA1),
  (:orgA, :u_sc2, :whA, :chA2),
  (:orgA, :u_sx, :whA2, null),
  (:orgA, :u_vw, :whA, null),
  (:orgA, :u_dis, :whA, null),
  (:orgA, :u_sfc, :whA, :chA1),
  (:orgB, :u_bs, :whB, null);
-- A viewer who holds the permissions to create and change items.
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :u_vw, 'items:create', true), (:orgA, :u_vw, 'items:update', true);
-- Items, by the superuser (nothing on hand: an item starts with none).
insert into public.inventory_items (id, organization_id, warehouse_id, charter_id, sku, name, quantity_on_hand, status, item_type) values
  (:iG,  :orgA, :whA, null,   'I559-G',  'Generic cable',    0, 'active', 'asset'),
  (:iC1, :orgA, :whA, :chA1,  'I559-C1', 'Charter one cable', 0, 'active', 'asset'),
  (:iC2, :orgA, :whA, :chA2,  'I559-C2', 'Charter two cable', 0, 'active', 'asset');

-- Kits: one whose part is under charter 1 and one whose part is under charter 2.
insert into public.organization_modules (organization_id, module_id, tier, enabled) values
  (:orgA, 'bundles', 'optional', true)
  on conflict (organization_id, module_id) do update set enabled = true;
insert into public.inventory_items (id, organization_id, warehouse_id, charter_id, sku, name, quantity_on_hand, status, item_type, tracking_type) values
  ('05590000-0000-4000-8000-000000000105', :orgA, :whA, :chA1, 'I559-K1', 'Kit part one', 10, 'active', 'asset', 'none'),
  ('05590000-0000-4000-8000-000000000106', :orgA, :whA, :chA2, 'I559-K2', 'Kit part two', 10, 'active', 'asset', 'none');
insert into public.bundles (id, organization_id, name, sku, is_active, preassembly_enabled) values
  ('05590000-0000-4000-8000-000000000201', :orgA, 'I559 Kit one', 'I559-KIT1', true, true),
  ('05590000-0000-4000-8000-000000000202', :orgA, 'I559 Kit two', 'I559-KIT2', true, true);
insert into public.bundle_components (bundle_id, item_id, quantity, is_optional) values
  ('05590000-0000-4000-8000-000000000201', '05590000-0000-4000-8000-000000000105', 1, false),
  ('05590000-0000-4000-8000-000000000202', '05590000-0000-4000-8000-000000000106', 1, false);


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
    raise exception using errcode = 'XX559', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX559' then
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

-- The fourteen item save shapes of the Data API and the app against org A's
-- fixture items, as p_as with p_sub's claims, joined with '/':
--   1 insert under charter 1, RETURNING          2 insert under charter 2, RETURNING
--   3 insert generic, RETURNING                  4 insert under charter 2, no RETURNING
--   5 insert under charter 1, no RETURNING       6 insert under charter 1 with no warehouse
--   7 update the charter 1 item's name           8 move the charter 1 item into charter 2
--   9 move the generic item into charter 2      10 move the generic item into charter 1
--  11 take the charter 1 item to generic        12 update the charter 2 item's name
--  13 update the generic item's name              14 insert generic with no warehouse, no RETURNING
create function pg_temp.shapes(p_as text, p_sub uuid) returns text language plpgsql as $$
declare ins text := $i$insert into public.inventory_items (organization_id, warehouse_id, charter_id, sku, name, quantity_on_hand, status, item_type)
                       values ('05590000-0000-4000-8000-00000000000a', %L, %L, 'I559-NEW', 'New cable', 0, 'active', 'asset')$i$;
        wa text := '05590000-0000-4000-8000-0000000000e1';
        c1 text := '05590000-0000-4000-8000-0000000000f1';
        c2 text := '05590000-0000-4000-8000-0000000000f2';
begin
  return pg_temp.sh(p_as, p_sub, format(ins || ' returning id', wa, c1))
    || '/' || pg_temp.sh(p_as, p_sub, format(ins || ' returning id', wa, c2))
    || '/' || pg_temp.sh(p_as, p_sub, format(ins || ' returning id', wa, null::text))
    || '/' || pg_temp.sh(p_as, p_sub, format(ins, wa, c2))
    || '/' || pg_temp.sh(p_as, p_sub, format(ins, wa, c1))
    || '/' || pg_temp.sh(p_as, p_sub, format(ins, null::text, c1))
    || '/' || pg_temp.sh(p_as, p_sub, $q$update public.inventory_items set name = 'Renamed' where id = '05590000-0000-4000-8000-000000000102'$q$)
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.inventory_items set charter_id = %L where id = '05590000-0000-4000-8000-000000000102'$q$, c2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.inventory_items set charter_id = %L where id = '05590000-0000-4000-8000-000000000101'$q$, c2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.inventory_items set charter_id = %L where id = '05590000-0000-4000-8000-000000000101'$q$, c1))
    || '/' || pg_temp.sh(p_as, p_sub, $q$update public.inventory_items set charter_id = null where id = '05590000-0000-4000-8000-000000000102'$q$)
    || '/' || pg_temp.sh(p_as, p_sub, $q$update public.inventory_items set name = 'Renamed' where id = '05590000-0000-4000-8000-000000000103'$q$)
    || '/' || pg_temp.sh(p_as, p_sub, $q$update public.inventory_items set name = 'Renamed' where id = '05590000-0000-4000-8000-000000000101'$q$)
    || '/' || pg_temp.sh(p_as, p_sub, format(ins, null::text, null::text));
end $$;

-- The same, after p_prep ran, ALWAYS undone (the mutants).
create function pg_temp.shapes_after(p_prep text, p_as text, p_sub uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.shapes(p_as, p_sub);
    raise exception using errcode = 'XX559', message = 'undo';
  exception when sqlstate 'XX559' then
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
    v := pg_temp.att(p_as, p_sub, p_sql);
    raise exception using errcode = 'XX559', message = 'undo';
  exception when sqlstate 'XX559' then
    null;
  end;
  return v;
end $$;

-- The rules of the table as the catalog deparses them (search_path pinned in
-- an undone block, so the text does not depend on the session).
create function pg_temp.pols() returns text language plpgsql as $$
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
     where pol.polrelid = 'public.inventory_items'::regclass;
    raise exception using errcode = 'XX559', message = 'undo';
  exception when sqlstate 'XX559' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration whose name is this one
-- and that contain p_tag (the number may change when the file is stacked, the
-- name does not).
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'item_saves_need_the_charter_the_member_works_in' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'item_saves_need_the_charter_the_member_works_in' and position(p_tag in st) > 0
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
    raise exception using errcode = 'XX559', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX559' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected)', 'g') m), v_msg);
end $$;

-- The table locks this backend holds on the given schemas after p_sql, ALWAYS undone.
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
    raise exception using errcode = 'XX559', message = 'undo';
  exception when sqlstate 'XX559' then
    null;
  end;
  return v;
end $$;

-- The two rules before 0559 (0423's text), restated in an undone block.
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
drop policy if exists inventory_items_insert on public.inventory_items;
create policy inventory_items_insert on public.inventory_items
  for insert to authenticated
  with check (
    ( ( select public.has_org_role(inventory_items.organization_id, 'staff') )
      or ( select public.has_permission(inventory_items.organization_id, 'items:create') ) )
    and ( ( select public.has_org_role(inventory_items.organization_id, 'manager') )
          or inventory_items.warehouse_id is null
          or public.user_can_access_warehouse(auth.uid(), inventory_items.warehouse_id, 'write') )
    and ( select public.location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) )
    and ( select public.charter_in_org(inventory_items.charter_id, inventory_items.organization_id) )
    and ( select public.supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) )
    and ( select public.product_group_in_org(inventory_items.group_id, inventory_items.organization_id) )
    and ( select public.warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) )
    and ( select public.category_in_org(inventory_items.category_id, inventory_items.organization_id) )
  );
drop policy if exists inventory_items_update on public.inventory_items;
create policy inventory_items_update on public.inventory_items
  for update to authenticated
  using (
    ( ( select public.has_org_role(inventory_items.organization_id, 'staff') )
      or ( select public.has_permission(inventory_items.organization_id, 'items:update') ) )
    and ( ( select public.has_org_role(inventory_items.organization_id, 'manager') )
          or inventory_items.warehouse_id is null
          or public.user_can_access_warehouse(auth.uid(), inventory_items.warehouse_id, 'write') )
  )
  with check (
    ( ( select public.has_org_role(inventory_items.organization_id, 'staff') )
      or ( select public.has_permission(inventory_items.organization_id, 'items:update') ) )
    and ( ( select public.has_org_role(inventory_items.organization_id, 'manager') )
          or inventory_items.warehouse_id is null
          or public.user_can_access_warehouse(auth.uid(), inventory_items.warehouse_id, 'write') )
    and ( select public.location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) )
    and ( select public.charter_in_org(inventory_items.charter_id, inventory_items.organization_id) )
    and ( select public.supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) )
    and ( select public.product_group_in_org(inventory_items.group_id, inventory_items.organization_id) )
    and ( select public.warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) )
    and ( select public.category_in_org(inventory_items.category_id, inventory_items.organization_id) )
  )
$p$
$f$;

-- The two rules with p_ins and p_upd as the ninth term ('true' for none), and
-- p_upd_using as an extra term of the update rule's USING ('true' for none).
create function pg_temp.rules_with(p_ins text, p_upd text, p_upd_using text default 'true') returns text language sql as $f$
  select $p$
drop policy if exists inventory_items_insert on public.inventory_items;
create policy inventory_items_insert on public.inventory_items
  for insert to authenticated
  with check (
    ( ( select public.has_org_role(inventory_items.organization_id, 'staff') )
      or ( select public.has_permission(inventory_items.organization_id, 'items:create') ) )
    and ( ( select public.has_org_role(inventory_items.organization_id, 'manager') )
          or inventory_items.warehouse_id is null
          or public.user_can_access_warehouse(auth.uid(), inventory_items.warehouse_id, 'write') )
    and ( select public.location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) )
    and ( select public.charter_in_org(inventory_items.charter_id, inventory_items.organization_id) )
    and ( select public.supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) )
    and ( select public.product_group_in_org(inventory_items.group_id, inventory_items.organization_id) )
    and ( select public.warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) )
    and ( select public.category_in_org(inventory_items.category_id, inventory_items.organization_id) )
    and $p$ || p_ins || $p$
  );
drop policy if exists inventory_items_update on public.inventory_items;
create policy inventory_items_update on public.inventory_items
  for update to authenticated
  using (
    ( ( select public.has_org_role(inventory_items.organization_id, 'staff') )
      or ( select public.has_permission(inventory_items.organization_id, 'items:update') ) )
    and ( ( select public.has_org_role(inventory_items.organization_id, 'manager') )
          or inventory_items.warehouse_id is null
          or public.user_can_access_warehouse(auth.uid(), inventory_items.warehouse_id, 'write') )
    and $p$ || p_upd_using || $p$
  )
  with check (
    ( ( select public.has_org_role(inventory_items.organization_id, 'staff') )
      or ( select public.has_permission(inventory_items.organization_id, 'items:update') ) )
    and ( ( select public.has_org_role(inventory_items.organization_id, 'manager') )
          or inventory_items.warehouse_id is null
          or public.user_can_access_warehouse(auth.uid(), inventory_items.warehouse_id, 'write') )
    and ( select public.location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) )
    and ( select public.charter_in_org(inventory_items.charter_id, inventory_items.organization_id) )
    and ( select public.supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) )
    and ( select public.product_group_in_org(inventory_items.group_id, inventory_items.organization_id) )
    and ( select public.warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) )
    and ( select public.category_in_org(inventory_items.category_id, inventory_items.organization_id) )
    and $p$ || p_upd || $p$
  )
$p$
$f$;

create function pg_temp.ninth() returns text language sql as $$ select $n$( inventory_items.charter_id is null
          or ( select public.has_org_role(inventory_items.organization_id, 'manager') )
          or public.user_can_access_inventory(auth.uid(), inventory_items.warehouse_id, inventory_items.charter_id, 'write') )$n$ $$;

-- ═══ PART K: kept working ═══════════════════════════════════════════════════
-- Shapes: 1 ins c1 ret / 2 ins c2 ret / 3 ins generic ret / 4 ins c2 / 5 ins c1 / 6 ins c1 no warehouse
--         7 upd c1 name / 8 c1 -> c2 / 9 generic -> c2 / 10 generic -> c1 / 11 c1 -> generic / 12 upd c2 name / 13 upd generic name
select is(pg_temp.shapes('authenticated', :u_own), '1/1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint/1/1/1/1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'K1: the owner lands every save shape that names a warehouse, under any charter; the two shapes with no warehouse (6 and 14) pass the rule and are refused by the column (23502)');
select is(pg_temp.shapes('authenticated', :u_ad), '1/1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint/1/1/1/1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'K2: an admin lands every save shape');
select is(pg_temp.shapes('authenticated', :u_mg), '1/1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint/1/1/1/1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'K3: a manager lands every save shape that names a warehouse (the manager term lets the chartered row with no warehouse through the rule; the column refuses it, 23502)');
select is(pg_temp.shapes('authenticated', :u_liv), '1/1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint/1/1/1/1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'K4: a live Act-as owner seat lands every save shape');
select is(pg_temp.shapes('authenticated', :u_sw), '1/1/1/1/1/E/1/1/1/1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'K5: staff assigned to the whole warehouse land every shape under every charter of it and generic; only the chartered row with no warehouse is refused by the rule, and the generic row with no warehouse by the column (23502)');
select is(pg_temp.shapes('authenticated', :u_sc), '1/E/1/E/1/E/1/E/E/1/1/0/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'K6: staff assigned to one charter land that charter and generic stock (insert, edit, move into it, take it to generic); another charter of the warehouse is refused (insert and update, with and without RETURNING), a move into it is refused, and an item of it is not readable (0 rows)');
select is(pg_temp.shapes('service_role', null), '1/1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint/1/1/1/1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'K7: the service role lands every save shape');
-- The real flows.
select is(
  pg_temp.att('authenticated', :u_sc, $q$select public.duplicate_inventory_item('05590000-0000-4000-8000-000000000102'::uuid, '{"sku":"I559-DUP1"}'::jsonb)$q$)
  || ' / ' || pg_temp.att('authenticated', :u_sw, $q$select public.duplicate_inventory_item('05590000-0000-4000-8000-000000000103'::uuid, '{"sku":"I559-DUP2"}'::jsonb)$q$)
  || ' / ' || pg_temp.att('authenticated', :u_sc, $q$select public.duplicate_inventory_item('05590000-0000-4000-8000-000000000103'::uuid, '{"sku":"I559-DUP3"}'::jsonb)$q$),
  'ok:1 / ok:1 / ERR:P0002:original_not_found',
  'K8: duplicate_inventory_item (as the caller) copies an item of a charter the member works in, for the charter-only member and the whole-warehouse member; an item of another charter is not found');
select is(
  pg_temp.att('authenticated', :u_sc, $q$do $b$
    declare v_id uuid;
    begin
      insert into public.inventory_items (organization_id, warehouse_id, charter_id, sku, name, quantity_on_hand, status, item_type, created_by)
        values ('05590000-0000-4000-8000-00000000000a', '05590000-0000-4000-8000-0000000000e1', '05590000-0000-4000-8000-0000000000f1', 'I559-OPEN', 'Opened cable', 0, 'active', 'asset', auth.uid())
        returning id into v_id;
      perform public.open_item_stock('05590000-0000-4000-8000-00000000000a'::uuid, jsonb_build_array(jsonb_build_object('itemId', v_id, 'quantity', 4)));
    end $b$$q$),
  'ok:0',
  'K9: a charter-only member creates an item under their charter and opens its stock through open_item_stock (definer), in one call');

select is(
  pg_temp.att('authenticated', :u_sc, $q$select public.distribute_bundle('05590000-0000-4000-8000-000000000201'::uuid, 2, '05590000-0000-4000-8000-0000000000e1'::uuid, false)$q$)
  || ' / ' || pg_temp.att('authenticated', :u_sw, $q$select public.distribute_bundle('05590000-0000-4000-8000-000000000202'::uuid, 2, '05590000-0000-4000-8000-0000000000e1'::uuid, false)$q$)
  || ' / ' || pg_temp.att('authenticated', :u_mg, $q$select public.distribute_bundle('05590000-0000-4000-8000-000000000202'::uuid, 2, '05590000-0000-4000-8000-0000000000e1'::uuid, false)$q$),
  'ok:1 / ok:1 / ok:1',
  'K11: the kit hand-out (distribute_bundle, as the caller) draws parts under a charter for staff who work in it, for the whole-warehouse member and for a manager');

-- An update that names no column (so the select rule is not applied to the
-- rows it reads or to the new row): the shape only the ninth term of the
-- update rule can hold. The item with no warehouse is removed first, inside
-- the undone block, so every row it reaches has a warehouse.
create function pg_temp.bulk(p_as text, p_sub uuid, p_prep text, p_charter text) returns text language sql as $f$
  select pg_temp.att_after('delete from public.inventory_items where id = ''05590000-0000-4000-8000-000000000104''' || coalesce(';' || p_prep, ''), p_as, p_sub,
    format($q$update public.inventory_items set charter_id = %L where true$q$, p_charter))
$f$;
select is(
  pg_temp.bulk('authenticated', :u_sw, null, '05590000-0000-4000-8000-0000000000f2')
  || ' / ' || pg_temp.bulk('authenticated', :u_mg, null, '05590000-0000-4000-8000-0000000000f2')
  || ' / ' || pg_temp.bulk('service_role', null, null, '05590000-0000-4000-8000-0000000000f2'),
  'ok:5 / ok:5 / ok:5',
  'K10: an update that reads no column moves every item of the warehouse into a charter, for staff assigned to the whole warehouse, a manager and the service role');

-- ═══ PART R: refused ════════════════════════════════════════════════════════
select is(pg_temp.shapes('authenticated', :u_sn), 'E/E/E/E/E/E/0/0/0/0/0/0/0/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'R1: staff with no assignment at all save no chartered row and no row in a warehouse (the warehouse term, unchanged), and no item is readable, so updates change 0 rows; generic stock with no warehouse is not a charter question for the rule and is refused by the column (23502)');
select is(pg_temp.shapes('authenticated', :u_sx), 'E/E/E/E/E/E/0/0/0/0/0/0/0/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'R2: staff assigned to another warehouse of the organization save nothing in this one');
select is(pg_temp.shapes('authenticated', :u_vw), 'E/E/E/E/E/E/0/0/0/0/0/0/0/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'R3: a viewer holding items:create and items:update is refused (the warehouse term: a viewer holds no write)');
select is(pg_temp.shapes('authenticated', :u_dis), 'E/E/E/E/E/E/0/0/0/0/0/0/0/E',
  'R4: a disabled account saves nothing');
select is(pg_temp.shapes('authenticated', :u_exp), 'E/E/E/E/E/E/0/0/0/0/0/0/0/E',
  'R5: an expired Act-as owner seat saves nothing');
select is(pg_temp.shapes('authenticated', :u_bs), 'E/E/E/E/E/E/0/0/0/0/0/0/0/E',
  'R6: a member of another organization saves nothing in this one');
select is(pg_temp.shapes('authenticated', :u_non), 'E/E/E/E/E/E/0/0/0/0/0/0/0/E',
  'R7: a signed-in person who is a member of nothing saves nothing');
select is(pg_temp.shapes('anon', null), 'E/E/E/E/E/E/E/E/E/E/E/E/E/E',
  'R8: anon saves nothing');
select is(
  pg_temp.att('authenticated', :u_sc, $q$insert into public.inventory_items (organization_id, warehouse_id, charter_id, sku, name, quantity_on_hand, status, item_type)
      values ('05590000-0000-4000-8000-00000000000a', '05590000-0000-4000-8000-0000000000e1', '05590000-0000-4000-8000-0000000000f2', 'I559-X', 'X', 0, 'active', 'asset')$q$),
  'ERR:42501:new row violates row-level security policy for table "inventory_items"',
  'R9: the refusal of a charter the member does not work in is the rule''s own 42501, with no RETURNING involved');
select is(
  pg_temp.att('authenticated', :u_sc, $q$update public.inventory_items set charter_id = '05590000-0000-4000-8000-0000000000f2' where id = '05590000-0000-4000-8000-000000000102'$q$),
  'ERR:42501:new row violates row-level security policy for table "inventory_items"',
  'R10: so is the refusal of moving an item the member can read into a charter they do not work in');
select is(
  pg_temp.att('authenticated', :u_sw, $q$insert into public.inventory_items (organization_id, warehouse_id, charter_id, sku, name, quantity_on_hand, status, item_type)
      values ('05590000-0000-4000-8000-00000000000a', '05590000-0000-4000-8000-0000000000e3', '05590000-0000-4000-8000-0000000000f1', 'I559-X', 'X', 0, 'active', 'asset')$q$)
  || ' / ' || pg_temp.att('authenticated', :u_sw, $q$insert into public.inventory_items (organization_id, warehouse_id, charter_id, sku, name, quantity_on_hand, status, item_type)
      values ('05590000-0000-4000-8000-00000000000a', '05590000-0000-4000-8000-0000000000e1', '05590000-0000-4000-8000-0000000000f3', 'I559-X', 'X', 0, 'active', 'asset')$q$),
  'ERR:42501:That warehouse is not part of this organization. / ERR:42501:new row violates row-level security policy for table "inventory_items"',
  'R11: a row naming another organization''s warehouse or charter stays refused (the earlier terms are kept)');
select is(
  pg_temp.att('authenticated', :u_sc, $q$insert into public.inventory_items (organization_id, warehouse_id, charter_id, sku, name, quantity_on_hand, status, item_type)
      values ('05590000-0000-4000-8000-00000000000a', null, '05590000-0000-4000-8000-0000000000f1', 'I559-N', 'No warehouse cable', 0, 'active', 'asset')$q$)
  || ' / ' || pg_temp.att('authenticated', :u_sw, $q$insert into public.inventory_items (organization_id, warehouse_id, charter_id, sku, name, quantity_on_hand, status, item_type)
      values ('05590000-0000-4000-8000-00000000000a', null, '05590000-0000-4000-8000-0000000000f1', 'I559-N', 'No warehouse cable', 0, 'active', 'asset')$q$)
  || ' / ' || pg_temp.att('authenticated', :u_mg, $q$insert into public.inventory_items (organization_id, warehouse_id, charter_id, sku, name, quantity_on_hand, status, item_type)
      values ('05590000-0000-4000-8000-00000000000a', null, '05590000-0000-4000-8000-0000000000f1', 'I559-N', 'No warehouse cable', 0, 'active', 'asset')$q$),
  'ERR:42501:new row violates row-level security policy for table "inventory_items" / ERR:42501:new row violates row-level security policy for table "inventory_items" / ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'R12: a chartered row with no warehouse (the one nobody could read) cannot be made: the charter-only and whole-warehouse staff are refused by the rule, a manager by the column (23502)');

select is(
  pg_temp.bulk('authenticated', :u_sc, null, '05590000-0000-4000-8000-0000000000f2')
  || ' / ' || pg_temp.bulk('authenticated', :u_sc, null, '05590000-0000-4000-8000-0000000000f1')
  || ' / ' || pg_temp.bulk('authenticated', :u_sn, null, '05590000-0000-4000-8000-0000000000f1'),
  'ERR:42501:new row violates row-level security policy for table "inventory_items" / ok:5 / ok:0',
  'R13: an update that reads no column and sets another charter is refused to the charter-only member for the rows it reaches in a charter they do not work in (the whole statement fails); into their own charter it lands; with no assignment it reaches nothing');

-- ═══ PART F: the all-warehouses flag ════════════════════════════════════════
select is(pg_temp.shapes('authenticated', :u_sf), '1/1/1/1/1/E/1/1/1/1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'F1: a flagged member holds the flag''s whole-warehouse rows and so saves under every charter of the warehouse (as staff assigned to the whole warehouse)');
select is(pg_temp.shapes('authenticated', :u_sf0), 'E/E/E/E/E/E/0/0/0/0/0/0/0/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'F2: the flag with no assignment row at the warehouse saves nothing in it, chartered or generic (the warehouse term has never read the flag); generic stock with no warehouse passes the rule and is refused by the column (23502)');
select is(pg_temp.shapes('authenticated', :u_sfc), '1/E/1/E/1/E/1/E/E/1/1/0/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'F3: the flag with a row for one charter only is held to that charter (the rows decide, not the flag)');

-- ═══ PART S: reads are unchanged ════════════════════════════════════════════
create function pg_temp.visible(p_sub uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    perform set_config('role', 'authenticated', true);
    select coalesce(string_agg(sku, ',' order by sku), '-') into v from public.inventory_items where sku like 'I559-%';
    raise exception using errcode = 'XX559', message = 'undo';
  exception when sqlstate 'XX559' then
    null;
  end;
  return v;
end $$;
select is(pg_temp.visible(:u_sc), 'I559-C1,I559-G,I559-K1',
  'S1: a charter-only member reads their charter and generic stock (an item of another charter is not readable)');
select is(pg_temp.visible(:u_sw), 'I559-C1,I559-C2,I559-G,I559-K1,I559-K2',
  'S2: a whole-warehouse member reads every charter of it');
select is(pg_temp.visible(:u_mg), 'I559-C1,I559-C2,I559-G,I559-K1,I559-K2',
  'S3: a manager reads every item (every record has a warehouse)');

-- ═══ PART T: the rules, the helpers, triggers, grants, comments ═════════════
select is(pg_temp.pols(),
  $t$inventory_items_delete|d|true|authenticated|(( SELECT has_org_role(inventory_items.organization_id, 'admin'::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, 'items:delete'::text) AS has_permission))|-
inventory_items_insert|a|true|authenticated|-|((( SELECT has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, 'items:create'::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), warehouse_id, 'write'::text)) AND ( SELECT location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR user_can_access_inventory(( SELECT auth.uid() AS uid), warehouse_id, charter_id, 'write'::text)))
inventory_items_select|r|true|authenticated|(((warehouse_id IN ( SELECT rls_inv_read_full_warehouse_ids() AS rls_inv_read_full_warehouse_ids)) OR ((charter_id IS NULL) AND (warehouse_id IN ( SELECT rls_inv_read_assigned_warehouse_ids() AS rls_inv_read_assigned_warehouse_ids))) OR ((warehouse_id, charter_id) IN ( SELECT rls_inv_read_warehouse_charter_ids.warehouse_id,
    rls_inv_read_warehouse_charter_ids.charter_id
   FROM rls_inv_read_warehouse_charter_ids() rls_inv_read_warehouse_charter_ids(warehouse_id, charter_id)))) AND ((organization_id IN ( SELECT rls_cat_unrestricted_org_ids() AS rls_cat_unrestricted_org_ids)) OR ((organization_id, category_id) IN ( SELECT rls_cat_allowed_category_ids.organization_id,
    rls_cat_allowed_category_ids.category_id
   FROM rls_cat_allowed_category_ids() rls_cat_allowed_category_ids(organization_id, category_id)))))|-
inventory_items_update|w|true|authenticated|((( SELECT has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, 'items:update'::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), warehouse_id, 'write'::text)))|((( SELECT has_org_role(inventory_items.organization_id, 'staff'::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, 'items:update'::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), warehouse_id, 'write'::text)) AND ( SELECT location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT has_org_role(inventory_items.organization_id, 'manager'::text) AS has_org_role) OR user_can_access_inventory(( SELECT auth.uid() AS uid), warehouse_id, charter_id, 'write'::text)))$t$,
  'T1: the insert and update rules carry the ninth term in WITH CHECK, the update rule''s USING and the select rule are unchanged');
select is(
  (select string_agg(p.oid::regprocedure::text || '=' || md5(p.prosrc) || ':' || p.prosecdef::text || ':' || pg_get_userbyid(p.proowner) || ':' || p.proconfig::text, E'\n' order by p.oid::regprocedure::text)
     from pg_proc p
    where p.oid in ('public.has_org_role(uuid,text)'::regprocedure,'public.has_permission(uuid,text)'::regprocedure,'public.user_can_access_warehouse(uuid,uuid,text)'::regprocedure,'public.user_can_access_inventory(uuid,uuid,uuid,text)'::regprocedure,'public.location_in_org(uuid,uuid)'::regprocedure,'public.charter_in_org(uuid,uuid)'::regprocedure,'public.supplier_in_org(uuid,uuid)'::regprocedure,'public.product_group_in_org(uuid,uuid)'::regprocedure,'public.warehouse_in_org(uuid,uuid)'::regprocedure,'public.category_in_org(uuid,uuid)'::regprocedure,'public.tg_inventory_items_guard()'::regprocedure)),
  $t$category_in_org(uuid,uuid)=1c17782ea6605997adecfd33cac0d05a:true:postgres:{search_path=public}
charter_in_org(uuid,uuid)=f2ac9dee2f52aa361065e07494deb83e:true:postgres:{search_path=public}
has_org_role(uuid,text)=10422b29a6e15acd003d4f11ed28e90c:true:postgres:{search_path=public}
has_permission(uuid,text)=cc0accdad7e2fdf4f88aa82aa887e85f:true:postgres:{search_path=public}
location_in_org(uuid,uuid)=b39dcfeb29d7083d049882e18d6b2a8f:true:postgres:{search_path=public}
product_group_in_org(uuid,uuid)=50312ed897995c458d09bc8ca08888e3:true:postgres:{search_path=public}
supplier_in_org(uuid,uuid)=e94f196ff88c5b272b8c974ff861d62d:true:postgres:{search_path=public}
tg_inventory_items_guard()=0d9fb0f64e8e1c44dfd60eefbf8bdae3:false:postgres:{search_path=public}
user_can_access_inventory(uuid,uuid,uuid,text)=b265555a641983bf4a708eb7c4c0a75f:true:postgres:{search_path=public}
user_can_access_warehouse(uuid,uuid,text)=6b0d95acda0562cdf5d87ab8c1afad44:true:postgres:{search_path=public}
warehouse_in_org(uuid,uuid)=f2be5534bb6d64be28a9ee2dacc3d46d:true:postgres:{search_path=public}$t$,
  'T2: the functions the rules call are the bodies this migration was written against (md5, definer, owner, search_path)');
select is(
  (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
     from pg_trigger t where t.tgrelid = 'public.inventory_items'::regclass and not t.tgisinternal),
  'inventory_items_clear_stale_embedding:O,inventory_items_search_trigger:O,inventory_items_set_archived_at:O,inventory_items_set_updated_at:O,trg_inventory_auto_restock_restore:O,trg_inventory_clear_auto_archived:O,trg_inventory_clear_awaiting_first_receipt:O,trg_inventory_items_low_stock:O,trg_inventory_track_zero_since:O,trg_seed_initial_level:O,trg_zz_inventory_items_guard:O,trg_zz_inventory_items_no_delete_with_stock:O,trg_zz_inventory_items_order_visibility:O',
  'T3: the triggers of the table are unchanged');
select is(
  (select string_agg(r.role || '=' || has_table_privilege(r.role, 'public.inventory_items', 'select')::text || has_table_privilege(r.role, 'public.inventory_items', 'insert')::text
                     || has_table_privilege(r.role, 'public.inventory_items', 'update')::text || has_table_privilege(r.role, 'public.inventory_items', 'delete')::text, ' ' order by r.role)
     from (values ('anon'), ('authenticated'), ('service_role')) r(role)),
  'anon=truefalsefalsefalse authenticated=truetruetruefalse service_role=truetruetruetrue',
  'T4: the privileges of anon, authenticated and service_role on the table are unchanged');
select is(
  (select string_agg(pol.polname, ', ' order by pol.polname)
     from pg_policy pol join pg_description d on d.objoid = pol.oid and d.classoid = 'pg_policy'::regclass
    where pol.polrelid = 'public.inventory_items'::regclass and d.description like '%Item saves follow charters:%'),
  'inventory_items_insert, inventory_items_update',
  'T5: each of the two rules carries its comment');
select is(
  (select count(*)::text from pg_policy where polrelid = 'public.inventory_items'::regclass and polcmd in ('a', 'w')),
  '2',
  'T6: the table holds exactly one insert rule and one update rule (none added, none dropped)');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('$pre_item_charter$')::text || '/' || pg_temp.mig_count('$lock_item_charter$')::text || '/' || pg_temp.mig_count('$post_item_charter$')::text,
  '2/1/1',
  'P0: the CLI recorded the migration''s two preflight blocks, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre_item_charter$', null),
  '55000:item_charter_preflight:public.inventory_items(policies) drifted',
  'P1: run again after the migration, the preflight stops before changing anything (55000): the rules are no longer the ones it replaces');
select is(
  pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state()),
  'ok',
  'P2: on the rules before the migration the preflight passes (both blocks)');
select is(
  pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state() || $x$;
drop policy inventory_items_insert on public.inventory_items;
create policy inventory_items_insert on public.inventory_items for insert to authenticated with check (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state() || $x$;
create policy zz_probe on public.inventory_items for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state() || $x$;
drop policy inventory_items_select on public.inventory_items$x$),
  '55000:item_charter_preflight:public.inventory_items(policies) drifted / '
  '55000:item_charter_preflight:public.inventory_items(policies) drifted / '
  '55000:item_charter_preflight:public.inventory_items(policies) drifted',
  'P3: a changed expression, an extra rule, or a dropped select rule stops the preflight');
select is(
  pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state() || $x$;
create or replace function public.user_can_access_inventory(p_user_id uuid, p_warehouse_id uuid, p_charter_id uuid, p_op text default 'read') returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state() || $x$;alter function public.has_org_role(uuid, text) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state() || $x$;alter function public.category_in_org(uuid, uuid) set search_path = public, pg_temp$x$),
  '55000:item_charter_preflight:public.user_can_access_inventory(uuid,uuid,uuid,text) drifted / '
  '55000:item_charter_preflight:public.has_org_role(uuid,text) drifted / '
  '55000:item_charter_preflight:public.category_in_org(uuid,uuid) drifted',
  'P4: a changed body, security mode or search_path on a function the rules call stops the preflight');
select is(
  pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state() || $x$;alter table public.inventory_items force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state() || $x$;alter table public.inventory_items disable row level security$x$),
  '55000:item_charter_preflight:public.inventory_items(rls) drifted / 55000:item_charter_preflight:public.inventory_items(rls) drifted',
  'P5: forced or disabled row level security stops the preflight');
select is(
  pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state() || $x$;create trigger zz_probe before insert on public.inventory_items for each row execute function public.tg_inventory_items_guard()$x$)
  || ' / ' || pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state() || $x$;alter table public.inventory_items disable trigger inventory_items_set_updated_at$x$),
  '55000:item_charter_preflight:triggers drifted / 55000:item_charter_preflight:triggers drifted',
  'P6: an extra or a disabled trigger on the table stops the preflight');
select is(
  pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state() || $x$;revoke insert on public.inventory_items from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state() || $x$;grant delete on public.inventory_items to anon$x$),
  '55000:item_charter_preflight:privileges drifted / 55000:item_charter_preflight:privileges drifted',
  'P7: privileges other than the ones this migration expects stop the preflight');
select is(
  pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state() || $x$;revoke execute on function public.user_can_access_inventory(uuid, uuid, uuid, text) from authenticated$x$),
  '55000:item_charter_preflight:public.user_can_access_inventory(uuid,uuid,uuid,text) drifted',
  'P8: a function that the signed-in role may not execute stops the preflight (the rules run as the writer)');

select is(
  pg_temp.try_block('$pre_item_charter$', pg_temp.pre_state() || $x$;create or replace function public.tg_inventory_items_guard() returns trigger language plpgsql set search_path = public as $f$ begin return new; end $f$$x$),
  '55000:item_charter_preflight:public.tg_inventory_items_guard() drifted',
  'P9: a changed body of the guard trigger''s function (the one 0538 left, not restated here) stops the preflight');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public']) || ' / ' || pg_temp.locks_after(pg_temp.mig('$lock_item_charter$'), array['public']),
  'none / public.inventory_items=AccessExclusiveLock',
  'A1: the lock prelude takes ACCESS EXCLUSIVE on the table and on no other public table');
select is(
  pg_temp.try_block('$post_item_charter$', null),
  'ok',
  'A2: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('$post_item_charter$', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post_item_charter$', $$grant delete on public.inventory_items to anon$$)
  || ' / ' || pg_temp.try_block('$post_item_charter$', $$comment on policy inventory_items_update on public.inventory_items is null$$)
  || ' / ' || pg_temp.try_block('$post_item_charter$', $y$create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$y$)
  || ' / ' || pg_temp.try_block('$post_item_charter$', $$alter table public.inventory_items disable trigger inventory_items_set_updated_at$$),
  '55000:item_charter_postcheck:comments drifted, public.inventory_items(policies) drifted / '
  '55000:item_charter_postcheck:privileges drifted / '
  '55000:item_charter_postcheck:comments drifted / '
  '55000:item_charter_postcheck:public.has_permission(uuid,text) drifted / '
  '55000:item_charter_postcheck:triggers drifted',
  'A3: the post-check stops the file when a rule, a privilege, a comment, a function or a trigger is not as the migration intends');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after the migration.
select is(
  pg_temp.shapes_after(pg_temp.rules_with('true', pg_temp.ninth()), 'authenticated', :u_sc),
  '1/E/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint/1/E/E/1/1/0/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'X1: a mutant without the ninth term in the insert rule lets the charter-only member insert under another charter without RETURNING, and a chartered row with no warehouse that the rule then lets through to the column (shape 4 lands; shape 6 meets 23502): the term is what refuses');
select is(
  pg_temp.att_after(pg_temp.rules_with(pg_temp.ninth(), 'true') || $d$;delete from public.inventory_items where id = '05590000-0000-4000-8000-000000000104'$d$, 'authenticated', :u_sc,
    $q$update public.inventory_items set charter_id = '05590000-0000-4000-8000-0000000000f2' where true$q$),
  'ok:5',
  'X2: a mutant without the ninth term in the update rule lets the charter-only member''s column-free update move items into another charter (R13 is what proves the update term)');
select is(
  pg_temp.shapes_after(pg_temp.rules_with(
    $n$( inventory_items.charter_id is null or public.user_can_access_inventory(auth.uid(), inventory_items.warehouse_id, inventory_items.charter_id, 'write') )$n$,
    $n$( inventory_items.charter_id is null or public.user_can_access_inventory(auth.uid(), inventory_items.warehouse_id, inventory_items.charter_id, 'write') )$n$),
    'authenticated', :u_mg),
  '1/1/1/1/1/E/1/1/1/1/1/1/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'X3: a mutant without the manager term refuses a manager''s chartered row with no warehouse (shape 6) by the rule, where the real rule lets it through to the column (23502): the term is what holds managers free');
select is(
  pg_temp.shapes_after(pg_temp.rules_with(
    $n$( inventory_items.charter_id is null or ( select public.has_org_role(inventory_items.organization_id, 'manager') )
         or public.user_can_access_warehouse(auth.uid(), inventory_items.warehouse_id, 'write') )$n$,
    pg_temp.ninth()),
    'authenticated', :u_sc),
  '1/E/1/1/1/E/1/E/E/1/1/0/1/ERR:23502:null value in column "warehouse_id" of relation "inventory_items" violates not-null constraint',
  'X4: a mutant that asks only the warehouse (not the charter) of the insert rule lets the charter-only member insert under another charter without RETURNING (shape 4): the charter term is what refuses');
select is(
  pg_temp.att_after(pg_temp.rules_with(pg_temp.ninth(), 'true', pg_temp.ninth()) || $d$;delete from public.inventory_items where id = '05590000-0000-4000-8000-000000000104'$d$, 'authenticated', :u_sc,
    $q$update public.inventory_items set charter_id = '05590000-0000-4000-8000-0000000000f2' where true$q$),
  'ok:3',
  'X5: a mutant that puts the term in the update rule''s USING instead of WITH CHECK lets the column-free update through for the rows it still reaches (3 of 5): the new row is what must be checked');
select is(
  pg_temp.shapes_after(pg_temp.rules_with(
    $n$( ( select public.has_org_role(inventory_items.organization_id, 'manager') )
         or public.user_can_access_inventory(auth.uid(), inventory_items.warehouse_id, inventory_items.charter_id, 'write') )$n$,
    pg_temp.ninth()), 'authenticated', :u_sc),
  '1/E/1/E/1/E/1/E/E/1/1/0/1/E',
  'X6: a mutant without the generic-stock arm refuses generic stock with no warehouse (shape 14): the arm is what keeps generic stock free');
select is(
  pg_temp.att_after(pg_temp.pre_state() || $x$;
alter policy inventory_items_insert on public.inventory_items
  with check (true)$x$,
    'authenticated', :u_sc, $q$insert into public.inventory_items (organization_id, warehouse_id, charter_id, sku, name, quantity_on_hand, status, item_type)
      values ('05590000-0000-4000-8000-00000000000a', '05590000-0000-4000-8000-0000000000e1', '05590000-0000-4000-8000-0000000000f2', 'I559-X', 'X', 0, 'active', 'asset')$q$),
  'ok:1',
  'X7: replacing the whole check of the old rule lands the foreign-charter insert (so the refusals above come from the rule text and nothing else)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.inventory_items where organization_id in (:orgA, :orgB))
  || '/' || (select count(*)::text from public.inventory_items where name like 'Renamed%')
  || '/' || (select count(*)::text from public.inventory_items where sku like 'I559-NEW' or sku like 'I559-DUP%' or sku like 'I559-OPEN' or sku = 'I559-X'),
  '5/0/0',
  'Z1: the undone attempts changed no row');

select * from finish();
rollback;
