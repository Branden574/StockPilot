-- supabase/tests/0541_admin_writes_follow_permission.test.sql
-- Proves migration 0541 (admin write rules follow the app's permission checks).
--
-- Each write on organization_invites, user_warehouse_assignments,
-- procedure_categories, export_presets and organization_modules asks the
-- database for the permission the app asks (members:invite,
-- organization:update, items:export; maintenance_requests:configure for the
-- maintenance settings), on top of the role the rule already asked. The
-- owner, and an owner-level Act-as seat, hold every permission by role.
-- Members below admin write none of these tables, with or without the
-- permission: the role floor stays. Reads and every grant are unchanged.
--
-- PART K  (K1-K11)    Kept working: every default role and the service role
--                    on every table of the slice, and the paths that run as
--                    the table's owner or in SECURITY DEFINER code.
-- PART R  (R1-R12)   Refused: an admin without the permission (per person and
--                    per role), the role floor for members below admin, a
--                    disabled account, an expired Act-as seat, another
--                    organization, a non-member, anon; the module guard's
--                    sentences.
-- PART S  (S1)       Reads are unchanged.
-- PART T  (T1-T10)   The rules as the catalog deparses them, the bystander
--                    rules, the function's posture, the triggers, the
--                    grants, the comments.
-- PART P  (P0-P12)   The migration's own preflight, replayed from the
--                    statements the CLI recorded.
-- PART A  (A1-A3)    The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X12)   Mutation controls (every mutant is built in an undone
--                    block).
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att, which switches role and claims inside a subtransaction
-- that is always undone, so pgTAP's own statements never run as an API role.
-- Namespace 61610000. Run via `supabase test db` after `supabase db reset`.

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
  if pg_temp.at0639('organization_members', 'organization_members_delete', 'cf184702c2bb3899bd2f1654aee9b710') then alter policy organization_members_delete on public.organization_members using (((user_id = auth.uid()) OR (( SELECT public.has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT public.has_permission(organization_members.organization_id, 'members:remove'::text) AS has_permission)))); end if;
  if pg_temp.at0639('purchase_orders', 'purchase_orders_insert', '632d5f9047977fc2c7ec926e848293d1') then alter policy purchase_orders_insert on public.purchase_orders with check (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND ( SELECT public.location_in_org(purchase_orders.destination_location_id, purchase_orders.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(purchase_orders.charter_id, purchase_orders.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(purchase_orders.supplier_id, purchase_orders.organization_id) AS supplier_in_org) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))); end if;
  if pg_temp.at0639('purchase_orders', 'purchase_orders_update', '70db9f804592dd9925f99de496f0fa6c') then alter policy purchase_orders_update on public.purchase_orders using (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))) with check (((( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR ( SELECT public.has_permission(purchase_orders.organization_id, 'purchase_orders:manage'::text) AS has_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('purchase_orders:read'::text) AS rls_orgs_with_permission)) AND ( SELECT public.location_in_org(purchase_orders.destination_location_id, purchase_orders.organization_id) AS location_in_org) AND ( SELECT public.charter_in_org(purchase_orders.charter_id, purchase_orders.organization_id) AS charter_in_org) AND ( SELECT public.supplier_in_org(purchase_orders.supplier_id, purchase_orders.organization_id) AS supplier_in_org) AND (( SELECT public.has_org_role(purchase_orders.organization_id, 'manager'::text) AS has_org_role) OR (destination_location_id IS NULL) OR (EXISTS ( SELECT 1 FROM public.locations l WHERE ((l.id = purchase_orders.destination_location_id) AND ((l.warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), l.warehouse_id, 'write'::text)))))))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_orgmates', '730f6d189e4eef7fde84f84e7af684a7') then alter policy user_profiles_select_orgmates on public.user_profiles using ((EXISTS ( SELECT 1 FROM (public.organization_members me JOIN public.organization_members them ON ((them.organization_id = me.organization_id))) WHERE ((me.user_id = auth.uid()) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id))))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_self', 'fced6467551fd197302c0fbf7098b298') then alter policy user_profiles_select_self on public.user_profiles using ((id = auth.uid())); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_update_self', '7e8f0ccaf39b6f8f4b693541ab982da6') then alter policy user_profiles_update_self on public.user_profiles using ((id = auth.uid())) with check ((id = auth.uid())); end if;
  if pg_temp.at0639('user_warehouse_assignments', 'uwa_select_own', '77c2a4ef442e93891b23291189f8450e') then alter policy uwa_select_own on public.user_warehouse_assignments using (((user_id = auth.uid()) OR ( SELECT public.has_org_role(user_warehouse_assignments.organization_id, 'admin'::text) AS has_org_role))); end if;
  if pg_temp.at0639('warehouse_charters', 'wc_select', '288612b71183755605108bbb0e7cf2c2') then alter policy wc_select on public.warehouse_charters using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = warehouse_charters.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('warehouses', 'warehouses_select', '20d05de01b363d6099bab963f4c0ba02') then alter policy warehouses_select on public.warehouses using ((( SELECT public.is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT public.has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), id, 'read'::text)))); end if;
end $$;
select plan(70);
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.charters',
  'public.export_presets',
  'public.organization_invites',
  'public.organization_members',
  'public.organization_modules',
  'public.procedure_categories',
  'public.user_warehouse_assignments',
  'public.warehouse_charters',
  'public.warehouses'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA  '\'61610000-0000-4000-8000-00000000000a\''
\set orgB  '\'61610000-0000-4000-8000-00000000000b\''
\set orgC  '\'61610000-0000-4000-8000-00000000000c\''
\set orgD  '\'61610000-0000-4000-8000-00000000000d\''
\set u_own '\'61610000-0000-4000-8000-0000000000a1\''
\set u_a1  '\'61610000-0000-4000-8000-0000000000a2\''
\set u_a2  '\'61610000-0000-4000-8000-0000000000a3\''
\set u_a5  '\'61610000-0000-4000-8000-0000000000a4\''
\set u_a6  '\'61610000-0000-4000-8000-0000000000a5\''
\set u_a7  '\'61610000-0000-4000-8000-0000000000a6\''
\set u_a8  '\'61610000-0000-4000-8000-0000000000a7\''
\set u_mg  '\'61610000-0000-4000-8000-0000000000a8\''
\set u_m0  '\'61610000-0000-4000-8000-0000000000a9\''
\set u_sg  '\'61610000-0000-4000-8000-0000000000aa\''
\set u_vw  '\'61610000-0000-4000-8000-0000000000ab\''
\set u_dis '\'61610000-0000-4000-8000-0000000000ac\''
\set u_exp '\'61610000-0000-4000-8000-0000000000ad\''
\set u_liv '\'61610000-0000-4000-8000-0000000000ae\''
\set u_ab  '\'61610000-0000-4000-8000-0000000000af\''
\set u_bo  '\'61610000-0000-4000-8000-0000000000b1\''
\set u_a3  '\'61610000-0000-4000-8000-0000000000b2\''
\set u_a4  '\'61610000-0000-4000-8000-0000000000b3\''
\set u_s0  '\'61610000-0000-4000-8000-0000000000b4\''
\set u_cad '\'61610000-0000-4000-8000-0000000000c1\''
\set u_od  '\'61610000-0000-4000-8000-0000000000d1\''
\set u_non '\'61610000-0000-4000-8000-0000000000d2\''
\set whA   '\'61610000-0000-4000-8000-0000000000e1\''
\set whB   '\'61610000-0000-4000-8000-0000000000e2\''
\set ivA   '\'61610000-0000-4000-8000-0000000000f1\''
\set ivB   '\'61610000-0000-4000-8000-0000000000f2\''
\set pcA1  '\'61610000-0000-4000-8000-0000000000f3\''
\set pcA2  '\'61610000-0000-4000-8000-0000000000f4\''
\set pcB1  '\'61610000-0000-4000-8000-0000000000f5\''
\set pcB2  '\'61610000-0000-4000-8000-0000000000f6\''
\set prM   '\'61610000-0000-4000-8000-0000000000f7\''
\set prA   '\'61610000-0000-4000-8000-0000000000f8\''
\set prB   '\'61610000-0000-4000-8000-0000000000f9\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || substr(u::text, 35) || '@s61.invalid', '{}'::jsonb
  from unnest(array[:u_own, :u_a1, :u_a2, :u_a5, :u_a6, :u_a7, :u_a8, :u_mg, :u_m0, :u_sg, :u_vw, :u_dis, :u_exp, :u_liv,
                    :u_ab, :u_bo, :u_a3, :u_a4, :u_s0, :u_cad, :u_od, :u_non]::uuid[]) u;
-- Organizations A and B include every module (no plan term in the way); C is
-- on the free plan (the portal's plan term is judged there).
insert into public.organizations (id, name, slug, plan, access_tier, all_modules_comp) values
  (:orgA, 'S61 Org A', 's61-org-a', 'free', null, true), (:orgB, 'S61 Org B', 's61-org-b', 'free', null, true),
  (:orgC, 'S61 Org C', 's61-org-c', 'free', null, false), (:orgD, 'S61 Org D', 's61-org-d', 'free', null, false);
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()),   (:orgA, :u_a1, 'admin', now()),   (:orgA, :u_a2, 'admin', now()),
  (:orgA, :u_a5, 'admin', now()),    (:orgA, :u_a6, 'admin', now()),   (:orgA, :u_a7, 'admin', now()),
  (:orgA, :u_a8, 'admin', now()),    (:orgA, :u_mg, 'manager', now()), (:orgA, :u_m0, 'manager', now()),
  (:orgA, :u_sg, 'staff', now()),    (:orgA, :u_vw, 'viewer', now()),  (:orgA, :u_dis, 'admin', now()),
  (:orgA, :u_ab, 'admin', now()),
  (:orgB, :u_bo, 'owner', now()),    (:orgB, :u_a3, 'admin', now()),   (:orgB, :u_a4, 'admin', now()),
  (:orgB, :u_s0, 'staff', now()),    (:orgB, :u_ab, 'admin', now()),
  (:orgC, :u_cad, 'admin', now()),   (:orgD, :u_od, 'owner', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :u_liv, 'owner', now(), now() + interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :u_dis;
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :u_a2,  'members:invite', false), (:orgA, :u_a2, 'organization:update', false), (:orgA, :u_a2, 'items:export', false),
  (:orgA, :u_a5,  'maintenance_requests:configure', true),   -- an admin granted the maintenance key
  (:orgA, :u_a6,  'organization:update', false),             -- one key revoked each
  (:orgA, :u_a7,  'members:invite', false),
  (:orgA, :u_a8,  'items:export', false),
  (:orgA, :u_mg,  'members:invite', true), (:orgA, :u_mg, 'organization:update', true),
  (:orgA, :u_mg,  'maintenance_requests:configure', true),   -- a manager granted the keys: the role floor refuses
  (:orgA, :u_own, 'members:invite', false), (:orgA, :u_own, 'organization:update', false), -- stray rows on the owner
  (:orgB, :u_a4,  'members:invite', true), (:orgB, :u_a4, 'organization:update', true), (:orgB, :u_a4, 'items:export', true);
insert into public.role_permission_overrides (organization_id, role, permission, granted) values
  (:orgB, 'admin', 'members:invite', false), (:orgB, 'admin', 'organization:update', false),
  (:orgB, 'admin', 'items:export', false);   -- admins of B revoked role-wide
insert into public.warehouses (id, organization_id, name, code) values
  (:whA, :orgA, 'S61 Depot A', 'S61WA'), (:whB, :orgB, 'S61 Depot B', 'S61WB');
insert into public.organization_invites (id, organization_id, email, role, token, expires_at, invited_by) values
  (:ivA, :orgA, 'inv-a@s61.invalid', 'staff', 's61-token-a', now() + interval '3 days', :u_a1),
  (:ivB, :orgB, 'inv-b@s61.invalid', 'staff', 's61-token-b', now() + interval '3 days', :u_bo);
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, charter_id) values
  (:orgA, :u_sg, :whA, null), (:orgB, :u_s0, :whB, null)
on conflict do nothing;
insert into public.procedure_categories (id, organization_id, name) values
  (:pcA1, :orgA, 'S61 Cat A1'), (:pcA2, :orgA, 'S61 Cat A2'), (:pcB1, :orgB, 'S61 Cat B1'), (:pcB2, :orgB, 'S61 Cat B2');
insert into public.export_presets (id, organization_id, name, config, created_by) values
  (:prM, :orgA, 'S61 Preset M', '{"fieldKeys":[]}'::jsonb, :u_mg), (:prA, :orgA, 'S61 Preset A', '{"fieldKeys":[]}'::jsonb, :u_a1),
  (:prB, :orgB, 'S61 Preset B', '{"fieldKeys":[]}'::jsonb, :u_bo);
-- Module rows: written as the test superuser. 'returns' has no row on purpose
-- (the first write of a module row); maintenance_requests carries settings.
delete from public.organization_modules where organization_id in (:orgA, :orgB, :orgC, :orgD);
insert into public.organization_modules (organization_id, module_id, enabled, tier, settings)
select o, m.module_id, m.enabled, m.tier, m.settings
  from unnest(array[:orgA, :orgB]::uuid[]) o,
       (values ('inventory', true, 'core', '{"autoArchiveOnZeroStock":{"enabled":false}}'::jsonb),
               ('purchase_orders', true, 'optional', '{}'::jsonb),
               ('planning', false, 'optional', '{}'::jsonb),
               ('maintenance_requests', true, 'optional', '{"notifyAudience":"admins"}'::jsonb),
               ('b2b_portal', true, 'optional', '{"pricingMode":"priced"}'::jsonb)) m(module_id, enabled, tier, settings);
insert into public.organization_modules (organization_id, module_id, enabled, tier, settings) values
  (:orgC, 'b2b_portal', true, 'optional', '{"pricingMode":"priced"}'::jsonb),
  (:orgD, 'inventory', true, 'core', '{}'::jsonb);

create temp table fx (org uuid, iv uuid, wh uuid, pc1 uuid, pc2 uuid, pr1 uuid, pr2 uuid, usr uuid, usr2 uuid);
insert into fx values
  (:orgA, :ivA, :whA, :pcA1, :pcA2, :prM, :prA, :u_sg, :u_vw),
  (:orgB, :ivB, :whB, :pcB1, :pcB2, :prB, :prB, :u_s0, :u_a3);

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
    raise exception using errcode = 'XX61A', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XX61A' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- One result in short form: the rows written, or E for a refusal (42501).
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return v;
end $$;

-- p_prep as the current role, then one attempt, ALWAYS undone.
create function pg_temp.att_after(p_prep text, p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    v := pg_temp.att(p_as, p_sub, p_sql);
    raise exception using errcode = 'XX61A', message = 'undo';
  exception when others then
    if sqlstate <> 'XX61A' then v := 'PREPERR:' || sqlerrm; end if;
  end;
  return v;
end $$;

-- The write shapes of each table, joined with '/'.
-- Invites: insert, delete.
create function pg_temp.inv(p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare f fx%rowtype;
begin
  select * into f from fx where org = p_org;
  return pg_temp.sh(p_as, p_sub, format($q$insert into public.organization_invites (organization_id, email, role, token, expires_at, invited_by)
      values (%L, 'new@s61.invalid', 'staff', 's61-token-new', now() + interval '3 days', %L) returning id$q$, f.org, coalesce(p_sub, '61610000-0000-4000-8000-0000000000a1'::uuid)))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.organization_invites where id = %L$q$, f.iv));
end $$;
-- Warehouse access: insert, update, delete.
create function pg_temp.uwa(p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare f fx%rowtype;
begin
  select * into f from fx where org = p_org;
  return pg_temp.sh(p_as, p_sub, format($q$insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, charter_id)
      values (%L, %L, %L, null) returning id$q$, f.org, f.usr2, f.wh))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.user_warehouse_assignments set is_primary = false where organization_id = %L and user_id = %L$q$, f.org, f.usr))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.user_warehouse_assignments where organization_id = %L and user_id = %L$q$, f.org, f.usr));
end $$;
-- Procedure categories: insert, update, delete.
create function pg_temp.pc(p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare f fx%rowtype;
begin
  select * into f from fx where org = p_org;
  return pg_temp.sh(p_as, p_sub, format($q$insert into public.procedure_categories (organization_id, name) values (%L, 'S61 Cat New') returning id$q$, f.org))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.procedure_categories set name = 'Renamed' where id = %L$q$, f.pc1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.procedure_categories where id = %L$q$, f.pc2));
end $$;
-- Export presets: delete one made by a manager, delete one made by an admin.
create function pg_temp.pr(p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare f fx%rowtype;
begin
  select * into f from fx where org = p_org;
  return pg_temp.sh(p_as, p_sub, format($q$delete from public.export_presets where id = %L$q$, f.pr1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.export_presets where id = %L$q$, f.pr2));
end $$;
-- Module rows, fourteen shapes:
--  1 enable planning (update)            2 disable purchase_orders (update)
--  3 change a tier (update)              4 upsert of an existing row, switch columns
--  5 upsert of a missing row, switch columns   6 insert of a disabled row (missing)
--  7 delete planning                     8 inventory settings   9 purchase_orders settings
-- 10 b2b_portal settings (at plan)      11 maintenance settings update
-- 12 maintenance settings insert (row missing first)   13 maintenance row delete
-- 14 maintenance row switched off (no settings change)
create function pg_temp.mod_one(p_as text, p_sub uuid, p_org uuid, p_n int) returns text language plpgsql as $$
begin
  return case p_n
    when 1 then pg_temp.sh(p_as, p_sub, format($q$update public.organization_modules set enabled = true where organization_id = %L and module_id = 'planning'$q$, p_org))
    when 2 then pg_temp.sh(p_as, p_sub, format($q$update public.organization_modules set enabled = false where organization_id = %L and module_id = 'purchase_orders'$q$, p_org))
    when 3 then pg_temp.sh(p_as, p_sub, format($q$update public.organization_modules set tier = 'premium' where organization_id = %L and module_id = 'purchase_orders'$q$, p_org))
    when 4 then pg_temp.sh(p_as, p_sub, format($q$insert into public.organization_modules (organization_id, module_id, enabled, tier, enabled_at, enabled_by)
        values (%L, 'planning', true, 'optional', now(), %L)
        on conflict (organization_id, module_id) do update set enabled = excluded.enabled, tier = excluded.tier,
          enabled_at = excluded.enabled_at, enabled_by = excluded.enabled_by$q$, p_org, p_sub))
    when 5 then pg_temp.sh(p_as, p_sub, format($q$insert into public.organization_modules (organization_id, module_id, enabled, tier, enabled_at, enabled_by)
        values (%L, 'returns', true, 'optional', now(), %L)
        on conflict (organization_id, module_id) do update set enabled = excluded.enabled, tier = excluded.tier,
          enabled_at = excluded.enabled_at, enabled_by = excluded.enabled_by$q$, p_org, p_sub))
    when 6 then pg_temp.sh(p_as, p_sub, format($q$insert into public.organization_modules (organization_id, module_id, enabled, tier) values (%L, 'returns', false, 'optional')$q$, p_org))
    when 7 then pg_temp.sh(p_as, p_sub, format($q$delete from public.organization_modules where organization_id = %L and module_id = 'planning'$q$, p_org))
    when 8 then pg_temp.sh(p_as, p_sub, format($q$update public.organization_modules set settings = '{"autoArchiveOnZeroStock":{"enabled":true}}'::jsonb where organization_id = %L and module_id = 'inventory'$q$, p_org))
    when 9 then pg_temp.sh(p_as, p_sub, format($q$update public.organization_modules set settings = '{"autoReorder":{"enabled":true}}'::jsonb where organization_id = %L and module_id = 'purchase_orders'$q$, p_org))
    when 10 then pg_temp.sh(p_as, p_sub, format($q$update public.organization_modules set settings = '{"pricingMode":"no_charge"}'::jsonb where organization_id = %L and module_id = 'b2b_portal'$q$, p_org))
    when 11 then pg_temp.sh(p_as, p_sub, format($q$update public.organization_modules set settings = '{"notifyAudience":"everyone"}'::jsonb where organization_id = %L and module_id = 'maintenance_requests'$q$, p_org))
    when 12 then pg_temp.att_after(format($q$delete from public.organization_modules where organization_id = %L and module_id = 'maintenance_requests'$q$, p_org), p_as, p_sub,
        format($q$insert into public.organization_modules (organization_id, module_id, enabled, tier, settings) values (%L, 'maintenance_requests', false, 'optional', '{"notifyAudience":"everyone"}'::jsonb)$q$, p_org))
    when 13 then pg_temp.sh(p_as, p_sub, format($q$delete from public.organization_modules where organization_id = %L and module_id = 'maintenance_requests'$q$, p_org))
    when 14 then pg_temp.sh(p_as, p_sub, format($q$update public.organization_modules set enabled = false where organization_id = %L and module_id = 'maintenance_requests'$q$, p_org))
  end;
end $$;
-- att_after answers 'ok:<n>' or 'ERR:...' (not the short form): bring it to the short form.
create function pg_temp.short(p_v text) returns text language sql as $$
  select case when p_v like 'ok:%' then substr(p_v, 4) when p_v like 'ERR:42501:%' then 'E' else p_v end
$$;
create function pg_temp.mods(p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare v text := ''; n int;
begin
  for n in 1..14 loop
    v := v || case when n > 1 then '/' else '' end || pg_temp.short(pg_temp.mod_one(p_as, p_sub, p_org, n));
  end loop;
  return v;
end $$;
-- The same, after p_prep ran, ALWAYS undone (the mutants).
create function pg_temp.after(p_prep text, p_fn text, p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    execute format('select pg_temp.%s(%L, %L, %L)', p_fn, p_as, p_sub, p_org) into v;
    raise exception using errcode = 'XX61A', message = 'undo';
  exception when others then
    if sqlstate <> 'XX61A' then v := 'PREPERR:' || sqlerrm; end if;
  end;
  return v;
end $$;

-- The rules of the tables as the catalog deparses them (search_path pinned in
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
    raise exception using errcode = 'XX61A', message = 'undo';
  exception when sqlstate 'XX61A' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration (by name, so a renumbering
-- does not touch this file) that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'admin_writes_follow_permission' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'admin_writes_follow_permission' and position(p_tag in st) > 0
$$;

-- Re-pinned by 0562: the replay starts without the five recording triggers 0562 added to organization_members and user_warehouse_assignments (the census below is as this migration saw it).
-- Re-pinned by 0566: the replays below pin the membership rules and triggers as 0541 saw them, so the two rules, the function and the trigger 0566 adds are put back first (rolled back with the file).
-- Re-pinned by 0624: the invite read rule asks members:invite from there on; the replays below pin it as 0541 saw it, so the earlier rule is put back first (rolled back with the file), and the reads and the rule text are as 0624 leaves them.
create function pg_temp.m66_undo() returns text language sql as $f$
  select $p$
drop trigger if exists trg_zz_organization_members_permission_guard on public.organization_members;
drop function if exists public._guard_organization_member_permissions();
drop policy if exists organization_members_update on public.organization_members;
create policy organization_members_update on public.organization_members for update to authenticated
  using (( select public.has_org_role(organization_members.organization_id, 'admin') ))
  with check (( select public.has_org_role(organization_members.organization_id, 'admin') ));
drop policy if exists organization_members_delete on public.organization_members;
create policy organization_members_delete on public.organization_members for delete to authenticated
  using (organization_members.user_id = auth.uid() or ( select public.has_org_role(organization_members.organization_id, 'admin') ));
drop policy if exists organization_invites_select on public.organization_invites;
create policy organization_invites_select on public.organization_invites for select to authenticated
  using (( select public.has_org_role(organization_invites.organization_id, 'admin') ))
$p$
$f$;
-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.back0639();
    execute 'drop trigger if exists trg_zz_record_member_removed on public.organization_members; drop trigger if exists trg_zz_record_member_flags_changed on public.organization_members; drop trigger if exists trg_zz_record_assignments_added on public.user_warehouse_assignments; drop trigger if exists trg_zz_record_assignments_changed on public.user_warehouse_assignments; drop trigger if exists trg_zz_record_assignments_removed on public.user_warehouse_assignments';
    execute pg_temp.m66_undo();
    perform pg_temp.s6p_gate_off();
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XX61A', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX61A' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected)', 'g') m), v_msg);
end $$;

-- The table locks this backend holds after p_sql, ALWAYS undone.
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
    raise exception using errcode = 'XX61A', message = 'undo';
  exception when sqlstate 'XX61A' then
    null;
  end;
  return v;
end $$;

-- The rules, the function and the triggers before this migration, restated in
-- an undone block (the rules of 0140, 0204, 0338 and 0500).
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
drop trigger if exists trg_zz_organization_modules_guard_ins on public.organization_modules;
drop trigger if exists trg_zz_organization_modules_guard_upd_del on public.organization_modules;
drop function if exists public._guard_organization_module_writes();
drop policy if exists organization_invites_insert on public.organization_invites;
create policy organization_invites_insert on public.organization_invites for insert to authenticated
  with check (
    ( select public.has_org_role(organization_invites.organization_id, 'admin') )
    and ( select public.warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) )
    and ( select public.charter_in_org(organization_invites.charter_id, organization_invites.organization_id) )
    and not exists (select 1 from unnest(organization_invites.charter_ids) as c(id)
                     where not public.charter_in_org(c.id, organization_invites.organization_id)));
drop policy if exists organization_invites_delete on public.organization_invites;
create policy organization_invites_delete on public.organization_invites for delete to authenticated
  using (( select public.has_org_role(organization_invites.organization_id, 'admin') ));
drop policy if exists uwa_admin_insert on public.user_warehouse_assignments;
drop policy if exists uwa_admin_update on public.user_warehouse_assignments;
drop policy if exists uwa_admin_delete on public.user_warehouse_assignments;
create policy uwa_admin_write on public.user_warehouse_assignments for all to authenticated
  using (( select public.has_org_role(user_warehouse_assignments.organization_id, 'admin') ))
  with check (
    ( select public.has_org_role(user_warehouse_assignments.organization_id, 'admin') )
    and ( select public.warehouse_in_org(user_warehouse_assignments.warehouse_id, user_warehouse_assignments.organization_id) )
    and ( select public.charter_in_org(user_warehouse_assignments.charter_id, user_warehouse_assignments.organization_id) ));
drop policy if exists procedure_categories_insert on public.procedure_categories;
drop policy if exists procedure_categories_update on public.procedure_categories;
drop policy if exists procedure_categories_delete on public.procedure_categories;
create policy procedure_categories_write on public.procedure_categories for all to authenticated
  using (( select public.has_org_role(procedure_categories.organization_id, 'admin') ))
  with check (( select public.has_org_role(procedure_categories.organization_id, 'admin') ));
drop policy if exists export_presets_delete on public.export_presets;
create policy export_presets_delete on public.export_presets for delete to authenticated
  using (( select public.is_org_member(export_presets.organization_id) )
    and (export_presets.created_by = ( select auth.uid() ) or ( select public.has_org_role(export_presets.organization_id, 'admin') )))
$p$
$f$;

-- One principal's results on every table of the slice, ' | ' apart:
-- invites (insert/delete) | warehouse access (insert/update/delete)
-- | procedure categories (insert/update/delete) | presets (manager's/admin's)
-- | the fourteen module shapes.
create function pg_temp.everything(p_as text, p_sub uuid, p_org uuid) returns text language sql as $$
  select pg_temp.inv(p_as, p_sub, p_org) || ' | ' || pg_temp.uwa(p_as, p_sub, p_org) || ' | ' || pg_temp.pc(p_as, p_sub, p_org)
         || ' | ' || pg_temp.pr(p_as, p_sub, p_org) || ' | ' || pg_temp.mods(p_as, p_sub, p_org)
$$;
create function pg_temp.mods_all()  returns text language sql as $$ select '1/1/1/1/1/1/1/1/1/1/1/1/1/1' $$;
create function pg_temp.mods_adm()  returns text language sql as $$ select '1/1/1/1/1/1/1/1/1/1/E/E/E/1' $$;
create function pg_temp.mods_rev()  returns text language sql as $$ select 'E/E/E/E/E/1/E/1/1/1/E/E/E/E' $$;
create function pg_temp.mods_none() returns text language sql as $$ select '0/0/0/E/E/E/0/0/0/0/0/E/0/0' $$;

-- ═══ PART K: kept working ═══════════════════════════════════════════════════
select is(pg_temp.everything('authenticated', :u_own, :orgA),
  '1/1 | 1/1/1 | 1/1/1 | 1/1 | ' || pg_temp.mods_all(),
  'K1: the owner (with stray override rows of granted=false) lands every write shape on every table, the maintenance settings included');
select is(pg_temp.everything('authenticated', :u_a1, :orgA),
  '1/1 | 1/1/1 | 1/1/1 | 1/1 | ' || pg_temp.mods_adm(),
  'K2: an admin holding the default permissions lands every write shape (an admin deletes a preset another member made), module switches and the settings of every module but maintenance requests included; the maintenance settings are refused (the key is not an admin default)');
select is(pg_temp.everything('authenticated', :u_a4, :orgB),
  '1/1 | 1/1/1 | 1/1/1 | 1/1 | ' || pg_temp.mods_adm(),
  'K3: an admin under a role-wide revoke but granted the permissions for the person lands the same shapes (the person wins)');
select is(pg_temp.everything('authenticated', :u_liv, :orgA),
  '1/1 | 1/1/1 | 1/1/1 | 1/1 | ' || pg_temp.mods_all(),
  'K4: a live Act-as owner seat lands every write shape');
select is(pg_temp.everything('service_role', null, :orgA),
  '1/1 | 1/1/1 | 1/1/1 | 1/1 | ' || pg_temp.mods_all(),
  'K5: the service role lands every write shape (invite acceptance, seeding and the crons write as it)');
select is(pg_temp.everything('authenticated', :u_a5, :orgA),
  '1/1 | 1/1/1 | 1/1/1 | 1/1 | ' || pg_temp.mods_all(),
  'K6: an admin granted maintenance_requests:configure for the person writes the maintenance settings too');
select is(pg_temp.everything('authenticated', :u_ab, :orgA) || ' // ' || pg_temp.everything('authenticated', :u_bo, :orgB),
  '1/1 | 1/1/1 | 1/1/1 | 1/1 | ' || pg_temp.mods_adm() || ' // 1/1 | 1/1/1 | 1/1/1 | 1/1 | ' || pg_temp.mods_all(),
  'K7: an admin of two organizations keeps the default permissions in the first (the second one revoked them role-wide), and the owner of the second one writes everything there');
-- Manager: items:export by default, so the creator deletes their own preset (kept).
select is(pg_temp.pr('authenticated', :u_mg, :orgA) || ' / ' || pg_temp.pr('authenticated', :u_m0, :orgA),
  '1/0 / 0/0',
  'K8: a manager deletes the preset they made (items:export is a manager default) and no other, and a manager who made none deletes none');
-- Paths that run as the table's owner or in SECURITY DEFINER code.
create function public.zz_s61_definer_write(p_org uuid) returns void language sql security definer set search_path = public as $$
  update public.organization_modules set enabled = false where organization_id = p_org and module_id = 'purchase_orders';
  update public.organization_modules set settings = '{"notifyAudience":"nobody"}'::jsonb where organization_id = p_org and module_id = 'maintenance_requests';
  delete from public.organization_modules where organization_id = p_org and module_id = 'planning';
$$;
grant execute on function public.zz_s61_definer_write(uuid) to authenticated;
select is(
  pg_temp.att('authenticated', :u_a2, format($q$select public.zz_s61_definer_write(%L)$q$, :orgA)),
  'ok:1',
  'K9: code that runs as the table''s owner (SECURITY DEFINER) switches and deletes module rows and changes the maintenance settings for any caller: the rules key on the role the statement runs as');
select is(
  pg_temp.att('authenticated', :u_a1, format($q$insert into public.warehouses (organization_id, name, code) values (%L, 'S61 Depot New', 'S61WN')$q$, :orgA)),
  'ok:1',
  'K10: an admin adding a warehouse still works (the trigger that grants all-warehouse access writes as the table owner)');
select is(
  pg_temp.att('authenticated', :u_a1, format($q$select public.apply_industry_pack(%L, 'charter_school', '[{"module_id":"planning","tier":"optional"},{"module_id":"returns","tier":"optional"}]'::jsonb, '{}'::jsonb)$q$, :orgA))
  || ' / ' || pg_temp.att('authenticated', :u_own, format($q$select public.apply_industry_pack(%L, 'charter_school', '[{"module_id":"planning","tier":"optional"},{"module_id":"returns","tier":"optional"}]'::jsonb, '{}'::jsonb)$q$, :orgA)),
  'ok:1 / ok:1',
  'K11: the industry template, which writes module rows as the caller (existing row and missing row), applies for an admin who holds the permissions and for the owner');

-- ═══ PART R: refused ════════════════════════════════════════════════════════
select is(pg_temp.everything('authenticated', :u_a2, :orgA),
  'E/0 | E/0/0 | E/0/0 | 0/0 | ' || pg_temp.mods_rev(),
  'R1: an admin without members:invite, organization:update and items:export (revoked for the person) writes none of the invites, warehouse access, procedure categories or presets, and no module switch or maintenance setting; the settings of the other modules stay writable');
select is(pg_temp.everything('authenticated', :u_a3, :orgB),
  'E/0 | E/0/0 | E/0/0 | 0/0 | ' || pg_temp.mods_rev(),
  'R2: the same when the admin role was revoked the three permissions role-wide');
select is(pg_temp.everything('authenticated', :u_a6, :orgA),
  '1/1 | 1/1/1 | E/0/0 | 1/1 | ' || pg_temp.mods_rev(),
  'R3: an admin without organization:update only is refused procedure categories and module switches, and writes invites, warehouse access and presets');
select is(pg_temp.everything('authenticated', :u_a7, :orgA),
  'E/0 | E/0/0 | 1/1/1 | 1/1 | ' || pg_temp.mods_adm(),
  'R4: an admin without members:invite only is refused invites and warehouse access, and writes the rest');
select is(pg_temp.everything('authenticated', :u_a8, :orgA),
  '1/1 | 1/1/1 | 1/1/1 | 0/0 | ' || pg_temp.mods_adm(),
  'R5: an admin without items:export only is refused preset deletes, and writes the rest');
select is(pg_temp.everything('authenticated', :u_mg, :orgA),
  'E/0 | E/0/0 | E/0/0 | 1/0 | ' || pg_temp.mods_none(),
  'R6: a manager granted members:invite, organization:update and maintenance_requests:configure is still refused every admin write (the role floor stays); the preset they made goes with items:export');
select is(
  pg_temp.everything('authenticated', :u_m0, :orgA) || ' // ' || pg_temp.everything('authenticated', :u_sg, :orgA) || ' // ' || pg_temp.everything('authenticated', :u_vw, :orgA),
  'E/0 | E/0/0 | E/0/0 | 0/0 | ' || pg_temp.mods_none() || ' // E/0 | E/0/0 | E/0/0 | 0/0 | ' || pg_temp.mods_none() || ' // E/0 | E/0/0 | E/0/0 | 0/0 | ' || pg_temp.mods_none(),
  'R7: a manager, a staff member and a viewer write none of them');
select is(
  pg_temp.everything('authenticated', :u_dis, :orgA) || ' // ' || pg_temp.everything('authenticated', :u_exp, :orgA),
  'E/0 | E/0/0 | E/0/0 | 0/0 | ' || pg_temp.mods_none() || ' // E/0 | E/0/0 | E/0/0 | 0/0 | ' || pg_temp.mods_none(),
  'R8: a disabled admin and an expired Act-as seat write none of them');
select is(
  pg_temp.everything('authenticated', :u_cad, :orgA) || ' // ' || pg_temp.everything('authenticated', :u_non, :orgA) || ' // ' || pg_temp.everything('anon', null, :orgA),
  'E/0 | E/0/0 | E/0/0 | 0/0 | ' || pg_temp.mods_none() || ' // E/0 | E/0/0 | E/0/0 | 0/0 | ' || pg_temp.mods_none() || ' // E/0 | E/0/0 | E/0/0 | 0/0 | ' || pg_temp.mods_none(),
  'R9: an admin of another organization, a non-member and anon write none of them');
select is(
  pg_temp.att('authenticated', :u_a2, format($q$update public.organization_modules set enabled = true where organization_id = %L and module_id = 'planning'$q$, :orgA))
  || ' / ' || pg_temp.att('authenticated', :u_a2, format($q$insert into public.organization_modules (organization_id, module_id, enabled, tier) values (%L, 'returns', true, 'optional') on conflict (organization_id, module_id) do update set enabled = excluded.enabled$q$, :orgA))
  || ' / ' || pg_temp.att('authenticated', :u_a2, format($q$delete from public.organization_modules where organization_id = %L and module_id = 'planning'$q$, :orgA)),
  'ERR:42501:Your account is not allowed to turn modules on or off. / ERR:42501:Your account is not allowed to turn modules on or off. / ERR:42501:Your account is not allowed to turn modules on or off.',
  'R10: a module switch without organization:update is refused with one plain sentence, on the update path, on the insert path of an upsert and on a delete');
select is(
  pg_temp.att('authenticated', :u_a1, format($q$update public.organization_modules set settings = '{"x":1}'::jsonb where organization_id = %L and module_id = 'maintenance_requests'$q$, :orgA))
  || ' / ' || pg_temp.att_after(format($q$delete from public.organization_modules where organization_id = %L and module_id = 'maintenance_requests'$q$, :orgA), 'authenticated', :u_a1,
       format($q$insert into public.organization_modules (organization_id, module_id, enabled, tier, settings) values (%L, 'maintenance_requests', false, 'optional', '{"x":1}'::jsonb)$q$, :orgA))
  || ' / ' || pg_temp.att('authenticated', :u_a1, format($q$delete from public.organization_modules where organization_id = %L and module_id = 'maintenance_requests'$q$, :orgA)),
  'ERR:42501:Your account is not allowed to change maintenance request settings. / ERR:42501:Your account is not allowed to change maintenance request settings. / ERR:42501:Your account is not allowed to change maintenance request settings.',
  'R11: a change to the maintenance settings without maintenance_requests:configure is refused with one plain sentence, on update, insert and delete (every default admin included)');
select is(
  pg_temp.att('authenticated', :u_ab, format($q$update public.organization_modules set organization_id = %L where organization_id = %L and module_id = 'planning'$q$, :orgB, :orgA))
  || ' / ' || pg_temp.att('authenticated', :u_ab, format($q$update public.organization_modules set module_id = 'returns' where organization_id = %L and module_id = 'planning'$q$, :orgA)),
  'ERR:42501:A module row cannot move to another organization or module. / ERR:42501:A module row cannot move to another organization or module.',
  'R12: a module row cannot be moved to another organization or another module, even by an admin of both organizations');
select is(
  pg_temp.att('authenticated', :u_a2, format($q$select public.apply_industry_pack(%L, 'charter_school', '[{"module_id":"planning","tier":"optional"}]'::jsonb, '{}'::jsonb)$q$, :orgA))
  || ' / ' || pg_temp.att('authenticated', :u_a2, format($q$select public.apply_industry_pack(%L, 'charter_school', '[{"module_id":"returns","tier":"optional"}]'::jsonb, '{}'::jsonb)$q$, :orgA))
  || ' / ' || pg_temp.att('authenticated', :u_a6, format($q$select public.apply_industry_pack(%L, 'charter_school', '[{"module_id":"planning","tier":"optional"}]'::jsonb, '{}'::jsonb)$q$, :orgA)),
  'ERR:42501:Your account is not allowed to turn modules on or off. / ERR:42501:Your account is not allowed to turn modules on or off. / ERR:42501:Your account is not allowed to turn modules on or off.',
  'R13: the industry template is refused for an admin without organization:update, for a module with a row and for one without, and changes nothing');
select is(
  pg_temp.att('authenticated', :u_cad, format($q$update public.organization_modules set settings = '{"pricingMode":"no_charge"}'::jsonb where organization_id = %L and module_id = 'b2b_portal'$q$, :orgC)),
  'ERR:42501:new row violates row-level security policy for table "organization_modules"',
  'R14: a module that is on below its plan still refuses a settings-only update with the plan rule''s own answer (the rule it had before this migration)');
select is(
  pg_temp.att('authenticated', :u_a2, format($q$insert into public.organization_invites (organization_id, email, role, token, expires_at, invited_by) values (%L, 'x@s61.invalid', 'staff', 's61-t', now() + interval '3 days', %L)$q$, :orgA, :u_a2)),
  'ERR:42501:new row violates row-level security policy for table "organization_invites"',
  'R15: an invite insert without members:invite is refused by the rule');

-- ═══ PART S: reads ══════════════════════════════════════════════════════════
create function pg_temp.reads(p_as text, p_sub uuid, p_org uuid) returns text language sql as $$
  select pg_temp.sh(p_as, p_sub, format($q$select 1 from public.organization_invites where organization_id = %L$q$, p_org))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$select 1 from public.user_warehouse_assignments where organization_id = %L$q$, p_org))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$select 1 from public.procedure_categories where organization_id = %L$q$, p_org))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$select 1 from public.export_presets where organization_id = %L$q$, p_org))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$select 1 from public.organization_modules where organization_id = %L$q$, p_org))
$$;
select is(
  pg_temp.reads('authenticated', :u_a1, :orgA) || ' ' || pg_temp.reads('authenticated', :u_a2, :orgA) || ' ' || pg_temp.reads('authenticated', :u_a6, :orgA)
  || ' ' || pg_temp.reads('authenticated', :u_a4, :orgB) || ' ' || pg_temp.reads('authenticated', :u_a3, :orgB),
  '1/1/2/2/5 0/1/2/2/5 1/1/2/2/5 1/1/2/1/5 0/1/2/1/5',
  'S1: an admin without the permissions reads every row an admin with them reads, on all five tables (invitations: an admin reads them only with members:invite, 0624)');
select is(
  pg_temp.reads('authenticated', :u_sg, :orgA) || ' ' || pg_temp.reads('authenticated', :u_mg, :orgA),
  '0/1/2/2/5 0/0/2/2/5',
  'S2: members below admin read as before (no invites, their own access rows, categories, presets and module rows of the organization)');


-- ═══ PART T: the rules, the function, the triggers, the grants, the comments ═
select is(pg_temp.pols('public.organization_invites'), $t$organization_invites_delete|d|true|authenticated|(( SELECT has_org_role(organization_invites.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, 'members:invite'::text) AS has_permission))|-
organization_invites_insert|a|true|authenticated|-|(( SELECT has_org_role(organization_invites.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, 'members:invite'::text) AS has_permission) AND ( SELECT warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(organization_invites.charter_id, organization_invites.organization_id) AS charter_in_org) AND (NOT (EXISTS ( SELECT 1
   FROM unnest(organization_invites.charter_ids) c(id)
  WHERE (NOT charter_in_org(c.id, organization_invites.organization_id))))))
organization_invites_select|r|true|authenticated|(( SELECT has_org_role(organization_invites.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, 'members:invite'::text) AS has_permission))|-
organization_invites_update|w|true|authenticated|(( SELECT has_org_role(organization_invites.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, 'members:invite'::text) AS has_permission) AND (accepted_at IS NULL) AND (revoked_at IS NULL))|(( SELECT has_org_role(organization_invites.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, 'members:invite'::text) AS has_permission) AND (accepted_at IS NULL) AND (revoked_at IS NULL) AND ( SELECT warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(organization_invites.charter_id, organization_invites.organization_id) AS charter_in_org) AND (NOT (EXISTS ( SELECT 1
   FROM unnest(organization_invites.charter_ids) c(id)
  WHERE (NOT charter_in_org(c.id, organization_invites.organization_id))))))$t$,
  'T1: organization_invites holds select, update (0514, unchanged), and the insert and delete rules as restated: admin and members:invite in front of the warehouse, charter and charter-list terms');
select is(pg_temp.pols('public.user_warehouse_assignments'), $t$uwa_admin_delete|d|true|authenticated|(( SELECT has_org_role(user_warehouse_assignments.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(user_warehouse_assignments.organization_id, 'members:invite'::text) AS has_permission))|-
uwa_admin_insert|a|true|authenticated|-|(( SELECT has_org_role(user_warehouse_assignments.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(user_warehouse_assignments.organization_id, 'members:invite'::text) AS has_permission) AND ( SELECT warehouse_in_org(user_warehouse_assignments.warehouse_id, user_warehouse_assignments.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(user_warehouse_assignments.charter_id, user_warehouse_assignments.organization_id) AS charter_in_org))
uwa_admin_update|w|true|authenticated|(( SELECT has_org_role(user_warehouse_assignments.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(user_warehouse_assignments.organization_id, 'members:invite'::text) AS has_permission))|(( SELECT has_org_role(user_warehouse_assignments.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(user_warehouse_assignments.organization_id, 'members:invite'::text) AS has_permission) AND ( SELECT warehouse_in_org(user_warehouse_assignments.warehouse_id, user_warehouse_assignments.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(user_warehouse_assignments.charter_id, user_warehouse_assignments.organization_id) AS charter_in_org))
uwa_select_own|r|true|authenticated|((user_id = ( SELECT auth.uid() AS uid)) OR ( SELECT has_org_role(user_warehouse_assignments.organization_id, 'admin'::text) AS has_org_role))|-$t$,
  'T2: user_warehouse_assignments holds uwa_select_own (unchanged) and the three rules that replace uwa_admin_write, each admin and members:invite, with 0204''s warehouse and charter terms in the INSERT and UPDATE WITH CHECK');
select is(pg_temp.pols('public.procedure_categories'), $t$procedure_categories_delete|d|true|authenticated|(( SELECT has_org_role(procedure_categories.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(procedure_categories.organization_id, 'organization:update'::text) AS has_permission))|-
procedure_categories_insert|a|true|authenticated|-|(( SELECT has_org_role(procedure_categories.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(procedure_categories.organization_id, 'organization:update'::text) AS has_permission))
procedure_categories_select|r|true|authenticated|( SELECT is_org_member(procedure_categories.organization_id) AS is_org_member)|-
procedure_categories_update|w|true|authenticated|(( SELECT has_org_role(procedure_categories.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(procedure_categories.organization_id, 'organization:update'::text) AS has_permission))|(( SELECT has_org_role(procedure_categories.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(procedure_categories.organization_id, 'organization:update'::text) AS has_permission))$t$,
  'T3: procedure_categories holds its select rule (unchanged) and the three rules that replace procedure_categories_write, each admin and organization:update');
select is(pg_temp.pols('public.export_presets'), $t$export_presets_delete|d|true|authenticated|(( SELECT is_org_member(export_presets.organization_id) AS is_org_member) AND ( SELECT has_permission(export_presets.organization_id, 'items:export'::text) AS has_permission) AND ((created_by = ( SELECT auth.uid() AS uid)) OR ( SELECT has_org_role(export_presets.organization_id, 'admin'::text) AS has_org_role)))|-
export_presets_insert|a|true|authenticated|-|((created_by = ( SELECT auth.uid() AS uid)) AND ( SELECT has_permission(export_presets.organization_id, 'items:export'::text) AS has_permission))
export_presets_select|r|true|authenticated|( SELECT is_org_member(export_presets.organization_id) AS is_org_member)|-$t$,
  'T4: export_presets holds select and insert (unchanged) and the delete rule as restated: member, items:export, and the creator or an admin');
select is(pg_temp.pols('public.organization_modules'), $t$org_modules_admin_delete|d|true|authenticated|( SELECT has_org_role(organization_modules.organization_id, 'admin'::text) AS has_org_role)|-
org_modules_admin_insert|a|true|authenticated|-|(( SELECT has_org_role(organization_modules.organization_id, 'admin'::text) AS has_org_role) AND ((enabled = false) OR ( SELECT org_can_enable_module(organization_modules.organization_id, organization_modules.module_id) AS org_can_enable_module)))
org_modules_admin_update|w|true|authenticated|( SELECT has_org_role(organization_modules.organization_id, 'admin'::text) AS has_org_role)|(( SELECT has_org_role(organization_modules.organization_id, 'admin'::text) AS has_org_role) AND ((enabled = false) OR ( SELECT org_can_enable_module(organization_modules.organization_id, organization_modules.module_id) AS org_can_enable_module)))
org_modules_read|r|true|public|( SELECT is_org_member(organization_modules.organization_id) AS is_org_member)|-$t$,
  'T5: organization_modules holds exactly its four rules as 0140 and 0219 left them (the guard is a trigger, no rule is restated)');
select is(pg_temp.pols('public.warehouses') || E'\n#\n' || pg_temp.pols('public.charters') || E'\n#\n' || pg_temp.pols('public.warehouse_charters') || E'\n#\n' || pg_temp.pols('public.organization_members'),
  $t$warehouses_admin_write|*|true|authenticated|(( SELECT has_org_role(warehouses.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(warehouses.organization_id, 'organization:update'::text) AS has_permission))|(( SELECT has_org_role(warehouses.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(warehouses.organization_id, 'organization:update'::text) AS has_permission))
warehouses_select|r|true|authenticated|(( SELECT is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), id, 'read'::text)))|-$t$ || E'\n#\n' || $t$charters_admin_write|*|true|authenticated|(( SELECT has_org_role(charters.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(charters.organization_id, 'organization:update'::text) AS has_permission))|(( SELECT has_org_role(charters.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(charters.organization_id, 'organization:update'::text) AS has_permission))
charters_select|r|true|authenticated|( SELECT is_org_member(charters.organization_id) AS is_org_member)|-$t$ || E'\n#\n' || $t$wc_admin_write|*|true|authenticated|(EXISTS ( SELECT 1
   FROM charters c
  WHERE ((c.id = warehouse_charters.charter_id) AND ( SELECT has_org_role(c.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(c.organization_id, 'organization:update'::text) AS has_permission))))|((EXISTS ( SELECT 1
   FROM charters c
  WHERE ((c.id = warehouse_charters.charter_id) AND ( SELECT has_org_role(c.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(c.organization_id, 'organization:update'::text) AS has_permission)))) AND ( SELECT warehouse_in_org(warehouse_charters.warehouse_id, ( SELECT c.organization_id
           FROM charters c
          WHERE (c.id = warehouse_charters.charter_id))) AS warehouse_in_org) AND (organization_id = ( SELECT c.organization_id
   FROM charters c
  WHERE (c.id = warehouse_charters.charter_id))))
wc_select|r|true|public|(EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.user_id = ( SELECT auth.uid() AS uid)) AND (m.organization_id = warehouse_charters.organization_id) AND (m.accepted_at IS NOT NULL))))|-$t$ || E'\n#\n' || $t$organization_members_delete|d|true|authenticated|((user_id = ( SELECT auth.uid() AS uid)) OR (( SELECT has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT has_permission(organization_members.organization_id, 'members:remove'::text) AS has_permission)))|-
organization_members_insert|a|true|authenticated|-|( SELECT has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role)
organization_members_select|r|true|authenticated|( SELECT is_org_member(organization_members.organization_id) AS is_org_member)|-
organization_members_update|w|true|authenticated|(( SELECT has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND (( SELECT has_permission(organization_members.organization_id, 'members:update_role'::text) AS has_permission) OR ( SELECT has_permission(organization_members.organization_id, 'members:invite'::text) AS has_permission)))|(( SELECT has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND (( SELECT has_permission(organization_members.organization_id, 'members:update_role'::text) AS has_permission) OR ( SELECT has_permission(organization_members.organization_id, 'members:invite'::text) AS has_permission)))$t$,
  'T6: the rules of the file before this one (warehouses, charters, their links) and the membership rules are as they were');
select is(
  (select md5(p.prosrc) || ' ' || p.prosecdef::text || ' ' || coalesce(p.proconfig::text, '-') || ' ' || pg_get_userbyid(p.proowner) || ' '
          || has_function_privilege('anon', p.oid, 'execute')::text || has_function_privilege('authenticated', p.oid, 'execute')::text
          || has_function_privilege('service_role', p.oid, 'execute')::text || ' ' || coalesce(p.proacl::text, 'no acl')
     from pg_proc p where p.oid = to_regprocedure('public._guard_organization_module_writes()')),
  'd2f30449e520ada2b29589bfb0abfce5 false {"search_path=\"\""} postgres falsefalsefalse {postgres=X/postgres}',
  'T7: the guard function is the pinned body, SECURITY INVOKER, search_path empty, owned by postgres, and no API role may execute it');
select is(
  (select string_agg(t.tgname || ':' || t.tgenabled::text || ':' || t.tgtype::text || ':' || (t.tgqual is null)::text || ':' || t.tgfoid::regproc::text, ', ' order by t.tgname collate "C")
     from pg_trigger t where t.tgrelid = 'public.organization_modules'::regclass and not t.tgisinternal),
  'trg_zz_organization_modules_guard_ins:O:5:true:_guard_organization_module_writes, trg_zz_organization_modules_guard_upd_del:O:27:true:_guard_organization_module_writes, zzz_deleted_users_ins:O:7:false:tg_mark_deleted_users, zzz_deleted_users_upd:O:19:false:tg_mark_deleted_users',
  'T8: organization_modules holds the two guard triggers (AFTER INSERT; BEFORE UPDATE OR DELETE; per row) and 0393''s two triggers');
select is(
  (select (select max(t.tgname collate "C") from pg_trigger t where t.tgrelid = 'public.organization_modules'::regclass and not t.tgisinternal and (t.tgtype & 3) = 3 and (t.tgtype & 4) = 4)
          || ' ' || (select max(t.tgname collate "C") from pg_trigger t where t.tgrelid = 'public.organization_modules'::regclass and not t.tgisinternal and (t.tgtype & 3) = 3 and (t.tgtype & 16) = 16)
          || ' ' || (select max(t.tgname collate "C") from pg_trigger t where t.tgrelid = 'public.organization_invites'::regclass and not t.tgisinternal and (t.tgtype & 3) = 3 and (t.tgtype & 4) = 4)),
  'zzz_deleted_users_ins zzz_deleted_users_upd zzz_deleted_users_ins',
  'T9: 0393''s triggers are still the last BEFORE row triggers by name on organization_modules and organization_invites (account deletion strips its data last)');
select is(
  (select string_agg(r.role || '.' || c.t || '=' || has_table_privilege(r.role, 'public.' || c.t, 'select')::text || has_table_privilege(r.role, 'public.' || c.t, 'insert')::text
                     || has_table_privilege(r.role, 'public.' || c.t, 'update')::text || has_table_privilege(r.role, 'public.' || c.t, 'delete')::text, ' ' order by c.t, r.role)
     from (values ('anon'), ('authenticated'), ('service_role')) r(role),
          (values ('export_presets'), ('organization_invites'), ('organization_members'), ('organization_modules'), ('procedure_categories'), ('user_warehouse_assignments')) c(t)),
  'anon.export_presets=truetruefalsetrue authenticated.export_presets=truetruefalsetrue service_role.export_presets=truetruetruetrue '
  'anon.organization_invites=truetruetruetrue authenticated.organization_invites=truetruetruetrue service_role.organization_invites=truetruetruetrue '
  'anon.organization_members=truefalsetruetrue authenticated.organization_members=truefalsetruetrue service_role.organization_members=truetruetruetrue '
  'anon.organization_modules=truetruetruetrue authenticated.organization_modules=truetruetruetrue service_role.organization_modules=truetruetruetrue '
  'anon.procedure_categories=truetruetruetrue authenticated.procedure_categories=truetruetruetrue service_role.procedure_categories=truetruetruetrue '
  'anon.user_warehouse_assignments=truetruetruetrue authenticated.user_warehouse_assignments=truetruetruetrue service_role.user_warehouse_assignments=truetruetruetrue',
  'T10: the select, insert, update and delete privileges of anon, authenticated and service_role on the six tables are unchanged (no grant in the file)');
select is(
  (select count(*)::text || ' ' || count(*) filter (where obj_description(pol.oid, 'pg_policy') like 'admin-writes:%')::text
     from pg_policy pol
    where pol.polname in ('organization_invites_insert', 'organization_invites_delete', 'uwa_admin_insert', 'uwa_admin_update', 'uwa_admin_delete',
                          'procedure_categories_insert', 'procedure_categories_update', 'procedure_categories_delete', 'export_presets_delete')),
  '9 9',
  'T11: each of the nine restated rules carries its comment');
select is(
  (select (obj_description(to_regprocedure('public._guard_organization_module_writes()'), 'pg_proc') is not null)::text || ' '
          || count(*) filter (where obj_description(t.oid, 'pg_trigger') is not null)::text
     from pg_trigger t where t.tgrelid = 'public.organization_modules'::regclass and t.tgname like 'trg\_zz\_organization\_modules\_guard\_%'),
  'true 2',
  'T12: the function and both triggers carry their comments');

-- Re-pinned by 0543: the replays below pin the plan check as 0529 left it (md5 9894689a4db8b2d29c5465bcf53b8a76); this file only keeps the two rules that call it, so the check is put back to that body for them (rolled back with the file).
create or replace function public.org_can_enable_module(org_id uuid, p_module text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    coalesce((select all_modules_comp from public.organizations where id = org_id), false)
    or (
      case public.org_effective_tier(org_id)
        when 'pro' then 1 when 'business' then 2 when 'enterprise' then 3 else 0
      end
    ) >= (
      case p_module
        when 'lot_serial' then 2
        when 'reports_advanced' then 2
        when 'ai_shelf_scan' then 2
        when 'sports' then 2
        when 'b2b_portal' then 2
        when 'api_access' then 3
        else 0
      end
    );
$$;
-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('$pre_s61$')::text || '/' || pg_temp.mig_count('$lock_s61$')::text || '/' || pg_temp.mig_count('$post_s61$')::text,
  '2/1/2',
  'P0: the CLI recorded the migration''s two preflight blocks, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre_s61$', null),
  '55000:s61_preflight:public._guard_organization_module_writes() exists, public.export_presets(policies) drifted, public.organization_invites(policies) drifted, public.procedure_categories(policies) drifted, public.user_warehouse_assignments(policies) drifted, triggers drifted',
  'P1: run again after the migration, the preflight stops before changing anything (55000): the four rule sets are no longer the ones it replaces, the triggers are there and the function exists');
select is(
  pg_temp.try_block('$pre_s61$', pg_temp.pre_state()),
  'ok',
  'P2: on the rules before the migration the preflight passes (both blocks)');
select is(
  pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;
drop policy export_presets_delete on public.export_presets;
create policy export_presets_delete on public.export_presets for delete to authenticated
  using (( select public.is_org_member(export_presets.organization_id) ))$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;
create policy zz_probe on public.procedure_categories for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;
drop policy org_modules_admin_delete on public.organization_modules;
create policy org_modules_admin_delete on public.organization_modules for delete to authenticated
  using (( select public.has_org_role(organization_modules.organization_id, 'admin') ) and ( select public.has_permission(organization_modules.organization_id, 'organization:update') ))$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;
drop policy organization_invites_update on public.organization_invites$x$),
  '55000:s61_preflight:public.export_presets(policies) drifted / 55000:s61_preflight:public.procedure_categories(policies) drifted / 55000:s61_preflight:public.organization_modules(policies) drifted / 55000:s61_preflight:public.organization_invites(policies) drifted',
  'P3: a changed expression, an extra rule, a changed or missing rule the file keeps: the preflight stops and names the table');
select is(
  pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;
create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;alter function public.charter_in_org(uuid, uuid) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;alter function public.module_enabled(uuid, text) set search_path = public$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;
create or replace function public.org_can_enable_module(org_id uuid, p_module text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;alter function public.tg_organization_invites_pin() security definer$x$),
  '55000:s61_preflight:public.has_permission(uuid,text) drifted / 55000:s61_preflight:public.charter_in_org(uuid,uuid) drifted / 55000:s61_preflight:public.module_enabled(uuid,text) drifted / 55000:s61_preflight:public.org_can_enable_module(uuid,text) drifted / 55000:s61_preflight:public.tg_organization_invites_pin() drifted',
  'P4: a changed body, security mode or search_path on a function the rules, the guard or the triggers rely on stops the preflight');
select is(
  pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'admin' and permission = 'members:invite'$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'admin' and permission = 'organization:update'$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'admin' and permission = 'items:export'$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'manager' and permission = 'items:export'$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('admin', 'maintenance_requests:configure')$x$),
  '55000:s61_preflight:role_default_permissions drifted / 55000:s61_preflight:role_default_permissions drifted / 55000:s61_preflight:role_default_permissions drifted / 55000:s61_preflight:role_default_permissions drifted / 55000:s61_preflight:role_default_permissions drifted',
  'P5: the preflight stops unless the admin role holds members:invite, organization:update and items:export by default, the manager role items:export, and no role maintenance_requests:configure (the guard against locking every admin out)');
select is(
  pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;alter table public.user_warehouse_assignments force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;alter table public.organization_modules disable row level security$x$),
  '55000:s61_preflight:public.user_warehouse_assignments(rls) drifted / 55000:s61_preflight:public.organization_modules(rls) drifted',
  'P6: forced or disabled row level security stops the preflight');
select is(
  pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;create trigger zz_probe before insert on public.export_presets for each row execute function public.tg_inventory_items_guard()$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;alter table public.organization_invites disable trigger trg_zz_organization_invites_pin$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;create trigger trg_zz_organization_modules_guard_ins after insert on public.organization_modules for each row execute function public.tg_mark_deleted_users()$x$),
  '55000:s61_preflight:triggers drifted / 55000:s61_preflight:triggers drifted / 55000:s61_preflight:triggers drifted',
  'P7: an extra or a disabled trigger on the tables, or a trigger already named like one of the new ones, stops the preflight');
select is(
  pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;revoke insert on public.organization_invites from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;grant insert on public.organization_members to authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;grant update on public.export_presets to anon$x$),
  '55000:s61_preflight:privileges drifted / 55000:s61_preflight:privileges drifted / 55000:s61_preflight:privileges drifted',
  'P8: select, insert, update and delete privileges other than the ones the migration expects stop the preflight');
select is(
  pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;
revoke truncate, references, trigger, maintain on table public.export_presets, public.organization_invites, public.organization_members,
  public.organization_modules, public.procedure_categories, public.user_warehouse_assignments from anon, authenticated$x$),
  'ok',
  'P8b: the TRUNCATE, REFERENCES, TRIGGER and MAINTAIN privileges are not read, so the queued clean-up of them may land before this migration');
select is(
  pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;revoke execute on function public.charter_in_org(uuid, uuid) from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;revoke execute on function public.org_can_enable_module(uuid, text) from authenticated$x$),
  '55000:s61_preflight:public.charter_in_org(uuid,uuid) drifted / 55000:s61_preflight:public.org_can_enable_module(uuid,text) drifted',
  'P9: a function that the signed-in role may not execute stops the preflight (the rules run as the writer)');
select is(
  pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;
create function public._guard_organization_module_writes() returns trigger language plpgsql as $f$ begin return new; end $f$$x$),
  '55000:s61_preflight:public._guard_organization_module_writes() exists',
  'P10: a function already named like the new one stops the preflight');
select is(
  pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;
drop policy organization_members_update on public.organization_members;
create policy organization_members_update on public.organization_members for update to authenticated
  using (( select public.has_org_role(organization_members.organization_id, 'admin') ) and ( select public.has_permission(organization_members.organization_id, 'members:update_role') ))
  with check (( select public.has_org_role(organization_members.organization_id, 'admin') ))$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;
create trigger zz_probe before delete on public.organization_members for each row execute function public.tg_inventory_items_guard()$x$),
  '55000:s61_preflight:public.organization_members(policies) drifted / 55000:s61_preflight:triggers drifted',
  'P11: a change to the membership rules or triggers is read here as a census and stops the preflight');
select is(
  pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;
drop policy warehouses_admin_write on public.warehouses;
create policy warehouses_admin_write on public.warehouses for all to authenticated
  using ((select public.has_org_role(warehouses.organization_id, 'admin'))) with check ((select public.has_org_role(warehouses.organization_id, 'admin')))$x$)
  || ' / ' || pg_temp.try_block('$pre_s61$', pg_temp.pre_state() || $x$;
drop policy wc_admin_write on public.warehouse_charters$x$),
  '55000:s61_preflight:public.warehouses(policies) drifted / 55000:s61_preflight:public.warehouse_charters(policies) drifted',
  'P12: on a database where the file before this one is not applied (its rules as they were, or a rule missing), the preflight stops');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public']) || ' / ' || pg_temp.locks_after(pg_temp.mig('$lock_s61$'), array['public']),
  'none / public.export_presets=AccessExclusiveLock, public.organization_invites=AccessExclusiveLock, public.organization_modules=ShareRowExclusiveLock, public.procedure_categories=AccessExclusiveLock, public.user_warehouse_assignments=AccessExclusiveLock',
  'A1: the lock prelude takes ACCESS EXCLUSIVE on the four tables whose rules are restated, SHARE ROW EXCLUSIVE on organization_modules, and no other public table (the two read tables are held ACCESS SHARE)');
select is(
  pg_temp.try_block('$post_s61$', null),
  'ok',
  'A2: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('$post_s61$', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post_s61$', $$grant update on public.export_presets to authenticated$$ )
  || ' / ' || pg_temp.try_block('$post_s61$', $$comment on policy uwa_admin_delete on public.user_warehouse_assignments is null$$)
  || ' / ' || pg_temp.try_block('$post_s61$', $y$create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$y$)
  || ' / ' || pg_temp.try_block('$post_s61$', $$alter table public.organization_modules disable trigger trg_zz_organization_modules_guard_ins$$)
  || ' / ' || pg_temp.try_block('$post_s61$', $$drop policy warehouses_admin_write on public.warehouses$$)
  || ' / ' || pg_temp.try_block('$post_s61$', $$grant execute on function public._guard_organization_module_writes() to authenticated$$)
  || ' / ' || pg_temp.try_block('$post_s61$', $$comment on function public._guard_organization_module_writes() is null$$),
  '55000:s61_postcheck:comments drifted, comments drifted, definition drifted, definition drifted, public._guard_organization_module_writes() drifted, public.export_presets(policies) drifted, public.organization_invites(policies) drifted, public.procedure_categories(policies) drifted, public.user_warehouse_assignments(policies) drifted, triggers drifted / 55000:s61_postcheck:privileges drifted / 55000:s61_postcheck:comments drifted / 55000:s61_postcheck:public.has_permission(uuid,text) drifted / 55000:s61_postcheck:definition drifted, triggers drifted / 55000:s61_postcheck:public.warehouses(policies) drifted / 55000:s61_postcheck:execute drifted / 55000:s61_postcheck:comments drifted',
  'A3: the post-check stops the file when a rule, a privilege, a comment, a helper, a trigger, a rule of the file before this one or the function''s EXECUTE is not as the migration intends');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after the migration.
select is(
  pg_temp.after($x$
drop policy if exists organization_invites_select on public.organization_invites;
create policy organization_invites_select on public.organization_invites for select to authenticated
  using (( select public.has_org_role(organization_invites.organization_id, 'admin') ));
drop policy if exists organization_invites_insert on public.organization_invites;
create policy organization_invites_insert on public.organization_invites for insert to authenticated
  with check (( select public.has_org_role(organization_invites.organization_id, 'admin') )
    and ( select public.warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) )
    and ( select public.charter_in_org(organization_invites.charter_id, organization_invites.organization_id) ))$x$,
    'inv', 'authenticated', :u_a2, :orgA),
  '1/0',
  'X1: a mutant without the permission term in the invite insert rule lets the admin without members:invite insert (the term is what refuses R1)');
select is(
  pg_temp.after($x$
drop policy if exists organization_invites_select on public.organization_invites;
create policy organization_invites_select on public.organization_invites for select to authenticated
  using (( select public.has_org_role(organization_invites.organization_id, 'admin') ));
drop policy if exists organization_invites_delete on public.organization_invites;
create policy organization_invites_delete on public.organization_invites for delete to authenticated
  using (( select public.has_org_role(organization_invites.organization_id, 'admin') ))$x$,
    'inv', 'authenticated', :u_a2, :orgA),
  'E/1',
  'X2: a mutant without the permission term in the invite delete rule lets that admin delete');
select is(
  pg_temp.after($x$
drop policy if exists uwa_admin_insert on public.user_warehouse_assignments;
create policy uwa_admin_insert on public.user_warehouse_assignments for insert to authenticated
  with check (( select public.has_org_role(user_warehouse_assignments.organization_id, 'admin') )
    and ( select public.warehouse_in_org(user_warehouse_assignments.warehouse_id, user_warehouse_assignments.organization_id) )
    and ( select public.charter_in_org(user_warehouse_assignments.charter_id, user_warehouse_assignments.organization_id) ))$x$,
    'uwa', 'authenticated', :u_a2, :orgA),
  '1/0/0',
  'X3: a mutant without the permission term in uwa_admin_insert lets that admin add warehouse access');
-- WITH CHECK alone: the person holds the permission in the row's organization
-- (A) and not in the one the row would move to (B, revoked role-wide).
select is(
  pg_temp.att('authenticated', :u_ab, format($q$update public.user_warehouse_assignments set organization_id = %L, warehouse_id = %L where organization_id = %L and user_id = %L$q$, :orgB, :whB, :orgA, :u_sg))
  || ' / ' ||
  pg_temp.att_after($x$
drop policy if exists uwa_admin_update on public.user_warehouse_assignments;
create policy uwa_admin_update on public.user_warehouse_assignments for update to authenticated
  using (( select public.has_org_role(user_warehouse_assignments.organization_id, 'admin') )
    and ( select public.has_permission(user_warehouse_assignments.organization_id, 'members:invite') ))
  with check (( select public.has_org_role(user_warehouse_assignments.organization_id, 'admin') )
    and ( select public.warehouse_in_org(user_warehouse_assignments.warehouse_id, user_warehouse_assignments.organization_id) )
    and ( select public.charter_in_org(user_warehouse_assignments.charter_id, user_warehouse_assignments.organization_id) ))$x$,
    'authenticated', :u_ab,
    format($q$update public.user_warehouse_assignments set organization_id = %L, warehouse_id = %L where organization_id = %L and user_id = %L$q$, :orgB, :whB, :orgA, :u_sg)),
  'ERR:42501:new row violates row-level security policy for table "user_warehouse_assignments" / ok:1',
  'X4: the WITH CHECK clause asks the permission in the organization the row moves to; a mutant without it lets the row move where the person does not hold it');
select is(
  pg_temp.after($x$
drop policy if exists procedure_categories_update on public.procedure_categories;
create policy procedure_categories_update on public.procedure_categories for update to authenticated
  using (( select public.has_org_role(procedure_categories.organization_id, 'admin') ))
  with check (( select public.has_org_role(procedure_categories.organization_id, 'admin') ))$x$,
    'pc', 'authenticated', :u_a2, :orgA),
  'E/1/0',
  'X5: a mutant without the permission term in procedure_categories_update lets the admin without organization:update rename');
select is(
  pg_temp.after($x$
drop policy if exists export_presets_delete on public.export_presets;
create policy export_presets_delete on public.export_presets for delete to authenticated
  using (( select public.is_org_member(export_presets.organization_id) )
    and (export_presets.created_by = ( select auth.uid() ) or ( select public.has_org_role(export_presets.organization_id, 'admin') )))$x$,
    'pr', 'authenticated', :u_a2, :orgA),
  '1/1',
  'X6: a mutant without items:export in the preset delete rule lets the admin without it delete any preset');
select is(
  pg_temp.after($x$
drop policy if exists procedure_categories_delete on public.procedure_categories;
create policy procedure_categories_delete on public.procedure_categories for delete to authenticated
  using (( select public.has_permission(procedure_categories.organization_id, 'organization:update') ))$x$,
    'pc', 'authenticated', :u_mg, :orgA),
  'E/0/1',
  'X7: a mutant without the role term lets a manager who holds the permission delete a category (the role floor is what refuses R6)');
select is(
  pg_temp.after($x$alter table public.organization_modules disable trigger trg_zz_organization_modules_guard_upd_del$x$,
    'mods', 'authenticated', :u_a2, :orgA),
  '1/1/1/1/E/1/1/1/1/1/1/E/1/1',
  'X8: with the update and delete trigger disabled the admin without organization:update switches modules and writes the maintenance settings (shapes 5 and 12 are inserts, held by the other trigger)');
select is(
  pg_temp.after($x$alter table public.organization_modules disable trigger trg_zz_organization_modules_guard_ins$x$,
    'mods', 'authenticated', :u_a2, :orgA),
  'E/E/E/E/1/1/E/1/1/1/E/1/E/E',
  'X9: with the insert trigger disabled the first write of an enabled row and of maintenance settings lands (the update path stays refused)');
select is(
  pg_temp.after($x$
drop policy if exists procedure_categories_insert on public.procedure_categories;
drop policy if exists procedure_categories_update on public.procedure_categories;
drop policy if exists procedure_categories_delete on public.procedure_categories;
create policy procedure_categories_write on public.procedure_categories for all to authenticated
  using (( select public.has_org_role(procedure_categories.organization_id, 'admin') ))
  with check (( select public.has_org_role(procedure_categories.organization_id, 'admin') ));
alter policy procedure_categories_write on public.procedure_categories
  with check (( select public.has_org_role(procedure_categories.organization_id, 'admin') ) and ( select public.has_permission(procedure_categories.organization_id, 'organization:update') ))$x$,
    'pc', 'authenticated', :u_a2, :orgA),
  'E/E/1',
  'X10: restating only WITH CHECK (an ALTER POLICY) leaves USING as it was, so the delete lands (each clause is restated whole)');
-- Function body mutants (the real function with one arm cut).
create function pg_temp.mut_fn(p_from text, p_to text) returns text language plpgsql as $$
declare v text := pg_get_functiondef('public._guard_organization_module_writes()'::regprocedure);
begin
  if position(p_from in v) = 0 then raise exception 'mutation target not found: %', p_from; end if;
  return replace(v, p_from, p_to);
end $$;
select is(
  pg_temp.after(pg_temp.mut_fn('maintenance_requests', 'zz_no_such_module'), 'mods', 'authenticated', :u_a1, :orgA),
  '1/1/1/1/1/1/1/1/1/1/1/1/1/1',
  'X11: a function without its maintenance arms lets every default admin write the maintenance settings (K2 and R11 hold only because of them)');
select is(
  pg_temp.att_after(format($q$delete from public.organization_modules where organization_id = %L and module_id = 'planning'; $q$, :orgB) || replace(replace(pg_get_functiondef('public._guard_organization_module_writes()'::regprocedure),
      'if new.organization_id is distinct from old.organization_id', 'if false and new.organization_id is distinct from old.organization_id'),
      'or new.module_id is distinct from old.module_id', 'or false'),
    'authenticated', :u_ab, format($q$update public.organization_modules set organization_id = %L where organization_id = %L and module_id = 'planning'$q$, :orgB, :orgA)),
  'ok:1',
  'X12: a function without the move rule lets an admin of two organizations move a module row between them');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.organization_invites where organization_id in (:orgA, :orgB))
  || '/' || (select count(*)::text from public.user_warehouse_assignments where organization_id in (:orgA, :orgB))
  || '/' || (select count(*)::text from public.procedure_categories where organization_id in (:orgA, :orgB))
  || '/' || (select count(*)::text from public.export_presets where organization_id in (:orgA, :orgB))
  || '/' || (select count(*)::text from public.organization_modules where organization_id in (:orgA, :orgB, :orgC, :orgD))
  || '/' || (select settings::text from public.organization_modules where organization_id = :orgA and module_id = 'maintenance_requests'),
  '2/2/4/3/12/{"notifyAudience": "admins"}',
  'Z1: the undone attempts changed no row');

select * from finish();
rollback;
