-- 0574_size_count_and_shelf_scan_rules.sql
--
-- Write rules follow the app's checks: size counts and AI shelf scans. Seven
-- row level security rules are dropped and created again (on
-- size_count_sessions, size_count_events, size_count_training_samples and
-- cycle_count_ai_scans), each restated whole. No row of any table changes, and
-- no table, column, function, trigger or privilege is created, changed or
-- dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- Each write below asks the database for what the app asks before it
-- (SizeCountsService, CycleCountsService): the feature's module is on for the
-- organization, and the member holds stock:adjust there; for a count of a
-- warehouse, the member may write in that warehouse. The owner, and an
-- owner-level Act-as seat, hold every permission by role. Whoever holds a
-- permission or a module is read through rls_orgs_with_permission and
-- rls_orgs_with_module, which the planner answers once per statement. The
-- role each rule already asked for stays in front of the new terms, word for
-- word: nothing below opens a write to a role that cannot make it today.
--
--   size_count_sessions_insert  FOR INSERT TO authenticated
--     WITH CHECK  staff rank; stock:adjust; the instant_size_count module; the
--            warehouse is null, or is the organization's and the member may
--            write in it (user_can_access_warehouse with 'write': owner,
--            admin and manager in every warehouse of the organization, staff
--            in the ones they are assigned to, a viewer in none); the product
--            group is the organization's (the old term, kept).
--   size_count_sessions_update  FOR UPDATE TO authenticated
--     USING and WITH CHECK  staff rank; stock:adjust; the instant_size_count
--            module. The new row also keeps the old terms: the warehouse is
--            null or the organization's, the product group is the
--            organization's. No warehouse WRITE term on an update: the app
--            completes a count with no warehouse check (completeSession), so
--            such a term would refuse a person the app lets complete a count.
--   size_count_events_insert  FOR INSERT TO authenticated
--     WITH CHECK  staff rank; stock:adjust; the instant_size_count module;
--            counted_by is null or the member; the session is the
--            organization's and its warehouse is null, or the member may write
--            in it (as above).
--   size_count_training_samples_insert  FOR INSERT TO authenticated
--     WITH CHECK  staff rank; stock:adjust; the instant_size_count module;
--            captured_by is the member.
--   size_count_training_delete  FOR DELETE TO authenticated
--     USING  manager rank (as before) and the instant_size_count module.
--   cc_ai_scans_insert  FOR INSERT TO authenticated
--     WITH CHECK  every term as before (staff rank, created_by the member,
--            nothing confirmed, a count of the organization in progress that
--            the member is assigned to or manages, stock:adjust), and the
--            ai_shelf_scan module.
--   cc_ai_scans_update  FOR UPDATE TO authenticated
--     USING and WITH CHECK  every term as before (staff rank; the creator or a
--            manager; confirmed_by null or the member on the new row), and
--            stock:adjust and the ai_shelf_scan module.
-- Reads, the other rules of the four tables, every trigger and every table
-- privilege are as they were. Rows that already exist are not touched; a
-- change to one is judged by the new terms.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- Decided here: none is changed. The file holds no GRANT, no REVOKE and no
-- ALTER DEFAULT PRIVILEGES. A command without a rule is refused by row
-- security (the queued clean-up of table privileges is another file's).
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight, two blocks (catalog reads; then the EXECUTE check, which
--      reads no catalog table): refuse (55000, hint s11e_preflight, nothing
--      applied) unless the helpers the rules call are the bodies this file
--      was written against (md5 of prosrc), SECURITY DEFINER, owned by
--      postgres, with the search_path set; row level security is on and not
--      forced on the four tables and on cycle_counts (which a rule reads);
--      each table holds exactly the rules this file replaces or keeps (so a
--      second run stops here); the triggers and privileges of the four tables
--      are as expected; and admin, manager and staff are exactly the roles
--      that hold stock:adjust by default (the owner holds every permission by
--      role), so the change cannot leave a default role without it.
--   1. The lock prelude (LOCKS below).
--   2. The rules, then their comments.
--   3. Post-check (55000, hint s11e_postcheck): the four tables hold exactly
--      the new rules, the helpers, triggers and privileges are unchanged, and
--      the seven comments exist.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY, CREATE POLICY and COMMENT ON POLICY take ACCESS EXCLUSIVE on
-- public.size_count_sessions, public.size_count_events,
-- public.size_count_training_samples and public.cycle_count_ai_scans and,
-- through supautils (image 17.6.1.166), ACCESS EXCLUSIVE on every existing
-- table supautils.policy_grants lists for this role (auth, storage and
-- realtime tables, auth.users and auth.sessions among them), as 0514 and
-- later files measured. The rules read public.size_count_sessions (held
-- already) and public.cycle_counts; the parser opens the latter ACCESS SHARE
-- until the commit, so the prelude takes that lock too, NOWAIT. The preflight
-- deparses the rules inside a block that is always undone, whose first
-- statement takes ACCESS SHARE NOWAIT on the tables it opens, so it ends
-- holding no table lock. The prelude takes all the locks at once, NOWAIT,
-- retrying up to 40 times with a 50 to 150 ms pause that holds nothing, and no
-- later statement takes a new table lock: the file never waits while holding
-- one, so it cannot deadlock. From the prelude to the commit (ms), reads of
-- the locked tables, sign-ins, token refreshes and storage and realtime
-- requests wait for the hold. lock_timeout 900ms bounds anything unforeseen.
-- scripts/db-concurrency/0574_migration_lock_footprint.sh measures all of
-- this. The file holds no trigger statement.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s11e_preflight or s11e_postcheck: drift, or a second run; nothing
-- applied. 55P03: busy after 40 attempts, or the 900 ms cap; nothing applied,
-- run it again. Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number (written against the stack at 0572). The number
-- appears in no function body or pinned text: the test finds the recorded
-- statements by the migration's name.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre_s11e$
declare
  v_bad      text := '';
  v_found    jsonb := '{}'::jsonb;
  v_defaults text;
  v_trig     text;
  v_priv     text;
  r          record;
  -- The rules before this file, as the catalog deparses them (search_path
  -- 'public, extensions'): polname|polcmd|polpermissive|roles|using|check.
  v_sessions_old constant text := $q$size_count_sessions_insert|a|true|authenticated|-|(( SELECT has_org_role(size_count_sessions.organization_id, 'staff'::text) AS has_org_role) AND ((warehouse_id IS NULL) OR ( SELECT warehouse_in_org(size_count_sessions.warehouse_id, size_count_sessions.organization_id) AS warehouse_in_org)) AND ( SELECT product_group_in_org(size_count_sessions.product_group_id, size_count_sessions.organization_id) AS product_group_in_org))
size_count_sessions_select|r|true|authenticated|( SELECT is_org_member(size_count_sessions.organization_id) AS is_org_member)|-
size_count_sessions_update|w|true|authenticated|( SELECT has_org_role(size_count_sessions.organization_id, 'staff'::text) AS has_org_role)|(( SELECT has_org_role(size_count_sessions.organization_id, 'staff'::text) AS has_org_role) AND ((warehouse_id IS NULL) OR ( SELECT warehouse_in_org(size_count_sessions.warehouse_id, size_count_sessions.organization_id) AS warehouse_in_org)) AND ( SELECT product_group_in_org(size_count_sessions.product_group_id, size_count_sessions.organization_id) AS product_group_in_org))$q$;
  v_events_old   constant text := $q$size_count_events_insert|a|true|authenticated|-|(( SELECT has_org_role(size_count_events.organization_id, 'staff'::text) AS has_org_role) AND ((counted_by IS NULL) OR (counted_by = ( SELECT auth.uid() AS uid))) AND (EXISTS ( SELECT 1
   FROM size_count_sessions s
  WHERE ((s.id = size_count_events.session_id) AND (s.organization_id = size_count_events.organization_id)))))
size_count_events_select|r|true|authenticated|( SELECT is_org_member(size_count_events.organization_id) AS is_org_member)|-$q$;
  v_train_old    constant text := $q$size_count_training_delete|d|true|authenticated|( SELECT has_org_role(size_count_training_samples.organization_id, 'manager'::text) AS has_org_role)|-
size_count_training_insert|a|true|authenticated|-|(( SELECT has_org_role(size_count_training_samples.organization_id, 'staff'::text) AS has_org_role) AND (captured_by = ( SELECT auth.uid() AS uid)))
size_count_training_select|r|true|authenticated|( SELECT is_org_member(size_count_training_samples.organization_id) AS is_org_member)|-$q$;
  v_scans_old    constant text := $q$cc_ai_scans_insert|a|true|authenticated|-|(( SELECT has_org_role(cycle_count_ai_scans.organization_id, 'staff'::text) AS has_org_role) AND (created_by = ( SELECT auth.uid() AS uid)) AND (confirmed_at IS NULL) AND (confirmed_by IS NULL) AND (EXISTS ( SELECT 1
   FROM cycle_counts cc
  WHERE ((cc.id = cycle_count_ai_scans.cycle_count_id) AND (cc.organization_id = cycle_count_ai_scans.organization_id) AND (cc.status = 'in_progress'::text) AND ((cc.assigned_to = ( SELECT auth.uid() AS uid)) OR (cc.assigned_to IS NULL) OR ( SELECT has_org_role(cc.organization_id, 'manager'::text) AS has_org_role)) AND ( SELECT has_permission(cc.organization_id, 'stock:adjust'::text) AS has_permission)))))
cc_ai_scans_no_delete|d|true|authenticated|false|-
cc_ai_scans_select|r|true|authenticated|(((created_by = ( SELECT auth.uid() AS uid)) OR (organization_id IN ( SELECT rls_manager_org_ids() AS rls_manager_org_ids))) AND (EXISTS ( SELECT 1
   FROM cycle_counts cc
  WHERE ((cc.id = cycle_count_ai_scans.cycle_count_id) AND (cc.organization_id = cycle_count_ai_scans.organization_id)))))|-
cc_ai_scans_update|w|true|authenticated|(( SELECT has_org_role(cycle_count_ai_scans.organization_id, 'staff'::text) AS has_org_role) AND ((created_by = ( SELECT auth.uid() AS uid)) OR ( SELECT has_org_role(cycle_count_ai_scans.organization_id, 'manager'::text) AS has_org_role)))|(( SELECT has_org_role(cycle_count_ai_scans.organization_id, 'staff'::text) AS has_org_role) AND ((created_by = ( SELECT auth.uid() AS uid)) OR ( SELECT has_org_role(cycle_count_ai_scans.organization_id, 'manager'::text) AS has_org_role)) AND ((confirmed_by IS NULL) OR (confirmed_by = ( SELECT auth.uid() AS uid))))$q$;
  -- Select, insert, update and delete of anon, authenticated and service_role
  -- on the four tables, as the catalog reports them.
  v_priv_want constant text :=
    'anon.cycle_count_ai_scans=tfff authenticated.cycle_count_ai_scans=ttft service_role.cycle_count_ai_scans=tttt '
    'anon.size_count_events=tttt authenticated.size_count_events=tttt service_role.size_count_events=tttt '
    'anon.size_count_sessions=tttt authenticated.size_count_sessions=tttt service_role.size_count_sessions=tttt '
    'anon.size_count_training_samples=tttt authenticated.size_count_training_samples=tttt service_role.size_count_training_samples=tttt';
begin
  -- The helpers the rules call: the bodies this file was written against,
  -- definer, owned by postgres, the search_path they were written with. That
  -- authenticated may call them is checked in the next block, which reads no
  -- catalog table.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',                 '10422b29a6e15acd003d4f11ed28e90c', '{search_path=public}'),
        ('public.has_permission(uuid,text)',               'cc0accdad7e2fdf4f88aa82aa887e85f', '{search_path=public}'),
        ('public.is_org_member(uuid)',                     '76492a6556e9f6a7c33d942aa9726f9f', '{search_path=public}'),
        ('public.module_enabled(uuid,text)',               'df3260cbcd15f986798e5377d1e95dce', '{"search_path=public, pg_temp"}'),
        ('public.warehouse_in_org(uuid,uuid)',             'f2be5534bb6d64be28a9ee2dacc3d46d', '{search_path=public}'),
        ('public.product_group_in_org(uuid,uuid)',         '50312ed897995c458d09bc8ca08888e3', '{search_path=public}'),
        ('public.user_can_access_warehouse(uuid,uuid,text)', '6b0d95acda0562cdf5d87ab8c1afad44', '{search_path=public}'),
        ('public.rls_orgs_with_permission(text)',          'c346a5c3447b75be554030c0e505a497', '{"search_path=\"\""}'),
        ('public.rls_orgs_with_module(text)',              'ffe58d14e55e62bf5c8e98e67b1d3659', '{"search_path=\"\""}')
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

  -- Row level security is on and not forced on the four tables, and on
  -- cycle_counts, which the scan rules read.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.size_count_sessions'), ('public.size_count_events'),
                   ('public.size_count_training_samples'), ('public.cycle_count_ai_scans'),
                   ('public.cycle_counts')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The rules of the four tables, deparsed in a block that is always undone,
  -- with search_path pinned inside it, so the text does not depend on the
  -- session's search_path and nothing the block locks outlives it. The same
  -- block reads the roles that hold stock:adjust by default. Variables keep
  -- their values when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    -- Deparsing a rule opens its table (ACCESS SHARE until this block is
    -- undone). Take the tables NOWAIT first, so that a table held ACCESS
    -- EXCLUSIVE by someone else fails this block at once (55P03, nothing
    -- applied) and the file never waits here holding a lock on another one.
    lock table only public.size_count_sessions, public.size_count_events,
                    public.size_count_training_samples, public.cycle_count_ai_scans, public.cycle_counts
      in access share mode nowait;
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
       where pol.polrelid in (to_regclass('public.size_count_sessions'), to_regclass('public.size_count_events'),
                              to_regclass('public.size_count_training_samples'), to_regclass('public.cycle_count_ai_scans'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    select string_agg(d.permission || '=' || d.roles, ' ' order by d.permission collate "C")
      into v_defaults
      from (select permission, string_agg(role, ',' order by role collate "C") as roles
              from public.role_default_permissions
             where permission = 'stock:adjust'
             group by permission) d;
    raise exception using errcode = 'XS11E', message = 'undo';
  exception when sqlstate 'XS11E' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('size_count_sessions', v_sessions_old), ('size_count_events', v_events_old),
                   ('size_count_training_samples', v_train_old), ('cycle_count_ai_scans', v_scans_old)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' %s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;

  -- The lock-out guard: admin, manager and staff hold stock:adjust by default,
  -- and the owner has no default row of its own (it holds every permission by
  -- role). The rules ask this permission, so a different set would change who
  -- keeps the writes.
  if v_defaults is distinct from 'stock:adjust=admin,manager,staff' then
    v_bad := v_bad || format(' role_default_permissions drifted (stock:adjust defaults %s);',
                             coalesce(v_defaults, 'none'));
  end if;

  -- The triggers of the four tables.
  for r in
    select v.tbl, v.want, (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                             from pg_trigger t
                            where t.tgrelid = to_regclass(v.tbl) and not t.tgisinternal) as got
      from (values
        ('public.size_count_sessions', 'tg_size_count_sessions_updated_at:O'),
        ('public.size_count_events', null),
        ('public.size_count_training_samples', 'zzz_deleted_users_ins:O,zzz_deleted_users_upd:O'),
        ('public.cycle_count_ai_scans', 'zzz_deleted_users_ins:O,zzz_deleted_users_upd:O')
      ) v(tbl, want)
  loop
    if r.got is distinct from r.want then
      v_trig := coalesce(v_trig, '') || format(' %s: %s;', r.tbl, coalesce(r.got, 'none'));
    end if;
  end loop;
  if v_trig is not null then
    v_bad := v_bad || ' triggers drifted (' || v_trig || ');';
  end if;

  -- The privileges (this file changes none).
  select string_agg(r2.role || '.' || c.t || '='
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                    ' ' order by c.t collate "C", r2.role collate "C")
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('size_count_sessions'), ('size_count_events'), ('size_count_training_samples'),
                 ('cycle_count_ai_scans')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's11e_preflight:%', v_bad using errcode = '55000', hint = 's11e_preflight';
  end if;
end
$pre_s11e$;

-- The preflight's second part: authenticated may call each helper (the rules
-- run as the writer). The block above has found every one of them.
do $pre_s11e$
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
    'public.product_group_in_org(uuid,uuid)',
    'public.user_can_access_warehouse(uuid,uuid,text)',
    'public.rls_orgs_with_permission(text)',
    'public.rls_orgs_with_module(text)']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's11e_preflight:%', v_bad using errcode = '55000', hint = 's11e_preflight';
  end if;
end
$pre_s11e$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * public.cycle_counts: ACCESS SHARE (the parser opens it for the scan
--     rules);
--   * the four tables: ACCESS EXCLUSIVE (their rule statements);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock_s11e$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.cycle_counts in access share mode nowait;
      lock table only public.size_count_sessions, public.size_count_events,
                      public.size_count_training_samples, public.cycle_count_ai_scans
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
end $lock_s11e$;

-- ═══ 2a. size_count_sessions ════════════════════════════════════════════════
drop policy if exists size_count_sessions_insert on public.size_count_sessions;
create policy size_count_sessions_insert on public.size_count_sessions
  for insert to authenticated
  with check (
    ( select public.has_org_role(size_count_sessions.organization_id, 'staff') )
    and size_count_sessions.organization_id in (select public.rls_orgs_with_permission('stock:adjust'))
    and size_count_sessions.organization_id in (select public.rls_orgs_with_module('instant_size_count'))
    and (
      size_count_sessions.warehouse_id is null
      or (
        ( select public.warehouse_in_org(size_count_sessions.warehouse_id, size_count_sessions.organization_id) )
        and public.user_can_access_warehouse(( select auth.uid() ), size_count_sessions.warehouse_id, 'write')
      )
    )
    and ( select public.product_group_in_org(size_count_sessions.product_group_id, size_count_sessions.organization_id) )
  );

drop policy if exists size_count_sessions_update on public.size_count_sessions;
create policy size_count_sessions_update on public.size_count_sessions
  for update to authenticated
  using (
    ( select public.has_org_role(size_count_sessions.organization_id, 'staff') )
    and size_count_sessions.organization_id in (select public.rls_orgs_with_permission('stock:adjust'))
    and size_count_sessions.organization_id in (select public.rls_orgs_with_module('instant_size_count'))
  )
  with check (
    ( select public.has_org_role(size_count_sessions.organization_id, 'staff') )
    and size_count_sessions.organization_id in (select public.rls_orgs_with_permission('stock:adjust'))
    and size_count_sessions.organization_id in (select public.rls_orgs_with_module('instant_size_count'))
    and (
      size_count_sessions.warehouse_id is null
      or ( select public.warehouse_in_org(size_count_sessions.warehouse_id, size_count_sessions.organization_id) )
    )
    and ( select public.product_group_in_org(size_count_sessions.product_group_id, size_count_sessions.organization_id) )
  );

-- ═══ 2b. size_count_events ══════════════════════════════════════════════════
drop policy if exists size_count_events_insert on public.size_count_events;
create policy size_count_events_insert on public.size_count_events
  for insert to authenticated
  with check (
    ( select public.has_org_role(size_count_events.organization_id, 'staff') )
    and size_count_events.organization_id in (select public.rls_orgs_with_permission('stock:adjust'))
    and size_count_events.organization_id in (select public.rls_orgs_with_module('instant_size_count'))
    and (
      size_count_events.counted_by is null
      or size_count_events.counted_by = ( select auth.uid() )
    )
    and exists (
      select 1
      from public.size_count_sessions s
      where s.id = size_count_events.session_id
        and s.organization_id = size_count_events.organization_id
        and (
          s.warehouse_id is null
          or public.user_can_access_warehouse(( select auth.uid() ), s.warehouse_id, 'write')
        )
    )
  );

-- ═══ 2c. size_count_training_samples ════════════════════════════════════════
drop policy if exists size_count_training_insert on public.size_count_training_samples;
create policy size_count_training_insert on public.size_count_training_samples
  for insert to authenticated
  with check (
    ( select public.has_org_role(size_count_training_samples.organization_id, 'staff') )
    and size_count_training_samples.organization_id in (select public.rls_orgs_with_permission('stock:adjust'))
    and size_count_training_samples.organization_id in (select public.rls_orgs_with_module('instant_size_count'))
    and size_count_training_samples.captured_by = ( select auth.uid() )
  );

drop policy if exists size_count_training_delete on public.size_count_training_samples;
create policy size_count_training_delete on public.size_count_training_samples
  for delete to authenticated
  using (
    ( select public.has_org_role(size_count_training_samples.organization_id, 'manager') )
    and size_count_training_samples.organization_id in (select public.rls_orgs_with_module('instant_size_count'))
  );

-- ═══ 2d. cycle_count_ai_scans ═══════════════════════════════════════════════
drop policy if exists cc_ai_scans_insert on public.cycle_count_ai_scans;
create policy cc_ai_scans_insert on public.cycle_count_ai_scans
  for insert to authenticated
  with check (
    ( select public.has_org_role(cycle_count_ai_scans.organization_id, 'staff') )
    and cycle_count_ai_scans.created_by = ( select auth.uid() )
    and cycle_count_ai_scans.confirmed_at is null
    and cycle_count_ai_scans.confirmed_by is null
    and exists (
      select 1
      from public.cycle_counts cc
      where cc.id = cycle_count_ai_scans.cycle_count_id
        and cc.organization_id = cycle_count_ai_scans.organization_id
        and cc.status = 'in_progress'
        and (
          cc.assigned_to = ( select auth.uid() )
          or cc.assigned_to is null
          or ( select public.has_org_role(cc.organization_id, 'manager') )
        )
        and ( select public.has_permission(cc.organization_id, 'stock:adjust') )
    )
    and cycle_count_ai_scans.organization_id in (select public.rls_orgs_with_module('ai_shelf_scan'))
  );

drop policy if exists cc_ai_scans_update on public.cycle_count_ai_scans;
create policy cc_ai_scans_update on public.cycle_count_ai_scans
  for update to authenticated
  using (
    ( select public.has_org_role(cycle_count_ai_scans.organization_id, 'staff') )
    and (
      cycle_count_ai_scans.created_by = ( select auth.uid() )
      or ( select public.has_org_role(cycle_count_ai_scans.organization_id, 'manager') )
    )
    and cycle_count_ai_scans.organization_id in (select public.rls_orgs_with_permission('stock:adjust'))
    and cycle_count_ai_scans.organization_id in (select public.rls_orgs_with_module('ai_shelf_scan'))
  )
  with check (
    ( select public.has_org_role(cycle_count_ai_scans.organization_id, 'staff') )
    and (
      cycle_count_ai_scans.created_by = ( select auth.uid() )
      or ( select public.has_org_role(cycle_count_ai_scans.organization_id, 'manager') )
    )
    and (
      cycle_count_ai_scans.confirmed_by is null
      or cycle_count_ai_scans.confirmed_by = ( select auth.uid() )
    )
    and cycle_count_ai_scans.organization_id in (select public.rls_orgs_with_permission('stock:adjust'))
    and cycle_count_ai_scans.organization_id in (select public.rls_orgs_with_module('ai_shelf_scan'))
  );

-- ═══ 2e. Comments ═══════════════════════════════════════════════════════════
comment on policy size_count_sessions_insert on public.size_count_sessions is
  'S11-E: a staff member who holds stock:adjust starts a size count while instant_size_count is on; the warehouse named is null, or the organization''s and one the member may write in; the product group is the organization''s.';
comment on policy size_count_sessions_update on public.size_count_sessions is
  'S11-E: a staff member who holds stock:adjust changes a size count while instant_size_count is on; the changed row names a warehouse and a product group of the organization.';
comment on policy size_count_events_insert on public.size_count_events is
  'S11-E: a staff member who holds stock:adjust records a count event while instant_size_count is on, as themselves, on a session of the organization whose warehouse is null or one the member may write in.';
comment on policy size_count_training_insert on public.size_count_training_samples is
  'S11-E: a staff member who holds stock:adjust records a training sample as themselves while instant_size_count is on.';
comment on policy size_count_training_delete on public.size_count_training_samples is
  'S11-E: a manager removes a training sample while instant_size_count is on.';
comment on policy cc_ai_scans_insert on public.cycle_count_ai_scans is
  'S11-E: the scan''s creator, who holds stock:adjust, records a shelf scan of a count in progress while ai_shelf_scan is on (the former terms are kept).';
comment on policy cc_ai_scans_update on public.cycle_count_ai_scans is
  'S11-E: the scan''s creator or a manager, who holds stock:adjust, changes a shelf scan while ai_shelf_scan is on (the former terms are kept).';

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_s11e$
declare
  v_bad      text := '';
  v_found    jsonb := '{}'::jsonb;
  v_priv     text;
  v_trig     text;
  r          record;
  v_sessions_new constant text := $q$size_count_sessions_insert|a|true|authenticated|-|(( SELECT has_org_role(size_count_sessions.organization_id, 'staff'::text) AS has_org_role) AND (organization_id IN ( SELECT rls_orgs_with_permission('stock:adjust'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('instant_size_count'::text) AS rls_orgs_with_module)) AND ((warehouse_id IS NULL) OR (( SELECT warehouse_in_org(size_count_sessions.warehouse_id, size_count_sessions.organization_id) AS warehouse_in_org) AND user_can_access_warehouse(( SELECT auth.uid() AS uid), warehouse_id, 'write'::text))) AND ( SELECT product_group_in_org(size_count_sessions.product_group_id, size_count_sessions.organization_id) AS product_group_in_org))
size_count_sessions_select|r|true|authenticated|( SELECT is_org_member(size_count_sessions.organization_id) AS is_org_member)|-
size_count_sessions_update|w|true|authenticated|(( SELECT has_org_role(size_count_sessions.organization_id, 'staff'::text) AS has_org_role) AND (organization_id IN ( SELECT rls_orgs_with_permission('stock:adjust'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('instant_size_count'::text) AS rls_orgs_with_module)))|(( SELECT has_org_role(size_count_sessions.organization_id, 'staff'::text) AS has_org_role) AND (organization_id IN ( SELECT rls_orgs_with_permission('stock:adjust'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('instant_size_count'::text) AS rls_orgs_with_module)) AND ((warehouse_id IS NULL) OR ( SELECT warehouse_in_org(size_count_sessions.warehouse_id, size_count_sessions.organization_id) AS warehouse_in_org)) AND ( SELECT product_group_in_org(size_count_sessions.product_group_id, size_count_sessions.organization_id) AS product_group_in_org))$q$;
  v_events_new   constant text := $q$size_count_events_insert|a|true|authenticated|-|(( SELECT has_org_role(size_count_events.organization_id, 'staff'::text) AS has_org_role) AND (organization_id IN ( SELECT rls_orgs_with_permission('stock:adjust'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('instant_size_count'::text) AS rls_orgs_with_module)) AND ((counted_by IS NULL) OR (counted_by = ( SELECT auth.uid() AS uid))) AND (EXISTS ( SELECT 1
   FROM size_count_sessions s
  WHERE ((s.id = size_count_events.session_id) AND (s.organization_id = size_count_events.organization_id) AND ((s.warehouse_id IS NULL) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), s.warehouse_id, 'write'::text))))))
size_count_events_select|r|true|authenticated|( SELECT is_org_member(size_count_events.organization_id) AS is_org_member)|-$q$;
  v_train_new    constant text := $q$size_count_training_delete|d|true|authenticated|(( SELECT has_org_role(size_count_training_samples.organization_id, 'manager'::text) AS has_org_role) AND (organization_id IN ( SELECT rls_orgs_with_module('instant_size_count'::text) AS rls_orgs_with_module)))|-
size_count_training_insert|a|true|authenticated|-|(( SELECT has_org_role(size_count_training_samples.organization_id, 'staff'::text) AS has_org_role) AND (organization_id IN ( SELECT rls_orgs_with_permission('stock:adjust'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('instant_size_count'::text) AS rls_orgs_with_module)) AND (captured_by = ( SELECT auth.uid() AS uid)))
size_count_training_select|r|true|authenticated|( SELECT is_org_member(size_count_training_samples.organization_id) AS is_org_member)|-$q$;
  v_scans_new    constant text := $q$cc_ai_scans_insert|a|true|authenticated|-|(( SELECT has_org_role(cycle_count_ai_scans.organization_id, 'staff'::text) AS has_org_role) AND (created_by = ( SELECT auth.uid() AS uid)) AND (confirmed_at IS NULL) AND (confirmed_by IS NULL) AND (EXISTS ( SELECT 1
   FROM cycle_counts cc
  WHERE ((cc.id = cycle_count_ai_scans.cycle_count_id) AND (cc.organization_id = cycle_count_ai_scans.organization_id) AND (cc.status = 'in_progress'::text) AND ((cc.assigned_to = ( SELECT auth.uid() AS uid)) OR (cc.assigned_to IS NULL) OR ( SELECT has_org_role(cc.organization_id, 'manager'::text) AS has_org_role)) AND ( SELECT has_permission(cc.organization_id, 'stock:adjust'::text) AS has_permission)))) AND (organization_id IN ( SELECT rls_orgs_with_module('ai_shelf_scan'::text) AS rls_orgs_with_module)))
cc_ai_scans_no_delete|d|true|authenticated|false|-
cc_ai_scans_select|r|true|authenticated|(((created_by = ( SELECT auth.uid() AS uid)) OR (organization_id IN ( SELECT rls_manager_org_ids() AS rls_manager_org_ids))) AND (EXISTS ( SELECT 1
   FROM cycle_counts cc
  WHERE ((cc.id = cycle_count_ai_scans.cycle_count_id) AND (cc.organization_id = cycle_count_ai_scans.organization_id)))))|-
cc_ai_scans_update|w|true|authenticated|(( SELECT has_org_role(cycle_count_ai_scans.organization_id, 'staff'::text) AS has_org_role) AND ((created_by = ( SELECT auth.uid() AS uid)) OR ( SELECT has_org_role(cycle_count_ai_scans.organization_id, 'manager'::text) AS has_org_role)) AND (organization_id IN ( SELECT rls_orgs_with_permission('stock:adjust'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('ai_shelf_scan'::text) AS rls_orgs_with_module)))|(( SELECT has_org_role(cycle_count_ai_scans.organization_id, 'staff'::text) AS has_org_role) AND ((created_by = ( SELECT auth.uid() AS uid)) OR ( SELECT has_org_role(cycle_count_ai_scans.organization_id, 'manager'::text) AS has_org_role)) AND ((confirmed_by IS NULL) OR (confirmed_by = ( SELECT auth.uid() AS uid))) AND (organization_id IN ( SELECT rls_orgs_with_permission('stock:adjust'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('ai_shelf_scan'::text) AS rls_orgs_with_module)))$q$;
  v_priv_want constant text :=
    'anon.cycle_count_ai_scans=tfff authenticated.cycle_count_ai_scans=ttft service_role.cycle_count_ai_scans=tttt '
    'anon.size_count_events=tttt authenticated.size_count_events=tttt service_role.size_count_events=tttt '
    'anon.size_count_sessions=tttt authenticated.size_count_sessions=tttt service_role.size_count_sessions=tttt '
    'anon.size_count_training_samples=tttt authenticated.size_count_training_samples=tttt service_role.size_count_training_samples=tttt';
begin
  -- The rules: the new text only.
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
       where pol.polrelid in (to_regclass('public.size_count_sessions'), to_regclass('public.size_count_events'),
                              to_regclass('public.size_count_training_samples'), to_regclass('public.cycle_count_ai_scans'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    raise exception using errcode = 'XS11E', message = 'undo';
  exception when sqlstate 'XS11E' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('size_count_sessions', v_sessions_new), ('size_count_events', v_events_new),
                   ('size_count_training_samples', v_train_new), ('cycle_count_ai_scans', v_scans_new)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' %s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;

  -- The comments.
  if (select count(*)
        from pg_policy pol
       where pol.polrelid in (to_regclass('public.size_count_sessions'), to_regclass('public.size_count_events'),
                              to_regclass('public.size_count_training_samples'), to_regclass('public.cycle_count_ai_scans'))
         and obj_description(pol.oid, 'pg_policy') like 'S11-E:%') <> 7 then
    v_bad := v_bad || ' comments drifted;';
  end if;

  -- The helpers, unchanged.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',                 '10422b29a6e15acd003d4f11ed28e90c', '{search_path=public}'),
        ('public.has_permission(uuid,text)',               'cc0accdad7e2fdf4f88aa82aa887e85f', '{search_path=public}'),
        ('public.is_org_member(uuid)',                     '76492a6556e9f6a7c33d942aa9726f9f', '{search_path=public}'),
        ('public.module_enabled(uuid,text)',               'df3260cbcd15f986798e5377d1e95dce', '{"search_path=public, pg_temp"}'),
        ('public.warehouse_in_org(uuid,uuid)',             'f2be5534bb6d64be28a9ee2dacc3d46d', '{search_path=public}'),
        ('public.product_group_in_org(uuid,uuid)',         '50312ed897995c458d09bc8ca08888e3', '{search_path=public}'),
        ('public.user_can_access_warehouse(uuid,uuid,text)', '6b0d95acda0562cdf5d87ab8c1afad44', '{search_path=public}'),
        ('public.rls_orgs_with_permission(text)',          'c346a5c3447b75be554030c0e505a497', '{"search_path=\"\""}'),
        ('public.rls_orgs_with_module(text)',              'ffe58d14e55e62bf5c8e98e67b1d3659', '{"search_path=\"\""}')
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
      from (values ('public.size_count_sessions'), ('public.size_count_events'),
                   ('public.size_count_training_samples'), ('public.cycle_count_ai_scans'),
                   ('public.cycle_counts')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The triggers, as before.
  for r in
    select v.tbl, v.want, (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                             from pg_trigger t
                            where t.tgrelid = to_regclass(v.tbl) and not t.tgisinternal) as got
      from (values
        ('public.size_count_sessions', 'tg_size_count_sessions_updated_at:O'),
        ('public.size_count_events', null),
        ('public.size_count_training_samples', 'zzz_deleted_users_ins:O,zzz_deleted_users_upd:O'),
        ('public.cycle_count_ai_scans', 'zzz_deleted_users_ins:O,zzz_deleted_users_upd:O')
      ) v(tbl, want)
  loop
    if r.got is distinct from r.want then
      v_trig := coalesce(v_trig, '') || format(' %s: %s;', r.tbl, coalesce(r.got, 'none'));
    end if;
  end loop;
  if v_trig is not null then
    v_bad := v_bad || ' triggers drifted (' || v_trig || ');';
  end if;

  -- The privileges, as before.
  select string_agg(r2.role || '.' || c.t || '='
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                    ' ' order by c.t collate "C", r2.role collate "C")
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('size_count_sessions'), ('size_count_events'), ('size_count_training_samples'),
                 ('cycle_count_ai_scans')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's11e_postcheck:%', v_bad using errcode = '55000', hint = 's11e_postcheck';
  end if;
end
$post_s11e$;

reset lock_timeout;
