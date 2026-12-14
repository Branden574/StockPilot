-- 0601_quiet_rows_07_need_the_authenticator_code.sql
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
-- on: public.api_keys, public.bundles, public.connection_sync_log, public.cycle_count_lines, public.exception_occurrences, public.integration_endpoints, public.maintenance_request_attachments, public.notification_preferences, public.organization_invites, public.po_import_lines, public.product_groups, public.purchase_order_items.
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
--   1. Preflight (55000, hint aal2_gate_g07_preflight): each table is a plain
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
--   4. Post-check (55000, hint aal2_gate_g07_postcheck): the rules of each table are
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
-- scripts/db-concurrency/0601_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint aal2_gate_g07_preflight: drift, or a second run; nothing applied.
-- 55000 hint aal2_gate_g07_postcheck: the file did not leave the intended
--   state; nothing applied.
-- 55P03: a table stayed busy (or the 900 ms cap); run it again.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Plain statements only (no dynamic SQL beside a catalog read).
do $pre_aal2_gate_g07_a$
declare
  v_bad   text := '';
  v_found text;
  r       record;
begin
  -- The tables: present, plain tables, row level security on and not forced,
  -- owned by postgres.
  select string_agg(w.tbl, ', ' order by w.tbl) into v_found
    from (values
         ('api_keys'),
         ('bundles'),
         ('connection_sync_log'),
         ('cycle_count_lines'),
         ('exception_occurrences'),
         ('integration_endpoints'),
         ('maintenance_request_attachments'),
         ('notification_preferences'),
         ('organization_invites'),
         ('po_import_lines'),
         ('product_groups'),
         ('purchase_order_items')) as w(tbl)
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
   where pol.polrelid = any (array[to_regclass('public.api_keys'), to_regclass('public.bundles'), to_regclass('public.connection_sync_log'), to_regclass('public.cycle_count_lines'), to_regclass('public.exception_occurrences'), to_regclass('public.integration_endpoints'), to_regclass('public.maintenance_request_attachments'), to_regclass('public.notification_preferences'), to_regclass('public.organization_invites'), to_regclass('public.po_import_lines'), to_regclass('public.product_groups'), to_regclass('public.purchase_order_items')])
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
         ('api_keys', 'c0c1595ed3f34e171721c1e0e5e55a7d'),
         ('bundles', '8a31b015b30ae3398acf2041d71b4fa7'),
         ('connection_sync_log', '3095dd5d118d1c8699b10874a8deabba'),
         ('cycle_count_lines', '8221307d117489389258a6bf460a0d72'),
         ('exception_occurrences', '7e9ce38c04209bd39a38323be1d4b746'),
         ('integration_endpoints', 'bed412d232747b1b4b6e9b06208f2c02'),
         ('maintenance_request_attachments', '0752bce18ac1bf123cb556fc403c07b0'),
         ('notification_preferences', 'b41faa0f542b6956cf937da127aabdf8'),
         ('organization_invites', '05dd5cd76631a37e0a862094bb67abd2'),
         ('po_import_lines', '07c1d59bcde98b5ae97fb311da898575'),
         ('product_groups', '387f8208518029030a1da16a893811c8'),
         ('purchase_order_items', '1d18e6fa97413f42790630dfae58067b')) as w(tbl, want)
     where w.want is distinct from (
                    select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                              || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                    from unnest(pol.polroles) x)
                              || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                              || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
                      from pg_policy pol
                     where pol.polrelid = to_regclass('public.' || w.tbl));
    raise exception using errcode = 'XXG07', message = 'undo';
  exception when sqlstate 'XXG07' then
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
    raise exception 'aal2_gate_g07_preflight:%', v_bad using errcode = '55000', hint = 'aal2_gate_g07_preflight';
  end if;
end
$pre_aal2_gate_g07_a$;

-- The helper can read the factor table: gate.factor_read_state() answers 'ok'.
-- Run in a subtransaction that is always undone (releasing its read lock); the
-- variable keeps its value. A busy table (55P03) is raised as it is.
do $pre_aal2_gate_g07_b$
declare
  v_state text;
begin
  begin
    v_state := gate.factor_read_state();
    raise exception using errcode = 'XXG07', message = 'undo';
  exception
    when sqlstate 'XXG07' then
      null;
    when lock_not_available then
      raise;
    when others then
      v_state := 'error ' || sqlstate;
  end;
  if v_state is distinct from 'ok' then
    raise exception 'aal2_gate_g07_preflight: gate.factor_read_state() answered %', coalesce(v_state, 'null')
      using errcode = '55000', hint = 'aal2_gate_g07_preflight';
  end if;
end
$pre_aal2_gate_g07_b$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * the tables of this file: ACCESS EXCLUSIVE (the rules);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
do $lock_aal2_gate_g07$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.api_keys, public.bundles, public.connection_sync_log, public.cycle_count_lines, public.exception_occurrences, public.integration_endpoints, public.maintenance_request_attachments, public.notification_preferences, public.organization_invites, public.po_import_lines, public.product_groups, public.purchase_order_items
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
end $lock_aal2_gate_g07$;

-- ═══ 2. The rules ═══════════════════════════════════════════════════════════
create policy aal2_gate on public.api_keys
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.bundles
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.connection_sync_log
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.cycle_count_lines
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.exception_occurrences
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.integration_endpoints
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.maintenance_request_attachments
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.notification_preferences
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.organization_invites
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.po_import_lines
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.product_groups
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

create policy aal2_gate on public.purchase_order_items
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_aal2_gate_g07_a$
declare
  v_bad   text := '';
  v_found text;
begin
  -- The rules of each table, deparsed as in the preflight.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(w.tbl, ', ' order by w.tbl) into v_found
      from (values
         ('api_keys', '7841e656949714b8a82de850729b4ad1'),
         ('bundles', '6e46ccfa00663c50733a8753abd998f4'),
         ('connection_sync_log', 'ac791a48200f469773124eef4c6438f9'),
         ('cycle_count_lines', '91483d99db1eddef41854d2526c2b68e'),
         ('exception_occurrences', '83f94343cd89d1195888e1052eaf9920'),
         ('integration_endpoints', 'c8c991e302d2d55adf4851046639395e'),
         ('maintenance_request_attachments', '910c91104a874037f1a1002747e5469a'),
         ('notification_preferences', 'b03de59b91e71cc9cec139c64460d6d8'),
         ('organization_invites', '39b00748b68cadea1a6d4b7942dd4ef6'),
         ('po_import_lines', 'aa7b129c22d4287031c087fd119c91ed'),
         ('product_groups', '4e487e6b4eadba55b2c2388fe5a3c235'),
         ('purchase_order_items', 'f1ec13aeb476d18e0c18295956849ae5')) as w(tbl, want)
     where w.want is distinct from (
                    select md5(string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                              || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                                    from unnest(pol.polroles) x)
                              || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                              || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname))
                      from pg_policy pol
                     where pol.polrelid = to_regclass('public.' || w.tbl));
    raise exception using errcode = 'XXG07', message = 'undo';
  exception when sqlstate 'XXG07' then
    null;
  end;
  if v_found is not null then
    v_bad := v_bad || format(' rules drifted on: %s;', v_found);
  end if;

  -- Row level security as before.
  select string_agg(w.tbl, ', ' order by w.tbl) into v_found
    from (values
         ('api_keys'),
         ('bundles'),
         ('connection_sync_log'),
         ('cycle_count_lines'),
         ('exception_occurrences'),
         ('integration_endpoints'),
         ('maintenance_request_attachments'),
         ('notification_preferences'),
         ('organization_invites'),
         ('po_import_lines'),
         ('product_groups'),
         ('purchase_order_items')) as w(tbl)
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
    raise exception 'aal2_gate_g07_postcheck:%', v_bad using errcode = '55000', hint = 'aal2_gate_g07_postcheck';
  end if;
end
$post_aal2_gate_g07_a$;

-- The helper still reads the factor table: gate.factor_read_state() answers 'ok'.
do $post_aal2_gate_g07_b$
declare
  v_state text;
begin
  begin
    v_state := gate.factor_read_state();
    raise exception using errcode = 'XXG07', message = 'undo';
  exception
    when sqlstate 'XXG07' then
      null;
    when lock_not_available then
      raise;
    when others then
      v_state := 'error ' || sqlstate;
  end;
  if v_state is distinct from 'ok' then
    raise exception 'aal2_gate_g07_postcheck: gate.factor_read_state() answered %', coalesce(v_state, 'null')
      using errcode = '55000', hint = 'aal2_gate_g07_postcheck';
  end if;
end
$post_aal2_gate_g07_b$;

reset lock_timeout;
