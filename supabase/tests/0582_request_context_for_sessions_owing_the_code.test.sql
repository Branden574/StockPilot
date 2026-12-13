-- supabase/tests/0582_request_context_for_sessions_owing_the_code.test.sql
-- pgTAP proof for migration 0582:
--   gate.request_context_org(uuid) answers four fields (id, name,
--     mfa_policy, all_modules_comp) of an organization, only to a session
--     that has not met its account's sign-in factors and is a member of that
--     organization by public.is_org_member; null for everyone else.
--   public.get_request_context() is 0471's body with one changed expression:
--     the organization is what the caller's row level security lets it read,
--     and only when that answers nothing, the four fields.
-- While the organization row is readable, the answer is 0471's, for every
-- caller, role and level.
--
-- NUMBER: no check reads 0582. A finds the statements the CLI recorded by the
-- migration's name (request_context_for_sessions_owing_the_code) and its
-- blocks by their tags, so the file can move to another number unchanged.
--
-- Run against the schema without the migration (base b26ce7af9, head 0572,
-- scratch stack, 2026-12-13) it fails.
--
-- The reference is 0471's body itself, copied below with the same settings
-- and checked against the md5 0471's own preflight pinned (T0).
--
-- T.  The reference is 0471's body (md5).
-- C.  Nothing visible changes: public.get_request_context() answers exactly
--     what 0471's body answers (key for key, byte for byte as text) for every
--     kind of caller (enrolled at the first level, at the second level, with
--     no level claim; no factor; only an unverified factor; two memberships;
--     disabled; an expired and a live Act-as seat; an invitation; no
--     membership; nobody), as authenticated, as service_role and as the
--     table owner, while organizations is readable.
-- B.  The restated body differs from 0471's only in the one expression; the
--     header (language, volatility, mode, search_path, owner, grants,
--     comment) is 0471's.
-- F.  The new function: catalog facts and exact ACL; its answer for every
--     kind of caller and organization.
-- P.  With a strict gate on organizations (and on the three tables that hold
--     the overrides and modules) planted in this transaction only: the
--     enrolled session at the first level gets profile, memberships and the
--     four fields, no overrides, no modules; at the second level and with no
--     factor it gets today's answer; another organization's member never
--     gets another organization.
-- A.  The preflight and the post-check, replayed from the recorded
--     statements.
-- Z.  Every undone attempt changed nothing.
--
-- Fixtures as the test superuser. Every call runs through pg_temp.run, which
-- sets the role and the claims inside a subtransaction. Synthetic ids and
-- example.test addresses only. Namespace c0582000. begin/rollback.

begin;
select plan(85);
-- Re-pinned by S6p: the session rule is taken out of this transaction before the pins.
do $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.organization_members',
  'public.organization_modules',
  'public.organizations',
  'public.role_permission_overrides',
  'public.user_permission_overrides',
  'public.user_profiles'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

-- ── The reference: 0471's body, verbatim ───────────────────────────────────
create function pg_temp.ref0471()
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $ref$
begin
  -- The caller's id is read once, as (select auth.uid()), where it picks
  -- the rows: see 0471.
  return (
    select jsonb_build_object(
      'user_id', auth.uid(),
      'profile', (
        select jsonb_build_object(
                 'id', p.id,
                 'email', p.email,
                 'full_name', p.full_name,
                 'avatar_url', p.avatar_url,
                 'default_organization_id', p.default_organization_id,
                 'disabled_at', p.disabled_at)
          from public.user_profiles p
         where p.id = (select auth.uid())
      ),
      'memberships', coalesce((
        select jsonb_agg(
                 jsonb_build_object(
                   'organization_id', m.organization_id,
                   'role', m.role,
                   'organization', (
                     select jsonb_build_object(
                              'id', o.id,
                              'name', o.name,
                              'logo_url', o.logo_url,
                              'terminology', o.terminology,
                              'mfa_policy', o.mfa_policy,
                              'timezone', o.timezone,
                              'nav_overrides', o.nav_overrides,
                              'dashboard_layout', o.dashboard_layout,
                              'order_status_config', o.order_status_config,
                              'all_modules_comp', o.all_modules_comp,
                              'order_catalog_last_hide_at', o.order_catalog_last_hide_at)
                       from public.organizations o
                      where o.id = m.organization_id),
                   'role_overrides', coalesce((
                     select jsonb_agg(jsonb_build_object('permission', r.permission, 'granted', r.granted)
                                      order by r.permission)
                       from public.role_permission_overrides r
                      where r.organization_id = m.organization_id
                        and r.role = m.role), '[]'::jsonb),
                   'user_overrides', coalesce((
                     select jsonb_agg(jsonb_build_object('permission', u.permission, 'granted', u.granted)
                                      order by u.permission)
                       from public.user_permission_overrides u
                      where u.organization_id = m.organization_id
                        and u.user_id = m.user_id), '[]'::jsonb),
                   'enabled_modules', coalesce((
                     select jsonb_agg(om.module_id order by om.module_id)
                       from public.organization_modules om
                      where om.organization_id = m.organization_id
                        and om.enabled), '[]'::jsonb)
                 )
                 order by m.created_at, m.organization_id)
          from public.organization_members m
         where m.user_id = (select auth.uid())
           and m.accepted_at is not null
      ), '[]'::jsonb)
    )
  );
end;
$ref$;

-- ── Fixture ────────────────────────────────────────────────────────────────
\set org_a '\'c0582000-0000-4000-8000-00000000000a\''
\set org_b '\'c0582000-0000-4000-8000-00000000000b\''
\set org_c '\'c0582000-0000-4000-8000-00000000000c\''
\set enr    '\'c0582000-0000-4000-8000-0000000000a1\''
\set nof    '\'c0582000-0000-4000-8000-0000000000a2\''
\set dis    '\'c0582000-0000-4000-8000-0000000000a3\''
\set seat   '\'c0582000-0000-4000-8000-0000000000a4\''
\set inv    '\'c0582000-0000-4000-8000-0000000000a5\''
\set nomem  '\'c0582000-0000-4000-8000-0000000000a6\''
\set unver  '\'c0582000-0000-4000-8000-0000000000a7\''
\set oth    '\'c0582000-0000-4000-8000-0000000000b1\''

insert into public.organizations (id, name, slug, mfa_policy, all_modules_comp, logo_url, timezone) values
  (:org_a, 'Org A 0582', 'org-a-0582', 'all_required',     false, 'https://example.test/a.png', 'America/Los_Angeles'),
  (:org_b, 'Org B 0582', 'org-b-0582', 'optional',         true,  null, 'UTC'),
  (:org_c, 'Org C 0582', 'org-c-0582', 'admins_required',  false, null, 'UTC');

insert into auth.users (id, email) values
  (:enr,   'enrolled-0582@example.test'),
  (:nof,   'nofactor-0582@example.test'),
  (:dis,   'disabled-0582@example.test'),
  (:seat,  'seat-0582@example.test'),
  (:inv,   'invited-0582@example.test'),
  (:nomem, 'nomember-0582@example.test'),
  (:unver, 'unverified-0582@example.test'),
  (:oth,   'other-0582@example.test');

insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('c0582000-0000-4000-8000-000000000101', :enr,   'f enr',   'totp', 'verified',   now(), now()),
  ('c0582000-0000-4000-8000-000000000103', :dis,   'f dis',   'totp', 'verified',   now(), now()),
  ('c0582000-0000-4000-8000-000000000104', :seat,  'f seat',  'totp', 'verified',   now(), now()),
  ('c0582000-0000-4000-8000-000000000105', :inv,   'f inv',   'totp', 'verified',   now(), now()),
  ('c0582000-0000-4000-8000-000000000106', :nomem, 'f nomem', 'totp', 'verified',   now(), now()),
  ('c0582000-0000-4000-8000-000000000107', :unver, 'f unver', 'totp', 'unverified', now(), now()),
  ('c0582000-0000-4000-8000-000000000108', :oth,   'f oth',   'totp', 'verified',   now(), now());

insert into public.organization_members (organization_id, user_id, role, accepted_at, created_at, impersonation_expires_at) values
  -- enr: staff in A (older), viewer in C
  (:org_a, :enr,   'staff',   now(), now() - interval '2 days', null),
  (:org_c, :enr,   'viewer',  now(), now() - interval '1 day',  null),
  (:org_a, :nof,   'staff',   now(), now(), null),
  (:org_a, :dis,   'manager', now(), now(), null),
  -- seat: an Act-as seat in A that has expired, one in C that is live
  (:org_a, :seat,  'admin',   now(), now() - interval '3 days', now() - interval '1 hour'),
  (:org_c, :seat,  'admin',   now(), now() - interval '2 days', now() + interval '1 hour'),
  -- inv: invited to A, not accepted
  (:org_a, :inv,   'staff',   null,  now(), null),
  (:org_a, :unver, 'staff',   now(), now(), null),
  (:org_b, :oth,   'staff',   now(), now(), null);
update public.user_profiles set disabled_at = now() where id = :dis;
insert into public.role_permission_overrides (organization_id, role, permission, granted) values
  (:org_a, 'staff', 'items:update', false), (:org_c, 'viewer', 'items:export', true);
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:org_a, :enr, 'items:delete', true), (:org_c, :enr, 'items:import', true);

-- ── Helpers ────────────────────────────────────────────────────────────────
-- One statement as p_as, signed in as p_sub (null: nobody) with an aal claim
-- (null: no aal claim at all): the answer as text, or ERR:<sqlstate>. The role
-- and the claims are reset either way.
create function pg_temp.run(p_as text, p_sub uuid, p_sql text, p_aal text)
returns text language plpgsql as $$
declare v_state text; v text; v_claims jsonb;
begin
  begin
    v_claims := jsonb_build_object('role', p_as);
    if p_sub is not null then
      v_claims := v_claims || jsonb_build_object('sub', p_sub);
    end if;
    if p_aal is not null then
      v_claims := v_claims || jsonb_build_object('aal', p_aal);
    end if;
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

-- The cells where the restated function and the reference answer differently,
-- for one caller over every role and level; '' when none. n counts the cells.
create function pg_temp.diffs(p_sub uuid) returns text language plpgsql as $$
declare r text; l text; v text := ''; a text; b text;
begin
  foreach r in array array['authenticated', 'service_role', 'postgres'] loop
    foreach l in array array['none', 'aal1', 'aal2'] loop
      a := pg_temp.run(r, p_sub, 'select public.get_request_context()::text', nullif(l, 'none'));
      b := pg_temp.run(r, p_sub, 'select pg_temp.ref0471()::text', nullif(l, 'none'));
      if a is distinct from b then
        v := v || r || '/' || l || ' ';
      end if;
    end loop;
  end loop;
  return v;
end $$;

-- The four-field function for one caller, level and organization.
create function pg_temp.org(p_sub uuid, p_aal text, p_org uuid, p_as text default 'authenticated') returns text language sql as $$
  select pg_temp.run(p_as, p_sub, format('select gate.request_context_org(%L)::text', p_org), p_aal)
$$;

-- The restated function's answer.
create function pg_temp.ctx(p_sub uuid, p_aal text, p_as text default 'authenticated') returns jsonb language sql as $$
  select pg_temp.run(p_as, p_sub, 'select public.get_request_context()::text', p_aal)::jsonb
$$;
create function pg_temp.ref(p_sub uuid, p_aal text, p_as text default 'authenticated') returns jsonb language sql as $$
  select pg_temp.run(p_as, p_sub, 'select pg_temp.ref0471()::text', p_aal)::jsonb
$$;
create function pg_temp.keys(j jsonb) returns text language sql immutable as $$
  select case when jsonb_typeof(j) = 'object' then (select string_agg(k, ',' order by k) from jsonb_object_keys(j) k) else 'none' end
$$;

-- ── T. The reference ────────────────────────────────────────────────────────
select is(md5((select prosrc from pg_proc where oid = 'pg_temp.ref0471()'::regprocedure)),
  'd45b48a787fab499f7fdac5d24785068',
  'T0: the reference is 0471''s body (the md5 0471''s successor pins)');

-- ── C. Nothing visible changes while organizations is readable ─────────────
select is(pg_temp.diffs(:enr),   '', 'C1: enrolled, two organizations: same answer as 0471''s body at no level claim, aal1 and aal2, as authenticated, service_role and the table owner');
select is(pg_temp.diffs(:nof),   '', 'C2: no factor: same answer');
select is(pg_temp.diffs(:unver), '', 'C3: only an unverified factor: same answer');
select is(pg_temp.diffs(:dis),   '', 'C4: disabled account: same answer');
select is(pg_temp.diffs(:seat),  '', 'C5: an expired and a live Act-as seat: same answer');
select is(pg_temp.diffs(:inv),   '', 'C6: an invitation not accepted: same answer');
select is(pg_temp.diffs(:nomem), '', 'C7: no membership: same answer');
select is(pg_temp.diffs(:oth),   '', 'C8: another organization''s member: same answer');
select is(pg_temp.diffs(null),   '', 'C9: nobody signed in: same answer');
select is(pg_temp.keys(pg_temp.ctx(:enr, 'aal1')->'memberships'->0->'organization'),
  'all_modules_comp,dashboard_layout,id,logo_url,mfa_policy,name,nav_overrides,order_catalog_last_hide_at,order_status_config,terminology,timezone',
  'C10: the enrolled session at the first level, organizations readable: all eleven fields (the first branch answers; the four-field function is not what it sees)');
select is(pg_temp.ctx(:enr, 'aal1')->'memberships'->0->'organization'->>'name', 'Org A 0582',
  'C11: and they are the organization''s own values');

-- ── B. The restated body: 0471's, one expression changed ───────────────────
select is(
  replace(replace((select prosrc from pg_proc where oid = 'public.get_request_context()'::regprocedure),
            E'\'organization\', coalesce((', E'\'organization\', ('),
          E'where o.id = m.organization_id),\n                   gate.request_context_org(m.organization_id)),',
          E'where o.id = m.organization_id),'),
  (select prosrc from pg_proc where oid = 'pg_temp.ref0471()'::regprocedure),
  'B1: undoing the one expression gives 0471''s body exactly (comments and whitespace included)');
select is(md5((select prosrc from pg_proc where oid = 'public.get_request_context()'::regprocedure)),
  '3ea2b9f7c9da00b6814e696b512e8c6e', 'B2: md5 of the restated body');
select ok(not (select prosecdef from pg_proc where oid = 'public.get_request_context()'::regprocedure), 'B3: SECURITY INVOKER');
select is((select provolatile::text from pg_proc where oid = 'public.get_request_context()'::regprocedure), 's', 'B4: STABLE');
select is((select l.lanname::text from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = 'public.get_request_context()'::regprocedure), 'plpgsql', 'B5: PL/pgSQL');
select is((select array_to_string(proconfig, ',') from pg_proc where oid = 'public.get_request_context()'::regprocedure), 'search_path=public, pg_temp', 'B6: search_path public, pg_temp');
select is((select pg_get_userbyid(proowner) from pg_proc where oid = 'public.get_request_context()'::regprocedure), 'postgres', 'B7: owned by postgres');
select is((select array_agg(a order by a) from (select unnest(proacl)::text a from pg_proc where oid = 'public.get_request_context()'::regprocedure) x),
  array['authenticated=X/postgres', 'postgres=X/postgres', 'service_role=X/postgres'],
  'B8: EXECUTE for authenticated and service_role only (and the owner)');
select is(obj_description('public.get_request_context()'::regprocedure, 'pg_proc'),
  'Caller-only request context (profile, accepted memberships, org settings, permission overrides, enabled modules) in one round trip. SECURITY INVOKER: reads under the caller''s RLS. Applies no policy; the application resolves org, permissions, account status and MFA from it. See 0355; 0413 added the hide mark; 0471 reads the caller''s rows by index and keeps the plan per connection.',
  'B9: the comment is 0471''s');
select is(pg_temp.run('anon', null, 'select public.get_request_context()::text', null), 'ERR:42501', 'B10: anon cannot call it');

-- ── F. The new function ────────────────────────────────────────────────────
select ok((select prosecdef from pg_proc where oid = 'gate.request_context_org(uuid)'::regprocedure), 'F1: SECURITY DEFINER');
select is((select provolatile::text from pg_proc where oid = 'gate.request_context_org(uuid)'::regprocedure), 's', 'F2: STABLE');
select is((select l.lanname::text from pg_proc p join pg_language l on l.oid = p.prolang where p.oid = 'gate.request_context_org(uuid)'::regprocedure), 'plpgsql', 'F3: PL/pgSQL (a SQL body would hold a lock on organizations until commit)');
select is((select array_to_string(proconfig, ',') from pg_proc where oid = 'gate.request_context_org(uuid)'::regprocedure), 'search_path=""', 'F4: search_path is empty');
select is((select pg_get_userbyid(proowner) from pg_proc where oid = 'gate.request_context_org(uuid)'::regprocedure), 'postgres', 'F5: owned by postgres');
select is((select array_agg(a order by a) from (select unnest(proacl)::text a from pg_proc where oid = 'gate.request_context_org(uuid)'::regprocedure) x),
  array['authenticated=X/postgres', 'postgres=X/postgres', 'service_role=X/postgres'],
  'F6: EXECUTE for authenticated and service_role only (and the owner): the restated function needs the service role''s grant to run as it, and nobody else holds one');
select ok(not has_function_privilege('public', 'gate.request_context_org(uuid)', 'execute')
      and not has_function_privilege('anon', 'gate.request_context_org(uuid)', 'execute'), 'F7: public and anon hold no EXECUTE');
select is(pg_get_function_result('gate.request_context_org(uuid)'::regprocedure), 'jsonb', 'F8: returns jsonb');
select is(md5((select prosrc from pg_proc where oid = 'gate.request_context_org(uuid)'::regprocedure)),
  '235a7e9d7cd0d077e166ee0059510c41', 'F9: md5 of the body');
select is(pg_temp.org(:enr, 'aal1', :org_a, 'anon'), 'ERR:42501', 'F10: anon cannot call it');

-- the answer, for each kind of caller and organization (no gate rule planted: the function does not look at one)
select is(pg_temp.keys(pg_temp.org(:enr, 'aal1', :org_a)::jsonb), 'all_modules_comp,id,mfa_policy,name', 'F11: an enrolled session at the first level: exactly the four fields of its own organization');
select is(pg_temp.org(:enr, 'aal1', :org_a)::jsonb,
  '{"id": "c0582000-0000-4000-8000-00000000000a", "name": "Org A 0582", "mfa_policy": "all_required", "all_modules_comp": false}'::jsonb,
  'F12: and their values');
select is(pg_temp.org(:enr, null, :org_c)::jsonb->>'name', 'Org C 0582', 'F13: no level claim counts as the first level; its second organization too');
select is(pg_temp.org(:enr, 'aal1', :org_b), 'null', 'F14: an organization it does not belong to: null');
select is(pg_temp.org(:oth, 'aal1', :org_a), 'null', 'F15: another organization''s member asking for A: null');
select is(pg_temp.org(:enr, 'aal2', :org_a), 'null', 'F16: the same account at the second level: null (it has met its factors)');
select is(pg_temp.org(:nof, 'aal1', :org_a), 'null', 'F17: a member with no factor: null');
select is(pg_temp.org(:unver, 'aal1', :org_a), 'null', 'F18: only an unverified factor: null');
select is(pg_temp.org(:dis, 'aal1', :org_a), 'null', 'F19: a disabled account: null');
select is(pg_temp.org(:seat, 'aal1', :org_a), 'null', 'F20: an expired Act-as seat: null');
select is(pg_temp.org(:seat, 'aal1', :org_c)::jsonb->>'name', 'Org C 0582', 'F21: a live Act-as seat: its four fields');
select is(pg_temp.org(:inv, 'aal1', :org_a), 'null', 'F22: an invitation not accepted: null');
select is(pg_temp.org(:nomem, 'aal1', :org_a), 'null', 'F23: an account with no membership: null');
select is(pg_temp.org(null, null, :org_a), 'null', 'F24: nobody signed in: null');
select is(pg_temp.org(null, null, :org_a, 'service_role'), 'null', 'F25: the service role with no account on the request: null (the restated function reads the table itself)');

-- ── P. With a strict gate planted (this transaction only) ──────────────────
-- The form a later file gives organizations and the three tables the context
-- reads: one RESTRICTIVE policy, true only for a session that has met its
-- account's factors. Planted here to show what the second branch answers.
create policy aal2_gate on public.organizations as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()));
create policy aal2_gate on public.role_permission_overrides as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()));
create policy aal2_gate on public.user_permission_overrides as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()));
create policy aal2_gate on public.organization_modules as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()));

select is(pg_temp.ref(:enr, 'aal1')->'memberships'->0->'organization', 'null'::jsonb,
  'P0: 0471''s body, with the gate planted, gives the enrolled first-level session no organization at all (what the second branch is for)');
select is(pg_temp.keys(pg_temp.ctx(:enr, 'aal1')->'memberships'->0->'organization'), 'all_modules_comp,id,mfa_policy,name',
  'P1: the restated function gives it the four fields');
select is(pg_temp.ctx(:enr, 'aal1')->'memberships'->0->'organization',
  '{"id": "c0582000-0000-4000-8000-00000000000a", "name": "Org A 0582", "mfa_policy": "all_required", "all_modules_comp": false}'::jsonb,
  'P2: with their values');
select is(pg_temp.ctx(:enr, 'aal1')->'profile'->>'email', 'enrolled-0582@example.test', 'P3: and its profile is there');
select is(jsonb_array_length(pg_temp.ctx(:enr, 'aal1')->'memberships'), 2, 'P4: and both memberships (A and C), oldest first');
select is((select jsonb_agg(m->>'organization_id') from jsonb_array_elements(pg_temp.ctx(:enr, 'aal1')->'memberships') m),
  '["c0582000-0000-4000-8000-00000000000a", "c0582000-0000-4000-8000-00000000000c"]'::jsonb, 'P5: A then C');
select is((select jsonb_agg(m->'role_overrides') || jsonb_agg(m->'user_overrides') || jsonb_agg(m->'enabled_modules')
             from jsonb_array_elements(pg_temp.ctx(:enr, 'aal1')->'memberships') m),
  '[[], [], [], [], [], []]'::jsonb, 'P6: no overrides and no modules for that session (their tables carry the gate too)');
select is(pg_temp.keys(pg_temp.ctx(:enr, 'aal2')->'memberships'->0->'organization'),
  'all_modules_comp,dashboard_layout,id,logo_url,mfa_policy,name,nav_overrides,order_catalog_last_hide_at,order_status_config,terminology,timezone',
  'P7: the same account at the second level: all eleven fields, from the first branch');
select is(pg_temp.ctx(:enr, 'aal2'), pg_temp.ref(:enr, 'aal2'), 'P8: and its whole answer is 0471''s');
select is(pg_temp.ctx(:enr, 'aal2')->'memberships'->0->'enabled_modules' <> '[]'::jsonb, true, 'P9: with its modules');
select is(pg_temp.ctx(:nof, 'aal1'), pg_temp.ref(:nof, 'aal1'), 'P10: a member with no factor: 0471''s answer');
select is(pg_temp.keys(pg_temp.ctx(:nof, 'aal1')->'memberships'->0->'organization') like '%logo_url%', true, 'P11: with all eleven fields');
select is(pg_temp.ctx(:enr, null)->'memberships'->0->'organization'->>'name', 'Org A 0582',
  'P12: no level claim at all counts as the first level: the four fields');
select is(pg_temp.ctx(:oth, 'aal1')->'memberships'->0->'organization',
  '{"id": "c0582000-0000-4000-8000-00000000000b", "name": "Org B 0582", "mfa_policy": "optional", "all_modules_comp": true}'::jsonb,
  'P13: another organization''s enrolled member gets its own organization, and nothing of A or C');
select ok(pg_temp.ctx(:oth, 'aal1')::text not like '%c0582000-0000-4000-8000-00000000000a%'
      and pg_temp.ctx(:oth, 'aal1')::text not like '%c0582000-0000-4000-8000-00000000000c%', 'P14: no other organization''s id appears in it');
select is(pg_temp.org(:oth, 'aal1', :org_a), 'null', 'P15: asking the function for A as that member: null');
select is(pg_temp.ctx(:dis, 'aal1')->'memberships', '[]'::jsonb, 'P16: a disabled account: no membership');
select is((select jsonb_agg(m->>'organization_id') from jsonb_array_elements(pg_temp.ctx(:seat, 'aal1')->'memberships') m),
  '["c0582000-0000-4000-8000-00000000000c"]'::jsonb, 'P17: the expired Act-as seat is absent, the live one present');
select is(pg_temp.ctx(:seat, 'aal1')->'memberships'->0->'organization'->>'name', 'Org C 0582', 'P18: and the live one has its four fields');
select is(pg_temp.ctx(:nomem, 'aal1')->'memberships', '[]'::jsonb, 'P19: no membership: none');
select is(pg_temp.ctx(:enr, 'aal1', 'service_role'), pg_temp.ref(:enr, 'aal1', 'service_role'), 'P20: the service role reads the table past the gate: 0471''s answer');
select is(pg_temp.ctx(null, null), '{"user_id": null, "profile": null, "memberships": []}'::jsonb, 'P21: nobody signed in: empty');

drop policy aal2_gate on public.organizations;
drop policy aal2_gate on public.role_permission_overrides;
drop policy aal2_gate on public.user_permission_overrides;
drop policy aal2_gate on public.organization_modules;

-- ── A. The preflight and the post-check, replayed ──────────────────────────
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'request_context_for_sessions_owing_the_code' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'request_context_for_sessions_owing_the_code' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;

-- A block of the migration run again after p_prep, ALWAYS undone: 'ok', or
-- '<sqlstate>:<hint>:<message>'; 'missing' when the CLI recorded no such block.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_blk text := pg_temp.mig(p_tag);
begin
  if v_blk = '' then
    return 'missing';
  end if;
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute v_blk;
    raise exception using errcode = 'XX582', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX582' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(v_hint, '') || ':' || coalesce(v_msg, '');
end $$;

-- The state before the migration: 0471's body back, the new function gone.
create function pg_temp.before_state() returns void language plpgsql as $$
begin
  execute 'create or replace function public.get_request_context() returns jsonb language plpgsql stable security invoker set search_path = public, pg_temp as $f$'
          || (select prosrc from pg_proc where oid = 'pg_temp.ref0471()'::regprocedure) || '$f$';
  drop function gate.request_context_org(uuid);
end $$;

-- A snapshot of what the attempts must not change.
create function pg_temp.state() returns text language sql stable as $$
  select md5(string_agg(p.oid::regprocedure::text || ':' || md5(p.prosrc) || ':' || coalesce(p.proacl::text, '-') || ':' || coalesce(p.proconfig::text, '-'), '|' order by p.oid::regprocedure::text))
    from pg_proc p
   where p.oid in ('public.get_request_context()'::regprocedure, 'gate.request_context_org(uuid)'::regprocedure,
                   'public.is_org_member(uuid)'::regprocedure, 'gate.session_meets_mfa()'::regprocedure,
                   'gate.factor_read_state()'::regprocedure)
$$;
create temp table _snap on commit drop as select pg_temp.state() v;

select is(pg_temp.mig_count('$request_context_org_pre$'), 1::bigint, 'A1: the CLI recorded the preflight exactly once (this section runs that text)');
select is(pg_temp.mig_count('$request_context_org_post_'), 2::bigint, 'A2: and the post-check, in its two blocks, once each');
select is(pg_temp.try_block('$request_context_org_pre$', null),
  '55000:request_context_org_preflight:request_context_org_preflight: public.get_request_context() drifted (md5 3ea2b9f7c9da00b6814e696b512e8c6e, definer f, volatility s, owner postgres, language plpgsql, config search_path=public, pg_temp); gate.request_context_org(uuid) already exists;',
  'A3: run again after the migration, the preflight stops before changing anything (55000), naming the restated body and the existing function');
select is(pg_temp.try_block('$request_context_org_pre$', 'set local client_min_messages = warning; select pg_temp.before_state()'), 'ok',
  'A4: on the state before the migration (0471''s body, no new function) it passes');
select is(pg_temp.try_block('$request_context_org_pre$',
    'set local client_min_messages = warning; select pg_temp.before_state(); '
    || 'create or replace function public.get_request_context() returns jsonb language plpgsql stable security invoker set search_path = public, pg_temp as $f$ begin return null; end $f$'),
  '55000:request_context_org_preflight:request_context_org_preflight: public.get_request_context() drifted (md5 '
    || md5(' begin return null; end ') || ', definer f, volatility s, owner postgres, language plpgsql, config search_path=public, pg_temp);',
  'A5: before the migration, with another body in place of 0471''s, it stops naming the md5');
select is(pg_temp.try_block('$request_context_org_pre$',
    'set local client_min_messages = warning; select pg_temp.before_state(); '
    || 'create or replace function public.get_request_context() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $f$'
    || (select prosrc from pg_proc where oid = 'pg_temp.ref0471()'::regprocedure) || '$f$'),
  '55000:request_context_org_preflight:request_context_org_preflight: public.get_request_context() drifted (md5 d45b48a787fab499f7fdac5d24785068, definer t, volatility s, owner postgres, language plpgsql, config search_path=public, pg_temp);',
  'A6: before the migration, 0471''s body as a definer function: it stops naming the mode');
select is(pg_temp.try_block('$request_context_org_pre$',
    'set local client_min_messages = warning; select pg_temp.before_state(); '
    || 'create or replace function public.is_org_member(org_id uuid) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$'),
  '55000:request_context_org_preflight:request_context_org_preflight: public.is_org_member(uuid) is not a SECURITY DEFINER check that refuses a disabled account and an expired Act-as seat;',
  'A7: a membership check that no longer names the disabled-account and Act-as-seat rules: it stops');
select is(pg_temp.try_block('$request_context_org_pre$',
    'set local client_min_messages = warning; select pg_temp.before_state(); '
    || 'create or replace function gate.session_meets_mfa() returns boolean language sql stable security definer set search_path = $q$$q$ as $f$ select true $f$'),
  '55000:request_context_org_preflight:request_context_org_preflight: gate.session_meets_mfa() drifted (md5 ' || md5(' select true ') || ', definer t, volatility s, owner postgres, config search_path="");',
  'A8: the helper as another body: it stops naming it');
select is(pg_temp.try_block('$request_context_org_pre$', 'set local client_min_messages = warning; select pg_temp.before_state(); drop function gate.factor_read_state()'),
  '55000:request_context_org_preflight:request_context_org_preflight: gate.factor_read_state() missing;',
  'A9: the readiness check missing: it stops');
select is(
  (select lower(btrim(regexp_replace(m.statements[array_upper(m.statements, 1)], '^\s*--[^\n]*\n', '', 'gn'), E' \n\t;'))
     from supabase_migrations.schema_migrations m where m.name = 'request_context_for_sessions_owing_the_code'),
  'reset lock_timeout', 'A10: the last statement resets lock_timeout, so its 900 ms bound does not carry to a later file');
select is(pg_temp.try_block('$request_context_org_post_', null), 'ok', 'A11: the post-check passes on the migrated state');
select is(pg_temp.try_block('$request_context_org_post_', 'grant execute on function public.get_request_context() to anon'),
  '55000:request_context_org_postcondition:request_context_org_postcondition: public.get_request_context() public f, anon t, authenticated t, service_role t',
  'A12: with the restated function granted to anon, the post-check stops');
select is(pg_temp.try_block('$request_context_org_post_', 'grant execute on function gate.request_context_org(uuid) to anon'),
  '55000:request_context_org_postcondition:request_context_org_postcondition: gate.request_context_org(uuid) public f, anon t, authenticated t, service_role t',
  'A13: with the new function granted to anon, the post-check stops');
select is(pg_temp.try_block('$request_context_org_post_', 'revoke execute on function gate.request_context_org(uuid) from service_role'),
  '55000:request_context_org_postcondition:request_context_org_postcondition: gate.request_context_org(uuid) public f, anon f, authenticated t, service_role f',
  'A14: without the service role''s grant, the post-check stops');
select is(pg_temp.try_block('$request_context_org_post_',
    'create or replace function public.get_request_context() returns jsonb language plpgsql stable security invoker set search_path = public, pg_temp as $f$'
    || (select prosrc from pg_proc where oid = 'pg_temp.ref0471()'::regprocedure) || '$f$'),
  '55000:request_context_org_postcondition:request_context_org_postcondition: public.get_request_context() definer f, volatility s, owner postgres, language plpgsql, config search_path=public, pg_temp, calls the organization function f',
  'A15: with 0471''s body back, the post-check stops: the restated function must call the new one');

select is(pg_temp.state(), (select v from _snap),
  'Z1: every undone attempt changed nothing (both functions, their bodies, ACLs and settings)');

select * from finish();
rollback;
