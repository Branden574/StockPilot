-- supabase/tests/aal2_gate_catalog.test.sql
-- pgTAP catalog guard for the session rule (gate.session_meets_mfa()).
--
-- A table is REACHABLE when it is a table of schema public with row level
-- security on, at least one PERMISSIVE rule that applies to authenticated (named
-- for it or for public), and a privilege held by authenticated that a request
-- can use (DELETE on the table, or SELECT, INSERT or UPDATE on any column).
-- Every reachable table must carry the session rule in one of two forms, or be
-- named in the explicit left-out list below with its reason:
--   * one RESTRICTIVE rule named aal2_gate, FOR ALL, TO authenticated, USING and
--     WITH CHECK  ( SELECT gate.session_meets_mfa() )  (the catalog's text), or
--   * the four-name form of the own-context tables: aal2_gate_select,
--     aal2_gate_insert, aal2_gate_update and aal2_gate_delete, each RESTRICTIVE,
--     TO authenticated, insert/update/delete asking exactly the same question
--     and select asking it with the table's own-row term in addition.
-- A table added later with row level security and a rule for signed-in
-- members, and no session rule, turns this file red until it is given the rule
-- or an entry in the list (with its reason).
--
-- The tables outside schema public that authenticated can reach are pinned by
-- name in the second list (each with its reason); a new one turns this red too.
--
-- G.  The catalog as it is. M.  Mutation controls (undone): a new table with no
-- rule, with a permissive rule, with a rule for public, with a widened rule,
-- with a rule for one command, with three of the four names, a table in the
-- left-out list, a table nobody can reach, and two of the real tables with their
-- rule altered or dropped.
-- Synthetic names only (zz_guard_*). begin/rollback: nothing leaks.

begin;
select plan(20);

-- The tables left out of the rule on purpose, with the reason. One row each.
create temp table leftout (tbl text primary key, reason text not null);
-- (none: every reachable table of schema public has the rule)

-- Reachable tables outside schema public, with the reason each is not asked here.
create temp table other_schemas (tbl text primary key, reason text not null);
insert into other_schemas values
  ('cron.job',              'the scheduler''s own table; its rule shows a role only its own jobs; no application data'),
  ('cron.job_run_details',  'the scheduler''s own table; its rule shows a role only its own runs; no application data'),
  ('realtime.messages',     'private channel authorization of 0570; the session rule is asked inside those rules, not added as a table rule'),
  ('storage.objects',       'stored files; its session rule is the single rule of its own migration');

-- The reachable tables of schema public with neither form of the rule and not
-- in the list p_leftout, comma separated; null when there are none.
create function pg_temp.offenders(p_leftout text[] default array[]::text[]) returns text language sql stable as $$
  with auth as (select oid from pg_roles where rolname = 'authenticated'),
  reach as (
    select c.oid, c.relname
      from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relrowsecurity
       and exists (select 1 from pg_policy p
                    where p.polrelid = c.oid and p.polpermissive
                      and (0 = any (p.polroles) or (select oid from auth) = any (p.polroles)))
       and (has_table_privilege('authenticated', c.oid, 'delete')
            or exists (select 1 from pg_attribute a
                        where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                          and (has_column_privilege('authenticated', c.oid, a.attnum, 'select')
                               or has_column_privilege('authenticated', c.oid, a.attnum, 'insert')
                               or has_column_privilege('authenticated', c.oid, a.attnum, 'update'))))
  ),
  r as (
    select p.polrelid, p.polname, p.polcmd, p.polpermissive, p.polroles,
           pg_get_expr(p.polqual, p.polrelid) as q, pg_get_expr(p.polwithcheck, p.polrelid) as w
      from pg_policy p
     where p.polname like 'aal2\_gate%'
  ),
  single as (
    select polrelid from r
     where polname = 'aal2_gate' and not polpermissive and polcmd = '*'
       and polroles = array[(select oid from auth)]
       and q = '( SELECT gate.session_meets_mfa() AS session_meets_mfa)'
       and w = '( SELECT gate.session_meets_mfa() AS session_meets_mfa)'
  ),
  four as (
    select polrelid from r
     where not polpermissive and polroles = array[(select oid from auth)]
       and ((polname = 'aal2_gate_select' and polcmd = 'r' and q like '%( SELECT gate.session_meets_mfa() AS session_meets_mfa)%')
         or (polname = 'aal2_gate_insert' and polcmd = 'a' and w = '( SELECT gate.session_meets_mfa() AS session_meets_mfa)')
         or (polname = 'aal2_gate_update' and polcmd = 'w' and q = '( SELECT gate.session_meets_mfa() AS session_meets_mfa)' and w = '( SELECT gate.session_meets_mfa() AS session_meets_mfa)')
         or (polname = 'aal2_gate_delete' and polcmd = 'd' and q like '%( SELECT gate.session_meets_mfa() AS session_meets_mfa)%'))
     group by polrelid having count(distinct polname) = 4
  )
  select string_agg(reach.relname, ',' order by reach.relname)
    from reach
   where reach.oid not in (select polrelid from single)
     and reach.oid not in (select polrelid from four)
     and reach.relname <> all (p_leftout)
$$;

-- The reachable tables outside schema public, comma separated.
create function pg_temp.other_reachable() returns text language sql stable as $$
  select string_agg(n.nspname || '.' || c.relname, ',' order by n.nspname, c.relname)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname not in ('public', 'pg_catalog', 'information_schema', 'pg_toast', 'auth', 'extensions', 'vault', 'graphql', 'graphql_public', 'pgbouncer', 'supabase_migrations', '_realtime', 'net', 'ledger', 'gate')
     and n.nspname not like 'pg\_temp%' and n.nspname not like 'pg\_toast%'
     and c.relkind in ('r', 'p') and c.relrowsecurity
     and exists (select 1 from pg_policy p
                  where p.polrelid = c.oid and p.polpermissive
                    and (0 = any (p.polroles) or (select oid from pg_roles where rolname = 'authenticated') = any (p.polroles)))
     and (has_table_privilege('authenticated', c.oid, 'delete')
          or exists (select 1 from pg_attribute a
                      where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                        and (has_column_privilege('authenticated', c.oid, a.attnum, 'select')
                             or has_column_privilege('authenticated', c.oid, a.attnum, 'insert')
                             or has_column_privilege('authenticated', c.oid, a.attnum, 'update'))))
$$;

-- A probe table reachable by authenticated, with the rule shape p_shape
-- ('none', 'single', 'permissive', 'to_public', 'widened', 'select_only',
-- 'three_of_four', 'four'); always undone; the offenders answered with it.
create function pg_temp.with_probe(p_shape text, p_leftout text[] default array[]::text[], p_reach boolean default true) returns text language plpgsql as $$
declare v text;
begin
  begin
    create table public.zz_guard_probe (id int);
    alter table public.zz_guard_probe enable row level security;
    if p_reach then
      create policy zz_guard_probe_read on public.zz_guard_probe for select to authenticated using (true);
      grant select, insert, update, delete on public.zz_guard_probe to authenticated;
    end if;
    if p_shape = 'single' then
      create policy aal2_gate on public.zz_guard_probe as restrictive for all to authenticated using ((select gate.session_meets_mfa())) with check ((select gate.session_meets_mfa()));
    elsif p_shape = 'permissive' then
      create policy aal2_gate on public.zz_guard_probe as permissive for all to authenticated using ((select gate.session_meets_mfa())) with check ((select gate.session_meets_mfa()));
    elsif p_shape = 'to_public' then
      create policy aal2_gate on public.zz_guard_probe as restrictive for all to public using ((select gate.session_meets_mfa())) with check ((select gate.session_meets_mfa()));
    elsif p_shape = 'widened' then
      create policy aal2_gate on public.zz_guard_probe as restrictive for all to authenticated using (true) with check ((select gate.session_meets_mfa()));
    elsif p_shape = 'select_only' then
      create policy aal2_gate on public.zz_guard_probe as restrictive for select to authenticated using ((select gate.session_meets_mfa()));
    elsif p_shape in ('three_of_four', 'four') then
      create policy aal2_gate_select on public.zz_guard_probe as restrictive for select to authenticated using ((select gate.session_meets_mfa()) or id = 1);
      create policy aal2_gate_update on public.zz_guard_probe as restrictive for update to authenticated using ((select gate.session_meets_mfa())) with check ((select gate.session_meets_mfa()));
      create policy aal2_gate_delete on public.zz_guard_probe as restrictive for delete to authenticated using ((select gate.session_meets_mfa()));
      if p_shape = 'four' then
        create policy aal2_gate_insert on public.zz_guard_probe as restrictive for insert to authenticated with check ((select gate.session_meets_mfa()));
      end if;
    end if;
    v := pg_temp.offenders(p_leftout);
    raise exception using errcode = 'XXGCT', message = 'undo';
  exception when sqlstate 'XXGCT' then
    null;
  end;
  return coalesce(v, 'none');
end $$;

-- The offenders after p_sql, run in a block that is always undone.
create function pg_temp.offenders_after(p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_sql;
    v := pg_temp.offenders();
    raise exception using errcode = 'XXGCT', message = 'undo';
  exception when sqlstate 'XXGCT' then
    null;
  end;
  return coalesce(v, 'none');
end $$;

-- ── PART G: the catalog as it is ────────────────────────────────────────────
select is(pg_temp.offenders((select coalesce(array_agg(tbl), array[]::text[]) from leftout)), null,
  'G1: every reachable table of schema public has the session rule (one rule named aal2_gate, or the four-name form), or is in the left-out list');
select is((select count(*) from leftout where tbl not in (select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p'))), 0::bigint,
  'G2: every table in the left-out list exists');
select is(pg_temp.other_reachable(), (select string_agg(tbl, ',' order by tbl) from other_schemas),
  'G3: the reachable tables outside schema public are exactly the listed ones, each with its reason');
select is((select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relrowsecurity and c.relforcerowsecurity), 0::bigint,
  'G4: row level security is on and never forced on a table of schema public the guard knows (the rules do not apply to the owner)');
select is((select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid
            where c.relnamespace = 'public'::regnamespace and p.polname like 'aal2\_gate%' and p.polpermissive), 0::bigint,
  'G5: no rule of the session rule family is permissive');
select is((select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid
            where c.relnamespace = 'public'::regnamespace and p.polname like 'aal2\_gate%'
              and p.polroles <> array[(select oid from pg_roles where rolname = 'authenticated')]), 0::bigint,
  'G6: every rule of the family is for authenticated only');
select is((select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid
            where c.relnamespace = 'public'::regnamespace and p.polname like 'aal2\_gate%'
              and not (coalesce(pg_get_expr(p.polqual, p.polrelid), '') like '%( SELECT gate.session_meets_mfa() AS session_meets_mfa)%'
                       or coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') like '%( SELECT gate.session_meets_mfa() AS session_meets_mfa)%')), 0::bigint,
  'G7: every rule of the family asks the question through one call of the helper in a sub-select');

-- ── PART M: mutation controls ───────────────────────────────────────────────
select is(pg_temp.with_probe('none'), 'zz_guard_probe',
  'M1: a new table with row level security, a rule for signed-in members and no session rule is an offender');
select is(pg_temp.with_probe('single'), 'none',
  'M2: with the single rule it is not');
select is(pg_temp.with_probe('permissive'), 'zz_guard_probe',
  'M3: a permissive rule of that name does not count');
select is(pg_temp.with_probe('to_public'), 'zz_guard_probe',
  'M4: a rule for public instead of authenticated does not count');
select is(pg_temp.with_probe('widened'), 'zz_guard_probe',
  'M5: a rule whose USING clause is widened to true does not count');
select is(pg_temp.with_probe('select_only'), 'zz_guard_probe',
  'M6: a rule for one command only does not count');
select is(pg_temp.with_probe('three_of_four'), 'zz_guard_probe',
  'M7: three of the four names do not count');
select is(pg_temp.with_probe('four'), 'none',
  'M8: all four names do');
select is(pg_temp.with_probe('none', array['zz_guard_probe']), 'none',
  'M9: a table named in the left-out list is not an offender');
select is(pg_temp.with_probe('none', array[]::text[], false), 'none',
  'M10: a table authenticated cannot reach (no rule for it, no privilege) is not asked');
select is(pg_temp.offenders_after('drop policy aal2_gate on public.warehouses') ~ 'warehouses', true,
  'M11: a real table with its rule dropped (undone) is an offender');
select is(pg_temp.offenders_after('alter policy aal2_gate on public.tags using (true)') ~ 'tags', true,
  'M12: a real table whose rule is widened to true (undone) is an offender');
select is(pg_temp.offenders_after('alter policy aal2_gate on public.charters to public') ~ 'charters', true,
  'M13: a real table whose rule is moved to public (undone) is an offender');

select * from finish();
rollback;
