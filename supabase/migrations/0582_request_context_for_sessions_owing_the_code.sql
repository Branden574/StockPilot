-- 0582_request_context_for_sessions_owing_the_code.sql
--
-- Adds gate.request_context_org(uuid), a small function that answers four
-- fields of the caller's own organization (id, name, mfa_policy,
-- all_modules_comp) to a session that has not yet met its account's sign-in
-- factors, and restates public.get_request_context() with one changed
-- expression: the organization is the organization row the caller's row
-- level security lets it read, and only when that read answers nothing, the
-- four fields. Nothing visible changes in this file: while the caller can
-- read the organization row, the first branch of the COALESCE answers and
-- the second is never called, so the answer for every session is the answer
-- of the body it replaces (0471), key for key and byte for byte.
--
-- NUMBER. The number may change at stacking. Nothing in the database carries
-- it (comments, bodies and the preflight do not name it); only file names
-- and cross-references in comments do.
--
-- ── WHAT IT DOES ───────────────────────────────────────────────────────────
--   0. A preflight stops with 55000 (hint request_context_org_preflight),
--      naming what differs, before anything changes, unless: the live
--      public.get_request_context() is 0471's body (md5(prosrc), PL/pgSQL,
--      SECURITY INVOKER, STABLE, search_path public, pg_temp, owned by
--      postgres); gate.session_meets_mfa() and gate.factor_read_state() are
--      the bodies 0571 created (md5); public.is_org_member(uuid) exists, is
--      SECURITY DEFINER and still refuses a disabled account and an expired
--      Act-as seat (its body names both); gate.request_context_org(uuid)
--      does not exist. A second run stops: the function exists.
--   1. gate.request_context_org(uuid) returns jsonb: id, name, mfa_policy
--      and all_modules_comp of the organization asked for, only when the
--      session on the request has not met its account's sign-in factors
--      (not gate.session_meets_mfa()) and the caller is a member of that
--      organization by public.is_org_member (accepted, not disabled, no
--      expired Act-as seat). Otherwise null. PL/pgSQL (a SQL body would hold
--      a lock on public.organizations until commit), SECURITY DEFINER, STABLE,
--      search_path empty, every name schema-qualified. EXECUTE for
--      authenticated and service_role, nobody else. Schema gate is not
--      served by the Data API, so the function is not an RPC.
--   2. public.get_request_context() restated from 0471's body, the
--      'organization' expression the only change. Same language, SECURITY
--      INVOKER, STABLE, search_path, owner, grants and comment.
--   3. A post-check, then reset lock_timeout, so the bound does not carry to
--      a later file.
--
-- WHO CHANGES: no one using StockPilot. While the organization row is
-- readable, the answer is the one 0471's body gives.
--
-- DATA SAFETY: no row changes. The file writes catalog rows only.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- No table lock, at any point. The preflight reads catalogs only. CREATE
-- FUNCTION and CREATE OR REPLACE FUNCTION write the function's own catalog
-- rows and, to record the owner and the grants, hold an AccessShareLock on the
-- roles named until commit (only a DROP ROLE of one of them would wait). The
-- PL/pgSQL validator parses a body and opens no table; for that reason the
-- new function is PL/pgSQL: a SQL-language body is analysed at creation and
-- would keep an AccessShareLock on public.organizations to the end of the
-- transaction (measured on the scratch stack). Calls already running finish
-- on the old body. scripts/db-concurrency/0582_migration_lock_footprint.sh
-- checks each of these, including with ACCESS EXCLUSIVE held by another
-- session on every table. lock_timeout 900ms bounds anything unforeseen.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- 55000 hint request_context_org_preflight: drift or a second run, nothing
-- applied. 55000 hint request_context_org_postcondition: nothing committed.
-- 55P03: busy, nothing applied. Never 40001 or 40P01 (PostgREST retries
-- those forever, 0367).
--
-- ── ROLLBACK ───────────────────────────────────────────────────────────────
-- Restate 0471's body VERBATIM (the text between its dollar quotes, its
-- comment lines and whitespace included, so md5(prosrc) is again
-- d45b48a787fab499f7fdac5d24785068), then drop gate.request_context_org(uuid).
-- In that order: the restated body names the function. Only after any later
-- gate on the organizations table is rolled back.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $request_context_org_pre$
declare
  v_bad pg_catalog.text := '';
  r     record;
  v_src pg_catalog.text;
begin
  select pg_catalog.md5(p.prosrc) as got, p.prosecdef, p.provolatile::pg_catalog.text as vol,
         pg_catalog.pg_get_userbyid(p.proowner) as owner, l.lanname::pg_catalog.text as lang,
         coalesce(pg_catalog.array_to_string(p.proconfig, ','), '-') as cfg
    into r
    from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid = p.prolang
   where p.oid = pg_catalog.to_regprocedure('public.get_request_context()');
  if not found then
    v_bad := v_bad || ' public.get_request_context() missing;';
  -- md5(prosrc) of 0471's body, written in two halves.
  elsif r.got <> ('d45b48a787fab499' || 'f7fdac5d24785068') or r.prosecdef or r.vol <> 's'
        or r.owner <> 'postgres' or r.lang <> 'plpgsql' or r.cfg <> 'search_path=public, pg_temp' then
    v_bad := v_bad || pg_catalog.format(' public.get_request_context() drifted (md5 %s, definer %s, volatility %s, owner %s, language %s, config %s);',
                    r.got, r.prosecdef, r.vol, r.owner, r.lang, r.cfg);
  end if;

  -- The helper and the readiness check, as 0571 created them (md5(prosrc), two halves each).
  select pg_catalog.md5(p.prosrc) as got, p.prosecdef, p.provolatile::pg_catalog.text as vol,
         pg_catalog.pg_get_userbyid(p.proowner) as owner, coalesce(pg_catalog.array_to_string(p.proconfig, ','), '-') as cfg
    into r
    from pg_catalog.pg_proc p
   where p.oid = pg_catalog.to_regprocedure('gate.session_meets_mfa()');
  if not found then
    v_bad := v_bad || ' gate.session_meets_mfa() missing;';
  elsif r.got <> ('85bf4ab1b6a710b1' || 'bb8a5595bb0ffff7') or not r.prosecdef or r.vol <> 's'
        or r.owner <> 'postgres' or r.cfg <> 'search_path=""' then
    v_bad := v_bad || pg_catalog.format(' gate.session_meets_mfa() drifted (md5 %s, definer %s, volatility %s, owner %s, config %s);',
                    r.got, r.prosecdef, r.vol, r.owner, r.cfg);
  end if;
  select pg_catalog.md5(p.prosrc) as got, p.prosecdef, p.provolatile::pg_catalog.text as vol,
         pg_catalog.pg_get_userbyid(p.proowner) as owner, coalesce(pg_catalog.array_to_string(p.proconfig, ','), '-') as cfg
    into r
    from pg_catalog.pg_proc p
   where p.oid = pg_catalog.to_regprocedure('gate.factor_read_state()');
  if not found then
    v_bad := v_bad || ' gate.factor_read_state() missing;';
  elsif r.got <> ('452c02e2416cd29e' || '84551e5338a3dee4') or not r.prosecdef or r.vol <> 's'
        or r.owner <> 'postgres' or r.cfg <> 'search_path=""' then
    v_bad := v_bad || pg_catalog.format(' gate.factor_read_state() drifted (md5 %s, definer %s, volatility %s, owner %s, config %s);',
                    r.got, r.prosecdef, r.vol, r.owner, r.cfg);
  end if;

  -- The membership check the new function relies on: a definer function that
  -- still refuses a disabled account and an expired Act-as seat.
  select p.prosecdef, p.prosrc into r
    from pg_catalog.pg_proc p
   where p.oid = pg_catalog.to_regprocedure('public.is_org_member(uuid)');
  if not found then
    v_bad := v_bad || ' public.is_org_member(uuid) missing;';
  else
    v_src := r.prosrc;
    if not r.prosecdef
       or pg_catalog.strpos(v_src, 'disabled_at') = 0
       or pg_catalog.strpos(v_src, 'impersonation_expires_at') = 0 then
      v_bad := v_bad || ' public.is_org_member(uuid) is not a SECURITY DEFINER check that refuses a disabled account and an expired Act-as seat;';
    end if;
  end if;

  if pg_catalog.to_regnamespace('gate') is null then
    v_bad := v_bad || ' schema gate missing;';
  end if;
  if pg_catalog.to_regprocedure('gate.request_context_org(uuid)') is not null then
    v_bad := v_bad || ' gate.request_context_org(uuid) already exists;';
  end if;

  if v_bad <> '' then
    raise exception 'request_context_org_preflight:%', v_bad
      using errcode = '55000', hint = 'request_context_org_preflight';
  end if;
end
$request_context_org_pre$;

-- ═══ 1. The organization fields ════════════════════════════════════════════
create function gate.request_context_org(p_org uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  return (
    select jsonb_build_object('id', o.id, 'name', o.name, 'mfa_policy', o.mfa_policy, 'all_modules_comp', o.all_modules_comp)
      from public.organizations o
     where o.id = p_org
       and not gate.session_meets_mfa()
       and public.is_org_member(o.id)
  );
end;
$$;

revoke all on function gate.request_context_org(uuid) from public;
revoke all on function gate.request_context_org(uuid) from anon;
revoke all on function gate.request_context_org(uuid) from authenticated;
revoke all on function gate.request_context_org(uuid) from service_role;
grant execute on function gate.request_context_org(uuid) to authenticated;
grant execute on function gate.request_context_org(uuid) to service_role;

comment on function gate.request_context_org(uuid) is
  'Four fields of the caller''s own organization (id, name, mfa_policy, all_modules_comp) for a session that has not met its account''s sign-in factors; null for any other session or organization. Called only by public.get_request_context(); not an RPC (schema gate is not served).';

-- ═══ 2. The body ═══════════════════════════════════════════════════════════
create or replace function public.get_request_context()
returns jsonb
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $function$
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
                   'organization', coalesce((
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
                   gate.request_context_org(m.organization_id)),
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
$function$;

-- ═══ 3. Comment and grants ═════════════════════════════════════════════════
comment on function public.get_request_context() is
  'Caller-only request context (profile, accepted memberships, org settings, permission overrides, enabled modules) in one round trip. SECURITY INVOKER: reads under the caller''s RLS. Applies no policy; the application resolves org, permissions, account status and MFA from it. See 0355; 0413 added the hide mark; 0471 reads the caller''s rows by index and keeps the plan per connection.';

revoke all on function public.get_request_context() from public;
revoke all on function public.get_request_context() from anon;
grant execute on function public.get_request_context() to authenticated;
grant execute on function public.get_request_context() to service_role;

-- ═══ 4. Post-condition ═════════════════════════════════════════════════════
-- Two blocks: what the two functions are, then who may call them. The second
-- reads no catalog table (privileges are asked by function, for each role).
do $request_context_org_post_a$
declare
  r record;
  g record;
begin
  select p.prosecdef, p.provolatile::pg_catalog.text as vol, pg_catalog.pg_get_userbyid(p.proowner) as owner,
         l.lanname::pg_catalog.text as lang, coalesce(pg_catalog.array_to_string(p.proconfig, ','), '-') as cfg,
         pg_catalog.strpos(p.prosrc, 'gate.request_context_org(m.organization_id)') > 0 as names_org_fn
    into r
    from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid = p.prolang
   where p.oid = 'public.get_request_context()'::pg_catalog.regprocedure;
  if r.prosecdef or r.vol <> 's' or r.owner <> 'postgres' or r.lang <> 'plpgsql'
     or r.cfg <> 'search_path=public, pg_temp' or not r.names_org_fn then
    raise exception 'request_context_org_postcondition: public.get_request_context() definer %, volatility %, owner %, language %, config %, calls the organization function %',
                    r.prosecdef, r.vol, r.owner, r.lang, r.cfg, r.names_org_fn
      using errcode = '55000', hint = 'request_context_org_postcondition';
  end if;

  select p.prosecdef, p.provolatile::pg_catalog.text as vol, pg_catalog.pg_get_userbyid(p.proowner) as owner,
         l.lanname::pg_catalog.text as lang, coalesce(pg_catalog.array_to_string(p.proconfig, ','), '-') as cfg
    into g
    from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid = p.prolang
   where p.oid = 'gate.request_context_org(uuid)'::pg_catalog.regprocedure;
  if not g.prosecdef or g.vol <> 's' or g.owner <> 'postgres' or g.lang <> 'plpgsql'
     or g.cfg <> 'search_path=""' then
    raise exception 'request_context_org_postcondition: gate.request_context_org(uuid) definer %, volatility %, owner %, language %, config %',
                    g.prosecdef, g.vol, g.owner, g.lang, g.cfg
      using errcode = '55000', hint = 'request_context_org_postcondition';
  end if;
end
$request_context_org_post_a$;

do $request_context_org_post_b$
declare
  r record;
  g record;
begin
  select pg_catalog.has_function_privilege('public', 'public.get_request_context()'::pg_catalog.regprocedure, 'execute') as public_x,
         pg_catalog.has_function_privilege('anon', 'public.get_request_context()'::pg_catalog.regprocedure, 'execute') as anon_x,
         pg_catalog.has_function_privilege('authenticated', 'public.get_request_context()'::pg_catalog.regprocedure, 'execute') as auth_x,
         pg_catalog.has_function_privilege('service_role', 'public.get_request_context()'::pg_catalog.regprocedure, 'execute') as svc_x
    into r;
  if r.public_x or r.anon_x or not r.auth_x or not r.svc_x then
    raise exception 'request_context_org_postcondition: public.get_request_context() public %, anon %, authenticated %, service_role %',
                    r.public_x, r.anon_x, r.auth_x, r.svc_x
      using errcode = '55000', hint = 'request_context_org_postcondition';
  end if;

  select pg_catalog.has_function_privilege('public', 'gate.request_context_org(uuid)'::pg_catalog.regprocedure, 'execute') as public_x,
         pg_catalog.has_function_privilege('anon', 'gate.request_context_org(uuid)'::pg_catalog.regprocedure, 'execute') as anon_x,
         pg_catalog.has_function_privilege('authenticated', 'gate.request_context_org(uuid)'::pg_catalog.regprocedure, 'execute') as auth_x,
         pg_catalog.has_function_privilege('service_role', 'gate.request_context_org(uuid)'::pg_catalog.regprocedure, 'execute') as svc_x
    into g;
  if g.public_x or g.anon_x or not g.auth_x or not g.svc_x then
    raise exception 'request_context_org_postcondition: gate.request_context_org(uuid) public %, anon %, authenticated %, service_role %',
                    g.public_x, g.anon_x, g.auth_x, g.svc_x
      using errcode = '55000', hint = 'request_context_org_postcondition';
  end if;
end
$request_context_org_post_b$;

reset lock_timeout;
