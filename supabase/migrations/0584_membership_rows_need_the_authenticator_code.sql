-- 0584_membership_rows_need_the_authenticator_code.sql
--
-- A session that still owes its authenticator code reads only its own
-- membership rows and writes none. Four row level security rules are created
-- on public.organization_members. No row of any table changes, and no table,
-- column, function, trigger or privilege is created, changed or dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- Each rule is RESTRICTIVE (it is combined with every rule the table already
-- carries by AND, and grants nothing by itself), TO authenticated, and asks
-- gate.session_meets_mfa(): true when the request carries no account, when
-- the token's aal claim is aal2, or when the account has no verified factor.
--   aal2_gate_select  FOR SELECT  USING
--       gate.session_meets_mfa() OR the row's user_id is the caller's own id
--   aal2_gate_insert  FOR INSERT  WITH CHECK  gate.session_meets_mfa()
--   aal2_gate_update  FOR UPDATE  USING and WITH CHECK  gate.session_meets_mfa()
--   aal2_gate_delete  FOR DELETE  USING  gate.session_meets_mfa()
-- So a session that owes its code sees the rows with its own user_id (they
-- are the same rows the existing select rule shows it) and no other member's
-- row, inserts nothing, updates nothing and deletes nothing. Every other
-- session (at the second level, an account with no verified factor, a request
-- with no account) passes the new rules unchanged. The existing four rules
-- are not touched. The rules are restated whole, with the helper's call
-- wrapped in a sub-select so it is evaluated once per statement.
--
-- Rules written inside other tables' policies and inside SECURITY INVOKER
-- functions read this table under the caller's own row visibility, so they
-- follow the new select rule: where they ask for the caller's own row
-- (user_id = auth.uid()) nothing changes for any session; where they ask for
-- another member's row they find none for a session that owes its code. The
-- SECURITY DEFINER helpers (is_org_member, has_org_role, has_permission and
-- the rls_* functions) run as the table's owner, which row level security
-- does not apply to, and are not affected for any session.
--
-- ── WHAT A DEPLOYER MUST NOT DO AFTERWARDS ────────────────────────────────
-- Never drop one of the four rules, and never restate one of them without the
-- helper's call, while the sign-in step of the apps relies on them. Never
-- create a permissive rule that widens the select rule's own-row exception.
-- Never grant INSERT on this table to authenticated or anon without reading
-- aal2_gate_insert. The prepared revert (outside this folder, in the release
-- kit) drops the four rules, with the same lock prelude.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- Decided here: none is changed. The file holds no GRANT, no REVOKE and no
-- ALTER DEFAULT PRIVILEGES. authenticated and anon hold SELECT, UPDATE and
-- DELETE on the table and authenticated no INSERT (the preflight reads both).
-- Execution of gate.session_meets_mfa() by authenticated, and USAGE on schema
-- gate, are the grants of 0571 that every rule here relies on; the preflight
-- and the post-check read them (a request of any signed-in session reading
-- this table would otherwise fail).
--
-- ── EXISTING ROWS ─────────────────────────────────────────────────────────
-- Not read, written or removed.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. set lock_timeout = 900ms.
--   1. Preflight (55000, hint membership_gate_preflight; reads catalogs only,
--      in an always-undone sub-block for the deparse): the table is a plain
--      table with row level security on and not forced, owned by postgres;
--      it carries exactly the four rules it carries today (as the catalog
--      deparses them) and no rule named aal2_gate_*, so a second run stops
--      here; the helper is the body 0571 made (md5, SECURITY DEFINER, owner,
--      search_path, EXECUTE for authenticated, USAGE on schema gate);
--      authenticated holds SELECT, UPDATE and DELETE and no INSERT; and
--      gate.factor_read_state() answers ok (the helper can read the factor
--      table; when it cannot, it answers true for every account and the rules
--      would do nothing).
--   2. The lock prelude (LOCKS below).
--   3. The four rules.
--   4. Post-check (55000, hint membership_gate_postcheck): the table's
--      rules are exactly the old four and the new four, as the catalog
--      deparses them; row level security, the privileges and the helper's
--      grants are as before; gate.factor_read_state() still answers ok.
--   5. reset lock_timeout.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE POLICY takes ACCESS EXCLUSIVE on public.organization_members, which
-- almost every membership check reads, and under supautils the running role
-- also takes ACCESS EXCLUSIVE on every table supautils.policy_grants lists for
-- it (auth, storage and realtime tables: auth.users, auth.sessions and
-- auth.mfa_factors among them). The preflight reads catalogs, plus one read of
-- auth.mfa_factors through gate.factor_read_state() (ACCESS SHARE, held to the
-- end, so the prelude's own ACCESS EXCLUSIVE on that table is an upgrade of
-- a lock this transaction holds and cannot wait for itself; the post-check
-- repeats the call after the prelude, when the table is already locked
-- exclusively and the call cannot wait at all). A file that
-- took one of those tables and then waited for another would make every
-- reader of the first queue behind it for the whole wait, so the prelude takes
-- every lock first, NOWAIT, up to 40 tries 50 to 150 ms apart, each try in a
-- subtransaction that is undone when a table is busy, so nothing is held
-- between tries. After the 40th busy try the 55P03 is raised as it is and
-- nothing is applied. No statement after the prelude takes a new table lock.
-- Proof: scripts/db-concurrency/0584_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint membership_gate_preflight: drift, or a second run; nothing
--   applied.
-- 55000 hint membership_gate_postcheck: the file did not leave the intended
--   state; nothing applied.
-- 55P03: a table stayed busy (or the 900 ms cap); run it again.
-- Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0571 (the helper) and every lower number.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Plain statements only (no dynamic SQL beside a catalog read).
do $pre_membership_gate$
declare
  v_bad     text := '';
  v_state   text;
  v_found   text;
  v_n       integer;
  r         record;
  -- The four rules before this file, as the catalog deparses them with the
  -- search_path 'public, extensions': polname|polcmd|polpermissive|roles|using|check.
  v_old constant text :=
    'organization_members_delete|d|true|authenticated'
    '|((user_id = auth.uid()) OR (( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_members.organization_id, ''members:remove''::text) AS has_permission)))|-'
    || E'\n' ||
    'organization_members_insert|a|true|authenticated|-'
    '|( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role)'
    || E'\n' ||
    'organization_members_select|r|true|authenticated'
    '|( SELECT is_org_member(organization_members.organization_id) AS is_org_member)|-'
    || E'\n' ||
    'organization_members_update|w|true|authenticated'
    '|(( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role) AND (( SELECT has_permission(organization_members.organization_id, ''members:update_role''::text) AS has_permission) OR ( SELECT has_permission(organization_members.organization_id, ''members:invite''::text) AS has_permission)))'
    '|(( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role) AND (( SELECT has_permission(organization_members.organization_id, ''members:update_role''::text) AS has_permission) OR ( SELECT has_permission(organization_members.organization_id, ''members:invite''::text) AS has_permission)))';
begin
  -- The table: a plain table, row level security on and not forced, postgres.
  select c.relkind::text as kind, c.relrowsecurity as rls, c.relforcerowsecurity as forced,
         pg_get_userbyid(c.relowner) as owner
    into r
    from pg_class c
   where c.oid = to_regclass('public.organization_members');
  if not found then
    v_bad := v_bad || ' public.organization_members missing;';
  elsif r.kind <> 'r' or not r.rls or r.forced or r.owner <> 'postgres' then
    v_bad := v_bad || format(' public.organization_members drifted (kind %s, rls %s, forced %s, owner %s);',
                             r.kind, r.rls, r.forced, r.owner);
  end if;

  -- A rule of the new family exists already (a second run, or another file).
  select count(*) into v_n
    from pg_policy pol
   where pol.polrelid = to_regclass('public.organization_members')
     and pol.polname like 'aal2\_gate%';
  if v_n <> 0 then
    v_bad := v_bad || format(' public.organization_members has %s aal2_gate rule(s) already;', v_n);
  end if;

  -- The rules of the table are exactly the four it carries today. The text is
  -- deparsed in a block that is always undone, with search_path pinned inside
  -- it, so it does not depend on the session's search_path. The variable keeps
  -- its value when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('public.organization_members');
    raise exception using errcode = 'XX584', message = 'undo';
  exception when sqlstate 'XX584' then
    null;
  end;
  if v_found is distinct from v_old then
    v_bad := v_bad || format(' public.organization_members(policies) drifted (found md5 %s);', coalesce(md5(v_found), 'none'));
  end if;

  -- The helper every new rule calls: the body 0571 made, its posture, and the
  -- grants a signed-in request needs to call it.
  select md5(p.prosrc) as got, p.prosecdef as definer, pg_get_userbyid(p.proowner) as owner,
         coalesce(array_to_string(p.proconfig, ','), '-') as cfg
    into r
    from pg_proc p
   where p.oid = to_regprocedure('gate.session_meets_mfa()');
  if not found then
    v_bad := v_bad || ' gate.session_meets_mfa() missing;';
  else
    -- md5(prosrc) of the 0571 body, written in two halves.
    if r.got <> ('85bf4ab1b6a710b1' || 'bb8a5595bb0ffff7') then
      v_bad := v_bad || format(' gate.session_meets_mfa() drifted (md5 %s);', r.got);
    end if;
    if not r.definer or r.owner <> 'postgres' or r.cfg <> 'search_path=""' then
      v_bad := v_bad || format(' gate.session_meets_mfa() posture drifted (definer %s, owner %s, config %s);',
                               r.definer, r.owner, r.cfg);
    end if;
    if not ('authenticated=X/postgres' = any (select unnest(p.proacl)::text from pg_proc p where p.oid = 'gate.session_meets_mfa()'::regprocedure)) then
      v_bad := v_bad || ' authenticated cannot call gate.session_meets_mfa();';
    end if;
  end if;
  if to_regnamespace('gate') is null
     or not has_schema_privilege('authenticated', 'gate', 'usage') then
    v_bad := v_bad || ' authenticated holds no USAGE on schema gate;';
  end if;

  -- The helper must be able to read the factor table: when it cannot, it
  -- answers true for every account and the rules would do nothing.
  if to_regprocedure('gate.factor_read_state()') is null then
    v_bad := v_bad || ' gate.factor_read_state() missing;';
  else
    v_state := gate.factor_read_state();
    if v_state is distinct from 'ok' then
      v_bad := v_bad || format(' gate.factor_read_state() answers %s, not ok;', coalesce(v_state, 'null'));
    end if;
  end if;

  -- The privileges the rules are written for.
  if to_regclass('public.organization_members') is not null
     and not (has_table_privilege('authenticated', 'public.organization_members', 'select')
              and has_table_privilege('authenticated', 'public.organization_members', 'update')
              and has_table_privilege('authenticated', 'public.organization_members', 'delete')
              and not has_table_privilege('authenticated', 'public.organization_members', 'insert')) then
    v_bad := v_bad || ' authenticated privileges on public.organization_members drifted;';
  end if;

  if v_bad <> '' then
    raise exception 'membership_gate_preflight:%', v_bad using errcode = '55000', hint = 'membership_gate_preflight';
  end if;
end
$pre_membership_gate$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * public.organization_members: ACCESS EXCLUSIVE (the rules);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
do $lock_membership_gate$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.organization_members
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
end $lock_membership_gate$;

-- ═══ 2. The four rules ══════════════════════════════════════════════════════
create policy aal2_gate_select on public.organization_members
  as restrictive
  for select to authenticated
  using (
    (select gate.session_meets_mfa())
    or organization_members.user_id = (select auth.uid())
  );

create policy aal2_gate_insert on public.organization_members
  as restrictive
  for insert to authenticated
  with check (
    (select gate.session_meets_mfa())
  );

create policy aal2_gate_update on public.organization_members
  as restrictive
  for update to authenticated
  using (
    (select gate.session_meets_mfa())
  )
  with check (
    (select gate.session_meets_mfa())
  );

create policy aal2_gate_delete on public.organization_members
  as restrictive
  for delete to authenticated
  using (
    (select gate.session_meets_mfa())
  );

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_membership_gate$
declare
  v_bad   text := '';
  v_state text;
  v_found text;
  v_want  constant text :=
    'aal2_gate_delete|d|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|-'
    || E'\n' ||
    'aal2_gate_insert|a|false|authenticated|-|( SELECT gate.session_meets_mfa() AS session_meets_mfa)'
    || E'\n' ||
    'aal2_gate_select|r|false|authenticated'
    '|(( SELECT gate.session_meets_mfa() AS session_meets_mfa) OR (user_id = ( SELECT auth.uid() AS uid)))|-'
    || E'\n' ||
    'aal2_gate_update|w|false|authenticated'
    '|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)'
    || E'\n' ||
    'organization_members_delete|d|true|authenticated'
    '|((user_id = auth.uid()) OR (( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_members.organization_id, ''members:remove''::text) AS has_permission)))|-'
    || E'\n' ||
    'organization_members_insert|a|true|authenticated|-'
    '|( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role)'
    || E'\n' ||
    'organization_members_select|r|true|authenticated'
    '|( SELECT is_org_member(organization_members.organization_id) AS is_org_member)|-'
    || E'\n' ||
    'organization_members_update|w|true|authenticated'
    '|(( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role) AND (( SELECT has_permission(organization_members.organization_id, ''members:update_role''::text) AS has_permission) OR ( SELECT has_permission(organization_members.organization_id, ''members:invite''::text) AS has_permission)))'
    '|(( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role) AND (( SELECT has_permission(organization_members.organization_id, ''members:update_role''::text) AS has_permission) OR ( SELECT has_permission(organization_members.organization_id, ''members:invite''::text) AS has_permission)))';
begin
  -- The rules of the table, deparsed in a block that is always undone, with
  -- search_path pinned inside it. The variable keeps its value when the block
  -- is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('public.organization_members');
    raise exception using errcode = 'XX584', message = 'undo';
  exception when sqlstate 'XX584' then
    null;
  end;
  if v_found is distinct from v_want then
    v_bad := v_bad || format(' public.organization_members(policies) drifted (found md5 %s);', coalesce(md5(v_found), 'none'));
  end if;

  -- Row level security, the privileges and the helper's grants, as before.
  if not exists (select 1 from pg_class c
                  where c.oid = to_regclass('public.organization_members')
                    and c.relrowsecurity and not c.relforcerowsecurity) then
    v_bad := v_bad || ' public.organization_members(rls) drifted;';
  end if;
  if not (has_table_privilege('authenticated', 'public.organization_members', 'select')
          and has_table_privilege('authenticated', 'public.organization_members', 'update')
          and has_table_privilege('authenticated', 'public.organization_members', 'delete')
          and not has_table_privilege('authenticated', 'public.organization_members', 'insert')) then
    v_bad := v_bad || ' privileges drifted;';
  end if;
  if not ('authenticated=X/postgres' = any (select unnest(p.proacl)::text from pg_proc p where p.oid = 'gate.session_meets_mfa()'::regprocedure))
     or not has_schema_privilege('authenticated', 'gate', 'usage') then
    v_bad := v_bad || ' the helper grants drifted;';
  end if;

  -- The helper must be able to read the factor table: when it cannot, it
  -- answers true for every account and the rules would do nothing.
  if to_regprocedure('gate.factor_read_state()') is null then
    v_bad := v_bad || ' gate.factor_read_state() missing;';
  else
    v_state := gate.factor_read_state();
    if v_state is distinct from 'ok' then
      v_bad := v_bad || format(' gate.factor_read_state() answers %s, not ok;', coalesce(v_state, 'null'));
    end if;
  end if;

  if v_bad <> '' then
    raise exception 'membership_gate_postcheck:%', v_bad using errcode = '55000', hint = 'membership_gate_postcheck';
  end if;
end
$post_membership_gate$;

reset lock_timeout;
