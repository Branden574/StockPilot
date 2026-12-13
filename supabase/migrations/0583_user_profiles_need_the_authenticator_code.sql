-- 0583_user_profiles_need_the_authenticator_code.sql
--
-- Four RESTRICTIVE row level security rules on public.user_profiles, one per
-- command. A request on the table is accepted by them only when the session it
-- carries has met its account's sign-in factors (gate.session_meets_mfa(), 0571:
-- the session is at the second level, or its account has no verified factor).
-- The one addition is the account's own row: reading it is accepted either
-- way, because the sign-in screens, the code screen and the disabled-account
-- checks all read it. The table's existing rules, grants, triggers and rows are
-- not touched. One table.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   aal2_gate_select  RESTRICTIVE FOR SELECT TO authenticated
--     USING ((select gate.session_meets_mfa()) or id = (select auth.uid()))
--   aal2_gate_insert  RESTRICTIVE FOR INSERT TO authenticated
--     WITH CHECK ((select gate.session_meets_mfa()))
--   aal2_gate_update  RESTRICTIVE FOR UPDATE TO authenticated
--     USING ((select gate.session_meets_mfa()))
--     WITH CHECK ((select gate.session_meets_mfa()))
--   aal2_gate_delete  RESTRICTIVE FOR DELETE TO authenticated
--     USING ((select gate.session_meets_mfa()))
--
-- A restrictive rule grants nothing: it only narrows what the table's other
-- rules (user_profiles_select_self, user_profiles_select_orgmates,
-- user_profiles_update_self) accept. Rows are read and written by the
-- service role and the table owner without these rules (they are not subject
-- to row level security), and anon has no rule here.
--
-- ── WHAT A DEPLOYER MUST NOT DO AFTERWARDS ────────────────────────────────
-- Never drop one of the four rules alone, and never widen the select rule
-- beyond the account's own row. The prepared revert drops the four together
-- (the same lock prelude first). Never create another rule on this table
-- without reading the four here. Do not restate the grants of this table
-- from this file: it makes none, and the column grants it relies on are
-- pinned below.
--
-- ── EXISTING ROWS ─────────────────────────────────────────────────────────
-- Not read, written or removed.
--
-- ── STATEMENTS, IN ORDER ──────────────────────────────────────────────────
--   0. set lock_timeout = 900ms.
--   1. Preflight (55000, hint user_profiles_gate_preflight): the table is a
--      table with row level security on and not forced, owned by postgres; its
--      rules are exactly the three it has (so none of the four exists, and a
--      second run stops here); the helper and the readiness check are the
--      bodies 0571 created (md5) and authenticated may call the helper and
--      use schema gate (a rule that calls a function its caller may not call
--      would refuse everyone); authenticated may read the columns the account's
--      own row is read through; and gate.factor_read_state() answers 'ok' (the
--      helper can read the factor table; otherwise it answers true for every
--      account). That call runs in its own block, in a subtransaction it
--      always undoes, before the prelude (see LOCKS).
--   2. The lock prelude (LOCKS below).
--   3. The four rules.
--   4. Post-check (55000, hint user_profiles_gate_postcheck): the rules of the
--      table are exactly the three it had and these four, as the catalog
--      deparses them; row level security, the helper's grants and the column
--      grants are as before.
--      gate.factor_read_state() answers 'ok' again (the state it returned is
--      named in the message).
--   5. reset lock_timeout.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE POLICY takes ACCESS EXCLUSIVE on public.user_profiles, and under
-- supautils the running role also takes ACCESS EXCLUSIVE on every table
-- supautils.policy_grants lists for it (auth, storage and realtime tables:
-- auth.users, auth.sessions and auth.mfa_factors among them). A file that
-- took one of those tables and then waited for another would make every
-- reader of the first queue behind it for the whole wait, so the prelude takes
-- every lock first, NOWAIT, up to 40 tries 50 to 150 ms apart, each try in a
-- subtransaction that is undone when a table is busy, so nothing is held
-- between tries. After the 40th busy try the 55P03 is raised as it is and
-- nothing is applied. The preflight reads catalogs only, in a block it always
-- undoes. The one table read, gate.factor_read_state() (a read of
-- auth.mfa_factors, an ACCESS SHARE lock), runs in the preflight BEFORE the
-- prelude inside a subtransaction that is undone, which releases that lock, so
-- the file holds no table lock when the prelude starts and the read waits at
-- most the 900 ms bound. In the post-check the same call runs after the
-- prelude, when this transaction already holds auth.mfa_factors (it is in
-- supautils.policy_grants for the running role) and so cannot wait on
-- itself or anyone. No statement after the prelude takes a new table lock. Proof:
-- scripts/db-concurrency/0583_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint user_profiles_gate_preflight: drift, or a second run; nothing
--   applied.
-- 55000 hint user_profiles_gate_postcheck: the file did not leave the
--   intended state; nothing applied.
-- 55P03: a table stayed busy (or the 900 ms cap); run it again.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Plain statements only (no dynamic SQL beside a catalog read).
do $pre_user_profiles_gate_a$
declare
  v_bad   text := '';
  v_found text;
  v_n     integer;
  r       record;
  v_want  constant text :=
    'user_profiles_select_orgmates|r|true|authenticated'
    '|(EXISTS ( SELECT 1
   FROM (organization_members me
     JOIN organization_members them ON ((them.organization_id = me.organization_id)))
  WHERE ((me.user_id = auth.uid()) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id))))|-'
    || E'\n' ||
    'user_profiles_select_self|r|true|authenticated|(id = auth.uid())|-'
    || E'\n' ||
    'user_profiles_update_self|w|true|authenticated|(id = auth.uid())|(id = auth.uid())';
begin
  -- The table: present, a plain table, row level security on and not forced, owned by postgres.
  select c.relkind, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) as owner
    into r
    from pg_class c
   where c.oid = to_regclass('public.user_profiles');
  if not found then
    v_bad := v_bad || ' public.user_profiles missing;';
  elsif r.relkind <> 'r' or not r.relrowsecurity or r.relforcerowsecurity or r.owner <> 'postgres' then
    v_bad := v_bad || format(' public.user_profiles drifted (kind %s, rls %s, forced %s, owner %s);',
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
     where pol.polrelid = to_regclass('public.user_profiles');
    raise exception using errcode = 'XX583', message = 'undo';
  exception when sqlstate 'XX583' then
    null;
  end;
  if v_found is distinct from v_want then
    v_bad := v_bad || format(' public.user_profiles(policies) drifted (found md5 %s);', coalesce(md5(v_found), 'none'));
  end if;
  select count(*) into v_n
    from pg_policy pol
   where pol.polrelid = to_regclass('public.user_profiles')
     and (pol.polname like 'aal2\_gate%' or not pol.polpermissive);
  if v_n <> 0 then
    v_bad := v_bad || format(' public.user_profiles has %s session rule(s) already;', v_n);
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

  if v_bad <> '' then
    raise exception 'user_profiles_gate_preflight:%', v_bad using errcode = '55000', hint = 'user_profiles_gate_preflight';
  end if;
end
$pre_user_profiles_gate_a$;

-- The privileges the rules rely on, in a block of their own that reads no catalog table.
do $pre_user_profiles_gate_b$
declare
  v_bad text := '';
begin
  -- Lock-out guards: the rules call the helper as the caller, so the caller's
  -- role must be able to; and the account's own row must stay readable.
  if to_regprocedure('gate.session_meets_mfa()') is not null
     and not has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute') then
    v_bad := v_bad || ' authenticated may not execute gate.session_meets_mfa();';
  end if;
  if to_regnamespace('gate') is not null
     and not has_schema_privilege('authenticated', 'gate', 'usage') then
    v_bad := v_bad || ' authenticated holds no USAGE on schema gate;';
  end if;
  if to_regclass('public.user_profiles') is not null then
    if not (has_column_privilege('authenticated', 'public.user_profiles', 'id', 'select')
        and has_column_privilege('authenticated', 'public.user_profiles', 'email', 'select')
        and has_column_privilege('authenticated', 'public.user_profiles', 'full_name', 'select')
        and has_column_privilege('authenticated', 'public.user_profiles', 'avatar_url', 'select')
        and has_column_privilege('authenticated', 'public.user_profiles', 'default_organization_id', 'select')
        and has_column_privilege('authenticated', 'public.user_profiles', 'disabled_at', 'select')) then
      v_bad := v_bad || ' authenticated may not read the columns of the account''s own row;';
    end if;
  end if;

  if v_bad <> '' then
    raise exception 'user_profiles_gate_preflight:%', v_bad using errcode = '55000', hint = 'user_profiles_gate_preflight';
  end if;
end
$pre_user_profiles_gate_b$;

-- The helper can read the factor table: gate.factor_read_state() answers 'ok'.
-- Run in a subtransaction that is always undone (releasing its read lock); the
-- variable keeps its value. A busy table (55P03) is raised as it is.
do $pre_user_profiles_gate_c$
declare
  v_state text;
begin
  begin
    v_state := gate.factor_read_state();
    raise exception using errcode = 'XX583', message = 'undo';
  exception
    when sqlstate 'XX583' then
      null;
    when lock_not_available then
      raise;
    when others then
      v_state := 'error ' || sqlstate;
  end;
  if v_state is distinct from 'ok' then
    raise exception 'user_profiles_gate_preflight: gate.factor_read_state() answered %', coalesce(v_state, 'null')
      using errcode = '55000', hint = 'user_profiles_gate_preflight';
  end if;
end
$pre_user_profiles_gate_c$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * public.user_profiles: ACCESS EXCLUSIVE (the rules);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
do $lock_user_profiles_gate$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.user_profiles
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
end $lock_user_profiles_gate$;

-- ═══ 2. The four rules ══════════════════════════════════════════════════════
create policy aal2_gate_select on public.user_profiles
  as restrictive for select to authenticated
  using ((select gate.session_meets_mfa()) or id = (select auth.uid()));

create policy aal2_gate_insert on public.user_profiles
  as restrictive for insert to authenticated
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate_update on public.user_profiles
  as restrictive for update to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate_delete on public.user_profiles
  as restrictive for delete to authenticated
  using ((select gate.session_meets_mfa()));

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_user_profiles_gate_a$
declare
  v_bad   text := '';
  v_found text;
  v_want  constant text :=
    'aal2_gate_delete|d|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|-'
    || E'\n' ||
    'aal2_gate_insert|a|false|authenticated|-|( SELECT gate.session_meets_mfa() AS session_meets_mfa)'
    || E'\n' ||
    'aal2_gate_select|r|false|authenticated|(( SELECT gate.session_meets_mfa() AS session_meets_mfa) OR (id = ( SELECT auth.uid() AS uid)))|-'
    || E'\n' ||
    'aal2_gate_update|w|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)'
    || E'\n' ||
    'user_profiles_select_orgmates|r|true|authenticated'
    '|(EXISTS ( SELECT 1
   FROM (organization_members me
     JOIN organization_members them ON ((them.organization_id = me.organization_id)))
  WHERE ((me.user_id = auth.uid()) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id))))|-'
    || E'\n' ||
    'user_profiles_select_self|r|true|authenticated|(id = auth.uid())|-'
    || E'\n' ||
    'user_profiles_update_self|w|true|authenticated|(id = auth.uid())|(id = auth.uid())';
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
     where pol.polrelid = to_regclass('public.user_profiles');
    raise exception using errcode = 'XX583', message = 'undo';
  exception when sqlstate 'XX583' then
    null;
  end;
  if v_found is distinct from v_want then
    v_bad := v_bad || format(' public.user_profiles(policies) drifted (found md5 %s);', coalesce(md5(v_found), 'none'));
  end if;

  -- Row level security as before.
  if not exists (select 1 from pg_class c
                  where c.oid = to_regclass('public.user_profiles')
                    and c.relrowsecurity and not c.relforcerowsecurity) then
    v_bad := v_bad || ' public.user_profiles(rls) drifted;';
  end if;
  if v_bad <> '' then
    raise exception 'user_profiles_gate_postcheck:%', v_bad using errcode = '55000', hint = 'user_profiles_gate_postcheck';
  end if;
end
$post_user_profiles_gate_a$;

do $post_user_profiles_gate_b$
declare
  v_bad text := '';
begin
  if not has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute')
     or not has_schema_privilege('authenticated', 'gate', 'usage') then
    v_bad := v_bad || ' the helper is not callable by authenticated;';
  end if;
  if not (has_column_privilege('authenticated', 'public.user_profiles', 'id', 'select')
      and has_column_privilege('authenticated', 'public.user_profiles', 'disabled_at', 'select')) then
    v_bad := v_bad || ' privileges drifted;';
  end if;

  if v_bad <> '' then
    raise exception 'user_profiles_gate_postcheck:%', v_bad using errcode = '55000', hint = 'user_profiles_gate_postcheck';
  end if;
end
$post_user_profiles_gate_b$;

-- The helper still reads the factor table: gate.factor_read_state() answers 'ok'.
do $post_user_profiles_gate_c$
declare
  v_state text;
begin
  begin
    v_state := gate.factor_read_state();
    raise exception using errcode = 'XX583', message = 'undo';
  exception
    when sqlstate 'XX583' then
      null;
    when lock_not_available then
      raise;
    when others then
      v_state := 'error ' || sqlstate;
  end;
  if v_state is distinct from 'ok' then
    raise exception 'user_profiles_gate_postcheck: gate.factor_read_state() answered %', coalesce(v_state, 'null')
      using errcode = '55000', hint = 'user_profiles_gate_postcheck';
  end if;
end
$post_user_profiles_gate_c$;

reset lock_timeout;
