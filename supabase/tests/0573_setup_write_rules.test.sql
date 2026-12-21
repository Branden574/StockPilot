-- supabase/tests/0573_setup_write_rules.test.sql
-- Proves migration 0573 (setup write rules: bins, tags, procedures).
--
-- Bins are written by a member who holds locations:manage and may write the
-- bin's warehouse; the default bin is set by the same member (set_default_bin).
-- Tags, procedures, procedure videos and procedure comments are written by a
-- member who holds categories:manage; procedures, videos, comments and the
-- procedure-videos bucket also need the procedures module. Reads, every grant
-- and every trigger are unchanged.
--
-- PART K  (K1-K7)    Kept working: every default role that writes today (owner,
--                    admin, manager, a live Act-as seat, the service role), in
--                    their own organization, and every write shape of the app.
-- PART G  (G1-G8)    The permission decides: a revoke for the person or for
--                    the role stops the writes, a grant for the person or for
--                    the role gives them; each permission rules its own tables.
-- PART R  (R1-R8)    Refused: staff without the grant, a disabled account, an
--                    expired Act-as seat, another organization's manager, a
--                    non-member, anon, the organization whose procedures module
--                    is off.
-- PART C  (C1-C9)    Names of another organization (warehouse, procedure,
--                    bucket folder) are refused; a non-uuid folder is refused
--                    without an error; own and empty ones land.
-- PART H  (H1-H6)    set_default_bin: who may call it, what it does, grants.
-- PART S  (S1-S2)    Reads are unchanged.
-- PART T  (T1-T9)    The rules as the catalog deparses them, helpers, triggers,
--                    grants, comments, defaults.
-- PART P  (P0-P9)    The migration's own preflight, replayed from the statements
--                    the CLI recorded.
-- PART A  (A1-A3)    The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X18)   Mutation controls: each term is the one that refuses
--                    (every mutant is built in an undone block).
-- PART W  (W1-W8)   The new row must pass the rule too: moves between warehouses,
--                    organizations and bucket folders.
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att, which switches role and claims inside a subtransaction
-- that is always undone, so pgTAP's own statements never run as an API role.
-- Namespace c11d0000. Run via `supabase test db` after `supabase db reset`.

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
  if pg_temp.at0639('bins', 'bins_delete', '6fe4e713003fb75f66409edb6ac7a4d2') then alter policy bins_delete on public.bins using (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))); end if;
  if pg_temp.at0639('bins', 'bins_insert', 'f0438b82d6859d3a5cb9349987ed00a4') then alter policy bins_insert on public.bins with check (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.warehouse_in_org(bins.warehouse_id, bins.organization_id) AS warehouse_in_org) AND ( SELECT public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))); end if;
  if pg_temp.at0639('bins', 'bins_select', '775278cdde7684aa32149aad70440e80') then alter policy bins_select on public.bins using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = bins.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('bins', 'bins_update', 'fc49829687bd0f188e8fbc1094a2dfcb') then alter policy bins_update on public.bins using (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))) with check (((organization_id IN ( SELECT public.rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT public.warehouse_in_org(bins.warehouse_id, bins.organization_id) AS warehouse_in_org) AND ( SELECT public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))); end if;
  if pg_temp.at0639('organization_members', 'organization_members_delete', 'cf184702c2bb3899bd2f1654aee9b710') then alter policy organization_members_delete on public.organization_members using (((user_id = auth.uid()) OR (( SELECT public.has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT public.has_permission(organization_members.organization_id, 'members:remove'::text) AS has_permission)))); end if;
  if pg_temp.at0639('procedure_comments', 'procedure_comments_delete_own', 'dbd3f6992edcbedb7dc9ecb3e121e92d') then alter policy procedure_comments_delete_own on public.procedure_comments using ((( SELECT public.is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = auth.uid()) OR ( SELECT public.has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role)))); end if;
  if pg_temp.at0639('procedure_comments', 'procedure_comments_insert', '329a0339b73072e3fd5ed21f3ca2dc91') then alter policy procedure_comments_insert on public.procedure_comments with check ((( SELECT public.is_org_member(procedure_comments.organization_id) AS is_org_member) AND (author_id = auth.uid()) AND (organization_id IN ( SELECT public.rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT public.rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1 FROM public.procedures p WHERE ((p.id = procedure_comments.procedure_id) AND (p.organization_id = procedure_comments.organization_id)))))); end if;
  if pg_temp.at0639('procedure_comments', 'procedure_comments_update_own', '222251e34ffa8a69b4f69da80f2ec512') then alter policy procedure_comments_update_own on public.procedure_comments using ((( SELECT public.is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = auth.uid()) OR ( SELECT public.has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role)))) with check ((( SELECT public.is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = auth.uid()) OR ( SELECT public.has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role)))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_orgmates', '730f6d189e4eef7fde84f84e7af684a7') then alter policy user_profiles_select_orgmates on public.user_profiles using ((EXISTS ( SELECT 1 FROM (public.organization_members me JOIN public.organization_members them ON ((them.organization_id = me.organization_id))) WHERE ((me.user_id = auth.uid()) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id))))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_self', 'fced6467551fd197302c0fbf7098b298') then alter policy user_profiles_select_self on public.user_profiles using ((id = auth.uid())); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_update_self', '7e8f0ccaf39b6f8f4b693541ab982da6') then alter policy user_profiles_update_self on public.user_profiles using ((id = auth.uid())) with check ((id = auth.uid())); end if;
  if pg_temp.at0639('user_warehouse_assignments', 'uwa_select_own', '77c2a4ef442e93891b23291189f8450e') then alter policy uwa_select_own on public.user_warehouse_assignments using (((user_id = auth.uid()) OR ( SELECT public.has_org_role(user_warehouse_assignments.organization_id, 'admin'::text) AS has_org_role))); end if;
  if pg_temp.at0639('warehouses', 'warehouses_select', '20d05de01b363d6099bab963f4c0ba02') then alter policy warehouses_select on public.warehouses using ((( SELECT public.is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT public.has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), id, 'read'::text)))); end if;
end $$;
select plan(92);
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.bins',
  'public.procedure_comments',
  'public.procedure_videos',
  'public.procedures',
  'public.tags'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA  '\'c11d0000-0000-4000-8000-00000000000a\''
\set orgB  '\'c11d0000-0000-4000-8000-00000000000b\''
\set orgC  '\'c11d0000-0000-4000-8000-00000000000c\''
\set orgD  '\'c11d0000-0000-4000-8000-00000000000d\''
\set u_own '\'c11d0000-0000-4000-8000-0000000000a1\''
\set u_adm '\'c11d0000-0000-4000-8000-0000000000a2\''
\set u_m1  '\'c11d0000-0000-4000-8000-0000000000a3\''
\set u_m2  '\'c11d0000-0000-4000-8000-0000000000a4\''
\set u_s1  '\'c11d0000-0000-4000-8000-0000000000a5\''
\set u_s2  '\'c11d0000-0000-4000-8000-0000000000a6\''
\set u_s3  '\'c11d0000-0000-4000-8000-0000000000a7\''
\set u_v1  '\'c11d0000-0000-4000-8000-0000000000a8\''
\set u_dis '\'c11d0000-0000-4000-8000-0000000000a9\''
\set u_exp '\'c11d0000-0000-4000-8000-0000000000aa\''
\set u_liv '\'c11d0000-0000-4000-8000-0000000000ab\''
\set u_adr '\'c11d0000-0000-4000-8000-0000000000ac\''
\set u_ml  '\'c11d0000-0000-4000-8000-0000000000ad\''
\set u_mk  '\'c11d0000-0000-4000-8000-0000000000ae\''
\set u_sl  '\'c11d0000-0000-4000-8000-0000000000af\''
\set u_sk  '\'c11d0000-0000-4000-8000-0000000000b0\''
\set u_mb  '\'c11d0000-0000-4000-8000-0000000000b1\''
\set u_mc  '\'c11d0000-0000-4000-8000-0000000000c1\''
\set u_oc  '\'c11d0000-0000-4000-8000-0000000000c2\''
\set u_md  '\'c11d0000-0000-4000-8000-0000000000d1\''
\set u_sd  '\'c11d0000-0000-4000-8000-0000000000d2\''
\set u_od  '\'c11d0000-0000-4000-8000-0000000000d3\''
\set u_mab '\'c11d0000-0000-4000-8000-0000000000b2\''
\set u_non '\'c11d0000-0000-4000-8000-0000000000e1\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || i || '@s11d.invalid', '{}'::jsonb
  from unnest(array[:u_own, :u_adm, :u_m1, :u_m2, :u_s1, :u_s2, :u_s3, :u_v1, :u_dis, :u_exp, :u_liv, :u_adr,
                    :u_ml, :u_mk, :u_sl, :u_sk, :u_mb, :u_mab, :u_mc, :u_oc, :u_md, :u_sd, :u_od, :u_non]::uuid[]) with ordinality as t(u, i);
insert into public.organizations (id, name, slug) values
  (:orgA, 'S11D Org A', 's11d-org-a'), (:orgB, 'S11D Org B', 's11d-org-b'),
  (:orgC, 'S11D Org C', 's11d-org-c'), (:orgD, 'S11D Org D', 's11d-org-d');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()),   (:orgA, :u_adm, 'admin', now()),   (:orgA, :u_m1, 'manager', now()),
  (:orgA, :u_m2, 'manager', now()),  (:orgA, :u_s1, 'staff', now()),    (:orgA, :u_s2, 'staff', now()),
  (:orgA, :u_s3, 'staff', now()),    (:orgA, :u_v1, 'viewer', now()),   (:orgA, :u_dis, 'manager', now()),
  (:orgA, :u_adr, 'admin', now()),   (:orgA, :u_ml, 'manager', now()),  (:orgA, :u_mk, 'manager', now()),
  (:orgA, :u_sl, 'staff', now()),    (:orgA, :u_sk, 'staff', now()),
  (:orgB, :u_mb, 'manager', now()),    (:orgA, :u_mab, 'manager', now()),  (:orgB, :u_mab, 'manager', now()),
  (:orgC, :u_mc, 'manager', now()),  (:orgC, :u_oc, 'owner', now()),
  (:orgD, :u_md, 'manager', now()),  (:orgD, :u_sd, 'staff', now()),    (:orgD, :u_od, 'owner', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :u_liv, 'owner', now(), now() + interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :u_dis;
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :u_m2,  'locations:manage',  false), (:orgA, :u_m2,  'categories:manage', false),  -- a manager revoked both, for the person
  (:orgA, :u_adr, 'locations:manage',  false), (:orgA, :u_adr, 'categories:manage', false),  -- an admin revoked both
  (:orgA, :u_ml,  'locations:manage',  false),                                               -- a manager revoked locations only
  (:orgA, :u_mk,  'categories:manage', false),                                               -- a manager revoked categories only
  (:orgA, :u_s2,  'locations:manage',  true),  (:orgA, :u_s2,  'categories:manage', true),   -- staff granted both (assigned to the warehouse)
  (:orgA, :u_s3,  'locations:manage',  true),  (:orgA, :u_s3,  'categories:manage', true),   -- staff granted both (assigned to another warehouse)
  (:orgA, :u_v1,  'locations:manage',  true),  (:orgA, :u_v1,  'categories:manage', true),   -- a viewer granted both
  (:orgA, :u_sl,  'locations:manage',  true),                                                -- staff granted locations only
  (:orgA, :u_sk,  'categories:manage', true),                                                -- staff granted categories only
  (:orgA, :u_own, 'locations:manage',  false), (:orgA, :u_own, 'categories:manage', false);  -- stray rows on the owner
insert into public.role_permission_overrides (organization_id, role, permission, granted) values
  (:orgD, 'manager', 'locations:manage', false), (:orgD, 'manager', 'categories:manage', false),  -- managers revoked role-wide
  (:orgD, 'staff',   'locations:manage', true),  (:orgD, 'staff',   'categories:manage', true);    -- staff granted role-wide
-- The procedures module is off by default: on in A, B and D, off in C.
update public.organization_modules set enabled = true
 where organization_id in (:orgA, :orgB, :orgD) and module_id = 'procedures';
update public.organization_modules set enabled = false
 where organization_id = :orgC and module_id = 'procedures';

-- Per organization: two warehouses, bins (one default, one to change, one to
-- remove, one to make default), tags, procedures, videos, a comment and bucket
-- objects.
create temp table fx (org uuid, owner uuid, wh uuid, wh2 uuid, bd uuid, b1 uuid, b2 uuid, b3 uuid,
                      t1 uuid, t2 uuid, p1 uuid, p2 uuid, p3 uuid, v1 uuid, v2 uuid, c1 uuid);
insert into fx
select o.org, o.owner,
       md5('c11d-wh-' || o.org)::uuid, md5('c11d-wh2-' || o.org)::uuid,
       md5('c11d-bd-' || o.org)::uuid, md5('c11d-b1-' || o.org)::uuid, md5('c11d-b2-' || o.org)::uuid, md5('c11d-b3-' || o.org)::uuid,
       md5('c11d-t1-' || o.org)::uuid, md5('c11d-t2-' || o.org)::uuid,
       md5('c11d-p1-' || o.org)::uuid, md5('c11d-p2-' || o.org)::uuid, md5('c11d-p3-' || o.org)::uuid,
       md5('c11d-v1-' || o.org)::uuid, md5('c11d-v2-' || o.org)::uuid, md5('c11d-c1-' || o.org)::uuid
  from (values (:orgA::uuid, :u_own::uuid), (:orgB::uuid, :u_mb::uuid), (:orgC::uuid, :u_oc::uuid),
               (:orgD::uuid, :u_od::uuid)) o(org, owner);
insert into public.warehouses (id, organization_id, name, code)
select wh, org, 'S11D Depot ' || right(org::text, 1), 'S11D' || right(org::text, 1) from fx
union all
select wh2, org, 'S11D Annex ' || right(org::text, 1), 'S11X' || right(org::text, 1) from fx;
-- Staff and viewer rows are assigned: s1, s2, s3 (wh2 only), v1, sl, sk, and org D's staff.
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id)
select :orgA::uuid, u, (select wh from fx where org = :orgA) from unnest(array[:u_s1, :u_s2, :u_v1, :u_sl, :u_sk]::uuid[]) u
union all
select :orgA::uuid, :u_s3::uuid, (select wh2 from fx where org = :orgA)
union all
select :orgD::uuid, :u_sd::uuid, (select wh from fx where org = :orgD);
insert into public.bins (id, organization_id, warehouse_id, code, name, bin_type, is_default)
select bd, org, wh, 'DEF', 'Default bin', 'storage', true from fx
union all select b1, org, wh, 'ONE', 'Bin one', 'storage', false from fx
union all select b2, org, wh, 'TWO', 'Bin two', 'storage', false from fx
union all select b3, org, wh, 'THREE', 'Bin three', 'storage', false from fx;
insert into public.tags (id, organization_id, name)
select t1, org, 'S11D tag one ' || right(org::text, 1) from fx union all
select t2, org, 'S11D tag two ' || right(org::text, 1) from fx;
insert into public.procedures (id, organization_id, title, authoring_warehouse_id, created_by)
select p1, org, 'S11D procedure one ' || right(org::text, 1), wh, owner from fx union all
select p2, org, 'S11D procedure two ' || right(org::text, 1), null, owner from fx union all
select p3, org, 'S11D procedure three ' || right(org::text, 1), null, owner from fx;
insert into public.procedure_videos (id, procedure_id, organization_id, storage_path, order_idx)
select v1, p1, org, org || '/' || p1 || '/one.mp4', 1 from fx union all
select v2, p1, org, org || '/' || p1 || '/two.mp4', 2 from fx;
insert into public.procedure_comments (id, procedure_id, organization_id, author_id, body)
select c1, p1, org, owner, 'S11D first comment' from fx;
insert into storage.objects (bucket_id, name, owner_id)
select 'procedure-videos', org || '/' || p1 || '/' || n, owner::text
  from fx, (values ('upd.mp4'), ('del.mp4'), ('read.mp4')) v(n);

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- The fixture id of one kind of row in one organization.
create function pg_temp.id(p_k text, p_org uuid) returns uuid language sql immutable as $$ select md5('c11d-' || p_k || '-' || p_org)::uuid $$;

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
    raise exception using errcode = 'XS11D', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XS11D' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- One result in short form: the rows written, E for a refusal by the rule or
-- the function's gate (42501), or ERR:<sqlstate> for anything else.
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return split_part(v, ':', 1) || ':' || split_part(v, ':', 2);
end $$;

-- The seventeen write shapes of the app against one organization's rows (fx),
-- as p_as with p_sub's claims, joined with '/':
--   bin insert, update, delete, set_default_bin;  tag insert, update, delete;
--   procedure insert, update, delete;  video insert, update, delete;
--   comment insert;  bucket object insert, update, delete.
create function pg_temp.shapes(p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare f fx%rowtype;
begin
  select * into f from fx where org = p_org;
  return pg_temp.sh(p_as, p_sub, format($q$insert into public.bins (organization_id, warehouse_id, code, name, bin_type) values (%L, %L, 'NEW-1', 'New bin', 'storage')$q$, f.org, f.wh))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.bins set name = 'Renamed' where id = %L$q$, f.b1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.bins where id = %L$q$, f.b2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$select public.set_default_bin(%L, %L, 'storage', %L)$q$, f.org, f.wh, f.b3))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.tags (organization_id, name) values (%L, 'S11D new tag')$q$, f.org))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.tags set name = 'S11D renamed tag' where id = %L$q$, f.t1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.tags where id = %L$q$, f.t2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.procedures (organization_id, title, authoring_warehouse_id) values (%L, 'S11D new procedure', %L)$q$, f.org, f.wh))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.procedures set title = 'S11D renamed procedure' where id = %L$q$, f.p1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.procedures where id = %L$q$, f.p3))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.procedure_videos (procedure_id, organization_id, storage_path, order_idx) values (%L, %L, %L, 9)$q$, f.p1, f.org, f.org || '/' || f.p1 || '/new.mp4'))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.procedure_videos set title = 'S11D video' where id = %L$q$, f.v1))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.procedure_videos where id = %L$q$, f.v2))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into public.procedure_comments (procedure_id, organization_id, author_id, body) values (%L, %L, %L, 'S11D comment')$q$, f.p1, f.org, p_sub))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into storage.objects (bucket_id, name) values ('procedure-videos', %L)$q$, f.org || '/' || f.p1 || '/new.mp4'))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update storage.objects set metadata = '{}'::jsonb where bucket_id = 'procedure-videos' and name = %L$q$, f.org || '/' || f.p1 || '/upd.mp4'))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from storage.objects where bucket_id = 'procedure-videos' and name = %L$q$, f.org || '/' || f.p1 || '/del.mp4'));
end $$;

-- The same, after p_prep ran, ALWAYS undone (the mutants).
create function pg_temp.shapes_after(p_prep text, p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.shapes(p_as, p_sub, p_org);
    raise exception using errcode = 'XS11D', message = 'undo';
  exception when sqlstate 'XS11D' then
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
    raise exception using errcode = 'XS11D', message = 'undo';
  exception when sqlstate 'XS11D' then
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
    raise exception using errcode = 'XS11D', message = 'undo';
  exception when sqlstate 'XS11D' then
    null;
  end;
  return v;
end $$;

-- set_default_bin by p_sub on p_org's bin b3, then who is the default bin of
-- the warehouse ('DEF' the first default, 'THREE' the new one), ALWAYS undone:
-- '<result>:<code of the default bin>'.
create function pg_temp.def_after(p_sub uuid, p_org uuid, p_wh_of_bin text default 'wh') returns text language plpgsql as $$
declare f fx%rowtype; v text; v_res text;
begin
  select * into f from fx where org = p_org;
  begin
    v_res := pg_temp.sh('authenticated', p_sub, format($q$select public.set_default_bin(%L, %L, 'storage', %L)$q$, f.org, f.wh, f.b3));
    -- pg_temp.sh undid its own attempt; do it again and read the result in the same block.
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    perform set_config('role', 'authenticated', true);
    begin
      perform public.set_default_bin(f.org, f.wh, 'storage', f.b3);
    exception when others then
      null;
    end;
    perform set_config('role', 'none', true);
    v := (select code from public.bins where warehouse_id = f.wh and bin_type = 'storage' and is_default);
    raise exception using errcode = 'XS11D', message = 'undo';
  exception when sqlstate 'XS11D' then
    null;
  end;
  return v_res || ':' || coalesce(v, '-');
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
       and (p_tbl <> 'storage.objects' or pol.polname like 'procedure%');
    raise exception using errcode = 'XS11D', message = 'undo';
  exception when sqlstate 'XS11D' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'setup_write_rules' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'setup_write_rules' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.back0639();
    perform pg_temp.s6p_gate_off();
    if p_tag = '$post_s11d$' then
      perform pg_temp.s138_back();
    end if;
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(p_tag);
    -- The post-check is a function: define it, then call it as the file's last statement does.
    if p_tag = '$post_s11d$' then
      perform pg_temp.post_s11d();
    end if;
    raise exception using errcode = 'XS11D', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XS11D' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected)', 'g') m), v_msg);
end $$;

-- Re-pinned by 0623: the two video rules and their comments are put back to the text of 0573 inside the undone blocks that read the post-check's pins.
create function pg_temp.s138_back() returns void language plpgsql as $s138$ begin
  alter policy procedure_videos_insert on public.procedure_videos
    with check (
      procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
      and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
      and exists (select 1 from public.procedures p
         where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id));
  alter policy procedure_videos_update on public.procedure_videos
    using (
      procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
      and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures')))
    with check (
      procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
      and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
      and exists (select 1 from public.procedures p
         where p.id = procedure_videos.procedure_id and p.organization_id = procedure_videos.organization_id));
  comment on policy procedure_videos_insert on public.procedure_videos is 'S11-D: a member who holds categories:manage adds a procedure video while the procedures module is on; the procedure named is the organization''s.';
  comment on policy procedure_videos_update on public.procedure_videos is 'S11-D: a member who holds categories:manage changes a procedure video while the procedures module is on; the changed row names a procedure of the organization.';
end $s138$;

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
    raise exception using errcode = 'XS11D', message = 'undo';
  exception when sqlstate 'XS11D' then
    null;
  end;
  return v;
end $$;

-- The rules and the function as they stood before the migration, restated in
-- an undone block (the new rules dropped first, so it also runs on the state
-- after).
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
drop policy if exists bins_insert on public.bins;
drop policy if exists bins_update on public.bins;
drop policy if exists bins_delete on public.bins;
drop policy if exists bins_write on public.bins;
create policy bins_write on public.bins for all to authenticated
  using ((select public.has_org_role(bins.organization_id, 'manager')))
  with check ((select public.has_org_role(bins.organization_id, 'manager'))
    and (select public.warehouse_in_org(bins.warehouse_id, bins.organization_id)));
drop policy if exists tags_insert on public.tags;
drop policy if exists tags_update on public.tags;
drop policy if exists tags_delete on public.tags;
drop policy if exists tags_write on public.tags;
create policy tags_write on public.tags for all to authenticated
  using ((select public.has_org_role(tags.organization_id, 'manager')))
  with check ((select public.has_org_role(tags.organization_id, 'manager')));
drop policy if exists procedures_insert on public.procedures;
drop policy if exists procedures_update on public.procedures;
drop policy if exists procedures_delete on public.procedures;
drop policy if exists procedures_write on public.procedures;
create policy procedures_write on public.procedures for all to authenticated
  using ((select public.has_org_role(procedures.organization_id, 'manager')))
  with check ((select public.has_org_role(procedures.organization_id, 'manager'))
    and (select public.warehouse_in_org(procedures.authoring_warehouse_id, procedures.organization_id)));
drop policy if exists procedure_videos_insert on public.procedure_videos;
drop policy if exists procedure_videos_update on public.procedure_videos;
drop policy if exists procedure_videos_delete on public.procedure_videos;
drop policy if exists procedure_videos_write on public.procedure_videos;
create policy procedure_videos_write on public.procedure_videos for all to authenticated
  using ((select public.has_org_role(procedure_videos.organization_id, 'manager')))
  with check ((select public.has_org_role(procedure_videos.organization_id, 'manager')));
drop policy if exists procedure_comments_insert on public.procedure_comments;
create policy procedure_comments_insert on public.procedure_comments for insert to authenticated
  with check ((select public.is_org_member(procedure_comments.organization_id))
    and procedure_comments.author_id = auth.uid()
    and (select public.has_org_role(procedure_comments.organization_id, 'manager')));
drop policy if exists "procedure-videos categories insert" on storage.objects;
drop policy if exists "procedure-videos categories update" on storage.objects;
drop policy if exists "procedure-videos categories delete" on storage.objects;
drop policy if exists procedure_videos_insert on storage.objects;
drop policy if exists procedure_videos_update on storage.objects;
drop policy if exists procedure_videos_delete on storage.objects;
create policy procedure_videos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'procedure-videos' and (select public.has_org_role(((storage.foldername(name))[1])::uuid, 'manager')));
create policy procedure_videos_update on storage.objects for update to authenticated
  using (bucket_id = 'procedure-videos' and (select public.has_org_role(((storage.foldername(name))[1])::uuid, 'manager')))
  with check (bucket_id = 'procedure-videos' and (select public.has_org_role(((storage.foldername(name))[1])::uuid, 'manager')));
create policy procedure_videos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'procedure-videos' and (select public.has_org_role(((storage.foldername(name))[1])::uuid, 'manager')));
create or replace function public.set_default_bin(p_organization_id uuid, p_warehouse_id uuid, p_bin_type text, p_bin_id uuid)
returns void language plpgsql security definer set search_path = public as $old$
begin
  -- Permission gate: caller must be at least a manager for this org.
  -- has_org_role itself reads from organization_members using auth.uid()
  -- so this is safe to call from RLS-bypassed contexts.
  if not public.has_org_role(p_organization_id, 'manager') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- B7: only clear `is_default` on ACTIVE rows. Archived rows are
  -- already excluded from the (warehouse_id, bin_type) WHERE-default
  -- unique index anyway, but the service used to clear them too and
  -- would write a no-op UPDATE on archived rows. Scoping the clear to
  -- 'active' is the correct semantics.
  update public.bins
     set is_default = false,
         updated_at = now()
   where organization_id = p_organization_id
     and warehouse_id    = p_warehouse_id
     and bin_type        = p_bin_type
     and is_default      = true
     and status          = 'active'
     and id              <> p_bin_id;

  -- Set the requested bin as default. Idempotent.
  update public.bins
     set is_default = true,
         updated_at = now()
   where organization_id = p_organization_id
     and id              = p_bin_id
     and warehouse_id    = p_warehouse_id
     and bin_type        = p_bin_type
     and status          = 'active';
end;
$old$
$p$
$f$;

-- ═══ PART K: kept working ═══════════════════════════════════════════════════
-- Row order: bin ins/upd/del/set default, tag ins/upd/del, procedure ins/upd/del,
-- video ins/upd/del, comment ins, object ins/upd/del.
select is(
  pg_temp.shapes('authenticated', :u_own, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_adm, :orgA)
  || ' | ' || pg_temp.shapes('authenticated', :u_m1, :orgA),
  '1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1 | 1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1 | 1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1',
  'K1: the owner (with stray override rows on it), an admin and a manager land every write shape of the setup tables, the default bin call and the bucket');
select is(
  pg_temp.shapes('authenticated', :u_liv, :orgA),
  '1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1',
  'K2: a live Act-as owner seat lands every write shape');
select is(
  pg_temp.shapes('service_role', null, :orgA),
  '1/1/1/E/1/1/1/1/1/1/1/1/1/1/1/1/1',
  'K3: the service role is not row-secured: every table shape lands; set_default_bin is refused as it always was (no caller identity)');
select is(
  pg_temp.shapes('authenticated', :u_mb, :orgB) || ' | ' || pg_temp.shapes('authenticated', :u_od, :orgD),
  '1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1 | 1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1',
  'K4: a manager of another organization, and the owner of the organization with role-wide overrides, land every shape in their own');
select is(
  pg_temp.shapes('authenticated', :u_s1, :orgA),
  'E/0/0/E/E/0/0/E/0/0/E/0/0/E/E/0/0',
  'K5: staff with the default permissions still write none of it (the default roles that hold the permissions are admin and manager)');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.procedures (organization_id, title) values (%L, 'S11D no warehouse')$q$, :orgA))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.procedures set archived_at = now() where id = %L$q$, md5('c11d-p2-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.procedures set archived_at = null, authoring_warehouse_id = %L where id = %L$q$, md5('c11d-wh-' || :orgA::text)::uuid, md5('c11d-p2-' || :orgA::text)::uuid)),
  '1/1/1',
  'K6: a procedure with no authoring warehouse, its archive and its restore (the app''s own flows) land for a manager');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.procedure_comments (procedure_id, organization_id, author_id, body, parent_id) values (%L, %L, %L, 'S11D reply', %L)$q$, md5('c11d-p1-' || :orgA::text)::uuid, :orgA, :u_m1, md5('c11d-c1-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update public.procedure_comments set body = 'S11D edited' where id = %L$q$, md5('c11d-c1-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_adm, format($q$update public.procedure_comments set deleted_at = now() where id = %L$q$, md5('c11d-c1-' || :orgA::text)::uuid)),
  '1/0/1',
  'K7: a reply lands; the own-or-admin rules are as they were (a manager does not change the owner''s comment, an admin does)');

-- ═══ PART G: the permission decides ═════════════════════════════════════════
select is(
  pg_temp.shapes('authenticated', :u_m2, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_adr, :orgA),
  'E/0/0/E/E/0/0/E/0/0/E/0/0/E/E/0/0 | E/0/0/E/E/0/0/E/0/0/E/0/0/E/E/0/0',
  'G1: a manager and an admin whose two permissions are revoked for the person write none of it (a revoke stops the direct write too)');
select is(
  pg_temp.shapes('authenticated', :u_ml, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_mk, :orgA),
  'E/0/0/E/1/1/1/1/1/1/1/1/1/1/1/1/1 | 1/1/1/1/E/0/0/E/0/0/E/0/0/E/E/0/0',
  'G2: locations:manage rules the bins and the default bin only, categories:manage rules tags, procedures, videos, comments and the bucket only');
select is(
  pg_temp.shapes('authenticated', :u_s2, :orgA),
  '1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1',
  'G3: staff granted both permissions for the person, and assigned to the warehouse, land every shape');
select is(
  pg_temp.shapes('authenticated', :u_s3, :orgA),
  'E/0/0/E/1/1/1/1/1/1/1/1/1/1/1/1/1',
  'G4: the same staff member not assigned to the bin''s warehouse writes no bin and sets no default, and lands the rest');
select is(
  pg_temp.shapes('authenticated', :u_v1, :orgA),
  'E/0/0/E/1/1/1/1/1/1/1/1/1/1/1/1/1',
  'G5: a viewer granted both permissions lands the category writes (the permission is what the app asks) and no bin write (a viewer never writes a warehouse)');
select is(
  pg_temp.shapes('authenticated', :u_sl, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_sk, :orgA),
  '1/1/1/1/E/0/0/E/0/0/E/0/0/E/E/0/0 | E/0/0/E/1/1/1/1/1/1/1/1/1/1/1/1/1',
  'G6: staff granted only locations:manage land the bin shapes only; staff granted only categories:manage land the category shapes only');
select is(
  pg_temp.shapes('authenticated', :u_md, :orgD) || ' | ' || pg_temp.shapes('authenticated', :u_sd, :orgD),
  'E/0/0/E/E/0/0/E/0/0/E/0/0/E/E/0/0 | 1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1',
  'G7: managers revoked for the role write none of it; staff granted for the role (assigned) land every shape');
select is(
  pg_temp.shapes('authenticated', :u_own, :orgA) = pg_temp.shapes('authenticated', :u_adm, :orgA)
  and pg_temp.shapes('authenticated', :u_own, :orgA) = '1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1/1',
  true,
  'G8: the owner holds both permissions by role whatever stray override rows say');

-- ═══ PART R: refused ════════════════════════════════════════════════════════
select is(
  pg_temp.shapes('authenticated', :u_dis, :orgA),
  'E/0/0/E/E/0/0/E/0/0/E/0/0/E/E/0/0',
  'R1: a disabled manager writes none of it');
select is(
  pg_temp.shapes('authenticated', :u_exp, :orgA),
  'E/0/0/E/E/0/0/E/0/0/E/0/0/E/E/0/0',
  'R2: an Act-as seat whose time is up writes none of it');
select is(
  pg_temp.shapes('authenticated', :u_mb, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_non, :orgA),
  'E/0/0/E/E/0/0/E/0/0/E/0/0/E/E/0/0 | E/0/0/E/E/0/0/E/0/0/E/0/0/E/E/0/0',
  'R3: a manager of another organization and a signed-in non-member write none of it');
select is(
  pg_temp.shapes('anon', null, :orgA),
  'E/0/0/E/E/0/0/E/0/0/E/0/0/E/E/0/0',
  'R4: anon writes none of it');
select is(
  pg_temp.shapes('authenticated', :u_mc, :orgC) || ' | ' || pg_temp.shapes('authenticated', :u_oc, :orgC),
  '1/1/1/1/1/1/1/E/0/0/E/0/0/E/E/0/0 | 1/1/1/1/1/1/1/E/0/0/E/0/0/E/E/0/0',
  'R5: while the procedures module is off, procedures, videos, comments and the bucket refuse a manager and the owner, and bins and tags still land');
select is(
  pg_temp.shapes('authenticated', :u_v1, :orgB),
  'E/0/0/E/E/0/0/E/0/0/E/0/0/E/E/0/0',
  'R6: a viewer of organization A, who holds both permissions there, writes nothing in organization B');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$select public.set_default_bin(%L, %L, 'storage', %L)$q$, :orgB, md5('c11d-wh-' || :orgB::text)::uuid, md5('c11d-b3-' || :orgB::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$select public.set_default_bin(%L, %L, 'storage', %L)$q$, :orgA, md5('c11d-wh-' || :orgB::text)::uuid, md5('c11d-b3-' || :orgB::text)::uuid)),
  'E/E',
  'R7: the default bin of another organization is refused, and so is naming one''s own organization with another organization''s warehouse');
select is(
  (select string_agg(is_default::text, ',' order by code) from public.bins where organization_id = :orgB and bin_type = 'storage' and code in ('DEF', 'THREE')),
  'true,false',
  'R8: organization B''s default bin is still the first one');

-- ═══ PART C: names of another organization ═════════════════════════════════
select is(
  pg_temp.sh('authenticated', :u_mab, format($q$insert into public.bins (organization_id, warehouse_id, code, name, bin_type) values (%L, %L, 'X-1', 'x', 'storage')$q$, :orgA, md5('c11d-wh-' || :orgB::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_mab, format($q$update public.bins set warehouse_id = %L where id = %L$q$, md5('c11d-wh-' || :orgB::text)::uuid, md5('c11d-b1-' || :orgA::text)::uuid)),
  'E/E',
  'C1: a bin naming another organization''s warehouse is refused, on insert and on update');
select is(
  pg_temp.sh('authenticated', :u_mab, format($q$insert into public.procedures (organization_id, title, authoring_warehouse_id) values (%L, 'x', %L)$q$, :orgA, md5('c11d-wh-' || :orgB::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_mab, format($q$update public.procedures set authoring_warehouse_id = %L where id = %L$q$, md5('c11d-wh-' || :orgB::text)::uuid, md5('c11d-p1-' || :orgA::text)::uuid)),
  'E/E',
  'C2: a procedure naming another organization''s authoring warehouse is refused, on insert and on update');
select is(
  pg_temp.sh('authenticated', :u_mab, format($q$insert into public.procedure_videos (procedure_id, organization_id, storage_path, order_idx) values (%L, %L, %L, 7)$q$, md5('c11d-p1-' || :orgB::text)::uuid, :orgA, :orgA::text || '/' || md5('c11d-p1-' || :orgB::text)::uuid || '/y.mp4'))
  || '/' || pg_temp.sh('authenticated', :u_mab, format($q$update public.procedure_videos set procedure_id = %L where id = %L$q$, md5('c11d-p1-' || :orgB::text)::uuid, md5('c11d-v1-' || :orgA::text)::uuid)),
  'E/E',
  'C3: a video naming another organization''s procedure is refused, on insert and on update');
select is(
  pg_temp.sh('authenticated', :u_mab, format($q$insert into public.procedure_comments (procedure_id, organization_id, author_id, body) values (%L, %L, %L, 'x')$q$, md5('c11d-p1-' || :orgB::text)::uuid, :orgA, :u_mab)),
  'E',
  'C4: a comment naming another organization''s procedure is refused');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.procedure_comments (procedure_id, organization_id, author_id, body) values (%L, %L, %L, 'x')$q$, md5('c11d-p1-' || :orgA::text)::uuid, :orgA, :u_adm)),
  'E',
  'C5: a comment written under another member''s name is refused');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into storage.objects (bucket_id, name) values ('procedure-videos', %L)$q$, :orgB || '/x/y.mp4'))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$update storage.objects set metadata = '{}'::jsonb where bucket_id = 'procedure-videos' and name = %L$q$, :orgB || '/' || md5('c11d-p1-' || :orgB::text)::uuid || '/upd.mp4'))
  || '/' || pg_temp.sh('authenticated', :u_m1, format($q$delete from storage.objects where bucket_id = 'procedure-videos' and name = %L$q$, :orgB || '/' || md5('c11d-p1-' || :orgB::text)::uuid || '/del.mp4')),
  'E/0/0',
  'C6: a manager of A writes nothing under organization B''s folder of the bucket');
select is(
  pg_temp.sh('authenticated', :u_own, $q$insert into storage.objects (bucket_id, name) values ('procedure-videos', 'not-a-uuid/x/y.mp4')$q$)
  || '/' || pg_temp.sh('authenticated', :u_m1, $q$insert into storage.objects (bucket_id, name) values ('procedure-videos', '/x/y.mp4')$q$)
  || '/' || pg_temp.sh('authenticated', :u_m1, $q$insert into storage.objects (bucket_id, name) values ('procedure-videos', 'plain.mp4')$q$),
  'E/E/E',
  'C7: a name whose first folder is not a uuid is refused by the rule (42501) and raises nothing else, for the owner and a manager alike');
-- Re-pinned by feat/stored-files-need-the-authenticator-code: the session rule on storage.objects is not one of the other buckets' rules.
select is(
  (select count(*)::text from pg_policy pol where pol.polrelid = 'storage.objects'::regclass and pol.polname <> 'aal2_gate'
      and not (pol.polname like 'procedure%' or pg_get_expr(pol.polqual, pol.polrelid) like '%procedure-videos%' or pg_get_expr(pol.polwithcheck, pol.polrelid) like '%procedure-videos%')),
  '6',
  'C8: the rules of every other bucket are untouched (the number of other rules on storage.objects is what the base had)');
select is(
  pg_temp.sh('authenticated', :u_m1, format($q$insert into public.procedure_videos (procedure_id, organization_id, storage_path, order_idx) values (%L, %L, %L, 8)$q$, md5('c11d-p2-' || :orgA::text)::uuid, :orgA, :orgA::text || '/' || md5('c11d-p2-' || :orgA::text)::uuid || '/b.mp4')),
  '1',
  'C9: a video of the organization''s own procedure lands (the same-organization term does not refuse the app''s own insert)');

-- ═══ PART H: set_default_bin ════════════════════════════════════════════════
select is(
  pg_temp.def_after(:u_m1, :orgA) || ' ' || pg_temp.def_after(:u_adm, :orgA) || ' ' || pg_temp.def_after(:u_own, :orgA)
  || ' ' || pg_temp.def_after(:u_s2, :orgA) || ' ' || pg_temp.def_after(:u_sl, :orgA),
  '1:THREE 1:THREE 1:THREE 1:THREE 1:THREE',
  'H1: a manager, an admin, the owner, and staff holding locations:manage who may write the warehouse make the bin the one default; the first default is cleared');
select is(
  pg_temp.def_after(:u_s1, :orgA) || ' ' || pg_temp.def_after(:u_m2, :orgA) || ' ' || pg_temp.def_after(:u_ml, :orgA)
  || ' ' || pg_temp.def_after(:u_s3, :orgA) || ' ' || pg_temp.def_after(:u_v1, :orgA) || ' ' || pg_temp.def_after(:u_sk, :orgA),
  'E:DEF E:DEF E:DEF E:DEF E:DEF E:DEF',
  'H2: staff without the permission, a manager revoked for the person, a manager revoked locations only, staff not assigned to the warehouse, a viewer and staff holding only categories:manage change nothing');
select is(
  pg_temp.att('authenticated', :u_s1, format($q$select public.set_default_bin(%L, %L, 'storage', %L)$q$, :orgA, md5('c11d-wh-' || :orgA::text)::uuid, md5('c11d-b3-' || :orgA::text)::uuid)),
  'ERR:42501:forbidden',
  'H3: the refusal is still 42501 with the word forbidden (the web maps it)');
select is(
  (select p.prosecdef::text || '/' || p.proconfig::text || '/' || p.proacl::text || '/' || p.provolatile::text
     from pg_proc p where p.oid = 'public.set_default_bin(uuid,uuid,text,uuid)'::regprocedure),
  'true/{search_path=public}/{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}/v',
  'H4: set_default_bin is still SECURITY DEFINER with search_path public, executable by authenticated and the service role only');
select is(
  (select md5(p.prosrc) from pg_proc p where p.oid = 'public.set_default_bin(uuid,uuid,text,uuid)'::regprocedure),
  '6d5cf06bda33ede5b0d71b4888175626',
  'H5: the body is the one this migration pins');
select is(
  pg_temp.def_after(:u_m1, :orgA) || ' ' || (
    select pg_temp.sh('authenticated', :u_m1, format($q$select public.set_default_bin(%L, %L, 'storage', %L)$q$, :orgA, md5('c11d-wh-' || :orgA::text)::uuid, md5('c11d-bd-' || :orgA::text)::uuid))),
  '1:THREE 1',
  'H6: calling it for the bin that is already the default is idempotent (the call lands)');

-- ═══ PART S: reads are unchanged ═══════════════════════════════════════════
select is(
  pg_temp.val('authenticated', :u_s1, format($q$select (select count(*) from public.bins where organization_id = %L)::text || '/' || (select count(*) from public.tags where organization_id = %L)::text || '/' || (select count(*) from public.procedures where organization_id = %L)::text || '/' || (select count(*) from public.procedure_videos where organization_id = %L)::text || '/' || (select count(*) from public.procedure_comments where organization_id = %L)::text || '/' || (select count(*) from storage.objects where bucket_id = 'procedure-videos' and name like %L)::text$q$, :orgA, :orgA, :orgA, :orgA, :orgA, :orgA || '/%')),
  '4/2/3/2/1/3',
  'S1: staff, with no write permission, read every row of the setup tables and the bucket in their organization');
select is(
  pg_temp.val('authenticated', :u_mb, format($q$select (select count(*) from public.bins where organization_id = %L)::text || '/' || (select count(*) from public.tags where organization_id = %L)::text || '/' || (select count(*) from public.procedures where organization_id = %L)::text || '/' || (select count(*) from storage.objects where bucket_id = 'procedure-videos' and name like %L)::text$q$, :orgA, :orgA, :orgA, :orgA || '/%')),
  '0/0/0/0',
  'S2: a manager of another organization reads none of them');

-- ═══ PART T: the rules, helpers, triggers, grants, defaults ═══════════════
select is(
  (select string_agg(c.relname || '=' || (select string_agg(pol.polname || ':' || pol.polcmd::text, ',' order by pol.polname collate "C")
                                           from pg_policy pol where pol.polrelid = c.oid and pol.polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete')), ' ' order by c.relname)
     from pg_class c where c.relname in ('bins', 'tags', 'procedures', 'procedure_videos', 'procedure_comments') and c.relnamespace = 'public'::regnamespace),
  'bins=bins_delete:d,bins_insert:a,bins_select:r,bins_update:w procedure_comments=procedure_comments_delete_own:d,procedure_comments_insert:a,procedure_comments_select:r,procedure_comments_update_own:w '
  'procedure_videos=procedure_videos_delete:d,procedure_videos_insert:a,procedure_videos_select:r,procedure_videos_update:w procedures=procedures_delete:d,procedures_insert:a,procedures_select:r,procedures_update:w '
  'tags=tags_delete:d,tags_insert:a,tags_select:r,tags_update:w',
  'T1: each table holds one rule per command, none for all commands, and its read rule');
select is(
  (select string_agg(pol.polname || ':' || pol.polcmd::text, ',' order by pol.polname collate "C")
     from pg_policy pol where pol.polrelid = 'storage.objects'::regclass
      and (pol.polname like 'procedure%' or pg_get_expr(pol.polqual, pol.polrelid) like '%procedure-videos%' or pg_get_expr(pol.polwithcheck, pol.polrelid) like '%procedure-videos%')),
  'procedure-videos categories delete:d,procedure-videos categories insert:a,procedure-videos categories update:w,procedure_videos_read:r',
  'T2: the bucket holds its read rule and the three new rules, and none of the old ones');
select is(
  (select count(*)::text from pg_policy pol
    where (pol.polrelid in ('public.bins'::regclass, 'public.tags'::regclass, 'public.procedures'::regclass, 'public.procedure_videos'::regclass, 'public.procedure_comments'::regclass)
           or (pol.polrelid = 'storage.objects'::regclass and (pol.polname like 'procedure%')))
      and pol.polcmd <> 'r'
      and (coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '')) ~ 'has_org_role'),
  '2',
  'T3: no write rule of these tables or of the bucket asks a role any more, except the two own-or-admin rules of comments that this migration leaves alone');
select is(
  (select string_agg(r2.role || '.' || c.t || '='
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                     ' ' order by c.t collate "C", r2.role collate "C")
     from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
          (values ('bins'), ('tags'), ('procedures'), ('procedure_videos'), ('procedure_comments')) c(t)),
  'anon.bins=tttt authenticated.bins=tttt service_role.bins=tttt '
  'anon.procedure_comments=ttft authenticated.procedure_comments=ttft service_role.procedure_comments=tttt '
  'anon.procedure_videos=tttt authenticated.procedure_videos=tttt service_role.procedure_videos=tttt '
  'anon.procedures=tttt authenticated.procedures=tttt service_role.procedures=tttt '
  'anon.tags=tttt authenticated.tags=tttt service_role.tags=tttt',
  'T4: the table privileges are as they were (the migration changes none; a command without a rule is refused by row security)');
select is(
  (select string_agg(c.relname || '=' || coalesce((select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                                                    from pg_trigger t where t.tgrelid = c.oid and not t.tgisinternal), '-'),
                     ' ' order by c.relname)
     from pg_class c where c.relname in ('bins', 'tags', 'procedures', 'procedure_videos', 'procedure_comments') and c.relnamespace = 'public'::regnamespace),
  'bins=bins_updated_at:O,trg_zz_bins_organization_fixed:O procedure_comments=- procedure_videos=- procedures=procedures_set_updated_at:O tags=-',
  'T5: the triggers of the five tables are as they were');
select is(
  (select string_agg(d.permission || '=' || d.roles, ' ' order by d.permission collate "C")
     from (select permission, string_agg(role, ',' order by role collate "C") as roles
             from public.role_default_permissions where permission in ('locations:manage', 'categories:manage') group by permission) d),
  'categories:manage=admin,manager locations:manage=admin,manager',
  'T6: admin and manager hold locations:manage and categories:manage by default (the owner holds every permission by role)');
select is(
  (select string_agg(m.module_id || '=' || m.enabled::text, ' ' order by m.module_id)
     from public.organization_modules m where m.organization_id = :orgC and m.module_id = 'procedures'),
  'procedures=false',
  'T7: the procedures module is off for the fixture organization C (it is on in A, B and D)');
select is(
  (select count(*)::text from pg_policy pol
    where pol.polrelid in ('public.bins'::regclass, 'public.tags'::regclass, 'public.procedures'::regclass, 'public.procedure_videos'::regclass, 'public.procedure_comments'::regclass)
      and (obj_description(pol.oid, 'pg_policy') like 'S11-D:%' or obj_description(pol.oid, 'pg_policy') like 'S138:%')),
  '13',
  'T8: the thirteen new rules carry their comments');
select is(
  (select count(*)::text from pg_policy pol
    where pol.polrelid in ('public.bins'::regclass, 'public.tags'::regclass, 'public.procedures'::regclass, 'public.procedure_videos'::regclass)
      and pol.polname in ('bins_write', 'tags_write', 'procedures_write', 'procedure_videos_write')),
  '0',
  'T9: the four rules for all commands are gone');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('$pre_s11d$')::text || '/' || pg_temp.mig_count('$lock_s11d$')::text || '/' || pg_temp.mig_count('$post_s11d$')::text,
  '2/1/1',
  'P0: the CLI recorded the migration''s two preflight blocks, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre_s11d$', null),
  '55000:s11d_preflight:bins(policies) drifted, new_rules exists, objects(policies) drifted, procedure_comments(policies) drifted, procedure_videos(policies) drifted, procedures(policies) drifted, public.set_default_bin(uuid,uuid,text,uuid) drifted, tags(policies) drifted',
  'P1: run again after the migration, the preflight stops before changing anything (55000): the rules are no longer the ones it replaces and the names it creates exist');
select is(
  pg_temp.try_block('$pre_s11d$', pg_temp.pre_state()),
  'ok',
  'P2: on the rules before the migration the preflight passes (both blocks)');
select is(
  pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;
drop policy bins_select on public.bins;
create policy bins_select on public.bins for select using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;
create policy zz_probe on public.tags for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;
drop policy procedures_select on public.procedures$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;
drop policy procedure_videos_write on public.procedure_videos;
create policy procedure_videos_write on public.procedure_videos for all to authenticated
  using (public.has_org_role(organization_id, 'admin'))$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;
drop policy procedure_comments_delete_own on public.procedure_comments$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;
drop policy procedure_videos_read on storage.objects$x$),
  '55000:s11d_preflight:bins(policies) drifted / 55000:s11d_preflight:tags(policies) drifted / 55000:s11d_preflight:procedures(policies) drifted / '
  '55000:s11d_preflight:procedure_videos(policies) drifted / 55000:s11d_preflight:procedure_comments(policies) drifted / 55000:s11d_preflight:objects(policies) drifted',
  'P3: a changed read rule, an extra rule, a missing rule, a changed write expression or a missing bucket rule stops the preflight and names the table');
select is(
  pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;
create or replace function public.warehouse_in_org(p_warehouse_id uuid, p_org_id uuid) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;
create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;alter function public.has_org_role(uuid, text) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;alter function public.rls_orgs_with_module(text) set search_path = public$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;
create or replace function public.user_can_access_warehouse(p_user_id uuid, p_warehouse_id uuid, p_op text default 'read') returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;
create or replace function public.set_default_bin(p_organization_id uuid, p_warehouse_id uuid, p_bin_type text, p_bin_id uuid) returns void language plpgsql security definer set search_path = public as $f$ begin null; end $f$$x$),
  '55000:s11d_preflight:public.warehouse_in_org(uuid,uuid) drifted / '
  '55000:s11d_preflight:public.has_permission(uuid,text) drifted / '
  '55000:s11d_preflight:public.has_org_role(uuid,text) drifted / '
  '55000:s11d_preflight:public.rls_orgs_with_module(text) drifted / '
  '55000:s11d_preflight:public.user_can_access_warehouse(uuid,uuid,text) drifted / '
  '55000:s11d_preflight:public.set_default_bin(uuid,uuid,text,uuid) drifted',
  'P4: a changed body, security mode or search_path on a helper the rules call, or on the function this file restates, stops the preflight');
select is(
  pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'manager' and permission = 'locations:manage'$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'admin' and permission = 'categories:manage'$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('staff', 'categories:manage')$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('owner', 'locations:manage')$x$),
  '55000:s11d_preflight:role_default_permissions drifted / 55000:s11d_preflight:role_default_permissions drifted / '
  '55000:s11d_preflight:role_default_permissions drifted / 55000:s11d_preflight:role_default_permissions drifted',
  'P5: the preflight stops unless admin and manager hold locations:manage and categories:manage by default and no other role does (the guard against leaving a default role without them)');
select is(
  pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;alter table public.bins force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;alter table public.procedures disable row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;alter table public.procedure_videos force row level security$x$),
  '55000:s11d_preflight:public.bins(rls) drifted / 55000:s11d_preflight:public.procedures(rls) drifted / 55000:s11d_preflight:public.procedure_videos(rls) drifted',
  'P6: forced or disabled row level security on a table stops the preflight (storage.objects belongs to the storage admin, so the test cannot change it)');
select is(
  pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;create trigger zz_probe before insert on public.tags for each row execute function public.tg_set_updated_at()$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;alter table public.bins disable trigger bins_updated_at$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;revoke delete on public.procedure_videos from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;revoke insert on public.tags from anon$x$),
  '55000:s11d_preflight:triggers drifted / 55000:s11d_preflight:triggers drifted / 55000:s11d_preflight:privileges drifted / 55000:s11d_preflight:privileges drifted',
  'P7: an extra or a disabled trigger, and privileges other than the ones this migration expects, stop the preflight');
select is(
  pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;revoke execute on function public.rls_orgs_with_permission(text) from public, authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;revoke execute on function public.user_can_access_warehouse(uuid, uuid, text) from public, authenticated$x$),
  '55000:s11d_preflight:public.rls_orgs_with_permission(text) drifted / 55000:s11d_preflight:public.user_can_access_warehouse(uuid,uuid,text) drifted',
  'P8: a helper that the signed-in role may not execute stops the preflight (the rules run as the writer)');
select is(
  pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;revoke execute on function public.set_default_bin(uuid, uuid, text, uuid) from service_role$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;grant execute on function public.set_default_bin(uuid, uuid, text, uuid) to anon$x$)
  || ' / ' || pg_temp.try_block('$pre_s11d$', pg_temp.pre_state() || $x$;comment on table public.bins is 'unrelated change'$x$),
  '55000:s11d_preflight:public.set_default_bin(uuid,uuid,text,uuid) drifted / 55000:s11d_preflight:public.set_default_bin(uuid,uuid,text,uuid) drifted / ok',
  'P9: a changed access list on set_default_bin stops the preflight; a change the rules do not depend on does not');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  pg_temp.locks_after(null, array['public', 'auth', 'storage', 'realtime']) || ' / '
  || pg_temp.locks_after(pg_temp.mig('$lock_s11d$'), array['public', 'auth', 'storage', 'realtime']),
  'none / ' || (
    select string_agg(n.nspname || '.' || c.relname || '=AccessExclusiveLock', ', ' order by n.nspname, c.relname)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p')
       and c.oid in (select to_regclass(x) from (
             select jsonb_array_elements_text(current_setting('supautils.policy_grants')::jsonb -> current_user::text) as x
             union select 'public.bins' union select 'public.tags' union select 'public.procedures'
             union select 'public.procedure_videos' union select 'public.procedure_comments' union select 'storage.objects') l)),
  'A1: the lock prelude takes ACCESS EXCLUSIVE on the five tables, storage.objects and every existing table supautils.policy_grants lists for the role, and nothing before it');
select is(
  pg_temp.try_block('$post_s11d$', null),
  'ok',
  'A2: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('$post_s11d$', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post_s11d$', $$revoke delete on public.tags from authenticated$$)
  || ' / ' || pg_temp.try_block('$post_s11d$', $$comment on policy bins_insert on public.bins is null$$)
  || ' / ' || pg_temp.try_block('$post_s11d$', $y$create or replace function public.warehouse_in_org(p_warehouse_id uuid, p_org_id uuid) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$y$)
  || ' / ' || pg_temp.try_block('$post_s11d$', $$alter table public.bins disable trigger bins_updated_at$$)
  || ' / ' || pg_temp.try_block('$post_s11d$', $$grant execute on function public.set_default_bin(uuid, uuid, text, uuid) to anon$$)
  || ' / ' || pg_temp.try_block('$post_s11d$', $y$create or replace function public.set_default_bin(p_organization_id uuid, p_warehouse_id uuid, p_bin_type text, p_bin_id uuid) returns void language plpgsql security definer set search_path = public as $f$ begin null; end $f$$y$),
  '55000:s11d_postcheck:bins(policies) drifted, comments drifted, objects(policies) drifted, procedure_comments(policies) drifted, procedure_videos(policies) drifted, procedures(policies) drifted, public.set_default_bin(uuid,uuid,text,uuid) drifted, tags(policies) drifted / 55000:s11d_postcheck:privileges drifted / 55000:s11d_postcheck:comments drifted / 55000:s11d_postcheck:public.warehouse_in_org(uuid,uuid) drifted / 55000:s11d_postcheck:triggers drifted / 55000:s11d_postcheck:public.set_default_bin(uuid,uuid,text,uuid) drifted / 55000:s11d_postcheck:public.set_default_bin(uuid,uuid,text,uuid) drifted',
  'A3: the post-check stops the file when a rule, a comment, a helper, set_default_bin, a trigger or a privilege is not as the migration intends');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after the migration.
select is(
  pg_temp.sh_after($x$
drop policy bins_insert on public.bins;
create policy bins_insert on public.bins for insert to authenticated
  with check ((select public.warehouse_in_org(bins.warehouse_id, bins.organization_id))
    and (select public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write')))$x$,
    'authenticated', :u_m2, format($q$insert into public.bins (organization_id, warehouse_id, code, name, bin_type) values (%L, %L, 'MUT', 'm', 'storage')$q$, :orgA, pg_temp.id('wh', :orgA))),
  '1',
  'X1: a mutant bin insert rule without the permission term lets a manager whose locations:manage is revoked add a bin (G1 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy bins_insert on public.bins;
create policy bins_insert on public.bins for insert to authenticated
  with check (bins.organization_id in (select public.rls_orgs_with_permission('locations:manage'))
    and (select public.warehouse_in_org(bins.warehouse_id, bins.organization_id)))$x$,
    'authenticated', :u_s3, format($q$insert into public.bins (organization_id, warehouse_id, code, name, bin_type) values (%L, %L, 'MUT', 'm', 'storage')$q$, :orgA, pg_temp.id('wh', :orgA))),
  '1',
  'X2: a mutant bin insert rule without the warehouse write term lets staff who hold the permission but are not assigned to the warehouse add a bin (G4 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy bins_insert on public.bins;
create policy bins_insert on public.bins for insert to authenticated
  with check (bins.organization_id in (select public.rls_orgs_with_permission('locations:manage'))
    and (select public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write')))$x$,
    'authenticated', :u_mab, format($q$insert into public.bins (organization_id, warehouse_id, code, name, bin_type) values (%L, %L, 'MUT', 'm', 'storage')$q$, :orgA, pg_temp.id('wh', :orgB))),
  '1',
  'X3: a mutant bin insert rule without the warehouse-organization term lets a manager of both organizations add a bin of A in B''s warehouse (C1 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy bins_update on public.bins;
create policy bins_update on public.bins for update to authenticated
  using (bins.organization_id in (select public.rls_orgs_with_permission('locations:manage')))
  with check (bins.organization_id in (select public.rls_orgs_with_permission('locations:manage'))
    and (select public.warehouse_in_org(bins.warehouse_id, bins.organization_id))
    and (select public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write')))$x$,
    'authenticated', :u_s3, format($q$update public.bins set code = 'MUTATED' where id = %L$q$, pg_temp.id('b1', :orgA))),
  'E',
  'X4: a mutant bin update rule whose USING lacks the warehouse term still refuses through its WITH CHECK, so the row is refused as an error and not as a missing row (G4 asserts the missing row, which the real rule gives)');
select is(
  pg_temp.sh_after($x$
drop policy bins_update on public.bins;
create policy bins_update on public.bins for update to authenticated
  using (bins.organization_id in (select public.rls_orgs_with_permission('locations:manage')))
  with check (bins.organization_id in (select public.rls_orgs_with_permission('locations:manage')))$x$,
    'authenticated', :u_s3, format($q$update public.bins set code = 'MUTATED' where id = %L$q$, pg_temp.id('b1', :orgA))),
  '1',
  'X5: a mutant bin update rule without the warehouse terms lets staff not assigned to the warehouse rename its bin');
select is(
  pg_temp.sh_after($x$
drop policy bins_update on public.bins;
create policy bins_update on public.bins for update to authenticated
  using (bins.organization_id in (select public.rls_orgs_with_permission('locations:manage'))
    and (select public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write')))
  with check (bins.organization_id in (select public.rls_orgs_with_permission('locations:manage'))
    and (select public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write')))$x$,
    'authenticated', :u_mab, format($q$update public.bins set warehouse_id = %L, code = 'MOVED' where id = %L$q$, pg_temp.id('wh', :orgB), pg_temp.id('b1', :orgA))),
  '1',
  'X6: a mutant bin update rule whose WITH CHECK lacks the warehouse-organization term lets a manager of both organizations move a bin of A into B''s warehouse (C1 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy bins_delete on public.bins;
create policy bins_delete on public.bins for delete to authenticated
  using (bins.organization_id in (select public.rls_orgs_with_permission('locations:manage')))$x$,
    'authenticated', :u_s3, format($q$delete from public.bins where id = %L$q$, pg_temp.id('b2', :orgA))),
  '1',
  'X7: a mutant bin delete rule without the warehouse term lets staff not assigned to the warehouse remove its bin');
select is(
  pg_temp.sh_after($x$
drop policy tags_insert on public.tags;
create policy tags_insert on public.tags for insert to authenticated
  with check ((select public.has_org_role(tags.organization_id, 'manager')))$x$,
    'authenticated', :u_m2, format($q$insert into public.tags (organization_id, name) values (%L, 'mutant tag')$q$, :orgA))
  || '/' ||
  pg_temp.sh_after($x$
drop policy tags_insert on public.tags;
create policy tags_insert on public.tags for insert to authenticated
  with check ((select public.has_org_role(tags.organization_id, 'manager')))$x$,
    'authenticated', :u_s2, format($q$insert into public.tags (organization_id, name) values (%L, 'mutant tag')$q$, :orgA)),
  '1/E',
  'X8: a mutant tag insert rule that asks the manager role lets the manager whose categories:manage is revoked add a tag and refuses the staff member who was granted it (G1 and G3 prove the permission is what decides)');
select is(
  pg_temp.sh_after($x$
drop policy procedures_insert on public.procedures;
create policy procedures_insert on public.procedures for insert to authenticated
  with check (procedures.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and (select public.warehouse_in_org(procedures.authoring_warehouse_id, procedures.organization_id)))$x$,
    'authenticated', :u_oc, format($q$insert into public.procedures (organization_id, title) values (%L, 'mutant')$q$, :orgC)),
  '1',
  'X9: a mutant procedure insert rule without the module term lets the organization whose procedures module is off add a procedure (R5 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy procedures_insert on public.procedures;
create policy procedures_insert on public.procedures for insert to authenticated
  with check (procedures.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedures.organization_id in (select public.rls_orgs_with_module('procedures')))$x$,
    'authenticated', :u_mab, format($q$insert into public.procedures (organization_id, title, authoring_warehouse_id) values (%L, 'mutant', %L)$q$, :orgA, pg_temp.id('wh', :orgB))),
  '1',
  'X10: a mutant procedure insert rule without the authoring-warehouse term lets a procedure of A name B''s warehouse (C2 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy procedures_update on public.procedures;
create policy procedures_update on public.procedures for update to authenticated
  using (procedures.organization_id in (select public.rls_orgs_with_permission('categories:manage')))
  with check (procedures.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedures.organization_id in (select public.rls_orgs_with_module('procedures'))
    and (select public.warehouse_in_org(procedures.authoring_warehouse_id, procedures.organization_id)))$x$,
    'authenticated', :u_oc, format($q$update public.procedures set title = 'mutant' where id = %L$q$, pg_temp.id('p1', :orgC))),
  'E',
  'X11: a mutant procedure update rule whose USING lacks the module term is still refused by its WITH CHECK, as an error; the real rule gives the missing row of R5');
select is(
  pg_temp.sh_after($x$
drop policy procedure_videos_insert on public.procedure_videos;
create policy procedure_videos_insert on public.procedure_videos for insert to authenticated
  with check (procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures')))$x$,
    'authenticated', :u_mab, format($q$insert into public.procedure_videos (procedure_id, organization_id, storage_path, order_idx) values (%L, %L, 'x/y.mp4', 7)$q$, pg_temp.id('p1', :orgB), :orgA)),
  '1',
  'X12: a mutant video insert rule without the same-organization procedure term lets a video of A name B''s procedure (C3 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy procedure_videos_delete on public.procedure_videos;
create policy procedure_videos_delete on public.procedure_videos for delete to authenticated
  using (procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage')))$x$,
    'authenticated', :u_oc, format($q$delete from public.procedure_videos where id = %L$q$, pg_temp.id('v2', :orgC))),
  '1',
  'X13: a mutant video delete rule without the module term lets the organization whose module is off remove a video');
select is(
  pg_temp.sh_after($x$
drop policy procedure_comments_insert on public.procedure_comments;
create policy procedure_comments_insert on public.procedure_comments for insert to authenticated
  with check ((select public.is_org_member(procedure_comments.organization_id))
    and procedure_comments.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_comments.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (select 1 from public.procedures p where p.id = procedure_comments.procedure_id and p.organization_id = procedure_comments.organization_id))$x$,
    'authenticated', :u_m1, format($q$insert into public.procedure_comments (procedure_id, organization_id, author_id, body) values (%L, %L, %L, 'x')$q$, pg_temp.id('p1', :orgA), :orgA, :u_adm)),
  '1',
  'X14: a mutant comment insert rule without the author term lets a manager write under another member''s name (C5 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy procedure_comments_insert on public.procedure_comments;
create policy procedure_comments_insert on public.procedure_comments for insert to authenticated
  with check ((select public.is_org_member(procedure_comments.organization_id))
    and procedure_comments.author_id = auth.uid()
    and procedure_comments.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_comments.organization_id in (select public.rls_orgs_with_module('procedures')))$x$,
    'authenticated', :u_mab, format($q$insert into public.procedure_comments (procedure_id, organization_id, author_id, body) values (%L, %L, %L, 'x')$q$, pg_temp.id('p1', :orgB), :orgA, :u_mab)),
  '1',
  'X15: a mutant comment insert rule without the procedure term lets a comment of A name B''s procedure (C4 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy procedure_comments_insert on public.procedure_comments;
create policy procedure_comments_insert on public.procedure_comments for insert to authenticated
  with check ((select public.is_org_member(procedure_comments.organization_id))
    and procedure_comments.author_id = auth.uid()
    and procedure_comments.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and exists (select 1 from public.procedures p where p.id = procedure_comments.procedure_id and p.organization_id = procedure_comments.organization_id))$x$,
    'authenticated', :u_oc, format($q$insert into public.procedure_comments (procedure_id, organization_id, author_id, body) values (%L, %L, %L, 'x')$q$, pg_temp.id('p1', :orgC), :orgC, :u_oc)),
  '1',
  'X16: a mutant comment insert rule without the module term lets the organization whose module is off write a comment (R5 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy "procedure-videos categories insert" on storage.objects;
create policy "procedure-videos categories insert" on storage.objects for insert to authenticated
  with check (objects.bucket_id = 'procedure-videos'
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('categories:manage') o))$x$,
    'authenticated', :u_oc, format($q$insert into storage.objects (bucket_id, name) values ('procedure-videos', %L)$q$, :orgC || '/x/y.mp4')),
  '1',
  'X17: a mutant bucket insert rule without the module term lets the organization whose module is off upload (R5 proves the term)');
select is(
  pg_temp.sh_after($x$
drop policy "procedure-videos categories insert" on storage.objects;
create policy "procedure-videos categories insert" on storage.objects for insert to authenticated
  with check (objects.bucket_id = 'procedure-videos'
    and (select public.has_org_role(((storage.foldername(objects.name))[1])::uuid, 'manager')))$x$,
    'authenticated', :u_m2, format($q$insert into storage.objects (bucket_id, name) values ('procedure-videos', %L)$q$, :orgA || '/x/y.mp4'))
  || '/' ||
  pg_temp.sh_after($x$
drop policy "procedure-videos categories insert" on storage.objects;
create policy "procedure-videos categories insert" on storage.objects for insert to authenticated
  with check (objects.bucket_id = 'procedure-videos'
    and (select public.has_org_role(((storage.foldername(objects.name))[1])::uuid, 'manager')))$x$,
    'authenticated', :u_own, $q$insert into storage.objects (bucket_id, name) values ('procedure-videos', 'not-a-uuid/x/y.mp4')$q$),
  '1/ERR:22P02',
  'X18: a mutant bucket rule that asks the manager role (the form it had) lets the manager whose categories:manage is revoked upload, and raises on a name whose first folder is not a uuid, which the real rule refuses without an error (G1 and C7)');
select is(
  pg_temp.sh_after($x$
create or replace function public.set_default_bin(p_organization_id uuid, p_warehouse_id uuid, p_bin_type text, p_bin_id uuid)
returns void language plpgsql security definer set search_path = public as $f$
begin
  if not public.user_can_access_warehouse(auth.uid(), p_warehouse_id, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.bins set is_default = false where organization_id = p_organization_id and warehouse_id = p_warehouse_id and bin_type = p_bin_type and is_default and status = 'active' and id <> p_bin_id;
  update public.bins set is_default = true where organization_id = p_organization_id and id = p_bin_id and warehouse_id = p_warehouse_id and bin_type = p_bin_type and status = 'active';
end $f$$x$,
    'authenticated', :u_m2, format($q$select public.set_default_bin(%L, %L, 'storage', %L)$q$, :orgA, pg_temp.id('wh', :orgA), pg_temp.id('b3', :orgA))),
  '1',
  'X19: a mutant set_default_bin without the permission term lets a manager whose locations:manage is revoked change the default bin (H2 proves the term)');
select is(
  pg_temp.sh_after($x$
create or replace function public.set_default_bin(p_organization_id uuid, p_warehouse_id uuid, p_bin_type text, p_bin_id uuid)
returns void language plpgsql security definer set search_path = public as $f$
begin
  if not public.has_permission(p_organization_id, 'locations:manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  update public.bins set is_default = false where organization_id = p_organization_id and warehouse_id = p_warehouse_id and bin_type = p_bin_type and is_default and status = 'active' and id <> p_bin_id;
  update public.bins set is_default = true where organization_id = p_organization_id and id = p_bin_id and warehouse_id = p_warehouse_id and bin_type = p_bin_type and status = 'active';
end $f$$x$,
    'authenticated', :u_s3, format($q$select public.set_default_bin(%L, %L, 'storage', %L)$q$, :orgA, pg_temp.id('wh', :orgA), pg_temp.id('b3', :orgA))),
  '1',
  'X20: a mutant set_default_bin without the warehouse term lets staff not assigned to the warehouse change its default bin (H2 proves the term)');
select is(
  pg_temp.sh_after($x$
create policy bins_write on public.bins for all to authenticated
  using ((select public.has_org_role(bins.organization_id, 'manager')))
  with check ((select public.has_org_role(bins.organization_id, 'manager')))$x$,
    'authenticated', :u_m2, format($q$update public.bins set name = 'mutant' where id = %L$q$, pg_temp.id('b1', :orgA))),
  '1',
  'X21: with the old rule for all commands kept next to the new ones, the manager whose locations:manage is revoked changes a bin (T1 and T9 prove it is gone)');


-- ═══ PART W: the new row must pass the rule too (moves between organizations and warehouses) ═══
select is(
  pg_temp.sh('authenticated', :u_s2, format($q$update public.bins set warehouse_id = %L where id = %L$q$, pg_temp.id('wh2', :orgA), pg_temp.id('b1', :orgA)))
  || '/' || pg_temp.sh('authenticated', :u_s2, format($q$update public.bins set name = 'W moved' where id = %L$q$, pg_temp.id('b1', :orgA))),
  'E/1',
  'W1: staff assigned to one warehouse cannot move a bin into a warehouse they do not write (the update rule''s check clause), and still rename it');
select is(
  pg_temp.sh_after(format($p$insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values (%L, %L, 'categories:manage', false)$p$, :orgB, :u_mab), 'authenticated', :u_mab, format($q$update public.tags set organization_id = %L where id = %L$q$, :orgB, pg_temp.id('t1', :orgA)))
  || '/' || pg_temp.sh('authenticated', :u_mab, format($q$update public.tags set organization_id = %L where id = %L$q$, :orgB, pg_temp.id('t1', :orgA))),
  'E/1',
  'W2: a manager who holds the permission in A and not in B cannot move a tag into B; with the permission the same move lands');
select is(
  pg_temp.sh_after(format($p$insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values (%L, %L, 'categories:manage', false)$p$, :orgB, :u_mab), 'authenticated', :u_mab, format($q$update public.procedures set organization_id = %L where id = %L$q$, :orgB, pg_temp.id('p2', :orgA)))
  || '/' || pg_temp.sh('authenticated', :u_mab, format($q$update public.procedures set organization_id = %L where id = %L$q$, :orgB, pg_temp.id('p2', :orgA))),
  'E/1',
  'W3: the same for a procedure');
select is(
  pg_temp.sh_after(format($p$update public.organization_modules set enabled = false where organization_id = %L and module_id = 'procedures'$p$, :orgB), 'authenticated', :u_mab, format($q$update public.procedures set organization_id = %L where id = %L$q$, :orgB, pg_temp.id('p2', :orgA)))
  || '/' || pg_temp.sh('authenticated', :u_mab, format($q$update public.procedures set organization_id = %L where id = %L$q$, :orgB, pg_temp.id('p2', :orgA))),
  'E/1',
  'W4: a manager of both organizations cannot move a procedure into one whose procedures module is off; with the module on the same move lands');
select is(
  pg_temp.sh_after(format($p$insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values (%L, %L, 'categories:manage', false)$p$, :orgB, :u_mab), 'authenticated', :u_mab, format($q$update public.procedure_videos set organization_id = %L, procedure_id = %L, storage_path = %L, order_idx = 5 where id = %L$q$, :orgB, pg_temp.id('p1', :orgB), :orgB::text || '/' || pg_temp.id('p1', :orgB) || '/two.mp4', pg_temp.id('v2', :orgA)))
  || '/' || pg_temp.sh('authenticated', :u_mab, format($q$update public.procedure_videos set organization_id = %L, procedure_id = %L, storage_path = %L, order_idx = 5 where id = %L$q$, :orgB, pg_temp.id('p1', :orgB), :orgB::text || '/' || pg_temp.id('p1', :orgB) || '/two.mp4', pg_temp.id('v2', :orgA))),
  'E/1',
  'W5: the same for a video: moving it with its procedure into an organization where the permission is revoked is refused');
select is(
  pg_temp.sh_after(format($p$update public.organization_modules set enabled = false where organization_id = %L and module_id = 'procedures'$p$, :orgB), 'authenticated', :u_mab, format($q$update public.procedure_videos set organization_id = %L, procedure_id = %L, storage_path = %L, order_idx = 5 where id = %L$q$, :orgB, pg_temp.id('p1', :orgB), :orgB::text || '/' || pg_temp.id('p1', :orgB) || '/two.mp4', pg_temp.id('v2', :orgA)))
  || '/' || pg_temp.sh('authenticated', :u_mab, format($q$update public.procedure_videos set organization_id = %L, procedure_id = %L, storage_path = %L, order_idx = 5 where id = %L$q$, :orgB, pg_temp.id('p1', :orgB), :orgB::text || '/' || pg_temp.id('p1', :orgB) || '/two.mp4', pg_temp.id('v2', :orgA))),
  'E/1',
  'W6: the same for a video into an organization whose procedures module is off');
select is(
  pg_temp.sh_after(format($p$insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values (%L, %L, 'categories:manage', false)$p$, :orgB, :u_mab), 'authenticated', :u_mab, format($q$update storage.objects set name = %L where bucket_id = 'procedure-videos' and name = %L$q$, :orgB::text || '/' || pg_temp.id('p1', :orgB) || '/moved.mp4', :orgA::text || '/' || pg_temp.id('p1', :orgA) || '/upd.mp4'))
  || '/' || pg_temp.sh('authenticated', :u_mab, format($q$update storage.objects set name = %L where bucket_id = 'procedure-videos' and name = %L$q$, :orgB::text || '/' || pg_temp.id('p1', :orgB) || '/moved.mp4', :orgA::text || '/' || pg_temp.id('p1', :orgA) || '/upd.mp4')),
  'E/1',
  'W7: a bucket object cannot be renamed into the folder of an organization where the permission is revoked; with the permission the rename lands');
select is(
  pg_temp.sh_after(format($p$update public.organization_modules set enabled = false where organization_id = %L and module_id = 'procedures'$p$, :orgB), 'authenticated', :u_mab, format($q$update storage.objects set name = %L where bucket_id = 'procedure-videos' and name = %L$q$, :orgB::text || '/' || pg_temp.id('p1', :orgB) || '/moved.mp4', :orgA::text || '/' || pg_temp.id('p1', :orgA) || '/upd.mp4'))
  || '/' || pg_temp.sh('authenticated', :u_mab, format($q$update storage.objects set name = %L where bucket_id = 'procedure-videos' and name = %L$q$, :orgB::text || '/' || pg_temp.id('p1', :orgB) || '/moved.mp4', :orgA::text || '/' || pg_temp.id('p1', :orgA) || '/upd.mp4')),
  'E/1',
  'W8: the same rename into the folder of an organization whose procedures module is off');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.bins where organization_id in (select org from fx))
  || '/' || (select count(*)::text from public.tags where organization_id in (select org from fx))
  || '/' || (select count(*)::text from public.procedures where organization_id in (select org from fx))
  || '/' || (select count(*)::text from public.procedure_videos where organization_id in (select org from fx))
  || '/' || (select count(*)::text from public.procedure_comments where organization_id in (select org from fx))
  || '/' || (select count(*)::text from storage.objects where bucket_id = 'procedure-videos' and name like any (select org::text || '/%' from fx))
  || '/' || (select name from public.bins where id = md5('c11d-b1-' || :orgA::text)::uuid)
  || '/' || (select title from public.procedures where id = md5('c11d-p1-' || :orgA::text)::uuid),
  '16/8/12/8/4/12/Bin one/S11D procedure one a',
  'Z1: the undone attempts changed no row');

select * from finish();
rollback;
