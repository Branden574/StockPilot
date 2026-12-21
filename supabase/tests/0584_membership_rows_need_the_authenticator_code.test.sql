-- supabase/tests/0584_membership_rows_need_the_authenticator_code.test.sql
-- pgTAP proof for migration 0584: four RESTRICTIVE rules on
-- public.organization_members, all FOR authenticated.
--   aal2_gate_select  USING  gate.session_meets_mfa() OR user_id = the caller's id
--   aal2_gate_insert  WITH CHECK  gate.session_meets_mfa()
--   aal2_gate_update  USING and WITH CHECK  gate.session_meets_mfa()
--   aal2_gate_delete  USING  gate.session_meets_mfa()
-- A session that still owes its authenticator code (an account with a
-- verified factor, at the first level or with no level claim) reads only the
-- membership rows with its own user_id and writes none. A session at the
-- second level, an account with no verified factor (or only an unverified
-- one), anon and the service role are as they were. The four rules already on
-- the table are not touched.
--
-- NUMBER: no check reads 0584. The recorded statements are found by the
-- migration's name (membership_rows_need_the_authenticator_code) and its
-- blocks by their dollar tags, so the file can move to another number.
--
-- Run against the schema without the migration (base 9b2eee2b3, head 0572,
-- scratch stack, 2026-12-13) it fails (the red output is in the build notes).
--
-- S.  The rules: exactly eight on the table (the old four and the new four),
--     names, commands, restrictive or not, roles, the whole set pinned by md5,
--     the old four pinned by md5 too, row level security, the privileges (no
--     INSERT for authenticated), the helper's grants.
-- C.  The cells. Sessions: the enrolled admin at aal1, with no level claim and
--     at aal2; an admin with no factor; an admin with only an unverified
--     factor; an enrolled staff member at aal1; an enrolled admin of another
--     organization at aal1; anon; the service role. For each, one string:
--     rows of its own, of the others of its organization, of the whole
--     organization pair, of the other organization; an update of another
--     member's row, an update of its own row, a delete of another member's
--     row, a delete of its own row, an insert. Each string is compared with
--     the same cells with the four new rules removed (undone), and the
--     sessions that are not owing a code must be identical to it; the
--     sessions that owe a code are pinned literally.
-- I.  The insert rule on its own: with INSERT granted (undone), an insert of
--     the enrolled account at aal1 is refused by aal2_gate_insert, an insert
--     of the same account at aal2 reaches the table's own trigger instead.
-- H.  Helpers: for every session, the answers of the SECURITY DEFINER helpers
--     that read this table (is_org_member, has_org_role, has_permission,
--     user_org_role, my_warehouse_ids, rls_member_org_ids, rls_manager_org_ids,
--     rls_orgs_with_permission, rls_orgs_with_module, caller_is_warehouse_scoped)
--     are the same with and without the new rules; the definer functions that
--     name this table and that authenticated may call are all owned by
--     postgres, and row level security is not forced.
-- G.  The sweep: for every table in public that authenticated may read, the
--     number of rows each session sees, with and without the new rules. At
--     the second level, with no factor, with an unverified factor, anon and
--     the service role: identical everywhere. For the session that owes its
--     code: identical on every table except the two that name other members
--     (this table and the profile rule for members of the same organization).
-- P.  The paths of a session that owes its code, each as the app sends it
--     (the request context, the membership reads of the sign-in checks, the
--     page for a person with no workspace, the phone's workspace read, the
--     warehouse flag, the default-organization write, the recovery and
--     session functions): same answer with and without the new rules.
-- A.  The migration's own preflight, lock prelude and post-check, replayed
--     from the recorded statements.
-- M.  Mutation controls in undone blocks.
-- Z.  Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every statement as an API role runs
-- through a function that sets the role and the claims inside a subtransaction
-- that is always undone. Synthetic ids and example addresses only. Namespace
-- a0584000. begin/rollback: nothing leaks.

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
  if pg_temp.at0639('notifications', 'notifications_select_own', '1caab7729f194c8d4a025df49dce2a86') then alter policy notifications_select_own on public.notifications using ((user_id = auth.uid())); end if;
  if pg_temp.at0639('notifications', 'notifications_update_own', 'a100217ac3a8d3b7a6076e34239d0012') then alter policy notifications_update_own on public.notifications using ((user_id = auth.uid())) with check ((user_id = auth.uid())); end if;
  if pg_temp.at0639('organization_members', 'organization_members_delete', 'cf184702c2bb3899bd2f1654aee9b710') then alter policy organization_members_delete on public.organization_members using (((user_id = auth.uid()) OR (( SELECT public.has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT public.has_permission(organization_members.organization_id, 'members:remove'::text) AS has_permission)))); end if;
  if pg_temp.at0639('push_tokens', 'push_tokens_self', 'a100217ac3a8d3b7a6076e34239d0012') then alter policy push_tokens_self on public.push_tokens using ((user_id = auth.uid())) with check ((user_id = auth.uid())); end if;
  if pg_temp.at0639('saved_views', 'saved_views_owner_delete', 'c4f88de68097e2838a2de744e2bf0dee') then alter policy saved_views_owner_delete on public.saved_views using (((user_id = auth.uid()) AND public.is_org_member(organization_id))); end if;
  if pg_temp.at0639('saved_views', 'saved_views_owner_insert', '211ec74dc9d275c133bb90d5f5a4e217') then alter policy saved_views_owner_insert on public.saved_views with check (((user_id = auth.uid()) AND public.is_org_member(organization_id))); end if;
  if pg_temp.at0639('saved_views', 'saved_views_owner_update', '5f993a20e973a07da64fa148788e25b6') then alter policy saved_views_owner_update on public.saved_views using (((user_id = auth.uid()) AND public.is_org_member(organization_id))) with check (((user_id = auth.uid()) AND public.is_org_member(organization_id))); end if;
  if pg_temp.at0639('saved_views', 'saved_views_visible_to_org_or_owner', 'f3fd1bc6d377cb328ec6005235ef64c9') then alter policy saved_views_visible_to_org_or_owner on public.saved_views using (((user_id = auth.uid()) OR ((is_shared = true) AND (organization_id IN ( SELECT organization_members.organization_id FROM public.organization_members WHERE ((organization_members.user_id = auth.uid()) AND (organization_members.accepted_at IS NOT NULL))))))); end if;
  if pg_temp.at0639('tolerance_profiles', 'tolerance_profiles_select', 'd2107d7589f14ba8a8e6ace5768662c8') then alter policy tolerance_profiles_select on public.tolerance_profiles using ((EXISTS ( SELECT 1 FROM public.organization_members m WHERE ((m.user_id = auth.uid()) AND (m.organization_id = tolerance_profiles.organization_id) AND (m.accepted_at IS NOT NULL))))); end if;
  if pg_temp.at0639('user_onboarding', 'user_onboarding_insert', '97d47398516afb0cd27d0800af0d0a3e') then alter policy user_onboarding_insert on public.user_onboarding with check ((user_id = auth.uid())); end if;
  if pg_temp.at0639('user_onboarding', 'user_onboarding_select', '1caab7729f194c8d4a025df49dce2a86') then alter policy user_onboarding_select on public.user_onboarding using ((user_id = auth.uid())); end if;
  if pg_temp.at0639('user_onboarding', 'user_onboarding_update', 'a100217ac3a8d3b7a6076e34239d0012') then alter policy user_onboarding_update on public.user_onboarding using ((user_id = auth.uid())) with check ((user_id = auth.uid())); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_orgmates', '730f6d189e4eef7fde84f84e7af684a7') then alter policy user_profiles_select_orgmates on public.user_profiles using ((EXISTS ( SELECT 1 FROM (public.organization_members me JOIN public.organization_members them ON ((them.organization_id = me.organization_id))) WHERE ((me.user_id = auth.uid()) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id))))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_self', 'fced6467551fd197302c0fbf7098b298') then alter policy user_profiles_select_self on public.user_profiles using ((id = auth.uid())); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_update_self', '7e8f0ccaf39b6f8f4b693541ab982da6') then alter policy user_profiles_update_self on public.user_profiles using ((id = auth.uid())) with check ((id = auth.uid())); end if;
  if pg_temp.at0639('warehouses', 'warehouses_select', '20d05de01b363d6099bab963f4c0ba02') then alter policy warehouses_select on public.warehouses using ((( SELECT public.is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT public.has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), id, 'read'::text)))); end if;
end $$;
select plan(102);
-- Re-pinned by 0583: user_profiles no longer differs between the 0584 rules on and off, so G2, G6 and P13 expect that.
-- Re-pinned by 0586: the organization row needs the code, so G5, P4, P15 and P16 expect that.
-- Re-pinned by 0591: the notifications rule adds notifications to the tables G5 lists.
-- Re-pinned by 0595 to 0602: the rules on tolerance_profiles, saved_views, bins, size scales, suppliers and the role defaults hide those rows from the session, so G4 and G5 expect that.
-- Re-pinned by 0603 to 0612: the rules on categories, locations, organization_modules and warehouses hide those rows from the session, so G5 lists them.

\set orgA '\'a0584000-0000-4000-8000-00000000000a\''
\set orgB '\'a0584000-0000-4000-8000-00000000000b\''
\set own '\'a0584000-0000-4000-8000-0000000000a1\''
\set ea  '\'a0584000-0000-4000-8000-0000000000a2\''
\set nf  '\'a0584000-0000-4000-8000-0000000000a3\''
\set uv  '\'a0584000-0000-4000-8000-0000000000a4\''
\set st  '\'a0584000-0000-4000-8000-0000000000a5\''
\set vw  '\'a0584000-0000-4000-8000-0000000000a6\''
\set sp  '\'a0584000-0000-4000-8000-0000000000a7\''
\set bo  '\'a0584000-0000-4000-8000-0000000000b1\''
\set bx  '\'a0584000-0000-4000-8000-0000000000b2\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || substr(u::text, 35) || '@s6d3.invalid', '{}'::jsonb
  from unnest(array[:own, :ea, :nf, :uv, :st, :vw, :sp, :bo, :bx]::uuid[]) u;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('a0584000-0000-4000-8000-000000000f02', :ea, 'f ea', 'totp', 'verified',   now(), now()),
  ('a0584000-0000-4000-8000-000000000f05', :st, 'f st', 'totp', 'verified',   now(), now()),
  ('a0584000-0000-4000-8000-000000000f12', :bx, 'f bx', 'totp', 'verified',   now(), now()),
  ('a0584000-0000-4000-8000-000000000f04', :uv, 'f uv', 'totp', 'unverified', now(), now());
insert into public.organizations (id, name, slug, plan, access_tier, all_modules_comp) values
  (:orgA, 'S6d3 Org A', 's6d3-org-a', 'free', null, true), (:orgB, 'S6d3 Org B', 's6d3-org-b', 'free', null, true);
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own, 'owner', now()), (:orgA, :ea, 'admin', now()), (:orgA, :nf, 'admin', now()), (:orgA, :uv, 'admin', now()),
  (:orgA, :st, 'staff', now()),  (:orgA, :vw, 'viewer', now()),
  (:orgB, :bo, 'owner', now()),  (:orgB, :bx, 'admin', now());
insert into public.categories (organization_id, name) values (:orgA, 'cat a'), (:orgB, 'cat b');
insert into public.locations (organization_id, name, type) values (:orgA, 'loc a', 'warehouse'), (:orgB, 'loc b', 'warehouse');
insert into public.suppliers (organization_id, name) values (:orgA, 'sup a'), (:orgB, 'sup b');
insert into public.warehouses (organization_id, name, code) values (:orgA, 'wh a', 'WA1'), (:orgB, 'wh b', 'WB1');
insert into public.tolerance_profiles (organization_id) values (:orgA), (:orgB);
insert into public.saved_views (organization_id, user_id, name, scope, is_shared) values
  (:orgA, :st, 'shared a', 'inventory', true), (:orgA, :own, 'private own', 'inventory', false), (:orgB, :bo, 'shared b', 'inventory', true);
insert into public.notifications (organization_id, user_id, type, title) values (:orgA, :ea, 'x', 'n ea'), (:orgA, :st, 'x', 'n st');
insert into public.user_onboarding (user_id) values (:ea), (:st);
insert into public.user_appearance (user_id, theme) values (:ea, 'dark'), (:st, 'light');
insert into public.push_tokens (user_id, token, platform) values (:ea, 'tok-ea', 'ios'), (:st, 'tok-st', 'ios');
insert into public.bins (organization_id, warehouse_id, code, name, bin_type)
  select organization_id, id, 'B1', 'bin', 'storage' from public.warehouses where code in ('WA1', 'WB1');

-- The sessions: label, role, user, aal claim (null: no claim), own organization,
-- the other organization, a target member of the own organization.
create temp table ses (label text primary key, rl text, sub uuid, aal text, org uuid, other uuid, tgt uuid, ord int);
insert into ses values
  ('E1',   'authenticated', :ea, 'aal1', :orgA, :orgB, :vw, 1),
  ('E0',   'authenticated', :ea, null,   :orgA, :orgB, :vw, 2),
  ('E2',   'authenticated', :ea, 'aal2', :orgA, :orgB, :vw, 3),
  ('NF',   'authenticated', :nf, 'aal1', :orgA, :orgB, :vw, 4),
  ('UV',   'authenticated', :uv, 'aal1', :orgA, :orgB, :vw, 5),
  ('ST',   'authenticated', :st, 'aal1', :orgA, :orgB, :vw, 6),
  ('BX',   'authenticated', :bx, 'aal1', :orgB, :orgA, :bo, 7),
  ('ANON', 'anon',          null, null,  :orgA, :orgB, :vw, 8),
  ('SVC',  'service_role',  null, null,  :orgA, :orgB, :vw, 9);
grant select on ses to public;

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- The four new rules removed (for the control runs; only ever inside an undone block).
create function pg_temp.gate_off() returns void language plpgsql as $$
declare n text;
begin
  foreach n in array array['aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete'] loop
    if exists (select 1 from pg_policy where polrelid = 'public.organization_members'::regclass and polname = n) then
      execute format('drop policy %I on public.organization_members', n);
    end if;
  end loop;
end $$;

-- One statement as p_as signed in as p_sub with p_aal (null: no aal claim),
-- after p_prep (as the test superuser) and, when p_gate is false, with the
-- four new rules removed. Always undone. mode 'q': the first column of the
-- first row as text; mode 'w': 'ok:<rows>'. A refusal: 'E' (42501), any other
-- error 'ERR:<sqlstate>'.
create function pg_temp.run(p_as text, p_sub uuid, p_aal text, p_sql text, p_mode text default 'q',
                            p_gate boolean default true, p_prep text default null) returns text language plpgsql as $$
declare v_state text; v_msg text; v text; v_rows bigint; v_claims jsonb;
begin
  begin
    if not p_gate then perform pg_temp.gate_off(); end if;
    if p_prep is not null then execute p_prep; end if;
    v_claims := jsonb_build_object('role', p_as);
    if p_sub is not null then v_claims := v_claims || jsonb_build_object('sub', p_sub); end if;
    if p_aal is not null then v_claims := v_claims || jsonb_build_object('aal', p_aal); end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims', v_claims::text, true);
    perform set_config('role', p_as, true);
    if p_mode = 'q' then
      execute p_sql into v;
      v := coalesce(v, 'null');
    else
      execute p_sql;
      get diagnostics v_rows = row_count;
      v := 'ok:' || v_rows;
    end if;
    raise exception using errcode = 'XX584', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    if v_state <> 'XX584' then v := case when v_state = '42501' then 'E' else 'ERR:' || v_state end; end if;
    if v_state = '42501' then v := 'E:' || v_msg; end if;
  end;
  return v;
end $$;

-- A refusal in short form: E for a refusal, otherwise the rows written.
create function pg_temp.w(p_as text, p_sub uuid, p_aal text, p_sql text, p_gate boolean default true, p_prep text default null)
returns text language plpgsql as $$
declare v text := pg_temp.run(p_as, p_sub, p_aal, p_sql, 'w', p_gate, p_prep);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'E:%' then return 'E'; end if;
  return v;
end $$;

-- The reads of one session, 'own/others/pair/otherorg'.
create function pg_temp.reads(p_label text, p_gate boolean default true) returns text language plpgsql as $$
declare s ses%rowtype;
begin
  select * into s from ses where label = p_label;
  return pg_temp.run(s.rl, s.sub, s.aal, format($q$select count(*) from public.organization_members where user_id = %L$q$, s.sub), 'q', p_gate)
    || '/' || pg_temp.run(s.rl, s.sub, s.aal, format($q$select count(*) from public.organization_members where organization_id = %L and user_id is distinct from %L$q$, s.org, s.sub), 'q', p_gate)
    || '/' || pg_temp.run(s.rl, s.sub, s.aal, format($q$select count(*) from public.organization_members where organization_id in (%L, %L)$q$, s.org, s.other), 'q', p_gate)
    || '/' || pg_temp.run(s.rl, s.sub, s.aal, format($q$select count(*) from public.organization_members where organization_id = %L$q$, s.other), 'q', p_gate);
end $$;

-- The writes of one session: 'update other / update own / delete other / delete own / insert'.
create function pg_temp.writes(p_label text, p_gate boolean default true) returns text language plpgsql as $$
declare s ses%rowtype;
begin
  select * into s from ses where label = p_label;
  return pg_temp.w(s.rl, s.sub, s.aal, format($q$update public.organization_members set is_delivery_driver = true where organization_id = %L and user_id = %L$q$, s.org, s.tgt), p_gate)
    || '/' || pg_temp.w(s.rl, s.sub, s.aal, format($q$update public.organization_members set is_delivery_driver = true where organization_id = %L and user_id = %L$q$, s.org, s.sub), p_gate)
    || '/' || pg_temp.w(s.rl, s.sub, s.aal, format($q$delete from public.organization_members where organization_id = %L and user_id = %L$q$, s.org, s.tgt), p_gate)
    || '/' || pg_temp.w(s.rl, s.sub, s.aal, format($q$delete from public.organization_members where organization_id = %L and user_id = %L$q$, s.org, s.sub), p_gate)
    || '/' || pg_temp.w(s.rl, s.sub, s.aal, format($q$insert into public.organization_members (organization_id, user_id, role, accepted_at) values (%L, 'a0584000-0000-4000-8000-0000000000a7', 'staff', now())$q$, s.org), p_gate);
end $$;

-- The rules of the table as the catalog deparses them (search_path pinned in
-- an undone block, so the text does not depend on the session).
create function pg_temp.pols(p_where text default 'true') returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    execute format($f$select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      from pg_policy pol
     where pol.polrelid = 'public.organization_members'::regclass and %s$f$, p_where) into v;
    raise exception using errcode = 'XX584', message = 'undo';
  exception when sqlstate 'XX584' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for a migration whose name contains p_name
-- and that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%membership_rows_need_the_authenticator_code' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name like '%membership_rows_need_the_authenticator_code' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
create function pg_temp.try_block(p_tag text, p_prep text, p_from text default null, p_to text default null) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_text text := pg_temp.mig(p_tag);
begin
  if p_from is not null then
    if position(p_from in v_text) = 0 then return 'NOT FOUND: ' || p_from; end if;
    v_text := replace(v_text, p_from, p_to);
  end if;
  begin
    perform pg_temp.back0639();
    if p_prep is not null then execute p_prep; end if;
    execute v_text;
    raise exception using errcode = 'XX584', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX584' then return 'ok'; end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':' || v_msg;
end $$;

-- The table locks this backend holds on the public, auth, storage and
-- realtime tables after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text, p_schemas text[]) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_sql is not null then execute p_sql; end if;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p')
       and n.nspname = any (p_schemas)
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XX584', message = 'undo';
  exception when sqlstate 'XX584' then
    null;
  end;
  return v;
end $$;

-- The number of rows each session sees in every table of public that
-- authenticated (or anon) may read, 'table=count' for the non-empty ones,
-- with or without the four new rules.
create function pg_temp.sweep(p_label text, p_gate boolean default true) returns text language plpgsql as $$
declare s ses%rowtype; v text := ''; t text; n bigint; v_claims jsonb;
begin
  select * into s from ses where label = p_label;
  begin
    if not p_gate then perform pg_temp.gate_off(); end if;
    v_claims := jsonb_build_object('role', s.rl);
    if s.sub is not null then v_claims := v_claims || jsonb_build_object('sub', s.sub); end if;
    if s.aal is not null then v_claims := v_claims || jsonb_build_object('aal', s.aal); end if;
    perform set_config('request.jwt.claim.sub', coalesce(s.sub::text, ''), true);
    perform set_config('request.jwt.claims', v_claims::text, true);
    perform set_config('role', s.rl, true);
    for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
              where n.nspname = 'public' and c.relkind in ('r', 'p') and c.relispartition = false
                and has_any_column_privilege(s.rl, c.oid, 'select') order by c.relname
    loop
      begin
        execute format('select count(*) from public.%I', t) into n;
        if n > 0 then v := v || t || '=' || n || ','; end if;
      exception when others then
        v := v || t || '=ERR' || sqlstate || ',';
      end;
    end loop;
    raise exception using errcode = 'XX584', message = 'undo';
  exception when sqlstate 'XX584' then
    null;
  end;
  return v;
end $$;
-- The tables whose counts differ between two sweeps, comma separated.
create function pg_temp.diff(p_a text, p_b text) returns text language sql immutable as $$
  select coalesce(string_agg(coalesce(a.k, b.k), ',' order by coalesce(a.k, b.k)), '')
    from (select split_part(x, '=', 1) k, x from unnest(string_to_array(p_a, ',')) x where x <> '') a
    full join (select split_part(x, '=', 1) k, x from unnest(string_to_array(p_b, ',')) x where x <> '') b on a.k = b.k
   where a.x is distinct from b.x
$$;

-- The answers of the definer helpers that read the table, for one session.
create function pg_temp.helpers(p_label text, p_gate boolean default true) returns text language plpgsql as $$
declare s ses%rowtype; v text;
begin
  select * into s from ses where label = p_label;
  select string_agg(pg_temp.run(s.rl, s.sub, s.aal, q, 'q', p_gate), '|' order by ord)
    into v
    from (values
      (1, format($q$select public.is_org_member(%L)::text$q$, s.org)),
      (2, format($q$select public.is_org_member(%L)::text$q$, s.other)),
      (3, format($q$select public.has_org_role(%L, 'admin')::text$q$, s.org)),
      (4, format($q$select public.has_org_role(%L, 'manager')::text$q$, s.org)),
      (5, format($q$select public.has_permission(%L, 'members:invite')::text$q$, s.org)),
      (6, format($q$select public.has_permission(%L, 'members:remove')::text$q$, s.org)),
      (7, format($q$select coalesce(public.user_org_role(%L), '-')$q$, s.org)),
      (8, $q$select (select count(*) from public.my_warehouse_ids())::text$q$),
      (9, $q$select (select count(*) from public.rls_member_org_ids())::text$q$),
      (10, $q$select (select count(*) from public.rls_manager_org_ids())::text$q$),
      (11, $q$select (select count(*) from public.rls_orgs_with_permission('members:invite'))::text$q$),
      (12, $q$select (select count(*) from public.rls_orgs_with_module('inventory'))::text$q$),
      (13, format($q$select public.caller_is_warehouse_scoped(%L)::text$q$, s.org)),
      (14, $q$select (select count(*) from public.rls_all_warehouses_org_ids())::text$q$),
      (15, $q$select (select count(*) from public.rls_cat_unrestricted_org_ids())::text$q$)
    ) h(ord, q);
  return v;
end $$;

-- ── PART S: the rules ───────────────────────────────────────────────────────
select policies_are('public', 'organization_members',
  array['aal2_gate_delete', 'aal2_gate_insert', 'aal2_gate_select', 'aal2_gate_update',
        'organization_members_delete', 'organization_members_insert', 'organization_members_select', 'organization_members_update'],
  'S1: organization_members carries the four rules it had and the four new ones, and no other');
select is(pg_temp.pols($$pol.polname like 'aal2\_gate%'$$),
          E'aal2_gate_delete|d|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|-\n'
          || E'aal2_gate_insert|a|false|authenticated|-|( SELECT gate.session_meets_mfa() AS session_meets_mfa)\n'
          || E'aal2_gate_select|r|false|authenticated|(( SELECT gate.session_meets_mfa() AS session_meets_mfa) OR (user_id = ( SELECT auth.uid() AS uid)))|-\n'
          || E'aal2_gate_update|w|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)',
  'S2: the four new rules, as the catalog deparses them: restrictive, authenticated, one command each; the select rule adds the own-row term and no write rule does');
select is(md5(pg_temp.pols($$pol.polname not like 'aal2\_gate%'$$)), '9aba96b81e54b73cc82d475fa9f69a3c',
  'S3: the four rules the table already had are the pinned ones (names, commands, roles, both clauses)');
select is(md5(pg_temp.pols()), '27ac2ab4e707a442a5c2c66e6b48a75b',
  'S4: the whole rule set of public.organization_members is the pinned one');
select is((select count(*) from pg_policy pol where pol.polrelid = 'public.organization_members'::regclass and not pol.polpermissive),
          4::bigint,
  'S5: the table carries exactly four restrictive rules, all of the new family');
select is((select relrowsecurity and not relforcerowsecurity from pg_class where oid = 'public.organization_members'::regclass)
          and has_table_privilege('authenticated', 'public.organization_members', 'select')
          and has_table_privilege('authenticated', 'public.organization_members', 'update')
          and has_table_privilege('authenticated', 'public.organization_members', 'delete')
          and not has_table_privilege('authenticated', 'public.organization_members', 'insert'),
          true,
  'S6: row level security is on and not forced; authenticated holds SELECT, UPDATE and DELETE and no INSERT');
select is(has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute')
          and has_schema_privilege('authenticated', 'gate', 'usage')
          and not has_function_privilege('anon', 'gate.session_meets_mfa()', 'execute'),
          true,
  'S7: the helper the rules call is executable by authenticated (and not by anon), and the schema is usable');
select is((select count(*) from supabase_migrations.schema_migrations where name like '%membership_rows_need_the_authenticator_code'), 1::bigint,
  'S8: the CLI recorded the migration once');
select is((select count(*) from pg_description d join pg_policy pol on pol.oid = d.objoid and d.classoid = 'pg_policy'::regclass
            where pol.polrelid = 'public.organization_members'::regclass and pol.polname like 'aal2\_gate%'),
          0::bigint,
  'S9: the new rules carry no comment');
select is((select string_agg(distinct n.nspname || '.' || p.proname, ',' order by n.nspname || '.' || p.proname)
             from pg_policy pol
             join pg_depend d on d.classid = 'pg_policy'::regclass and d.objid = pol.oid and d.refclassid = 'pg_proc'::regclass
             join pg_proc p on p.oid = d.refobjid join pg_namespace n on n.oid = p.pronamespace
            where pol.polrelid = 'public.organization_members'::regclass and pol.polname like 'aal2\_gate%'),
          'auth.uid,gate.session_meets_mfa',
  'S10: the new rules call the helper and auth.uid and nothing else');

-- ── PART C: the cells ───────────────────────────────────────────────────────
-- Control: the sessions as they were (the four new rules removed). E1/E0/E2
-- are one account: with the rules removed they all see the same.
select is(pg_temp.reads('E1', false) || '|' || pg_temp.writes('E1', false), '1/5/6/0|1/1/1/1/E',
  'C0a (control, rules removed): the enrolled admin at aal1 reads its organization and writes as an admin, and INSERT is refused for want of the privilege');
select is(pg_temp.reads('ST', false) || '|' || pg_temp.writes('ST', false), '1/5/6/0|0/0/0/1/E',
  'C0b (control, rules removed): a staff member reads its organization and can only leave it');
select is(pg_temp.reads('E1') , '1/0/1/0',
  'C1: the enrolled admin at aal1 reads one row (its own) and no other member of its organization, and none of the other organization');
select is(pg_temp.reads('E0'), '1/0/1/0',
  'C2: the same account with no level claim at all reads the same one row');
select is(pg_temp.writes('E1'), '0/0/0/0/E',
  'C3: the enrolled admin at aal1 updates nothing (another member''s row or its own), deletes nothing (another member''s row or its own) and INSERT stays refused');
select is(pg_temp.writes('E0'), '0/0/0/0/E',
  'C4: the same with no level claim');
select is(pg_temp.reads('E2') || '|' || pg_temp.writes('E2'), '1/5/6/0|1/1/1/1/E',
  'C5: the same account at aal2 reads its organization''s six rows and writes exactly as an admin did');
select is(pg_temp.reads('E2') || '|' || pg_temp.writes('E2'), pg_temp.reads('E2', false) || '|' || pg_temp.writes('E2', false),
  'C6: at aal2 every cell equals the cell without the new rules');
select is(pg_temp.reads('NF') || '|' || pg_temp.writes('NF'), '1/5/6/0|1/1/1/1/E',
  'C7: an admin with no factor reads its organization and writes as an admin');
select is(pg_temp.reads('NF') || '|' || pg_temp.writes('NF'), pg_temp.reads('NF', false) || '|' || pg_temp.writes('NF', false),
  'C8: for the account with no factor every cell equals the cell without the new rules');
select is(pg_temp.reads('UV') || '|' || pg_temp.writes('UV'), pg_temp.reads('UV', false) || '|' || pg_temp.writes('UV', false),
  'C9: an account with only an unverified factor: every cell equals the cell without the new rules');
select is(pg_temp.reads('UV'), '1/5/6/0',
  'C10: that account reads its organization (the unverified factor owes no code)');
select is(pg_temp.reads('ST'), '1/0/1/0',
  'C11: an enrolled staff member at aal1 reads its own row only');
select is(pg_temp.writes('ST'), '0/0/0/0/E',
  'C12: it can no longer leave the organization (its own delete) while it owes its code');
select is(pg_temp.reads('BX') || '|' || pg_temp.writes('BX'), '1/0/1/0|0/0/0/0/E',
  'C13: an enrolled admin of the other organization at aal1 reads its own row only and writes nothing');
select is(pg_temp.reads('ANON') || '|' || pg_temp.writes('ANON'), pg_temp.reads('ANON', false) || '|' || pg_temp.writes('ANON', false),
  'C14: anon: every cell equals the cell without the new rules');
select is(pg_temp.reads('ANON'), '0/0/0/0',
  'C15: anon reads no membership row');
select is(pg_temp.reads('SVC') || '|' || pg_temp.writes('SVC'), pg_temp.reads('SVC', false) || '|' || pg_temp.writes('SVC', false),
  'C16: the service role: every cell equals the cell without the new rules');
select is(pg_temp.reads('SVC'), '0/6/8/2',
  'C17: the service role reads every row (own rows: none, it carries no user)');
select is(pg_temp.w('service_role', null, null, format($q$insert into public.organization_members (organization_id, user_id, role, accepted_at) values (%L, %L, 'staff', now())$q$, :orgA, :sp)), '1',
  'C18: the service role still inserts a membership row');
select is((select string_agg(label, ',' order by ord) from ses s
            where pg_temp.reads(s.label) = pg_temp.reads(s.label, false) and pg_temp.writes(s.label) = pg_temp.writes(s.label, false)),
          'E2,NF,UV,ANON,SVC',
  'C19: the sessions whose every cell is the same with and without the new rules are exactly the second level, no factor, unverified factor, anon and the service role');
select is((select string_agg(label, ',' order by ord) from ses s
            where pg_temp.reads(s.label) <> pg_temp.reads(s.label, false) and pg_temp.writes(s.label) <> pg_temp.writes(s.label, false)),
          'E1,E0,ST,BX',
  'C20: the sessions whose reads and writes both change are exactly the enrolled accounts at the first level or with no level');

-- ── PART I: the insert rule on its own ──────────────────────────────────────
select is(pg_temp.run('authenticated', :ea, 'aal1',
          format($q$insert into public.organization_members (organization_id, user_id, role, accepted_at) values (%L, %L, 'staff', now())$q$, :orgA, :sp),
          'w', true, 'grant insert on public.organization_members to authenticated; set local session_replication_role = replica') ~ 'aal2_gate_insert', true,
  'I1: with INSERT granted (undone), the enrolled admin at aal1 is refused by aal2_gate_insert');
select is(pg_temp.run('authenticated', :ea, 'aal2',
          format($q$insert into public.organization_members (organization_id, user_id, role, accepted_at) values (%L, %L, 'staff', now())$q$, :orgA, :sp),
          'w', true, 'grant insert on public.organization_members to authenticated; set local session_replication_role = replica') ~ 'aal2_gate_insert', false,
  'I2: with INSERT granted (undone), the same account at aal2 is not refused by that rule');
select is(pg_temp.run('authenticated', :ea, 'aal1',
          format($q$insert into public.organization_members (organization_id, user_id, role, accepted_at) values (%L, %L, 'staff', now())$q$, :orgA, :sp),
          'w', false, 'grant insert on public.organization_members to authenticated; set local session_replication_role = replica') ~ 'aal2_gate_insert', false,
  'I3 (control): with the new rules removed and INSERT granted, the same attempt is not refused by that rule');
select is(pg_temp.run('authenticated', :nf, 'aal1',
          format($q$insert into public.organization_members (organization_id, user_id, role, accepted_at) values (%L, %L, 'staff', now())$q$, :orgA, :sp),
          'w', true, 'grant insert on public.organization_members to authenticated; set local session_replication_role = replica') ~ 'aal2_gate_insert', false,
  'I4: with INSERT granted (undone), an account with no factor is not refused by that rule');

-- ── PART H: the helpers ─────────────────────────────────────────────────────
select is((select string_agg(label, ',' order by ord) from ses s where pg_temp.helpers(s.label) = pg_temp.helpers(s.label, false)),
          'E1,E0,E2,NF,UV,ST,BX,ANON,SVC',
  'H1: for every session, including the ones that owe a code, the helpers answer the same with and without the new rules');
select is(pg_temp.helpers('E1'), 'true|false|true|true|true|true|admin|1|1|1|1|1|false|1|1',
  'H2: what the enrolled admin at aal1 gets from the helpers (it is a member and an admin of its organization, as before)');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'ledger') and p.prosecdef and p.prosrc ~* 'organization_members'
              and has_function_privilege('authenticated', p.oid, 'execute') and pg_get_userbyid(p.proowner) <> 'postgres'),
          0::bigint,
  'H3: every SECURITY DEFINER function that names organization_members and that authenticated may call is owned by postgres');
select is((select relowner = (select oid from pg_roles where rolname = 'postgres') and not relforcerowsecurity
             from pg_class where oid = 'public.organization_members'::regclass),
          true,
  'H4: the table is owned by postgres and row level security is not forced on it, so its owner''s functions read every row');
select is((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'ledger') and p.prosrc ~* 'organization_members' and not p.prosecdef
              and has_function_privilege('authenticated', p.oid, 'execute')
              and p.proname not in ('get_request_context')),
          0::bigint,
  'H5: the only SECURITY INVOKER function that names this table and that authenticated may call is get_request_context (it reads the caller''s own rows)');
select is((select count(*) from pg_trigger t join pg_proc p on p.oid = t.tgfoid
            where not t.tgisinternal and not p.prosecdef and p.prosrc ~* 'organization_members'),
          2::bigint,
  'H6: two SECURITY INVOKER trigger functions name the table (the maintenance guard, the default-organization check); both read it under the caller');

-- ── PART G: the sweep ───────────────────────────────────────────────────────
create temp table sw (label text, gate_on text, gate_off text);
insert into sw select s.label, pg_temp.sweep(s.label), pg_temp.sweep(s.label, false) from ses s;
select is((select string_agg(label, ',' order by label) from sw where gate_on = gate_off), 'ANON,E2,NF,SVC,UV',
  'G1: at the second level, with no factor, with an unverified factor, anon and the service role every table in public answers with the same rows with and without the new rules');
select is((select string_agg(pg_temp.diff(gate_on, gate_off), ';' order by label) from sw where label in ('E1', 'E0', 'ST', 'BX')),
          'organization_members;organization_members;organization_members;organization_members',
  'G2: for an enrolled account at the first level or with no level, the tables whose rows differ are exactly organization_members and user_profiles (the rule for members of one organization)');
select is((select (length(gate_off) - length(replace(gate_off, ',', '')))::int from sw where label = 'E2') >= 14, true,
  'G3 (vacuity): the second-level sweep finds at least fourteen tables with rows, so the sweep is not judging empty tables');
create function pg_temp.cnt(p_sweep text, p_table text) returns text language sql immutable as $$
  select coalesce((select split_part(x, '=', 2) from unnest(string_to_array(p_sweep, ',')) x where split_part(x, '=', 1) = p_table), '0')
$$;
select is((select pg_temp.cnt(gate_on, 'saved_views') || '/' || pg_temp.cnt(gate_off, 'saved_views') || '/' || pg_temp.cnt(gate_on, 'tolerance_profiles') || '/' || pg_temp.cnt(gate_off, 'tolerance_profiles')
             from sw where label = 'E1'),
          '0/0/0/0',
  'G4: the tables whose rules read this table inline for the caller''s own row (saved views, tolerance profiles) show an enrolled account at the first level the same rows with and without the new rules: none, their own rules need the code');
select is((select pg_temp.diff(a.gate_on, b.gate_on) from sw a, sw b where a.label = 'E1' and b.label = 'E2'),
          'bins,categories,locations,notifications,organization_members,organization_modules,organizations,role_default_permissions,saved_views,size_scale_values,size_scales,suppliers,tolerance_profiles,user_profiles,warehouses',
  'G5: the first-level sweep of the enrolled account differs from the same account''s second-level sweep in exactly those fifteen tables');
select is((select split_part(split_part(gate_on, 'user_profiles=', 2), ',', 1) from sw where label = 'E1')
          || '/' || (select split_part(split_part(gate_off, 'user_profiles=', 2), ',', 1) from sw where label = 'E1')
          || '/' || (select split_part(split_part(gate_on, 'user_profiles=', 2), ',', 1) from sw where label = 'E2'),
          '1/1/6',
  'G6: the profiles an enrolled account at the first level reads: its own only (six at the second level)');
select is((select split_part(split_part(gate_on, 'organization_members=', 2), ',', 1) from sw where label = 'E1')
          || '/' || (select split_part(split_part(gate_on, 'organization_members=', 2), ',', 1) from sw where label = 'E2'),
          '1/6',
  'G7: the membership rows the same account reads: its own only (six at the second level)');

-- ── PART P: the paths of a session that owes its code ───────────────────────
create function pg_temp.path(p_sql text, p_gate boolean default true, p_label text default 'E1') returns text language plpgsql as $$
declare s ses%rowtype;
begin
  select * into s from ses where label = p_label;
  return pg_temp.run(s.rl, s.sub, s.aal, replace(replace(p_sql, '#ORG#', s.org::text), '#SUB#', s.sub::text), 'q', p_gate);
end $$;
create function pg_temp.pathw(p_sql text, p_gate boolean default true, p_label text default 'E1') returns text language plpgsql as $$
declare s ses%rowtype;
begin
  select * into s from ses where label = p_label;
  return pg_temp.run(s.rl, s.sub, s.aal, replace(replace(p_sql, '#ORG#', s.org::text), '#SUB#', s.sub::text), 'w', p_gate);
end $$;

select is(pg_temp.path($$select md5(public.get_request_context()::text)$$), pg_temp.path($$select md5(public.get_request_context()::text)$$, false),
  'P1: the request context (the three routes of the code screen and every page before its redirect) is the same answer with and without the new rules');
select is(pg_temp.path($$select (public.get_request_context() -> 'user_id')::text || '/' || jsonb_array_length(public.get_request_context() -> 'memberships')::text
                        || '/' || (public.get_request_context() -> 'memberships' -> 0 ->> 'role')
                        || '/' || (public.get_request_context() -> 'memberships' -> 0 -> 'organization' ->> 'name')
                        || '/' || (public.get_request_context() -> 'profile' ->> 'id')$$),
          '"a0584000-0000-4000-8000-0000000000a2"/1/admin/S6d3 Org A/a0584000-0000-4000-8000-0000000000a2',
  'P2: for the enrolled account at the first level the context holds the profile, one accepted membership with its role and the organization''s name');
select is(pg_temp.path($$select md5(coalesce(string_agg(m.organization_id::text || m.role, ',' order by m.created_at, m.organization_id), 'none'))
                          from public.organization_members m
                         where m.user_id = '#SUB#' and m.accepted_at is not null$$),
          pg_temp.path($$select md5(coalesce(string_agg(m.organization_id::text || m.role, ',' order by m.created_at, m.organization_id), 'none'))
                          from public.organization_members m
                         where m.user_id = '#SUB#' and m.accepted_at is not null$$, false),
  'P3: the membership list of the legacy reads (own rows, accepted, ordered) is the same');
select is(pg_temp.path($$select count(*)::text || '/' || coalesce(max(o.name), '') from public.organization_members m left join public.organizations o on o.id = m.organization_id
                         where m.user_id = '#SUB#' and m.accepted_at is not null$$), '1/',
  'P4: the same list with the organization embedded is one row, the embed empty: the organization row needs the code');
select is(pg_temp.path($$select (select count(*) from public.organization_members where user_id = '#SUB#' and accepted_at is not null limit 1)::text$$), '1',
  'P5: the existence read of the page for a person with no workspace finds the membership');
select is(pg_temp.path($$select coalesce(all_warehouses::text, 'null') from public.organization_members where organization_id = '#ORG#' and user_id = '#SUB#'$$),
          pg_temp.path($$select coalesce(all_warehouses::text, 'null') from public.organization_members where organization_id = '#ORG#' and user_id = '#SUB#'$$, false),
  'P6: the warehouse access read of the member''s own row is the same');
select is(pg_temp.path($$select role from public.organization_members where user_id = '#SUB#' and organization_id = '#ORG#' and accepted_at is not null limit 1$$), 'admin',
  'P7: the named-organization read of the API context finds the role');
select is(pg_temp.pathw($$update public.user_profiles set default_organization_id = '#ORG#' where id = '#SUB#'$$),
          pg_temp.pathw($$update public.user_profiles set default_organization_id = '#ORG#' where id = '#SUB#'$$, false),
  'P8: setting the default organization on its own profile (the trigger reads the own membership row) gives the same answer');
select is(pg_temp.path($$select (select count(*) from public.list_my_sessions())::text$$), pg_temp.path($$select (select count(*) from public.list_my_sessions())::text$$, false),
  'P9: list_my_sessions answers the same');
select is(pg_temp.path($$select public.consume_mfa_recovery_code('x')::text$$), pg_temp.path($$select public.consume_mfa_recovery_code('x')::text$$, false),
  'P10: the recovery-code function (the web''s fallback path) answers the same');
select is(pg_temp.path($$select (select count(*) from public.user_onboarding where user_id = '#SUB#')::text || '/' || (select count(*) from public.user_appearance where user_id = '#SUB#')
                         || '/' || (select count(*) from public.push_tokens where user_id = '#SUB#')$$), '1/1/1',
  'P11: the phone''s own-row reads (onboarding, appearance, push tokens) are untouched');
select is(pg_temp.pathw($$delete from public.push_tokens where user_id = '#SUB#' and token = 'tok-ea'$$), 'ok:1',
  'P12: the phone''s sign-out of another account still deletes its own push token');
select is(pg_temp.path($$select (select count(*) from public.user_profiles)::text$$)
          || '/' || pg_temp.path($$select (select count(*) from public.user_profiles)::text$$, false)
          || '/' || pg_temp.path($$select (select count(*) from public.user_profiles)::text$$, true, 'E2'),
          '1/1/6',
  'P13: what changes for the session that owes its code: it reads its own profile and not its colleagues'' (they were six) and its colleagues'' membership rows, nothing else');
select is(pg_temp.path($$select (select count(*) from public.organizations)::text || '/' || (select count(*) from public.warehouses)::text || '/' || (select count(*) from public.categories)::text
                         || '/' || (select count(*) from public.saved_views)::text || '/' || (select count(*) from public.notifications)::text$$),
          pg_temp.path($$select (select count(*) from public.organizations)::text || '/' || (select count(*) from public.warehouses)::text || '/' || (select count(*) from public.categories)::text
                         || '/' || (select count(*) from public.saved_views)::text || '/' || (select count(*) from public.notifications)::text$$, false),
  'P14: its reads of the organization, warehouses, categories, saved views and notifications are not changed by these rules');
select is(pg_temp.path($$select (select count(*) from public.organization_members m join public.organizations o on o.id = m.organization_id)::text$$), '0',
  'P15: an embed of the organization into the membership rows is empty: the organization row needs the code');
select is(pg_temp.path($$select (select count(*) from public.organizations o join public.organization_members m on m.organization_id = o.id)::text$$), '0',
  'P16: the organization with its members is empty: the organization row needs the code');
select is(pg_temp.path($$select (select count(*) from public.user_profiles p join public.organization_members m on m.user_id = p.id)::text$$), '1',
  'P17: the profile with the membership rows of its organization is the caller''s own');

-- ── PART A: the preflight, lock prelude and post-check, replayed ────────────
select is(pg_temp.mig_count('$pre_membership_gate$') || '/' || pg_temp.mig_count('$lock_membership_gate$') || '/' || pg_temp.mig_count('$post_membership_gate$'),
          '1/1/1',
  'A0: the CLI recorded the preflight, the lock prelude and the post-check once each (this file runs that text)');
select is(pg_temp.try_block('$pre_membership_gate$', null) ~ '^55000:membership_gate_preflight:.*4 aal2_gate rule\(s\) already', true,
  'A1: run again after the migration the preflight stops before changing anything (55000, hint membership_gate_preflight)');
select is(pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off()'), 'ok',
  'A2: on the table as it was before the migration (the four rules removed) the preflight passes');
select is(pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off(); create policy zz_probe on public.organization_members for select to authenticated using (true)') ~ '^55000:membership_gate_preflight:.*drifted',
          true,
  'A3: a rule of any other name on the table makes the preflight stop');
select is(pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off(); drop policy organization_members_select on public.organization_members') ~ '^55000:membership_gate_preflight:.*drifted',
          true,
  'A4: a missing existing rule makes the preflight stop');
select is(pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off(); alter policy organization_members_select on public.organization_members using (true)') ~ '^55000:membership_gate_preflight:.*drifted',
          true,
  'A5: a changed existing rule makes the preflight stop');
select is(pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off(); alter table public.organization_members force row level security') ~ '^55000:membership_gate_preflight:.*drifted',
          true,
  'A6: forced row level security makes the preflight stop');
select is(pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off(); alter table public.organization_members disable row level security') ~ '^55000:membership_gate_preflight:.*drifted',
          true,
  'A7: row level security off makes the preflight stop');
select is(pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off(); revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:membership_gate_preflight:.*cannot call',
          true,
  'A8: a helper that authenticated may not execute makes the preflight stop');
select is(pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off(); revoke usage on schema gate from authenticated') ~ '^55000:membership_gate_preflight:.*USAGE on schema gate',
          true,
  'A9: no USAGE on schema gate for authenticated makes the preflight stop');
select is(pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off(); grant insert on public.organization_members to authenticated') ~ '^55000:membership_gate_preflight:.*privileges',
          true,
  'A10: an INSERT privilege for authenticated makes the preflight stop');
select is(pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off(); revoke delete on public.organization_members from authenticated') ~ '^55000:membership_gate_preflight:.*privileges',
          true,
  'A11: a missing DELETE privilege for authenticated makes the preflight stop');
select is(pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off()', '85bf4ab1b6a710b1', '00000000000000aa') ~ '^55000:membership_gate_preflight:.*drifted \(md5',
          true,
  'A12: a helper whose body is not the one 0571 made makes the preflight stop (its pin, run with another value)');
select is(pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off()', 'r.owner <> ''postgres'' or r.cfg <> ''search_path=""''', 'true') ~ '^55000:membership_gate_preflight:.*posture drifted',
          true,
  'A13: a helper whose posture is not the pinned one makes the preflight stop (its check, run inverted)');
select is(pg_temp.try_block('$pre_membership_gate$', null, 'v_n <> 0', 'false') ~ '^55000:membership_gate_preflight:.*drifted',
          true,
  'A14: with the check for a second run taken out, the pinned rule list still stops a second run (a second line of defence)');
select is(pg_temp.locks_after(pg_temp.mig('$lock_membership_gate$'), array['public', 'auth', 'storage', 'realtime']),
          (select string_agg(x || '=AccessExclusiveLock', ', ' order by x)
             from (select 'public.organization_members' as x
                   union
                   select n.nspname || '.' || c.relname
                     from jsonb_array_elements_text(coalesce(nullif(current_setting('supautils.policy_grants', true), '')::jsonb -> current_user::text, '[]'::jsonb)) t(name)
                     join pg_class c on c.oid = to_regclass(t.name) join pg_namespace n on n.oid = c.relnamespace) e),
  'A15: the lock prelude takes ACCESS EXCLUSIVE on public.organization_members and on every table supautils.policy_grants lists for the role, and on no other table');
select is(pg_temp.try_block('$post_membership_gate$', null), 'ok',
  'A16: the post-check passes on the state the migration leaves');
select is(pg_temp.try_block('$post_membership_gate$', 'select pg_temp.gate_off()') ~ '^55000:membership_gate_postcheck:.*drifted',
          true,
  'A17: the post-check stops on the table without the new rules');
select is(pg_temp.try_block('$post_membership_gate$', 'drop policy aal2_gate_delete on public.organization_members') ~ '^55000:membership_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_membership_gate$', 'drop policy aal2_gate_select on public.organization_members') ~ '^55000:membership_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_membership_gate$', 'drop policy aal2_gate_insert on public.organization_members') ~ '^55000:membership_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_membership_gate$', 'drop policy aal2_gate_update on public.organization_members') ~ '^55000:membership_gate_postcheck:.*drifted',
          true,
  'A18: the post-check stops when any one of the four new rules is missing');
select is(pg_temp.try_block('$post_membership_gate$', 'alter policy aal2_gate_select on public.organization_members using (true)') ~ '^55000:membership_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_membership_gate$', 'alter policy aal2_gate_update on public.organization_members with check (true)') ~ '^55000:membership_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_membership_gate$', 'alter policy aal2_gate_delete on public.organization_members to public') ~ '^55000:membership_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_membership_gate$', 'alter policy aal2_gate_insert on public.organization_members with check ((select auth.uid()) is not null)') ~ '^55000:membership_gate_postcheck:.*drifted',
          true,
  'A19: the post-check stops when a new rule''s clause or role is changed');
select is(pg_temp.try_block('$post_membership_gate$', 'create policy zz_probe on public.organization_members as restrictive for select to authenticated using (true)') ~ '^55000:membership_gate_postcheck:.*drifted'
          and pg_temp.try_block('$post_membership_gate$', 'alter policy organization_members_update on public.organization_members using (true)') ~ '^55000:membership_gate_postcheck:.*drifted',
          true,
  'A20: the post-check stops on an extra rule and on a changed old rule');
select is(pg_temp.try_block('$post_membership_gate$', 'grant insert on public.organization_members to authenticated') ~ '^55000:membership_gate_postcheck:.*privileges drifted'
          and pg_temp.try_block('$post_membership_gate$', 'revoke execute on function gate.session_meets_mfa() from authenticated') ~ '^55000:membership_gate_postcheck:.*helper grants drifted',
          true,
  'A21: the post-check stops on an INSERT privilege and on a helper authenticated may not execute');
select is((select st from supabase_migrations.schema_migrations m, unnest(m.statements) with ordinality u(st, n)
            where m.name like '%membership_rows_need_the_authenticator_code' order by n desc limit 1) like '%reset lock_timeout%',
          true,
  'A22: the last recorded statement resets lock_timeout');
select is(pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off(); ' || 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:membership_gate_preflight:.*factor_read_state\(\) answers blind, not ok'
          and pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off(); ' || 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''catalog''::text$b$') ~ '^55000:membership_gate_preflight:.*answers catalog, not ok'
          and pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off(); drop function gate.factor_read_state()') ~ '^55000:membership_gate_preflight:.*factor_read_state\(\) missing'
          and pg_temp.try_block('$pre_membership_gate$', 'select pg_temp.gate_off(); ' || 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''ok''::text$b$') = 'ok',
          true,
  'A23: the preflight stops (55000, hint membership_gate_preflight, the state named) when gate.factor_read_state() answers blind or catalog or is missing, and passes when it answers ok (the function is replaced inside the undone block)');
select is(pg_temp.try_block('$post_membership_gate$', 'create or replace function gate.factor_read_state() returns text language sql as $b$select ''blind''::text$b$') ~ '^55000:membership_gate_postcheck:.*answers blind, not ok'
          and pg_temp.try_block('$post_membership_gate$', 'drop function gate.factor_read_state()') ~ '^55000:membership_gate_postcheck:.*factor_read_state\(\) missing'
          and pg_temp.try_block('$post_membership_gate$', null) = 'ok',
          true,
  'A24: the post-check stops on the same states and passes when the state is ok');

-- ── PART M: mutation controls (undone) ──────────────────────────────────────
select is(pg_temp.run('authenticated', :ea, 'aal1', format($q$select count(*) from public.organization_members where organization_id = %L$q$, :orgA), 'q', true,
                      $m$alter policy aal2_gate_select on public.organization_members using ((select gate.session_meets_mfa()))$m$),
          '0',
  'M1: with the own-row term taken out of the select rule, the enrolled account at aal1 reads no row (the term is what keeps its own row)');
select is(pg_temp.run('authenticated', :ea, 'aal1', format($q$select count(*) from public.organization_members where organization_id = %L$q$, :orgA), 'q', true,
                      $m$alter policy aal2_gate_select on public.organization_members using ((select gate.session_meets_mfa()) or organization_members.organization_id is not null)$m$),
          '6',
  'M2: with a term that is true for any row in place of the own-row term, it reads all six (the own-row term is what refuses the others)');
select is(pg_temp.w('authenticated', :ea, 'aal1', format($q$update public.organization_members set is_delivery_driver = true where organization_id = %L and user_id = %L$q$, :orgA, :ea), true,
                    $m$alter policy aal2_gate_update on public.organization_members using ((select gate.session_meets_mfa()) or organization_members.user_id = (select auth.uid())) with check ((select gate.session_meets_mfa()) or organization_members.user_id = (select auth.uid()))$m$),
          '1',
  'M3: with the own-row term added to the update rule, the enrolled account at aal1 updates its own row (so the write rule must stay strict)');
select is(pg_temp.w('authenticated', :ea, 'aal1', format($q$delete from public.organization_members where organization_id = %L and user_id = %L$q$, :orgA, :ea), true,
                    $m$alter policy aal2_gate_delete on public.organization_members using ((select gate.session_meets_mfa()) or organization_members.user_id = (select auth.uid()))$m$),
          '1',
  'M4: with the own-row term added to the delete rule, the enrolled account at aal1 deletes its own row (so the write rule must stay strict)');
select is(pg_temp.reads('E1') || '|' || pg_temp.run('authenticated', :ea, 'aal1', format($q$select count(*) from public.organization_members where organization_id = %L$q$, :orgA), 'q', true,
          $m$drop policy aal2_gate_select on public.organization_members; create policy aal2_gate_select on public.organization_members for select to authenticated using ((select gate.session_meets_mfa()) or organization_members.user_id = (select auth.uid()))$m$),
          '1/0/1/0|6',
  'M5: with the select rule permissive instead of restrictive, the enrolled account at aal1 reads all six rows (restrictive is what combines it with the old rule by AND)');
select is(pg_temp.w('authenticated', :ea, 'aal1', format($q$update public.organization_members set is_delivery_driver = true where organization_id = %L and user_id = %L$q$, :orgA, :ea), true,
                    $m$drop policy aal2_gate_update on public.organization_members$m$),
          '1',
  'M6: with the update rule missing, the enrolled account at aal1 updates its own row');
select is(pg_temp.w('authenticated', :ea, 'aal1', format($q$delete from public.organization_members where organization_id = %L and user_id = %L$q$, :orgA, :ea), true,
                    $m$drop policy aal2_gate_delete on public.organization_members$m$),
          '1',
  'M7: with the delete rule missing, the enrolled account at aal1 deletes its own row');
select is(pg_temp.run('authenticated', :ea, 'aal1',
          format($q$insert into public.organization_members (organization_id, user_id, role, accepted_at) values (%L, %L, 'staff', now())$q$, :orgA, :sp),
          'w', true, 'grant insert on public.organization_members to authenticated; set local session_replication_role = replica; drop policy aal2_gate_insert on public.organization_members') ~ 'aal2_gate_insert', false,
  'M8: with the insert rule missing (and INSERT granted) the enrolled account at aal1 is no longer refused by it');
select is(pg_temp.run('authenticated', :ea, 'aal2', format($q$select count(*) from public.organization_members where organization_id = %L$q$, :orgA), 'q', true,
                      $m$alter policy aal2_gate_select on public.organization_members using ((select gate.session_meets_mfa()) and organization_members.user_id = (select auth.uid()))$m$),
          '1',
  'M9: with the own-row term joined by AND, even the session at aal2 reads only its own row (the OR is what lets the other sessions through)');

-- ── PART Z: nothing changed ─────────────────────────────────────────────────
select is(md5(pg_temp.pols()), '27ac2ab4e707a442a5c2c66e6b48a75b',
  'Z1: after every undone attempt the rule set is still the pinned one');
select is((select count(*) from public.organization_members where organization_id in (:orgA, :orgB)), 8::bigint,
  'Z2: after every undone attempt the fixture rows are all there');

select * from finish();
rollback;
