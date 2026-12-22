-- supabase/tests/0628_members_without_authenticator_list.test.sql
-- Proves migration 0628: public.members_without_authenticator(organization),
-- the list an admin who holds Invite members reads of the members who have no
-- verified authenticator.
--
-- The rule: the accepted, enabled members of the organization (no disabled
-- account, no support seat, no unaccepted invitation) whose account has no
-- verified factor, each with the member id, account id, role, acceptance time
-- and whether the organization's setting asks that role for an authenticator
-- (everyone under all_required, owners and admins under admins_required, no
-- one under optional). The caller is signed in, is an admin of the
-- organization, holds members:invite there, and passes the same
-- authenticator check the security events reads make. Read only, additive.
--
-- PART F  (F1-F4)   The function: signature, SECURITY DEFINER, search path,
--                   STABLE, comment, grants.
-- PART L  (L1-L8)   The list: who is in it and who is not, per organization.
-- PART A  (A1-A4)   The asked flag, per setting and role.
-- PART R  (R1-R8)   Refusals: no permission, role floor, another
--                   organization, non-member, anon, service role, no
--                   organization, the authenticator check.
-- PART P  (P0-P3)   The migration's own preflight and post-check, replayed.
-- PART X  (X1-X8)   Mutation controls: each term of the rule is the one that
--                   decides.
-- PART Z  (Z1)      Every undone attempt changed nothing.
--
-- Fixtures as the test superuser. Every call as an API role runs through
-- pg_temp.res, which switches role and claims inside a subtransaction that is
-- always undone. Namespace 62800000. Run via `supabase test db` after
-- `supabase db reset`.

begin;
select plan(37);

\set orgA '\'62800000-0000-4000-8000-00000000000a\''
\set orgB '\'62800000-0000-4000-8000-00000000000b\''
\set orgC '\'62800000-0000-4000-8000-00000000000c\''
\set a0 '\'62800000-0000-4000-8000-0000000000a0\''
\set a1 '\'62800000-0000-4000-8000-0000000000a1\''
\set a2 '\'62800000-0000-4000-8000-0000000000a2\''
\set a3 '\'62800000-0000-4000-8000-0000000000a3\''
\set a4 '\'62800000-0000-4000-8000-0000000000a4\''
\set a5 '\'62800000-0000-4000-8000-0000000000a5\''
\set a6 '\'62800000-0000-4000-8000-0000000000a6\''
\set a7 '\'62800000-0000-4000-8000-0000000000a7\''
\set a8 '\'62800000-0000-4000-8000-0000000000a8\''
\set a9 '\'62800000-0000-4000-8000-0000000000a9\''
\set aa '\'62800000-0000-4000-8000-0000000000aa\''
\set ab '\'62800000-0000-4000-8000-0000000000ab\''
\set ac '\'62800000-0000-4000-8000-0000000000ac\''
\set ad '\'62800000-0000-4000-8000-0000000000ad\''
\set b0 '\'62800000-0000-4000-8000-0000000000b0\''
\set b1 '\'62800000-0000-4000-8000-0000000000b1\''
\set b2 '\'62800000-0000-4000-8000-0000000000b2\''
\set b3 '\'62800000-0000-4000-8000-0000000000b3\''
\set c1 '\'62800000-0000-4000-8000-0000000000c1\''
\set c2 '\'62800000-0000-4000-8000-0000000000c2\''
\set d1 '\'62800000-0000-4000-8000-0000000000d1\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || i || '@s131.invalid', '{}'::jsonb
  from unnest(array[:a0, :a1, :a2, :a3, :a4, :a5, :a6, :a7, :a8, :a9, :aa, :ab, :ac, :ad,
                    :b0, :b1, :b2, :b3, :c1, :c2, :d1]::uuid[]) with ordinality as t(u, i);
insert into public.organizations (id, name, slug, mfa_policy) values
  (:orgA, 'S131 Org A', 's131-org-a', 'admins_required'),
  (:orgB, 'S131 Org B', 's131-org-b', 'all_required'),
  (:orgC, 'S131 Org C', 's131-org-c', 'optional');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :a0, 'owner', now() - interval '9 days'),
  (:orgA, :a1, 'admin', now() - interval '8 days'),
  (:orgA, :a2, 'admin', now() - interval '7 days'),
  (:orgA, :a3, 'owner', now() - interval '6 days'),
  (:orgA, :a4, 'admin', now() - interval '5 days'),
  (:orgA, :a5, 'manager', now() - interval '4 days'),
  (:orgA, :a6, 'staff', now() - interval '3 days'),
  (:orgA, :a7, 'viewer', now() - interval '2 days'),
  (:orgA, :a8, 'staff', now() - interval '2 days'),
  (:orgA, :ac, 'staff', now() - interval '2 days'),
  (:orgA, :ad, 'manager', now() - interval '2 days'),
  (:orgB, :b0, 'owner', now() - interval '9 days'),
  (:orgB, :b1, 'admin', now() - interval '8 days'),
  (:orgB, :b2, 'staff', now() - interval '7 days'),
  (:orgB, :b3, 'viewer', now() - interval '6 days'),
  (:orgC, :c1, 'admin', now() - interval '5 days'),
  (:orgC, :c2, 'staff', now() - interval '4 days');
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :a9, 'owner', now() - interval '1 hour', now() + interval '1 hour'),
  (:orgA, :aa, 'owner', now() - interval '3 hours', now() - interval '1 hour');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :ab, 'staff', null);
update public.user_profiles set disabled_at = now() where id = :a8;
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :a2, 'members:invite', false),     -- an admin whose own setting is off
  (:orgA, :ad, 'members:invite', true);      -- a manager granted it: the role floor refuses
insert into public.role_permission_overrides (organization_id, role, permission, granted) values
  (:orgB, 'admin', 'members:invite', false); -- admins of B off, role-wide
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
select gen_random_uuid(), u, 's131 factor ' || st, 'totp', st::auth.factor_status, now(), now()
  from (values (:a0::uuid, 'verified'), (:a1, 'verified'), (:a2, 'verified'), (:a7, 'verified'),
               (:a6, 'unverified'), (:ac, 'unverified'), (:ac, 'verified'),
               (:b0, 'verified'), (:b1, 'verified'), (:ad, 'verified')) v(u, st);

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- The list as p_as with p_sub's claims (level p_aal), always undone: rows as
-- '<last two characters of the account id>:<t|f>' by account id, '-' for no
-- row, or 'ERR:<sqlstate>:<hint>'.
create function pg_temp.res(p_as text, p_sub uuid, p_org uuid, p_aal text default 'aal2',
                            p_proj text default $p$right(w.user_id::text, 2) || ':' || case when w.asked then 't' else 'f' end$p$)
returns text language plpgsql as $$
declare v text; v_state text; v_hint text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', p_aal)::text, true);
    perform set_config('role', p_as, true);
    execute format($q$select coalesce(string_agg(%s, ',' order by w.user_id), '-')
                        from public.members_without_authenticator(%L) w$q$, p_proj, p_org) into v;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XS131', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    if v_state <> 'XS131' then
      v := 'ERR:' || v_state || ':' || coalesce(nullif(v_hint, ''), '-');
    end if;
  end;
  return v;
end $$;

create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'members_without_authenticator_list' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'members_without_authenticator_list' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_hint text;
begin
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XS131', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
  end;
  if v_state = 'XS131' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-');
end $$;

-- One mutant: the function with p_from replaced by p_to (the replacement must
-- change the text), then the list read as p_sub in p_org, ALWAYS undone.
create function pg_temp.mutant(p_from text, p_to text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare v_def text; v_new text; v text;
begin
  v_def := pg_get_functiondef('public.members_without_authenticator(uuid)'::regprocedure);
  v_new := replace(v_def, p_from, p_to);
  if v_new = v_def then
    return 'MUTANT-DID-NOT-APPLY';
  end if;
  begin
    execute v_new;
    v := pg_temp.res('authenticated', p_sub, p_org);
    raise exception using errcode = 'XS131', message = 'undo';
  exception when sqlstate 'XS131' then
    null;
  end;
  return v;
end $$;

-- ═══ PART F: the function ══════════════════════════════════════════════════
select is(
  (select p.oid::regprocedure::text || '|' || pg_get_function_result(p.oid) || '|' || p.prosecdef::text || '|'
          || p.provolatile::text || '|' || coalesce(array_to_string(p.proconfig, ','), '-') || '|'
          || pg_get_userbyid(p.proowner)
     from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'members_without_authenticator'),
  'members_without_authenticator(uuid)|TABLE(member_id uuid, user_id uuid, role text, accepted_at timestamp with time zone, asked boolean)|true|s|search_path=""|postgres',
  'F1: one function, members_without_authenticator(uuid), returning member id, account id, role, acceptance time and the asked flag (no name, no email), SECURITY DEFINER, STABLE, search path empty, owned by postgres');
select is(
  (select string_agg(r || '=' || has_function_privilege(r, 'public.members_without_authenticator(uuid)', 'execute')::text, ' ' order by r)
     from unnest(array['anon', 'authenticated', 'service_role']) r),
  'anon=false authenticated=true service_role=true',
  'F2: anon cannot execute it; the signed-in and service roles can');
select is(
  (select count(*)::text from pg_proc p, aclexplode(p.proacl) a
    where p.oid = 'public.members_without_authenticator(uuid)'::regprocedure and a.grantee = 0),
  '0',
  'F3: PUBLIC holds no execute privilege on it');
select ok(
  (select obj_description('public.members_without_authenticator(uuid)'::regprocedure, 'pg_proc') like 'The members of an organization%'),
  'F4: the function has its comment');

-- ═══ PART L: the list ══════════════════════════════════════════════════════
select is(pg_temp.res('authenticated', :a1::uuid, :orgA::uuid),
  'a3:t,a4:t,a5:f,a6:f',
  'L1: an admin who holds Invite members reads exactly the accepted, enabled members with no verified authenticator (an owner and an admin who asked-for, a manager and a staff member who are not)');
select is(pg_temp.res('authenticated', :a0::uuid, :orgA::uuid),
  'a3:t,a4:t,a5:f,a6:f',
  'L2: the owner reads the same list');
select is(pg_temp.res('authenticated', :a1::uuid, :orgA::uuid) !~ 'a7|ac|a1|a0|a2', 'true',
  'L3: members with a verified authenticator are absent (a viewer; a staff member with an unverified and a verified one; the admin and owner who read; an admin with one)');
select is(pg_temp.res('authenticated', :a1::uuid, :orgA::uuid) ~ 'a6:f', 'true',
  'L4: an unverified authenticator does not count as set up (a6 is listed)');
select is(pg_temp.res('authenticated', :a1::uuid, :orgA::uuid) !~ 'a8|a9|aa|ab', 'true',
  'L5: a disabled account, a live support seat, an expired support seat and an unaccepted invitation are absent');
select is(pg_temp.res('authenticated', :b0::uuid, :orgB::uuid), 'b2:t,b3:t',
  'L6: another organization reads its own members only');
select is(pg_temp.res('authenticated', :b0::uuid, :orgB::uuid) !~ 'a|c', 'true',
  'L7: no member of another organization appears');
select is(
  pg_temp.res('authenticated', :a1::uuid, :orgA::uuid, 'aal2', $p$w.member_id::text || '/' || w.role || '/' || w.accepted_at::text$p$),
  (select string_agg(m.id::text || '/' || m.role || '/' || m.accepted_at::text, ',' order by m.user_id) from public.organization_members m
    where m.organization_id = :orgA and m.user_id in (:a3, :a4, :a5, :a6)),
  'L8: member_id is the id of the membership row, and the role and acceptance time come from it');

-- ═══ PART A: the asked flag ════════════════════════════════════════════════
select is(pg_temp.res('authenticated', :a1::uuid, :orgA::uuid), 'a3:t,a4:t,a5:f,a6:f',
  'A1: admins_required asks owners and admins and not managers or staff');
select is(pg_temp.res('authenticated', :b0::uuid, :orgB::uuid), 'b2:t,b3:t',
  'A2: all_required asks every role (a staff member and a viewer)');
select is(pg_temp.res('authenticated', :c1::uuid, :orgC::uuid), 'c1:f,c2:f',
  'A3: optional asks no one (and an admin with no authenticator may read it, the check asks none under optional)');
select is(pg_temp.res('authenticated', :a1::uuid, :orgA::uuid, 'aal2', $p$pg_typeof(w.asked)::text || ':' || w.asked::text$p$),
  'boolean:true,boolean:true,boolean:false,boolean:false',
  'A4: asked is a boolean column');

-- ═══ PART R: refusals ══════════════════════════════════════════════════════
select is(pg_temp.res('authenticated', :a2::uuid, :orgA::uuid) || ' ' || pg_temp.res('authenticated', :b1::uuid, :orgB::uuid),
  'ERR:42501:- ERR:42501:-',
  'R1: an admin whose own setting is off, and an admin of an organization whose admin role has it off, are refused');
select is(pg_temp.res('authenticated', :a5::uuid, :orgA::uuid) || ' ' || pg_temp.res('authenticated', :ad::uuid, :orgA::uuid)
          || ' ' || pg_temp.res('authenticated', :a6::uuid, :orgA::uuid) || ' ' || pg_temp.res('authenticated', :a7::uuid, :orgA::uuid),
  'ERR:42501:- ERR:42501:- ERR:42501:- ERR:42501:-',
  'R2: a manager, a manager granted the permission, a staff member and a viewer are refused (the role floor stays)');
select is(pg_temp.res('authenticated', :b0::uuid, :orgA::uuid) || ' ' || pg_temp.res('authenticated', :a1::uuid, :orgB::uuid)
          || ' ' || pg_temp.res('authenticated', :d1::uuid, :orgA::uuid),
  'ERR:42501:- ERR:42501:- ERR:42501:-',
  'R3: an admin of another organization and a non-member are refused');
select is(pg_temp.res('anon', null, :orgA::uuid), 'ERR:42501:-',
  'R4: anon is refused');
select is(pg_temp.res('service_role', null, :orgA::uuid) || ' ' || pg_temp.res('authenticated', :a1::uuid, null),
  'ERR:42501:- ERR:42501:-',
  'R5: a call with no signed-in account, and a call with no organization, are refused');
select is(pg_temp.res('authenticated', :a9::uuid, :orgA::uuid) || ' ' || pg_temp.res('authenticated', :aa::uuid, :orgA::uuid)
          || ' ' || pg_temp.res('authenticated', :a8::uuid, :orgA::uuid),
  'ERR:42501:mfa_required ERR:42501:- ERR:42501:-',
  'R6: a live support seat with no authenticator is stopped by the authenticator check; an expired support seat and a disabled account are refused');
select is(pg_temp.res('authenticated', :a1::uuid, :orgA::uuid, 'aal1') || ' ' || pg_temp.res('authenticated', :a4::uuid, :orgA::uuid),
  'ERR:42501:aal2_required ERR:42501:mfa_required',
  'R7: where the setting asks the caller for an authenticator, a password-only session and an admin with none are refused (the security events check)');
select is(pg_temp.res('authenticated', :a3::uuid, :orgA::uuid), 'ERR:42501:mfa_required',
  'R8: an owner with no authenticator is refused where the setting asks one of owners');

-- ═══ PART P: the migration''s own blocks, replayed ═════════════════════════
select is(
  pg_temp.mig_count('$pre628$')::text || '/' || pg_temp.mig_count('$post628$')::text,
  '1/1',
  'P0: the CLI recorded the migration''s preflight and post-check');
select is(pg_temp.try_block('$pre628$', null), '55000:s131_preflight',
  'P1: run again after the migration, the preflight stops before changing anything (55000): the function exists');
select is(pg_temp.try_block('$post628$', null), 'ok',
  'P2: the post-check passes on the state after the migration');
select is(pg_temp.try_block('$post628$', 'grant execute on function public.members_without_authenticator(uuid) to anon'),
  '55000:s131_postcheck',
  'P3: the post-check names a grant to anon as drift (55000)');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
select is(pg_temp.mutant('and p.disabled_at is null', '', :a1::uuid, :orgA::uuid) like '%a8%', 'true',
  'X1: without the disabled-account term the disabled account is listed');
select is(pg_temp.mutant('and m.impersonation_expires_at is null', '', :a1::uuid, :orgA::uuid) ~ 'a9|aa', 'true',
  'X2: without the support-seat term the seats are listed');
select is(pg_temp.mutant('and m.accepted_at is not null', '', :a1::uuid, :orgA::uuid) like '%ab%', 'true',
  'X3: without the accepted term the unaccepted invitation is listed');
select is(pg_temp.mutant('and f.status = ''verified''', '', :a1::uuid, :orgA::uuid), 'a3:t,a4:t,a5:f',
  'X4: counting any factor hides a6 (its unverified factor would count as set up)');
select is(pg_temp.mutant($m$(v_policy = 'all_required' or (v_policy = 'admins_required' and m.role in ('owner', 'admin')))$m$, 'false', :a1::uuid, :orgA::uuid),
  'a3:f,a4:f,a5:f,a6:f',
  'X5: with the asked flag fixed false the owner and admin are no longer marked asked');
select is(pg_temp.mutant('m.organization_id = p_organization_id', 'true', :a1::uuid, :orgA::uuid) like '%b2%', 'true',
  'X6: without the organization term other organizations'' members are listed');
select is(pg_temp.mutant($m$or not coalesce(public.has_permission(p_organization_id, 'members:invite'), false)$m$, '', :a2::uuid, :orgA::uuid) like 'a3%', 'true',
  'X7: without the permission term an admin whose setting is off reads the list');
select is(pg_temp.mutant('perform public.security_events_reader_check(p_organization_id);', '', :a4::uuid, :orgA::uuid) like 'a3%', 'true',
  'X8: without the authenticator check an admin with none reads the list');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.organization_members where organization_id in (:orgA, :orgB, :orgC)),
  '20',
  'Z1: the undone attempts changed no row (the memberships left are the fixture''s)');

select * from finish();
rollback;
