-- The module plan check names every module the registry gives a minimum
-- plan, answers only for a member of the organization asked about, and the
-- plan-tier helper behind it is run only by the database's own rules
-- (docket S65).
--
-- ── THE RULES ──────────────────────────────────────────────────────────────
-- public.org_can_enable_module(uuid, text) is the plan check inside the two
-- write policies on organization_modules (org_modules_admin_insert and
-- org_modules_admin_update, 0219): an admin's insert or update whose row has
-- enabled = true goes through only while it answers true. Three rules:
--
--   1. Every module that has a minimum plan in
--      packages/core/src/modules/registry.ts is named in the check at that
--      plan's rank, and a module that has none is allowed on every plan:
--        Business    lot_serial, reports_advanced, ai_shelf_scan,
--                    instant_size_count, sports, b2b_portal
--        Enterprise  api_access
--      The answer is true for an organization with every module included
--      (organizations.all_modules_comp), and otherwise when the rank of its
--      effective plan (org_effective_tier: free 0, pro 1, business 2,
--      enterprise 3) reaches the module's rank. The web switch
--      (setModuleEnabledAction) reads the same registry: change both or
--      neither. The guard apps/web/src/test/module-plan-check.guard.test.ts
--      reads the last definition of this function in the migrations and
--      fails when a module with a minimum plan is not named, or is named at
--      another rank.
--
--   2. The whole answer is given only to a member of the organization asked
--      about, and to a context with no end user (the service role, a
--      migration: auth.uid() is null):
--        ((select auth.uid()) is null or public.is_org_member(org_id)) and ...
--      in the form module_enabled has carried since 0354. A signed-in caller
--      who is not a member of that organization gets false. The two policies
--      ask it about the row's own organization for a caller who already
--      holds the admin role there (has_org_role reads the same membership
--      rows is_org_member reads), so every admin of an organization is
--      answered for it.
--
--   3. public.org_effective_tier(uuid) is called only by
--      org_can_enable_module, which runs as its owner (SECURITY DEFINER), so
--      only the owner and service_role hold EXECUTE on it; PUBLIC, anon and
--      authenticated hold none.
--
-- ── ORGANIZATIONS THAT ALREADY HAVE A MODULE ON BELOW ITS PLAN ─────────────
-- No row is read, written, changed or removed by this file, and no policy,
-- table, trigger, view or sequence is touched. A row that is on stays on.
-- What the policies do for every module with a plan applies to it: an
-- admin's update that leaves it on is refused below the plan, switching it
-- off is open on every plan, and once off it is switched on again only at
-- the plan. What happens to such organizations is the owner's decision, made
-- after a read-only count (counts only, see the kit's query).
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. Preflight: org_can_enable_module is the body this file was proven
--      against (md5, sql, STABLE, SECURITY DEFINER, search_path public,
--      owner postgres, run by authenticated, service_role and the owner),
--      org_effective_tier(uuid) is the body it was proven against with the
--      same posture and the same list of roles, is_org_member(uuid) is the
--      body the new rule calls, row security is on for organization_modules
--      and its two write policies for authenticated still depend on this
--      function and on the row's enabled column.
--   1. The check restated with the rules above. Same name, arguments,
--      result, language, volatility, SECURITY DEFINER and search_path
--      (public). EXECUTE restated for both functions in full (all four
--      roles decided): org_can_enable_module to authenticated and
--      service_role; org_effective_tier to service_role. The comment on the
--      check is restated.
--   2. Post-check: the new body, the posture of both functions, org_effective
--      _tier's body unchanged, and both lists of roles.
-- Applied as one transaction (the CLI runs each migration file as one).
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- The preflight and the post-check read catalogs only. REVOKE, GRANT and
-- COMMENT write the two functions' catalog rows. Checking the new body
-- compiles it (check_function_bodies, on in the push); the body reads
-- public.organizations, so the compile takes an AccessShareLock on that
-- table, kept until the file's transaction commits (milliseconds). Nothing
-- else is locked: the calls to is_org_member and org_effective_tier lock no
-- table at compile time, and nothing on organization_modules or
-- organization_members is locked at all. AccessShareLock conflicts only with
-- ACCESS EXCLUSIVE: no read, write or row lock on organizations waits for it.
-- A write in flight finishes with the body it started with; the next one
-- runs the new body. lock_timeout 900ms ends the file with 55P03 and nothing
-- applied if an ACCESS EXCLUSIVE on organizations is held or queued; run it
-- again once that statement has finished.
-- scripts/db-concurrency/0543_migration_lock_footprint.sh proves each of
-- these on a local stack.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 hint s65_preflight (drift or a second run: nothing
-- applied), 55000 hint s65_postcheck (nothing applied) or 55P03 (see LOCKS:
-- nothing applied, run it again). Never 40001 or 40P01. The function raises
-- nothing; the policies' refusal is the 42501 they give for every module
-- with a plan.
--
-- ── RELEASE ORDER ──────────────────────────────────────────────────────────
-- Either order is safe. Nothing in the web app, the phone app or the
-- database's other functions calls org_effective_tier, and the one caller of
-- org_can_enable_module is the pair of policies above. The web switch checks
-- the plan on its own before it writes; the database refuses a write that
-- does not come through the switch.
--
-- ── ROLLBACK (the owner's call only) ───────────────────────────────────────
-- A forward migration that restates the previous body of the check and the
-- previous list of roles for org_effective_tier. The migration stays
-- recorded as applied.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $pre_s65$
declare
  v_bad text := '';
  r     record;
  p     record;
begin
  -- The check this file restates.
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
    if r.got <> '9894689a4db8b2d29c5465bcf53b8a76' or r.owner <> 'postgres' or not r.prosecdef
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

  -- The plan-tier helper the body calls.
  select pr.oid as poid, md5(pr.prosrc) as got, pr.prosecdef, pr.proconfig, pr.provolatile,
         (select l.lanname from pg_language l where l.oid = pr.prolang) as lang,
         pr.prorettype::regtype::text as rettype,
         pg_get_userbyid(pr.proowner) as owner,
         (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                            order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
            from aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) a) as roles
    into r
    from (select 1) one
    left join pg_proc pr on pr.oid = to_regprocedure('public.org_effective_tier(uuid)');
  if r.poid is null then
    v_bad := v_bad || ' public.org_effective_tier(uuid) missing;';
  else
    if r.got <> 'd9e48207b1805f0b05646d56de6ae546' or r.owner <> 'postgres' or not r.prosecdef
       or r.proconfig is distinct from array['search_path=public']
       or r.provolatile <> 's' or r.lang <> 'plpgsql' or r.rettype <> 'text' then
      v_bad := v_bad || format(' public.org_effective_tier(uuid) drifted (md5 %s, definer %s, owner %s, settings %s, volatility %s, language %s, returns %s);',
                               r.got, r.prosecdef, r.owner, coalesce(r.proconfig::text, 'none'),
                               r.provolatile, r.lang, r.rettype);
    end if;
    if r.roles is distinct from 'authenticated,postgres,service_role' then
      v_bad := v_bad || format(' public.org_effective_tier(uuid) may be run by %s, not by the expected roles;',
                               coalesce(r.roles, 'nobody'));
    end if;
  end if;

  -- The membership test the new rule calls.
  select pr.oid as poid, md5(pr.prosrc) as got, pr.prosecdef, pr.proconfig, pr.provolatile,
         (select l.lanname from pg_language l where l.oid = pr.prolang) as lang,
         pr.prorettype::regtype::text as rettype,
         pg_get_userbyid(pr.proowner) as owner
    into r
    from (select 1) one
    left join pg_proc pr on pr.oid = to_regprocedure('public.is_org_member(uuid)');
  if r.poid is null then
    v_bad := v_bad || ' public.is_org_member(uuid) missing;';
  elsif r.got <> '76492a6556e9f6a7c33d942aa9726f9f' or r.owner <> 'postgres' or not r.prosecdef
        or r.proconfig is distinct from array['search_path=public']
        or r.provolatile <> 's' or r.lang <> 'sql' or r.rettype <> 'boolean' then
    v_bad := v_bad || format(' public.is_org_member(uuid) drifted (md5 %s, definer %s, owner %s, settings %s, volatility %s, language %s, returns %s);',
                             r.got, r.prosecdef, r.owner, coalesce(r.proconfig::text, 'none'),
                             r.provolatile, r.lang, r.rettype);
  end if;

  -- The two policies that ask the check: for authenticated, and each
  -- depending on this function and on the row's enabled column (read from
  -- pg_depend, the catalog's own record of what a policy's rule names; the
  -- rule's text is not printed here, which would lock the table).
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
    raise exception 's65_preflight:%', v_bad using errcode = '55000', hint = 's65_preflight';
  end if;
end
$pre_s65$;

-- ═══ 1. The plan check and who may run the plan-tier helper ════════════════
-- md5(prosrc) of the check after this statement: 2f5ff46e9079e8b2e41e05d4d6484b66
create or replace function public.org_can_enable_module(org_id uuid, p_module text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select
    ((select auth.uid()) is null or public.is_org_member(org_id))
    and (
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
          when 'instant_size_count' then 2
          when 'sports' then 2
          when 'b2b_portal' then 2
          when 'api_access' then 3
          else 0
        end
      )
    );
$$;

revoke execute on function public.org_can_enable_module(uuid, text) from public, anon;
grant  execute on function public.org_can_enable_module(uuid, text) to authenticated, service_role;

revoke execute on function public.org_effective_tier(uuid) from public, anon, authenticated;
grant  execute on function public.org_effective_tier(uuid) to service_role;

comment on function public.org_can_enable_module(uuid, text) is
  'May this organization turn this module on? Answered only to a member of the organization and to a context with no end user (auth.uid() is null); anyone else gets false. True when every module is included for it (organizations.all_modules_comp), or when its plan (org_effective_tier) is at least the module''s minimum plan. Names each module that has one: lot_serial, reports_advanced, ai_shelf_scan, instant_size_count, sports and b2b_portal at Business; api_access at Enterprise. A module it does not name is allowed on every plan. Read-only boolean asked by the organization_modules write policies (0219) for a row that is on. Mirrors minPlan in packages/core/src/modules/registry.ts: change both or neither. SECURITY DEFINER, search_path public, EXECUTE to authenticated and service_role.';

-- ═══ 2. Post-check ═════════════════════════════════════════════════════════
do $post_s65$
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
  if r.got is distinct from '2f5ff46e9079e8b2e41e05d4d6484b66' then
    v_bad := v_bad || format(' the check is not the body this file states (md5 %s);', coalesce(r.got, 'none'));
  end if;
  if r.owner is distinct from 'postgres' or r.prosecdef is not true
     or r.proconfig is distinct from array['search_path=public']
     or r.provolatile is distinct from 's' or r.lang is distinct from 'sql' then
    v_bad := v_bad || format(' the check: definer %s, owner %s, settings %s, volatility %s, language %s;',
                             r.prosecdef, r.owner, coalesce(r.proconfig::text, 'none'), r.provolatile, r.lang);
  end if;
  if r.roles is distinct from 'authenticated,postgres,service_role' then
    v_bad := v_bad || format(' the check may be run by %s, expected authenticated,postgres,service_role;', coalesce(r.roles, 'nobody'));
  end if;

  select md5(pr.prosrc) as got, pr.prosecdef, pr.proconfig, pr.provolatile,
         (select l.lanname from pg_language l where l.oid = pr.prolang) as lang,
         pg_get_userbyid(pr.proowner) as owner,
         (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                            order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
            from aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) a) as roles
    into r
    from pg_proc pr where pr.oid = to_regprocedure('public.org_effective_tier(uuid)');
  if r.got is distinct from 'd9e48207b1805f0b05646d56de6ae546' then
    v_bad := v_bad || format(' the plan-tier helper body changed (md5 %s);', coalesce(r.got, 'none'));
  end if;
  if r.owner is distinct from 'postgres' or r.prosecdef is not true
     or r.proconfig is distinct from array['search_path=public']
     or r.provolatile is distinct from 's' or r.lang is distinct from 'plpgsql' then
    v_bad := v_bad || format(' the plan-tier helper: definer %s, owner %s, settings %s, volatility %s, language %s;',
                             r.prosecdef, r.owner, coalesce(r.proconfig::text, 'none'), r.provolatile, r.lang);
  end if;
  if r.roles is distinct from 'postgres,service_role' then
    v_bad := v_bad || format(' the plan-tier helper may be run by %s, expected postgres,service_role;', coalesce(r.roles, 'nobody'));
  end if;

  if v_bad <> '' then
    raise exception 's65_postcheck:%', v_bad using errcode = '55000', hint = 's65_postcheck';
  end if;
end
$post_s65$;

reset lock_timeout;
