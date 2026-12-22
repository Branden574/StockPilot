-- 0598_quiet_rows_04_need_the_authenticator_code.sql
--
-- A request on each of the 12 tables named below is accepted by its new row level security rule only when
-- the session it carries has met its account's sign-in factors
-- (gate.session_meets_mfa(), 0571: the session is at the second level, or its
-- account has no verified factor, or the request carries no account). One
-- RESTRICTIVE rule named aal2_gate is created on each table, for all commands, TO
-- authenticated. A restrictive rule grants nothing: it only narrows what the
-- rules the table already has accept. The existing rules, grants, triggers and
-- rows are not touched.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   aal2_gate  RESTRICTIVE FOR ALL TO authenticated
--     USING ((select gate.session_meets_mfa()))
--     WITH CHECK ((select gate.session_meets_mfa()))
-- on: public.bins, public.custom_field_definitions, public.customer_users, public.exception_evidence, public.idempotency_keys, public.item_display_group_members, public.procedure_categories, public.procedure_videos, public.receipt_lines, public.size_count_sessions, public.size_count_training_samples, public.size_scale_values.
-- Rows are read and written by the service role and by the table owner (and
-- so by SECURITY DEFINER functions, cron jobs and the triggers they fire)
-- without these rules, because those roles are not subject to row level
-- security; anon has no rule here.
--
-- ── WHAT A DEPLOYER MUST NOT DO AFTERWARDS ────────────────────────────────
-- Never drop aal2_gate on a table of this file alone, and never widen its
-- expression. The prepared revert drops the 12 rules together, after the same
-- lock prelude. Never create a permissive rule on one of these tables without
-- reading aal2_gate on it first. Do not restate the grants of these tables
-- from this file: it makes none.
--
-- ── EXISTING ROWS ─────────────────────────────────────────────────────────
-- Not read, written or removed.
--
-- ── STATEMENTS, IN ORDER ──────────────────────────────────────────────────
--   0. set lock_timeout = 900ms.
--   1. Preflight (55000, hint aal2_gate_g04_preflight): each table is a plain
--      table with row level security on and not forced, owned by postgres;
--      its rules are exactly the ones it has today, pinned by md5 of the
--      catalog's deparse (each rule's roles sorted by name; so none of the new
--      rules exists, and a second run stops here); the helper and the
--      readiness check are the bodies 0571 created (md5), and authenticated may
--      call the helper (read from the function's ACL) and use schema gate (a
--      rule that calls a function its caller may not call would refuse
--      everyone); and gate.factor_read_state() answers 'ok' (the helper can
--      read the factor table; otherwise it answers true for every account).
--      That call runs in its own block, in a subtransaction it always undoes,
--      before the prelude (see LOCKS).
--   2. The lock prelude (LOCKS below).
--   3. The 12 rules.
--   4. Post-check (55000, hint aal2_gate_g04_postcheck): the rules of each table are
--      exactly the ones it had and aal2_gate, as the catalog deparses them
--      (pinned by md5); row level security as before; the helper's grants as
--      before; gate.factor_read_state() answers 'ok' again.
--   5. reset lock_timeout.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE POLICY takes ACCESS EXCLUSIVE on its table, and under supautils the
-- running role also takes ACCESS EXCLUSIVE on every table
-- supautils.policy_grants lists for it (auth, storage and realtime tables:
-- auth.users, auth.sessions and auth.mfa_factors among them). A file that took
-- one of those tables and then waited for another would make every reader of
-- the first queue behind it for the whole wait, so the prelude takes every
-- lock first, NOWAIT, up to 40 tries 50 to 150 ms apart, each try in a
-- subtransaction that is undone when a table is busy, so nothing is held
-- between tries. After the 40th busy try the 55P03 is raised as it is and
-- nothing is applied. The preflight reads catalogs only, in a block it always
-- undoes. The one table read, gate.factor_read_state() (a read of
-- auth.mfa_factors, an ACCESS SHARE lock), runs in the preflight BEFORE the
-- prelude inside a subtransaction that is undone, which releases that lock, so
-- the file holds no table lock when the prelude starts and the read waits at
-- most the 900 ms bound. In the post-check the same call runs after the
-- prelude, when this transaction already holds auth.mfa_factors (it is in
-- supautils.policy_grants for the running role) and so cannot wait on itself
-- or anyone. No statement after the prelude takes a new table lock. Proof:
-- scripts/db-concurrency/0598_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint aal2_gate_g04_preflight: drift, or a second run; nothing applied.
-- 55000 hint aal2_gate_g04_postcheck: the file did not leave the intended
--   state; nothing applied.
-- 55P03: a table stayed busy (or the 900 ms cap); run it again.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Plain statements only (no dynamic SQL beside a catalog read).
do $pre_aal2_gate_g04_a$
declare
  v_bad   text := '';
  v_found text;
  r       record;
begin
  -- The tables: present, plain tables, row level security on and not forced,
  -- owned by postgres.
  select string_agg(w.tbl, ', ' order by w.tbl) into v_found
    from (values
         ('bins'),
         ('custom_field_definitions'),
         ('customer_users'),
         ('exception_evidence'),
         ('idempotency_keys'),
         ('item_display_group_members'),
         ('procedure_categories'),
         ('procedure_videos'),
         ('receipt_lines'),
         ('size_count_sessions'),
         ('size_count_training_samples'),
         ('size_scale_values')) as w(tbl)
    left join pg_class c on c.oid = to_regclass('public.' || w.tbl)
   where c.oid is null or c.relkind <> 'r' or not c.relrowsecurity or c.relforcerowsecurity
      or pg_get_userbyid(c.relowner) <> 'postgres';
  if v_found is not null then
    v_bad := v_bad || format(' tables missing or drifted (kind, row level security, owner): %s;', v_found);
  end if;

  -- A rule of the new name exists already (a second run, or another file).
  select string_agg(c.relname, ', ' order by c.relname) into v_found
    from pg_policy pol
    join pg_class c on c.oid = pol.polrelid
   where pol.polrelid = any (array[to_regclass('public.bins'), to_regclass('public.custom_field_definitions'), to_regclass('public.customer_users'), to_regclass('public.exception_evidence'), to_regclass('public.idempotency_keys'), to_regclass('public.item_display_group_members'), to_regclass('public.procedure_categories'), to_regclass('public.procedure_videos'), to_regclass('public.receipt_lines'), to_regclass('public.size_count_sessions'), to_regclass('public.size_count_training_samples'), to_regclass('public.size_scale_values')])
     and pol.polname like 'aal2\_gate%';
  if v_found is not null then
    v_bad := v_bad || format(' aal2_gate rule(s) exist already on: %s;', v_found);
  end if;

  -- The rules of each table are exactly the ones it has today. The text is
  -- deparsed in a block that is always undone, with search_path pinned inside
  -- it, so it does not depend on the session's search_path. The variable keeps
  -- its value when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(w.tbl, ', ' order by w.tbl) into v_found
      from (values
         ('bins', 'ceda1960092e8166a9bf0841472487e7'),
         ('custom_field_definitions', '2f46b34d956902f410047fbadd10d680'),
         ('customer_users', '7d5df7f9708a5e6ac3b1b2a1e7543ef6'),
         ('exception_evidence', '317dda7ccfe4b4115566ac75e302ff52'),
         ('idempotency_keys', '416342c53956c8f8c94487e676373806'),
         ('item_display_group_members', '901a1ad68a50526977e22428988782b2'),
         ('procedure_categories', 'b46691fd8bb73fe0047a136d22834dd0'),
         ('procedure_videos', '263eb3a49a0734f32bb61023ac4edecd'),
         ('receipt_lines', 'b32172912160f10bfa24e92f3f7b0d03'),
         ('size_count_sessions', '4a988bdc7821bd6020aba1e476bc2519'),
         ('size_count_training_samples', 'b9f78aaf748042309ffe67590f2544f1'),
         ('size_scale_values', '843593ea8bf70c6729c4b394637e49aa')) as w(tbl, want)
     where w.want is distinct from (
                    select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                              || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                    from unnest(pol.polroles) x)
                              || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                              || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
                      from pg_policy pol
                     where pol.polrelid = to_regclass('public.' || w.tbl));
    raise exception using errcode = 'XXG04', message = 'undo';
  exception when sqlstate 'XXG04' then
    null;
  end;
  if v_found is not null then
    v_bad := v_bad || format(' rules drifted on: %s;', v_found);
  end if;

  -- The helper and the readiness check, as 0571 created them (md5(prosrc), two
  -- halves each) and the grant a signed-in request needs, read from the ACL.
  select md5(p.prosrc) as got, p.prosecdef as definer, pg_get_userbyid(p.proowner) as owner,
         coalesce(array_to_string(p.proconfig, ','), '-') as cfg
    into r
    from pg_proc p
   where p.oid = to_regprocedure('gate.session_meets_mfa()');
  if not found then
    v_bad := v_bad || ' gate.session_meets_mfa() missing;';
  else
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
  select md5(p.prosrc) as got, p.prosecdef as definer, pg_get_userbyid(p.proowner) as owner,
         coalesce(array_to_string(p.proconfig, ','), '-') as cfg
    into r
    from pg_proc p
   where p.oid = to_regprocedure('gate.factor_read_state()');
  if not found then
    v_bad := v_bad || ' gate.factor_read_state() missing;';
  elsif r.got <> ('452c02e2416cd29e' || '84551e5338a3dee4') or not r.definer
        or r.owner <> 'postgres' or r.cfg <> 'search_path=""' then
    v_bad := v_bad || format(' gate.factor_read_state() drifted (md5 %s, definer %s, owner %s, config %s);',
                             r.got, r.definer, r.owner, r.cfg);
  end if;
  if to_regnamespace('gate') is null
     or not has_schema_privilege('authenticated', 'gate', 'usage') then
    v_bad := v_bad || ' authenticated holds no USAGE on schema gate;';
  end if;

  if v_bad <> '' then
    raise exception 'aal2_gate_g04_preflight:%', v_bad using errcode = '55000', hint = 'aal2_gate_g04_preflight';
  end if;
end
$pre_aal2_gate_g04_a$;

-- The helper can read the factor table: gate.factor_read_state() answers 'ok'.
-- Run in a subtransaction that is always undone (releasing its read lock); the
-- variable keeps its value. A busy table (55P03) is raised as it is.
do $pre_aal2_gate_g04_b$
declare
  v_state text;
begin
  begin
    v_state := gate.factor_read_state();
    raise exception using errcode = 'XXG04', message = 'undo';
  exception
    when sqlstate 'XXG04' then
      null;
    when lock_not_available then
      raise;
    when others then
      v_state := 'error ' || sqlstate;
  end;
  if v_state is distinct from 'ok' then
    raise exception 'aal2_gate_g04_preflight: gate.factor_read_state() answered %', coalesce(v_state, 'null')
      using errcode = '55000', hint = 'aal2_gate_g04_preflight';
  end if;
end
$pre_aal2_gate_g04_b$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * the tables of this file: ACCESS EXCLUSIVE (the rules);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
do $lock_aal2_gate_g04$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.bins, public.custom_field_definitions, public.customer_users, public.exception_evidence, public.idempotency_keys, public.item_display_group_members, public.procedure_categories, public.procedure_videos, public.receipt_lines, public.size_count_sessions, public.size_count_training_samples, public.size_scale_values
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
end $lock_aal2_gate_g04$;

-- ═══ 2. The rules ═══════════════════════════════════════════════════════════
create policy aal2_gate on public.bins
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.custom_field_definitions
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.customer_users
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.exception_evidence
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.idempotency_keys
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.item_display_group_members
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.procedure_categories
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.procedure_videos
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.receipt_lines
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.size_count_sessions
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.size_count_training_samples
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.size_scale_values
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_aal2_gate_g04_a$
declare
  v_bad   text := '';
  v_found text;
begin
  -- The rules of each table, deparsed as in the preflight.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(w.tbl, ', ' order by w.tbl) into v_found
      from (values
         ('bins', 'dc6107f7b73e71f8794ce220e12f1f0c'),
         ('custom_field_definitions', 'c76f52971265ce6cf423c8a74e7b0f79'),
         ('customer_users', '8d88be606e674d818c5dfd63a1519336'),
         ('exception_evidence', 'ddd126902e28253941b6eb22fb55db86'),
         ('idempotency_keys', '1f1222f1a1a8597b946a5a24c64efeff'),
         ('item_display_group_members', 'a45156c57b73d3e53074407ac61b13b3'),
         ('procedure_categories', '26f473272a8f1afae3ee0499cf13d348'),
         ('procedure_videos', '3190506b4f8a15ccd04b8b56bf76cfe8'),
         ('receipt_lines', '4146e722d86cc6ddc40311289923e0db'),
         ('size_count_sessions', 'aa1d9d11aa05f94c7e77385f320258ea'),
         ('size_count_training_samples', '2120c135e28108936bf2f69202c926bd'),
         ('size_scale_values', '2d42ec555a30789d9799600e4f5ef236')) as w(tbl, want)
     where w.want is distinct from (
                    select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                              || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                    from unnest(pol.polroles) x)
                              || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                              || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
                      from pg_policy pol
                     where pol.polrelid = to_regclass('public.' || w.tbl));
    raise exception using errcode = 'XXG04', message = 'undo';
  exception when sqlstate 'XXG04' then
    null;
  end;
  if v_found is not null then
    v_bad := v_bad || format(' rules drifted on: %s;', v_found);
  end if;

  -- Row level security as before.
  select string_agg(w.tbl, ', ' order by w.tbl) into v_found
    from (values
         ('bins'),
         ('custom_field_definitions'),
         ('customer_users'),
         ('exception_evidence'),
         ('idempotency_keys'),
         ('item_display_group_members'),
         ('procedure_categories'),
         ('procedure_videos'),
         ('receipt_lines'),
         ('size_count_sessions'),
         ('size_count_training_samples'),
         ('size_scale_values')) as w(tbl)
    left join pg_class c on c.oid = to_regclass('public.' || w.tbl)
   where c.oid is null or not c.relrowsecurity or c.relforcerowsecurity;
  if v_found is not null then
    v_bad := v_bad || format(' row level security drifted on: %s;', v_found);
  end if;

  if not ('authenticated=X/postgres' = any (select unnest(p.proacl)::text from pg_proc p where p.oid = 'gate.session_meets_mfa()'::regprocedure))
     or not has_schema_privilege('authenticated', 'gate', 'usage') then
    v_bad := v_bad || ' the helper is not callable by authenticated;';
  end if;

  if v_bad <> '' then
    raise exception 'aal2_gate_g04_postcheck:%', v_bad using errcode = '55000', hint = 'aal2_gate_g04_postcheck';
  end if;
end
$post_aal2_gate_g04_a$;

-- The helper still reads the factor table: gate.factor_read_state() answers 'ok'.
do $post_aal2_gate_g04_b$
declare
  v_state text;
begin
  begin
    v_state := gate.factor_read_state();
    raise exception using errcode = 'XXG04', message = 'undo';
  exception
    when sqlstate 'XXG04' then
      null;
    when lock_not_available then
      raise;
    when others then
      v_state := 'error ' || sqlstate;
  end;
  if v_state is distinct from 'ok' then
    raise exception 'aal2_gate_g04_postcheck: gate.factor_read_state() answered %', coalesce(v_state, 'null')
      using errcode = '55000', hint = 'aal2_gate_g04_postcheck';
  end if;
end
$post_aal2_gate_g04_b$;

reset lock_timeout;
