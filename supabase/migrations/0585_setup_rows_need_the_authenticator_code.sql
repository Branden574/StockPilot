-- 0585_setup_rows_need_the_authenticator_code.sql
--
-- A session that still owes its authenticator code reads only its own rows of
-- the three personal set-up tables and writes none, except that it may remove
-- its own device token. Twelve row level security rules are created, four on
-- each of public.user_onboarding, public.user_appearance and
-- public.push_tokens. No row of any table changes, and no table, column,
-- function, trigger or privilege is created, changed or dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- Each rule is RESTRICTIVE (it is combined with every rule the table already
-- carries by AND, and grants nothing by itself), TO authenticated, and asks
-- gate.session_meets_mfa(): true when the request carries no account, when
-- the token's aal claim is aal2, or when the account has no verified factor.
-- The own-row term is the table's user_id column compared with the caller's
-- own id, on all three tables (each table has exactly one account column, and
-- it is named user_id):
--   aal2_gate_select  FOR SELECT  USING
--       gate.session_meets_mfa() OR the row's user_id is the caller's own id
--   aal2_gate_insert  FOR INSERT  WITH CHECK  gate.session_meets_mfa()
--   aal2_gate_update  FOR UPDATE  USING and WITH CHECK  gate.session_meets_mfa()
--   aal2_gate_delete  FOR DELETE  USING
--       user_onboarding, user_appearance: gate.session_meets_mfa()
--       push_tokens: gate.session_meets_mfa() OR the row's user_id is the
--       caller's own id
-- So a session that owes its code sees the rows with its own user_id (they are
-- the same rows the existing rules show it), inserts nothing, updates nothing,
-- and deletes nothing, except that it deletes its own push token rows. Every
-- other session (at the second level, an account with no verified factor, a
-- request with no account) passes the new rules unchanged. The existing rules
-- are not touched. The rules are restated whole, with the helper's call
-- wrapped in a sub-select so it is evaluated once per statement.
--
-- WHY THE ONE EXCEPTION. Signing out, or choosing "use a different account",
-- on a phone that is waiting at the code screen deletes that phone's own
-- push_tokens row (apps/mobile/src/lib/push-unbind.ts: a delete by token with
-- a returning read, under the caller's own token, so the delete needs the
-- own-row select term and the own-row delete term). The request-function
-- allowlist of the session rule names that delete for a session that owes its
-- code. The phone registers a token only after the code is entered
-- (use-push-notifications.ts, through the SECURITY DEFINER function
-- register_push_token, which these rules do not touch), so insert and update
-- stay strict. The two other tables are never deleted by an account: user_appearance
-- has no DELETE privilege for authenticated at all, and the apps never delete
-- user_onboarding rows; their delete rules are strict.
--
-- Rules written inside SECURITY DEFINER functions (register_push_token, the
-- push dispatch trigger, record_release_state's definer callers) run as the
-- table's owner, which row level security does not apply to, and are not
-- affected. record_release_state is SECURITY INVOKER and writes
-- user_onboarding as the caller; the web calls it only after the code page.
--
-- ── WHAT A DEPLOYER MUST NOT DO AFTERWARDS ────────────────────────────────
-- Never drop one of the twelve rules, and never restate one of them without
-- the helper's call, while the sign-in step of the apps relies on them. Never
-- create a permissive rule that widens a select rule's own-row exception, and
-- never add the own-row term to an insert or update rule or, on the two
-- tables other than push_tokens, to a delete rule. Never grant DELETE on
-- user_appearance to authenticated without reading aal2_gate_delete on it.
-- The prepared revert (outside this folder, in the release kit) drops the
-- twelve rules, with the same lock prelude.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- Decided here: none is changed. The file holds no GRANT, no REVOKE and no
-- ALTER DEFAULT PRIVILEGES. authenticated holds SELECT, INSERT, UPDATE and
-- DELETE on user_onboarding and push_tokens and SELECT, INSERT and UPDATE
-- (no DELETE) on user_appearance (the preflight reads all of it). anon holds
-- the four on the two tables that grant it and nothing on user_appearance;
-- anon has no account id, so the existing own-row rules match no row for it
-- and the new rules, which are for authenticated only, are not needed for it.
-- Execution of gate.session_meets_mfa() by authenticated, and USAGE on schema
-- gate, are the grants of 0571 that every rule here relies on; the preflight
-- and the post-check read them (a request of any signed-in session reading
-- these tables would otherwise fail).
--
-- ── EXISTING ROWS ─────────────────────────────────────────────────────────
-- Not read, written or removed.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. set lock_timeout = 900ms.
--   1. Preflight (55000, hint setup_rows_gate_preflight; reads catalogs only,
--      in an always-undone sub-block for the deparse): each table is a plain
--      table with row level security on and not forced, owned by postgres;
--      the three carry exactly the rules they carry today (as the catalog
--      deparses them) and no rule named aal2_gate*, so a second run stops
--      here; the helper is the body 0571 made (md5, SECURITY DEFINER, owner,
--      search_path, EXECUTE for authenticated, USAGE on schema gate);
--      authenticated holds the privileges listed under GRANTS; and
--      gate.factor_read_state() answers ok (the helper can read the factor
--      table; when it cannot, it answers true for every account and the rules
--      would do nothing).
--   2. The lock prelude (LOCKS below).
--   3. The twelve rules.
--   4. Post-check (55000, hint setup_rows_gate_postcheck): the three tables'
--      rules are exactly the old seven and the new twelve, as the catalog
--      deparses them; row level security, the privileges and the helper's
--      grants are as before; gate.factor_read_state() still answers ok.
--   5. reset lock_timeout.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE POLICY takes ACCESS EXCLUSIVE on the table, and under supautils the
-- running role also takes ACCESS EXCLUSIVE on every table
-- supautils.policy_grants lists for it (auth, storage and realtime tables:
-- auth.users, auth.sessions and auth.mfa_factors among them). The preflight
-- reads catalogs, plus one read of auth.mfa_factors through
-- gate.factor_read_state() (ACCESS SHARE, held to the end, so the prelude's
-- own ACCESS EXCLUSIVE on that table is an upgrade of a lock this transaction
-- holds and cannot wait for itself; the post-check repeats the call after the
-- prelude, when the table is already locked exclusively and the call cannot
-- wait at all). A file that took one of those tables and then waited for
-- another would make every reader of the first queue behind it for the whole
-- wait, so the prelude takes every lock first, NOWAIT, up to 40 tries 50 to
-- 150 ms apart, each try in a subtransaction that is undone when a table is
-- busy, so nothing is held between tries. After the 40th busy try the 55P03
-- is raised as it is and nothing is applied. No statement after the prelude
-- takes a new table lock. Proof:
-- scripts/db-concurrency/0585_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint setup_rows_gate_preflight: drift, or a second run; nothing
--   applied.
-- 55000 hint setup_rows_gate_postcheck: the file did not leave the intended
--   state; nothing applied.
-- 55P03: a table stayed busy (or the 900 ms cap); run it again.
-- Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0571 (the helper) and every lower number.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Plain statements only (no dynamic SQL beside a catalog read).
do $pre_setup_gate$
declare
  v_bad     text := '';
  v_state   text;
  v_found   text;
  v_n       integer;
  r         record;
  -- The rules of the three tables before this file, as the catalog deparses
  -- them with the search_path 'public, extensions':
  -- table.polname|polcmd|polpermissive|roles|using|check.
  v_old constant text :=
    'push_tokens.push_tokens_self|*|true|authenticated|(user_id = auth.uid())|(user_id = auth.uid())'
    || E'\n' ||
    'user_appearance.user_appearance_insert|a|true|authenticated|-|(user_id = ( SELECT auth.uid() AS uid))'
    || E'\n' ||
    'user_appearance.user_appearance_select|r|true|authenticated|(user_id = ( SELECT auth.uid() AS uid))|-'
    || E'\n' ||
    'user_appearance.user_appearance_update|w|true|authenticated|(user_id = ( SELECT auth.uid() AS uid))|(user_id = ( SELECT auth.uid() AS uid))'
    || E'\n' ||
    'user_onboarding.user_onboarding_insert|a|true|public|-|(user_id = auth.uid())'
    || E'\n' ||
    'user_onboarding.user_onboarding_select|r|true|public|(user_id = auth.uid())|-'
    || E'\n' ||
    'user_onboarding.user_onboarding_update|w|true|public|(user_id = auth.uid())|(user_id = auth.uid())';
begin
  -- The three tables: plain tables, row level security on and not forced,
  -- owned by postgres.
  for r in
    select t.name, c.relkind::text as kind, c.relrowsecurity as rls, c.relforcerowsecurity as forced,
           pg_get_userbyid(c.relowner) as owner
      from (values ('public.push_tokens'), ('public.user_appearance'), ('public.user_onboarding')) t(name)
      left join pg_class c on c.oid = to_regclass(t.name)
     order by t.name
  loop
    if r.kind is null then
      v_bad := v_bad || format(' %s missing;', r.name);
    elsif r.kind <> 'r' or not r.rls or r.forced or r.owner <> 'postgres' then
      v_bad := v_bad || format(' %s drifted (kind %s, rls %s, forced %s, owner %s);',
                               r.name, r.kind, r.rls, r.forced, r.owner);
    end if;
  end loop;

  -- A rule of the new family exists already (a second run, or another file).
  select count(*) into v_n
    from pg_policy pol
   where pol.polrelid in (to_regclass('public.push_tokens'), to_regclass('public.user_appearance'), to_regclass('public.user_onboarding'))
     and pol.polname like 'aal2\_gate%';
  if v_n <> 0 then
    v_bad := v_bad || format(' the three tables have %s aal2_gate rule(s) already;', v_n);
  end if;

  -- The rules of the three tables are exactly the seven they carry today. The
  -- text is deparsed in a block that is always undone, with search_path pinned
  -- inside it, so it does not depend on the session's search_path. The
  -- variable keeps its value when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(c.relname || '.' || pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                      E'\n' order by c.relname collate "C", pol.polname collate "C")
      into v_found
      from pg_policy pol
      join pg_class c on c.oid = pol.polrelid
     where pol.polrelid in (to_regclass('public.push_tokens'), to_regclass('public.user_appearance'), to_regclass('public.user_onboarding'));
    raise exception using errcode = 'XXSR5', message = 'undo';
  exception when sqlstate 'XXSR5' then
    null;
  end;
  if v_found is distinct from v_old then
    v_bad := v_bad || format(' the rules of the three tables drifted (found md5 %s);', coalesce(md5(v_found), 'none'));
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
  if to_regclass('public.user_onboarding') is not null
     and not (has_table_privilege('authenticated', 'public.user_onboarding', 'select')
              and has_table_privilege('authenticated', 'public.user_onboarding', 'insert')
              and has_table_privilege('authenticated', 'public.user_onboarding', 'update')
              and has_table_privilege('authenticated', 'public.user_onboarding', 'delete')) then
    v_bad := v_bad || ' authenticated privileges on public.user_onboarding drifted;';
  end if;
  if to_regclass('public.push_tokens') is not null
     and not (has_table_privilege('authenticated', 'public.push_tokens', 'select')
              and has_table_privilege('authenticated', 'public.push_tokens', 'insert')
              and has_table_privilege('authenticated', 'public.push_tokens', 'update')
              and has_table_privilege('authenticated', 'public.push_tokens', 'delete')) then
    v_bad := v_bad || ' authenticated privileges on public.push_tokens drifted;';
  end if;
  if to_regclass('public.user_appearance') is not null
     and not (has_table_privilege('authenticated', 'public.user_appearance', 'select')
              and has_table_privilege('authenticated', 'public.user_appearance', 'insert')
              and has_table_privilege('authenticated', 'public.user_appearance', 'update')
              and not has_table_privilege('authenticated', 'public.user_appearance', 'delete')) then
    v_bad := v_bad || ' authenticated privileges on public.user_appearance drifted;';
  end if;

  if v_bad <> '' then
    raise exception 'setup_rows_gate_preflight:%', v_bad using errcode = '55000', hint = 'setup_rows_gate_preflight';
  end if;
end
$pre_setup_gate$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * public.push_tokens, public.user_appearance, public.user_onboarding:
--     ACCESS EXCLUSIVE (the rules);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
do $lock_setup_gate$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.push_tokens, public.user_appearance, public.user_onboarding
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
end $lock_setup_gate$;

-- ═══ 2. The twelve rules ════════════════════════════════════════════════════
-- public.user_onboarding
create policy aal2_gate_select on public.user_onboarding
  as restrictive
  for select to authenticated
  using (
    (select gate.session_meets_mfa())
    or user_onboarding.user_id = (select auth.uid())
  );

create policy aal2_gate_insert on public.user_onboarding
  as restrictive
  for insert to authenticated
  with check (
    (select gate.session_meets_mfa())
  );

create policy aal2_gate_update on public.user_onboarding
  as restrictive
  for update to authenticated
  using (
    (select gate.session_meets_mfa())
  )
  with check (
    (select gate.session_meets_mfa())
  );

create policy aal2_gate_delete on public.user_onboarding
  as restrictive
  for delete to authenticated
  using (
    (select gate.session_meets_mfa())
  );

-- public.user_appearance
create policy aal2_gate_select on public.user_appearance
  as restrictive
  for select to authenticated
  using (
    (select gate.session_meets_mfa())
    or user_appearance.user_id = (select auth.uid())
  );

create policy aal2_gate_insert on public.user_appearance
  as restrictive
  for insert to authenticated
  with check (
    (select gate.session_meets_mfa())
  );

create policy aal2_gate_update on public.user_appearance
  as restrictive
  for update to authenticated
  using (
    (select gate.session_meets_mfa())
  )
  with check (
    (select gate.session_meets_mfa())
  );

create policy aal2_gate_delete on public.user_appearance
  as restrictive
  for delete to authenticated
  using (
    (select gate.session_meets_mfa())
  );

-- public.push_tokens (the delete rule adds the own-row term)
create policy aal2_gate_select on public.push_tokens
  as restrictive
  for select to authenticated
  using (
    (select gate.session_meets_mfa())
    or push_tokens.user_id = (select auth.uid())
  );

create policy aal2_gate_insert on public.push_tokens
  as restrictive
  for insert to authenticated
  with check (
    (select gate.session_meets_mfa())
  );

create policy aal2_gate_update on public.push_tokens
  as restrictive
  for update to authenticated
  using (
    (select gate.session_meets_mfa())
  )
  with check (
    (select gate.session_meets_mfa())
  );

create policy aal2_gate_delete on public.push_tokens
  as restrictive
  for delete to authenticated
  using (
    (select gate.session_meets_mfa())
    or push_tokens.user_id = (select auth.uid())
  );

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_setup_gate$
declare
  v_bad   text := '';
  v_state text;
  v_found text;
  v_want  constant text :=
    'push_tokens.aal2_gate_delete|d|false|authenticated|(( SELECT gate.session_meets_mfa() AS session_meets_mfa) OR (user_id = ( SELECT auth.uid() AS uid)))|-'
    || E'\n' ||
    'push_tokens.aal2_gate_insert|a|false|authenticated|-|( SELECT gate.session_meets_mfa() AS session_meets_mfa)'
    || E'\n' ||
    'push_tokens.aal2_gate_select|r|false|authenticated|(( SELECT gate.session_meets_mfa() AS session_meets_mfa) OR (user_id = ( SELECT auth.uid() AS uid)))|-'
    || E'\n' ||
    'push_tokens.aal2_gate_update|w|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)'
    || E'\n' ||
    'push_tokens.push_tokens_self|*|true|authenticated|(user_id = auth.uid())|(user_id = auth.uid())'
    || E'\n' ||
    'user_appearance.aal2_gate_delete|d|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|-'
    || E'\n' ||
    'user_appearance.aal2_gate_insert|a|false|authenticated|-|( SELECT gate.session_meets_mfa() AS session_meets_mfa)'
    || E'\n' ||
    'user_appearance.aal2_gate_select|r|false|authenticated|(( SELECT gate.session_meets_mfa() AS session_meets_mfa) OR (user_id = ( SELECT auth.uid() AS uid)))|-'
    || E'\n' ||
    'user_appearance.aal2_gate_update|w|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)'
    || E'\n' ||
    'user_appearance.user_appearance_insert|a|true|authenticated|-|(user_id = ( SELECT auth.uid() AS uid))'
    || E'\n' ||
    'user_appearance.user_appearance_select|r|true|authenticated|(user_id = ( SELECT auth.uid() AS uid))|-'
    || E'\n' ||
    'user_appearance.user_appearance_update|w|true|authenticated|(user_id = ( SELECT auth.uid() AS uid))|(user_id = ( SELECT auth.uid() AS uid))'
    || E'\n' ||
    'user_onboarding.aal2_gate_delete|d|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|-'
    || E'\n' ||
    'user_onboarding.aal2_gate_insert|a|false|authenticated|-|( SELECT gate.session_meets_mfa() AS session_meets_mfa)'
    || E'\n' ||
    'user_onboarding.aal2_gate_select|r|false|authenticated|(( SELECT gate.session_meets_mfa() AS session_meets_mfa) OR (user_id = ( SELECT auth.uid() AS uid)))|-'
    || E'\n' ||
    'user_onboarding.aal2_gate_update|w|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)'
    || E'\n' ||
    'user_onboarding.user_onboarding_insert|a|true|public|-|(user_id = auth.uid())'
    || E'\n' ||
    'user_onboarding.user_onboarding_select|r|true|public|(user_id = auth.uid())|-'
    || E'\n' ||
    'user_onboarding.user_onboarding_update|w|true|public|(user_id = auth.uid())|(user_id = auth.uid())';
begin
  -- The rules of the three tables, deparsed in a block that is always undone,
  -- with search_path pinned inside it. The variable keeps its value when the
  -- block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(c.relname || '.' || pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                      E'\n' order by c.relname collate "C", pol.polname collate "C")
      into v_found
      from pg_policy pol
      join pg_class c on c.oid = pol.polrelid
     where pol.polrelid in (to_regclass('public.push_tokens'), to_regclass('public.user_appearance'), to_regclass('public.user_onboarding'));
    raise exception using errcode = 'XXSR5', message = 'undo';
  exception when sqlstate 'XXSR5' then
    null;
  end;
  if v_found is distinct from v_want then
    v_bad := v_bad || format(' the rules of the three tables drifted (found md5 %s);', coalesce(md5(v_found), 'none'));
  end if;

  -- Row level security, the privileges and the helper's grants, as before.
  if (select count(*) from pg_class c
       where c.oid in (to_regclass('public.push_tokens'), to_regclass('public.user_appearance'), to_regclass('public.user_onboarding'))
         and c.relrowsecurity and not c.relforcerowsecurity) <> 3 then
    v_bad := v_bad || ' row level security drifted;';
  end if;
  if not (has_table_privilege('authenticated', 'public.user_onboarding', 'select')
          and has_table_privilege('authenticated', 'public.user_onboarding', 'insert')
          and has_table_privilege('authenticated', 'public.user_onboarding', 'update')
          and has_table_privilege('authenticated', 'public.user_onboarding', 'delete')
          and has_table_privilege('authenticated', 'public.push_tokens', 'select')
          and has_table_privilege('authenticated', 'public.push_tokens', 'insert')
          and has_table_privilege('authenticated', 'public.push_tokens', 'update')
          and has_table_privilege('authenticated', 'public.push_tokens', 'delete')
          and has_table_privilege('authenticated', 'public.user_appearance', 'select')
          and has_table_privilege('authenticated', 'public.user_appearance', 'insert')
          and has_table_privilege('authenticated', 'public.user_appearance', 'update')
          and not has_table_privilege('authenticated', 'public.user_appearance', 'delete')) then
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
    raise exception 'setup_rows_gate_postcheck:%', v_bad using errcode = '55000', hint = 'setup_rows_gate_postcheck';
  end if;
end
$post_setup_gate$;

reset lock_timeout;
