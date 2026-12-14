-- supabase/tests/0586_organization_rows_need_the_authenticator_code.test.sql
-- Proves migration 0586: one RESTRICTIVE rule, aal2_gate, FOR ALL TO
-- authenticated, on public.organizations.
--
-- A request on the table is accepted by the rule only when its session has met
-- its account's sign-in factors (gate.session_meets_mfa()); there is no
-- exception for the account's own organization. The table's three existing
-- rules, its grants, triggers and rows are as before. The four fields a session
-- that owes its code needs about its own organization reach it through
-- public.get_request_context() (0582).
--
-- NUMBER: no check reads 0586. The statements of the migration are found by
-- its name (organization_rows_need_the_authenticator_code) and its blocks by
-- their tags, so the file can move to another number unchanged.
--
-- PART T  The catalog: the four rules exactly, row level security, the
--         grants and triggers as they were, the helper's grants.
-- PART M  The matrix: kinds of session (enrolled at the first level, enrolled
--         with no level claim, enrolled at the second level, only an
--         unverified factor, no factor, anon) and the service role, for
--         select of the own organization and of another, update, delete and
--         insert (an accepting rule is planted for the transaction only where
--         the table has none).
-- PART K  Kept working: the request context for a session that owes its code
--         (the four fields of its own organizations, nothing of another), the
--         same function at the second level, with no factor and with an
--         unverified factor (every field), embeds, the sign-in policy trigger
--         with the rule (an administrator at the second level still changes
--         the policy), the service role, anon.
-- PART P  The preflight, replayed from the recorded statements.
-- PART A  The post-check and the closing statement, replayed.
-- PART Z  Every undone attempt changed nothing.
--
-- Fixtures as the test superuser. Every call as an API role runs through
-- pg_temp.run, which sets the role and the claims inside a subtransaction.
-- Synthetic ids and example.test addresses only. Namespace c0586000.
-- begin/rollback.

begin;
select plan(124);

-- ── Fixture ────────────────────────────────────────────────────────────────
\set org_a '\'c0586000-0000-4000-8000-00000000000a\''
\set org_b '\'c0586000-0000-4000-8000-00000000000b\''
\set enr    '\'c0586000-0000-4000-8000-0000000000a1\''
\set adm    '\'c0586000-0000-4000-8000-0000000000a2\''
\set own    '\'c0586000-0000-4000-8000-0000000000a3\''
\set nof    '\'c0586000-0000-4000-8000-0000000000a4\''
\set admn   '\'c0586000-0000-4000-8000-0000000000a5\''
\set ownn   '\'c0586000-0000-4000-8000-0000000000a6\''
\set unv    '\'c0586000-0000-4000-8000-0000000000a7\''
\set dis    '\'c0586000-0000-4000-8000-0000000000a8\''
\set both   '\'c0586000-0000-4000-8000-0000000000a9\''
\set oth    '\'c0586000-0000-4000-8000-0000000000b1\''
\set org_c '\'c0586000-0000-4000-8000-00000000000c\''

insert into public.organizations (id, name, slug, mfa_policy, all_modules_comp) values
  (:org_a, 'Org A 0586', 'org-a-0586', 'optional', true),
  (:org_b, 'Org B 0586', 'org-b-0586', 'admins_required', false),
  (:org_c, 'Org C 0586', 'org-c-0586', 'optional', false);

insert into auth.users (id, email) values
  (:enr,  'enrolled-0586@example.test'),
  (:adm,  'enrolled-admin-0586@example.test'),
  (:own,  'enrolled-owner-0586@example.test'),
  (:nof,  'nofactor-0586@example.test'),
  (:admn, 'nofactor-admin-0586@example.test'),
  (:ownn, 'nofactor-owner-0586@example.test'),
  (:unv,  'unverified-0586@example.test'),
  (:dis,  'disabled-0586@example.test'),
  (:both, 'both-0586@example.test'),
  (:oth,  'other-0586@example.test');

insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('c0586000-0000-4000-8000-000000000101', :enr,  'f enr',  'totp', 'verified',   now(), now()),
  ('c0586000-0000-4000-8000-000000000102', :adm,  'f adm',  'totp', 'verified',   now(), now()),
  ('c0586000-0000-4000-8000-000000000103', :own,  'f own',  'totp', 'verified',   now(), now()),
  ('c0586000-0000-4000-8000-000000000107', :unv,  'f unv',  'totp', 'unverified', now(), now()),
  ('c0586000-0000-4000-8000-000000000108', :dis,  'f dis',  'totp', 'verified',   now(), now()),
  ('c0586000-0000-4000-8000-000000000109', :both, 'f both', 'totp', 'verified',   now(), now()),
  ('c0586000-0000-4000-8000-00000000010a', :oth,  'f oth',  'totp', 'verified',   now(), now());

insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:org_a, :enr,  'staff', now()),
  (:org_a, :adm,  'admin', now()),
  (:org_a, :own,  'owner', now()),
  (:org_a, :nof,  'staff', now()),
  (:org_a, :admn, 'admin', now()),
  (:org_a, :ownn, 'owner', now()),
  (:org_a, :unv,  'staff', now()),
  (:org_a, :dis,  'staff', now()),
  (:org_a, :both, 'staff', now() - interval '1 day'),
  (:org_b, :both, 'staff', now()),
  (:org_b, :oth,  'staff', now());

update public.user_profiles set disabled_at = now() where id = :dis;

-- ── Helpers ────────────────────────────────────────────────────────────────
-- One statement as p_as, signed in as p_sub (null: nobody) with an aal claim
-- (null: no aal claim at all), run in a subtransaction that is ALWAYS undone:
-- 'ok:<rows>' (rows touched or returned) or 'ERR:<sqlstate>'. The role and the
-- claims are reset either way.
create function pg_temp.run(p_as text, p_sub uuid, p_aal text, p_sql text) returns text language plpgsql as $$
declare v_state text; v_rows bigint; v_claims jsonb;
begin
  begin
    v_claims := jsonb_build_object('role', p_as);
    if p_sub is not null then v_claims := v_claims || jsonb_build_object('sub', p_sub); end if;
    if p_aal is not null then v_claims := v_claims || jsonb_build_object('aal', p_aal); end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims', v_claims::text, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    raise exception using errcode = 'XX586', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    if v_state = 'XX586' then
      return 'ok:' || (select regexp_replace(sqlerrm, '^undo:', ''));
    end if;
    return 'ERR:' || v_state;
  end;
end $$;

-- A scalar answer as p_as (a statement that changes rows keeps its change in this
-- transaction; the callers below undo it by hand where they must).
create function pg_temp.val(p_as text, p_sub uuid, p_aal text, p_sql text) returns text language plpgsql as $$
declare v_state text; v text; v_claims jsonb;
begin
  begin
    v_claims := jsonb_build_object('role', p_as);
    if p_sub is not null then v_claims := v_claims || jsonb_build_object('sub', p_sub); end if;
    if p_aal is not null then v_claims := v_claims || jsonb_build_object('aal', p_aal); end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims', v_claims::text, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    return 'ERR:' || v_state;
  end;
  return coalesce(v, 'null');
end $$;

-- Rows of organizations an API role sees with a condition.
create function pg_temp.seen(p_as text, p_sub uuid, p_aal text, p_where text) returns text language sql as $$
  select pg_temp.val(p_as, p_sub, p_aal, 'select count(*)::text from public.organizations where ' || p_where)
$$;
-- An update of one column of one row: rows touched (a refused update touches 0 or errors).
create function pg_temp.upd(p_as text, p_sub uuid, p_aal text, p_org uuid, p_set text) returns text language sql as $$
  select pg_temp.run(p_as, p_sub, p_aal, format('update public.organizations set %s where id = %L', p_set, p_org))
$$;
-- The row's column as the superuser reads it (row level security does not apply to it).
create function pg_temp.col(p_org uuid, p_col text) returns text language plpgsql as $$
declare v text;
begin
  execute format('select %I::text from public.organizations where id = %L', p_col, p_org) into v;
  return v;
end $$;
-- The request context's organization object for the membership in p_org, as the caller reads it.
create function pg_temp.ctxorg(p_as text, p_sub uuid, p_aal text, p_org uuid) returns jsonb language plpgsql as $$
declare v text;
begin
  v := pg_temp.val(p_as, p_sub, p_aal, 'select public.get_request_context()::text');
  if v like 'ERR:%' then return to_jsonb(v); end if;
  return (select m -> 'organization' from jsonb_array_elements(v::jsonb -> 'memberships') m where m ->> 'organization_id' = p_org::text);
end $$;
create function pg_temp.keys(j jsonb) returns text language sql immutable as $$
  select case when jsonb_typeof(j) = 'object' then (select string_agg(k, ',' order by k) from jsonb_object_keys(j) k) else coalesce(jsonb_typeof(j), 'none') end
$$;
-- What a session with the whole table readable sees as the organization object (0471's eleven fields), built by the superuser.
create function pg_temp.fullorg(p_org uuid) returns jsonb language sql as $$
  select jsonb_build_object('id', o.id, 'name', o.name, 'logo_url', o.logo_url, 'terminology', o.terminology,
         'mfa_policy', o.mfa_policy, 'timezone', o.timezone, 'nav_overrides', o.nav_overrides,
         'dashboard_layout', o.dashboard_layout, 'order_status_config', o.order_status_config,
         'all_modules_comp', o.all_modules_comp, 'order_catalog_last_hide_at', o.order_catalog_last_hide_at)
    from public.organizations o where o.id = p_org
$$;
create function pg_temp.fourorg(p_org uuid) returns jsonb language sql as $$
  select jsonb_build_object('id', o.id, 'name', o.name, 'mfa_policy', o.mfa_policy, 'all_modules_comp', o.all_modules_comp)
    from public.organizations o where o.id = p_org
$$;

-- ── T. The catalog ─────────────────────────────────────────────────────────
create function pg_temp.rules() returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1) from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v from pg_policy pol where pol.polrelid = 'public.organizations'::regclass;
    raise exception using errcode = 'XX586', message = 'undo';
  exception when sqlstate 'XX586' then null;
  end;
  return v;
end $$;

select is((select count(*)::int from pg_policy where polrelid = 'public.organizations'::regclass), 4,
  'T1: the table has four rules: its three and the one of this file');
select is((select string_agg(polname || ':' || polcmd::text, ',' order by polname) from pg_policy where polrelid = 'public.organizations'::regclass and not polpermissive),
  'aal2_gate:*', 'T2: the one is the table''s only restrictive rule, and it is for all commands');
select is((select string_agg(polname, ',' order by polname) from pg_policy where polrelid = 'public.organizations'::regclass and polpermissive),
  'organizations_delete,organizations_select,organizations_update', 'T3: the three permissive rules are the ones the table had');
select is((select count(*)::int from pg_policy where polrelid = 'public.organizations'::regclass and polroles <> array['authenticated'::regrole::oid]), 0,
  'T4: every rule is for authenticated alone');
select is(pg_temp.rules(),
  E'aal2_gate|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)\n'
  || E'organizations_delete|d|true|authenticated|( SELECT has_org_role(organizations.id, ''owner''::text) AS has_org_role)|-\n'
  || E'organizations_select|r|true|authenticated|( SELECT is_org_member(organizations.id) AS is_org_member)|-\n'
  || E'organizations_update|w|true|authenticated|( SELECT has_org_role(organizations.id, ''admin''::text) AS has_org_role)|( SELECT has_org_role(organizations.id, ''admin''::text) AS has_org_role)',
  'T5: the four rules as the catalog deparses them (the rule has no own-organization term: it is strict)');
select is((select md5(pg_temp.rules())), md5(pg_temp.rules()), 'T6: control: the deparse is stable between two reads');
select ok((select relrowsecurity and not relforcerowsecurity and pg_get_userbyid(relowner) = 'postgres' from pg_class where oid = 'public.organizations'::regclass),
  'T7: row level security on, not forced, owned by postgres');
select is((select string_agg(privilege_type, ',' order by privilege_type) from information_schema.role_table_grants
            where table_schema = 'public' and table_name = 'organizations' and grantee = 'authenticated'),
  'DELETE,INSERT,UPDATE', 'T8: authenticated holds the same four table privileges as before (the file makes no grant)');
select is((select string_agg(tgname, ',' order by tgname) from pg_trigger where tgrelid = 'public.organizations'::regclass and not tgisinternal),
  'organizations_billing_guard,organizations_logo_guard,organizations_mfa_policy_guard,organizations_set_updated_at,trg_seed_org_modules,trg_zz_record_mfa_policy_change',
  'T9: the six triggers of the table are as before, the sign-in policy guard among them');
select ok((select tgenabled = 'O' from pg_trigger where tgrelid = 'public.organizations'::regclass and tgname = 'organizations_mfa_policy_guard'),
  'T10: and the sign-in policy guard is enabled');
select ok(has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute') and has_schema_privilege('authenticated', 'gate', 'usage'),
  'T11: authenticated may call the helper the rule calls');
select ok(not has_function_privilege('anon', 'gate.session_meets_mfa()', 'execute'), 'T12: anon may not (it has no rule here)');

-- ── M. The matrix ──────────────────────────────────────────────────────────
select is((select count(*)::int from public.organizations where id in (:org_a, :org_b)), 2, 'M0: control: the superuser sees both fixture organizations');

-- Select of the own organization, and of another.
select is(pg_temp.seen('authenticated', :enr::uuid, 'aal1', format('id = %L', :org_a)), '0', 'M1: select the own organization: enrolled at the first level: 0 (no own-organization exception)');
select is(pg_temp.seen('authenticated', :enr::uuid, null,   format('id = %L', :org_a)), '0', 'M2: select the own organization: enrolled, no level claim: 0');
select is(pg_temp.seen('authenticated', :enr::uuid, 'aal2', format('id = %L', :org_a)), '1', 'M3: select the own organization: enrolled at the second level: 1');
select is(pg_temp.seen('authenticated', :unv::uuid, 'aal1', format('id = %L', :org_a)), '1', 'M4: select the own organization: only an unverified factor: 1');
select is(pg_temp.seen('authenticated', :nof::uuid, 'aal1', format('id = %L', :org_a)), '1', 'M5: select the own organization: no factor: 1');
select is(pg_temp.seen('anon', null, null, format('id = %L', :org_a)), '0', 'M6: select: anon: 0 (and no error: the health check reads this table as anon and asks for no row)');
select is(pg_temp.seen('service_role', null, null, format('id = %L', :org_a)), '1', 'M7: select: the service role with no account: 1');
select is(pg_temp.seen('authenticated', :enr::uuid, 'aal2', format('id = %L', :org_b)), '0', 'M8: another organization: 0 at the second level (the existing rule)');
select is(pg_temp.seen('authenticated', :enr::uuid, 'aal1', format('id = %L', :org_b)), '0', 'M9: another organization: 0 at the first level');
select is(pg_temp.seen('authenticated', :both::uuid, 'aal1', 'id in (' || quote_literal(:org_a) || ',' || quote_literal(:org_b) || ')'), '0',
  'M10: a member of two organizations, enrolled at the first level: 0 of 2');
select is(pg_temp.seen('authenticated', :both::uuid, 'aal2', 'id in (' || quote_literal(:org_a) || ',' || quote_literal(:org_b) || ')'), '2',
  'M11: the same account at the second level: 2 of 2');
select is(pg_temp.seen('authenticated', :dis::uuid, 'aal1', format('id = %L', :org_a)), '0', 'M12: a disabled enrolled member at the first level: 0');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1', format('select count(*)::text from public.organizations where id = %L and name = %L', :org_a, 'Org A 0586')), '0',
  'M13: a filter on a column of the row finds nothing either (a hidden row is not probed through its columns)');

-- Update. The existing rule lets an administrator change the row; the rule adds the level.
select is(pg_temp.upd('authenticated', :adm::uuid, 'aal1', :org_a::uuid, 'name = ''changed by test'''), 'ok:0', 'M14: update: an enrolled administrator at the first level: 0 rows');
select is(pg_temp.col(:org_a::uuid, 'name'), 'Org A 0586', 'M15: and the name is unchanged');
select is(pg_temp.upd('authenticated', :adm::uuid, null,   :org_a::uuid, 'name = ''changed by test'''), 'ok:0', 'M16: update: an enrolled administrator, no level claim: 0 rows');
select is(pg_temp.upd('authenticated', :adm::uuid, 'aal2', :org_a::uuid, 'name = ''changed by test'''), 'ok:1', 'M17: update: an enrolled administrator at the second level: 1 row');
select is(pg_temp.upd('authenticated', :admn::uuid, 'aal1', :org_a::uuid, 'name = ''changed by test'''), 'ok:1', 'M18: update: an administrator with no factor: 1 row');
select is(pg_temp.upd('authenticated', :enr::uuid, 'aal2', :org_a::uuid, 'name = ''changed by test'''), 'ok:0', 'M19: update by a member who is not an administrator: 0 rows at the second level (the existing rule)');
select is(pg_temp.upd('authenticated', :adm::uuid, 'aal2', :org_b::uuid, 'name = ''changed by test'''), 'ok:0', 'M20: update of another organization: 0 rows at the second level');
select is(pg_temp.upd('anon', null, null, :org_a::uuid, 'name = ''changed by test'''), 'ok:0', 'M21: update: anon: 0 rows (no rule accepts anon)');
select is(pg_temp.upd('service_role', null, null, :org_a::uuid, 'name = ''changed by test'''), 'ok:1', 'M22: update: the service role with no account: 1 row');
select is(pg_temp.col(:org_a::uuid, 'name'), 'Org A 0586', 'M23: control: every undone attempt left the name as it was');
select is(pg_temp.run('authenticated', :adm::uuid, 'aal1', format('update public.organizations set name = %L where id = %L returning id', 'changed by test', :org_a)), 'ok:0',
  'M24: an update with a returning clause finds no row to return');

-- Delete. The existing rule lets an owner remove the organization; the rule adds the level.
select is(pg_temp.run('authenticated', :own::uuid, 'aal1', format('delete from public.organizations where id = %L', :org_a)), 'ok:0', 'M25: delete: an enrolled owner at the first level: 0 rows');
select is(pg_temp.run('authenticated', :own::uuid, null,   format('delete from public.organizations where id = %L', :org_a)), 'ok:0', 'M26: delete: an enrolled owner, no level claim: 0 rows');
select is(pg_temp.run('authenticated', :own::uuid, 'aal2', format('delete from public.organizations where id = %L', :org_a)), 'ERR:42501',
  'M27: delete: an enrolled owner at the second level: the row is reached and the owner-removal guard of the memberships refuses it (as before the rule)');
select is(pg_temp.run('authenticated', :ownn::uuid, 'aal1', format('delete from public.organizations where id = %L', :org_a)), 'ERR:42501',
  'M28: delete: an owner with no factor: the same refusal by that guard (as before the rule)');
select is(pg_temp.run('anon', null, null, format('delete from public.organizations where id = %L', :org_a)), 'ok:0', 'M29: delete: anon: 0 rows');
select is(pg_temp.run('service_role', null, null, format('delete from public.organizations where id = %L', :org_a)), 'ok:1', 'M30: delete: the service role: 1 row');
-- An organization with no member rows is not held by that guard: a select and a delete rule that accept it are planted for the transaction only.
create policy zz_plant_delete on public.organizations for delete to authenticated using (true);
create policy zz_plant_select on public.organizations for select to authenticated using (true);
select is(pg_temp.run('authenticated', :enr::uuid, 'aal1', format('delete from public.organizations where id = %L', :org_c)), 'ok:0', 'M30a: delete (accepting rule planted): enrolled at the first level: 0 rows');
select is(pg_temp.run('authenticated', :enr::uuid, null,   format('delete from public.organizations where id = %L', :org_c)), 'ok:0', 'M30b: delete: enrolled, no level claim: 0 rows');
select is(pg_temp.run('authenticated', :enr::uuid, 'aal2', format('delete from public.organizations where id = %L', :org_c)), 'ok:1', 'M30c: delete: enrolled at the second level: 1 row');
select is(pg_temp.run('authenticated', :nof::uuid, 'aal1', format('delete from public.organizations where id = %L', :org_c)), 'ok:1', 'M30d: delete: no factor: 1 row');
select is(pg_temp.run('authenticated', :unv::uuid, 'aal1', format('delete from public.organizations where id = %L', :org_c)), 'ok:1', 'M30e: delete: only an unverified factor: 1 row');
drop policy zz_plant_delete on public.organizations;
drop policy zz_plant_select on public.organizations;
select is((select count(*)::int from public.organizations where id in (:org_a, :org_b, :org_c)), 3, 'M31: control: every undone delete left the three organizations');

-- Insert. The table has no rule that accepts an insert from a signed-in member.
create function pg_temp.insorg(p_as text, p_sub uuid, p_aal text) returns text language sql as $$
  select pg_temp.run(p_as, p_sub, p_aal, format('insert into public.organizations (name, slug) values (%L, %L)', 'Inserted 0586', 'inserted-0586-' || gen_random_uuid()))
$$;
select is(pg_temp.insorg('authenticated', :own::uuid, 'aal2'), 'ERR:42501', 'M32: insert with no accepting rule: refused at the second level (members create an organization through the service role)');
select is(pg_temp.insorg('authenticated', :ownn::uuid, 'aal1'), 'ERR:42501', 'M33: and with no factor');
select is(pg_temp.insorg('service_role', null, null), 'ok:1', 'M34: the service role inserts');
create policy zz_plant_insert on public.organizations for insert to authenticated with check (true);
select is(pg_temp.insorg('authenticated', :own::uuid, 'aal1'), 'ERR:42501', 'M35: insert (accepting rule planted): enrolled at the first level: refused');
select is(pg_temp.insorg('authenticated', :own::uuid, null),   'ERR:42501', 'M36: insert: enrolled, no level claim: refused');
select is(pg_temp.insorg('authenticated', :own::uuid, 'aal2'), 'ok:1',     'M37: insert: enrolled at the second level: accepted');
select is(pg_temp.insorg('authenticated', :ownn::uuid, 'aal1'), 'ok:1',     'M38: insert: no factor: accepted');
select is(pg_temp.insorg('authenticated', :unv::uuid, 'aal1'), 'ok:1',     'M39: insert: only an unverified factor: accepted');
select is(pg_temp.insorg('anon', null, null), 'ERR:42501', 'M40: insert: anon: refused (no rule for anon)');
drop policy zz_plant_insert on public.organizations;

-- ── K. Kept working ─────────────────────────────────────────────────────────
-- K-ctx: the request context for a session that owes its code.
select is(pg_temp.keys(pg_temp.ctxorg('authenticated', :enr::uuid, 'aal1', :org_a::uuid)), 'all_modules_comp,id,mfa_policy,name',
  'K1: enrolled at the first level: the organization object of its membership holds exactly the four fields');
select is(pg_temp.ctxorg('authenticated', :enr::uuid, 'aal1', :org_a::uuid), pg_temp.fourorg(:org_a::uuid),
  'K2: and their values are those of its own organization (id, name, sign-in policy, all-modules flag)');
select is(pg_temp.ctxorg('authenticated', :enr::uuid, null, :org_a::uuid), pg_temp.fourorg(:org_a::uuid),
  'K3: with no level claim: the same four fields');
select is(pg_temp.ctxorg('authenticated', :enr::uuid, 'aal2', :org_a::uuid), pg_temp.fullorg(:org_a::uuid),
  'K4: at the second level: all eleven fields, exactly as before');
select is(pg_temp.ctxorg('authenticated', :nof::uuid, 'aal1', :org_a::uuid), pg_temp.fullorg(:org_a::uuid),
  'K5: with no factor: all eleven fields');
select is(pg_temp.ctxorg('authenticated', :unv::uuid, 'aal1', :org_a::uuid), pg_temp.fullorg(:org_a::uuid),
  'K6: with only an unverified factor: all eleven fields');
select is(pg_temp.ctxorg('authenticated', :oth::uuid, 'aal1', :org_b::uuid), pg_temp.fourorg(:org_b::uuid),
  'K7: an enrolled member of the other organization gets the other organization''s four fields');
select ok(not (pg_temp.val('authenticated', :enr::uuid, 'aal1', 'select (public.get_request_context() -> ''memberships'')::text') like '%' || :org_b || '%'),
  'K8: the answer of the first organization''s member names nothing of the other organization (its id is not in it)');
select ok(not (pg_temp.val('authenticated', :enr::uuid, 'aal1', 'select (public.get_request_context())::text') like '%Org B 0586%'),
  'K9: nor its name');
select is(pg_temp.val('authenticated', :both::uuid, 'aal1', 'select jsonb_array_length(public.get_request_context() -> ''memberships'')::text'), '2',
  'K10: a member of two organizations at the first level: both memberships come back');
select is((select string_agg(pg_temp.keys(pg_temp.ctxorg('authenticated', :both::uuid, 'aal1', o)), '|' order by o) from unnest(array[:org_a::uuid, :org_b::uuid]) o),
  'all_modules_comp,id,mfa_policy,name|all_modules_comp,id,mfa_policy,name', 'K11: and each carries its own four fields');
select ok(pg_temp.ctxorg('authenticated', :dis::uuid, 'aal1', :org_a::uuid) is null,
  'K12: a disabled account at the first level: no membership comes back at all (as before the rule), so no organization object either');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1', 'select (public.get_request_context() -> ''profile'' ->> ''email'')'), 'enrolled-0586@example.test',
  'K13: the profile of the enrolled first-level session is still in the answer');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1', 'select jsonb_array_length(public.get_request_context() -> ''memberships'')::text'), '1',
  'K14: and its one membership');
select ok(pg_temp.ctxorg('service_role', null, null, :org_a::uuid) is null,
  'K15: the service role with no account: no membership, so no organization object (as before)');
select is(pg_temp.run('anon', null, null, 'select public.get_request_context()::text'), 'ERR:42501', 'K16: anon cannot call the context function (as before)');

-- K-embed: the joins and embeds of the apps.
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1',
    format('select count(o.id)::text from public.organization_members m left join public.organizations o on o.id = m.organization_id where m.user_id = %L', :enr)), '0',
  'K17: the own membership joined to its organization at the first level: no organization row (the sign-in step takes the four fields from the context)');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal2',
    format('select count(o.id)::text from public.organization_members m left join public.organizations o on o.id = m.organization_id where m.user_id = %L', :enr)), '1',
  'K18: the same join at the second level: the organization row');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1', 'select (public.is_org_member(' || quote_literal(:org_a) || '::uuid))::text'), 'true',
  'K19: the membership check the other rules use still says member at the first level (a definer function: it does not read through the rule)');

-- K-trigger: the sign-in policy guard and the rule.
create function pg_temp.setpol(p_as text, p_sub uuid, p_aal text, p_org uuid, p_policy text) returns text language sql as $$
  select pg_temp.run(p_as, p_sub, p_aal, format('update public.organizations set mfa_policy = %L where id = %L', p_policy, p_org))
$$;
select is(pg_temp.setpol('authenticated', :adm::uuid, 'aal2', :org_a::uuid, 'all_required'), 'ok:1', 'K20: an administrator at the second level changes the sign-in policy: accepted by the rule and by the guard');
select is(pg_temp.val('authenticated', :adm::uuid, 'aal2', format('with u as (update public.organizations set mfa_policy = %L where id = %L returning mfa_policy) select mfa_policy from u', 'all_required', :org_a)), 'all_required',
  'K21: and the new policy is what the update returns');
select is(pg_temp.col(:org_a::uuid, 'mfa_policy'), 'all_required', 'K22: and is stored');
update public.organizations set mfa_policy = 'optional' where id = :org_a;
select is(pg_temp.setpol('authenticated', :adm::uuid, 'aal1', :org_a::uuid, 'all_required'), 'ok:0', 'K23: the same change from an enrolled administrator at the first level: 0 rows (the rule hides the row before the guard is reached)');
select is(pg_temp.setpol('authenticated', :admn::uuid, 'aal1', :org_a::uuid, 'all_required'), 'ERR:42501', 'K24: an administrator with no factor at the first level: the guard refuses (42501, as before the rule)');
select is(pg_temp.setpol('authenticated', :admn::uuid, 'aal2', :org_a::uuid, 'all_required'), 'ok:1', 'K25: the same account with an aal2 claim: accepted');
select is(pg_temp.setpol('service_role', null, null, :org_a::uuid, 'all_required'), 'ok:1', 'K26: the service role changes the policy (the guard holds only the API roles)');
select is(pg_temp.setpol('authenticated', :adm::uuid, 'aal2', :org_a::uuid, 'optional'), 'ok:1', 'K27: no change in the policy value needs no level: an update to the same value by an administrator at the second level is accepted');
select is(pg_temp.upd('authenticated', :admn::uuid, 'aal1', :org_a::uuid, 'terminology = ''{"item":"Part"}''::jsonb'), 'ok:1', 'K28: a settings write by an administrator with no factor: accepted');
select is(pg_temp.upd('authenticated', :adm::uuid, 'aal2', :org_a::uuid, 'terminology = ''{"item":"Part"}''::jsonb'), 'ok:1', 'K29: and by an enrolled one at the second level');
select is(pg_temp.col(:org_a::uuid, 'mfa_policy'), 'optional', 'K30: control: the policy is as the fixture made it');
select is(pg_temp.run('authenticated', :adm::uuid, 'aal2', format('update public.organizations set mfa_policy = %L where id = %L', 'all_required', :org_a)), 'ok:1',
  'K31: a policy change at the second level leaves its audit row path working (the record trigger fires inside the same statement)');

-- ── P. The preflight, replayed from the recorded statements ─────────────────
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'organization_rows_need_the_authenticator_code' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'organization_rows_need_the_authenticator_code' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
-- A block of the migration run again after p_prep, ALWAYS undone: 'ok', or
-- '<sqlstate>:<hint>:<message>'; 'missing' when the CLI recorded no such block.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_blk text := pg_temp.mig(p_tag);
begin
  if v_blk = '' then return 'missing'; end if;
  begin
    -- Re-pinned by 0620: the whole-table SELECT of authenticated on organizations is put back inside each undone block (the blocks pin the state before it).
    execute 'grant select on public.organizations to authenticated';
    if p_prep is not null then execute p_prep; end if;
    execute v_blk;
    raise exception using errcode = 'XX586', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX586' then return 'ok'; end if;
  return v_state || ':' || coalesce(v_hint, '') || ':' || coalesce(v_msg, '');
end $$;
-- The state before the migration: the rule gone.
create function pg_temp.before_state() returns void language plpgsql as $$
begin
  drop policy aal2_gate on public.organizations;
end $$;
create function pg_temp.state() returns text language sql stable as $$
  select md5(pg_temp.rules()
    || (select string_agg(p.oid::regprocedure::text || ':' || md5(p.prosrc) || ':' || coalesce(p.proacl::text, '-') || ':' || coalesce(p.proconfig::text, '-'), '|' order by p.oid::regprocedure::text)
          from pg_proc p where p.oid in ('gate.session_meets_mfa()'::regprocedure, 'gate.factor_read_state()'::regprocedure,
                                         'gate.request_context_org(uuid)'::regprocedure, 'public.get_request_context()'::regprocedure))
    || (select relrowsecurity::text || relforcerowsecurity::text from pg_class where oid = 'public.organizations'::regclass)
    || (select string_agg(a::text, ',' order by a::text) from (select aclexplode(relacl) a from pg_class where oid = 'public.organizations'::regclass) x))
$$;
create temp table _snap on commit drop as select pg_temp.state() v;

select is(pg_temp.mig_count('$pre_organizations_gate_'), 3::bigint, 'P1: the CLI recorded the preflight in its three blocks, once each (this section runs that text)');
select is(pg_temp.mig_count('$lock_organizations_gate$'), 1::bigint, 'P2: and the lock prelude exactly once');
select is(pg_temp.mig_count('$post_organizations_gate_'), 3::bigint, 'P3: and the post-check in its three blocks, once each');
select alike(pg_temp.try_block('$pre_organizations_gate_', null),
  '55000:organizations_gate_preflight:organizations_gate_preflight: public.organizations(policies) drifted (found md5 %); public.organizations has 1 session rule(s) already;',
  'P4: run again after the migration, the preflight stops before changing anything (55000): a second run is refused');
select is(pg_temp.try_block('$pre_organizations_gate_', 'set local client_min_messages = warning; select pg_temp.before_state()'), 'ok',
  'P5: on the state before the migration it passes');
select alike(pg_temp.try_block('$pre_organizations_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); create policy zz_extra on public.organizations for select to authenticated using (true)'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: public.organizations(policies) drifted (found md5 %);',
  'P6: before the migration, with another rule on the table: it stops');
select alike(pg_temp.try_block('$pre_organizations_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); alter policy organizations_select on public.organizations using (true)'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: public.organizations(policies) drifted (found md5 %);',
  'P7: before the migration, with an existing rule changed: it stops');
select is(pg_temp.try_block('$pre_organizations_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); alter table public.organizations force row level security'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: public.organizations drifted (kind r, rls t, forced t, owner postgres);',
  'P8: before the migration, with row level security forced: it stops');
select alike(pg_temp.try_block('$pre_organizations_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); '
    || 'create or replace function gate.session_meets_mfa() returns boolean language sql stable security definer set search_path = $q$$q$ as $f$ select true $f$'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: gate.session_meets_mfa() drifted (md5 ' || md5(' select true ') || ', definer t, volatility s, owner postgres, config search_path="");',
  'P9: the helper as another body: it stops naming the md5');
select is(pg_temp.try_block('$pre_organizations_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); revoke execute on function gate.session_meets_mfa() from authenticated'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: authenticated may not execute gate.session_meets_mfa();',
  'P10: authenticated unable to call the helper (the rule would refuse everyone): it stops');
select is(pg_temp.try_block('$pre_organizations_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); revoke usage on schema gate from authenticated'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: authenticated holds no USAGE on schema gate;',
  'P11: without USAGE on schema gate: it stops');
select is(pg_temp.try_block('$pre_organizations_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); revoke execute on function gate.request_context_org(uuid) from authenticated'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: authenticated may not execute gate.request_context_org(uuid);',
  'P12: the four-field function not callable by authenticated: it stops');
select is(pg_temp.try_block('$pre_organizations_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); drop function gate.request_context_org(uuid) cascade'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: gate.request_context_org(uuid) missing;',
  'P13: the four-field function missing (0582 not applied): it stops');
select alike(pg_temp.try_block('$pre_organizations_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); '
    || 'create or replace function public.get_request_context() returns jsonb language plpgsql stable security invoker set search_path = public, pg_temp as $f$ begin return null; end $f$'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: public.get_request_context() drifted (md5 %);',
  'P14: the context function as another body: it stops');
select is(pg_temp.try_block('$pre_organizations_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); drop function gate.factor_read_state()'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: gate.factor_read_state() missing;',
  'P15: the readiness check missing: it stops');
select is(pg_temp.try_block('$pre_organizations_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); alter table public.organizations disable trigger organizations_mfa_policy_guard'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: trigger organizations_mfa_policy_guard drifted (enabled D);',
  'P16: the sign-in policy guard disabled: it stops');
select is(pg_temp.try_block('$pre_organizations_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); revoke insert on public.organizations from authenticated'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: authenticated privileges on public.organizations drifted;',
  'P17: a table privilege of authenticated gone: it stops');

-- The readiness check (the helper can read the factor table), in its own block.
-- Row security cannot be forced on auth.mfa_factors here (the local role is a
-- superuser, which row security never applies to), so the helper is replaced
-- inside the undone block by one that answers the state under test.
select is(pg_temp.try_block('$pre_organizations_gate_c$', null), 'ok', 'P18: the readiness check passes while the helper answers ok');
select alike(pg_temp.try_block('$pre_organizations_gate_c$', 'set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language sql as $f$ select ''blind''::text $f$'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: gate.factor_read_state() answered blind%',
  'P19: a helper that answers blind: it stops, naming the state');
select alike(pg_temp.try_block('$pre_organizations_gate_c$', 'set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language plpgsql as $f$ begin raise exception ''boom''; end $f$'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: gate.factor_read_state() answered error P0001%',
  'P20: a helper that fails: it stops, naming the error');
select alike(pg_temp.try_block('$pre_organizations_gate_c$', 'set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language sql as $f$ select null::text $f$'),
  '55000:organizations_gate_preflight:organizations_gate_preflight: gate.factor_read_state() answered null%',
  'P21: a helper that answers nothing: it stops');

-- ── A. The post-check and the closing statement ────────────────────────────
select is(pg_temp.try_block('$post_organizations_gate_', null), 'ok', 'A1: the post-check passes on the migrated state');
select alike(pg_temp.try_block('$post_organizations_gate_', 'alter policy aal2_gate on public.organizations using (true)'),
  '55000:organizations_gate_postcheck:organizations_gate_postcheck: public.organizations(policies) drifted (found md5 %);',
  'A2: with the rule widened, the post-check stops');
select alike(pg_temp.try_block('$post_organizations_gate_', 'drop policy aal2_gate on public.organizations'),
  '55000:organizations_gate_postcheck:organizations_gate_postcheck: public.organizations(policies) drifted (found md5 %);',
  'A3: with the rule missing, the post-check stops');
select alike(pg_temp.try_block('$post_organizations_gate_', 'alter policy aal2_gate on public.organizations with check (true)'),
  '55000:organizations_gate_postcheck:organizations_gate_postcheck: public.organizations(policies) drifted (found md5 %);',
  'A4: with the check clause widened, the post-check stops');
select alike(pg_temp.try_block('$post_organizations_gate_', 'create policy zz_extra on public.organizations for update to authenticated using (true)'),
  '55000:organizations_gate_postcheck:organizations_gate_postcheck: public.organizations(policies) drifted (found md5 %);',
  'A5: with another rule on the table, the post-check stops');
select is(pg_temp.try_block('$post_organizations_gate_', 'alter table public.organizations force row level security'),
  '55000:organizations_gate_postcheck:organizations_gate_postcheck: public.organizations(rls) drifted;',
  'A6: with row level security forced, the post-check stops');
select is(pg_temp.try_block('$post_organizations_gate_', 'revoke execute on function gate.session_meets_mfa() from authenticated'),
  '55000:organizations_gate_postcheck:organizations_gate_postcheck: the helper or the context function is not callable by authenticated;',
  'A7: with the helper not callable, the post-check stops');
select is(pg_temp.try_block('$post_organizations_gate_', 'alter table public.organizations disable trigger organizations_mfa_policy_guard'),
  '55000:organizations_gate_postcheck:organizations_gate_postcheck: trigger organizations_mfa_policy_guard drifted;',
  'A8: with the sign-in policy guard disabled, the post-check stops');
select is(pg_temp.try_block('$post_organizations_gate_c$', null), 'ok', 'A9: the post-check readiness check passes while the helper answers ok');
select alike(pg_temp.try_block('$post_organizations_gate_c$', 'set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language sql as $f$ select ''blind''::text $f$'),
  '55000:organizations_gate_postcheck:organizations_gate_postcheck: gate.factor_read_state() answered blind%',
  'A10: a helper that answers blind: it stops, naming the state');
select alike(pg_temp.try_block('$post_organizations_gate_c$', 'set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language plpgsql as $f$ begin raise exception ''boom''; end $f$'),
  '55000:organizations_gate_postcheck:organizations_gate_postcheck: gate.factor_read_state() answered error P0001%',
  'A11: a helper that fails: it stops, naming the error');
select is(
  (select lower(btrim(regexp_replace(m.statements[array_upper(m.statements, 1)], '^\s*--[^\n]*\n', '', 'gn'), E' \n\t;'))
     from supabase_migrations.schema_migrations m where m.name = 'organization_rows_need_the_authenticator_code'),
  'reset lock_timeout', 'A12: the last statement resets lock_timeout, so its 900 ms bound does not carry to a later file');
select is(
  (select count(*)::int from supabase_migrations.schema_migrations m, unnest(m.statements) st
    where m.name = 'organization_rows_need_the_authenticator_code'
      and regexp_replace(st, '^(\s*--[^\n]*\n)+', '') ~* '^\s*create policy'),
  1, 'A13: the file creates exactly one rule');

select is(pg_temp.state(), (select v from _snap),
  'Z1: every undone attempt changed nothing (the rules, the functions, the table''s privileges and row level security)');

select * from finish();
rollback;
