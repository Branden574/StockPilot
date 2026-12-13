-- 0575_unused_table_and_bucket_writes.sql
--
-- Write rules complete, slice G (docket S11): five tables and one storage
-- bucket that no app, no phone build and no database function writes as a
-- signed-in member lose their member write rules and the matching API-role
-- privileges. Nothing a person does in the web app or on the phone changes.
-- No stored row, no bucket row and no stored object is changed or removed.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (block $pre575$): refuse (55000, nothing applied) unless every
--    policy this file drops is exactly what it was written against (md5 of
--    command, roles and deparsed expressions), the five tables carry no
--    other write-capable policy and the bucket no other write-capable rule,
--    the roles that must keep working still hold their privileges (a
--    lock-out guard: authenticated and anon keep SELECT, service_role keeps
--    SELECT, INSERT, UPDATE and DELETE, on each table), and the two API
--    roles still hold INSERT, UPDATE and DELETE on each table (a second run
--    stops at the policies). Hints: unused_writes_preflight,
--    unused_writes_lockout_guard.
-- 1. Lock prelude (see LOCKS).
-- 2. The member write rules of import_jobs, inventory_stock, putaway_moves,
--    size_count_adjustments and tolerance_profiles are dropped; their SELECT
--    rules stay word for word and are not touched.
-- 3. INSERT, UPDATE and DELETE are revoked from anon and authenticated on
--    those five tables (SELECT is kept for both).
-- 4. Post-check (block $post575$): each table keeps row level security, has
--    exactly its SELECT policy and no INSERT, UPDATE or DELETE privilege for
--    an API role, keeps SELECT for both, and the server's own role keeps all
--    four privileges.
-- 5. The "size-count-training org write" and "size-count-training manager
--    delete" policies on storage.objects are dropped, last (storage policy
--    order guard, since 0375); the bucket keeps its read rule.
--
-- ── WHY NOTHING THE APPS DO CHANGES (callers read 2026-12-13 on 0572) ─────
-- import_jobs, tolerance_profiles, size_count_adjustments: no file in apps/,
-- packages/, scripts/ or integrations/ writes or reads them (the module
-- registry names size_count_adjustments as owned metadata, and the
-- relationship snapshot lists all three), and no database function or
-- trigger of any schema mentions them. inventory_stock and putaway_moves:
-- the only writer in the database is putaway_transfer, executable by
-- service_role only; the only file naming the tables is a service-role
-- teardown script and a comment. size-count-training: the web service writes
-- and reads the bucket with the service-role client only
-- (services/size-counts.ts); the phone's size scanner was removed (#178) and
-- no phone code names the bucket. The default roles that could use the rules
-- directly were authenticated (every rule) and anon (privileges only; its
-- rules never applied). Shipments, shipment_lines and outbox_events already
-- give the API roles no write privilege (0420, 0547), and cycle-count-scans
-- has had no write rule since 0512; this file leaves them alone.
--
-- ── GRANTS (decided for every object this file touches) ───────────────────
-- Five tables: anon and authenticated lose INSERT, UPDATE and DELETE and keep
-- SELECT; postgres and service_role are not touched. storage.objects keeps
-- Supabase's own privileges. No function is created or changed.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- Every policy statement takes ACCESS EXCLUSIVE on its table and, through
-- supautils, on every table supautils.policy_grants lists for this role.
-- The prelude (1) takes all of those at once, NOWAIT, retrying up to 40
-- times with a 50 to 150 ms pause that holds nothing (the 0514 pattern);
-- after it no statement takes a new table lock. REVOKE takes no table lock.
-- lock_timeout 900 ms (below deadlock_timeout) bounds anything unforeseen:
-- 55P03 and nothing applied, run it again. Push off-peak. Measured by
-- scripts/db-concurrency/0575_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 with a hint above (nothing applied) or 55P03 (busy after 40
-- attempts). Never 40001 or 40P01 (PostgREST retries those forever, 0367).
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: rules and privileges only. No row is read for change or written.
-- Revert: sec-1212/s11g/0575_revert.sql (outside the repository).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre575$
declare
  v_bad  text := '';
  v_lock text := '';
  r      record;
begin
  -- Policies, deparsed in a block that is always undone (deparsing a policy
  -- that reads another table takes ACCESS SHARE on it until the transaction
  -- ends), with search_path pinned inside it so the text does not depend on
  -- the session's. Variables keep their values when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    for r in
      select coalesce(v.tbl, g.tbl) as tbl, coalesce(v.pol, g.pol) as pol, v.want, g.got
        from (values
          ('public.import_jobs', 'import_jobs_select', 'b31dba6de2591274c39d04351ff37dc3'),
          ('public.import_jobs', 'import_jobs_write', '66016add7a31b81dc31c63afc625fc41'),
          ('public.inventory_stock', 'inventory_stock_select', 'bf24872526e7bd4e8dc2b2f9c20d567b'),
          ('public.inventory_stock', 'inventory_stock_write', '9a7869c5a6c650f210c8dc5721fcaa20'),
          ('public.putaway_moves', 'putaway_moves_select', 'e4a0d7b19f45dcdac5b978314294c4d7'),
          ('public.putaway_moves', 'putaway_moves_write', '4b0c25ccea3eeb23a8cb1a2c7fcc3806'),
          ('public.size_count_adjustments', 'size_count_adjustments_insert', 'e4d4f1162b18c334f6cc33741024492c'),
          ('public.size_count_adjustments', 'size_count_adjustments_select', 'ec9843bc847d37631ad8712db93ffd79'),
          ('public.tolerance_profiles', 'tolerance_profiles_select', 'e72bc145c430042f2fbd64d2c697130b'),
          ('public.tolerance_profiles', 'tolerance_profiles_write', '2f19987206f8d46215c18920a07f6ebf'),
          ('storage.objects', 'size-count-training manager delete', 'a57791e6c79709be846fac3a2a49bc5e'),
          ('storage.objects', 'size-count-training org read', 'acea163bffff42b3bcb43abc5bd7b0d2'),
          ('storage.objects', 'size-count-training org write', '9216478607f08323b96df20fffefcd5b')
        ) v(tbl, pol, want)
        full join (
          select n.nspname || '.' || c.relname as tbl, pol.polname as pol,
                 md5(pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                     || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                           from unnest(pol.polroles) x)
                     || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '')
                     || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '')) as got
            from pg_policy pol join pg_class c on c.oid = pol.polrelid
            join pg_namespace n on n.oid = c.relnamespace
           where c.oid in ('public.import_jobs'::regclass, 'public.inventory_stock'::regclass,
                           'public.putaway_moves'::regclass, 'public.size_count_adjustments'::regclass,
                           'public.tolerance_profiles'::regclass)
              or (c.oid = 'storage.objects'::regclass and pol.polname like 'size-count-training%')
        ) g on g.tbl = v.tbl and g.pol = v.pol
    loop
      if r.want is null then
        v_bad := v_bad || format(' unexpected policy %s on %s;', r.pol, r.tbl);
      elsif r.got is distinct from r.want then
        v_bad := v_bad || format(' policy %s on %s drifted (%s);', r.pol, r.tbl, coalesce(r.got, 'missing'));
      end if;
    end loop;
    -- A write-capable rule on the bucket under another name (a rule whose text
    -- names the bucket).
    for r in
      select pol.polname
        from pg_policy pol
       where pol.polrelid = 'storage.objects'::regclass
         and pol.polcmd in ('a', 'w', 'd', '*')
         and pol.polname not like 'size-count-training%'
         and (coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') ~ 'size-count-training'
              or coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '') ~ 'size-count-training')
    loop
      v_bad := v_bad || format(' unexpected rule %s names the size-count-training bucket;', r.polname);
    end loop;

    raise exception using errcode = 'XX575', message = 'undo';
  exception when sqlstate 'XX575' then
    null;
  end;

  -- Privileges. Before: the API roles hold the three write privileges.
  for r in
    select t.t, x.role, x.priv
      from unnest(array['import_jobs', 'inventory_stock', 'putaway_moves',
                        'size_count_adjustments', 'tolerance_profiles']) t(t)
      cross join (values ('anon', 'INSERT'), ('anon', 'UPDATE'), ('anon', 'DELETE'),
                         ('authenticated', 'INSERT'), ('authenticated', 'UPDATE'),
                         ('authenticated', 'DELETE')) x(role, priv)
     where not has_table_privilege(x.role, format('public.%I', t.t), x.priv)
  loop
    v_bad := v_bad || format(' %s no longer holds %s on %s;', r.role, r.priv, r.t);
  end loop;
  -- Lock-out guard: the roles that must keep working.
  for r in
    select t.t, x.role, x.priv
      from unnest(array['import_jobs', 'inventory_stock', 'putaway_moves',
                        'size_count_adjustments', 'tolerance_profiles']) t(t)
      cross join (values ('anon', 'SELECT'), ('authenticated', 'SELECT'),
                         ('service_role', 'SELECT'), ('service_role', 'INSERT'),
                         ('service_role', 'UPDATE'), ('service_role', 'DELETE')) x(role, priv)
     where not has_table_privilege(x.role, format('public.%I', t.t), x.priv)
  loop
    v_lock := v_lock || format(' %s lacks %s on %s;', r.role, r.priv, r.t);
  end loop;

  if v_bad <> '' then
    raise exception 'unused_writes_preflight:%', v_bad
      using errcode = '55000', hint = 'unused_writes_preflight';
  end if;
  if v_lock <> '' then
    raise exception 'unused_writes_lockout_guard:%', v_lock
      using errcode = '55000', hint = 'unused_writes_lockout_guard';
  end if;
end
$pre575$;

-- ═══ 1. Lock prelude (see LOCKS) ════════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * the five tables and storage.objects: ACCESS EXCLUSIVE (their rule
--     statements);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
do $lock575$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.import_jobs, public.inventory_stock, public.putaway_moves,
                      public.size_count_adjustments, public.tolerance_profiles, storage.objects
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
end $lock575$;

-- ═══ 2. The member write rules of the five tables ═══════════════════════════
-- The SELECT rules stay (import_jobs_select, inventory_stock_select,
-- putaway_moves_select, size_count_adjustments_select,
-- tolerance_profiles_select). Row level security stays on, so a caller with a
-- privilege some later change gives it still meets no write rule.
drop policy import_jobs_write on public.import_jobs;
drop policy inventory_stock_write on public.inventory_stock;
drop policy putaway_moves_write on public.putaway_moves;
drop policy size_count_adjustments_insert on public.size_count_adjustments;
drop policy tolerance_profiles_write on public.tolerance_profiles;

-- ═══ 3. Privileges ══════════════════════════════════════════════════════════
revoke insert, update, delete on table public.import_jobs from anon, authenticated;
revoke insert, update, delete on table public.inventory_stock from anon, authenticated;
revoke insert, update, delete on table public.putaway_moves from anon, authenticated;
revoke insert, update, delete on table public.size_count_adjustments from anon, authenticated;
revoke insert, update, delete on table public.tolerance_profiles from anon, authenticated;

-- ═══ 4. Post-check ══════════════════════════════════════════════════════════
-- Before the storage policy statements: nothing but policy statements may
-- follow those (storage policy order guard). The two drops below have no IF
-- EXISTS, so a missing policy stops the file.
do $post575$
declare
  v_bad text := '';
  r     record;
begin
  for r in
    select t.t, c.relrowsecurity,
           (select string_agg(p.polname || ':' || p.polcmd::text, ',' order by p.polname)
              from pg_policy p where p.polrelid = c.oid) as pols
      from unnest(array['import_jobs', 'inventory_stock', 'putaway_moves',
                        'size_count_adjustments', 'tolerance_profiles']) t(t)
      join pg_class c on c.oid = format('public.%I', t.t)::regclass
  loop
    if not r.relrowsecurity then
      v_bad := v_bad || format(' %s lost row level security;', r.t);
    end if;
    if r.pols is distinct from r.t || '_select:r' then
      v_bad := v_bad || format(' the policies of %s are %s;', r.t, coalesce(r.pols, 'none'));
    end if;
    if has_table_privilege('anon', format('public.%I', r.t), 'INSERT, UPDATE, DELETE')
       or has_table_privilege('authenticated', format('public.%I', r.t), 'INSERT, UPDATE, DELETE') then
      v_bad := v_bad || format(' an API role still holds a write privilege on %s;', r.t);
    end if;
    if not (has_table_privilege('anon', format('public.%I', r.t), 'SELECT')
            and has_table_privilege('authenticated', format('public.%I', r.t), 'SELECT')
            and has_table_privilege('service_role', format('public.%I', r.t), 'SELECT')
            and has_table_privilege('service_role', format('public.%I', r.t), 'INSERT')
            and has_table_privilege('service_role', format('public.%I', r.t), 'UPDATE')
            and has_table_privilege('service_role', format('public.%I', r.t), 'DELETE')) then
      v_bad := v_bad || format(' %s lost a privilege it keeps;', r.t);
    end if;
  end loop;

  if v_bad <> '' then
    raise exception 'unused_writes_postcheck:%', v_bad
      using errcode = '55000', hint = 'unused_writes_postcheck';
  end if;
end
$post575$;

-- ═══ 5. The size-count-training storage rules, last ═════════════════════════
-- storage.objects policy statements come last in a migration, followed only
-- by more of them, bucket rows, their comments and the reset
-- (apps/web/src/server/services/storage-policy-order.guard.test.ts, since
-- 0375). The prelude already holds every lock, so the order changes no lock
-- and no wait. The read rule "size-count-training org read" stays.
drop policy "size-count-training org write" on storage.objects;
drop policy "size-count-training manager delete" on storage.objects;

reset lock_timeout;
