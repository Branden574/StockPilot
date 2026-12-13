-- 0542_purchasing_write_rules.sql
--
-- Write rules follow the app's checks: purchasing. Ten row level security
-- rules are dropped and created again (seven on three public tables, three on
-- the po-imports bucket of storage.objects). No row of any table changes, and
-- no table, column, function, trigger or privilege is created, changed or
-- dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- Vendor item numbers. A member holding purchase_orders:manage (by role
-- default, by a role-wide grant or by a grant for the person) writes the
-- vendor item mappings of their organization; the supplier and the item
-- named by a mapping belong to that organization. The role is not asked.
--   vendor_item_mappings_insert  FOR INSERT TO authenticated
--     WITH CHECK  organization_id in rls_orgs_with_permission('purchase_orders:manage')
--                 and supplier_in_org(vendor_id, organization_id)
--                 and item_in_org(item_id, organization_id)
--   vendor_item_mappings_update  FOR UPDATE TO authenticated
--     USING       the permission term
--     WITH CHECK  the insert text, whole
--   vendor_item_mappings_delete  FOR DELETE TO authenticated
--     USING       the permission term
-- vim_select (every accepted member) is the one read rule and is unchanged.
--
-- PO imports. po_imports_insert, po_imports_update and po_import_lines_write
-- keep their writer term as it is: a manager, or a member holding
-- purchase_orders:manage (the form 0208 gave them; a person whose permission
-- is revoked but who is a manager writes imports and lines, which is decided
-- and pinned by the test). They add the po_imports module: the row's
-- organization is one where the caller is a member and the module is on
-- (rls_orgs_with_module), hashed once per statement. Lines carry the module
-- term inside their parent EXISTS, and in WITH CHECK name only items of the
-- parent's organization (item_id and suggested_item_id, NULL allowed), next to
-- the product group term 0301 gave them. Every rule is restated whole in
-- USING and in WITH CHECK, with every column of its own table qualified, and
-- dropped and created, never altered.
--
-- The po-imports bucket. An upload, an overwrite and a removal ask
-- purchase_orders:manage and the po_imports module for the organization named
-- by the first folder of the object name. The first folder is compared as
-- text with the organizations the helpers return, so a name whose first folder
-- is not a uuid is refused (42501) and raises nothing. The read rule
-- "po-imports authenticated read" is unchanged.
--   "po-imports purchasing write"   FOR INSERT TO authenticated
--   "po-imports purchasing update"  FOR UPDATE TO authenticated (USING and WITH CHECK)
--   "po-imports purchasing delete"  FOR DELETE TO authenticated
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight, two blocks (catalog reads; then the EXECUTE check, which
--      reads no catalog table): refuse (55000, hint s11b_preflight, nothing
--      applied) unless the ten helpers the rules call are the bodies this
--      file was written against (md5 of prosrc), SECURITY DEFINER, owned by
--      postgres, with the search_path set; row level security is on and not
--      forced on the three tables and on storage.objects; each table holds
--      exactly the rules this file replaces or keeps, and the bucket holds
--      exactly its four rules; none of the ten names this file creates
--      exists; the triggers and privileges of the three tables are as
--      expected; and the admin and manager roles are the roles that hold
--      purchase_orders:manage by default (the owner holds it by role), so the
--      change cannot leave every manager without it. A second run stops here.
--   1. The lock prelude (LOCKS below).
--   2. The post-check, defined as a function in the session's temporary
--      schema (no table lock), before any rule statement.
--   3. The rules on the three public tables, then their comments.
--   4. LAST (storage-policy-order guard): the bucket's rules, then the
--      post-check called by an UPDATE of storage.buckets that matches no row
--      (55000, hint s11b_postcheck): the three tables hold exactly the new
--      rules, the bucket holds its read rule and the three new ones, the
--      helpers, triggers and privileges are unchanged, the six comments
--      exist.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY, CREATE POLICY and COMMENT ON POLICY take ACCESS EXCLUSIVE on
-- public.vendor_item_mappings, public.po_imports, public.po_import_lines and
-- storage.objects, and through supautils (image 17.6.1.166) ACCESS EXCLUSIVE
-- on every existing table supautils.policy_grants lists for this role (auth,
-- storage and realtime tables, auth.users and auth.sessions among them), as
-- 0514 and later files measured. The lines rule parses public.po_imports,
-- which the prelude already holds. The preflight reads catalogs, and the one
-- data table it reads (role_default_permissions), inside a block that is
-- always undone, so it ends holding no table lock. The prelude takes all the
-- locks at once, NOWAIT, retrying up to 40 times with a 50 to 150 ms pause
-- that holds nothing, and no later statement takes a new table lock: the file
-- never waits while holding one, so it cannot deadlock. From the prelude to
-- the commit (ms), reads of the locked tables, sign-ins, token refreshes and
-- storage and realtime requests wait for the hold. lock_timeout 900ms bounds
-- anything unforeseen. scripts/db-concurrency/0542_migration_lock_footprint.sh
-- measures all of this. The file holds no trigger statement.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s11b_preflight or s11b_postcheck: drift, or a second run; nothing
-- applied. 55P03: busy after 40 attempts, or the 900 ms cap; nothing applied,
-- run it again. Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number (written against main with 0538 applied). Of
-- those, none changed a rule, a trigger or a privilege of these tables or of
-- the po-imports bucket, or the body of one of the ten helpers. A queued
-- clean-up of the TRUNCATE, REFERENCES, TRIGGER and MAINTAIN privileges
-- touches no rule, so the two may go in either order (this file's privilege
-- check then needs that clean-up's own expectations).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre_s11b$
declare
  v_bad      text := '';
  v_found    jsonb := '{}'::jsonb;
  v_defaults text;
  v_exist    text := '';
  v_priv     text;
  r          record;
  -- The rules before this file, as the catalog deparses them (search_path
  -- 'public, extensions'): polname|polcmd|polpermissive|roles|using|check.
  v_vim_old   constant text :=
    'vim_admin_write|*|true|authenticated|( SELECT has_org_role(vendor_item_mappings.organization_id, ''manager''::text) AS has_org_role)|(( SELECT has_org_role(vendor_item_mappings.organization_id, ''manager''::text) AS has_org_role) AND ( SELECT supplier_in_org(vendor_item_mappings.vendor_id, vendor_item_mappings.organization_id) AS supplier_in_org))' || E'\n' ||
    'vim_select|r|true|public|(EXISTS ( SELECT 1' || E'\n' ||
    '   FROM organization_members m' || E'\n' ||
    '  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = vendor_item_mappings.organization_id) AND (m.accepted_at IS NOT NULL))))|-';
  v_imp_old   constant text :=
    'po_imports_insert|a|true|authenticated|-|((( SELECT has_org_role(po_imports.organization_id, ''manager''::text) AS has_org_role) OR ( SELECT has_permission(po_imports.organization_id, ''purchase_orders:manage''::text) AS has_permission)) AND ( SELECT warehouse_in_org(po_imports.warehouse_id, po_imports.organization_id) AS warehouse_in_org) AND ( SELECT supplier_in_org(po_imports.vendor_id, po_imports.organization_id) AS supplier_in_org))' || E'\n' ||
    'po_imports_select|r|true|public|(EXISTS ( SELECT 1' || E'\n' ||
    '   FROM organization_members m' || E'\n' ||
    '  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = po_imports.organization_id) AND (m.accepted_at IS NOT NULL))))|-' || E'\n' ||
    'po_imports_update|w|true|authenticated|(( SELECT has_org_role(po_imports.organization_id, ''manager''::text) AS has_org_role) OR ( SELECT has_permission(po_imports.organization_id, ''purchase_orders:manage''::text) AS has_permission))|((( SELECT has_org_role(po_imports.organization_id, ''manager''::text) AS has_org_role) OR ( SELECT has_permission(po_imports.organization_id, ''purchase_orders:manage''::text) AS has_permission)) AND ( SELECT warehouse_in_org(po_imports.warehouse_id, po_imports.organization_id) AS warehouse_in_org) AND ( SELECT supplier_in_org(po_imports.vendor_id, po_imports.organization_id) AS supplier_in_org))';
  v_lines_old constant text :=
    'po_import_lines_select|r|true|public|(EXISTS ( SELECT 1' || E'\n' ||
    '   FROM po_imports i' || E'\n' ||
    '  WHERE ((i.id = po_import_lines.po_import_id) AND (EXISTS ( SELECT 1' || E'\n' ||
    '           FROM organization_members m' || E'\n' ||
    '          WHERE ((m.user_id = auth.uid()) AND (m.organization_id = i.organization_id) AND (m.accepted_at IS NOT NULL)))))))|-' || E'\n' ||
    'po_import_lines_write|*|true|authenticated|(EXISTS ( SELECT 1' || E'\n' ||
    '   FROM po_imports pi' || E'\n' ||
    '  WHERE ((pi.id = po_import_lines.po_import_id) AND (( SELECT has_org_role(pi.organization_id, ''manager''::text) AS has_org_role) OR ( SELECT has_permission(pi.organization_id, ''purchase_orders:manage''::text) AS has_permission)))))|(EXISTS ( SELECT 1' || E'\n' ||
    '   FROM po_imports pi' || E'\n' ||
    '  WHERE ((pi.id = po_import_lines.po_import_id) AND (( SELECT has_org_role(pi.organization_id, ''manager''::text) AS has_org_role) OR ( SELECT has_permission(pi.organization_id, ''purchase_orders:manage''::text) AS has_permission)) AND ( SELECT product_group_in_org(po_import_lines.suggested_group_id, pi.organization_id) AS product_group_in_org))))';
  v_obj_old   constant text :=
    'po-imports authenticated read|r|true|authenticated|((bucket_id = ''po-imports''::text) AND ( SELECT is_org_member(((storage.foldername(objects.name))[1])::uuid) AS is_org_member))|-' || E'\n' ||
    'po-imports manager delete|d|true|authenticated|((bucket_id = ''po-imports''::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, ''manager''::text) AS has_org_role))|-' || E'\n' ||
    'po-imports manager update|w|true|authenticated|((bucket_id = ''po-imports''::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, ''manager''::text) AS has_org_role))|((bucket_id = ''po-imports''::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, ''manager''::text) AS has_org_role))' || E'\n' ||
    'po-imports manager write|a|true|authenticated|-|((bucket_id = ''po-imports''::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, ''manager''::text) AS has_org_role))';
  -- Select, insert, update and delete of anon, authenticated and service_role
  -- on the three tables, as the catalog reports them.
  v_priv_want constant text :=
    'anon.po_import_lines=tttt authenticated.po_import_lines=tttt service_role.po_import_lines=tttt '
    'anon.po_imports=tttt authenticated.po_imports=tttt service_role.po_imports=tttt '
    'anon.vendor_item_mappings=tttt authenticated.vendor_item_mappings=tttt service_role.vendor_item_mappings=tttt';
begin
  -- The helpers the rules call: the bodies this file was written against,
  -- definer, owned by postgres, the search_path they were written with. That
  -- authenticated may call them is checked in the next block, which reads no
  -- catalog table.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',          '10422b29a6e15acd003d4f11ed28e90c', '{search_path=public}'),
        ('public.has_permission(uuid,text)',        'cc0accdad7e2fdf4f88aa82aa887e85f', '{search_path=public}'),
        ('public.is_org_member(uuid)',              '76492a6556e9f6a7c33d942aa9726f9f', '{search_path=public}'),
        ('public.module_enabled(uuid,text)',        'df3260cbcd15f986798e5377d1e95dce', '{"search_path=public, pg_temp"}'),
        ('public.warehouse_in_org(uuid,uuid)',      'f2be5534bb6d64be28a9ee2dacc3d46d', '{search_path=public}'),
        ('public.supplier_in_org(uuid,uuid)',       'e94f196ff88c5b272b8c974ff861d62d', '{search_path=public}'),
        ('public.item_in_org(uuid,uuid)',           '28a1ed8cd1c2adec840215fd94ed5db1', '{search_path=public}'),
        ('public.product_group_in_org(uuid,uuid)',  '50312ed897995c458d09bc8ca08888e3', '{search_path=public}'),
        ('public.rls_orgs_with_permission(text)',   'c346a5c3447b75be554030c0e505a497', '{"search_path=\"\""}'),
        ('public.rls_orgs_with_module(text)',       'ffe58d14e55e62bf5c8e98e67b1d3659', '{"search_path=\"\""}')
      ) v(sig, want, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
          or r.gotcfg is distinct from r.cfg then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s, config %s);',
                               r.sig, r.got, r.prosecdef, r.owner, r.gotcfg);
    end if;
  end loop;

  -- Row level security is on and not forced on the three tables and on
  -- storage.objects.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.vendor_item_mappings'), ('public.po_imports'), ('public.po_import_lines'),
                   ('storage.objects')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The rules of the three tables and of the bucket, deparsed in a block that
  -- is always undone, with search_path pinned inside it, so the text does not
  -- depend on the session's search_path and nothing the block locks outlives
  -- it. The same block lists any of the ten names this file creates that
  -- already exist, and reads the roles that hold purchase_orders:manage by
  -- default. Variables keep their values when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    for r in
      select c.relname::text as tbl,
             string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                        || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                              from unnest(pol.polroles) x)
                        || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                        || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                        E'\n' order by pol.polname collate "C") as pols
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
       where pol.polrelid in (to_regclass('public.vendor_item_mappings'), to_regclass('public.po_imports'),
                              to_regclass('public.po_import_lines'))
          or (pol.polrelid = to_regclass('storage.objects')
              and (pol.polname like 'po-imports%'
                   or pg_get_expr(pol.polqual, pol.polrelid) like '%po-imports%'
                   or pg_get_expr(pol.polwithcheck, pol.polrelid) like '%po-imports%'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    select coalesce(string_agg(c.relname::text || '.' || pol.polname, ', ' order by c.relname::text, pol.polname collate "C"), '')
      into v_exist
      from pg_policy pol
      join pg_class c on c.oid = pol.polrelid
     where (pol.polrelid = to_regclass('public.vendor_item_mappings')
            and pol.polname in ('vendor_item_mappings_insert', 'vendor_item_mappings_update', 'vendor_item_mappings_delete'))
        or (pol.polrelid = to_regclass('storage.objects')
            and pol.polname in ('po-imports purchasing write', 'po-imports purchasing update', 'po-imports purchasing delete'));
    select string_agg(d.role, ',' order by d.role collate "C")
      into v_defaults
      from public.role_default_permissions d
     where d.permission = 'purchase_orders:manage';
    raise exception using errcode = 'XS11B', message = 'undo';
  exception when sqlstate 'XS11B' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('vendor_item_mappings', v_vim_old), ('po_imports', v_imp_old),
                   ('po_import_lines', v_lines_old), ('objects', v_obj_old)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' %s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;
  if v_exist <> '' then
    v_bad := v_bad || format(' new_rules exists (%s);', v_exist);
  end if;

  -- The lock-out guard: the roles that hold purchase_orders:manage by default
  -- are admin and manager, and the owner has no default row of its own (it
  -- holds every permission by role). The vendor item rules ask this
  -- permission, so a different set would change who keeps them.
  if v_defaults is distinct from 'admin,manager' then
    v_bad := v_bad || format(' role_default_permissions drifted (purchase_orders:manage defaults %s);',
                             coalesce(v_defaults, 'none'));
  end if;

  -- The triggers of the three tables.
  for r in
    select v.tbl, v.want, (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                             from pg_trigger t
                            where t.tgrelid = to_regclass(v.tbl) and not t.tgisinternal) as got
      from (values
        ('public.vendor_item_mappings', 'vendor_item_mappings_updated_at:O'),
        ('public.po_imports', 'po_imports_updated_at:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O'),
        ('public.po_import_lines', 'po_import_lines_updated_at:O')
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
                    ' ' order by c.t collate "C", r2.role collate "C")
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('vendor_item_mappings'), ('po_imports'), ('po_import_lines')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's11b_preflight:%', v_bad using errcode = '55000', hint = 's11b_preflight';
  end if;
end
$pre_s11b$;

-- The preflight's second part: authenticated may call each helper (the rules
-- run as the writer). The block above has found every one of them.
do $pre_s11b$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.has_org_role(uuid,text)',
    'public.has_permission(uuid,text)',
    'public.is_org_member(uuid)',
    'public.module_enabled(uuid,text)',
    'public.warehouse_in_org(uuid,uuid)',
    'public.supplier_in_org(uuid,uuid)',
    'public.item_in_org(uuid,uuid)',
    'public.product_group_in_org(uuid,uuid)',
    'public.rls_orgs_with_permission(text)',
    'public.rls_orgs_with_module(text)']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's11b_preflight:%', v_bad using errcode = '55000', hint = 's11b_preflight';
  end if;
end
$pre_s11b$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * the three tables and storage.objects: ACCESS EXCLUSIVE (their rule
--     statements);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock_s11b$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.vendor_item_mappings, public.po_imports, public.po_import_lines, storage.objects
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
end $lock_s11b$;

-- ═══ 2. The post-check, defined here and called by step 4 ═════════════════
-- The storage-policy-order guard allows nothing but rule statements, bucket
-- statements and RESET after the first storage.objects rule statement, so the
-- post-check is a function in the session's temporary schema (no table lock),
-- defined before the rules and called by the last statement of the file.
create function pg_temp.post_s11b()
returns boolean
language plpgsql
as $post_s11b$
declare
  v_bad      text := '';
  v_found    jsonb := '{}'::jsonb;
  v_defaults text;
  v_priv     text;
  r          record;
  v_vim_new   constant text :=
    'vendor_item_mappings_delete|d|true|authenticated|(organization_id IN ( SELECT rls_orgs_with_permission(''purchase_orders:manage''::text) AS rls_orgs_with_permission))|-' || E'\n' ||
    'vendor_item_mappings_insert|a|true|authenticated|-|((organization_id IN ( SELECT rls_orgs_with_permission(''purchase_orders:manage''::text) AS rls_orgs_with_permission)) AND ( SELECT supplier_in_org(vendor_item_mappings.vendor_id, vendor_item_mappings.organization_id) AS supplier_in_org) AND ( SELECT item_in_org(vendor_item_mappings.item_id, vendor_item_mappings.organization_id) AS item_in_org))' || E'\n' ||
    'vendor_item_mappings_update|w|true|authenticated|(organization_id IN ( SELECT rls_orgs_with_permission(''purchase_orders:manage''::text) AS rls_orgs_with_permission))|((organization_id IN ( SELECT rls_orgs_with_permission(''purchase_orders:manage''::text) AS rls_orgs_with_permission)) AND ( SELECT supplier_in_org(vendor_item_mappings.vendor_id, vendor_item_mappings.organization_id) AS supplier_in_org) AND ( SELECT item_in_org(vendor_item_mappings.item_id, vendor_item_mappings.organization_id) AS item_in_org))' || E'\n' ||
    'vim_select|r|true|public|(EXISTS ( SELECT 1' || E'\n' ||
    '   FROM organization_members m' || E'\n' ||
    '  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = vendor_item_mappings.organization_id) AND (m.accepted_at IS NOT NULL))))|-';
  v_imp_new   constant text :=
    'po_imports_insert|a|true|authenticated|-|((( SELECT has_org_role(po_imports.organization_id, ''manager''::text) AS has_org_role) OR ( SELECT has_permission(po_imports.organization_id, ''purchase_orders:manage''::text) AS has_permission)) AND ( SELECT warehouse_in_org(po_imports.warehouse_id, po_imports.organization_id) AS warehouse_in_org) AND ( SELECT supplier_in_org(po_imports.vendor_id, po_imports.organization_id) AS supplier_in_org) AND (organization_id IN ( SELECT rls_orgs_with_module(''po_imports''::text) AS rls_orgs_with_module)))' || E'\n' ||
    'po_imports_select|r|true|public|(EXISTS ( SELECT 1' || E'\n' ||
    '   FROM organization_members m' || E'\n' ||
    '  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = po_imports.organization_id) AND (m.accepted_at IS NOT NULL))))|-' || E'\n' ||
    'po_imports_update|w|true|authenticated|((( SELECT has_org_role(po_imports.organization_id, ''manager''::text) AS has_org_role) OR ( SELECT has_permission(po_imports.organization_id, ''purchase_orders:manage''::text) AS has_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module(''po_imports''::text) AS rls_orgs_with_module)))|((( SELECT has_org_role(po_imports.organization_id, ''manager''::text) AS has_org_role) OR ( SELECT has_permission(po_imports.organization_id, ''purchase_orders:manage''::text) AS has_permission)) AND ( SELECT warehouse_in_org(po_imports.warehouse_id, po_imports.organization_id) AS warehouse_in_org) AND ( SELECT supplier_in_org(po_imports.vendor_id, po_imports.organization_id) AS supplier_in_org) AND (organization_id IN ( SELECT rls_orgs_with_module(''po_imports''::text) AS rls_orgs_with_module)))';
  v_lines_new constant text :=
    'po_import_lines_select|r|true|public|(EXISTS ( SELECT 1' || E'\n' ||
    '   FROM po_imports i' || E'\n' ||
    '  WHERE ((i.id = po_import_lines.po_import_id) AND (EXISTS ( SELECT 1' || E'\n' ||
    '           FROM organization_members m' || E'\n' ||
    '          WHERE ((m.user_id = auth.uid()) AND (m.organization_id = i.organization_id) AND (m.accepted_at IS NOT NULL)))))))|-' || E'\n' ||
    'po_import_lines_write|*|true|authenticated|(EXISTS ( SELECT 1' || E'\n' ||
    '   FROM po_imports pi' || E'\n' ||
    '  WHERE ((pi.id = po_import_lines.po_import_id) AND (( SELECT has_org_role(pi.organization_id, ''manager''::text) AS has_org_role) OR ( SELECT has_permission(pi.organization_id, ''purchase_orders:manage''::text) AS has_permission)) AND (pi.organization_id IN ( SELECT rls_orgs_with_module(''po_imports''::text) AS rls_orgs_with_module)))))|(EXISTS ( SELECT 1' || E'\n' ||
    '   FROM po_imports pi' || E'\n' ||
    '  WHERE ((pi.id = po_import_lines.po_import_id) AND (( SELECT has_org_role(pi.organization_id, ''manager''::text) AS has_org_role) OR ( SELECT has_permission(pi.organization_id, ''purchase_orders:manage''::text) AS has_permission)) AND (pi.organization_id IN ( SELECT rls_orgs_with_module(''po_imports''::text) AS rls_orgs_with_module)) AND ( SELECT product_group_in_org(po_import_lines.suggested_group_id, pi.organization_id) AS product_group_in_org) AND ( SELECT item_in_org(po_import_lines.item_id, pi.organization_id) AS item_in_org) AND ( SELECT item_in_org(po_import_lines.suggested_item_id, pi.organization_id) AS item_in_org))))';
  v_obj_new   constant text :=
    'po-imports authenticated read|r|true|authenticated|((bucket_id = ''po-imports''::text) AND ( SELECT is_org_member(((storage.foldername(objects.name))[1])::uuid) AS is_org_member))|-' || E'\n' ||
    'po-imports purchasing delete|d|true|authenticated|((bucket_id = ''po-imports''::text) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o' || E'\n' ||
    '   FROM rls_orgs_with_permission(''purchase_orders:manage''::text) o(o))) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o' || E'\n' ||
    '   FROM rls_orgs_with_module(''po_imports''::text) o(o))))|-' || E'\n' ||
    'po-imports purchasing update|w|true|authenticated|((bucket_id = ''po-imports''::text) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o' || E'\n' ||
    '   FROM rls_orgs_with_permission(''purchase_orders:manage''::text) o(o))) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o' || E'\n' ||
    '   FROM rls_orgs_with_module(''po_imports''::text) o(o))))|((bucket_id = ''po-imports''::text) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o' || E'\n' ||
    '   FROM rls_orgs_with_permission(''purchase_orders:manage''::text) o(o))) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o' || E'\n' ||
    '   FROM rls_orgs_with_module(''po_imports''::text) o(o))))' || E'\n' ||
    'po-imports purchasing write|a|true|authenticated|-|((bucket_id = ''po-imports''::text) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o' || E'\n' ||
    '   FROM rls_orgs_with_permission(''purchase_orders:manage''::text) o(o))) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o' || E'\n' ||
    '   FROM rls_orgs_with_module(''po_imports''::text) o(o))))';
  v_priv_want constant text :=
    'anon.po_import_lines=tttt authenticated.po_import_lines=tttt service_role.po_import_lines=tttt '
    'anon.po_imports=tttt authenticated.po_imports=tttt service_role.po_imports=tttt '
    'anon.vendor_item_mappings=tttt authenticated.vendor_item_mappings=tttt service_role.vendor_item_mappings=tttt';
begin
  -- The rules: the new text on the three tables and the bucket.
  begin
    perform set_config('search_path', 'public, extensions', true);
    for r in
      select c.relname::text as tbl,
             string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                        || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                              from unnest(pol.polroles) x)
                        || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                        || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                        E'\n' order by pol.polname collate "C") as pols
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
       where pol.polrelid in (to_regclass('public.vendor_item_mappings'), to_regclass('public.po_imports'),
                              to_regclass('public.po_import_lines'))
          or (pol.polrelid = to_regclass('storage.objects')
              and (pol.polname like 'po-imports%'
                   or pg_get_expr(pol.polqual, pol.polrelid) like '%po-imports%'
                   or pg_get_expr(pol.polwithcheck, pol.polrelid) like '%po-imports%'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    select string_agg(d.role, ',' order by d.role collate "C")
      into v_defaults
      from public.role_default_permissions d
     where d.permission = 'purchase_orders:manage';
    raise exception using errcode = 'XS11B', message = 'undo';
  exception when sqlstate 'XS11B' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('vendor_item_mappings', v_vim_new), ('po_imports', v_imp_new),
                   ('po_import_lines', v_lines_new), ('objects', v_obj_new)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' %s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;
  if v_defaults is distinct from 'admin,manager' then
    v_bad := v_bad || ' role_default_permissions drifted;';
  end if;

  -- The comments.
  if (select count(*)
        from pg_policy pol
       where pol.polrelid in (to_regclass('public.vendor_item_mappings'), to_regclass('public.po_imports'),
                              to_regclass('public.po_import_lines'))
         and pol.polname in ('vendor_item_mappings_insert', 'vendor_item_mappings_update', 'vendor_item_mappings_delete',
                             'po_imports_insert', 'po_imports_update', 'po_import_lines_write')
         and obj_description(pol.oid, 'pg_policy') like 'S11-B:%') <> 6 then
    v_bad := v_bad || ' comments drifted;';
  end if;

  -- The helpers, unchanged.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',          '10422b29a6e15acd003d4f11ed28e90c', '{search_path=public}'),
        ('public.has_permission(uuid,text)',        'cc0accdad7e2fdf4f88aa82aa887e85f', '{search_path=public}'),
        ('public.is_org_member(uuid)',              '76492a6556e9f6a7c33d942aa9726f9f', '{search_path=public}'),
        ('public.module_enabled(uuid,text)',        'df3260cbcd15f986798e5377d1e95dce', '{"search_path=public, pg_temp"}'),
        ('public.warehouse_in_org(uuid,uuid)',      'f2be5534bb6d64be28a9ee2dacc3d46d', '{search_path=public}'),
        ('public.supplier_in_org(uuid,uuid)',       'e94f196ff88c5b272b8c974ff861d62d', '{search_path=public}'),
        ('public.item_in_org(uuid,uuid)',           '28a1ed8cd1c2adec840215fd94ed5db1', '{search_path=public}'),
        ('public.product_group_in_org(uuid,uuid)',  '50312ed897995c458d09bc8ca08888e3', '{search_path=public}'),
        ('public.rls_orgs_with_permission(text)',   'c346a5c3447b75be554030c0e505a497', '{"search_path=\"\""}'),
        ('public.rls_orgs_with_module(text)',       'ffe58d14e55e62bf5c8e98e67b1d3659', '{"search_path=\"\""}')
      ) v(sig, want, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null
       or r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
       or r.gotcfg is distinct from r.cfg then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
  end loop;

  -- Row level security as before.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.vendor_item_mappings'), ('public.po_imports'), ('public.po_import_lines'),
                   ('storage.objects')) v(tbl)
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
        ('public.vendor_item_mappings', 'vendor_item_mappings_updated_at:O'),
        ('public.po_imports', 'po_imports_updated_at:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O'),
        ('public.po_import_lines', 'po_import_lines_updated_at:O')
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
                    ' ' order by c.t collate "C", r2.role collate "C")
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('vendor_item_mappings'), ('po_imports'), ('po_import_lines')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's11b_postcheck:%', v_bad using errcode = '55000', hint = 's11b_postcheck';
  end if;
  return false;
end
$post_s11b$;

-- ═══ 2a. vendor_item_mappings ═══════════════════════════════════════════════
drop policy if exists vim_admin_write on public.vendor_item_mappings;

create policy vendor_item_mappings_insert on public.vendor_item_mappings
  for insert to authenticated
  with check (
    vendor_item_mappings.organization_id in (select public.rls_orgs_with_permission('purchase_orders:manage'))
    and ( select public.supplier_in_org(vendor_item_mappings.vendor_id, vendor_item_mappings.organization_id) )
    and ( select public.item_in_org(vendor_item_mappings.item_id, vendor_item_mappings.organization_id) )
  );

create policy vendor_item_mappings_update on public.vendor_item_mappings
  for update to authenticated
  using (
    vendor_item_mappings.organization_id in (select public.rls_orgs_with_permission('purchase_orders:manage'))
  )
  with check (
    vendor_item_mappings.organization_id in (select public.rls_orgs_with_permission('purchase_orders:manage'))
    and ( select public.supplier_in_org(vendor_item_mappings.vendor_id, vendor_item_mappings.organization_id) )
    and ( select public.item_in_org(vendor_item_mappings.item_id, vendor_item_mappings.organization_id) )
  );

create policy vendor_item_mappings_delete on public.vendor_item_mappings
  for delete to authenticated
  using (
    vendor_item_mappings.organization_id in (select public.rls_orgs_with_permission('purchase_orders:manage'))
  );

-- ═══ 2b. po_imports ═════════════════════════════════════════════════════════
-- The writer term is 0208's, first has_org_role then has_permission. The
-- module term is the last conjunct.
drop policy if exists po_imports_insert on public.po_imports;
create policy po_imports_insert on public.po_imports
  for insert to authenticated
  with check (
    (
      ( select public.has_org_role(po_imports.organization_id, 'manager') )
      or ( select public.has_permission(po_imports.organization_id, 'purchase_orders:manage') )
    )
    and ( select public.warehouse_in_org(po_imports.warehouse_id, po_imports.organization_id) )
    and ( select public.supplier_in_org(po_imports.vendor_id, po_imports.organization_id) )
    and po_imports.organization_id in (select public.rls_orgs_with_module('po_imports'))
  );

drop policy if exists po_imports_update on public.po_imports;
create policy po_imports_update on public.po_imports
  for update to authenticated
  using (
    (
      ( select public.has_org_role(po_imports.organization_id, 'manager') )
      or ( select public.has_permission(po_imports.organization_id, 'purchase_orders:manage') )
    )
    and po_imports.organization_id in (select public.rls_orgs_with_module('po_imports'))
  )
  with check (
    (
      ( select public.has_org_role(po_imports.organization_id, 'manager') )
      or ( select public.has_permission(po_imports.organization_id, 'purchase_orders:manage') )
    )
    and ( select public.warehouse_in_org(po_imports.warehouse_id, po_imports.organization_id) )
    and ( select public.supplier_in_org(po_imports.vendor_id, po_imports.organization_id) )
    and po_imports.organization_id in (select public.rls_orgs_with_module('po_imports'))
  );

-- ═══ 2c. po_import_lines ════════════════════════════════════════════════════
-- The parent EXISTS carries the writer term (0208), the module term, and in
-- WITH CHECK the product group term (0301) and the two item terms.
drop policy if exists po_import_lines_write on public.po_import_lines;
create policy po_import_lines_write on public.po_import_lines
  for all to authenticated
  using (
    exists (
      select 1
      from public.po_imports pi
      where pi.id = po_import_lines.po_import_id
        and (
          ( select public.has_org_role(pi.organization_id, 'manager') )
          or ( select public.has_permission(pi.organization_id, 'purchase_orders:manage') )
        )
        and pi.organization_id in (select public.rls_orgs_with_module('po_imports'))
    )
  )
  with check (
    exists (
      select 1
      from public.po_imports pi
      where pi.id = po_import_lines.po_import_id
        and (
          ( select public.has_org_role(pi.organization_id, 'manager') )
          or ( select public.has_permission(pi.organization_id, 'purchase_orders:manage') )
        )
        and pi.organization_id in (select public.rls_orgs_with_module('po_imports'))
        and ( select public.product_group_in_org(po_import_lines.suggested_group_id, pi.organization_id) )
        and ( select public.item_in_org(po_import_lines.item_id, pi.organization_id) )
        and ( select public.item_in_org(po_import_lines.suggested_item_id, pi.organization_id) )
    )
  );

comment on policy vendor_item_mappings_insert on public.vendor_item_mappings is
  'S11-B: a member who holds purchase_orders:manage adds the vendor item numbers of their organization; the supplier and the item named are the organization''s.';
comment on policy vendor_item_mappings_update on public.vendor_item_mappings is
  'S11-B: a member who holds purchase_orders:manage changes the vendor item numbers of their organization; the changed row names a supplier and an item of the organization.';
comment on policy vendor_item_mappings_delete on public.vendor_item_mappings is
  'S11-B: a member who holds purchase_orders:manage removes the vendor item numbers of their organization.';
comment on policy po_imports_insert on public.po_imports is
  'S11-B: a manager, or a member who holds purchase_orders:manage, adds PO imports of their organization while the po_imports module is on; the warehouse and the supplier named are the organization''s.';
comment on policy po_imports_update on public.po_imports is
  'S11-B: a manager, or a member who holds purchase_orders:manage, changes PO imports of their organization while the po_imports module is on; the changed row names a warehouse and a supplier of the organization.';
comment on policy po_import_lines_write on public.po_import_lines is
  'S11-B: a manager, or a member who holds purchase_orders:manage, writes the lines of an import of their organization while the po_imports module is on; a line names only items, suggested items and product groups of that organization.';

-- ═══ 3. LAST: the po-imports bucket (storage-policy-order guard) ════════════
-- The first folder of the name is the organization. It is compared as text,
-- so a name whose first folder is not a uuid is refused and raises nothing.
-- No COMMENT ON POLICY: storage.objects belongs to the storage admin (0381).
drop policy if exists "po-imports manager write" on storage.objects;
drop policy if exists "po-imports manager update" on storage.objects;
drop policy if exists "po-imports manager delete" on storage.objects;

create policy "po-imports purchasing write" on storage.objects
  for insert to authenticated
  with check (
    objects.bucket_id = 'po-imports'
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('purchase_orders:manage') o)
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('po_imports') o)
  );

create policy "po-imports purchasing update" on storage.objects
  for update to authenticated
  using (
    objects.bucket_id = 'po-imports'
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('purchase_orders:manage') o)
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('po_imports') o)
  )
  with check (
    objects.bucket_id = 'po-imports'
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('purchase_orders:manage') o)
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('po_imports') o)
  );

create policy "po-imports purchasing delete" on storage.objects
  for delete to authenticated
  using (
    objects.bucket_id = 'po-imports'
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('purchase_orders:manage') o)
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('po_imports') o)
  );

-- ═══ 4. Post-check call (the function of step 2) ═══════════════════════════
-- Refuses (55000, hint s11b_postcheck, nothing applied) unless the three
-- tables hold exactly the new rules, the bucket holds its read rule and the
-- three new ones, the helpers, triggers and privileges are unchanged and the
-- six comments exist. An UPDATE of storage.buckets that matches no row: the
-- function returns false, or raises. It takes no table lock the prelude did
-- not take (storage.buckets is among the tables supautils.policy_grants lists)
-- and writes no row.
update storage.buckets set public = public where id = 'po-imports' and pg_temp.post_s11b();

reset lock_timeout;
