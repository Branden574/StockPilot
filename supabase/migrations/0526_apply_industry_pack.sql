-- Applying an industry template is one database transaction (docket B9).
--
-- ── WHAT COULD GO WRONG ────────────────────────────────────────────────────
-- Settings, Industry, "Apply this setup" is two writes sent by the web server
-- as two separate requests: first the template's modules are switched on
-- (organization_modules), then the organization's template name and its
-- labels are set (organizations.domain_pack and terminology). Each request
-- commits on its own. When the second one fails (a dropped connection, a
-- timeout, a refused or empty update), the person reads "Something went
-- wrong" while the modules of the template they picked are already on and
-- the organization still carries the name and labels of the old one.
-- Nothing puts that back. Two admins applying two templates at the same
-- moment can also end with one template's modules and the other's name,
-- because the labels are read before they are written with nothing held in
-- between.
--
-- ── WHAT THIS DOES ─────────────────────────────────────────────────────────
-- One new function, public.apply_industry_pack(p_org_id, p_pack, p_modules,
-- p_terminology), does the same work in one statement, so either all of it
-- is kept or none of it:
--   1. takes the organization's row FOR NO KEY UPDATE (one apply at a time
--      for an organization; a row being added for the organization elsewhere
--      at that moment, which only needs the organization to stay, is not
--      held up and does not hold this up);
--   2. switches on each listed module that is not on yet, stamping who and
--      when, as the web server did; a module already on is not touched and
--      a module outside the list is never switched off;
--   3. sets domain_pack, and fills only the labels the organization has not
--      changed itself (missing, empty or still the product's default), by
--      the same rule the web server applied; a label longer than 40
--      characters, the bound of the label editor, refuses the whole call;
--   4. answers with the state before and after, which the web server writes
--      to the audit log as before.
-- A second apply of the same template switches nothing on, keeps every
-- stamp, and leaves the labels as they are.
--
-- WHO MAY CALL IT. The function is SECURITY INVOKER: it runs as the signed-in
-- caller, so every row it reads or writes passes the same row level security
-- policies the two separate writes pass today (organizations_update,
-- org_modules_admin_insert, org_modules_admin_update: owner or admin of that
-- organization, and the plan rule for a module the plan does not include),
-- and the billing column guard on organizations still sees the caller's
-- role. It adds no way to write anything the caller could not already write.
-- It also says so itself before writing: no signed-in caller, or a caller who
-- is not an owner or admin of p_org_id (another organization's id included,
-- and an id that does not exist), is refused with 42501. EXECUTE is for
-- authenticated only; nothing for PUBLIC, anon or service_role.
--
-- The list of modules and the labels come from the caller, as they do today
-- (the template catalog lives in the application). The function trusts them
-- no further than a direct write is trusted: the policies judge every row.
-- The template name is judged by the column's own CHECK. A label for one of
-- the four keys is at most 40 characters, as in the label editor.
--
-- ── WHAT THIS MIGRATION DOES ───────────────────────────────────────────────
--   0. Preflight (catalogs only): no function of this name exists yet (which
--      is also what refuses a second run); the two tables have row level
--      security on and the three write policies named above; the columns the
--      function reads and writes have the types it expects;
--      organization_modules has its (organization_id, module_id) primary
--      key; has_org_role(uuid, text) exists.
--   1. The function, its EXECUTE list and its comment.
--   2. Post-check: the body, SECURITY INVOKER, search_path, owner and
--      EXECUTE list are the ones this file states.
-- Applied as one transaction (the CLI runs each migration file as one). No
-- row is written, changed or removed. No table, column, policy, trigger,
-- view or sequence is created, dropped or changed.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- CREATE FUNCTION, REVOKE, GRANT and COMMENT on a function write the
-- catalogs only, and the two checks read only the catalogs. The file takes
-- no lock on any table outside the catalogs, so it has no lock prelude.
-- scripts/db-concurrency/0526_migration_lock_footprint.sh proves it on the
-- local stack. lock_timeout 900ms bounds anything unforeseen.
-- The function itself, when called, holds a FOR NO KEY UPDATE row lock on
-- one organizations row and row locks on that organization's module rows
-- until its statement ends; it waits at most 5 s for them (lock_timeout, its
-- own setting). That is the lock a plain UPDATE of the row takes: it does
-- not conflict with the FOR KEY SHARE lock a foreign key check takes on the
-- organization's row, so rows being added for the organization and an apply
-- never wait for each other on that row.
-- scripts/db-concurrency/0526_apply_races.sh runs the two-session cases.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 hint b9_preflight (drift or a second run: nothing
-- applied) or 55000 hint b9_postcheck (nothing applied).
-- The function raises 42501 (not an owner or admin of the organization; also
-- what a policy raises for a module the plan does not include), 22023 (the
-- arguments are not the shape described, a label longer than 40 characters
-- included), 23514 (a template name the column
-- does not allow), P0002 (the organization's row was not updated) and 55P03
-- (the row stayed locked past 5 s). Each of them undoes the whole call.
-- Never 40001 or 40P01.
--
-- ── RELEASE ORDER ──────────────────────────────────────────────────────────
-- Either order. The web server calls the function when it exists and falls
-- back to the two separate writes when the database answers that it does
-- not (42883, PGRST202), so a web build that knows the function works
-- before this file is pushed, and a web build from before this file never
-- calls it. The phone has no industry template screen.
--
-- ── ROLLBACK (the owner's call only) ───────────────────────────────────────
-- A forward migration that drops the function. The web server then falls
-- back to the two separate writes by itself. The migration stays recorded as
-- applied.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $pre_b9$
declare
  v_bad text := '';
  v_n   integer;
begin
  -- Not there yet. Also what refuses a second run of this file.
  select count(*) into v_n
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.proname = 'apply_industry_pack';
  if v_n <> 0 then
    v_bad := v_bad || ' a function named public.apply_industry_pack already exists;';
  end if;

  if to_regclass('public.organizations') is null or to_regclass('public.organization_modules') is null then
    v_bad := v_bad || ' public.organizations or public.organization_modules is missing;';
  else
    -- The function runs as the caller: row level security is what decides.
    select count(*) into v_n
      from pg_class c
     where c.oid in ('public.organizations'::regclass, 'public.organization_modules'::regclass)
       and c.relrowsecurity;
    if v_n <> 2 then
      v_bad := v_bad || ' row level security is not on for both organizations and organization_modules;';
    end if;
    select count(*) into v_n
      from pg_policy pol
     where (pol.polrelid = 'public.organizations'::regclass
            and pol.polname = 'organizations_update' and pol.polcmd = 'w')
        or (pol.polrelid = 'public.organization_modules'::regclass
            and pol.polname = 'org_modules_admin_insert' and pol.polcmd = 'a')
        or (pol.polrelid = 'public.organization_modules'::regclass
            and pol.polname = 'org_modules_admin_update' and pol.polcmd = 'w');
    if v_n <> 3 then
      v_bad := v_bad || ' one of the write policies organizations_update, org_modules_admin_insert, org_modules_admin_update is missing;';
    end if;

    -- The columns the function reads and writes.
    select count(*) into v_n
      from pg_attribute a
     where not a.attisdropped
       and (   (a.attrelid = 'public.organizations'::regclass and a.attname = 'id' and a.atttypid = 'uuid'::regtype)
            or (a.attrelid = 'public.organizations'::regclass and a.attname = 'domain_pack' and a.atttypid = 'text'::regtype)
            or (a.attrelid = 'public.organizations'::regclass and a.attname = 'terminology' and a.atttypid = 'jsonb'::regtype)
            or (a.attrelid = 'public.organization_modules'::regclass and a.attname = 'organization_id' and a.atttypid = 'uuid'::regtype)
            or (a.attrelid = 'public.organization_modules'::regclass and a.attname = 'module_id' and a.atttypid = 'text'::regtype)
            or (a.attrelid = 'public.organization_modules'::regclass and a.attname = 'enabled' and a.atttypid = 'boolean'::regtype)
            or (a.attrelid = 'public.organization_modules'::regclass and a.attname = 'tier' and a.atttypid = 'text'::regtype)
            or (a.attrelid = 'public.organization_modules'::regclass and a.attname = 'enabled_at' and a.atttypid = 'timestamptz'::regtype)
            or (a.attrelid = 'public.organization_modules'::regclass and a.attname = 'enabled_by' and a.atttypid = 'uuid'::regtype));
    if v_n <> 9 then
      v_bad := v_bad || format(' %s of the 9 columns the function uses have the expected type;', v_n);
    end if;

    -- ON CONFLICT (organization_id, module_id) needs this key.
    if not exists (
         select 1
           from pg_constraint con
          where con.conrelid = 'public.organization_modules'::regclass
            and con.contype = 'p'
            and (select array_agg(a.attname::text order by a.attname::text)
                   from unnest(con.conkey) k
                   join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k)
                = array['module_id', 'organization_id']) then
      v_bad := v_bad || ' organization_modules has no (organization_id, module_id) primary key;';
    end if;
  end if;

  if to_regprocedure('public.has_org_role(uuid, text)') is null then
    v_bad := v_bad || ' public.has_org_role(uuid, text) is missing;';
  end if;

  if v_bad <> '' then
    raise exception 'b9_preflight:%', v_bad using errcode = '55000', hint = 'b9_preflight';
  end if;
end
$pre_b9$;

-- ═══ 1. apply_industry_pack ════════════════════════════════════════════════
-- New in this file; md5(prosrc) 7c5a13f1204848de62ab528a31802d1e.
create function public.apply_industry_pack(
  p_org_id      uuid,
  p_pack        text,
  p_modules     jsonb,
  p_terminology jsonb
) returns jsonb
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
set lock_timeout = '5s'
as $$
declare
  c_refused  constant text := 'Only owners and admins can apply an industry template.';
  c_shape    constant text := 'Invalid industry pack contents.';
  c_keys     constant text[] := array['charter_singular', 'charter_plural', 'warehouse_singular', 'warehouse_plural'];
  c_defaults constant jsonb := jsonb_build_object(
    'charter_singular', 'Charter', 'charter_plural', 'Charters',
    'warehouse_singular', 'Warehouse', 'warehouse_plural', 'Warehouses');
  v_uid      uuid := (select auth.uid());
  v_org      record;
  v_before   text[];
  v_new      text[];
  v_terms    jsonb;
  v_changed  boolean := false;
  v_key      text;
  v_preset   text;
  v_rows     integer;
begin
  -- Who: a signed-in owner or admin of this organization. The row level
  -- security policies below apply the same rule to every row; this says it
  -- first, with one answer for "not yours", "not an admin" and "no such
  -- organization".
  if v_uid is null or p_org_id is null or not coalesce(public.has_org_role(p_org_id, 'admin'), false) then
    raise exception '%', c_refused using errcode = '42501';
  end if;

  -- What: a template name, a list of {module_id, tier} and a map of labels.
  if p_pack is null or p_pack = ''
     or jsonb_typeof(p_modules) is distinct from 'array'
     or jsonb_typeof(p_terminology) is distinct from 'object' then
    raise exception '%', c_shape using errcode = '22023';
  end if;
  if jsonb_array_length(p_modules) > 64 then
    raise exception '%', c_shape using errcode = '22023';
  end if;
  -- Core modules are always on and have no switch, so a template never lists
  -- one: only the two tiers that can be switched.
  if exists (
       select 1
         from jsonb_array_elements(p_modules) as e(m)
        where jsonb_typeof(e.m) is distinct from 'object'
           or jsonb_typeof(e.m->'module_id') is distinct from 'string'
           or jsonb_typeof(e.m->'tier') is distinct from 'string'
           or (e.m->>'module_id') = ''
           or length(e.m->>'module_id') > 64
           or (e.m->>'tier') not in ('optional', 'premium')) then
    raise exception '%', c_shape using errcode = '22023';
  end if;
  if (select count(*) <> count(distinct e.m->>'module_id') from jsonb_array_elements(p_modules) as e(m)) then
    raise exception '%', c_shape using errcode = '22023';
  end if;
  -- A label is at most 40 characters, the bound of the label editor. Only
  -- the four known keys are read at all.
  if exists (
       select 1
         from unnest(c_keys) as k(key)
        where jsonb_typeof(p_terminology->k.key) = 'string'
          and length(p_terminology->>k.key) > 40) then
    raise exception '%', c_shape using errcode = '22023';
  end if;

  -- One apply at a time for an organization. FOR NO KEY UPDATE is the lock a
  -- plain UPDATE of the row takes: it conflicts with itself and with any
  -- UPDATE, and not with the FOR KEY SHARE lock of a foreign key check. It
  -- passes the update policy too, so a caller who may not change the row
  -- does not find it.
  select o.domain_pack, o.terminology into v_org
    from public.organizations o
   where o.id = p_org_id
     for no key update;
  if not found then
    raise exception '%', c_refused using errcode = '42501';
  end if;

  select coalesce(array_agg(om.module_id order by om.module_id), '{}') into v_before
    from public.organization_modules om
   where om.organization_id = p_org_id and om.enabled;

  -- 1) Switch on what the template lists and is not on yet. Never switches
  --    anything off; never stamps a module that is already on again.
  with switched as (
    insert into public.organization_modules as om
      (organization_id, module_id, enabled, tier, enabled_at, enabled_by)
    select p_org_id, e.m->>'module_id', true, e.m->>'tier', now(), v_uid
      from jsonb_array_elements(p_modules) as e(m)
     where not ((e.m->>'module_id') = any (v_before))
    on conflict (organization_id, module_id) do update
      set enabled    = true,
          tier       = excluded.tier,
          enabled_at = excluded.enabled_at,
          enabled_by = excluded.enabled_by
      where not om.enabled
    returning om.module_id
  )
  select coalesce(array_agg(s.module_id order by s.module_id), '{}') into v_new from switched s;

  -- 2) Labels: fill only the ones the organization has not changed itself
  --    (missing, empty, not text, or still the product's default).
  v_terms := case when jsonb_typeof(v_org.terminology) = 'object' then v_org.terminology else '{}'::jsonb end;
  foreach v_key in array c_keys loop
    continue when jsonb_typeof(p_terminology->v_key) is distinct from 'string';
    v_preset := p_terminology->>v_key;
    continue when v_preset = '';
    continue when jsonb_typeof(v_terms->v_key) = 'string'
              and (v_terms->>v_key) <> ''
              and (v_terms->>v_key) <> (c_defaults->>v_key);
    if (v_terms->v_key) is distinct from to_jsonb(v_preset) then
      v_terms := jsonb_set(v_terms, array[v_key], to_jsonb(v_preset), true);
      v_changed := true;
    end if;
  end loop;

  -- 3) The organization's row: these two columns and no other.
  if v_changed then
    update public.organizations o
       set domain_pack = p_pack, terminology = v_terms
     where o.id = p_org_id;
  else
    update public.organizations o
       set domain_pack = p_pack
     where o.id = p_org_id;
  end if;
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then
    raise exception 'apply_industry_pack: the organization row was not updated (% rows).', v_rows
      using errcode = 'P0002';
  end if;

  return jsonb_build_object(
    'before', jsonb_build_object(
      'domainPack', v_org.domain_pack,
      'terminology', v_org.terminology,
      'enabled', to_jsonb(v_before)),
    'after', jsonb_build_object(
      'domainPack', p_pack,
      'terminology', case when v_changed then v_terms else v_org.terminology end,
      'enabled', to_jsonb(v_before || v_new),
      'modulesEnabled', to_jsonb(v_new)));
end;
$$;

revoke all on function public.apply_industry_pack(uuid, text, jsonb, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.apply_industry_pack(uuid, text, jsonb, jsonb) to authenticated;

comment on function public.apply_industry_pack(uuid, text, jsonb, jsonb) is
  'Applies an industry template to one organization in one transaction (0526, docket B9): under a FOR NO KEY '
  'UPDATE lock on the organization''s row, switches on each listed module that is not on yet (enabled_at now, '
  'enabled_by the caller; a module already on keeps its stamp, nothing is switched off), sets '
  'organizations.domain_pack, and fills only the terminology keys the organization has not changed (missing, '
  'empty or the product default). p_modules is [{"module_id": text, "tier": "optional" | "premium"}], '
  'p_terminology a map of the four label keys, each at most 40 characters (longer: 22023). Returns '
  '{before, after} with domainPack, terminology and the enabled module ids, and after.modulesEnabled for '
  'the modules this call switched on. SECURITY INVOKER: every row passes the caller''s row level security '
  '(owner or admin, and the plan rule for a module), and the body refuses anyone who is not an owner or '
  'admin of p_org_id with 42501. Any failure undoes the whole call. EXECUTE to authenticated only. Called '
  'by the web server''s applyIndustryPackAction.';

-- ═══ 2. Post-check ═════════════════════════════════════════════════════════
do $post_b9$
declare
  v_bad text := '';
  r     record;
begin
  select p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig, p.provolatile,
         pg_get_userbyid(p.proowner) as owner,
         (select string_agg(distinct case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end, ','
                            order by case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end)
            from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) as roles
    into r
    from (select 1) one
    left join pg_proc p on p.oid = to_regprocedure('public.apply_industry_pack(uuid, text, jsonb, jsonb)');
  if r.poid is null then
    v_bad := v_bad || ' the function was not created;';
  else
    if r.got is distinct from '7c5a13f1204848de62ab528a31802d1e' then
      v_bad := v_bad || format(' the body is not the one this file states (md5 %s);', coalesce(r.got, 'none'));
    end if;
    if r.owner is distinct from 'postgres' or r.prosecdef is not false or r.provolatile is distinct from 'v'
       or r.proconfig is distinct from array['search_path=public, pg_temp', 'lock_timeout=5s'] then
      v_bad := v_bad || format(' definer %s, volatility %s, owner %s, settings %s;',
                               r.prosecdef, r.provolatile, r.owner, coalesce(r.proconfig::text, 'none'));
    end if;
    if r.roles is distinct from 'authenticated,postgres' then
      v_bad := v_bad || format(' may be run by %s, expected authenticated,postgres;', coalesce(r.roles, 'nobody'));
    end if;
  end if;
  if (select count(*) from pg_proc p
       where p.pronamespace = 'public'::regnamespace and p.proname = 'apply_industry_pack') <> 1 then
    v_bad := v_bad || ' there is not exactly one function named public.apply_industry_pack;';
  end if;
  if v_bad <> '' then
    raise exception 'b9_postcheck:%', v_bad using errcode = '55000', hint = 'b9_postcheck';
  end if;
end
$post_b9$;

reset lock_timeout;
