-- 0586_organization_rows_need_the_authenticator_code.sql
--
-- One RESTRICTIVE row level security rule on public.organizations, for every
-- command. A request on the table is accepted by it only when the session it
-- carries has met its account's sign-in factors (gate.session_meets_mfa(),
-- 0571: the session is at the second level, or its account has no verified
-- factor). There is no exception for the account's own organization: a
-- session that still owes its code is told the four fields it needs about its
-- own organization by public.get_request_context() through
-- gate.request_context_org(uuid) (0582), and reads nothing else of the table.
-- The table's existing rules, grants, triggers and rows are not touched. One
-- table.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   aal2_gate  RESTRICTIVE FOR ALL TO authenticated
--     USING ((select gate.session_meets_mfa()))
--     WITH CHECK ((select gate.session_meets_mfa()))
--
-- A restrictive rule grants nothing: it only narrows what the table's other
-- rules (organizations_select, organizations_update, organizations_delete)
-- accept. What it means for each command, for a session that owes its code:
--   SELECT  no organization row is visible (the select rule's own condition
--           is combined with this one by AND), also through an embed, a
--           RETURNING clause or the row filter of an update or a delete;
--   UPDATE  no row matches, so none changes (0 rows, no error), and a new row
--           value would be refused as well;
--   DELETE  no row matches, so none is removed (0 rows, no error);
--   INSERT  the table has no rule that accepts an insert from a signed-in
--           member (members create an organization through the service
--           role), so an insert by an API role is refused with or without
--           this rule; this rule would refuse it again for such a session.
-- Every other session passes the rule unchanged: a session at the second
-- level, an account with no verified factor, an account with only an
-- unverified factor, and a request with no account. Rows are read and written
-- by the service role and the table owner without the rule (they are not
-- subject to row level security), and anon has no rule here.
--
-- The trigger tg_organizations_mfa_policy_guard (0540) and the rule do not
-- disturb each other: the rule decides which rows a session may touch, the
-- trigger decides, row by row, whether the sign-in policy column may change
-- (only from a session at the second level). An administrator at the second
-- level passes both. The trigger is not touched.
--
-- ── WHAT A DEPLOYER MUST NOT DO AFTERWARDS ────────────────────────────────
-- Never drop the rule alone while the sign-in step of the apps relies on it,
-- and never give it an exception for the account's own organization: the
-- four fields of that organization reach a session that owes its code through
-- gate.request_context_org(uuid), nothing else is needed. Never restate
-- public.get_request_context() without that call (0582). The prepared revert
-- drops the rule (the same lock prelude first).
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- Decided here: none is changed. The file holds no GRANT, no REVOKE and no
-- ALTER DEFAULT PRIVILEGES. authenticated and anon hold SELECT, INSERT,
-- UPDATE and DELETE on the table (the preflight reads the first four for
-- authenticated). Execution of gate.session_meets_mfa() by authenticated, and
-- USAGE on schema gate, are the grants of 0571 that the rule relies on; the
-- preflight and the post-check read them (a request of any signed-in session
-- reading this table would otherwise fail).
--
-- ── EXISTING ROWS ─────────────────────────────────────────────────────────
-- Not read, written or removed.
--
-- ── STATEMENTS, IN ORDER ──────────────────────────────────────────────────
--   0. set lock_timeout = 900ms.
--   1. Preflight (55000, hint organizations_gate_preflight): the table is a
--      table with row level security on and not forced, owned by postgres; its
--      rules are exactly the three it has (so no rule named aal2_gate and no
--      restrictive rule exists, and a second run stops here); the trigger
--      organizations_mfa_policy_guard is present and enabled; the helper, the
--      readiness check, gate.request_context_org(uuid) and
--      public.get_request_context() are the bodies 0571 and 0582 created
--      (md5) with the postures they have; authenticated may call the helper
--      and the context function and use schema gate (a rule that calls a
--      function its caller may not call would refuse everyone) and holds
--      SELECT, INSERT, UPDATE and DELETE on the table; and
--      gate.factor_read_state() answers 'ok' (the helper can read the factor
--      table; otherwise it answers true for every account). That call runs in
--      its own block, in a subtransaction it always undoes, before the
--      prelude (see LOCKS).
--   2. The lock prelude (LOCKS below).
--   3. The rule.
--   4. Post-check (55000, hint organizations_gate_postcheck): the rules of the
--      table are exactly the three it had and this one, as the catalog
--      deparses them; row level security, the privileges and the helper's
--      grants are as before; gate.factor_read_state() answers 'ok' again.
--   5. reset lock_timeout.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE POLICY takes ACCESS EXCLUSIVE on public.organizations, and under
-- supautils the running role also takes ACCESS EXCLUSIVE on every table
-- supautils.policy_grants lists for it (auth, storage and realtime tables:
-- auth.users, auth.sessions and auth.mfa_factors among them). A file that
-- took one of those tables and then waited for another would make every
-- reader of the first queue behind it for the whole wait, so the prelude takes
-- every lock first, NOWAIT, up to 40 tries 50 to 150 ms apart, each try in a
-- subtransaction that is undone when a table is busy, so nothing is held
-- between tries. After the 40th busy try the 55P03 is raised as it is and
-- nothing is applied. The preflight reads catalogs only, in blocks it always
-- undoes. The one table read, gate.factor_read_state() (a read of
-- auth.mfa_factors, an ACCESS SHARE lock), runs in the preflight BEFORE the
-- prelude inside a subtransaction that is undone, which releases that lock, so
-- the file holds no table lock when the prelude starts and the read waits at
-- most the 900 ms bound. In the post-check the same call runs after the
-- prelude, when this transaction already holds auth.mfa_factors (it is in
-- supautils.policy_grants for the running role) and so cannot wait on
-- itself or anyone. No statement after the prelude takes a new table lock.
-- Proof: scripts/db-concurrency/0586_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint organizations_gate_preflight: drift, or a second run; nothing
--   applied.
-- 55000 hint organizations_gate_postcheck: the file did not leave the
--   intended state; nothing applied.
-- 55P03: a table stayed busy (or the 900 ms cap); run it again.
-- Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0582 (gate.request_context_org and the restated
-- public.get_request_context()) and every lower number.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Plain statements only (no dynamic SQL beside a catalog read).
do $pre_organizations_gate_a$
declare
  v_bad   text := '';
  v_found text;
  v_n     integer;
  r       record;
  v_want  constant text :=
    'organizations_delete|d|true|authenticated'
    '|( SELECT has_org_role(organizations.id, ''owner''::text) AS has_org_role)|-'
    || E'\n' ||
    'organizations_select|r|true|authenticated'
    '|( SELECT is_org_member(organizations.id) AS is_org_member)|-'
    || E'\n' ||
    'organizations_update|w|true|authenticated'
    '|( SELECT has_org_role(organizations.id, ''admin''::text) AS has_org_role)'
    '|( SELECT has_org_role(organizations.id, ''admin''::text) AS has_org_role)';
begin
  -- The table: present, a plain table, row level security on and not forced, owned by postgres.
  select c.relkind, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) as owner
    into r
    from pg_class c
   where c.oid = to_regclass('public.organizations');
  if not found then
    v_bad := v_bad || ' public.organizations missing;';
  elsif r.relkind <> 'r' or not r.relrowsecurity or r.relforcerowsecurity or r.owner <> 'postgres' then
    v_bad := v_bad || format(' public.organizations drifted (kind %s, rls %s, forced %s, owner %s);',
                    r.relkind, r.relrowsecurity, r.relforcerowsecurity, r.owner);
  end if;

  -- The rules of the table: exactly the three it has, deparsed in a block that
  -- is always undone, with search_path pinned inside it, so the text does not
  -- depend on the session's search_path. The variable keeps its value when
  -- the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('public.organizations');
    raise exception using errcode = 'XX586', message = 'undo';
  exception when sqlstate 'XX586' then
    null;
  end;
  if v_found is distinct from v_want then
    v_bad := v_bad || format(' public.organizations(policies) drifted (found md5 %s);', coalesce(md5(v_found), 'none'));
  end if;
  select count(*) into v_n
    from pg_policy pol
   where pol.polrelid = to_regclass('public.organizations')
     and (pol.polname like 'aal2\_gate%' or not pol.polpermissive);
  if v_n <> 0 then
    v_bad := v_bad || format(' public.organizations has %s session rule(s) already;', v_n);
  end if;

  -- The sign-in policy trigger (0540) stays as it is: present and enabled.
  select t.tgenabled::text as enabled
    into r
    from pg_trigger t
   where t.tgrelid = to_regclass('public.organizations')
     and t.tgname = 'organizations_mfa_policy_guard'
     and not t.tgisinternal;
  if not found then
    v_bad := v_bad || ' trigger organizations_mfa_policy_guard missing;';
  elsif r.enabled <> 'O' then
    v_bad := v_bad || format(' trigger organizations_mfa_policy_guard drifted (enabled %s);', r.enabled);
  end if;

  -- The helper and the readiness check, as 0571 created them (md5(prosrc), two halves each).
  select md5(p.prosrc) as got, p.prosecdef, p.provolatile::text as vol,
         pg_get_userbyid(p.proowner) as owner, coalesce(array_to_string(p.proconfig, ','), '-') as cfg
    into r
    from pg_proc p
   where p.oid = to_regprocedure('gate.session_meets_mfa()');
  if not found then
    v_bad := v_bad || ' gate.session_meets_mfa() missing;';
  elsif r.got <> ('85bf4ab1b6a710b1' || 'bb8a5595bb0ffff7') or not r.prosecdef or r.vol <> 's'
        or r.owner <> 'postgres' or r.cfg <> 'search_path=""' then
    v_bad := v_bad || format(' gate.session_meets_mfa() drifted (md5 %s, definer %s, volatility %s, owner %s, config %s);',
                    r.got, r.prosecdef, r.vol, r.owner, r.cfg);
  end if;
  select md5(p.prosrc) as got, p.prosecdef, p.provolatile::text as vol,
         pg_get_userbyid(p.proowner) as owner, coalesce(array_to_string(p.proconfig, ','), '-') as cfg
    into r
    from pg_proc p
   where p.oid = to_regprocedure('gate.factor_read_state()');
  if not found then
    v_bad := v_bad || ' gate.factor_read_state() missing;';
  elsif r.got <> ('452c02e2416cd29e' || '84551e5338a3dee4') or not r.prosecdef or r.vol <> 's'
        or r.owner <> 'postgres' or r.cfg <> 'search_path=""' then
    v_bad := v_bad || format(' gate.factor_read_state() drifted (md5 %s, definer %s, volatility %s, owner %s, config %s);',
                    r.got, r.prosecdef, r.vol, r.owner, r.cfg);
  end if;

  -- The two functions 0582 made: the organization fields a session that owes
  -- its code reads, and the context function that calls them.
  select md5(p.prosrc) as got, p.prosecdef, p.provolatile::text as vol,
         pg_get_userbyid(p.proowner) as owner, coalesce(array_to_string(p.proconfig, ','), '-') as cfg
    into r
    from pg_proc p
   where p.oid = to_regprocedure('gate.request_context_org(uuid)');
  if not found then
    v_bad := v_bad || ' gate.request_context_org(uuid) missing;';
  elsif r.got <> ('235a7e9d7cd0d077' || 'e166ee0059510c41') or not r.prosecdef or r.vol <> 's'
        or r.owner <> 'postgres' or r.cfg <> 'search_path=""' then
    v_bad := v_bad || format(' gate.request_context_org(uuid) drifted (md5 %s, definer %s, volatility %s, owner %s, config %s);',
                    r.got, r.prosecdef, r.vol, r.owner, r.cfg);
  end if;
  select md5(p.prosrc) as got, p.prosecdef, p.provolatile::text as vol,
         pg_get_userbyid(p.proowner) as owner, coalesce(array_to_string(p.proconfig, ','), '-') as cfg
    into r
    from pg_proc p
   where p.oid = to_regprocedure('public.get_request_context()');
  if not found then
    v_bad := v_bad || ' public.get_request_context() missing;';
  elsif r.got <> ('3ea2b9f7c9da00b6' || '814e696b512e8c6e') or r.prosecdef or r.vol <> 's'
        or r.owner <> 'postgres' or r.cfg <> 'search_path=public, pg_temp' then
    v_bad := v_bad || format(' public.get_request_context() drifted (md5 %s, definer %s, volatility %s, owner %s, config %s);',
                    r.got, r.prosecdef, r.vol, r.owner, r.cfg);
  end if;

  if v_bad <> '' then
    raise exception 'organizations_gate_preflight:%', v_bad using errcode = '55000', hint = 'organizations_gate_preflight';
  end if;
end
$pre_organizations_gate_a$;

-- The privileges the rule relies on, in a block of its own that reads no catalog table.
do $pre_organizations_gate_b$
declare
  v_bad text := '';
begin
  -- Lock-out guards: the rule calls the helper as the caller, so the caller's
  -- role must be able to; and the context function, which answers a session
  -- that owes its code the four fields of its own organization, must stay
  -- callable by it.
  if to_regprocedure('gate.session_meets_mfa()') is not null
     and not has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute') then
    v_bad := v_bad || ' authenticated may not execute gate.session_meets_mfa();';
  end if;
  if to_regprocedure('public.get_request_context()') is not null
     and not has_function_privilege('authenticated', 'public.get_request_context()', 'execute') then
    v_bad := v_bad || ' authenticated may not execute public.get_request_context();';
  end if;
  if to_regprocedure('gate.request_context_org(uuid)') is not null
     and not has_function_privilege('authenticated', 'gate.request_context_org(uuid)', 'execute') then
    v_bad := v_bad || ' authenticated may not execute gate.request_context_org(uuid);';
  end if;
  if to_regnamespace('gate') is not null
     and not has_schema_privilege('authenticated', 'gate', 'usage') then
    v_bad := v_bad || ' authenticated holds no USAGE on schema gate;';
  end if;
  if to_regclass('public.organizations') is not null
     and not (has_table_privilege('authenticated', 'public.organizations', 'select')
              and has_table_privilege('authenticated', 'public.organizations', 'insert')
              and has_table_privilege('authenticated', 'public.organizations', 'update')
              and has_table_privilege('authenticated', 'public.organizations', 'delete')) then
    v_bad := v_bad || ' authenticated privileges on public.organizations drifted;';
  end if;

  if v_bad <> '' then
    raise exception 'organizations_gate_preflight:%', v_bad using errcode = '55000', hint = 'organizations_gate_preflight';
  end if;
end
$pre_organizations_gate_b$;

-- The helper can read the factor table: gate.factor_read_state() answers 'ok'.
-- Run in a subtransaction that is always undone (releasing its read lock); the
-- variable keeps its value. A busy table (55P03) is raised as it is.
do $pre_organizations_gate_c$
declare
  v_state text;
begin
  begin
    v_state := gate.factor_read_state();
    raise exception using errcode = 'XX586', message = 'undo';
  exception
    when sqlstate 'XX586' then
      null;
    when lock_not_available then
      raise;
    when others then
      v_state := 'error ' || sqlstate;
  end;
  if v_state is distinct from 'ok' then
    raise exception 'organizations_gate_preflight: gate.factor_read_state() answered %', coalesce(v_state, 'null')
      using errcode = '55000', hint = 'organizations_gate_preflight';
  end if;
end
$pre_organizations_gate_c$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * public.organizations: ACCESS EXCLUSIVE (the rule);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
do $lock_organizations_gate$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.organizations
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
end $lock_organizations_gate$;

-- ═══ 2. The rule ════════════════════════════════════════════════════════════
create policy aal2_gate on public.organizations
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_organizations_gate_a$
declare
  v_bad   text := '';
  v_found text;
  v_want  constant text :=
    'aal2_gate|*|false|authenticated'
    '|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)'
    || E'\n' ||
    'organizations_delete|d|true|authenticated'
    '|( SELECT has_org_role(organizations.id, ''owner''::text) AS has_org_role)|-'
    || E'\n' ||
    'organizations_select|r|true|authenticated'
    '|( SELECT is_org_member(organizations.id) AS is_org_member)|-'
    || E'\n' ||
    'organizations_update|w|true|authenticated'
    '|( SELECT has_org_role(organizations.id, ''admin''::text) AS has_org_role)'
    '|( SELECT has_org_role(organizations.id, ''admin''::text) AS has_org_role)';
begin
  -- The rules of the table, deparsed as in the preflight.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('public.organizations');
    raise exception using errcode = 'XX586', message = 'undo';
  exception when sqlstate 'XX586' then
    null;
  end;
  if v_found is distinct from v_want then
    v_bad := v_bad || format(' public.organizations(policies) drifted (found md5 %s);', coalesce(md5(v_found), 'none'));
  end if;

  -- Row level security as before; the sign-in policy trigger as before.
  if not exists (select 1 from pg_class c
                  where c.oid = to_regclass('public.organizations')
                    and c.relrowsecurity and not c.relforcerowsecurity) then
    v_bad := v_bad || ' public.organizations(rls) drifted;';
  end if;
  if not exists (select 1 from pg_trigger t
                  where t.tgrelid = to_regclass('public.organizations')
                    and t.tgname = 'organizations_mfa_policy_guard'
                    and t.tgenabled = 'O' and not t.tgisinternal) then
    v_bad := v_bad || ' trigger organizations_mfa_policy_guard drifted;';
  end if;
  if v_bad <> '' then
    raise exception 'organizations_gate_postcheck:%', v_bad using errcode = '55000', hint = 'organizations_gate_postcheck';
  end if;
end
$post_organizations_gate_a$;

do $post_organizations_gate_b$
declare
  v_bad text := '';
begin
  if not has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute')
     or not has_function_privilege('authenticated', 'gate.request_context_org(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.get_request_context()', 'execute')
     or not has_schema_privilege('authenticated', 'gate', 'usage') then
    v_bad := v_bad || ' the helper or the context function is not callable by authenticated;';
  end if;
  if not (has_table_privilege('authenticated', 'public.organizations', 'select')
          and has_table_privilege('authenticated', 'public.organizations', 'insert')
          and has_table_privilege('authenticated', 'public.organizations', 'update')
          and has_table_privilege('authenticated', 'public.organizations', 'delete')) then
    v_bad := v_bad || ' privileges drifted;';
  end if;

  if v_bad <> '' then
    raise exception 'organizations_gate_postcheck:%', v_bad using errcode = '55000', hint = 'organizations_gate_postcheck';
  end if;
end
$post_organizations_gate_b$;

-- The helper still reads the factor table: gate.factor_read_state() answers 'ok'.
do $post_organizations_gate_c$
declare
  v_state text;
begin
  begin
    v_state := gate.factor_read_state();
    raise exception using errcode = 'XX586', message = 'undo';
  exception
    when sqlstate 'XX586' then
      null;
    when lock_not_available then
      raise;
    when others then
      v_state := 'error ' || sqlstate;
  end;
  if v_state is distinct from 'ok' then
    raise exception 'organizations_gate_postcheck: gate.factor_read_state() answered %', coalesce(v_state, 'null')
      using errcode = '55000', hint = 'organizations_gate_postcheck';
  end if;
end
$post_organizations_gate_c$;

reset lock_timeout;
