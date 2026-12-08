-- The customer portal module is switched on only on the plan it works on
-- (docket B126).
--
-- ── WHAT A PERSON SAW ──────────────────────────────────────────────────────
-- The customer portal (module `b2b_portal`, "B2B customer accounts" on
-- Settings > Modules) works on the Business plan and above: below it the
-- Accounts page says so, a customer cannot be created or invited, and the
-- portal does not open for a customer. Its switch did not follow the plan.
-- An owner or admin on a lower plan could turn the module on, got the
-- Accounts link in the sidebar, and then a page on which nothing could be
-- done. Every other module with a plan refuses at the switch instead.
--
-- ── WHAT THIS DOES ─────────────────────────────────────────────────────────
-- public.org_can_enable_module(uuid, text) is the plan check inside the two
-- write policies on organization_modules (org_modules_admin_insert and
-- org_modules_admin_update, 0219): an admin's insert or update whose row has
-- enabled = true goes through only while it answers true. It names each
-- module that has a minimum plan; a module it does not name is allowed on
-- every plan. This file adds one name: `b2b_portal` at Business, the rank
-- lot_serial, reports_advanced, ai_shelf_scan and sports already have. The
-- rest of the body is 0297's byte for byte.
-- The same change gives the module `minPlan: 'business'` in
-- packages/core/src/modules/registry.ts, which the web switch
-- (setModuleEnabledAction) reads. The two say the same thing: change both
-- or neither.
--
-- What an admin below Business gets when the row would be on:
--   the web switch    "B2B customer accounts requires the business plan or
--                     higher. Upgrade to enable it." (the sentence every
--                     module with a plan already gives, from the registry)
--   the database      42501, "new row violates row-level security policy for
--                     table "organization_modules"", as for every module
--                     with a plan since 0219
-- Business and Enterprise, a tier set for the organization, a running trial
-- of either, and an organization with every module included
-- (all_modules_comp) turn it on as before. Turning it off is open on every
-- plan, as before.
--
-- ── ORGANIZATIONS THAT ALREADY HAVE IT ON BELOW THE PLAN ───────────────────
-- No row is read, written, changed or removed by this file. An organization
-- below Business whose b2b_portal row is already on keeps it on: the
-- Accounts link and page stay as they are today (the page already says the
-- portal needs Business), and module_enabled() answers as before. What
-- changes for that row is what the policies have always done for a module
-- with a plan: an admin's update that leaves it on is refused (so the
-- pricing setting stored on it cannot be changed below the plan), it can be
-- switched off, and once off it cannot be switched on again below the plan.
-- The same holds for an organization whose plan drops later.
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. Preflight: the function is the one this file was proven against
--      (0297's body, sql, STABLE, SECURITY DEFINER, search_path public,
--      owner postgres, run by the owner, authenticated and service_role),
--      org_effective_tier(uuid) still returns text, row security is on for
--      organization_modules, and its insert and update policies for
--      authenticated still depend on this function and on the row's
--      enabled column.
--   1. The function restated with the one added line. Same name, arguments,
--      result, language, volatility, SECURITY DEFINER and search_path (kept
--      as `public`, the setting it has had since 0219, so that nothing but
--      the one line changes here). CREATE OR REPLACE keeps the owner and
--      the EXECUTE list; the list is stated again all the same (nothing for
--      PUBLIC or anon; authenticated keeps it because the policies run it
--      as the signed-in member; service_role keeps it). A comment is added.
--   2. Post-check: the new body, and the same security mode, search_path,
--      owner, volatility and EXECUTE list as before.
-- Applied as one transaction (the CLI runs each migration file as one). No
-- table, column, policy, trigger, view or sequence is created, dropped or
-- changed.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- The preflight and the post-check read catalogs only. REVOKE, GRANT and
-- COMMENT write the function's catalog rows. Checking the new body compiles
-- it (check_function_bodies, on in the push); the body reads
-- public.organizations, so the compile takes an AccessShareLock on that
-- table, kept until the file's transaction commits (milliseconds), as 0419
-- and 0498 did for the tables their bodies name. AccessShareLock conflicts
-- only with ACCESS EXCLUSIVE: no read, write or row lock on organizations
-- waits for it, and nothing on organization_modules is locked at all. A
-- write in flight finishes with the body it started with; the next one runs
-- the new body. lock_timeout 900ms ends the file with 55P03 and nothing
-- applied if an ACCESS EXCLUSIVE on organizations is held or queued; run it
-- again once that statement has finished.
-- scripts/db-concurrency/0529_migration_lock_footprint.sh proves each of
-- these on a local stack.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 hint b126_preflight (drift or a second run: nothing
-- applied), 55000 hint b126_postcheck (nothing applied) or 55P03 (see
-- LOCKS: nothing applied, run it again). Never 40001 or 40P01. The function raises nothing; the policies' refusal is the 42501
-- they have given since 0219.
--
-- ── RELEASE ORDER ──────────────────────────────────────────────────────────
-- Either order is safe. The web switch reads the registry and refuses on its
-- own; the database refuses a write that does not come through the switch.
-- With only one of the two live, that one refuses and the other path is as
-- it is today.
--
-- ── ROLLBACK (the owner's call only) ───────────────────────────────────────
-- A forward migration that restates 0297's body (this file's body without
-- the b2b_portal line) and drops the comment. The migration stays recorded
-- as applied.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $pre_b126$
declare
  v_bad text := '';
  r     record;
  p     record;
begin
  select pr.oid as poid, md5(pr.prosrc) as got, pr.prosecdef, pr.proconfig, pr.provolatile,
         (select l.lanname from pg_language l where l.oid = pr.prolang) as lang,
         pr.prorettype::regtype::text as rettype,
         pg_get_userbyid(pr.proowner) as owner,
         (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                            order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
            from aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) a) as roles
    into r
    from (select 1) one
    left join pg_proc pr on pr.oid = to_regprocedure('public.org_can_enable_module(uuid,text)');
  if r.poid is null then
    v_bad := v_bad || ' public.org_can_enable_module(uuid,text) missing;';
  else
    if r.got <> '2f83822e46286c67f0f58a3079d1d49c' or r.owner <> 'postgres' or not r.prosecdef
       or r.proconfig is distinct from array['search_path=public']
       or r.provolatile <> 's' or r.lang <> 'sql' or r.rettype <> 'boolean' then
      v_bad := v_bad || format(' public.org_can_enable_module(uuid,text) drifted (md5 %s, definer %s, owner %s, settings %s, volatility %s, language %s, returns %s);',
                               r.got, r.prosecdef, r.owner, coalesce(r.proconfig::text, 'none'),
                               r.provolatile, r.lang, r.rettype);
    end if;
    if r.roles is distinct from 'authenticated,postgres,service_role' then
      v_bad := v_bad || format(' public.org_can_enable_module(uuid,text) may be run by %s, not by the expected roles;',
                               coalesce(r.roles, 'nobody'));
    end if;
  end if;

  -- The function the body calls for the organization's plan.
  if not exists (
       select 1 from pg_proc pr
        where pr.oid = to_regprocedure('public.org_effective_tier(uuid)')
          and pr.prorettype = 'text'::regtype) then
    v_bad := v_bad || ' public.org_effective_tier(uuid) is missing or does not return text;';
  end if;

  -- The two policies that ask it: for authenticated, and each depending on
  -- this function and on the row's enabled column (read from pg_depend, the
  -- catalog's own record of what a policy's rule names; the rule's text is
  -- not printed here, which would lock the table).
  for p in
    select want.polname, pol.oid as poloid, pol.polcmd::text as cmd,
           pol.polroles::regrole[]::text as roles,
           exists (select 1 from pg_depend d
                    where d.classid = 'pg_policy'::regclass and d.objid = pol.oid
                      and d.refclassid = 'pg_proc'::regclass
                      and d.refobjid = to_regprocedure('public.org_can_enable_module(uuid,text)')) as asks,
           exists (select 1 from pg_depend d
                     join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
                    where d.classid = 'pg_policy'::regclass and d.objid = pol.oid
                      and d.refclassid = 'pg_class'::regclass
                      and d.refobjid = to_regclass('public.organization_modules')
                      and a.attname = 'enabled') as reads_enabled
      from (values ('org_modules_admin_insert', 'a'), ('org_modules_admin_update', 'w')) as want(polname, polcmd)
      left join pg_policy pol
        on pol.polrelid = to_regclass('public.organization_modules')
       and pol.polname = want.polname
       and pol.polcmd::text = want.polcmd
  loop
    if p.poloid is null then
      v_bad := v_bad || format(' policy %s on organization_modules is missing;', p.polname);
    elsif p.roles is distinct from '{authenticated}' or not p.asks or not p.reads_enabled then
      v_bad := v_bad || format(' policy %s on organization_modules no longer asks org_can_enable_module about a row that is on (roles %s);',
                               p.polname, coalesce(p.roles, 'none'));
    end if;
  end loop;
  if not exists (
       select 1 from pg_class c
        where c.oid = to_regclass('public.organization_modules') and c.relrowsecurity) then
    v_bad := v_bad || ' row security is not on for organization_modules;';
  end if;

  if v_bad <> '' then
    raise exception 'b126_preflight:%', v_bad using errcode = '55000', hint = 'b126_preflight';
  end if;
end
$pre_b126$;

-- ═══ 1. The plan check ═════════════════════════════════════════════════════
-- org_can_enable_module: restated from 0297_sports_module.sql with the
-- b2b_portal line added; md5(prosrc)
-- 2f83822e46286c67f0f58a3079d1d49c -> 9894689a4db8b2d29c5465bcf53b8a76.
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

revoke execute on function public.org_can_enable_module(uuid, text) from public, anon;
grant  execute on function public.org_can_enable_module(uuid, text) to authenticated, service_role;

comment on function public.org_can_enable_module(uuid, text) is
  'May this organization turn this module on? True when every module is included for it '
  '(organizations.all_modules_comp), or when its plan (org_effective_tier) is at least the module''s minimum '
  'plan. Names each module that has one: lot_serial, reports_advanced, ai_shelf_scan, sports and, since 0529 '
  '(docket B126), b2b_portal at Business; api_access at Enterprise. A module it does not name is allowed on '
  'every plan. Read-only boolean asked by the organization_modules write policies (0219) for a row that is '
  'on. Mirrors minPlan in packages/core/src/modules/registry.ts: change both or neither. SECURITY DEFINER, '
  'search_path public, EXECUTE to authenticated and service_role.';

-- ═══ 2. Post-check ═════════════════════════════════════════════════════════
do $post_b126$
declare
  v_bad text := '';
  r     record;
begin
  select md5(pr.prosrc) as got, pr.prosecdef, pr.proconfig, pr.provolatile,
         (select l.lanname from pg_language l where l.oid = pr.prolang) as lang,
         pg_get_userbyid(pr.proowner) as owner,
         (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                            order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
            from aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) a) as roles
    into r
    from pg_proc pr where pr.oid = to_regprocedure('public.org_can_enable_module(uuid,text)');
  if r.got is distinct from '9894689a4db8b2d29c5465bcf53b8a76' then
    v_bad := v_bad || format(' the body is not the one this file states (md5 %s);', coalesce(r.got, 'none'));
  end if;
  if r.owner is distinct from 'postgres' or r.prosecdef is not true
     or r.proconfig is distinct from array['search_path=public']
     or r.provolatile is distinct from 's' or r.lang is distinct from 'sql' then
    v_bad := v_bad || format(' definer %s, owner %s, settings %s, volatility %s, language %s;',
                             r.prosecdef, r.owner, coalesce(r.proconfig::text, 'none'), r.provolatile, r.lang);
  end if;
  if r.roles is distinct from 'authenticated,postgres,service_role' then
    v_bad := v_bad || format(' may be run by %s, expected authenticated,postgres,service_role;', coalesce(r.roles, 'nobody'));
  end if;
  if v_bad <> '' then
    raise exception 'b126_postcheck:%', v_bad using errcode = '55000', hint = 'b126_postcheck';
  end if;
end
$post_b126$;

reset lock_timeout;
