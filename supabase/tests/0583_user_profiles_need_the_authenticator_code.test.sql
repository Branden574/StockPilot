-- supabase/tests/0583_user_profiles_need_the_authenticator_code.test.sql
-- Proves migration 0583: four RESTRICTIVE rules on public.user_profiles.
--
-- A request on the table is accepted by the four rules only when its session
-- has met its account's sign-in factors (gate.session_meets_mfa()); the
-- select rule also accepts the account's own row. The table's three existing
-- rules, its grants, triggers and rows are as before.
--
-- NUMBER: no check reads 0583. The statements of the migration are found by
-- its name (user_profiles_need_the_authenticator_code) and its blocks by
-- their tags, so the file can move to another number unchanged.
--
-- PART T  (T1-T14)   The catalog: the seven rules exactly (names, commands,
--                    kind, roles, deparsed text), row level security, the
--                    grants and triggers as they were, the helper's grants.
-- PART M  (M1-M43)   The matrix: six kinds of session (enrolled at the first
--                    level, enrolled with no level claim, enrolled at the
--                    second level, only an unverified factor, no factor,
--                    anon) and the service role, for select of the own row,
--                    select of a co-member's row, select of another
--                    organization's row, insert, update and delete.
--                    Insert and delete have no accepting rule on this table,
--                    so each is shown with an accepting rule planted for the
--                    transaction only (and dropped), which is what the gate
--                    narrows.
-- PART K  (K1-K27, K22a)   Kept working for a session that still owes its code: its
--                    own row through every column list the web and the phone
--                    read it by, the request-context function, the disabled
--                    check, the join to its own membership; the paths with no
--                    account (the auth server's own writes through the
--                    triggers, the service role); the triggers on the table
--                    at the second level and with no factor.
-- PART P  (P1-P17)   The preflight, replayed from the recorded statements.
-- PART A  (A1-A11)    The post-check and the closing statement, replayed.
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Fixtures as the test superuser. Every call as an API role runs through
-- pg_temp.run, which sets the role and the claims inside a subtransaction.
-- Synthetic ids and example.test addresses only. Namespace c0583000.
-- begin/rollback.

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
  if pg_temp.at0639('user_profiles', 'user_profiles_select_orgmates', '730f6d189e4eef7fde84f84e7af684a7') then alter policy user_profiles_select_orgmates on public.user_profiles using ((EXISTS ( SELECT 1 FROM (public.organization_members me JOIN public.organization_members them ON ((them.organization_id = me.organization_id))) WHERE ((me.user_id = auth.uid()) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id))))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_self', 'fced6467551fd197302c0fbf7098b298') then alter policy user_profiles_select_self on public.user_profiles using ((id = auth.uid())); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_update_self', '7e8f0ccaf39b6f8f4b693541ab982da6') then alter policy user_profiles_update_self on public.user_profiles using ((id = auth.uid())) with check ((id = auth.uid())); end if;
end $$;
select plan(115);

-- ── Fixture ────────────────────────────────────────────────────────────────
\set org_a '\'c0583000-0000-4000-8000-00000000000a\''
\set org_b '\'c0583000-0000-4000-8000-00000000000b\''
\set enr    '\'c0583000-0000-4000-8000-0000000000a1\''
\set nof    '\'c0583000-0000-4000-8000-0000000000a2\''
\set unv    '\'c0583000-0000-4000-8000-0000000000a3\''
\set dis    '\'c0583000-0000-4000-8000-0000000000a4\''
\set co     '\'c0583000-0000-4000-8000-0000000000a5\''
\set oth    '\'c0583000-0000-4000-8000-0000000000b1\''
\set lone_e '\'c0583000-0000-4000-8000-0000000000c1\''
\set lone_n '\'c0583000-0000-4000-8000-0000000000c2\''

insert into public.organizations (id, name, slug, mfa_policy) values
  (:org_a, 'Org A 0583', 'org-a-0583', 'optional'),
  (:org_b, 'Org B 0583', 'org-b-0583', 'optional');

insert into auth.users (id, email) values
  (:enr,    'enrolled-0583@example.test'),
  (:nof,    'nofactor-0583@example.test'),
  (:unv,    'unverified-0583@example.test'),
  (:dis,    'disabled-0583@example.test'),
  (:co,     'comember-0583@example.test'),
  (:oth,    'other-0583@example.test'),
  (:lone_e, 'lone-enrolled-0583@example.test'),
  (:lone_n, 'lone-nofactor-0583@example.test');

insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('c0583000-0000-4000-8000-000000000101', :enr,    'f enr',    'totp', 'verified',   now(), now()),
  ('c0583000-0000-4000-8000-000000000103', :unv,    'f unv',    'totp', 'unverified', now(), now()),
  ('c0583000-0000-4000-8000-000000000104', :dis,    'f dis',    'totp', 'verified',   now(), now()),
  ('c0583000-0000-4000-8000-000000000108', :oth,    'f oth',    'totp', 'verified',   now(), now()),
  ('c0583000-0000-4000-8000-000000000109', :lone_e, 'f lone e', 'totp', 'verified',   now(), now());

insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:org_a, :enr, 'staff', now()),
  (:org_a, :nof, 'staff', now()),
  (:org_a, :unv, 'staff', now()),
  (:org_a, :dis, 'staff', now()),
  (:org_a, :co,  'staff', now()),
  (:org_b, :oth, 'staff', now());

update public.user_profiles set full_name = 'Name ' || right(id::text, 2) where id::text like 'c0583000%';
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
    raise exception using errcode = 'XX583', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    if v_state = 'XX583' then
      return 'ok:' || (select regexp_replace(sqlerrm, '^undo:', ''));
    end if;
    return 'ERR:' || v_state;
  end;
end $$;

-- A scalar answer as p_as (no undo needed for a read): the text, or ERR:<sqlstate>.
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

-- Rows of user_profiles an API role sees with a condition.
create function pg_temp.seen(p_as text, p_sub uuid, p_aal text, p_where text) returns text language sql as $$
  select pg_temp.val(p_as, p_sub, p_aal, 'select count(*)::text from public.user_profiles where ' || p_where)
$$;
-- An update of one column of one row: rows touched (a refused update touches 0 or errors).
create function pg_temp.upd(p_as text, p_sub uuid, p_aal text, p_target uuid) returns text language sql as $$
  select pg_temp.run(p_as, p_sub, p_aal, format('update public.user_profiles set full_name = %L where id = %L', 'changed by test', p_target))
$$;
-- The row's name, read by the superuser (RLS does not apply to it).
create function pg_temp.nm(p_id uuid) returns text language sql as $$
  select full_name from public.user_profiles where id = p_id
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
      into v from pg_policy pol where pol.polrelid = 'public.user_profiles'::regclass;
    raise exception using errcode = 'XX583', message = 'undo';
  exception when sqlstate 'XX583' then null;
  end;
  return v;
end $$;

select is((select count(*)::int from pg_policy where polrelid = 'public.user_profiles'::regclass), 7,
  'T1: the table has seven rules: its three and the four of this file');
select is((select string_agg(polname, ',' order by polname) from pg_policy where polrelid = 'public.user_profiles'::regclass and not polpermissive),
  'aal2_gate_delete,aal2_gate_insert,aal2_gate_select,aal2_gate_update', 'T2: the four are the table''s only restrictive rules, one per command');
select is((select string_agg(polname || ':' || polcmd::text, ',' order by polname) from pg_policy where polrelid = 'public.user_profiles'::regclass and not polpermissive),
  'aal2_gate_delete:d,aal2_gate_insert:a,aal2_gate_select:r,aal2_gate_update:w', 'T3: delete, insert, select, update: no ALL rule, no command missing');
select is((select string_agg(polname, ',' order by polname) from pg_policy where polrelid = 'public.user_profiles'::regclass and polpermissive),
  'user_profiles_select_orgmates,user_profiles_select_self,user_profiles_update_self', 'T4: the three permissive rules are the ones the table had');
select is((select count(*)::int from pg_policy where polrelid = 'public.user_profiles'::regclass and polroles <> array['authenticated'::regrole::oid]), 0,
  'T5: every rule is for authenticated alone');
select is(pg_temp.rules(),
  E'aal2_gate_delete|d|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|-\n'
  || E'aal2_gate_insert|a|false|authenticated|-|( SELECT gate.session_meets_mfa() AS session_meets_mfa)\n'
  || E'aal2_gate_select|r|false|authenticated|(( SELECT gate.session_meets_mfa() AS session_meets_mfa) OR (id = ( SELECT auth.uid() AS uid)))|-\n'
  || E'aal2_gate_update|w|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)\n'
  || E'user_profiles_select_orgmates|r|true|authenticated|(EXISTS ( SELECT 1\n   FROM (organization_members me\n     JOIN organization_members them ON ((them.organization_id = me.organization_id)))\n  WHERE ((me.user_id = ( SELECT auth.uid() AS uid)) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id))))|-\n'
  || E'user_profiles_select_self|r|true|authenticated|(id = ( SELECT auth.uid() AS uid))|-\n'
  || E'user_profiles_update_self|w|true|authenticated|(id = ( SELECT auth.uid() AS uid))|(id = ( SELECT auth.uid() AS uid))',
  'T6: the seven rules as the catalog deparses them (only the select rule has the own-row term)');
select is((select md5(pg_temp.rules())), md5(pg_temp.rules()), 'T7: control: the deparse is stable between two reads');
select ok((select relrowsecurity and not relforcerowsecurity and pg_get_userbyid(relowner) = 'postgres' from pg_class where oid = 'public.user_profiles'::regclass),
  'T8: row level security on, not forced, owned by postgres');
select is((select string_agg(attname, ',' order by attname) from pg_attribute
            where attrelid = 'public.user_profiles'::regclass and attnum > 0 and not attisdropped
              and has_column_privilege('authenticated', attrelid, attname, 'select')),
  'avatar_url,created_at,default_organization_id,deleted_at,digest_section_cycle_counts,digest_section_low_stock,digest_section_open_pos,disabled_at,email,email_digest_optin,full_name,id,onboarding_dismissed_at,updated_at',
  'T9: authenticated reads the same fourteen columns as before (the grant is by column; the file makes none)');
select ok(not has_table_privilege('authenticated', 'public.user_profiles', 'select'), 'T10: and holds no table-level SELECT');
select is((select string_agg(tgname, ',' order by tgname) from pg_trigger where tgrelid = 'public.user_profiles'::regclass and not tgisinternal),
  'pin_user_profile_disable_flags,pin_user_profile_email,trg_zz_forget_draw_scope,trg_zz_user_profile_default_org,user_profiles_set_updated_at',
  'T11: the five triggers of the table are as before');
select ok(has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute') and has_schema_privilege('authenticated', 'gate', 'usage'),
  'T12: authenticated may call the helper the four rules call');
select ok(not has_function_privilege('anon', 'gate.session_meets_mfa()', 'execute'), 'T13: anon may not (it has no rule here)');
select is((select count(*)::int from pg_class c where c.relname = 'user_profiles' and c.relnamespace = 'public'::regnamespace and c.relrowsecurity), 1,
  'T14: row level security is enabled on the table');

-- ── M. The matrix ──────────────────────────────────────────────────────────
-- Rows are as the superuser sees them first (a control that the cells below
-- are not judging an empty table).
select is((select count(*)::int from public.user_profiles where id::text like 'c0583000%'), 8, 'M0: control: the superuser sees all eight fixture profiles');

-- Select of the own row.
select is(pg_temp.seen('authenticated', :enr::uuid, 'aal1', format('id = %L', :enr)), '1', 'M1: select own row: enrolled at the first level: 1');
select is(pg_temp.seen('authenticated', :enr::uuid, null,   format('id = %L', :enr)), '1', 'M2: select own row: enrolled, no level claim: 1');
select is(pg_temp.seen('authenticated', :enr::uuid, 'aal2', format('id = %L', :enr)), '1', 'M3: select own row: enrolled at the second level: 1');
select is(pg_temp.seen('authenticated', :unv::uuid, 'aal1', format('id = %L', :unv)), '1', 'M4: select own row: only an unverified factor: 1');
select is(pg_temp.seen('authenticated', :nof::uuid, 'aal1', format('id = %L', :nof)), '1', 'M5: select own row: no factor: 1');
select is(pg_temp.seen('anon', null, null, format('id = %L', :enr)), '0', 'M6: select own row: anon: 0');
select is(pg_temp.seen('service_role', null, null, format('id = %L', :enr)), '1', 'M7: select: the service role with no account: 1');

-- Select of a co-member's row (same organization), and of another organization's row.
select is(pg_temp.seen('authenticated', :enr::uuid, 'aal1', format('id = %L', :co)),  '0', 'M8: select a co-member''s row: enrolled at the first level: 0');
select is(pg_temp.seen('authenticated', :enr::uuid, null,   format('id = %L', :co)),  '0', 'M9: select a co-member''s row: enrolled, no level claim: 0');
select is(pg_temp.seen('authenticated', :enr::uuid, 'aal2', format('id = %L', :co)),  '1', 'M10: select a co-member''s row: enrolled at the second level: 1');
select is(pg_temp.seen('authenticated', :unv::uuid, 'aal1', format('id = %L', :co)),  '1', 'M11: select a co-member''s row: only an unverified factor: 1');
select is(pg_temp.seen('authenticated', :nof::uuid, 'aal1', format('id = %L', :co)),  '1', 'M12: select a co-member''s row: no factor: 1');
select is(pg_temp.seen('authenticated', :enr::uuid, 'aal1', 'id::text like ''c0583000%'''), '1', 'M13: the whole table at the first level: its own row only');
select is(pg_temp.seen('authenticated', :enr::uuid, 'aal2', 'id::text like ''c0583000%'''), '5', 'M14: the whole table at the second level: its organization''s five rows (itself, three members, and the disabled member)');
select is(pg_temp.seen('authenticated', :enr::uuid, 'aal2', format('id = %L', :oth)), '0', 'M15: another organization''s row: 0 at the second level');
select is(pg_temp.seen('authenticated', :enr::uuid, 'aal1', format('id = %L', :oth)), '0', 'M16: another organization''s row: 0 at the first level');
select is(pg_temp.seen('authenticated', :oth::uuid, 'aal1', format('id = %L', :oth)), '1', 'M17: another organization''s enrolled member reads its own row at the first level');
select is(pg_temp.seen('authenticated', :oth::uuid, 'aal1', format('id = %L', :enr)), '0', 'M18: and not the first organization''s');

-- Update. The existing rule lets a row be changed only by its own account; the gate adds the level.
select is(pg_temp.upd('authenticated', :enr::uuid, 'aal1', :enr::uuid), 'ok:0', 'M19: update own row: enrolled at the first level: 0 rows');
select is(pg_temp.nm(:enr::uuid), 'Name a1', 'M20: and the name is unchanged');
select is(pg_temp.upd('authenticated', :enr::uuid, null, :enr::uuid), 'ok:0', 'M21: update own row: enrolled, no level claim: 0 rows');
select is(pg_temp.upd('authenticated', :enr::uuid, 'aal2', :enr::uuid), 'ok:1', 'M22: update own row: enrolled at the second level: 1 row');
select is(pg_temp.upd('authenticated', :unv::uuid, 'aal1', :unv::uuid), 'ok:1', 'M23: update own row: only an unverified factor: 1 row');
select is(pg_temp.upd('authenticated', :nof::uuid, 'aal1', :nof::uuid), 'ok:1', 'M24: update own row: no factor: 1 row');
select is(pg_temp.upd('authenticated', :enr::uuid, 'aal2', :co::uuid), 'ok:0', 'M25: update another person''s row: 0 rows at the second level (the existing rule)');
select is(pg_temp.upd('anon', null, null, :enr::uuid), 'ok:0', 'M26: update: anon: 0 rows');
select is(pg_temp.upd('service_role', null, null, :enr::uuid), 'ok:1', 'M27: update: the service role with no account: 1 row');
select is(pg_temp.nm(:enr::uuid), 'Name a1', 'M28: control: every undone attempt left the name as it was');

-- Insert and delete have no accepting rule on this table. Without one they are
-- refused for everyone; the gate is what narrows an accepting rule, so one is
-- planted for this transaction only (and dropped below).
select is(pg_temp.run('authenticated', :lone_e::uuid, 'aal2', format('delete from public.user_profiles where id = %L', :lone_e)), 'ok:0',
  'M29: delete own row with no accepting rule: 0 rows even at the second level (the table has no delete rule)');
select is(pg_temp.run('authenticated', :lone_e::uuid, 'aal2', format('insert into public.user_profiles (id, email) values (%L, %L)', gen_random_uuid(), 'x@example.test')), 'ERR:42501',
  'M30: insert with no accepting rule: refused at the second level (the table has no insert rule)');

create policy zz_plant_insert on public.user_profiles for insert to authenticated with check (true);
create policy zz_plant_delete on public.user_profiles for delete to authenticated using (true);

-- Insert: the own row of an account whose profile is gone (the planted rule accepts any row; the gate decides).
create function pg_temp.ins(p_as text, p_sub uuid, p_aal text) returns text language plpgsql as $$
begin
  delete from public.user_profiles where id = p_sub;
  return pg_temp.run(p_as, p_sub, p_aal, format('insert into public.user_profiles (id, email) values (%L, %L)', p_sub, 'lone@example.test'));
end $$;
create function pg_temp.del(p_as text, p_sub uuid, p_aal text) returns text language plpgsql as $$
begin
  insert into public.user_profiles (id, email) values (p_sub, 'lone@example.test') on conflict do nothing;
  return pg_temp.run(p_as, p_sub, p_aal, format('delete from public.user_profiles where id = %L', p_sub));
end $$;

select is(pg_temp.ins('authenticated', :lone_e::uuid, 'aal1'), 'ERR:42501', 'M31: insert (accepting rule planted): enrolled at the first level, own id: refused');
select is(pg_temp.ins('authenticated', :lone_e::uuid, null),   'ERR:42501', 'M32: insert: enrolled, no level claim: refused');
select is(pg_temp.ins('authenticated', :lone_e::uuid, 'aal2'), 'ok:1',     'M33: insert: enrolled at the second level: accepted');
select is(pg_temp.ins('authenticated', :lone_n::uuid, 'aal1'), 'ok:1',     'M34: insert: no factor: accepted');
select is(pg_temp.ins('anon', :lone_n::uuid, null), 'ERR:42501', 'M35: insert: anon: refused (no rule for anon)');
select is(pg_temp.ins('service_role', :lone_n::uuid, null), 'ok:1', 'M36: insert: the service role: accepted');
select is(pg_temp.del('authenticated', :lone_e::uuid, 'aal1'), 'ok:0', 'M37: delete (accepting rule planted): enrolled at the first level, own row: 0 rows');
select is(pg_temp.del('authenticated', :lone_e::uuid, null),   'ok:0', 'M38: delete: enrolled, no level claim: 0 rows');
select is(pg_temp.del('authenticated', :lone_e::uuid, 'aal2'), 'ok:1', 'M39: delete: enrolled at the second level: 1 row');
select is(pg_temp.del('authenticated', :lone_n::uuid, 'aal1'), 'ok:1', 'M40: delete: no factor: 1 row');
select is(pg_temp.del('anon', :lone_n::uuid, null), 'ok:0', 'M41: delete: anon: 0 rows');
select is(pg_temp.del('service_role', :lone_n::uuid, null), 'ok:1', 'M42: delete: the service role: 1 row');
select is(pg_temp.run('authenticated', :enr::uuid, 'aal1', format('delete from public.user_profiles where id = %L', :co)), 'ok:0',
  'M43: delete another person''s row (accepting rule planted): enrolled at the first level: 0 rows');

drop policy zz_plant_insert on public.user_profiles;
drop policy zz_plant_delete on public.user_profiles;
-- Put the two lone profiles back the way the fixture made them.
insert into public.user_profiles (id, email) values (:lone_e, 'lone-enrolled-0583@example.test'), (:lone_n, 'lone-nofactor-0583@example.test') on conflict do nothing;

-- ── K. Kept working for a session that owes its code ────────────────────────
-- The own row through each column list the readers use (web session loader,
-- account-status check, the phone's account check and profile hook, the
-- membership default-organization read, the digest and notification pages' own
-- columns).
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1', format('select id::text from public.user_profiles where id = %L', :enr)), :enr::text,
  'K1: id alone (the phone''s account check reads id, disabled_at)');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1', format('select (disabled_at is null)::text from public.user_profiles where id = %L', :enr)), 'true',
  'K2: disabled_at of an account that is not disabled: null (it reads as live)');
select is(pg_temp.val('authenticated', :dis::uuid, 'aal1', format('select (disabled_at is not null)::text from public.user_profiles where id = %L', :dis)), 'true',
  'K3: disabled_at of a disabled enrolled account at the first level: the time (so the disabled checks still see it)');
select is(pg_temp.val('authenticated', :dis::uuid, 'aal1', format('select (not exists (select 1 from user_profiles up where up.id = auth.uid() and up.disabled_at is not null))::text')), 'false',
  'K4: the subselect the stored-file rules use, as that account: it still finds its own disabled row (the account stays refused there)');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1', format('select full_name from public.user_profiles where id = %L', :enr)), 'Name a1', 'K5: full_name (phone profile hook, request context)');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1', format('select email::text from public.user_profiles where id = %L', :enr)), 'enrolled-0583@example.test', 'K6: email');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1', format('select count(avatar_url)::text from public.user_profiles where id = %L limit 1', :enr)), '0', 'K7: avatar_url (readable, here null)');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1', format('select default_organization_id::text from public.user_profiles where id = %L limit 1', :enr)), 'null',
  'K8: default_organization_id (the membership choice read; none set here, the row is read)');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1', format('select count(*)::text from public.user_profiles where id = %L and onboarding_dismissed_at is null and created_at is not null', :enr)), '1',
  'K9: onboarding_dismissed_at and created_at of its own row');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1', 'select (public.get_request_context() -> ''profile'' ->> ''email'')'), 'enrolled-0583@example.test',
  'K10: the request context carries the profile of the enrolled first-level session');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1', 'select jsonb_array_length(public.get_request_context() -> ''memberships'')::text'), '1',
  'K11: and its membership');
select is(pg_temp.val('authenticated', :enr::uuid, null, 'select (public.get_request_context() -> ''profile'' ->> ''id'')'), :enr::text,
  'K12: with no level claim too');
select is(pg_temp.val('authenticated', :dis::uuid, 'aal1', 'select (public.get_request_context() -> ''profile'' ->> ''disabled_at'') is not null'), 'true',
  'K13: the request context of a disabled account carries its disabled_at');
-- The join the web's legacy loader and the embeds make from the own membership.
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1',
    format('select count(p.id)::text from public.organization_members m left join public.user_profiles p on p.id = m.user_id where m.user_id = %L', :enr)), '1',
  'K14: the own membership joined to its profile: the profile is there');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal1',
    format('select count(p.id)::text from public.organization_members m left join public.user_profiles p on p.id = m.user_id where m.organization_id = %L', :org_a)), '1',
  'K15: the whole organization''s memberships joined to profiles at the first level: its own profile only (a co-member''s profile does not come back)');
select is(pg_temp.val('authenticated', :enr::uuid, 'aal2',
    format('select count(p.id)::text from public.organization_members m left join public.user_profiles p on p.id = m.user_id where m.organization_id = %L', :org_a)), '5',
  'K16: the same join at the second level: all five profiles');
-- The functions a session that owes its code may call: none of them reads the profile table directly.
select is((select count(*)::int from pg_proc p where p.oid in (
            'public.consume_mfa_recovery_code(text)'::regprocedure, 'public.list_my_sessions()'::regprocedure,
            'public.revoke_my_other_sessions(uuid)'::regprocedure) and p.prosrc ~* 'user_profiles'), 0,
  'K17: the recovery, session-list and other-session functions do not name the table');
select isnt(pg_temp.val('authenticated', :enr::uuid, 'aal1', 'select public.consume_mfa_recovery_code('''')::text'), 'ERR:42501', 'K18: the recovery function answers a first-level session as before (not refused for a rule on this table)');
-- Paths with no account.
select is(pg_temp.run('service_role', null, null, format('update public.user_profiles set disabled_at = now() where id = %L', :co)), 'ok:1', 'K19: the service role disables a profile (the platform console''s write)');
select is(pg_temp.run('service_role', null, null, format('update public.user_profiles set disabled_at = null where id = %L', :co)), 'ok:1', 'K20: and re-enables it');
select is(pg_temp.run('service_role', null, null,
    format('insert into public.user_profiles (id, email) values (%L, %L) on conflict (id) do update set email = excluded.email', :lone_e, 'lone-enrolled-0583@example.test')), 'ok:1',
  'K21: the service role upserts a profile (the team and console create-user writes)');
-- The auth server's own writes, through the triggers, run as their owner.
select is((select string_agg(p.proname || ':' || p.prosecdef::text || ':' || pg_get_userbyid(p.proowner), ',' order by p.proname) from pg_proc p
            where p.proname in ('tg_handle_new_auth_user', 'tg_sync_profile_email_from_auth', 'tg_pin_user_profile_email') and p.pronamespace = 'public'::regnamespace),
  'tg_handle_new_auth_user:true:postgres,tg_pin_user_profile_email:true:postgres,tg_sync_profile_email_from_auth:true:postgres',
  'K22a: the three functions the auth server''s writes fire on this table are SECURITY DEFINER, owned by the table''s owner (not subject to its rules)');
insert into auth.users (id, email) values ('c0583000-0000-4000-8000-0000000000d1', 'created-by-auth-0583@example.test');
select is((select email::text from public.user_profiles where id = 'c0583000-0000-4000-8000-0000000000d1'), 'created-by-auth-0583@example.test',
  'K22: a user created by the auth server gets its profile row (the trigger runs as its owner, past the rules)');
update auth.users set email = 'renamed-by-auth-0583@example.test' where id = 'c0583000-0000-4000-8000-0000000000d1';
select is((select email::text from public.user_profiles where id = 'c0583000-0000-4000-8000-0000000000d1'), 'renamed-by-auth-0583@example.test',
  'K23: an email change made by the auth server reaches the profile row');
-- The triggers of the table, with a session that has met its factors.
select is(pg_temp.run('authenticated', :enr::uuid, 'aal2', format('update public.user_profiles set default_organization_id = %L where id = %L', :org_a, :enr)), 'ok:1',
  'K24: the default-organization trigger (reads the own membership): enrolled at the second level changes it');
select is(pg_temp.run('authenticated', :nof::uuid, 'aal1', format('update public.user_profiles set default_organization_id = %L, avatar_url = %L where id = %L', :org_a, 'https://example.test/a.png', :nof)), 'ok:1',
  'K25: and a member with no factor does');
select is(pg_temp.run('authenticated', :enr::uuid, 'aal1', format('update public.user_profiles set default_organization_id = %L where id = %L', :org_a, :enr)), 'ok:0',
  'K26: enrolled at the first level: nothing changes');
select is(pg_temp.nm(:enr::uuid), 'Name a1', 'K27: control: the superuser still reads the old name (the undone attempts left no change)');

-- ── P. The preflight, replayed from the recorded statements ─────────────────
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'user_profiles_need_the_authenticator_code' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'user_profiles_need_the_authenticator_code' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
-- A block of the migration run again after p_prep, ALWAYS undone: 'ok', or
-- '<sqlstate>:<hint>:<message>'; 'missing' when the CLI recorded no such block.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_blk text := pg_temp.mig(p_tag);
begin
  if v_blk = '' then return 'missing'; end if;
  begin
    perform pg_temp.back0639();
    if p_prep is not null then execute p_prep; end if;
    execute v_blk;
    raise exception using errcode = 'XX583', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX583' then return 'ok'; end if;
  return v_state || ':' || coalesce(v_hint, '') || ':' || coalesce(v_msg, '');
end $$;
-- The state before the migration: the four rules gone.
create function pg_temp.before_state() returns void language plpgsql as $$
begin
  drop policy aal2_gate_select on public.user_profiles;
  drop policy aal2_gate_insert on public.user_profiles;
  drop policy aal2_gate_update on public.user_profiles;
  drop policy aal2_gate_delete on public.user_profiles;
end $$;
create function pg_temp.state() returns text language sql stable as $$
  select md5(pg_temp.rules()
    || (select string_agg(p.oid::regprocedure::text || ':' || md5(p.prosrc) || ':' || coalesce(p.proacl::text, '-') || ':' || coalesce(p.proconfig::text, '-'), '|' order by p.oid::regprocedure::text)
          from pg_proc p where p.oid in ('gate.session_meets_mfa()'::regprocedure, 'gate.factor_read_state()'::regprocedure))
    || (select relrowsecurity::text || relforcerowsecurity::text from pg_class where oid = 'public.user_profiles'::regclass)
    || (select string_agg(a::text, ',' order by a::text) from (select aclexplode(relacl) a from pg_class where oid = 'public.user_profiles'::regclass) x))
$$;
create temp table _snap on commit drop as select pg_temp.state() v;

select is(pg_temp.mig_count('$pre_user_profiles_gate_'), 3::bigint, 'P1: the CLI recorded the preflight in its three blocks, once each (this section runs that text)');
select is(pg_temp.mig_count('$lock_user_profiles_gate$'), 1::bigint, 'P2: and the lock prelude exactly once');
select is(pg_temp.mig_count('$post_user_profiles_gate_'), 3::bigint, 'P3: and the post-check in its three blocks, once each');
select alike(pg_temp.try_block('$pre_user_profiles_gate_', null),
  '55000:user_profiles_gate_preflight:user_profiles_gate_preflight: public.user_profiles(policies) drifted (found md5 %); public.user_profiles has 4 session rule(s) already;',
  'P4: run again after the migration, the preflight stops before changing anything (55000): a second run is refused');
select is(pg_temp.try_block('$pre_user_profiles_gate_', 'set local client_min_messages = warning; select pg_temp.before_state()'), 'ok',
  'P5: on the state before the migration it passes');
select alike(pg_temp.try_block('$pre_user_profiles_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); create policy zz_extra on public.user_profiles for select to authenticated using (true)'),
  '55000:user_profiles_gate_preflight:user_profiles_gate_preflight: public.user_profiles(policies) drifted (found md5 %);',
  'P6: before the migration, with another rule on the table: it stops');
select alike(pg_temp.try_block('$pre_user_profiles_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); alter policy user_profiles_select_self on public.user_profiles using (true)'),
  '55000:user_profiles_gate_preflight:user_profiles_gate_preflight: public.user_profiles(policies) drifted (found md5 %);',
  'P7: before the migration, with an existing rule changed: it stops');
select is(pg_temp.try_block('$pre_user_profiles_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); alter table public.user_profiles force row level security'),
  '55000:user_profiles_gate_preflight:user_profiles_gate_preflight: public.user_profiles drifted (kind r, rls t, forced t, owner postgres);',
  'P8: before the migration, with row level security forced: it stops');
select alike(pg_temp.try_block('$pre_user_profiles_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); '
    || 'create or replace function gate.session_meets_mfa() returns boolean language sql stable security definer set search_path = $q$$q$ as $f$ select true $f$'),
  '55000:user_profiles_gate_preflight:user_profiles_gate_preflight: gate.session_meets_mfa() drifted (md5 ' || md5(' select true ') || ', definer t, volatility s, owner postgres, config search_path="");',
  'P9: the helper as another body: it stops naming the md5');
select is(pg_temp.try_block('$pre_user_profiles_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); revoke execute on function gate.session_meets_mfa() from authenticated'),
  '55000:user_profiles_gate_preflight:user_profiles_gate_preflight: authenticated may not execute gate.session_meets_mfa();',
  'P10: authenticated unable to call the helper (the rules would refuse everyone): it stops');
select is(pg_temp.try_block('$pre_user_profiles_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); revoke usage on schema gate from authenticated'),
  '55000:user_profiles_gate_preflight:user_profiles_gate_preflight: authenticated holds no USAGE on schema gate;',
  'P11: without USAGE on schema gate: it stops');
select is(pg_temp.try_block('$pre_user_profiles_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); revoke select (disabled_at) on public.user_profiles from authenticated'),
  '55000:user_profiles_gate_preflight:user_profiles_gate_preflight: authenticated may not read the columns of the account''s own row;',
  'P12: without the column grant the own row is read through: it stops');
select is(pg_temp.try_block('$pre_user_profiles_gate_', 'set local client_min_messages = warning; select pg_temp.before_state(); drop function gate.factor_read_state()'),
  '55000:user_profiles_gate_preflight:user_profiles_gate_preflight: gate.factor_read_state() missing;',
  'P13: the readiness check missing: it stops');

-- The readiness check (the helper can read the factor table), in its own block.
-- Row security cannot be forced on auth.mfa_factors here (the local role is a
-- superuser, which row security never applies to), so the helper is replaced
-- inside the undone block by one that answers the state under test.
select is(pg_temp.try_block('$pre_user_profiles_gate_c$', null), 'ok', 'P14: the readiness check passes while the helper answers ok');
select alike(pg_temp.try_block('$pre_user_profiles_gate_c$', 'set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language sql as $f$ select ''blind''::text $f$'),
  '55000:user_profiles_gate_preflight:user_profiles_gate_preflight: gate.factor_read_state() answered blind%',
  'P15: a helper that answers blind: it stops, naming the state');
select alike(pg_temp.try_block('$pre_user_profiles_gate_c$', 'set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language plpgsql as $f$ begin raise exception ''boom''; end $f$'),
  '55000:user_profiles_gate_preflight:user_profiles_gate_preflight: gate.factor_read_state() answered error P0001%',
  'P16: a helper that fails: it stops, naming the error');
select alike(pg_temp.try_block('$pre_user_profiles_gate_c$', 'set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language sql as $f$ select null::text $f$'),
  '55000:user_profiles_gate_preflight:user_profiles_gate_preflight: gate.factor_read_state() answered null%',
  'P17: a helper that answers nothing: it stops');

-- ── A. The post-check and the closing statement ────────────────────────────
select is(pg_temp.try_block('$post_user_profiles_gate_', null), 'ok', 'A1: the post-check passes on the migrated state');
select alike(pg_temp.try_block('$post_user_profiles_gate_', 'alter policy aal2_gate_select on public.user_profiles using (true)'),
  '55000:user_profiles_gate_postcheck:user_profiles_gate_postcheck: public.user_profiles(policies) drifted (found md5 %);',
  'A2: with the select rule widened, the post-check stops');
select alike(pg_temp.try_block('$post_user_profiles_gate_', 'drop policy aal2_gate_delete on public.user_profiles'),
  '55000:user_profiles_gate_postcheck:user_profiles_gate_postcheck: public.user_profiles(policies) drifted (found md5 %);',
  'A3: with one rule missing, the post-check stops');
select alike(pg_temp.try_block('$post_user_profiles_gate_', 'alter policy aal2_gate_update on public.user_profiles using (true)'),
  '55000:user_profiles_gate_postcheck:user_profiles_gate_postcheck: public.user_profiles(policies) drifted (found md5 %);',
  'A4: with the update rule widened, the post-check stops');
select alike(pg_temp.try_block('$post_user_profiles_gate_', 'create policy zz_extra on public.user_profiles for update to authenticated using (true)'),
  '55000:user_profiles_gate_postcheck:user_profiles_gate_postcheck: public.user_profiles(policies) drifted (found md5 %);',
  'A5: with another rule on the table, the post-check stops');
select is(pg_temp.try_block('$post_user_profiles_gate_', 'alter table public.user_profiles force row level security'),
  '55000:user_profiles_gate_postcheck:user_profiles_gate_postcheck: public.user_profiles(rls) drifted;',
  'A6: with row level security forced, the post-check stops');
select is(pg_temp.try_block('$post_user_profiles_gate_', 'revoke execute on function gate.session_meets_mfa() from authenticated'),
  '55000:user_profiles_gate_postcheck:user_profiles_gate_postcheck: the helper is not callable by authenticated;',
  'A7: with the helper not callable, the post-check stops');
select is(pg_temp.try_block('$post_user_profiles_gate_c$', null), 'ok', 'A9: the post-check readiness check passes while the helper answers ok');
select alike(pg_temp.try_block('$post_user_profiles_gate_c$', 'set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language sql as $f$ select ''blind''::text $f$'),
  '55000:user_profiles_gate_postcheck:user_profiles_gate_postcheck: gate.factor_read_state() answered blind%',
  'A10: a helper that answers blind: it stops, naming the state');
select alike(pg_temp.try_block('$post_user_profiles_gate_c$', 'set local client_min_messages = warning; create or replace function gate.factor_read_state() returns text language plpgsql as $f$ begin raise exception ''boom''; end $f$'),
  '55000:user_profiles_gate_postcheck:user_profiles_gate_postcheck: gate.factor_read_state() answered error P0001%',
  'A11: a helper that fails: it stops, naming the error');
select is(
  (select lower(btrim(regexp_replace(m.statements[array_upper(m.statements, 1)], '^\s*--[^\n]*\n', '', 'gn'), E' \n\t;'))
     from supabase_migrations.schema_migrations m where m.name = 'user_profiles_need_the_authenticator_code'),
  'reset lock_timeout', 'A8: the last statement resets lock_timeout, so its 900 ms bound does not carry to a later file');

select is(pg_temp.state(), (select v from _snap),
  'Z1: every undone attempt changed nothing (the rules, the helper, the table''s privileges and row level security)');

select * from finish();
rollback;
