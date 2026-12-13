-- 0558_serial_rows_follow_item_and_warehouse_access.sql
--
-- Row rules follow the app's checks: serial numbers follow the item and the
-- warehouse. The rule for reading and the rule for writing public.serial_registry
-- are dropped and four rules are created: one for reading, one each for
-- inserting, updating and deleting. No row of any table changes, and no table,
-- column, function, trigger or privilege is created, changed or dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- serial_registry_select  FOR SELECT TO authenticated
--     a member of the row's organization who may read the row's warehouse
--     (every warehouse for manager rank and above) and may open the row's item
--     (the item is read under the member's own row security, so its warehouse,
--     charter and category rules apply as on the item itself). The membership
--     and the warehouse questions are asked through the set helpers the item
--     read rule uses (rls_member_org_ids, rls_manager_org_ids,
--     rls_inv_read_full_warehouse_ids, rls_inv_read_assigned_warehouse_ids),
--     which the planner answers once per statement, where has_org_role,
--     is_org_member and user_can_access_warehouse would be called once per row
--     (many times slower on a list of five thousand serial numbers
--     for a member below manager). The answer is the same for every kind of
--     member: a member of the row's organization, and a manager there, or a
--     member of the warehouse's organization at manager rank or with an
--     assignment (any charter) to the warehouse; disabled accounts, expired
--     Act-as seats and unaccepted seats get none. The write rules, which run
--     on a few rows, keep the per-row gates. Part E of the test compares the
--     two forms for every kind of member.
-- serial_registry_insert  FOR INSERT TO authenticated, WITH CHECK
-- serial_registry_update  FOR UPDATE TO authenticated, USING and WITH CHECK
-- serial_registry_delete  FOR DELETE TO authenticated, USING
--     staff rank or above in the row's organization; and manager rank or write
--     access to the row's warehouse; and an item of the row's own organization
--     that the member may change (manager rank, or an item with no warehouse,
--     or write access to the item's warehouse: the item rule of 0423, without
--     its permission term). New rows and changed rows must also name a
--     warehouse of the row's own organization (0203). These are the checks
--     SerialsService makes (item and warehouse access), now also made by the
--     database.
-- The rule for all commands is split into three because a rule for all
-- commands also answers reads, and rules of one command add up: a narrowed
-- read rule beside it would change nothing.
-- The permission items:update is deliberately NOT asked here: managers write
-- serial rows while posting and reversing receipts, whatever their items
-- permission is (test 0514 X1), and the app's own check of it stays in
-- SerialsService.
-- The service role is not row-secured. The receipt functions post_receipt_v2
-- and reverse_receipt run as the caller and demand manager rank, so they pass
-- the manager terms. Every privilege and the one trigger are as they were.
-- Each rule is restated whole in USING and in WITH CHECK, with every column of
-- its own table qualified, and dropped and created, never altered. Rows that
-- already exist are not touched; a row the new terms would not accept stays as
-- it is (a change to it is judged by the new terms).
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight, two blocks (catalog reads; then the EXECUTE check, which
--      reads no catalog table): refuse (55000, hint s123db_preflight, nothing
--      applied) unless the helpers the rules call are the bodies this file was
--      written against (md5 of prosrc), SECURITY DEFINER, owned by postgres,
--      search_path public and executable by authenticated; the two receipt
--      functions still run as their caller; row level security is on and not
--      forced on serial_registry and inventory_items; serial_registry holds
--      exactly the two rules this file replaces and inventory_items its
--      expected select rule; the trigger and the privileges are as expected.
--      A second run stops here.
--   1. The lock prelude (LOCKS below).
--   2. The four rules, their comments.
--   3. Post-check (55000, hint s123db_postcheck): serial_registry holds
--      exactly the four new rules, the helpers, receipt functions, trigger,
--      privileges and the item rule are unchanged, the comments exist.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY, CREATE POLICY and COMMENT ON POLICY take ACCESS EXCLUSIVE on
-- public.serial_registry and, through supautils (image 17.6.1.166), ACCESS
-- EXCLUSIVE on every existing table supautils.policy_grants lists for this
-- role (auth, storage and realtime tables, auth.users and auth.sessions among
-- them), as 0514 and earlier files measured. The new rules read
-- public.inventory_items, which the parser opens ACCESS SHARE until the commit:
-- the prelude takes that lock too, NOWAIT. The preflight deparses the rules of
-- both tables inside a block that is always undone, whose first statement takes
-- ACCESS SHARE on them NOWAIT (a table held ACCESS EXCLUSIVE by someone else
-- fails the file at once with 55P03, nothing applied, and it never waits there
-- holding the other table), so the preflight ends holding no table lock. The
-- prelude takes all the locks at once, NOWAIT, retrying up to 40 times with a
-- 50 to 150 ms pause that holds nothing, and no later statement takes a new
-- table lock: the file never waits while holding one, so it cannot deadlock.
-- From the prelude to the commit (ms), reads of serial_registry, sign-ins,
-- token refreshes and storage and realtime requests wait for the hold.
-- lock_timeout 900ms bounds anything unforeseen.
-- scripts/db-concurrency/0558_migration_lock_footprint.sh measures all of this.
-- The file holds no trigger statement.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s123db_preflight or s123db_postcheck: drift, or a second run;
-- nothing applied. 55P03: busy after 40 attempts, or the 900 ms cap; nothing
-- applied, run it again. Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number. Of those, none may change a rule, a trigger or a
-- privilege of serial_registry, the select rule of inventory_items, or the
-- bodies of has_org_role, user_can_access_warehouse, warehouse_in_org,
-- rls_member_org_ids, rls_manager_org_ids, rls_inv_read_full_warehouse_ids or
-- rls_inv_read_assigned_warehouse_ids; the preflight refuses if one did.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre558$
declare
  v_bad     text := '';
  v_found   text;
  v_item    text;
  v_trig    text;
  v_priv    text;
  r         record;
  -- The rules before this file, as the catalog deparses them (search_path
  -- 'public, extensions'): polname|polcmd|polpermissive|roles|using|check.
  v_old     constant text := $old$serial_registry_select|r|true|public|(EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = serial_registry.organization_id) AND (m.accepted_at IS NOT NULL))))|-
serial_registry_write|*|true|authenticated|( SELECT has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role)|(( SELECT has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) AS warehouse_in_org))$old$;
  v_priv_want constant text :=
    'anon=tttt authenticated=tttt service_role=tttt';
begin
  -- The helpers the rules call: the bodies this file was written against,
  -- definer, owned by postgres, search_path public. That authenticated may
  -- call them is checked in the next block, which reads no catalog table.
  for r in
    select v.sig, v.want, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)', '10422b29a6e15acd003d4f11ed28e90c'),
        ('public.user_can_access_warehouse(uuid,uuid,text)', '6b0d95acda0562cdf5d87ab8c1afad44'),
        ('public.warehouse_in_org(uuid,uuid)', 'f2be5534bb6d64be28a9ee2dacc3d46d'),
        ('public.rls_member_org_ids()', '68860888450deeef2bbf628712c5b971'),
        ('public.rls_manager_org_ids()', '7414b7d514144687e01ec6b41cb407dd'),
        ('public.rls_inv_read_full_warehouse_ids()', '740c1d4753a3a67b8f8cae850c4c6a0e'),
        ('public.rls_inv_read_assigned_warehouse_ids()', 'b4f82ab8aa1d63be4da042966c205014')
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

  -- The receipt functions write and remove serial numbers as their caller
  -- (the manager terms of the new rules are what lets them through).
  for r in
    select v.sig, p.oid as poid, p.prosecdef
      from (values ('ledger.post_receipt_v2(uuid,uuid,jsonb,text,text,text)'),
                   ('ledger.reverse_receipt(uuid,text)')) v(sig)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null or r.prosecdef then
      v_bad := v_bad || format(' %s drifted (missing or not running as its caller);', r.sig);
    end if;
  end loop;

  -- Row level security is on and not forced on the two tables.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.serial_registry'), ('public.inventory_items')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The rules of serial_registry, and the select rule of inventory_items (which
  -- the new rules read), deparsed in a block that is always undone, with
  -- search_path pinned inside it, so the text does not depend on the session's
  -- search_path and nothing the block locks outlives it. Variables keep their
  -- values when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    -- Deparsing a rule opens its table (ACCESS SHARE until this block is
    -- undone). Take both tables NOWAIT first, so that a table held ACCESS
    -- EXCLUSIVE by someone else fails this block at once (55P03, nothing
    -- applied) and the file never waits here holding a lock on the other one.
    lock table only public.serial_registry, public.inventory_items in access share mode nowait;
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('public.serial_registry');
    select md5(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
               || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                     from unnest(pol.polroles) x)
               || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
               || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'))
               || '/' || (select count(*) from pg_policy p2 where p2.polrelid = pol.polrelid)
      into v_item
      from pg_policy pol
     where pol.polrelid = to_regclass('public.inventory_items') and pol.polname = 'inventory_items_select';
    raise exception using errcode = 'XX558', message = 'undo';
  exception when sqlstate 'XX558' then
    null;
  end;
  if v_found is distinct from v_old then
    v_bad := v_bad || format(' public.serial_registry(policies) drifted (found md5 %s);',
                             coalesce(md5(v_found), 'none'));
  end if;
  if v_item is distinct from '16d84c5e4bec6b08650c39118bbe9fbc/4' then
    v_bad := v_bad || format(' public.inventory_items(select_rule) drifted (found %s);', coalesce(v_item, 'none'));
  end if;

  -- The trigger of serial_registry.
  select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
    into v_trig
    from pg_trigger t
   where t.tgrelid = to_regclass('public.serial_registry') and not t.tgisinternal;
  if v_trig is distinct from 'serial_registry_updated_at:O,trg_zz_record_serial_row_changed:O,trg_zz_record_serial_row_removed:O,trg_zz_record_serial_rows_added:O' then
    v_bad := v_bad || format(' triggers drifted (serial_registry: %s);', coalesce(v_trig, 'none'));
  end if;

  -- The privileges (this file changes none).
  select string_agg(r2.role || '='
                    || case when has_table_privilege(r2.role, 'public.serial_registry', 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.serial_registry', 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.serial_registry', 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.serial_registry', 'delete') then 't' else 'f' end,
                    ' ' order by r2.role)
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's123db_preflight:%', v_bad using errcode = '55000', hint = 's123db_preflight';
  end if;
end
$pre558$;

-- The preflight's second part: authenticated may call each helper (the rules
-- run as the writer). The block above has found every one of them.
do $pre558$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.has_org_role(uuid,text)',
    'public.user_can_access_warehouse(uuid,uuid,text)',
    'public.warehouse_in_org(uuid,uuid)',
    'public.rls_member_org_ids()',
    'public.rls_manager_org_ids()',
    'public.rls_inv_read_full_warehouse_ids()',
    'public.rls_inv_read_assigned_warehouse_ids()']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's123db_preflight:%', v_bad using errcode = '55000', hint = 's123db_preflight';
  end if;
end
$pre558$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * public.inventory_items: ACCESS SHARE (the parser opens it for the new
--     rules);
--   * public.serial_registry: ACCESS EXCLUSIVE (its rule statements);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock558$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.inventory_items in access share mode nowait;
      lock table only public.serial_registry in access exclusive mode nowait;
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
end $lock558$;

-- ═══ 2. The rules ══════════════════════════════════════════════════════════
-- The old read rule and the old rule for all commands are dropped, and the
-- four new rules created in their place, in this one transaction.
drop policy if exists serial_registry_select on public.serial_registry;
drop policy if exists serial_registry_write on public.serial_registry;

create policy serial_registry_select on public.serial_registry
  for select to authenticated
  using (
    serial_registry.organization_id in (select public.rls_member_org_ids())
    and ( serial_registry.organization_id in (select public.rls_manager_org_ids())
          or serial_registry.warehouse_id in (select public.rls_inv_read_full_warehouse_ids())
          or serial_registry.warehouse_id in (select public.rls_inv_read_assigned_warehouse_ids()) )
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
    )
  );

create policy serial_registry_insert on public.serial_registry
  for insert to authenticated
  with check (
    ( select public.has_org_role(serial_registry.organization_id, 'staff') )
    and ( select public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) )
    and ( ( select public.has_org_role(serial_registry.organization_id, 'manager') )
          or public.user_can_access_warehouse(auth.uid(), serial_registry.warehouse_id, 'write') )
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
        and ( ( select public.has_org_role(i.organization_id, 'manager') )
              or i.warehouse_id is null
              or public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write') )
    )
  );

create policy serial_registry_update on public.serial_registry
  for update to authenticated
  using (
    ( select public.has_org_role(serial_registry.organization_id, 'staff') )
    and ( ( select public.has_org_role(serial_registry.organization_id, 'manager') )
          or public.user_can_access_warehouse(auth.uid(), serial_registry.warehouse_id, 'write') )
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
        and ( ( select public.has_org_role(i.organization_id, 'manager') )
              or i.warehouse_id is null
              or public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write') )
    )
  )
  with check (
    ( select public.has_org_role(serial_registry.organization_id, 'staff') )
    and ( select public.warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) )
    and ( ( select public.has_org_role(serial_registry.organization_id, 'manager') )
          or public.user_can_access_warehouse(auth.uid(), serial_registry.warehouse_id, 'write') )
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
        and ( ( select public.has_org_role(i.organization_id, 'manager') )
              or i.warehouse_id is null
              or public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write') )
    )
  );

create policy serial_registry_delete on public.serial_registry
  for delete to authenticated
  using (
    ( select public.has_org_role(serial_registry.organization_id, 'staff') )
    and ( ( select public.has_org_role(serial_registry.organization_id, 'manager') )
          or public.user_can_access_warehouse(auth.uid(), serial_registry.warehouse_id, 'write') )
    and exists (
      select 1
      from public.inventory_items i
      where i.id = serial_registry.item_id
        and i.organization_id = serial_registry.organization_id
        and ( ( select public.has_org_role(i.organization_id, 'manager') )
              or i.warehouse_id is null
              or public.user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write') )
    )
  );

comment on policy serial_registry_select on public.serial_registry is
  'Serial numbers follow the item and the warehouse: a member of the organization who may read the row''s warehouse (manager rank and above read every warehouse) and may open the row''s item (read under the member''s own rules). The membership and warehouse terms are the per-statement sets the item read rule uses, so they are asked once per statement, not once per row. Written for SerialsService.list.';
comment on policy serial_registry_insert on public.serial_registry is
  'Serial numbers follow the item and the warehouse: staff rank or above, who may write to the row''s warehouse (manager rank and above write anywhere in the organization), for an item of the row''s own organization that the member may change. The permission items:update is asked by SerialsService, not here (managers post receipts without it).';
comment on policy serial_registry_update on public.serial_registry is
  'Serial numbers follow the item and the warehouse: the same terms for the existing row (USING) and the new row (WITH CHECK, which also asks the warehouse to be the organization''s own).';
comment on policy serial_registry_delete on public.serial_registry is
  'Serial numbers follow the item and the warehouse: the same terms as for changing a row. A receipt''s serial numbers are removed by reverse_receipt, which runs as a manager.';

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post558$
declare
  v_bad     text := '';
  v_found   text;
  v_item    text;
  v_trig    text;
  v_priv    text;
  r         record;
  v_new     constant text := $new$serial_registry_delete|d|true|authenticated|(( SELECT has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1
   FROM inventory_items i
  WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))|-
serial_registry_insert|a|true|authenticated|-|(( SELECT has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) AS warehouse_in_org) AND (( SELECT has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1
   FROM inventory_items i
  WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))
serial_registry_select|r|true|authenticated|((organization_id IN ( SELECT rls_member_org_ids() AS rls_member_org_ids)) AND ((organization_id IN ( SELECT rls_manager_org_ids() AS rls_manager_org_ids)) OR (warehouse_id IN ( SELECT rls_inv_read_full_warehouse_ids() AS rls_inv_read_full_warehouse_ids)) OR (warehouse_id IN ( SELECT rls_inv_read_assigned_warehouse_ids() AS rls_inv_read_assigned_warehouse_ids))) AND (EXISTS ( SELECT 1
   FROM inventory_items i
  WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id)))))|-
serial_registry_update|w|true|authenticated|(( SELECT has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND (( SELECT has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1
   FROM inventory_items i
  WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))|(( SELECT has_org_role(serial_registry.organization_id, 'staff'::text) AS has_org_role) AND ( SELECT warehouse_in_org(serial_registry.warehouse_id, serial_registry.organization_id) AS warehouse_in_org) AND (( SELECT has_org_role(serial_registry.organization_id, 'manager'::text) AS has_org_role) OR user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND (EXISTS ( SELECT 1
   FROM inventory_items i
  WHERE ((i.id = serial_registry.item_id) AND (i.organization_id = serial_registry.organization_id) AND (( SELECT has_org_role(i.organization_id, 'manager'::text) AS has_org_role) OR (i.warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), i.warehouse_id, 'write'::text))))))$new$;
  v_priv_want constant text :=
    'anon=tttt authenticated=tttt service_role=tttt';
begin
  -- The rules: the new text only.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('public.serial_registry');
    select md5(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
               || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                     from unnest(pol.polroles) x)
               || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
               || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'))
               || '/' || (select count(*) from pg_policy p2 where p2.polrelid = pol.polrelid)
      into v_item
      from pg_policy pol
     where pol.polrelid = to_regclass('public.inventory_items') and pol.polname = 'inventory_items_select';
    raise exception using errcode = 'XX558', message = 'undo';
  exception when sqlstate 'XX558' then
    null;
  end;
  if v_found is distinct from v_new then
    v_bad := v_bad || format(' public.serial_registry(policies) drifted (found md5 %s);',
                             coalesce(md5(v_found), 'none'));
  end if;
  if v_item is distinct from '16d84c5e4bec6b08650c39118bbe9fbc/4' then
    v_bad := v_bad || format(' public.inventory_items(select_rule) drifted (found %s);', coalesce(v_item, 'none'));
  end if;

  -- The comments.
  if (select count(*)
        from pg_policy pol
       where pol.polrelid = to_regclass('public.serial_registry')
         and obj_description(pol.oid, 'pg_policy') like 'Serial numbers follow the item and the warehouse:%') <> 4 then
    v_bad := v_bad || ' comments drifted;';
  end if;

  -- The helpers, unchanged.
  for r in
    select v.sig, v.want, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)', '10422b29a6e15acd003d4f11ed28e90c'),
        ('public.user_can_access_warehouse(uuid,uuid,text)', '6b0d95acda0562cdf5d87ab8c1afad44'),
        ('public.warehouse_in_org(uuid,uuid)', 'f2be5534bb6d64be28a9ee2dacc3d46d'),
        ('public.rls_member_org_ids()', '68860888450deeef2bbf628712c5b971'),
        ('public.rls_manager_org_ids()', '7414b7d514144687e01ec6b41cb407dd'),
        ('public.rls_inv_read_full_warehouse_ids()', '740c1d4753a3a67b8f8cae850c4c6a0e'),
        ('public.rls_inv_read_assigned_warehouse_ids()', 'b4f82ab8aa1d63be4da042966c205014')
      ) v(sig, want)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null
       or r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
       or r.proconfig is distinct from array['search_path=public'] then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
  end loop;

  -- The receipt functions, unchanged.
  for r in
    select v.sig, p.oid as poid, p.prosecdef
      from (values ('ledger.post_receipt_v2(uuid,uuid,jsonb,text,text,text)'),
                   ('ledger.reverse_receipt(uuid,text)')) v(sig)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null or r.prosecdef then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
  end loop;

  -- Row level security as before.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.serial_registry'), ('public.inventory_items')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The trigger, unchanged.
  select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
    into v_trig
    from pg_trigger t
   where t.tgrelid = to_regclass('public.serial_registry') and not t.tgisinternal;
  if v_trig is distinct from 'serial_registry_updated_at:O,trg_zz_record_serial_row_changed:O,trg_zz_record_serial_row_removed:O,trg_zz_record_serial_rows_added:O' then
    v_bad := v_bad || format(' triggers drifted (serial_registry: %s);', coalesce(v_trig, 'none'));
  end if;

  -- The privileges, unchanged.
  select string_agg(r2.role || '='
                    || case when has_table_privilege(r2.role, 'public.serial_registry', 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.serial_registry', 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.serial_registry', 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.serial_registry', 'delete') then 't' else 'f' end,
                    ' ' order by r2.role)
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's123db_postcheck:%', v_bad using errcode = '55000', hint = 's123db_postcheck';
  end if;
end
$post558$;

reset lock_timeout;
