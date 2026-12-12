-- 0559_item_saves_need_the_charter_the_member_works_in.sql
--
-- Write rules follow the app's checks: an item is saved under a charter only
-- by someone who works in it. Two row level security rules are dropped and
-- created again, each with one added term. No row of any table changes, and
-- no table, column, function, trigger or privilege is created, changed or
-- dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- inventory_items_insert and inventory_items_update each ask, in WITH CHECK,
-- a ninth term after the eight they already hold:
--
--   the row has no charter (generic stock: not a charter question),
--   or the caller is a manager, admin or owner of the organization,
--   or the caller may write inventory under that warehouse AND charter
--      (user_can_access_inventory(auth.uid(), warehouse_id, charter_id,
--      'write'): an assignment to the whole warehouse, that is a row with no
--      charter, or to that charter in that warehouse).
--
-- It is the rule the app asks before every item create and item edit
-- (canWorkInCharter in @stockpilot/core; assertCanWorkInCharters in the web
-- services, used by the web create, size runs, bulk create, book import, the
-- purchase order import re-charter and the item edit, and so by what the
-- phone sends through POST /api/v1/items). It is also the charter rule of
-- inventory_items_select, so an item a member can read is one they may keep
-- saving. A chartered row with no warehouse is saved by a manager or above
-- only (the same function answers false for no warehouse). The member who
-- holds the all-warehouses flag is decided by assignment rows, as in the
-- app: the flag adds a row with no charter for every warehouse, which is the
-- whole-warehouse arm; the flag with no row at a warehouse writes no item
-- there, chartered or not (the warehouse term of both rules, unchanged).
--
-- The first eight terms of each WITH CHECK, the USING clause of the update
-- rule, every other rule on the table, every trigger and every privilege are
-- as they were. Each rule is restated whole, in USING and in WITH CHECK, with
-- every column qualified with the table name.
--
-- ── WHO IS NOT HELD ───────────────────────────────────────────────────────
-- Owners, admins and managers (the manager term, which also covers an
-- owner-level Act-as seat while it is live); generic items for everyone; the
-- service role and the SECURITY DEFINER functions, which do not read these
-- rules; every row a member could not read anyway.
--
-- ── EXISTING ROWS ─────────────────────────────────────────────────────────
-- Not read for change, written or removed. A rule on writes: a row already
-- under a charter its saver does not work in stays as it is; the next save of
-- it by that member is held to the rule (as the select rule already hides
-- such a row from them).
--
-- ── STATEMENTS, IN ORDER ──────────────────────────────────────────────────
--   0. set lock_timeout = 900ms.
--   1. Preflight (55000, hint item_charter_preflight): the functions the
--      rules call are the bodies this file was written against, definer,
--      owned by postgres, search_path public, executable by authenticated;
--      row level security is on and not forced on public.inventory_items;
--      its rules are exactly the three this file expects (select, insert,
--      update, deparsed in a block that is always undone); its triggers and
--      the privileges of anon, authenticated and service_role are as
--      expected. A second run stops here.
--   2. The lock prelude (LOCKS below).
--   3. The two rules and their comments.
--   4. Post-check (55000, hint item_charter_postcheck): the table holds the
--      new rules, the helpers, triggers and privileges are unchanged, the
--      two comments exist.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY, CREATE POLICY and COMMENT ON POLICY take ACCESS EXCLUSIVE on
-- public.inventory_items and, through supautils (image 17.6.1.166), ACCESS
-- EXCLUSIVE on every existing table supautils.policy_grants lists for this
-- role (auth, storage and realtime tables, auth.users and auth.sessions among
-- them), as 0514 and 0539 measured. The new text reads no table directly (the
-- two functions it calls read their tables as their owner at run time), so
-- nothing else is locked. The preflight reads catalogs only, inside a block
-- that is always undone, so it ends holding no table lock. The prelude takes
-- all the locks at once, NOWAIT, retrying up to 40 times with a 50 to 150 ms
-- pause that holds nothing, and no later statement takes a new table lock:
-- the file never waits while holding one, so it cannot deadlock. From the
-- prelude to the commit (ms), reads and writes of public.inventory_items,
-- sign-ins, token refreshes and storage and realtime requests wait for the
-- hold. lock_timeout 900ms bounds anything unforeseen.
-- scripts/db-concurrency/0559_migration_lock_footprint.sh measures all of
-- this. The file holds no trigger statement.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint item_charter_preflight or item_charter_postcheck: drift, or a
-- second run; nothing applied. 55P03: busy after 40 attempts, or the 900 ms
-- cap; nothing applied, run it again. Never 40001 or 40P01 (PostgREST retries
-- those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number (written against the head with 0538 applied: the
-- restated text of the two rules is 0423's, and no file since has changed a
-- rule of this table; the guard trigger body is 0538's and is not restated).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre_item_charter$
declare
  v_bad     text := '';
  v_found   text;
  v_trig    text;
  v_priv    text;
  r         record;
  -- The rules before this file, as the catalog deparses them (search_path
  -- 'public, extensions'): polname|polcmd|polpermissive|roles|using|check.
  v_old     constant text :=
    'inventory_items_delete|d|true|authenticated|(( SELECT has_org_role(inventory_items.organization_id, ''admin''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:delete''::text) AS has_permission))|-' || E'\n' ||
    'inventory_items_insert|a|true|authenticated|-|((( SELECT has_org_role(inventory_items.organization_id, ''staff''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:create''::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, ''write''::text)) AND ( SELECT location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org))' || E'\n' ||
    'inventory_items_select|r|true|authenticated|(((warehouse_id IN ( SELECT rls_inv_read_full_warehouse_ids() AS rls_inv_read_full_warehouse_ids)) OR ((charter_id IS NULL) AND (warehouse_id IN ( SELECT rls_inv_read_assigned_warehouse_ids() AS rls_inv_read_assigned_warehouse_ids))) OR ((warehouse_id, charter_id) IN ( SELECT rls_inv_read_warehouse_charter_ids.warehouse_id,' || E'\n' ||
    '    rls_inv_read_warehouse_charter_ids.charter_id' || E'\n' ||
    '   FROM rls_inv_read_warehouse_charter_ids() rls_inv_read_warehouse_charter_ids(warehouse_id, charter_id)))) AND ((organization_id IN ( SELECT rls_cat_unrestricted_org_ids() AS rls_cat_unrestricted_org_ids)) OR ((organization_id, category_id) IN ( SELECT rls_cat_allowed_category_ids.organization_id,' || E'\n' ||
    '    rls_cat_allowed_category_ids.category_id' || E'\n' ||
    '   FROM rls_cat_allowed_category_ids() rls_cat_allowed_category_ids(organization_id, category_id)))))|-' || E'\n' ||
    'inventory_items_update|w|true|authenticated|((( SELECT has_org_role(inventory_items.organization_id, ''staff''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:update''::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, ''write''::text)))|((( SELECT has_org_role(inventory_items.organization_id, ''staff''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:update''::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, ''write''::text)) AND ( SELECT location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org))';
  -- Select, insert, update and delete of anon, authenticated and service_role
  -- on the table, as the catalog reports them.
  v_priv_want constant text := 'anon=tfff authenticated=tttf service_role=tttt';
begin
  -- The functions the rules call: the bodies this file was written against,
  -- definer, owned by postgres, search_path public. That authenticated may
  -- call them is checked in the next block, which reads no catalog table.
  for r in
    select v.sig, v.want, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)', '10422b29a6e15acd003d4f11ed28e90c'),
        ('public.has_permission(uuid,text)', 'cc0accdad7e2fdf4f88aa82aa887e85f'),
        ('public.user_can_access_warehouse(uuid,uuid,text)', '6b0d95acda0562cdf5d87ab8c1afad44'),
        ('public.user_can_access_inventory(uuid,uuid,uuid,text)', 'b265555a641983bf4a708eb7c4c0a75f'),
        ('public.location_in_org(uuid,uuid)', 'b39dcfeb29d7083d049882e18d6b2a8f'),
        ('public.charter_in_org(uuid,uuid)', 'f2ac9dee2f52aa361065e07494deb83e'),
        ('public.supplier_in_org(uuid,uuid)', 'e94f196ff88c5b272b8c974ff861d62d'),
        ('public.product_group_in_org(uuid,uuid)', '50312ed897995c458d09bc8ca08888e3'),
        ('public.warehouse_in_org(uuid,uuid)', 'f2be5534bb6d64be28a9ee2dacc3d46d'),
        ('public.category_in_org(uuid,uuid)', '1c17782ea6605997adecfd33cac0d05a')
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

  -- The guard trigger's function is the body 0538 left (not restated here).
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.tg_inventory_items_guard()'))
       is distinct from '0d9fb0f64e8e1c44dfd60eefbf8bdae3' then
    v_bad := v_bad || ' public.tg_inventory_items_guard() drifted;';
  end if;

  -- Row level security is on and not forced.
  for r in
    select c.relrowsecurity, c.relforcerowsecurity
      from pg_class c where c.oid = to_regclass('public.inventory_items')
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || ' public.inventory_items(rls) drifted;';
    end if;
  end loop;

  -- The rules of the table, deparsed in a block that is always undone, with
  -- search_path pinned inside it, so the text does not depend on the
  -- session's search_path and nothing the block locks outlives it. The
  -- variable keeps its value when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('public.inventory_items');
    raise exception using errcode = 'XX559', message = 'undo';
  exception when sqlstate 'XX559' then
    null;
  end;
  if v_found is distinct from v_old then
    v_bad := v_bad || format(' public.inventory_items(policies) drifted (found md5 %s);',
                             coalesce(md5(v_found), 'none'));
  end if;

  -- The triggers of the table.
  select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
    into v_trig
    from pg_trigger t
   where t.tgrelid = to_regclass('public.inventory_items') and not t.tgisinternal;
  if v_trig is distinct from 'inventory_items_clear_stale_embedding:O,inventory_items_search_trigger:O,inventory_items_set_archived_at:O,inventory_items_set_updated_at:O,trg_inventory_auto_restock_restore:O,trg_inventory_clear_auto_archived:O,trg_inventory_clear_awaiting_first_receipt:O,trg_inventory_items_low_stock:O,trg_inventory_track_zero_since:O,trg_seed_initial_level:O,trg_zz_inventory_items_guard:O,trg_zz_inventory_items_no_delete_with_stock:O,trg_zz_inventory_items_order_visibility:O' then
    v_bad := v_bad || format(' triggers drifted (%s);', coalesce(v_trig, 'none'));
  end if;

  -- The privileges (this file changes none).
  select string_agg(r2.role || '='
                    || case when has_table_privilege(r2.role, 'public.inventory_items', 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.inventory_items', 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.inventory_items', 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.inventory_items', 'delete') then 't' else 'f' end,
                    ' ' order by r2.role)
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 'item_charter_preflight:%', v_bad using errcode = '55000', hint = 'item_charter_preflight';
  end if;
end
$pre_item_charter$;

-- The preflight's second part: authenticated may call each function (the
-- rules run as the writer). The block above has found every one of them.
do $pre_item_charter$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.has_org_role(uuid,text)',
    'public.has_permission(uuid,text)',
    'public.user_can_access_warehouse(uuid,uuid,text)',
    'public.user_can_access_inventory(uuid,uuid,uuid,text)',
    'public.location_in_org(uuid,uuid)',
    'public.charter_in_org(uuid,uuid)',
    'public.supplier_in_org(uuid,uuid)',
    'public.product_group_in_org(uuid,uuid)',
    'public.warehouse_in_org(uuid,uuid)',
    'public.category_in_org(uuid,uuid)']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 'item_charter_preflight:%', v_bad using errcode = '55000', hint = 'item_charter_preflight';
  end if;
end
$pre_item_charter$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * public.inventory_items: ACCESS EXCLUSIVE (its rule statements);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock_item_charter$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.inventory_items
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
end $lock_item_charter$;

-- ═══ 2. The two rules ═══════════════════════════════════════════════════════
drop policy if exists inventory_items_insert on public.inventory_items;
create policy inventory_items_insert on public.inventory_items
  for insert to authenticated
  with check (
    -- CONJUNCT 1 of 9: a member who may create items (0212).
    ( ( select public.has_org_role(inventory_items.organization_id, 'staff') )
      or ( select public.has_permission(inventory_items.organization_id, 'items:create') ) )

    -- CONJUNCT 2 of 9: a manager, or no warehouse, or write on the warehouse
    -- (0007, 0140).
    and ( ( select public.has_org_role(inventory_items.organization_id, 'manager') )
          or inventory_items.warehouse_id is null
          or public.user_can_access_warehouse(auth.uid(), inventory_items.warehouse_id, 'write') )

    -- CONJUNCTS 3 to 6 of 9: the primary location, charter, supplier and
    -- product group are the item's organization's (0203 to 0205, 0298).
    and ( select public.location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) )
    and ( select public.charter_in_org(inventory_items.charter_id, inventory_items.organization_id) )
    and ( select public.supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) )
    and ( select public.product_group_in_org(inventory_items.group_id, inventory_items.organization_id) )

    -- CONJUNCTS 7 and 8 of 9: and so are the warehouse and the category, for
    -- every rank.
    and ( select public.warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) )
    and ( select public.category_in_org(inventory_items.category_id, inventory_items.organization_id) )

    -- CONJUNCT 9 of 9: a charter the saver works in. Generic stock is not a
    -- charter question; a manager, admin or owner works in every charter;
    -- anyone else needs the whole warehouse or that charter in that
    -- warehouse (canWorkInCharter).
    and ( inventory_items.charter_id is null
          or ( select public.has_org_role(inventory_items.organization_id, 'manager') )
          or public.user_can_access_inventory(auth.uid(), inventory_items.warehouse_id, inventory_items.charter_id, 'write') )
  );

drop policy if exists inventory_items_update on public.inventory_items;
create policy inventory_items_update on public.inventory_items
  for update to authenticated
  using (
    -- Which rows a member may change: 0212's, unchanged.
    ( ( select public.has_org_role(inventory_items.organization_id, 'staff') )
      or ( select public.has_permission(inventory_items.organization_id, 'items:update') ) )
    and ( ( select public.has_org_role(inventory_items.organization_id, 'manager') )
          or inventory_items.warehouse_id is null
          or public.user_can_access_warehouse(auth.uid(), inventory_items.warehouse_id, 'write') )
  )
  with check (
    -- CONJUNCT 1 of 9: a member who may change items (0212).
    ( ( select public.has_org_role(inventory_items.organization_id, 'staff') )
      or ( select public.has_permission(inventory_items.organization_id, 'items:update') ) )

    -- CONJUNCT 2 of 9: a manager, or no warehouse, or write on the warehouse
    -- (0007, 0140).
    and ( ( select public.has_org_role(inventory_items.organization_id, 'manager') )
          or inventory_items.warehouse_id is null
          or public.user_can_access_warehouse(auth.uid(), inventory_items.warehouse_id, 'write') )

    -- CONJUNCTS 3 to 6 of 9: the primary location, charter, supplier and
    -- product group are the item's organization's (0203 to 0205, 0298).
    and ( select public.location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) )
    and ( select public.charter_in_org(inventory_items.charter_id, inventory_items.organization_id) )
    and ( select public.supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) )
    and ( select public.product_group_in_org(inventory_items.group_id, inventory_items.organization_id) )

    -- CONJUNCTS 7 and 8 of 9: and so are the warehouse and the category, for
    -- every rank.
    and ( select public.warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) )
    and ( select public.category_in_org(inventory_items.category_id, inventory_items.organization_id) )

    -- CONJUNCT 9 of 9: the charter rule of the insert rule, for the row as it
    -- will be saved. The row being changed was readable, which already means
    -- the member works in its charter (inventory_items_select), so USING asks
    -- nothing more.
    and ( inventory_items.charter_id is null
          or ( select public.has_org_role(inventory_items.organization_id, 'manager') )
          or public.user_can_access_inventory(auth.uid(), inventory_items.warehouse_id, inventory_items.charter_id, 'write') )
  );

comment on policy inventory_items_insert on public.inventory_items is
  'A member who may create items (staff, or items:create) adds an item of their organization: a manager, an item with no warehouse, or a warehouse they may write to; its warehouse, category, primary location, charter, supplier and product group are its own organization''s (the *_in_org checks, for every rank). Item saves follow charters: a member below manager saves an item under a charter only when they work in it (assigned to the whole warehouse, or to that charter in that warehouse); generic stock, managers, admins and owners are not held. The app asks the same (canWorkInCharter).';
comment on policy inventory_items_update on public.inventory_items is
  'A member who may change items (staff, or items:update) changes an item of their organization: a manager, an item with no warehouse, or one in a warehouse they may write to. The changed item keeps a warehouse, category, primary location, charter, supplier and product group of its own organization (the *_in_org checks, for every rank). Item saves follow charters: a member below manager saves an item under a charter only when they work in it (assigned to the whole warehouse, or to that charter in that warehouse); generic stock, managers, admins and owners are not held. The app asks the same (canWorkInCharter).';

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_item_charter$
declare
  v_bad     text := '';
  v_found   text;
  v_trig    text;
  v_priv    text;
  r         record;
  v_new     constant text :=
    'inventory_items_delete|d|true|authenticated|(( SELECT has_org_role(inventory_items.organization_id, ''admin''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:delete''::text) AS has_permission))|-' || E'\n' ||
    'inventory_items_insert|a|true|authenticated|-|((( SELECT has_org_role(inventory_items.organization_id, ''staff''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:create''::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, ''write''::text)) AND ( SELECT location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR user_can_access_inventory(auth.uid(), warehouse_id, charter_id, ''write''::text)))' || E'\n' ||
    'inventory_items_select|r|true|authenticated|(((warehouse_id IN ( SELECT rls_inv_read_full_warehouse_ids() AS rls_inv_read_full_warehouse_ids)) OR ((charter_id IS NULL) AND (warehouse_id IN ( SELECT rls_inv_read_assigned_warehouse_ids() AS rls_inv_read_assigned_warehouse_ids))) OR ((warehouse_id, charter_id) IN ( SELECT rls_inv_read_warehouse_charter_ids.warehouse_id,' || E'\n' ||
    '    rls_inv_read_warehouse_charter_ids.charter_id' || E'\n' ||
    '   FROM rls_inv_read_warehouse_charter_ids() rls_inv_read_warehouse_charter_ids(warehouse_id, charter_id)))) AND ((organization_id IN ( SELECT rls_cat_unrestricted_org_ids() AS rls_cat_unrestricted_org_ids)) OR ((organization_id, category_id) IN ( SELECT rls_cat_allowed_category_ids.organization_id,' || E'\n' ||
    '    rls_cat_allowed_category_ids.category_id' || E'\n' ||
    '   FROM rls_cat_allowed_category_ids() rls_cat_allowed_category_ids(organization_id, category_id)))))|-' || E'\n' ||
    'inventory_items_update|w|true|authenticated|((( SELECT has_org_role(inventory_items.organization_id, ''staff''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:update''::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, ''write''::text)))|((( SELECT has_org_role(inventory_items.organization_id, ''staff''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:update''::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, ''write''::text)) AND ( SELECT location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR user_can_access_inventory(auth.uid(), warehouse_id, charter_id, ''write''::text)))';
  v_priv_want constant text := 'anon=tfff authenticated=tttf service_role=tttt';
begin
  -- The rules: the new text for the insert and update rules, the select rule
  -- as it was.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('public.inventory_items');
    raise exception using errcode = 'XX559', message = 'undo';
  exception when sqlstate 'XX559' then
    null;
  end;
  if v_found is distinct from v_new then
    v_bad := v_bad || format(' public.inventory_items(policies) drifted (found md5 %s);',
                             coalesce(md5(v_found), 'none'));
  end if;

  -- The comments.
  if (select count(*)
        from pg_policy pol
       where pol.polrelid = to_regclass('public.inventory_items')
         and pol.polname in ('inventory_items_insert', 'inventory_items_update')
         and obj_description(pol.oid, 'pg_policy') like '%Item saves follow charters:%') <> 2 then
    v_bad := v_bad || ' comments drifted;';
  end if;

  -- The functions, unchanged.
  for r in
    select v.sig, v.want, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)', '10422b29a6e15acd003d4f11ed28e90c'),
        ('public.has_permission(uuid,text)', 'cc0accdad7e2fdf4f88aa82aa887e85f'),
        ('public.user_can_access_warehouse(uuid,uuid,text)', '6b0d95acda0562cdf5d87ab8c1afad44'),
        ('public.user_can_access_inventory(uuid,uuid,uuid,text)', 'b265555a641983bf4a708eb7c4c0a75f'),
        ('public.location_in_org(uuid,uuid)', 'b39dcfeb29d7083d049882e18d6b2a8f'),
        ('public.charter_in_org(uuid,uuid)', 'f2ac9dee2f52aa361065e07494deb83e'),
        ('public.supplier_in_org(uuid,uuid)', 'e94f196ff88c5b272b8c974ff861d62d'),
        ('public.product_group_in_org(uuid,uuid)', '50312ed897995c458d09bc8ca08888e3'),
        ('public.warehouse_in_org(uuid,uuid)', 'f2be5534bb6d64be28a9ee2dacc3d46d'),
        ('public.category_in_org(uuid,uuid)', '1c17782ea6605997adecfd33cac0d05a')
      ) v(sig, want)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null
       or r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
       or r.proconfig is distinct from array['search_path=public'] then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
  end loop;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.tg_inventory_items_guard()'))
       is distinct from '0d9fb0f64e8e1c44dfd60eefbf8bdae3' then
    v_bad := v_bad || ' public.tg_inventory_items_guard() drifted;';
  end if;

  -- Row level security as before.
  for r in
    select c.relrowsecurity, c.relforcerowsecurity
      from pg_class c where c.oid = to_regclass('public.inventory_items')
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || ' public.inventory_items(rls) drifted;';
    end if;
  end loop;

  -- Triggers and privileges as before.
  select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
    into v_trig
    from pg_trigger t
   where t.tgrelid = to_regclass('public.inventory_items') and not t.tgisinternal;
  if v_trig is distinct from 'inventory_items_clear_stale_embedding:O,inventory_items_search_trigger:O,inventory_items_set_archived_at:O,inventory_items_set_updated_at:O,trg_inventory_auto_restock_restore:O,trg_inventory_clear_auto_archived:O,trg_inventory_clear_awaiting_first_receipt:O,trg_inventory_items_low_stock:O,trg_inventory_track_zero_since:O,trg_seed_initial_level:O,trg_zz_inventory_items_guard:O,trg_zz_inventory_items_no_delete_with_stock:O,trg_zz_inventory_items_order_visibility:O' then
    v_bad := v_bad || ' triggers drifted;';
  end if;
  select string_agg(r2.role || '='
                    || case when has_table_privilege(r2.role, 'public.inventory_items', 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.inventory_items', 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.inventory_items', 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.inventory_items', 'delete') then 't' else 'f' end,
                    ' ' order by r2.role)
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || ' privileges drifted;';
  end if;

  if v_bad <> '' then
    raise exception 'item_charter_postcheck:%', v_bad using errcode = '55000', hint = 'item_charter_postcheck';
  end if;
end
$post_item_charter$;

reset lock_timeout;
