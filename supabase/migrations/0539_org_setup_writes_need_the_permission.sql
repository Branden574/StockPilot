-- 0539_org_setup_writes_need_the_permission.sql
--
-- Write rules follow the app's checks: organization setup. Three row level
-- security rules are dropped and created again. No row of any table changes,
-- and no table, column, function, trigger or privilege is created, changed
-- or dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- An admin writes warehouses, charters and the links between them only while
-- holding organization:update (the permission the app asks before every such
-- write, assertCanEditOrganizationSetup). The owner, and an owner-level
-- Act-as seat, hold it by role. Members below admin write none of these,
-- with or without the permission: the role floor stays.
--   warehouses_admin_write  FOR ALL TO authenticated
--     USING and WITH CHECK  has_org_role(organization_id, 'admin')
--                           and has_permission(organization_id, 'organization:update')
--   charters_admin_write    FOR ALL TO authenticated, the same two terms
--   wc_admin_write          FOR ALL TO authenticated on warehouse_charters
--     USING                 an EXISTS over the link's charter c: admin of
--                           c.organization_id and holds organization:update
--                           there. No stamp term, so a link row that carries
--                           the wrong organization stays removable.
--     WITH CHECK            conjunct 1: that same EXISTS; conjunct 2: the
--                           link's warehouse belongs to the charter's
--                           organization (warehouse_in_org); conjunct 3: the
--                           link's own organization_id is the charter's.
--                           Conjuncts 2 and 3 are 0203's and 0321's text,
--                           word for word.
-- Reads, the organizations rules, every privilege and every trigger are as
-- they were. Each rule is restated whole in USING and in WITH CHECK, with
-- every column of its own table qualified, and dropped and created, never
-- altered.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight, two blocks (catalog reads; then the EXECUTE check, which
--      reads no catalog table): refuse (55000, hint s54_preflight, nothing
--      applied) unless the four helpers the rules call are the bodies this
--      file was written against (md5 of prosrc), SECURITY DEFINER, owned by
--      postgres, search_path public and executable by authenticated; row
--      level security is on and not forced on the three tables; each of the
--      three tables and organizations holds exactly the rules this file
--      replaces or keeps; the triggers and the privileges of the four tables
--      are as expected; and the admin role holds organization:update by
--      default (so the change cannot leave every admin without it). A second
--      run stops here.
--   1. The lock prelude (LOCKS below).
--   2. The three rules, their comments.
--   3. Post-check (55000, hint s54_postcheck): the three tables hold exactly
--      the new rules, the organizations rules, helpers, triggers and
--      privileges are unchanged, the three comments exist.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY, CREATE POLICY and COMMENT ON POLICY take ACCESS EXCLUSIVE on
-- public.warehouses, public.charters and public.warehouse_charters, and
-- through supautils (image 17.6.1.166) ACCESS EXCLUSIVE on every existing
-- table supautils.policy_grants lists for this role (auth, storage and
-- realtime tables, auth.users and auth.sessions among them), as 0514 and
-- earlier files measured. The link rule parses public.charters, which the
-- prelude already holds. The preflight reads catalogs, and the one data
-- table it reads (role_default_permissions), inside a block that is always
-- undone, so it ends holding no table lock. The prelude takes all the locks
-- at once, NOWAIT, retrying up to 40 times with a 50 to 150 ms pause that
-- holds nothing, and no later statement takes a new table lock: the file
-- never waits while holding one, so it cannot deadlock. From the prelude to
-- the commit (ms), reads of the three tables, sign-ins, token refreshes and
-- storage and realtime requests wait for the hold. lock_timeout 900ms bounds
-- anything unforeseen. scripts/db-concurrency/0539_migration_lock_footprint.sh
-- measures all of this. The file holds no trigger statement.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s54_preflight or s54_postcheck: drift, or a second run; nothing
-- applied. 55P03: busy after 40 attempts, or the 900 ms cap; nothing applied,
-- run it again. Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number (written against main with 0538 applied). Of
-- those, none changed a rule, a trigger or a privilege of these tables since
-- 0140, 0321 and 0402, nor the bodies of has_org_role, has_permission,
-- is_org_member or warehouse_in_org. A queued clean-up of the TRUNCATE,
-- REFERENCES, TRIGGER and MAINTAIN privileges touches no rule, so the two
-- may go in either order (this file's privilege check then needs that
-- clean-up's own expectations).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre539$
declare
  v_bad     text := '';
  v_found   jsonb := '{}'::jsonb;
  v_adm     integer;
  v_own     integer;
  v_trig    text;
  v_priv    text;
  r         record;
  -- The rules before this file, as the catalog deparses them (search_path
  -- 'public, extensions'): polname|polcmd|polpermissive|roles|using|check.
  v_w_old   constant text :=
    'warehouses_admin_write|*|true|authenticated'
    '|( SELECT has_org_role(warehouses.organization_id, ''admin''::text) AS has_org_role)'
    '|( SELECT has_org_role(warehouses.organization_id, ''admin''::text) AS has_org_role)'
    || E'\n' ||
    'warehouses_select|r|true|authenticated'
    '|(( SELECT is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT has_org_role(warehouses.organization_id, ''manager''::text) AS has_org_role) OR user_can_access_warehouse(auth.uid(), id, ''read''::text)))|-';
  v_c_old   constant text :=
    'charters_admin_write|*|true|authenticated'
    '|( SELECT has_org_role(charters.organization_id, ''admin''::text) AS has_org_role)'
    '|( SELECT has_org_role(charters.organization_id, ''admin''::text) AS has_org_role)'
    || E'\n' ||
    'charters_select|r|true|authenticated|( SELECT is_org_member(charters.organization_id) AS is_org_member)|-';
  v_wc_old  constant text :=
    'wc_admin_write|*|true|authenticated'
    '|(EXISTS ( SELECT 1' || E'\n' ||
    '   FROM charters c' || E'\n' ||
    '  WHERE ((c.id = warehouse_charters.charter_id) AND ( SELECT has_org_role(c.organization_id, ''admin''::text) AS has_org_role))))'
    '|((EXISTS ( SELECT 1' || E'\n' ||
    '   FROM charters c' || E'\n' ||
    '  WHERE ((c.id = warehouse_charters.charter_id) AND ( SELECT has_org_role(c.organization_id, ''admin''::text) AS has_org_role)))) AND ( SELECT warehouse_in_org(warehouse_charters.warehouse_id, ( SELECT c.organization_id' || E'\n' ||
    '           FROM charters c' || E'\n' ||
    '          WHERE (c.id = warehouse_charters.charter_id))) AS warehouse_in_org) AND (organization_id = ( SELECT c.organization_id' || E'\n' ||
    '   FROM charters c' || E'\n' ||
    '  WHERE (c.id = warehouse_charters.charter_id))))'
    || E'\n' ||
    'wc_select|r|true|public|(EXISTS ( SELECT 1' || E'\n' ||
    '   FROM organization_members m' || E'\n' ||
    '  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = warehouse_charters.organization_id) AND (m.accepted_at IS NOT NULL))))|-';
  v_o_rules constant text :=
    'organizations_delete|d|true|authenticated|( SELECT has_org_role(organizations.id, ''owner''::text) AS has_org_role)|-'
    || E'\n' ||
    'organizations_select|r|true|authenticated|( SELECT is_org_member(organizations.id) AS is_org_member)|-'
    || E'\n' ||
    'organizations_update|w|true|authenticated'
    '|( SELECT has_org_role(organizations.id, ''admin''::text) AS has_org_role)'
    '|( SELECT has_org_role(organizations.id, ''admin''::text) AS has_org_role)';
  -- Select, insert, update and delete of anon, authenticated and service_role
  -- on the four tables, as the catalog reports them.
  v_priv_want constant text :=
    'anon.charters=tttt authenticated.charters=tttt service_role.charters=tttt '
    'anon.organizations=tttt authenticated.organizations=tttt service_role.organizations=tttt '
    'anon.warehouse_charters=tttt authenticated.warehouse_charters=tttt service_role.warehouse_charters=tttt '
    'anon.warehouses=tttf authenticated.warehouses=tttf service_role.warehouses=tttt';
begin
  -- The helpers the rules call: the bodies this file was written against,
  -- definer, owned by postgres, search_path public. That authenticated may
  -- call them is checked in the next block, which reads no catalog table.
  for r in
    select v.sig, v.want, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',     '10422b29a6e15acd003d4f11ed28e90c'),
        ('public.has_permission(uuid,text)',   'cc0accdad7e2fdf4f88aa82aa887e85f'),
        ('public.is_org_member(uuid)',         '76492a6556e9f6a7c33d942aa9726f9f'),
        ('public.warehouse_in_org(uuid,uuid)', 'f2be5534bb6d64be28a9ee2dacc3d46d')
      ) v(sig, want)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
          or r.proconfig is distinct from array['search_path=public'] then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s, config %s);',
                               r.sig, r.got, r.prosecdef, r.owner, r.proconfig);
    end if;
  end loop;

  -- Row level security is on and not forced on the three tables.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.warehouses'), ('public.charters'), ('public.warehouse_charters')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The rules of the three tables and of organizations, deparsed in a block
  -- that is always undone, with search_path pinned inside it, so the text
  -- does not depend on the session's search_path and nothing the block locks
  -- outlives it. The same block counts the admin and owner rows of
  -- role_default_permissions. Variables keep their values when the block is
  -- undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    for r in
      select c.relname::text as tbl,
             string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                        || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                              from unnest(pol.polroles) x)
                        || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                        || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname) as pols
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
       where pol.polrelid in (to_regclass('public.warehouses'), to_regclass('public.charters'),
                              to_regclass('public.warehouse_charters'), to_regclass('public.organizations'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    select count(*) filter (where d.role = 'admin'), count(*) filter (where d.role = 'owner')
      into v_adm, v_own
      from public.role_default_permissions d
     where d.permission = 'organization:update';
    raise exception using errcode = 'XX539', message = 'undo';
  exception when sqlstate 'XX539' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('warehouses', v_w_old), ('charters', v_c_old),
                   ('warehouse_charters', v_wc_old), ('organizations', v_o_rules)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' public.%s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;

  -- The lock-out guard: the admin role holds organization:update by default,
  -- and the owner has no default row of its own.
  if v_adm is distinct from 1 or v_own is distinct from 0 then
    v_bad := v_bad || format(' role_default_permissions drifted (admin rows %s, owner rows %s);', v_adm, v_own);
  end if;

  -- The triggers of the four tables.
  for r in
    select v.tbl, v.want, (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                             from pg_trigger t
                            where t.tgrelid = to_regclass(v.tbl) and not t.tgisinternal) as got
      from (values
        ('public.warehouses', 'trg_seed_warehouse_locations:O,trg_warehouses_all_warehouse_access:O,trg_zz_forget_draw_scope:O,trg_zz_warehouses_organization_fixed:O,warehouses_set_updated_at:O'),
        ('public.charters', 'charters_set_updated_at:O,trg_zz_charters_organization_fixed:O'),
        ('public.warehouse_charters', null),
        ('public.organizations', 'organizations_billing_guard:O,organizations_logo_guard:O,organizations_set_updated_at:O,trg_seed_org_modules:O,trg_zz_record_mfa_policy_change:O')
      ) v(tbl, want)
  loop
    if r.got is distinct from r.want then
      v_bad := v_bad || format(' triggers drifted (%s: %s);', r.tbl, coalesce(r.got, 'none'));
    end if;
  end loop;

  -- The privileges (this file changes none).
  select string_agg(r2.role || '.' || c.t || '='
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                    ' ' order by c.t, r2.role)
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('warehouses'), ('charters'), ('warehouse_charters'), ('organizations')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's54_preflight:%', v_bad using errcode = '55000', hint = 's54_preflight';
  end if;
end
$pre539$;

-- The preflight's second part: authenticated may call each helper (the rules
-- run as the writer). The block above has found every one of them.
do $pre539$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.has_org_role(uuid,text)',
    'public.has_permission(uuid,text)',
    'public.is_org_member(uuid)',
    'public.warehouse_in_org(uuid,uuid)']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's54_preflight:%', v_bad using errcode = '55000', hint = 's54_preflight';
  end if;
end
$pre539$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * the three tables: ACCESS EXCLUSIVE (their rule statements);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock539$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.warehouses, public.charters, public.warehouse_charters
        in access exclusive mode nowait;
      if v_grants is not null then
        for v_name in
          select jsonb_array_elements_text(coalesce(v_grants::jsonb -> current_user::text, '[]'::jsonb))
        loop
          v_rel := to_regclass(v_name);
          if v_rel is not null then
            execute format('lock table only %s in access exclusive mode nowait', v_rel);
          end if;
        end loop;
      end if;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock539$;

-- ═══ 2a. warehouses ═════════════════════════════════════════════════════════
drop policy if exists warehouses_admin_write on public.warehouses;
create policy warehouses_admin_write on public.warehouses
  for all to authenticated
  using (
    ( select public.has_org_role(warehouses.organization_id, 'admin') )
    and ( select public.has_permission(warehouses.organization_id, 'organization:update') )
  )
  with check (
    ( select public.has_org_role(warehouses.organization_id, 'admin') )
    and ( select public.has_permission(warehouses.organization_id, 'organization:update') )
  );

-- ═══ 2b. charters ═══════════════════════════════════════════════════════════
drop policy if exists charters_admin_write on public.charters;
create policy charters_admin_write on public.charters
  for all to authenticated
  using (
    ( select public.has_org_role(charters.organization_id, 'admin') )
    and ( select public.has_permission(charters.organization_id, 'organization:update') )
  )
  with check (
    ( select public.has_org_role(charters.organization_id, 'admin') )
    and ( select public.has_permission(charters.organization_id, 'organization:update') )
  );

-- ═══ 2c. warehouse_charters ═════════════════════════════════════════════════
drop policy if exists wc_admin_write on public.warehouse_charters;
create policy wc_admin_write on public.warehouse_charters
  for all to authenticated
  using (
    -- An admin of the link's charter's organization who holds the permission
    -- there. No stamp term: a link row that carries the wrong organization
    -- stays removable (0321).
    exists (
      select 1
      from public.charters c
      where c.id = warehouse_charters.charter_id
        and ( select public.has_org_role(c.organization_id, 'admin') )
        and ( select public.has_permission(c.organization_id, 'organization:update') )
    )
  )
  with check (
    -- CONJUNCT 1 of 3: the USING term.
    exists (
      select 1
      from public.charters c
      where c.id = warehouse_charters.charter_id
        and ( select public.has_org_role(c.organization_id, 'admin') )
        and ( select public.has_permission(c.organization_id, 'organization:update') )
    )

    -- CONJUNCT 2 of 3 — RESTATED VERBATIM from 0203 and 0321 (the warehouse
    -- FK must belong to the charter's org).
    and ( select public.warehouse_in_org(
            warehouse_charters.warehouse_id,
            (select c.organization_id from public.charters c where c.id = warehouse_charters.charter_id)
          ) )

    -- CONJUNCT 3 of 3 — RESTATED VERBATIM from 0321. The row's own tenant
    -- stamp must agree with the charter it describes.
    and warehouse_charters.organization_id = (
      select c.organization_id
      from public.charters c
      where c.id = warehouse_charters.charter_id
    )
  );

comment on policy warehouses_admin_write on public.warehouses is
  '0539: an admin of the organization who holds organization:update writes warehouses (the web asks the same, assertCanEditOrganizationSetup). The owner holds the permission by role.';
comment on policy charters_admin_write on public.charters is
  '0539: an admin of the organization who holds organization:update writes charters (the web asks the same, assertCanEditOrganizationSetup). The owner holds the permission by role.';
comment on policy wc_admin_write on public.warehouse_charters is
  '0539: an admin of the charter''s organization who holds organization:update writes warehouse-charter links; WITH CHECK also keeps the warehouse-in-organization and organization-stamp conjuncts (0203, 0321).';

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post539$
declare
  v_bad     text := '';
  v_found   jsonb := '{}'::jsonb;
  v_priv    text;
  r         record;
  v_w_new   constant text :=
    'warehouses_admin_write|*|true|authenticated'
    '|(( SELECT has_org_role(warehouses.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(warehouses.organization_id, ''organization:update''::text) AS has_permission))'
    '|(( SELECT has_org_role(warehouses.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(warehouses.organization_id, ''organization:update''::text) AS has_permission))'
    || E'\n' ||
    'warehouses_select|r|true|authenticated'
    '|(( SELECT is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT has_org_role(warehouses.organization_id, ''manager''::text) AS has_org_role) OR user_can_access_warehouse(auth.uid(), id, ''read''::text)))|-';
  v_c_new   constant text :=
    'charters_admin_write|*|true|authenticated'
    '|(( SELECT has_org_role(charters.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(charters.organization_id, ''organization:update''::text) AS has_permission))'
    '|(( SELECT has_org_role(charters.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(charters.organization_id, ''organization:update''::text) AS has_permission))'
    || E'\n' ||
    'charters_select|r|true|authenticated|( SELECT is_org_member(charters.organization_id) AS is_org_member)|-';
  v_wc_new  constant text :=
    'wc_admin_write|*|true|authenticated'
    '|(EXISTS ( SELECT 1' || E'\n' ||
    '   FROM charters c' || E'\n' ||
    '  WHERE ((c.id = warehouse_charters.charter_id) AND ( SELECT has_org_role(c.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(c.organization_id, ''organization:update''::text) AS has_permission))))'
    '|((EXISTS ( SELECT 1' || E'\n' ||
    '   FROM charters c' || E'\n' ||
    '  WHERE ((c.id = warehouse_charters.charter_id) AND ( SELECT has_org_role(c.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(c.organization_id, ''organization:update''::text) AS has_permission)))) AND ( SELECT warehouse_in_org(warehouse_charters.warehouse_id, ( SELECT c.organization_id' || E'\n' ||
    '           FROM charters c' || E'\n' ||
    '          WHERE (c.id = warehouse_charters.charter_id))) AS warehouse_in_org) AND (organization_id = ( SELECT c.organization_id' || E'\n' ||
    '   FROM charters c' || E'\n' ||
    '  WHERE (c.id = warehouse_charters.charter_id))))'
    || E'\n' ||
    'wc_select|r|true|public|(EXISTS ( SELECT 1' || E'\n' ||
    '   FROM organization_members m' || E'\n' ||
    '  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = warehouse_charters.organization_id) AND (m.accepted_at IS NOT NULL))))|-';
  v_o_rules constant text :=
    'organizations_delete|d|true|authenticated|( SELECT has_org_role(organizations.id, ''owner''::text) AS has_org_role)|-'
    || E'\n' ||
    'organizations_select|r|true|authenticated|( SELECT is_org_member(organizations.id) AS is_org_member)|-'
    || E'\n' ||
    'organizations_update|w|true|authenticated'
    '|( SELECT has_org_role(organizations.id, ''admin''::text) AS has_org_role)'
    '|( SELECT has_org_role(organizations.id, ''admin''::text) AS has_org_role)';
  v_priv_want constant text :=
    'anon.charters=tttt authenticated.charters=tttt service_role.charters=tttt '
    'anon.organizations=tttt authenticated.organizations=tttt service_role.organizations=tttt '
    'anon.warehouse_charters=tttt authenticated.warehouse_charters=tttt service_role.warehouse_charters=tttt '
    'anon.warehouses=tttf authenticated.warehouses=tttf service_role.warehouses=tttt';
begin
  -- The rules: the new text on the three tables, organizations unchanged.
  begin
    perform set_config('search_path', 'public, extensions', true);
    for r in
      select c.relname::text as tbl,
             string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                        || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                              from unnest(pol.polroles) x)
                        || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                        || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname) as pols
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
       where pol.polrelid in (to_regclass('public.warehouses'), to_regclass('public.charters'),
                              to_regclass('public.warehouse_charters'), to_regclass('public.organizations'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    raise exception using errcode = 'XX539', message = 'undo';
  exception when sqlstate 'XX539' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('warehouses', v_w_new), ('charters', v_c_new),
                   ('warehouse_charters', v_wc_new), ('organizations', v_o_rules)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' public.%s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;

  -- The comments.
  if (select count(*)
        from pg_policy pol
       where pol.polrelid in (to_regclass('public.warehouses'), to_regclass('public.charters'), to_regclass('public.warehouse_charters'))
         and pol.polname in ('warehouses_admin_write', 'charters_admin_write', 'wc_admin_write')
         and obj_description(pol.oid, 'pg_policy') like '0539:%') <> 3 then
    v_bad := v_bad || ' comments drifted;';
  end if;

  -- The helpers, unchanged.
  for r in
    select v.sig, v.want, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',     '10422b29a6e15acd003d4f11ed28e90c'),
        ('public.has_permission(uuid,text)',   'cc0accdad7e2fdf4f88aa82aa887e85f'),
        ('public.is_org_member(uuid)',         '76492a6556e9f6a7c33d942aa9726f9f'),
        ('public.warehouse_in_org(uuid,uuid)', 'f2be5534bb6d64be28a9ee2dacc3d46d')
      ) v(sig, want)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null
       or r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
       or r.proconfig is distinct from array['search_path=public'] then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
  end loop;

  -- Row level security as before.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.warehouses'), ('public.charters'), ('public.warehouse_charters')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The triggers, unchanged.
  for r in
    select v.tbl, v.want, (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                             from pg_trigger t
                            where t.tgrelid = to_regclass(v.tbl) and not t.tgisinternal) as got
      from (values
        ('public.warehouses', 'trg_seed_warehouse_locations:O,trg_warehouses_all_warehouse_access:O,trg_zz_forget_draw_scope:O,trg_zz_warehouses_organization_fixed:O,warehouses_set_updated_at:O'),
        ('public.charters', 'charters_set_updated_at:O,trg_zz_charters_organization_fixed:O'),
        ('public.warehouse_charters', null),
        ('public.organizations', 'organizations_billing_guard:O,organizations_logo_guard:O,organizations_set_updated_at:O,trg_seed_org_modules:O,trg_zz_record_mfa_policy_change:O')
      ) v(tbl, want)
  loop
    if r.got is distinct from r.want then
      v_bad := v_bad || format(' triggers drifted (%s: %s);', r.tbl, coalesce(r.got, 'none'));
    end if;
  end loop;

  -- The privileges, unchanged.
  select string_agg(r2.role || '.' || c.t || '='
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                    ' ' order by c.t, r2.role)
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('warehouses'), ('charters'), ('warehouse_charters'), ('organizations')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's54_postcheck:%', v_bad using errcode = '55000', hint = 's54_postcheck';
  end if;
end
$post539$;

reset lock_timeout;
