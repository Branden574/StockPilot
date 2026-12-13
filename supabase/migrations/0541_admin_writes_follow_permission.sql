-- NNNN_admin_writes_follow_permission.sql
--
-- Write rules follow the app's checks: invites, warehouse access, procedure
-- categories, export presets and module rows. Six row level security rules
-- are dropped and nine created (the two on organization_invites, the one on
-- user_warehouse_assignments split in three, the one on procedure_categories
-- split in three, and export_presets_delete), and one function with two
-- triggers is added to organization_modules. No row of any table changes, and
-- no table, column or privilege is created, changed or dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- Each write below asks the database for the same permission the app asks
-- before it, on top of the role the rule already asked for. The owner, and an
-- owner-level Act-as seat, hold every permission by role. Members below admin
-- write none of these tables, with or without the permission: the role floor
-- stays. Reads are as they were.
--   organization_invites_insert  FOR INSERT TO authenticated
--     WITH CHECK  admin and members:invite, then the three terms 0500 left
--                 word for word (warehouse_in_org, charter_in_org, and no
--                 charter_ids element outside the organization)
--   organization_invites_delete  FOR DELETE TO authenticated
--     USING       admin and members:invite
--   user_warehouse_assignments   uwa_admin_write (FOR ALL) is replaced by
--                 uwa_admin_insert, uwa_admin_update and uwa_admin_delete,
--                 each admin and members:invite; the INSERT and UPDATE WITH
--                 CHECK keep 0204's warehouse_in_org and charter_in_org terms
--                 word for word. uwa_select_own is the read rule and stays.
--   procedure_categories         procedure_categories_write (FOR ALL) is
--                 replaced by procedure_categories_insert, _update and
--                 _delete, each admin and organization:update.
--                 procedure_categories_select stays.
--   export_presets_delete        FOR DELETE TO authenticated
--     USING       member of the organization and items:export and (the
--                 preset's creator or an admin)
--   organization_modules         the three rules (admin floor, plan term) are
--                 not restated. The function _guard_organization_module_writes
--                 and its two triggers add, for the two API roles only
--                 (anon and authenticated; the service role, the table's
--                 owner and SECURITY DEFINER code pass untouched):
--                 * an UPDATE never changes organization_id or module_id;
--                 * turning a module on or off needs organization:update:
--                   an INSERT of an enabled row, an UPDATE that changes
--                   enabled, tier, enabled_at or enabled_by, and any DELETE
--                   (an INSERT of a disabled row switches nothing);
--                 * any change to the maintenance_requests row's settings
--                   needs maintenance_requests:configure;
--                 * every other module's settings stay on the admin floor.
-- Each rule is restated whole in USING and in WITH CHECK, with every column
-- of its own table qualified, and dropped and created, never altered. The
-- three rules the file before this one re-creates (warehouses, charters and
-- their links) and the organizations and organization_members rules are not
-- touched; the preflight and the post-check pin them as they are.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- Decided here: none is changed. The file holds no GRANT, no ALTER DEFAULT
-- PRIVILEGES and no REVOKE on a table. Its one REVOKE is on the new function:
-- EXECUTE for public, anon, authenticated and service_role (a trigger needs
-- no EXECUTE by its caller). The privilege checks read select, insert, update
-- and delete only, so the queued clean-up of TRUNCATE, REFERENCES, TRIGGER
-- and MAINTAIN may land before or after this file.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight, two blocks (catalog reads and role_default_permissions in an
--      always-undone sub-block; then the EXECUTE check, which reads no
--      catalog table): refuse (55000, hint s61_preflight, nothing applied)
--      unless the seven helpers the rules and the function call are the bodies
--      this file was written against (md5 of prosrc, SECURITY DEFINER, owner
--      postgres, search_path as pinned, executable by authenticated); the
--      invite pin function and the two membership functions are as pinned;
--      row level security is on and not forced on the seven tables; every
--      table holds exactly the rules and triggers this file replaces or keeps
--      (the three rules of the file before this one included, so a replay
--      without it refuses); the privileges are as expected; the function and
--      its triggers do not exist yet; and the default roles hold the
--      permissions the new rules ask (admin: members:invite,
--      organization:update, items:export; manager: items:export) and no role
--      holds maintenance_requests:configure by default. A second run stops
--      here.
--   1. The lock prelude (LOCKS below).
--   2. The rules; the function, its REVOKE and its two triggers; the comments.
--   3. Post-check (55000, hint s61_postcheck): every table holds exactly the
--      new rules, the bystander rules, helpers, privileges and triggers are as
--      expected, the function has its posture and body, the comments exist.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY, CREATE POLICY and COMMENT ON POLICY take ACCESS EXCLUSIVE on
-- their table, and through supautils ACCESS EXCLUSIVE on every existing table
-- supautils.policy_grants lists for this role (auth, storage and realtime
-- tables, auth.users and auth.sessions among them), as 0514 and 0539 measured.
-- CREATE TRIGGER takes SHARE ROW EXCLUSIVE on organization_modules, a table
-- the module rules read inside many other rules: it is the only lock this file
-- takes there, and reads of it are not blocked. organization_members and
-- organizations are read by the function's checks and are held ACCESS SHARE so
-- that a rule change queued on either shows up as a busy attempt before this
-- file starts writing. The prelude takes every lock at once, NOWAIT, retrying
-- up to 40 times with a 50 to 150 ms pause that holds nothing, and no later
-- statement takes a new table lock: the file never waits while holding one,
-- so it cannot deadlock. user_warehouse_assignments is read by most inventory
-- rules: those reads wait for the hold (milliseconds). lock_timeout 900ms
-- bounds anything unforeseen. The triggers are made with CREATE OR REPLACE
-- TRIGGER, never DROP TRIGGER (under supautils a DROP TRIGGER locks the auth,
-- storage and realtime tables, 0373). The matching lock footprint script is
-- scripts/db-concurrency/NNNN_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s61_preflight or s61_postcheck: drift, or a second run; nothing
-- applied. 55P03: busy after 40 attempts, or the 900 ms cap; nothing applied,
-- run it again. Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number, and after the file that re-creates the three
-- organization setup rules (its text is pinned in the preflight). The
-- membership rules are not touched here.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre_s61$
declare
  v_bad     text := '';
  v_found   jsonb := '{}'::jsonb;
  v_defs    integer[];
  v_priv    text;
  r         record;
  -- The rules before this file, as the catalog deparses them (search_path
  -- 'public, extensions'): polname|polcmd|polpermissive|roles|using|check.
  v_invites_old  constant text := E'organization_invites_delete|d|true|authenticated|( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role)|-\norganization_invites_insert|a|true|authenticated|-|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(organization_invites.charter_id, organization_invites.organization_id) AS charter_in_org) AND (NOT (EXISTS ( SELECT 1\n   FROM unnest(organization_invites.charter_ids) c(id)\n  WHERE (NOT charter_in_org(c.id, organization_invites.organization_id))))))\norganization_invites_select|r|true|authenticated|( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role)|-\norganization_invites_update|w|true|authenticated|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission) AND (accepted_at IS NULL) AND (revoked_at IS NULL))|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission) AND (accepted_at IS NULL) AND (revoked_at IS NULL) AND ( SELECT warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(organization_invites.charter_id, organization_invites.organization_id) AS charter_in_org) AND (NOT (EXISTS ( SELECT 1\n   FROM unnest(organization_invites.charter_ids) c(id)\n  WHERE (NOT charter_in_org(c.id, organization_invites.organization_id))))))';
  v_uwa_old      constant text := E'uwa_admin_write|*|true|authenticated|( SELECT has_org_role(user_warehouse_assignments.organization_id, ''admin''::text) AS has_org_role)|(( SELECT has_org_role(user_warehouse_assignments.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT warehouse_in_org(user_warehouse_assignments.warehouse_id, user_warehouse_assignments.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(user_warehouse_assignments.charter_id, user_warehouse_assignments.organization_id) AS charter_in_org))\nuwa_select_own|r|true|authenticated|((user_id = auth.uid()) OR ( SELECT has_org_role(user_warehouse_assignments.organization_id, ''admin''::text) AS has_org_role))|-';
  v_proc_old     constant text := E'procedure_categories_select|r|true|authenticated|( SELECT is_org_member(procedure_categories.organization_id) AS is_org_member)|-\nprocedure_categories_write|*|true|authenticated|( SELECT has_org_role(procedure_categories.organization_id, ''admin''::text) AS has_org_role)|( SELECT has_org_role(procedure_categories.organization_id, ''admin''::text) AS has_org_role)';
  v_preset_old   constant text := E'export_presets_delete|d|true|authenticated|(( SELECT is_org_member(export_presets.organization_id) AS is_org_member) AND ((created_by = ( SELECT auth.uid() AS uid)) OR ( SELECT has_org_role(export_presets.organization_id, ''admin''::text) AS has_org_role)))|-\nexport_presets_insert|a|true|authenticated|-|((created_by = ( SELECT auth.uid() AS uid)) AND ( SELECT has_permission(export_presets.organization_id, ''items:export''::text) AS has_permission))\nexport_presets_select|r|true|authenticated|( SELECT is_org_member(export_presets.organization_id) AS is_org_member)|-';
  -- Unchanged by this file, pinned as they are.
  v_modules_rules constant text := E'org_modules_admin_delete|d|true|authenticated|( SELECT has_org_role(organization_modules.organization_id, ''admin''::text) AS has_org_role)|-\norg_modules_admin_insert|a|true|authenticated|-|(( SELECT has_org_role(organization_modules.organization_id, ''admin''::text) AS has_org_role) AND ((enabled = false) OR ( SELECT org_can_enable_module(organization_modules.organization_id, organization_modules.module_id) AS org_can_enable_module)))\norg_modules_admin_update|w|true|authenticated|( SELECT has_org_role(organization_modules.organization_id, ''admin''::text) AS has_org_role)|(( SELECT has_org_role(organization_modules.organization_id, ''admin''::text) AS has_org_role) AND ((enabled = false) OR ( SELECT org_can_enable_module(organization_modules.organization_id, organization_modules.module_id) AS org_can_enable_module)))\norg_modules_read|r|true|public|( SELECT is_org_member(organization_modules.organization_id) AS is_org_member)|-';
  v_members_rules constant text := E'organization_members_delete|d|true|authenticated|((user_id = auth.uid()) OR ( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role))|-\norganization_members_insert|a|true|authenticated|-|( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role)\norganization_members_select|r|true|authenticated|( SELECT is_org_member(organization_members.organization_id) AS is_org_member)|-\norganization_members_update|w|true|authenticated|( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role)|( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role)';
  v_wh_rules      constant text := E'warehouses_admin_write|*|true|authenticated|(( SELECT has_org_role(warehouses.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(warehouses.organization_id, ''organization:update''::text) AS has_permission))|(( SELECT has_org_role(warehouses.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(warehouses.organization_id, ''organization:update''::text) AS has_permission))\nwarehouses_select|r|true|authenticated|(( SELECT is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT has_org_role(warehouses.organization_id, ''manager''::text) AS has_org_role) OR user_can_access_warehouse(auth.uid(), id, ''read''::text)))|-';
  v_ch_rules      constant text := E'charters_admin_write|*|true|authenticated|(( SELECT has_org_role(charters.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(charters.organization_id, ''organization:update''::text) AS has_permission))|(( SELECT has_org_role(charters.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(charters.organization_id, ''organization:update''::text) AS has_permission))\ncharters_select|r|true|authenticated|( SELECT is_org_member(charters.organization_id) AS is_org_member)|-';
  v_wc_rules      constant text := E'wc_admin_write|*|true|authenticated|(EXISTS ( SELECT 1\n   FROM charters c\n  WHERE ((c.id = warehouse_charters.charter_id) AND ( SELECT has_org_role(c.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(c.organization_id, ''organization:update''::text) AS has_permission))))|((EXISTS ( SELECT 1\n   FROM charters c\n  WHERE ((c.id = warehouse_charters.charter_id) AND ( SELECT has_org_role(c.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(c.organization_id, ''organization:update''::text) AS has_permission)))) AND ( SELECT warehouse_in_org(warehouse_charters.warehouse_id, ( SELECT c.organization_id\n           FROM charters c\n          WHERE (c.id = warehouse_charters.charter_id))) AS warehouse_in_org) AND (organization_id = ( SELECT c.organization_id\n   FROM charters c\n  WHERE (c.id = warehouse_charters.charter_id))))\nwc_select|r|true|public|(EXISTS ( SELECT 1\n   FROM organization_members m\n  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = warehouse_charters.organization_id) AND (m.accepted_at IS NOT NULL))))|-';
  -- Select, insert, update and delete of anon, authenticated and service_role
  -- on the tables, as the catalog reports them.
  v_priv_want constant text :=
    'anon.export_presets=ttft authenticated.export_presets=ttft service_role.export_presets=tttt '
    'anon.organization_invites=tttt authenticated.organization_invites=tttt service_role.organization_invites=tttt '
    'anon.organization_members=tftt authenticated.organization_members=tftt service_role.organization_members=tttt '
    'anon.organization_modules=tttt authenticated.organization_modules=tttt service_role.organization_modules=tttt '
    'anon.procedure_categories=tttt authenticated.procedure_categories=tttt service_role.procedure_categories=tttt '
    'anon.user_warehouse_assignments=tttt authenticated.user_warehouse_assignments=tttt service_role.user_warehouse_assignments=tttt';
begin
  -- The helpers the rules and the function call, and the three functions the
  -- membership and invite triggers run: the bodies this file was written
  -- against. That authenticated may call the first seven is checked in the
  -- next block, which reads no catalog table.
  for r in
    select v.sig, v.want, v.definer, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',     '10422b29a6e15acd003d4f11ed28e90c', true,  array['search_path=public']),
        ('public.has_permission(uuid,text)',   'cc0accdad7e2fdf4f88aa82aa887e85f', true,  array['search_path=public']),
        ('public.is_org_member(uuid)',         '76492a6556e9f6a7c33d942aa9726f9f', true,  array['search_path=public']),
        ('public.warehouse_in_org(uuid,uuid)', 'f2be5534bb6d64be28a9ee2dacc3d46d', true,  array['search_path=public']),
        ('public.charter_in_org(uuid,uuid)',   'f2ac9dee2f52aa361065e07494deb83e', true,  array['search_path=public']),
        ('public.org_can_enable_module(uuid,text)', '9894689a4db8b2d29c5465bcf53b8a76', true, array['search_path=public']),
        ('public.module_enabled(uuid,text)',   'df3260cbcd15f986798e5377d1e95dce', true,  array['search_path=public, pg_temp']),
        ('public.tg_organization_invites_pin()', 'e9f3550b91d8939aafa17ec29c0ac49e', false, array['search_path=""']),
        ('public._guard_organization_member_changes()', 'b48c165e5ff1ae0e8bbf159ab97c0d42', true, array['search_path=public']),
        ('public.tg_membership_rows_added_by_server()', '55e3edc02cb3bccdf9c0fa97a3c10555', false, array['search_path=""'])
      ) v(sig, want, definer, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or r.prosecdef is distinct from r.definer or r.owner <> 'postgres'
          or r.proconfig is distinct from r.cfg then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s, config %s);',
                               r.sig, r.got, r.prosecdef, r.owner, r.proconfig);
    end if;
  end loop;

  -- The function this file adds does not exist yet.
  if to_regprocedure('public._guard_organization_module_writes()') is not null then
    v_bad := v_bad || ' public._guard_organization_module_writes() exists;';
  end if;

  -- Row level security is on and not forced on the tables.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.organization_invites'), ('public.user_warehouse_assignments'),
                   ('public.procedure_categories'), ('public.export_presets'),
                   ('public.organization_modules'), ('public.organization_members'),
                   ('public.warehouses'), ('public.charters'), ('public.warehouse_charters')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The rules of the tables, deparsed in a block that is always undone, with
  -- search_path pinned inside it, so the text does not depend on the
  -- session's search_path and nothing the block locks outlives it. The same
  -- block counts the default permission rows. Variables keep their values
  -- when the block is undone.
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
       where pol.polrelid in (to_regclass('public.organization_invites'), to_regclass('public.user_warehouse_assignments'),
                              to_regclass('public.procedure_categories'), to_regclass('public.export_presets'),
                              to_regclass('public.organization_modules'), to_regclass('public.organization_members'),
                              to_regclass('public.warehouses'), to_regclass('public.charters'),
                              to_regclass('public.warehouse_charters'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    select array[
             count(*) filter (where d.role = 'admin' and d.permission = 'members:invite'),
             count(*) filter (where d.role = 'admin' and d.permission = 'organization:update'),
             count(*) filter (where d.role = 'admin' and d.permission = 'items:export'),
             count(*) filter (where d.role = 'manager' and d.permission = 'items:export'),
             count(*) filter (where d.permission = 'maintenance_requests:configure')]::integer[]
      into v_defs
      from public.role_default_permissions d;
    raise exception using errcode = 'XX61A', message = 'undo';
  exception when sqlstate 'XX61A' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('organization_invites', v_invites_old), ('user_warehouse_assignments', v_uwa_old),
                   ('procedure_categories', v_proc_old), ('export_presets', v_preset_old),
                   ('organization_modules', v_modules_rules), ('organization_members', v_members_rules),
                   ('warehouses', v_wh_rules), ('charters', v_ch_rules),
                   ('warehouse_charters', v_wc_rules)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' public.%s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;

  -- The lock-out guard: the admin role holds members:invite,
  -- organization:update and items:export by default, the manager role holds
  -- items:export, and no role holds maintenance_requests:configure.
  if v_defs is distinct from array[1, 1, 1, 1, 0] then
    v_bad := v_bad || format(' role_default_permissions drifted (found %s);', v_defs);
  end if;

  -- The triggers of the tables.
  for r in
    select v.tbl, v.want, (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                             from pg_trigger t
                            where t.tgrelid = to_regclass(v.tbl) and not t.tgisinternal) as got
      from (values
        ('public.organization_invites', 'trg_zz_organization_invites_pin:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O'),
        ('public.user_warehouse_assignments', 'trg_zz_forget_draw_scope:O'),
        ('public.procedure_categories', 'procedure_categories_set_updated_at:O'),
        ('public.export_presets', 'trg_export_presets_updated_at:O'),
        ('public.organization_modules', 'zzz_deleted_users_ins:O,zzz_deleted_users_upd:O'),
        ('public.organization_members', 'organization_members_role_guard:O,trg_organization_members_release_open_work:O,trg_zz_forget_draw_scope:O,trg_zz_organization_members_added_by_server:O,trg_zz_record_member_role_change:O')
      ) v(tbl, want)
  loop
    if r.got is distinct from r.want then
      v_bad := v_bad || format(' triggers drifted (%s: %s);', r.tbl, coalesce(r.got, 'none'));
    end if;
  end loop;

  -- The privileges (this file changes none). Select, insert, update and
  -- delete only: the maintenance set (TRUNCATE, REFERENCES, TRIGGER,
  -- MAINTAIN) is not read, so its clean-up may come before or after.
  select string_agg(r2.role || '.' || c.t || '='
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                    ' ' order by c.t, r2.role)
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('export_presets'), ('organization_invites'), ('organization_members'), ('organization_modules'),
                 ('procedure_categories'), ('user_warehouse_assignments')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's61_preflight:%', v_bad using errcode = '55000', hint = 's61_preflight';
  end if;
end
$pre_s61$;

-- The preflight's second part: authenticated may call each helper (the rules
-- and the function run as the writer). The block above has found every one
-- of them.
do $pre_s61$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.has_org_role(uuid,text)',
    'public.has_permission(uuid,text)',
    'public.is_org_member(uuid)',
    'public.warehouse_in_org(uuid,uuid)',
    'public.charter_in_org(uuid,uuid)',
    'public.org_can_enable_module(uuid,text)',
    'public.module_enabled(uuid,text)']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's61_preflight:%', v_bad using errcode = '55000', hint = 's61_preflight';
  end if;
end
$pre_s61$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * the four tables whose rules are restated: ACCESS EXCLUSIVE;
--   * organization_modules (triggers only): SHARE ROW EXCLUSIVE;
--   * organization_members and organizations: ACCESS SHARE;
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock_s61$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.organization_invites, public.user_warehouse_assignments,
                      public.procedure_categories, public.export_presets
        in access exclusive mode nowait;
      lock table only public.organization_modules in share row exclusive mode nowait;
      lock table only public.organization_members, public.organizations in access share mode nowait;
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
end $lock_s61$;

-- ═══ 2a. organization_invites ═══════════════════════════════════════════════
drop policy if exists organization_invites_insert on public.organization_invites;
create policy organization_invites_insert on public.organization_invites
  for insert to authenticated
  with check (
    ( select public.has_org_role(organization_invites.organization_id, 'admin') )
    and ( select public.has_permission(organization_invites.organization_id, 'members:invite') )
    and ( select public.warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) )
    and ( select public.charter_in_org(organization_invites.charter_id, organization_invites.organization_id) )
    and not exists (
      select 1
        from unnest(organization_invites.charter_ids) as c(id)
       where not public.charter_in_org(c.id, organization_invites.organization_id)
    )
  );

drop policy if exists organization_invites_delete on public.organization_invites;
create policy organization_invites_delete on public.organization_invites
  for delete to authenticated
  using (
    ( select public.has_org_role(organization_invites.organization_id, 'admin') )
    and ( select public.has_permission(organization_invites.organization_id, 'members:invite') )
  );

-- ═══ 2b. user_warehouse_assignments ═════════════════════════════════════════
drop policy if exists uwa_admin_write on public.user_warehouse_assignments;
drop policy if exists uwa_admin_insert on public.user_warehouse_assignments;
create policy uwa_admin_insert on public.user_warehouse_assignments
  for insert to authenticated
  with check (
    ( select public.has_org_role(user_warehouse_assignments.organization_id, 'admin') )
    and ( select public.has_permission(user_warehouse_assignments.organization_id, 'members:invite') )
    and ( select public.warehouse_in_org(user_warehouse_assignments.warehouse_id, user_warehouse_assignments.organization_id) )
    and ( select public.charter_in_org(user_warehouse_assignments.charter_id, user_warehouse_assignments.organization_id) )
  );

drop policy if exists uwa_admin_update on public.user_warehouse_assignments;
create policy uwa_admin_update on public.user_warehouse_assignments
  for update to authenticated
  using (
    ( select public.has_org_role(user_warehouse_assignments.organization_id, 'admin') )
    and ( select public.has_permission(user_warehouse_assignments.organization_id, 'members:invite') )
  )
  with check (
    ( select public.has_org_role(user_warehouse_assignments.organization_id, 'admin') )
    and ( select public.has_permission(user_warehouse_assignments.organization_id, 'members:invite') )
    and ( select public.warehouse_in_org(user_warehouse_assignments.warehouse_id, user_warehouse_assignments.organization_id) )
    and ( select public.charter_in_org(user_warehouse_assignments.charter_id, user_warehouse_assignments.organization_id) )
  );

drop policy if exists uwa_admin_delete on public.user_warehouse_assignments;
create policy uwa_admin_delete on public.user_warehouse_assignments
  for delete to authenticated
  using (
    ( select public.has_org_role(user_warehouse_assignments.organization_id, 'admin') )
    and ( select public.has_permission(user_warehouse_assignments.organization_id, 'members:invite') )
  );

-- ═══ 2c. procedure_categories ═══════════════════════════════════════════════
drop policy if exists procedure_categories_write on public.procedure_categories;
drop policy if exists procedure_categories_insert on public.procedure_categories;
create policy procedure_categories_insert on public.procedure_categories
  for insert to authenticated
  with check (
    ( select public.has_org_role(procedure_categories.organization_id, 'admin') )
    and ( select public.has_permission(procedure_categories.organization_id, 'organization:update') )
  );

drop policy if exists procedure_categories_update on public.procedure_categories;
create policy procedure_categories_update on public.procedure_categories
  for update to authenticated
  using (
    ( select public.has_org_role(procedure_categories.organization_id, 'admin') )
    and ( select public.has_permission(procedure_categories.organization_id, 'organization:update') )
  )
  with check (
    ( select public.has_org_role(procedure_categories.organization_id, 'admin') )
    and ( select public.has_permission(procedure_categories.organization_id, 'organization:update') )
  );

drop policy if exists procedure_categories_delete on public.procedure_categories;
create policy procedure_categories_delete on public.procedure_categories
  for delete to authenticated
  using (
    ( select public.has_org_role(procedure_categories.organization_id, 'admin') )
    and ( select public.has_permission(procedure_categories.organization_id, 'organization:update') )
  );

-- ═══ 2d. export_presets ═════════════════════════════════════════════════════
drop policy if exists export_presets_delete on public.export_presets;
create policy export_presets_delete on public.export_presets
  for delete to authenticated
  using (
    ( select public.is_org_member(export_presets.organization_id) )
    and ( select public.has_permission(export_presets.organization_id, 'items:export') )
    and (
      export_presets.created_by = ( select auth.uid() )
      or ( select public.has_org_role(export_presets.organization_id, 'admin') )
    )
  );

-- ═══ 2e. The module guard ═══════════════════════════════════════════════════
-- SECURITY INVOKER, search_path empty (every name below is qualified). It
-- acts only when current_user is anon or authenticated: the service role,
-- the table's owner (SECURITY DEFINER code, foreign key actions) and the
-- crons pass untouched. The new row of an INSERT is checked AFTER it is made,
-- so an upsert that finds its row (and takes the UPDATE path) is judged by
-- the BEFORE UPDATE arm only, and a row refused for another reason (a null
-- column) keeps its own error. A new column that switches a module on or off,
-- or a new module setting that needs its own permission, belongs in this
-- function: the comment on organization_modules says so.
create function public._guard_organization_module_writes()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $guard$
begin
  if current_user not in ('authenticated', 'anon') then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.enabled
       and not coalesce(public.has_permission(new.organization_id, 'organization:update'), false) then
      raise exception 'Your account is not allowed to turn modules on or off.' using errcode = '42501';
    end if;
    if new.module_id = 'maintenance_requests'
       and new.settings is distinct from '{}'::jsonb
       and not coalesce(public.has_permission(new.organization_id, 'maintenance_requests:configure'), false) then
      raise exception 'Your account is not allowed to change maintenance request settings.' using errcode = '42501';
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if new.organization_id is distinct from old.organization_id
       or new.module_id is distinct from old.module_id then
      raise exception 'A module row cannot move to another organization or module.' using errcode = '42501';
    end if;
    if (new.enabled is distinct from old.enabled
        or new.tier is distinct from old.tier
        or new.enabled_at is distinct from old.enabled_at
        or new.enabled_by is distinct from old.enabled_by)
       and not coalesce(public.has_permission(old.organization_id, 'organization:update'), false) then
      raise exception 'Your account is not allowed to turn modules on or off.' using errcode = '42501';
    end if;
    if old.module_id = 'maintenance_requests'
       and new.settings is distinct from old.settings
       and not coalesce(public.has_permission(old.organization_id, 'maintenance_requests:configure'), false) then
      raise exception 'Your account is not allowed to change maintenance request settings.' using errcode = '42501';
    end if;
    return new;
  end if;

  -- DELETE
  if not coalesce(public.has_permission(old.organization_id, 'organization:update'), false) then
    raise exception 'Your account is not allowed to turn modules on or off.' using errcode = '42501';
  end if;
  if old.module_id = 'maintenance_requests'
     and old.settings is distinct from '{}'::jsonb
     and not coalesce(public.has_permission(old.organization_id, 'maintenance_requests:configure'), false) then
    raise exception 'Your account is not allowed to change maintenance request settings.' using errcode = '42501';
  end if;
  return old;
end;
$guard$;

-- No role needs EXECUTE: a trigger fires without it, and no API role may call
-- the function.
revoke all on function public._guard_organization_module_writes() from public, anon, authenticated, service_role;

-- The names sort before zzz_deleted_users_ins and zzz_deleted_users_upd, which
-- stay the last BEFORE row triggers of the table (0393).
create or replace trigger trg_zz_organization_modules_guard_ins
  after insert on public.organization_modules
  for each row execute function public._guard_organization_module_writes();

create or replace trigger trg_zz_organization_modules_guard_upd_del
  before update or delete on public.organization_modules
  for each row execute function public._guard_organization_module_writes();

-- ═══ 2f. Comments (the rules only) ══════════════════════════════════════════
comment on policy organization_invites_insert on public.organization_invites is
  'admin-writes: an admin of the organization who holds members:invite creates invites (the web asks the same). The warehouse, charter and charter list must belong to the organization (0203, 0204, 0500).';
comment on policy organization_invites_delete on public.organization_invites is
  'admin-writes: an admin of the organization who holds members:invite withdraws invites (the web asks the same).';
comment on policy uwa_admin_insert on public.user_warehouse_assignments is
  'admin-writes: an admin of the organization who holds members:invite adds warehouse access rows; the warehouse and charter must belong to the organization (0204).';
comment on policy uwa_admin_update on public.user_warehouse_assignments is
  'admin-writes: an admin of the organization who holds members:invite changes warehouse access rows; the warehouse and charter must belong to the organization (0204).';
comment on policy uwa_admin_delete on public.user_warehouse_assignments is
  'admin-writes: an admin of the organization who holds members:invite removes warehouse access rows.';
comment on policy procedure_categories_insert on public.procedure_categories is
  'admin-writes: an admin of the organization who holds organization:update creates procedure categories (the web asks the same).';
comment on policy procedure_categories_update on public.procedure_categories is
  'admin-writes: an admin of the organization who holds organization:update changes procedure categories (the web asks the same).';
comment on policy procedure_categories_delete on public.procedure_categories is
  'admin-writes: an admin of the organization who holds organization:update deletes procedure categories.';
comment on policy export_presets_delete on public.export_presets is
  'admin-writes: a member who holds items:export deletes a preset they made, and an admin who holds items:export deletes any preset of the organization (the web asks items:export of every caller).';
comment on function public._guard_organization_module_writes() is
  'Row trigger function of organization_modules. For anon and authenticated only (other roles pass untouched): an UPDATE never changes organization_id or module_id; turning a module on or off (an INSERT of an enabled row, an UPDATE of enabled, tier, enabled_at or enabled_by, any DELETE) needs organization:update; a change to the maintenance_requests row''s settings needs maintenance_requests:configure; the settings of every other module stay on the admin rule. Raises 42501. SECURITY INVOKER, search_path empty, EXECUTE for no API role.';
comment on trigger trg_zz_organization_modules_guard_ins on public.organization_modules is
  'AFTER INSERT row trigger: an INSERT of an enabled row needs organization:update, and an INSERT of maintenance_requests settings needs maintenance_requests:configure. Fires only for rows actually inserted. Not dropped or disabled in passing: a DROP TRIGGER locks the auth, storage and realtime tables on this platform.';
comment on trigger trg_zz_organization_modules_guard_upd_del on public.organization_modules is
  'BEFORE UPDATE OR DELETE row trigger: the rules of _guard_organization_module_writes for an UPDATE and a DELETE. Not dropped or disabled in passing: a DROP TRIGGER locks the auth, storage and realtime tables on this platform.';

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_s61$
declare
  v_bad     text := '';
  v_found   jsonb := '{}'::jsonb;
  v_priv    text;
  r         record;
  v_invites_new  constant text := E'organization_invites_delete|d|true|authenticated|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission))|-\norganization_invites_insert|a|true|authenticated|-|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission) AND ( SELECT warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(organization_invites.charter_id, organization_invites.organization_id) AS charter_in_org) AND (NOT (EXISTS ( SELECT 1\n   FROM unnest(organization_invites.charter_ids) c(id)\n  WHERE (NOT charter_in_org(c.id, organization_invites.organization_id))))))\norganization_invites_select|r|true|authenticated|( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role)|-\norganization_invites_update|w|true|authenticated|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission) AND (accepted_at IS NULL) AND (revoked_at IS NULL))|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission) AND (accepted_at IS NULL) AND (revoked_at IS NULL) AND ( SELECT warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(organization_invites.charter_id, organization_invites.organization_id) AS charter_in_org) AND (NOT (EXISTS ( SELECT 1\n   FROM unnest(organization_invites.charter_ids) c(id)\n  WHERE (NOT charter_in_org(c.id, organization_invites.organization_id))))))';
  v_uwa_new      constant text := E'uwa_admin_delete|d|true|authenticated|(( SELECT has_org_role(user_warehouse_assignments.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(user_warehouse_assignments.organization_id, ''members:invite''::text) AS has_permission))|-\nuwa_admin_insert|a|true|authenticated|-|(( SELECT has_org_role(user_warehouse_assignments.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(user_warehouse_assignments.organization_id, ''members:invite''::text) AS has_permission) AND ( SELECT warehouse_in_org(user_warehouse_assignments.warehouse_id, user_warehouse_assignments.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(user_warehouse_assignments.charter_id, user_warehouse_assignments.organization_id) AS charter_in_org))\nuwa_admin_update|w|true|authenticated|(( SELECT has_org_role(user_warehouse_assignments.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(user_warehouse_assignments.organization_id, ''members:invite''::text) AS has_permission))|(( SELECT has_org_role(user_warehouse_assignments.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(user_warehouse_assignments.organization_id, ''members:invite''::text) AS has_permission) AND ( SELECT warehouse_in_org(user_warehouse_assignments.warehouse_id, user_warehouse_assignments.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(user_warehouse_assignments.charter_id, user_warehouse_assignments.organization_id) AS charter_in_org))\nuwa_select_own|r|true|authenticated|((user_id = auth.uid()) OR ( SELECT has_org_role(user_warehouse_assignments.organization_id, ''admin''::text) AS has_org_role))|-';
  v_proc_new     constant text := E'procedure_categories_delete|d|true|authenticated|(( SELECT has_org_role(procedure_categories.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(procedure_categories.organization_id, ''organization:update''::text) AS has_permission))|-\nprocedure_categories_insert|a|true|authenticated|-|(( SELECT has_org_role(procedure_categories.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(procedure_categories.organization_id, ''organization:update''::text) AS has_permission))\nprocedure_categories_select|r|true|authenticated|( SELECT is_org_member(procedure_categories.organization_id) AS is_org_member)|-\nprocedure_categories_update|w|true|authenticated|(( SELECT has_org_role(procedure_categories.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(procedure_categories.organization_id, ''organization:update''::text) AS has_permission))|(( SELECT has_org_role(procedure_categories.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(procedure_categories.organization_id, ''organization:update''::text) AS has_permission))';
  v_preset_new   constant text := E'export_presets_delete|d|true|authenticated|(( SELECT is_org_member(export_presets.organization_id) AS is_org_member) AND ( SELECT has_permission(export_presets.organization_id, ''items:export''::text) AS has_permission) AND ((created_by = ( SELECT auth.uid() AS uid)) OR ( SELECT has_org_role(export_presets.organization_id, ''admin''::text) AS has_org_role)))|-\nexport_presets_insert|a|true|authenticated|-|((created_by = ( SELECT auth.uid() AS uid)) AND ( SELECT has_permission(export_presets.organization_id, ''items:export''::text) AS has_permission))\nexport_presets_select|r|true|authenticated|( SELECT is_org_member(export_presets.organization_id) AS is_org_member)|-';
  v_modules_rules constant text := E'org_modules_admin_delete|d|true|authenticated|( SELECT has_org_role(organization_modules.organization_id, ''admin''::text) AS has_org_role)|-\norg_modules_admin_insert|a|true|authenticated|-|(( SELECT has_org_role(organization_modules.organization_id, ''admin''::text) AS has_org_role) AND ((enabled = false) OR ( SELECT org_can_enable_module(organization_modules.organization_id, organization_modules.module_id) AS org_can_enable_module)))\norg_modules_admin_update|w|true|authenticated|( SELECT has_org_role(organization_modules.organization_id, ''admin''::text) AS has_org_role)|(( SELECT has_org_role(organization_modules.organization_id, ''admin''::text) AS has_org_role) AND ((enabled = false) OR ( SELECT org_can_enable_module(organization_modules.organization_id, organization_modules.module_id) AS org_can_enable_module)))\norg_modules_read|r|true|public|( SELECT is_org_member(organization_modules.organization_id) AS is_org_member)|-';
  v_members_rules constant text := E'organization_members_delete|d|true|authenticated|((user_id = auth.uid()) OR ( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role))|-\norganization_members_insert|a|true|authenticated|-|( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role)\norganization_members_select|r|true|authenticated|( SELECT is_org_member(organization_members.organization_id) AS is_org_member)|-\norganization_members_update|w|true|authenticated|( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role)|( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role)';
  v_wh_rules      constant text := E'warehouses_admin_write|*|true|authenticated|(( SELECT has_org_role(warehouses.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(warehouses.organization_id, ''organization:update''::text) AS has_permission))|(( SELECT has_org_role(warehouses.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(warehouses.organization_id, ''organization:update''::text) AS has_permission))\nwarehouses_select|r|true|authenticated|(( SELECT is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT has_org_role(warehouses.organization_id, ''manager''::text) AS has_org_role) OR user_can_access_warehouse(auth.uid(), id, ''read''::text)))|-';
  v_ch_rules      constant text := E'charters_admin_write|*|true|authenticated|(( SELECT has_org_role(charters.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(charters.organization_id, ''organization:update''::text) AS has_permission))|(( SELECT has_org_role(charters.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(charters.organization_id, ''organization:update''::text) AS has_permission))\ncharters_select|r|true|authenticated|( SELECT is_org_member(charters.organization_id) AS is_org_member)|-';
  v_wc_rules      constant text := E'wc_admin_write|*|true|authenticated|(EXISTS ( SELECT 1\n   FROM charters c\n  WHERE ((c.id = warehouse_charters.charter_id) AND ( SELECT has_org_role(c.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(c.organization_id, ''organization:update''::text) AS has_permission))))|((EXISTS ( SELECT 1\n   FROM charters c\n  WHERE ((c.id = warehouse_charters.charter_id) AND ( SELECT has_org_role(c.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(c.organization_id, ''organization:update''::text) AS has_permission)))) AND ( SELECT warehouse_in_org(warehouse_charters.warehouse_id, ( SELECT c.organization_id\n           FROM charters c\n          WHERE (c.id = warehouse_charters.charter_id))) AS warehouse_in_org) AND (organization_id = ( SELECT c.organization_id\n   FROM charters c\n  WHERE (c.id = warehouse_charters.charter_id))))\nwc_select|r|true|public|(EXISTS ( SELECT 1\n   FROM organization_members m\n  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = warehouse_charters.organization_id) AND (m.accepted_at IS NOT NULL))))|-';
  v_priv_want constant text :=
    'anon.export_presets=ttft authenticated.export_presets=ttft service_role.export_presets=tttt '
    'anon.organization_invites=tttt authenticated.organization_invites=tttt service_role.organization_invites=tttt '
    'anon.organization_members=tftt authenticated.organization_members=tftt service_role.organization_members=tttt '
    'anon.organization_modules=tttt authenticated.organization_modules=tttt service_role.organization_modules=tttt '
    'anon.procedure_categories=tttt authenticated.procedure_categories=tttt service_role.procedure_categories=tttt '
    'anon.user_warehouse_assignments=tttt authenticated.user_warehouse_assignments=tttt service_role.user_warehouse_assignments=tttt';
begin
  -- The rules: the new text on the four tables, the others as they were.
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
       where pol.polrelid in (to_regclass('public.organization_invites'), to_regclass('public.user_warehouse_assignments'),
                              to_regclass('public.procedure_categories'), to_regclass('public.export_presets'),
                              to_regclass('public.organization_modules'), to_regclass('public.organization_members'),
                              to_regclass('public.warehouses'), to_regclass('public.charters'),
                              to_regclass('public.warehouse_charters'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    raise exception using errcode = 'XX61A', message = 'undo';
  exception when sqlstate 'XX61A' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('organization_invites', v_invites_new), ('user_warehouse_assignments', v_uwa_new),
                   ('procedure_categories', v_proc_new), ('export_presets', v_preset_new),
                   ('organization_modules', v_modules_rules), ('organization_members', v_members_rules),
                   ('warehouses', v_wh_rules), ('charters', v_ch_rules),
                   ('warehouse_charters', v_wc_rules)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' public.%s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;

  -- The comments: the nine rules, the function and the two triggers.
  if (select count(*)
        from pg_policy pol
       where pol.polrelid in (to_regclass('public.organization_invites'), to_regclass('public.user_warehouse_assignments'),
                              to_regclass('public.procedure_categories'), to_regclass('public.export_presets'))
         and pol.polname in ('organization_invites_insert', 'organization_invites_delete', 'uwa_admin_insert',
                             'uwa_admin_update', 'uwa_admin_delete', 'procedure_categories_insert',
                             'procedure_categories_update', 'procedure_categories_delete', 'export_presets_delete')
         and obj_description(pol.oid, 'pg_policy') like 'admin-writes:%') <> 9 then
    v_bad := v_bad || ' comments drifted;';
  end if;
  if obj_description(to_regprocedure('public._guard_organization_module_writes()'), 'pg_proc') is null
     or (select count(*) from pg_trigger t
          where t.tgrelid = to_regclass('public.organization_modules')
            and t.tgname in ('trg_zz_organization_modules_guard_ins', 'trg_zz_organization_modules_guard_upd_del')
            and obj_description(t.oid, 'pg_trigger') is not null) <> 2 then
    v_bad := v_bad || ' function or trigger comments drifted;';
  end if;

  -- The helpers and the three functions the triggers run, unchanged.
  for r in
    select v.sig, v.want, v.definer, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',     '10422b29a6e15acd003d4f11ed28e90c', true,  array['search_path=public']),
        ('public.has_permission(uuid,text)',   'cc0accdad7e2fdf4f88aa82aa887e85f', true,  array['search_path=public']),
        ('public.is_org_member(uuid)',         '76492a6556e9f6a7c33d942aa9726f9f', true,  array['search_path=public']),
        ('public.warehouse_in_org(uuid,uuid)', 'f2be5534bb6d64be28a9ee2dacc3d46d', true,  array['search_path=public']),
        ('public.charter_in_org(uuid,uuid)',   'f2ac9dee2f52aa361065e07494deb83e', true,  array['search_path=public']),
        ('public.org_can_enable_module(uuid,text)', '9894689a4db8b2d29c5465bcf53b8a76', true, array['search_path=public']),
        ('public.module_enabled(uuid,text)',   'df3260cbcd15f986798e5377d1e95dce', true,  array['search_path=public, pg_temp']),
        ('public.tg_organization_invites_pin()', 'e9f3550b91d8939aafa17ec29c0ac49e', false, array['search_path=""']),
        ('public._guard_organization_member_changes()', 'b48c165e5ff1ae0e8bbf159ab97c0d42', true, array['search_path=public']),
        ('public.tg_membership_rows_added_by_server()', '55e3edc02cb3bccdf9c0fa97a3c10555', false, array['search_path=""']),
        ('public._guard_organization_module_writes()', 'd2f30449e520ada2b29589bfb0abfce5', false, array['search_path=""'])
      ) v(sig, want, definer, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null
       or r.got <> r.want or r.prosecdef is distinct from r.definer or r.owner <> 'postgres'
       or r.proconfig is distinct from r.cfg then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
  end loop;

  -- Row level security as before.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.organization_invites'), ('public.user_warehouse_assignments'),
                   ('public.procedure_categories'), ('public.export_presets'),
                   ('public.organization_modules'), ('public.organization_members'),
                   ('public.warehouses'), ('public.charters'), ('public.warehouse_charters')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The triggers: as before, and the two new ones on organization_modules.
  for r in
    select v.tbl, v.want, (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                             from pg_trigger t
                            where t.tgrelid = to_regclass(v.tbl) and not t.tgisinternal) as got
      from (values
        ('public.organization_invites', 'trg_zz_organization_invites_pin:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O'),
        ('public.user_warehouse_assignments', 'trg_zz_forget_draw_scope:O'),
        ('public.procedure_categories', 'procedure_categories_set_updated_at:O'),
        ('public.export_presets', 'trg_export_presets_updated_at:O'),
        ('public.organization_modules', 'trg_zz_organization_modules_guard_ins:O,trg_zz_organization_modules_guard_upd_del:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O'),
        ('public.organization_members', 'organization_members_role_guard:O,trg_organization_members_release_open_work:O,trg_zz_forget_draw_scope:O,trg_zz_organization_members_added_by_server:O,trg_zz_record_member_role_change:O')
      ) v(tbl, want)
  loop
    if r.got is distinct from r.want then
      v_bad := v_bad || format(' triggers drifted (%s: %s);', r.tbl, coalesce(r.got, 'none'));
    end if;
  end loop;
  -- Their definitions: the function, the timing and the events (AFTER INSERT
  -- row = 5; BEFORE UPDATE OR DELETE row = 27), enabled, no WHEN clause.
  for r in
    select v.name, v.ty
      from (values ('trg_zz_organization_modules_guard_ins', 5), ('trg_zz_organization_modules_guard_upd_del', 27)) v(name, ty)
  loop
    if not exists (select 1 from pg_trigger t
                    where t.tgrelid = to_regclass('public.organization_modules') and t.tgname = r.name
                      and not t.tgisinternal and t.tgenabled = 'O' and t.tgqual is null
                      and t.tgfoid = to_regprocedure('public._guard_organization_module_writes()')
                      and t.tgtype = r.ty) then
      v_bad := v_bad || format(' trigger %s definition drifted;', r.name);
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
         (values ('export_presets'), ('organization_invites'), ('organization_members'), ('organization_modules'),
                 ('procedure_categories'), ('user_warehouse_assignments')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's61_postcheck:%', v_bad using errcode = '55000', hint = 's61_postcheck';
  end if;
end
$post_s61$;

-- The post-check's second part: the function's EXECUTE, no API role, and not
-- PUBLIC (a PUBLIC grant would show as a grant to each of the three). A block
-- of its own, as the preflight's second part is, so the block above, which
-- reads the catalogs, holds no EXECUTE.
do $post_s61$
begin
  if exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) q(role)
              where has_function_privilege(q.role, to_regprocedure('public._guard_organization_module_writes()'), 'execute')) then
    raise exception 's61_postcheck: public._guard_organization_module_writes() execute drifted;'
      using errcode = '55000', hint = 's61_postcheck';
  end if;
end
$post_s61$;

reset lock_timeout;
