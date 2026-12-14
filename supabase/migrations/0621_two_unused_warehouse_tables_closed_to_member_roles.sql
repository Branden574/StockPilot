-- 0621_two_unused_warehouse_tables_closed_to_member_roles.sql
--
-- Grants only (docket S148): public.inventory_stock and public.putaway_moves
-- give the API roles (anon, authenticated) no privilege at all. Both tables
-- are read and written by the server's own role only (the one function that
-- touches them, putaway_transfer, is executable by service_role only).
-- Nothing a person does in the web app or on the phone changes. No stored row
-- is changed or removed. No policy statement is made: the row rules of both
-- tables (their SELECT rule and aal2_gate) stay exactly as they are, so the
-- recorded rule lists and their pins do not move.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (block $pre621$): refuse (55000, nothing applied) unless
--    a. the rules on the two tables are exactly the recorded ones (md5 of
--       command, roles and deparsed expressions: the two SELECT rules, 0575,
--       and aal2_gate, 0595), and no other rule exists on them;
--    b. both API roles still hold SELECT on both tables (a second run stops
--       here);
--    c. no caller-rights function other than putaway_transfer names either
--       table, no view or rewrite rule depends on either, no rule of another
--       table depends on either, and no foreign key points at either (any of
--       these would start failing for a member once the privilege is gone);
--       putaway_transfer is executable by no API role;
--    d. the lock-out guard: service_role holds SELECT, INSERT, UPDATE and
--       DELETE on both tables.
--    Hints: two_tables_closed_preflight, two_tables_closed_lockout_guard.
-- 1. REVOKE ALL on both tables from anon and authenticated (table and column
--    privileges). Before this file the two roles held SELECT only (0575
--    removed INSERT, UPDATE and DELETE), so the write privileges are already
--    gone; they are named again so the end state does not depend on that.
-- 2. Post-check (block $post621$): neither API role holds any table or column
--    privilege on either table; row level security is on; the rules are
--    unchanged; service_role keeps SELECT, INSERT, UPDATE and DELETE.
--
-- ── GRANTS (decided for every object this file touches) ───────────────────
-- Two tables: anon and authenticated lose every privilege; postgres and
-- service_role are not touched. No function, rule or trigger is created or
-- changed. Rows read through the server's own role (putaway_transfer, the
-- teardown script of the performance lab) are unaffected: a role with
-- BYPASSRLS needs no rule, and service_role keeps its four privileges.
--
-- ── FOREIGN KEYS ──────────────────────────────────────────────────────────
-- No foreign key points at either table, so no member insert into another
-- table checks a row of these two. Foreign keys that point out of them (to
-- organizations, warehouses, bins, inventory_items, user_profiles) are
-- enforced by the table owner's triggers, which need no privilege of the
-- member: deleting a bin or an item that still has rows here is refused with
-- the foreign key error, not a permission error (tested).
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- REVOKE takes no table lock (it changes the privilege list of the table's
-- catalog row; measured by scripts/db-concurrency/0621_migration_lock_footprint.sh).
-- There is no policy statement, so no ACCESS EXCLUSIVE lock and no policy_grants
-- lock either, and so no prelude. The preflight's rule deparse takes ACCESS
-- SHARE on the two tables inside a block it always undoes: only a session
-- holding ACCESS EXCLUSIVE on one of them (DDL) delays it. lock_timeout 900 ms
-- (below deadlock_timeout) bounds that: 55P03 and nothing applied, run it
-- again. Readers and writers of the tables are never waited for.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 with a hint above (nothing applied) or 55P03. Never 40001 or 40P01
-- (PostgREST retries those forever, 0367).
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: privileges only. No row is read for change or written.
-- Revert: sec-1212/s148/0621_revert.sql (outside the repository).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre621$
declare
  v_bad  text := '';
  v_lock text := '';
  r      record;
begin
  -- Rules, deparsed in a block that is always undone (deparsing a rule that
  -- reads another table takes ACCESS SHARE on it until the transaction ends),
  -- with search_path pinned inside it so the text does not depend on the
  -- session's. Variables keep their values when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    for r in
      select coalesce(v.tbl, g.tbl) as tbl, coalesce(v.pol, g.pol) as pol, v.want, g.got
        from (values
          ('public.inventory_stock', 'aal2_gate', 'aac62cbea110bf305e8d5f4d5cd2816f'),
          ('public.inventory_stock', 'inventory_stock_select', 'bf24872526e7bd4e8dc2b2f9c20d567b'),
          ('public.putaway_moves', 'aal2_gate', 'aac62cbea110bf305e8d5f4d5cd2816f'),
          ('public.putaway_moves', 'putaway_moves_select', 'e4a0d7b19f45dcdac5b978314294c4d7')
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
           where c.oid in ('public.inventory_stock'::regclass, 'public.putaway_moves'::regclass)
        ) g on g.tbl = v.tbl and g.pol = v.pol
    loop
      if r.want is null then
        v_bad := v_bad || format(' unexpected rule %s on %s;', r.pol, r.tbl);
      elsif r.got is distinct from r.want then
        v_bad := v_bad || format(' rule %s on %s drifted (%s);', r.pol, r.tbl, coalesce(r.got, 'missing'));
      end if;
    end loop;

    raise exception using errcode = 'XX621', message = 'undo';
  exception when sqlstate 'XX621' then
    null;
  end;

  -- Privileges. Before: both API roles hold SELECT (a second run stops here).
  for r in
    select t.t, x.role
      from unnest(array['inventory_stock', 'putaway_moves']) t(t)
      cross join (values ('anon'), ('authenticated')) x(role)
     where not has_table_privilege(x.role, format('public.%I', t.t), 'SELECT')
  loop
    v_bad := v_bad || format(' %s no longer holds SELECT on %s;', r.role, r.t);
  end loop;

  -- Readers other than the server's own role. A caller-rights function, a
  -- view, a rewrite rule or a rule of another table that names either table
  -- would start failing for a member when the privilege goes.
  for r in
    select n.nspname || '.' || p.proname as fn
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_%'
       and p.prokind in ('f', 'p')
       and not p.prosecdef
       and p.prosrc ~* '\m(inventory_stock|putaway_moves)\M'
       and not (n.nspname = 'public' and p.proname = 'putaway_transfer')
  loop
    v_bad := v_bad || format(' caller-rights function %s names a table;', r.fn);
  end loop;
  for r in
    select distinct d.objid, d.refobjid::regclass as t
      from pg_depend d
      join pg_rewrite w on w.oid = d.objid
     where d.classid = 'pg_rewrite'::regclass
       and d.refobjid in ('public.inventory_stock'::regclass, 'public.putaway_moves'::regclass)
       and w.ev_class not in ('public.inventory_stock'::regclass, 'public.putaway_moves'::regclass)
  loop
    v_bad := v_bad || format(' a view or rewrite rule depends on %s;', r.t);
  end loop;
  for r in
    select distinct d.refobjid::regclass as t
      from pg_depend d
      join pg_policy p on p.oid = d.objid
     where d.classid = 'pg_policy'::regclass
       and d.refobjid in ('public.inventory_stock'::regclass, 'public.putaway_moves'::regclass)
       and p.polrelid not in ('public.inventory_stock'::regclass, 'public.putaway_moves'::regclass)
  loop
    v_bad := v_bad || format(' a rule of another table depends on %s;', r.t);
  end loop;
  for r in
    select conrelid::regclass as child, confrelid::regclass as parent
      from pg_constraint
     where contype = 'f'
       and confrelid in ('public.inventory_stock'::regclass, 'public.putaway_moves'::regclass)
  loop
    v_bad := v_bad || format(' a foreign key of %s points at %s;', r.child, r.parent);
  end loop;
  -- The function's access list (X is the run privilege): neither API role,
  -- and not everyone, may hold it.
  if exists (
       select 1
         from pg_proc p
        where p.oid = 'public.putaway_transfer(uuid, uuid, uuid, uuid, numeric, text, text)'::regprocedure
          and array_to_string(coalesce(p.proacl, acldefault('f', p.proowner)), ',') ~ '(^|,)(anon|authenticated)?=X/') then
    v_bad := v_bad || ' an API role can run putaway_transfer;';
  end if;

  -- Lock-out guard: the role that must keep working.
  for r in
    select t.t, x.priv
      from unnest(array['inventory_stock', 'putaway_moves']) t(t)
      cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) x(priv)
     where not has_table_privilege('service_role', format('public.%I', t.t), x.priv)
  loop
    v_lock := v_lock || format(' service_role lacks %s on %s;', r.priv, r.t);
  end loop;

  if v_bad <> '' then
    raise exception 'two_tables_closed_preflight:%', v_bad
      using errcode = '55000', hint = 'two_tables_closed_preflight';
  end if;
  if v_lock <> '' then
    raise exception 'two_tables_closed_lockout_guard:%', v_lock
      using errcode = '55000', hint = 'two_tables_closed_lockout_guard';
  end if;
end
$pre621$;

-- ═══ 1. Privileges ══════════════════════════════════════════════════════════
revoke all on table public.inventory_stock from anon, authenticated;
revoke all on table public.putaway_moves from anon, authenticated;

-- ═══ 2. Post-check ══════════════════════════════════════════════════════════
do $post621$
declare
  v_bad text := '';
  r     record;
begin
  for r in
    select t.t, c.relrowsecurity,
           (select string_agg(p.polname || ':' || p.polcmd::text, ',' order by p.polname)
              from pg_policy p where p.polrelid = c.oid) as pols
      from unnest(array['inventory_stock', 'putaway_moves']) t(t)
      join pg_class c on c.oid = format('public.%I', t.t)::regclass
  loop
    if not r.relrowsecurity then
      v_bad := v_bad || format(' %s lost row level security;', r.t);
    end if;
    if r.pols is distinct from 'aal2_gate:*,' || r.t || '_select:r' then
      v_bad := v_bad || format(' the rules of %s are %s;', r.t, coalesce(r.pols, 'none'));
    end if;
    if exists (
         select 1
           from unnest(array['anon', 'authenticated']) ro(ro)
           cross join unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) pr(pr)
          where has_table_privilege(ro.ro, format('public.%I', r.t), pr.pr)
             or (pr.pr in ('SELECT', 'INSERT', 'UPDATE', 'REFERENCES')
                 and has_any_column_privilege(ro.ro, format('public.%I', r.t), pr.pr))) then
      v_bad := v_bad || format(' an API role still holds a privilege on %s;', r.t);
    end if;
    if not (has_table_privilege('service_role', format('public.%I', r.t), 'SELECT')
            and has_table_privilege('service_role', format('public.%I', r.t), 'INSERT')
            and has_table_privilege('service_role', format('public.%I', r.t), 'UPDATE')
            and has_table_privilege('service_role', format('public.%I', r.t), 'DELETE')) then
      v_bad := v_bad || format(' service_role lost a privilege on %s;', r.t);
    end if;
  end loop;

  if v_bad <> '' then
    raise exception 'two_tables_closed_postcheck:%', v_bad
      using errcode = '55000', hint = 'two_tables_closed_postcheck';
  end if;
end
$post621$;

reset lock_timeout;
