-- 0589_inventory_items_need_the_authenticator_code.sql
--
-- A session that still owes its authenticator code reads and writes none of
-- the stock rows. One row level security rule named aal2_gate is created on each
-- of public.inventory_items. No row of any table changes, and no table, column,
-- function, trigger or privilege is created, changed or dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- The rule is RESTRICTIVE (it is combined with every rule the table already
-- carries by AND, and grants nothing by itself), FOR ALL commands, TO
-- authenticated, and asks gate.session_meets_mfa() in both clauses: true when
-- the request carries no account, when the token's aal claim is aal2, or when
-- the account has no verified factor. So a session that owes its code (an
-- account with a verified factor and no second-level claim) selects no row,
-- inserts none, updates none and deletes none; every other session (at the
-- second level, an account with no verified factor or only an unverified one,
-- a request with no account) passes the rule unchanged. There is no exception
-- for any row. The rules already on the table are not touched. The helper's
-- call is wrapped in a sub-select so it is evaluated once per statement.
--
-- Rules written inside other tables' policies, SECURITY INVOKER functions,
-- trigger functions and views of the caller's own right read this table under
-- the caller's own row visibility, so they follow the new rule: a session that
-- owes its code finds no row there. SECURITY DEFINER functions run as the
-- tables' owner, which row level security does not apply to; a service role
-- write, a cron job and a trigger fired by either carry no account and pass.
-- Live changes (Realtime postgres_changes) are decided per subscriber under the
-- same rule: a subscriber that owes its code receives no insert or update
-- event; a delete event carrying only the primary key still arrives.
--
-- ── WHAT A DEPLOYER MUST NOT DO AFTERWARDS ────────────────────────────────
-- Never drop the rule, and never restate it without the helper's call in both
-- clauses, while the sign-in step of the apps relies on it. Never create a
-- permissive rule that is meant to let a session that owes its code through:
-- a restrictive rule cannot be widened by one. The prepared revert (outside
-- this folder, in the release kit) drops the rule, with the same lock prelude.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- Decided here: none is changed. The file holds no GRANT, no REVOKE and no
-- ALTER DEFAULT PRIVILEGES. Execution of gate.session_meets_mfa() by
-- authenticated, and USAGE on schema gate, are the grants of the helper's own
-- migration that the rule relies on (a request of any signed-in session
-- reading this table would otherwise fail); the preflight and the post-check read the
-- helper's ACL.
--
-- ── EXISTING ROWS ─────────────────────────────────────────────────────────
-- Not read, written or removed.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. set lock_timeout = 900ms.
--   1. Preflight (55000, hint inventory_items_gate_preflight; reads catalogs only, the
--      deparse in an always-undone sub-block): each table is a plain table
--      with row level security on and not forced, owned by postgres; it
--      carries exactly the rules it carries today (as the catalog deparses
--      them, the roles of a rule sorted by name) and no rule named aal2_gate*
--      and no restrictive rule, so a second run stops here; the helper and the
--      readiness function are the bodies 0571 made (md5, SECURITY DEFINER,
--      volatility, owner, search_path), authenticated may call the helper (its
--      ACL is read) and holds USAGE on schema gate; and gate.factor_read_state()
--      answers ok (called inside a sub-block that is always undone, so its
--      read lock is released before the prelude starts).
--   2. The lock prelude (LOCKS below).
--   3. The rule.
--   4. Post-check (55000, hint inventory_items_gate_postcheck): each table's rules
--      are exactly the old ones and the new one, as the catalog deparses them;
--      row level security and the helper's grants are as before; and
--      gate.factor_read_state() still answers ok.
--   5. reset lock_timeout.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE POLICY takes ACCESS EXCLUSIVE on the table it is made on, and under
-- supautils the running role also takes ACCESS EXCLUSIVE on every table
-- supautils.policy_grants lists for it (auth, storage and realtime tables:
-- auth.users, auth.sessions and auth.mfa_factors among them). This table is read by
-- almost every request of the apps. A file that took one of those tables and
-- then waited for another would make every reader of the first queue behind
-- it for the whole wait, so the prelude takes every lock first, NOWAIT, up to
-- 40 tries 50 to 150 ms apart, each try in a subtransaction that is undone when
-- a table is busy, so nothing is held between tries. After the 40th busy try
-- the 55P03 is raised as it is and nothing is applied. The preflight reads
-- catalogs only, in blocks it always undoes; its one table read,
-- gate.factor_read_state() (a read of auth.mfa_factors, an ACCESS SHARE lock),
-- runs BEFORE the prelude inside a subtransaction that is undone, which
-- releases that lock, so the file holds no table lock when the prelude starts
-- and the read waits at most the 900 ms bound. In the post-check the same call
-- runs after the prelude, when this transaction already holds
-- auth.mfa_factors (it is in supautils.policy_grants for the running role) and
-- so cannot wait on itself or anyone. No statement after the prelude takes a
-- new table lock. The hold, from the prelude to the commit, is measured by the
-- footprint script of this file (scripts/db-concurrency).
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint inventory_items_gate_preflight: drift, or a second run; nothing
--   applied.
-- 55000 hint inventory_items_gate_postcheck: the file did not leave the
--   intended state; nothing applied.
-- 55P03: a table stayed busy (or the 900 ms cap); run it again.
-- Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After the helper's migration (0571) and every lower number.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Plain statements only (no dynamic SQL beside a catalog read).
do $pre_inventory_items_gate_a$
declare
  v_bad   text := '';
  v_found text;
  v_n     integer;
  r       record;
  t       record;
begin
  for t in
    select * from (values
    ('public.inventory_items',
    'inventory_items_delete|d|true|authenticated|(( SELECT has_org_role(inventory_items.organization_id, ''admin''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:delete''::text) AS has_permission))|-'
    || E'\n' ||
    'inventory_items_insert|a|true|authenticated|-|((( SELECT has_org_role(inventory_items.organization_id, ''staff''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:create''::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, ''write''::text)) AND ( SELECT location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR user_can_access_inventory(auth.uid(), warehouse_id, charter_id, ''write''::text)))'
    || E'\n' ||
    'inventory_items_select|r|true|authenticated|(((warehouse_id IN ( SELECT rls_inv_read_full_warehouse_ids() AS rls_inv_read_full_warehouse_ids)) OR ((charter_id IS NULL) AND (warehouse_id IN ( SELECT rls_inv_read_assigned_warehouse_ids() AS rls_inv_read_assigned_warehouse_ids))) OR ((warehouse_id, charter_id) IN ( SELECT rls_inv_read_warehouse_charter_ids.warehouse_id,
    rls_inv_read_warehouse_charter_ids.charter_id
   FROM rls_inv_read_warehouse_charter_ids() rls_inv_read_warehouse_charter_ids(warehouse_id, charter_id)))) AND ((organization_id IN ( SELECT rls_cat_unrestricted_org_ids() AS rls_cat_unrestricted_org_ids)) OR ((organization_id, category_id) IN ( SELECT rls_cat_allowed_category_ids.organization_id,
    rls_cat_allowed_category_ids.category_id
   FROM rls_cat_allowed_category_ids() rls_cat_allowed_category_ids(organization_id, category_id)))))|-'
    || E'\n' ||
    'inventory_items_update|w|true|authenticated|((( SELECT has_org_role(inventory_items.organization_id, ''staff''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:update''::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, ''write''::text)))|((( SELECT has_org_role(inventory_items.organization_id, ''staff''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:update''::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, ''write''::text)) AND ( SELECT location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR user_can_access_inventory(auth.uid(), warehouse_id, charter_id, ''write''::text)))')
    ) as v(name, want)
  loop
    -- The table: present, a plain table, row level security on and not forced, owned by postgres.
    select c.relkind::text as kind, c.relrowsecurity as rls, c.relforcerowsecurity as forced,
           pg_get_userbyid(c.relowner) as owner
      into r
      from pg_class c
     where c.oid = to_regclass(t.name);
    if not found then
      v_bad := v_bad || format(' %s missing;', t.name);
    elsif r.kind <> 'r' or not r.rls or r.forced or r.owner <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (kind %s, rls %s, forced %s, owner %s);',
                               t.name, r.kind, r.rls, r.forced, r.owner);
    else
      -- A rule of the new family or any restrictive rule exists already (a second run, or another file).
      select count(*) into v_n
        from pg_policy pol
       where pol.polrelid = to_regclass(t.name)
         and (pol.polname like 'aal2\_gate%' or not pol.polpermissive);
      if v_n <> 0 then
        v_bad := v_bad || format(' %s has %s session or restrictive rule(s) already;', t.name, v_n);
      end if;
      -- The rules of the table are exactly the ones it carries today. The text is
      -- deparsed in a block that is always undone, with search_path pinned inside
      -- it, so it does not depend on the session's search_path. The variable keeps
      -- its value when the block is undone.
      begin
        perform set_config('search_path', 'public, extensions', true);
        select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                          || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                from unnest(pol.polroles) x)
                          || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                          || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
          into v_found
          from pg_policy pol
         where pol.polrelid = to_regclass(t.name);
        raise exception using errcode = 'XXS6F', message = 'undo';
      exception when sqlstate 'XXS6F' then
        null;
      end;
      if v_found is distinct from t.want then
        v_bad := v_bad || format(' %s(policies) drifted (found md5 %s);', t.name, coalesce(md5(v_found), 'none'));
      end if;
    end if;
  end loop;

  -- The helper every new rule calls and the readiness function: the bodies 0571
  -- made (md5(prosrc), two halves each) and their posture.
  select md5(p.prosrc) as got, p.prosecdef as definer, p.provolatile::text as vol,
         pg_get_userbyid(p.proowner) as owner, coalesce(array_to_string(p.proconfig, ','), '-') as cfg
    into r
    from pg_proc p
   where p.oid = to_regprocedure('gate.session_meets_mfa()');
  if not found then
    v_bad := v_bad || ' gate.session_meets_mfa() missing;';
  elsif r.got <> ('85bf4ab1b6a710b1' || 'bb8a5595bb0ffff7') or not r.definer or r.vol <> 's'
        or r.owner <> 'postgres' or r.cfg <> 'search_path=""' then
    v_bad := v_bad || format(' gate.session_meets_mfa() drifted (md5 %s, definer %s, volatility %s, owner %s, config %s);',
                             r.got, r.definer, r.vol, r.owner, r.cfg);
  end if;
  select md5(p.prosrc) as got, p.prosecdef as definer, p.provolatile::text as vol,
         pg_get_userbyid(p.proowner) as owner, coalesce(array_to_string(p.proconfig, ','), '-') as cfg
    into r
    from pg_proc p
   where p.oid = to_regprocedure('gate.factor_read_state()');
  if not found then
    v_bad := v_bad || ' gate.factor_read_state() missing;';
  elsif r.got <> ('452c02e2416cd29e' || '84551e5338a3dee4') or not r.definer or r.vol <> 's'
        or r.owner <> 'postgres' or r.cfg <> 'search_path=""' then
    v_bad := v_bad || format(' gate.factor_read_state() drifted (md5 %s, definer %s, volatility %s, owner %s, config %s);',
                             r.got, r.definer, r.vol, r.owner, r.cfg);
  end if;

  -- Lock-out guards: the rule calls the helper as the caller, so the caller's
  -- role must be able to (the helper's ACL is read), and see its schema.
  if to_regprocedure('gate.session_meets_mfa()') is not null
     and not ('authenticated=X/postgres' = any (select unnest(p.proacl)::text from pg_proc p where p.oid = 'gate.session_meets_mfa()'::regprocedure)) then
    v_bad := v_bad || ' authenticated cannot call gate.session_meets_mfa();';
  end if;
  if to_regnamespace('gate') is null
     or not has_schema_privilege('authenticated', 'gate', 'usage') then
    v_bad := v_bad || ' authenticated holds no USAGE on schema gate;';
  end if;

  if v_bad <> '' then
    raise exception 'inventory_items_gate_preflight:%', v_bad using errcode = '55000', hint = 'inventory_items_gate_preflight';
  end if;
end
$pre_inventory_items_gate_a$;

-- The helper can read the factor table: gate.factor_read_state() answers 'ok'.
-- Run in a subtransaction that is always undone (releasing its read lock); the
-- variable keeps its value. A busy table (55P03) is raised as it is.
do $pre_inventory_items_gate_b$
declare
  v_state text;
begin
  begin
    v_state := gate.factor_read_state();
    raise exception using errcode = 'XXS6F', message = 'undo';
  exception
    when sqlstate 'XXS6F' then
      null;
    when lock_not_available then
      raise;
    when others then
      v_state := 'error ' || sqlstate;
  end;
  if v_state is distinct from 'ok' then
    raise exception 'inventory_items_gate_preflight: gate.factor_read_state() answered %', coalesce(v_state, 'null')
      using errcode = '55000', hint = 'inventory_items_gate_preflight';
  end if;
end
$pre_inventory_items_gate_b$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * public.inventory_items: ACCESS EXCLUSIVE (the rule);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
do $lock_inventory_items_gate$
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
end $lock_inventory_items_gate$;

-- ═══ 2. The rule ═══════════════════════════════════════════════════════════

create policy aal2_gate on public.inventory_items
  as restrictive
  for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_inventory_items_gate_a$
declare
  v_bad   text := '';
  v_found text;
  t       record;
begin
  for t in
    select * from (values
    ('public.inventory_items',
    'aal2_gate|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)'
    || E'\n' ||
    'inventory_items_delete|d|true|authenticated|(( SELECT has_org_role(inventory_items.organization_id, ''admin''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:delete''::text) AS has_permission))|-'
    || E'\n' ||
    'inventory_items_insert|a|true|authenticated|-|((( SELECT has_org_role(inventory_items.organization_id, ''staff''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:create''::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, ''write''::text)) AND ( SELECT location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR user_can_access_inventory(auth.uid(), warehouse_id, charter_id, ''write''::text)))'
    || E'\n' ||
    'inventory_items_select|r|true|authenticated|(((warehouse_id IN ( SELECT rls_inv_read_full_warehouse_ids() AS rls_inv_read_full_warehouse_ids)) OR ((charter_id IS NULL) AND (warehouse_id IN ( SELECT rls_inv_read_assigned_warehouse_ids() AS rls_inv_read_assigned_warehouse_ids))) OR ((warehouse_id, charter_id) IN ( SELECT rls_inv_read_warehouse_charter_ids.warehouse_id,
    rls_inv_read_warehouse_charter_ids.charter_id
   FROM rls_inv_read_warehouse_charter_ids() rls_inv_read_warehouse_charter_ids(warehouse_id, charter_id)))) AND ((organization_id IN ( SELECT rls_cat_unrestricted_org_ids() AS rls_cat_unrestricted_org_ids)) OR ((organization_id, category_id) IN ( SELECT rls_cat_allowed_category_ids.organization_id,
    rls_cat_allowed_category_ids.category_id
   FROM rls_cat_allowed_category_ids() rls_cat_allowed_category_ids(organization_id, category_id)))))|-'
    || E'\n' ||
    'inventory_items_update|w|true|authenticated|((( SELECT has_org_role(inventory_items.organization_id, ''staff''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:update''::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, ''write''::text)))|((( SELECT has_org_role(inventory_items.organization_id, ''staff''::text) AS has_org_role) OR ( SELECT has_permission(inventory_items.organization_id, ''items:update''::text) AS has_permission)) AND (( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR (warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, ''write''::text)) AND ( SELECT location_in_org(inventory_items.primary_location_id, inventory_items.organization_id) AS location_in_org) AND ( SELECT charter_in_org(inventory_items.charter_id, inventory_items.organization_id) AS charter_in_org) AND ( SELECT supplier_in_org(inventory_items.supplier_id, inventory_items.organization_id) AS supplier_in_org) AND ( SELECT product_group_in_org(inventory_items.group_id, inventory_items.organization_id) AS product_group_in_org) AND ( SELECT warehouse_in_org(inventory_items.warehouse_id, inventory_items.organization_id) AS warehouse_in_org) AND ( SELECT category_in_org(inventory_items.category_id, inventory_items.organization_id) AS category_in_org) AND ((charter_id IS NULL) OR ( SELECT has_org_role(inventory_items.organization_id, ''manager''::text) AS has_org_role) OR user_can_access_inventory(auth.uid(), warehouse_id, charter_id, ''write''::text)))')
    ) as v(name, want)
  loop
    -- The rules of the table, deparsed in a block that is always undone, with
    -- search_path pinned inside it. The variable keeps its value when the
    -- block is undone.
    begin
      perform set_config('search_path', 'public, extensions', true);
      select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                        || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                              from unnest(pol.polroles) x)
                        || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                        || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
        into v_found
        from pg_policy pol
       where pol.polrelid = to_regclass(t.name);
      raise exception using errcode = 'XXS6F', message = 'undo';
    exception when sqlstate 'XXS6F' then
      null;
    end;
    if v_found is distinct from t.want then
      v_bad := v_bad || format(' %s(policies) drifted (found md5 %s);', t.name, coalesce(md5(v_found), 'none'));
    end if;
    -- Row level security as before.
    if not exists (select 1 from pg_class c
                    where c.oid = to_regclass(t.name)
                      and c.relrowsecurity and not c.relforcerowsecurity) then
      v_bad := v_bad || format(' %s(rls) drifted;', t.name);
    end if;
  end loop;

  -- The helper's grants, as before.
  if not ('authenticated=X/postgres' = any (select unnest(p.proacl)::text from pg_proc p where p.oid = 'gate.session_meets_mfa()'::regprocedure))
     or not has_schema_privilege('authenticated', 'gate', 'usage') then
    v_bad := v_bad || ' the helper grants drifted;';
  end if;

  if v_bad <> '' then
    raise exception 'inventory_items_gate_postcheck:%', v_bad using errcode = '55000', hint = 'inventory_items_gate_postcheck';
  end if;
end
$post_inventory_items_gate_a$;

-- The helper still reads the factor table: gate.factor_read_state() answers 'ok'.
do $post_inventory_items_gate_b$
declare
  v_state text;
begin
  begin
    v_state := gate.factor_read_state();
    raise exception using errcode = 'XXS6F', message = 'undo';
  exception
    when sqlstate 'XXS6F' then
      null;
    when lock_not_available then
      raise;
    when others then
      v_state := 'error ' || sqlstate;
  end;
  if v_state is distinct from 'ok' then
    raise exception 'inventory_items_gate_postcheck: gate.factor_read_state() answered %', coalesce(v_state, 'null')
      using errcode = '55000', hint = 'inventory_items_gate_postcheck';
  end if;
end
$post_inventory_items_gate_b$;

reset lock_timeout;
