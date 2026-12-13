-- 0597_quiet_rows_03_need_the_authenticator_code.sql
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
-- on: public.ai_chat_sessions, public.customer_catalog, public.cycle_count_ai_scans, public.exception_sync_state, public.export_presets, public.lot_pick_events, public.mfa_recovery_codes, public.price_list_items, public.price_lists, public.return_exchange_lines, public.saved_views, public.size_count_events.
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
--   1. Preflight (55000, hint aal2_gate_g03_preflight): each table is a plain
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
--   4. Post-check (55000, hint aal2_gate_g03_postcheck): the rules of each table are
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
-- scripts/db-concurrency/0597_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint aal2_gate_g03_preflight: drift, or a second run; nothing applied.
-- 55000 hint aal2_gate_g03_postcheck: the file did not leave the intended
--   state; nothing applied.
-- 55P03: a table stayed busy (or the 900 ms cap); run it again.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Plain statements only (no dynamic SQL beside a catalog read).
do $pre_aal2_gate_g03_a$
declare
  v_bad   text := '';
  v_found text;
  r       record;
begin
  -- The tables: present, plain tables, row level security on and not forced,
  -- owned by postgres.
  select string_agg(w.tbl, ', ' order by w.tbl) into v_found
    from (values
         ('ai_chat_sessions'),
         ('customer_catalog'),
         ('cycle_count_ai_scans'),
         ('exception_sync_state'),
         ('export_presets'),
         ('lot_pick_events'),
         ('mfa_recovery_codes'),
         ('price_list_items'),
         ('price_lists'),
         ('return_exchange_lines'),
         ('saved_views'),
         ('size_count_events')) as w(tbl)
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
   where pol.polrelid = any (array[to_regclass('public.ai_chat_sessions'), to_regclass('public.customer_catalog'), to_regclass('public.cycle_count_ai_scans'), to_regclass('public.exception_sync_state'), to_regclass('public.export_presets'), to_regclass('public.lot_pick_events'), to_regclass('public.mfa_recovery_codes'), to_regclass('public.price_list_items'), to_regclass('public.price_lists'), to_regclass('public.return_exchange_lines'), to_regclass('public.saved_views'), to_regclass('public.size_count_events')])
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
         ('ai_chat_sessions', '1ed5cf0fc0070032edacb1d9ac5f8e7d'),
         ('customer_catalog', '106f3322d6ba5aa816221a0641cd4de7'),
         ('cycle_count_ai_scans', '38a979d625554040c64f8ef2df429a10'),
         ('exception_sync_state', '4e7ab1233c5aa42fee59caff48eb8073'),
         ('export_presets', '90eae3c0300a2f88329b42dd79602cd5'),
         ('lot_pick_events', 'a417ba1319ec867b763137d22617f209'),
         ('mfa_recovery_codes', '79cfb6279b1b1390cdbb23168b9ff955'),
         ('price_list_items', '2d6a021bfbcceae80c2aa6bcd7318a6e'),
         ('price_lists', 'd2ea804df6e4cbd9683b0ad56fea3b3c'),
         ('return_exchange_lines', '7885e275f4f4d3981d5758816679e262'),
         ('saved_views', '8206e034a551650ab3069fcf534da1f1'),
         ('size_count_events', '0d5e3eff0127eaecd2802a9a05f5009f')) as w(tbl, want)
     where w.want is distinct from (
                    select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                              || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                    from unnest(pol.polroles) x)
                              || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                              || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
                      from pg_policy pol
                     where pol.polrelid = to_regclass('public.' || w.tbl));
    raise exception using errcode = 'XXG03', message = 'undo';
  exception when sqlstate 'XXG03' then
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
    raise exception 'aal2_gate_g03_preflight:%', v_bad using errcode = '55000', hint = 'aal2_gate_g03_preflight';
  end if;
end
$pre_aal2_gate_g03_a$;

-- The helper can read the factor table: gate.factor_read_state() answers 'ok'.
-- Run in a subtransaction that is always undone (releasing its read lock); the
-- variable keeps its value. A busy table (55P03) is raised as it is.
do $pre_aal2_gate_g03_b$
declare
  v_state text;
begin
  begin
    v_state := gate.factor_read_state();
    raise exception using errcode = 'XXG03', message = 'undo';
  exception
    when sqlstate 'XXG03' then
      null;
    when lock_not_available then
      raise;
    when others then
      v_state := 'error ' || sqlstate;
  end;
  if v_state is distinct from 'ok' then
    raise exception 'aal2_gate_g03_preflight: gate.factor_read_state() answered %', coalesce(v_state, 'null')
      using errcode = '55000', hint = 'aal2_gate_g03_preflight';
  end if;
end
$pre_aal2_gate_g03_b$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * the tables of this file: ACCESS EXCLUSIVE (the rules);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
do $lock_aal2_gate_g03$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.ai_chat_sessions, public.customer_catalog, public.cycle_count_ai_scans, public.exception_sync_state, public.export_presets, public.lot_pick_events, public.mfa_recovery_codes, public.price_list_items, public.price_lists, public.return_exchange_lines, public.saved_views, public.size_count_events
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
end $lock_aal2_gate_g03$;

-- ═══ 2. The rules ═══════════════════════════════════════════════════════════
create policy aal2_gate on public.ai_chat_sessions
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.customer_catalog
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.cycle_count_ai_scans
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.exception_sync_state
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.export_presets
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.lot_pick_events
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.mfa_recovery_codes
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.price_list_items
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.price_lists
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.return_exchange_lines
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.saved_views
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.size_count_events
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_aal2_gate_g03_a$
declare
  v_bad   text := '';
  v_found text;
begin
  -- The rules of each table, deparsed as in the preflight.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(w.tbl, ', ' order by w.tbl) into v_found
      from (values
         ('ai_chat_sessions', 'c2cd89b86f36a55d1bd56cdf72bcb3e8'),
         ('customer_catalog', 'b067f2a0066864457ae8f421194297d1'),
         ('cycle_count_ai_scans', 'd19b753fab4d83b9dcd0b9b398f0bc98'),
         ('exception_sync_state', '41e8fcaab11d7e3ba518c4ac2ab26b04'),
         ('export_presets', '0b16c42c9816a51fce5732a53a1de704'),
         ('lot_pick_events', '0eb90fe42cd5ee0d1df04c095abe68b2'),
         ('mfa_recovery_codes', 'f299d4933d996d19a5e64062c8fcfdad'),
         ('price_list_items', 'f2dc5b741a710dd4264bf203f99994e3'),
         ('price_lists', '5f7b8200a55bd8b996f28ec3e3d71d16'),
         ('return_exchange_lines', 'bd6c4db4878297f932a659ef51b82b71'),
         ('saved_views', 'd8b88be76b5b49178589d8a83557b6c6'),
         ('size_count_events', 'd4159244d90c963e28a72a1515e802c3')) as w(tbl, want)
     where w.want is distinct from (
                    select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                              || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                    from unnest(pol.polroles) x)
                              || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                              || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
                      from pg_policy pol
                     where pol.polrelid = to_regclass('public.' || w.tbl));
    raise exception using errcode = 'XXG03', message = 'undo';
  exception when sqlstate 'XXG03' then
    null;
  end;
  if v_found is not null then
    v_bad := v_bad || format(' rules drifted on: %s;', v_found);
  end if;

  -- Row level security as before.
  select string_agg(w.tbl, ', ' order by w.tbl) into v_found
    from (values
         ('ai_chat_sessions'),
         ('customer_catalog'),
         ('cycle_count_ai_scans'),
         ('exception_sync_state'),
         ('export_presets'),
         ('lot_pick_events'),
         ('mfa_recovery_codes'),
         ('price_list_items'),
         ('price_lists'),
         ('return_exchange_lines'),
         ('saved_views'),
         ('size_count_events')) as w(tbl)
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
    raise exception 'aal2_gate_g03_postcheck:%', v_bad using errcode = '55000', hint = 'aal2_gate_g03_postcheck';
  end if;
end
$post_aal2_gate_g03_a$;

-- The helper still reads the factor table: gate.factor_read_state() answers 'ok'.
do $post_aal2_gate_g03_b$
declare
  v_state text;
begin
  begin
    v_state := gate.factor_read_state();
    raise exception using errcode = 'XXG03', message = 'undo';
  exception
    when sqlstate 'XXG03' then
      null;
    when lock_not_available then
      raise;
    when others then
      v_state := 'error ' || sqlstate;
  end;
  if v_state is distinct from 'ok' then
    raise exception 'aal2_gate_g03_postcheck: gate.factor_read_state() answered %', coalesce(v_state, 'null')
      using errcode = '55000', hint = 'aal2_gate_g03_postcheck';
  end if;
end
$post_aal2_gate_g03_b$;

reset lock_timeout;
