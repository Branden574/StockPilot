-- supabase/tests/0488_upload_scans.test.sql
-- Proves migration 0488, the record of upload scans (security tools part 6, stage 6e-2, record only):
--   public.upload_scans; service_role: record_upload_scan, upload_scan_summary, purge_upload_scans;
--   private: _upload_scan_limits
--
-- WHAT IS WORTH PINNING
--   1. Shape: exactly the designed columns (no free text, no jsonb, no column for a file name, a path, a
--      link or content), the checks, the one index by time, the key ON DELETE SET NULL; RLS on, no policy,
--      no trigger.
--   2. Privileges, exactly: no API role (anon; a plain member, an admin and an owner of an organization;
--      service_role) and not PUBLIC reads, inserts, updates or deletes a row; EXECUTE on the three functions
--      to service_role only, on the helper to nobody; a grant that slipped to authenticated or anon is
--      refused in each body; INV-25 would name every one.
--   3. Every check refuses its impossible row.
--   4. The record: each verdict as sent; anything that does not fit together is not_scanned / record_invalid,
--      never clean; the engine, the library date and the organization left empty when they break their rule;
--      the surface and the size required (false, nothing written); oversized inputs never raise; the daily
--      bounds, by kind.
--   5. The summary on a fixed set of rows: the counts, the window's edge to the microsecond, the clamp of
--      p_days, the newest library date and engine, the organizations at their ceiling, the days a bound was
--      reached, at most 200 rows; never an organization's id.
--   6. Retention: older than 90 days goes, 90 days and newer stays, 5,000 a call, oldest first.
--   7. An organization's deletion keeps its rows and empties their organization.
--   8. The file: the preflight and the post-condition, replayed from the recorded statements, refuse every
--      state that is not the one described and pass on the right one; the lock prelude takes exactly its
--      one lock; the file resets its lock_timeout.
--
-- now() is fixed for the whole transaction and every function uses it. Rows in the past are written
-- directly by the table's owner. Every organization, account and value is made up. Wrapped in
-- begin/rollback: nothing leaks. Run via `supabase test db` after `supabase db reset`.

begin;

select plan(48);

set local timezone = 'UTC';

\set orgA '\'a0488000-0000-4000-8000-0000000000a1\''
\set orgB '\'a0488000-0000-4000-8000-0000000000b1\''
\set orgC '\'a0488000-0000-4000-8000-0000000000c1\''
\set orgNone '\'a0488000-0000-4000-8000-0000000000f1\''
\set own '\'a0488000-0000-4000-8000-0000000000d1\''
\set adm '\'a0488000-0000-4000-8000-0000000000d2\''
\set mem '\'a0488000-0000-4000-8000-0000000000d3\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:own, 'scan-owner@test.local',  '{"full_name": "Scan Owner"}'::jsonb),
  (:adm, 'scan-admin@test.local',  '{"full_name": "Scan Admin"}'::jsonb),
  (:mem, 'scan-member@test.local', '{"full_name": "Scan Member"}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'Scan Test Org A', 'scan-test-org-a'),
  (:orgB, 'Scan Test Org B', 'scan-test-org-b'),
  (:orgC, 'Scan Test Org C', 'scan-test-org-c');
insert into public.organization_members (organization_id, user_id, role, accepted_at, all_warehouses) values
  (:orgA, :own, 'owner', now(), true),
  (:orgA, :adm, 'admin', now(), true),
  (:orgA, :mem, 'staff', now(), true);

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- This file's functions.
create function pg_temp.is_ours(p oid) returns boolean language sql stable as $$
  select exists (select 1 from pg_proc x
                  where x.oid = p and x.pronamespace = 'public'::regnamespace
                    and x.proname in ('record_upload_scan', 'upload_scan_summary', 'purge_upload_scans',
                                      '_upload_scan_limits'));
$$;
-- Every grant on a function other than its owner's, as role:privilege.
create function pg_temp.grants_of(p regprocedure) returns text[] language sql as $$
  select coalesce(array_agg(case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end
                            || ':' || x.privilege_type order by 1), '{}'::text[])
    from pg_proc pr, aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) x
   where pr.oid = p and x.grantee <> pr.proowner;
$$;
-- security_invariants INV-25 over this file's functions: its conditions, its strip pass and its gate words,
-- word for word. The names it would report.
create function pg_temp.inv25_names() returns text language sql as $$
  select coalesce(string_agg(p.proname, ', ' order by p.proname), '')
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.prosecdef
     and p.prorettype <> 'trigger'::regtype
     and has_function_privilege('authenticated', p.oid, 'execute')
     and regexp_replace(p.prosrc, $re$/\*(?:[^*]|\*+[^*/])*\*+/|--[^\n\r]*|(')(?:[^']|'')*(')|("(?:[^"]|"")*")$re$, ' \1\2\3 ', 'g')
         !~* $re$\m(auth\.uid|has_org_role|has_permission|is_org_member)\M$re$
     and pg_temp.is_ours(p.oid);
$$;
-- Runs a statement as p_role ('postgres' for the table's owner) with p_user's claims, and undoes it:
-- 'ok', or 'SQLSTATE|hint:constraint'.
create function pg_temp.try_as(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare
  s text; h text; c text;
begin
  perform set_config('request.jwt.claims',
    case when p_user is null then json_build_object('role', p_role)::text
         else json_build_object('sub', p_user, 'role', p_role, 'aal', 'aal1')::text end, true);
  begin
    if p_role <> 'postgres' then
      execute format('set local role %I', p_role);
    end if;
    execute p_sql;
    raise exception 'pg_temp.try_as: undone';
  exception when others then
    get stacked diagnostics s = returned_sqlstate, h = pg_exception_hint, c = constraint_name;
    if h like 'Grant the required privileges%' then h := null; end if;
    perform set_config('request.jwt.claims', '', true);
    if sqlerrm = 'pg_temp.try_as: undone' then
      return 'ok';
    end if;
    return s || coalesce('|' || nullif(h, ''), '') || coalesce(':' || nullif(c, ''), '');
  end;
end;
$$;
-- The same statements for each role and account, each undone.
create function pg_temp.try_each(p_as text[], p_users uuid[], p_sqls text[]) returns text[] language plpgsql as $$
declare
  v text[] := '{}'; i integer; s text;
begin
  for i in 1 .. cardinality(p_as) loop
    foreach s in array p_sqls loop
      v := v || pg_temp.try_as(p_as[i], p_users[i], s);
    end loop;
  end loop;
  return v;
end;
$$;
-- A statement's one text answer as service_role (kept), or 'SQLSTATE|hint' when it raises.
create function pg_temp.svc(p_sql text) returns text language plpgsql as $$
declare
  v text; s text; h text;
begin
  begin
    set local role service_role;
    execute p_sql into v;
    reset role;
  exception when others then
    get stacked diagnostics s = returned_sqlstate, h = pg_exception_hint;
    reset role;
    return 'raised:' || s || coalesce('|' || nullif(h, ''), '');
  end;
  return coalesce(v, 'null');
end;
$$;
-- A query's one text answer as the owner, read now (a volatile function takes a fresh snapshot, so it sees
-- what the calls before it in the same statement wrote).
create function pg_temp.now_text(p_sql text) returns text language plpgsql volatile as $$
declare
  v text;
begin
  execute p_sql into v;
  return coalesce(v, 'null');
end;
$$;
-- Which rows a call wrote: the ids before it.
create temporary table seen (id uuid primary key) on commit drop;
-- One statement as service_role, then the one row it wrote as
-- verdict/reason/signature/engine/library date/organization, or 'refused' (false and nothing written).
create function pg_temp.rec_sql(p_sql text) returns text language plpgsql as $$
declare
  v text; n integer; r text;
begin
  delete from seen;
  insert into seen select s.id from public.upload_scans s;
  v := pg_temp.svc(p_sql);
  select count(*)::integer,
         min(concat_ws('/', s.verdict, coalesce(s.reason, '-'), coalesce(s.signature, '-'), coalesce(s.engine, '-'),
                       coalesce(to_char(s.library_date at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), '-'),
                       coalesce(s.organization_id::text, '-')))
    into n, r
    from public.upload_scans s
   where not exists (select 1 from seen x where x.id = s.id);
  if v = 'true' and n = 1 then
    return r;
  elsif v = 'false' and n = 0 then
    return 'refused';
  end if;
  return v || ' (new rows ' || n || ')';
end;
$$;
-- record_upload_scan with the seven arguments the app sends (no organization).
create function pg_temp.rec(p_surface text, p_size bigint, p_verdict text, p_reason text, p_sig text,
                            p_engine text, p_date text) returns text language sql as $$
  select pg_temp.rec_sql(format('select public.record_upload_scan(%L, %s, %L, %L, %L, %L, %L)::text',
                                p_surface, coalesce(p_size::text, 'null::bigint'), p_verdict, p_reason, p_sig,
                                p_engine, p_date));
$$;
-- The migration's own statements, as the CLI recorded them, by the tag of their DO block.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'upload_scans' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
-- The first or the last statement the CLI recorded for the file, without its comments and final semicolon.
create function pg_temp.mig_first_last(p_first boolean) returns text language sql stable as $$
  select t.st
    from (select btrim(regexp_replace(regexp_replace(st, '--[^\n]*', '', 'g'), ';\s*$', ''), E' \n\t') as st, o
            from supabase_migrations.schema_migrations m,
                 unnest(m.statements) with ordinality u(st, o)
           where m.name = 'upload_scans') t
   where t.st <> ''
   order by case when p_first then t.o else -t.o end
   limit 1
$$;
-- Runs p_prep and then the recorded DO block p_tag as the owner, and undoes both: 'ok', 'missing', or
-- 'SQLSTATE|hint|message'.
create function pg_temp.replay(p_prep text, p_tag text) returns text language plpgsql as $$
declare
  v_sql text := pg_temp.mig(p_tag);
  s text; h text; m text;
begin
  if v_sql = '' then
    return 'missing';
  end if;
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute v_sql;
    raise exception 'pg_temp.replay: undone';
  exception when others then
    get stacked diagnostics s = returned_sqlstate, h = pg_exception_hint, m = message_text;
    if m = 'pg_temp.replay: undone' then
      return 'ok';
    end if;
    return s || '|' || coalesce(h, '') || '|' || m;
  end;
end;
$$;
-- Everything the file made, dropped (for the preflight's replay on the schema without it).
create function pg_temp.drops() returns text language sql immutable as $$
  select 'drop function public.purge_upload_scans(); drop function public.upload_scan_summary(integer); '
      || 'drop function public.record_upload_scan(text, bigint, text, text, text, text, text, uuid); '
      || 'drop table public.upload_scans; drop function public._upload_scan_limits()'
$$;
-- The answer of the summary without its 'since' (checked on its own).
create function pg_temp.summary(p_days integer) returns jsonb language plpgsql as $$
declare
  v jsonb;
begin
  set local role service_role;
  v := public.upload_scan_summary(p_days);
  reset role;
  return v - 'since';
end;
$$;

-- ── 1. Shape ────────────────────────────────────────────────────────────────
select has_table('public', 'upload_scans', '0488/1: upload_scans exists');
select is(
  (select string_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || case when a.attnotnull then ' not null' else '' end,
                     ', ' order by a.attnum)
     from pg_attribute a where a.attrelid = 'public.upload_scans'::regclass and a.attnum > 0 and not a.attisdropped),
  'id uuid not null, recorded_at timestamp with time zone not null, organization_id uuid, surface text not null, '
  || 'size_bytes bigint not null, verdict text not null, reason text, signature text, engine text, '
  || 'library_date timestamp with time zone',
  '0488/2: exactly the designed columns: no free text, no jsonb, no column for a file name, a path, a link or content');
select is(
  (select array_agg(k.conname || ':' || k.contype::text || ':' || k.convalidated::text order by k.conname)
     from pg_constraint k where k.conrelid = 'public.upload_scans'::regclass),
  array['upload_scans_engine:c:true', 'upload_scans_library_date:c:true', 'upload_scans_organization_id_fkey:f:true',
        'upload_scans_pkey:p:true', 'upload_scans_reason:c:true', 'upload_scans_reason_by_verdict:c:true',
        'upload_scans_signature:c:true', 'upload_scans_signature_by_verdict:c:true', 'upload_scans_size:c:true',
        'upload_scans_surface:c:true', 'upload_scans_verdict:c:true'],
  '0488/3: the key, the primary key and nine checks, all validated');
select is(
  (select k.confrelid::regclass::text || '(' || (select a.attname from pg_attribute a where a.attrelid = k.confrelid and a.attnum = k.confkey[1])
          || '):' || k.confdeltype::text || ':' || k.confupdtype::text
     from pg_constraint k where k.conrelid = 'public.upload_scans'::regclass and k.contype = 'f'),
  'organizations(id):n:a',
  '0488/4: organization_id points at organizations(id), ON DELETE SET NULL');
select is(
  (select array_agg(pg_get_indexdef(i.indexrelid) order by c.relname)
     from pg_index i join pg_class c on c.oid = i.indexrelid where i.indrelid = 'public.upload_scans'::regclass),
  array['CREATE UNIQUE INDEX upload_scans_pkey ON public.upload_scans USING btree (id)',
        'CREATE INDEX upload_scans_recorded_at_idx ON public.upload_scans USING btree (recorded_at)'],
  '0488/5: two indexes: the key and the one by time (the summary, the daily bounds, the purge)');
select is(
  (select array[c.relrowsecurity, c.relforcerowsecurity,
                exists (select 1 from pg_policy p where p.polrelid = c.oid),
                exists (select 1 from pg_trigger t where t.tgrelid = c.oid and not t.tgisinternal)]
     from pg_class c where c.oid = 'public.upload_scans'::regclass),
  array[true, false, false, false],
  '0488/6: RLS on (not forced), no policy, no trigger of its own');
select is(
  public._upload_scan_limits(),
  '{"max_size_bytes": 1099511627776, "not_scanned_per_day": 2000, "scanned_per_day": 1000, "keep_days": 90,
    "purge_batch": 5000, "summary_max_days": 31, "summary_max_rows": 200}'::jsonb,
  '0488/7: the numbers, written once');
select is(
  (select pg_get_constraintdef(k.oid) from pg_constraint k
    where k.conrelid = 'public.upload_scans'::regclass and k.conname = 'upload_scans_size'),
  format('CHECK (((size_bytes >= 0) AND (size_bytes <= %L::bigint)))', public._upload_scan_limits() ->> 'max_size_bytes'),
  '0488/8: the size check''s bound is the helper''s max_size_bytes');

-- ── 2. Privileges ───────────────────────────────────────────────────────────
select is(
  (select array[c.relacl::text,
                (select count(*)::text from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and a.attacl is not null)]
     from pg_class c where c.oid = 'public.upload_scans'::regclass),
  array['{postgres=arwdDxtm/postgres}', '0'],
  '0488/9: on the table only its owner holds a privilege; no column carries one');
select is(
  (select array_agg(r.n || ':' || has_table_privilege(r.n, 'public.upload_scans', p.p)::text order by r.o, p.o)
     from (values (1, 'anon'), (2, 'authenticated'), (3, 'service_role'), (4, 'public')) r(o, n),
          (values (1, 'select'), (2, 'insert'), (3, 'update'), (4, 'delete'), (5, 'truncate'), (6, 'references'),
                  (7, 'trigger'), (8, 'maintain')) p(o, p)),
  (select array_agg(r.n || ':false' order by r.o, p.o)
     from (values (1, 'anon'), (2, 'authenticated'), (3, 'service_role'), (4, 'public')) r(o, n),
          generate_series(1, 8) p(o)),
  '0488/10: anon, authenticated, service_role and PUBLIC hold no table privilege of any kind');
select is(
  pg_temp.try_each(array['anon', 'authenticated', 'authenticated', 'authenticated'],
                   array[null, :mem, :adm, :own]::uuid[],
                   array['select count(*) from public.upload_scans',
                         $q$insert into public.upload_scans (surface, size_bytes, verdict) values ('avatar', 1, 'clean')$q$,
                         $q$update public.upload_scans set surface = 'avatar'$q$,
                         'delete from public.upload_scans']),
  array_fill('42501'::text, array[16]),
  '0488/11: signed out, a plain member, an admin and an owner of an organization: no read, insert, update or delete');
select is(
  pg_temp.try_each(array['service_role'], array[null]::uuid[],
                   array['select count(*) from public.upload_scans',
                         $q$insert into public.upload_scans (surface, size_bytes, verdict) values ('avatar', 1, 'clean')$q$,
                         $q$update public.upload_scans set surface = 'avatar'$q$,
                         'delete from public.upload_scans',
                         'truncate public.upload_scans']),
  array_fill('42501'::text, array[5]),
  '0488/12: service_role reaches no row directly either: only through the functions');
select is(
  array[pg_temp.grants_of('public.record_upload_scan(text, bigint, text, text, text, text, text, uuid)')::text,
        pg_temp.grants_of('public.upload_scan_summary(integer)')::text,
        pg_temp.grants_of('public.purge_upload_scans()')::text,
        pg_temp.grants_of('public._upload_scan_limits()')::text],
  array['{service_role:EXECUTE}', '{service_role:EXECUTE}', '{service_role:EXECUTE}', '{}'],
  '0488/13: EXECUTE to service_role alone on the three functions, to nobody on the helper (PUBLIC none)');
select is(
  (select array_agg(p.proname || ':' || coalesce(p.proacl::text, 'default') order by p.proname)
     from pg_proc p where pg_temp.is_ours(p.oid)),
  array['_upload_scan_limits:{postgres=X/postgres}',
        'purge_upload_scans:{postgres=X/postgres,service_role=X/postgres}',
        'record_upload_scan:{postgres=X/postgres,service_role=X/postgres}',
        'upload_scan_summary:{postgres=X/postgres,service_role=X/postgres}'],
  '0488/14: the exact function ACL texts');
select is(
  pg_temp.try_each(array['anon', 'authenticated', 'authenticated', 'authenticated'],
                   array[null, :mem, :adm, :own]::uuid[],
                   array[$q$select public.record_upload_scan('avatar', 1, 'clean', null, null, null, null)$q$,
                         'select public.upload_scan_summary(7)',
                         'select public.purge_upload_scans()',
                         'select public._upload_scan_limits()']),
  array_fill('42501'::text, array[16]),
  '0488/15: signed out, a plain member, an admin and an owner: no function may be called');
select is(
  array[pg_temp.svc($q$select public.record_upload_scan('avatar', 1, 'clean', null, null, null, null)::text$q$),
        pg_temp.svc($q$select jsonb_typeof(public.upload_scan_summary(7))$q$),
        pg_temp.svc($q$select public.purge_upload_scans()::text$q$),
        pg_temp.svc($q$select public._upload_scan_limits()::text$q$)],
  array['true', 'object', '{"deleted": 0}', 'raised:42501'],
  '0488/16: service_role records, reads the summary and purges; it may not call the helper');
select is(
  array[(select count(*)::text from pg_depend d
          where d.refclassid = 'pg_class'::regclass and d.refobjid = 'public.upload_scans'::regclass
            and d.classid in ('pg_rewrite'::regclass, 'pg_policy'::regclass, 'pg_proc'::regclass)),
        (select count(*)::text from pg_depend d
          where d.refclassid = 'pg_type'::regclass
            and d.refobjid = (select c.reltype from pg_class c where c.oid = 'public.upload_scans'::regclass)
            and d.classid <> 'pg_type'::regclass),
        (select string_agg(n.nspname || '.' || p.proname || ':' || p.prosecdef::text || ':' || pg_get_userbyid(p.proowner), ', '
                           order by n.nspname, p.proname)
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg\_temp%'
            and p.prosrc ~* '\mupload_scans\M')],
  array['0', '0',
        'public.purge_upload_scans:true:postgres, public.record_upload_scan:true:postgres, public.upload_scan_summary:true:postgres'],
  '0488/17: no view, rule, policy or function reads the table as its caller: only the three functions name it, each SECURITY DEFINER owned by the owner');
select is(
  array[pg_temp.try_as('postgres', null,
          'grant execute on function public.record_upload_scan(text, bigint, text, text, text, text, text, uuid) to authenticated; '
          || 'set local role authenticated; '
          || $q$select public.record_upload_scan('avatar', 1, 'clean', null, null, null, null)$q$),
        pg_temp.try_as('postgres', null,
          'grant execute on function public.upload_scan_summary(integer) to anon; set local role anon; '
          || 'select public.upload_scan_summary(7)'),
        pg_temp.try_as('postgres', null,
          'grant execute on function public.purge_upload_scans() to authenticated; set local role authenticated; '
          || 'select public.purge_upload_scans()')],
  array['42501|upload_scans_not_allowed', '42501|upload_scans_not_allowed', '42501|upload_scans_not_allowed'],
  '0488/18: a grant that slipped to authenticated or anon is refused inside each body (the second lock)');
select is(
  pg_temp.inv25_names(),
  '',
  '0488/19: as granted, INV-25 names none of the three');
create function pg_temp.inv25_if_granted() returns text language plpgsql as $$
declare v text;
begin
  begin
    grant execute on function public.record_upload_scan(text, bigint, text, text, text, text, text, uuid),
                              public.upload_scan_summary(integer), public.purge_upload_scans() to authenticated;
    v := pg_temp.inv25_names();
    raise exception 'pg_temp.inv25_if_granted: undone';
  exception when others then
    if sqlerrm <> 'pg_temp.inv25_if_granted: undone' then
      return 'raised:' || sqlstate;
    end if;
  end;
  return v;
end;
$$;
select is(
  pg_temp.inv25_if_granted(),
  'purge_upload_scans, record_upload_scan, upload_scan_summary',
  '0488/20: if EXECUTE ever reached authenticated, INV-25 would name all three (no body names a gate; the grant is the gate)');
select is(
  (select array[count(*) filter (where p.prosrc ~* '\m(auth\.uid|has_org_role|has_permission|is_org_member)\M'),
                count(*) filter (where p.prosecdef and p.prosrc !~ 'current_setting\(''role'', true\)'),
                count(*) filter (where p.prosecdef)]
     from pg_proc p where pg_temp.is_ours(p.oid)),
  array[0::bigint, 0, 3],
  '0488/21: no body names a gate, and every SECURITY DEFINER body (three) reads the role setting first');

-- ── 3. The checks ───────────────────────────────────────────────────────────
create function pg_temp.bad(p_cols text, p_vals text) returns text language sql as $$
  select pg_temp.try_as('postgres', null, format('insert into public.upload_scans (%s) values (%s)', p_cols, p_vals));
$$;
select is(
  array[
    pg_temp.bad('surface, size_bytes, verdict', $q$'Item_Photo', 1, 'clean'$q$),
    pg_temp.bad('surface, size_bytes, verdict', $q$'item/photo', 1, 'clean'$q$),
    pg_temp.bad('surface, size_bytes, verdict', $q$'a' || repeat('b', 32), 1, 'clean'$q$),
    pg_temp.bad('surface, size_bytes, verdict', $q$'avatar', -1, 'clean'$q$),
    pg_temp.bad('surface, size_bytes, verdict', $q$'avatar', 1099511627777, 'clean'$q$),
    pg_temp.bad('surface, size_bytes, verdict, reason', $q$'avatar', 1, 'error', 'no_answer'$q$),
    pg_temp.bad('surface, size_bytes, verdict, reason', $q$'avatar', 1, 'not_scanned', 'Too_Large'$q$),
    pg_temp.bad('surface, size_bytes, verdict, reason', $q$'avatar', 1, 'not_scanned', 'a' || repeat('b', 48)$q$),
    pg_temp.bad('surface, size_bytes, verdict, reason', $q$'avatar', 1, 'clean', 'too_large'$q$),
    pg_temp.bad('surface, size_bytes, verdict', $q$'avatar', 1, 'not_scanned'$q$),
    pg_temp.bad('surface, size_bytes, verdict', $q$'avatar', 1, 'unscannable'$q$),
    pg_temp.bad('surface, size_bytes, verdict', $q$'avatar', 1, 'found'$q$),
    pg_temp.bad('surface, size_bytes, verdict, signature', $q$'avatar', 1, 'clean', 'Win.Test.EICAR_HDB-1'$q$),
    pg_temp.bad('surface, size_bytes, verdict, signature', $q$'avatar', 1, 'found', 'invoice 2026.pdf'$q$),
    pg_temp.bad('surface, size_bytes, verdict, signature', $q$'avatar', 1, 'found', 'a/b/c.exe'$q$),
    pg_temp.bad('surface, size_bytes, verdict, signature', $q$'avatar', 1, 'found', 'W' || repeat('x', 128)$q$),
    pg_temp.bad('surface, size_bytes, verdict, engine', $q$'avatar', 1, 'clean', 'clamav 1.4.6'$q$),
    pg_temp.bad('surface, size_bytes, verdict, engine', $q$'avatar', 1, 'clean', 'ClamAV 1.4.6 https://x.test/a'$q$),
    pg_temp.bad('surface, size_bytes, verdict, library_date', $q$'avatar', 1, 'clean', '2019-12-31 23:59:59+00'$q$),
    pg_temp.bad('surface, size_bytes, verdict, library_date', $q$'avatar', 1, 'clean', '2100-01-01 00:00:01+00'$q$)],
  array['23514:upload_scans_surface', '23514:upload_scans_surface', '23514:upload_scans_surface',
        '23514:upload_scans_size', '23514:upload_scans_size', '23514:upload_scans_verdict',
        '23514:upload_scans_reason', '23514:upload_scans_reason', '23514:upload_scans_reason_by_verdict',
        '23514:upload_scans_reason_by_verdict', '23514:upload_scans_reason_by_verdict',
        '23514:upload_scans_signature_by_verdict', '23514:upload_scans_signature_by_verdict',
        '23514:upload_scans_signature', '23514:upload_scans_signature', '23514:upload_scans_signature',
        '23514:upload_scans_engine', '23514:upload_scans_engine',
        '23514:upload_scans_library_date', '23514:upload_scans_library_date'],
  '0488/22: every impossible row is refused by its check, even when the owner writes it');
select is(
  array[
    pg_temp.bad('surface, size_bytes, verdict, engine, library_date', $q$'item_photo', 0, 'clean', 'ClamAV 1.4.6', '2026-11-28 03:12:00+00'$q$),
    pg_temp.bad('surface, size_bytes, verdict, signature, engine', $q$'po_import_file', 1099511627776, 'found', 'Win.Test.EICAR_HDB-1', 'ClamAV 1.5.0-rc1'$q$),
    pg_temp.bad('surface, size_bytes, verdict, reason, engine', $q$'avatar', 1, 'unscannable', 'archive_format_not_supported', 'ClamAV 0.103.12'$q$),
    pg_temp.bad('surface, size_bytes, verdict, reason, organization_id', $q$'org_logo', 1, 'not_scanned', 'organization_ceiling', 'a0488000-0000-4000-8000-0000000000a1'$q$),
    pg_temp.bad('surface, size_bytes, verdict, signature', $q$'avatar', 1, 'found', 'Sanesecurity.Foxhole.Zip_fs1:UNOFFICIAL+x'$q$)],
  array['ok', 'ok', 'ok', 'ok', 'ok'],
  '0488/23: each verdict''s true rows are taken, at the size bounds, with real engine and signature names');

-- ── 4. The record ───────────────────────────────────────────────────────────
delete from public.upload_scans;
select is(
  array[
    pg_temp.rec('item_photo', 1234, 'clean', null, null, 'ClamAV 1.4.6', '2026-11-28T03:12:00Z'),
    pg_temp.rec('po_import_file', 68, 'found', null, 'Win.Test.EICAR_HDB-1', 'ClamAV 1.4.6', '2026-11-28T03:12:00Z'),
    pg_temp.rec('po_attachment', 5000, 'unscannable', 'encrypted', null, 'ClamAV 1.4.6', '2026-11-28T03:12:00Z'),
    pg_temp.rec('avatar', 99, 'not_scanned', 'no_answer', null, null, null),
    pg_temp.rec('procedure_video', 70000000, 'not_scanned', 'too_large', null, null, null)],
  array['clean/-/-/ClamAV 1.4.6/2026-11-28T03:12:00Z/-',
        'found/-/Win.Test.EICAR_HDB-1/ClamAV 1.4.6/2026-11-28T03:12:00Z/-',
        'unscannable/encrypted/-/ClamAV 1.4.6/2026-11-28T03:12:00Z/-',
        'not_scanned/no_answer/-/-/-/-',
        'not_scanned/too_large/-/-/-/-'],
  '0488/24: each verdict is stored as sent (the seven arguments the app sends; no organization)');
select is(
  array[pg_temp.rec_sql(format($q$select public.record_upload_scan('avatar', 1, 'not_scanned', 'organization_ceiling', null, null, null, %L)::text$q$, :orgA)),
        pg_temp.rec_sql(format($q$select public.record_upload_scan('avatar', 1, 'not_scanned', 'organization_ceiling', null, null, null, %L)::text$q$, :orgNone)),
        pg_temp.rec_sql($q$select public.record_upload_scan('avatar', 1, 'not_scanned', 'organization_ceiling', null, null, null, null)::text$q$),
        pg_temp.rec_sql($q$select public.record_upload_scan(p_surface => 'avatar', p_size_bytes => 1, p_verdict => 'not_scanned', p_reason => 'organization_ceiling', p_signature => null, p_engine => null, p_library_date => null, p_organization_id => $q$ || quote_literal(:orgB) || $q$)::text$q$)],
  array['not_scanned/organization_ceiling/-/-/-/a0488000-0000-4000-8000-0000000000a1',
        'not_scanned/organization_ceiling/-/-/-/-',
        'not_scanned/organization_ceiling/-/-/-/-',
        'not_scanned/organization_ceiling/-/-/-/a0488000-0000-4000-8000-0000000000b1'],
  '0488/25: the organization is stored when it exists (by position or by the argument names the web sends); an unknown one or none is stored as none, never an error');
select is(
  array[
    pg_temp.rec('avatar', 1, 'error', 'no_answer', null, null, null),
    pg_temp.rec('avatar', 1, null, null, null, null, null),
    pg_temp.rec('avatar', 1, 'CLEAN', null, null, null, null),
    pg_temp.rec('avatar', 1, 'found', null, null, 'ClamAV 1.4.6', null),
    pg_temp.rec('avatar', 1, 'found', null, 'bad name/with slash', null, null),
    pg_temp.rec('avatar', 1, 'found', 'encrypted', 'Win.Test.EICAR_HDB-1', null, null),
    pg_temp.rec('avatar', 1, 'clean', 'encrypted', null, null, null),
    pg_temp.rec('avatar', 1, 'clean', null, 'Win.Test.EICAR_HDB-1', null, null),
    pg_temp.rec('avatar', 1, 'unscannable', null, null, null, null),
    pg_temp.rec('avatar', 1, 'unscannable', 'Encrypted', null, null, null),
    pg_temp.rec('avatar', 1, 'not_scanned', null, null, null, null),
    pg_temp.rec('avatar', 1, 'not_scanned', 'no_answer', 'Win.Test.EICAR_HDB-1', null, null)],
  array_fill('not_scanned/record_invalid/-/-/-/-'::text, array[3])
  || array['not_scanned/record_invalid/-/ClamAV 1.4.6/-/-']
  || array_fill('not_scanned/record_invalid/-/-/-/-'::text, array[8]),
  '0488/26: a verdict, reason and signature that do not fit together (an unknown verdict included) are stored as not_scanned / record_invalid with no signature: never clean, found or unscannable by default');
select is(
  array[
    pg_temp.rec('avatar', 1, 'clean', null, null, 'ClamAV', null),
    pg_temp.rec('avatar', 1, 'clean', null, null, 'clamav 1.4.6', null),
    pg_temp.rec('avatar', 1, 'clean', null, null, 'ClamAV 1.4.6/12345/Tue', null),
    pg_temp.rec('avatar', 1, 'clean', null, null, 'ClamAV 1.4.6', '2026-02-30T00:00:00Z'),
    pg_temp.rec('avatar', 1, 'clean', null, null, 'ClamAV 1.4.6', '2026-11-28 03:12:00'),
    pg_temp.rec('avatar', 1, 'clean', null, null, 'ClamAV 1.4.6', '2026-11-28T03:12:00+00:00'),
    pg_temp.rec('avatar', 1, 'clean', null, null, 'ClamAV 1.4.6', '2019-12-31T23:59:59Z'),
    pg_temp.rec('avatar', 1, 'clean', null, null, 'ClamAV 1.4.6',
                to_char((now() + interval '2 days 1 second') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')),
    pg_temp.rec('avatar', 1, 'clean', null, null, 'ClamAV 1.4.6',
                to_char((now() + interval '1 day') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))],
  array['clean/-/-/-/-/-', 'clean/-/-/-/-/-', 'clean/-/-/-/-/-',
        'clean/-/-/ClamAV 1.4.6/-/-', 'clean/-/-/ClamAV 1.4.6/-/-', 'clean/-/-/ClamAV 1.4.6/-/-',
        'clean/-/-/ClamAV 1.4.6/-/-', 'clean/-/-/ClamAV 1.4.6/-/-',
        'clean/-/-/ClamAV 1.4.6/' || to_char((now() + interval '1 day') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') || '/-'],
  '0488/27: an engine or a library date that breaks its rule (not a real date, another form, before 2020, over two days ahead) is left empty and the row kept');
select is(
  array[
    pg_temp.rec(null, 1, 'clean', null, null, null, null),
    pg_temp.rec('Item_Photo', 1, 'clean', null, null, null, null),
    pg_temp.rec('item/photo', 1, 'clean', null, null, null, null),
    pg_temp.rec('../../etc/passwd', 1, 'clean', null, null, null, null),
    pg_temp.rec('a' || repeat('b', 32), 1, 'clean', null, null, null, null),
    pg_temp.rec('avatar', null, 'clean', null, null, null, null),
    pg_temp.rec('avatar', -1, 'clean', null, null, null, null),
    pg_temp.rec('avatar', 1099511627777, 'clean', null, null, null, null),
    pg_temp.rec('avatar', 0, 'clean', null, null, null, null),
    pg_temp.rec('a' || repeat('b', 31), 1099511627776, 'clean', null, null, null, null)],
  array['refused', 'refused', 'refused', 'refused', 'refused', 'refused', 'refused', 'refused',
        'clean/-/-/-/-/-', 'clean/-/-/-/-/-'],
  '0488/28: a surface or a size that breaks its rule is refused (false, nothing written); the bounds themselves are taken');
select is(
  array[
    pg_temp.rec('avatar', 1, 'found', null, 'W' || repeat('x', 100000), null, null),
    pg_temp.rec('avatar', 1, 'not_scanned', repeat('a', 1000000), null, null, null),
    pg_temp.rec('avatar', 1, 'clean', null, null, 'ClamAV 1.4.6' || repeat('9', 100000), repeat('2026', 100000)),
    pg_temp.rec(repeat('a', 1000000), 1, 'clean', null, null, null, null),
    pg_temp.rec('avatar', 1, repeat('clean', 100000), repeat('x', 100000), repeat('y', 100000), null, null),
    pg_temp.rec('avatar', 1, 'clean', null, null, E'ClamAV 1.4.6\n', E'2026-11-28T03:12:00Z\n')],
  array['not_scanned/record_invalid/-/-/-/-', 'not_scanned/record_invalid/-/-/-/-', 'clean/-/-/-/-/-', 'refused',
        'not_scanned/record_invalid/-/-/-/-', 'clean/-/-/-/-/-'],
  '0488/29: oversized and odd inputs never raise: each is refused, coerced or left empty by the same rules');
select is(
  (select array[min(s.recorded_at) = now(), max(s.recorded_at) = now()] from public.upload_scans s),
  array[true, true],
  '0488/30: every row the record wrote is recorded now (the caller cannot set the time)');

-- The daily bounds, by kind.
delete from public.upload_scans;
insert into public.upload_scans (recorded_at, surface, size_bytes, verdict, reason)
  select date_trunc('day', now(), 'UTC') - interval '1 microsecond', 'avatar', 1, 'not_scanned', 'too_large'
    from generate_series(1, 2500);
insert into public.upload_scans (recorded_at, surface, size_bytes, verdict)
  select date_trunc('day', now(), 'UTC') - interval '1 microsecond', 'avatar', 1, 'clean'
    from generate_series(1, 1500);
insert into public.upload_scans (recorded_at, surface, size_bytes, verdict, reason)
  select now(), 'avatar', 1, 'not_scanned', 'too_large' from generate_series(1, 1999);
select is(
  array[pg_temp.rec('avatar', 1, 'not_scanned', 'global_ceiling', null, null, null),
        pg_temp.rec('avatar', 1, 'not_scanned', 'global_ceiling', null, null, null),
        pg_temp.rec('avatar', 1, 'bogus', null, null, null, null),
        pg_temp.rec('avatar', 1, 'clean', null, null, null, null)],
  array['not_scanned/global_ceiling/-/-/-/-', 'refused', 'refused', 'clean/-/-/-/-/-'],
  '0488/31: a UTC day takes at most 2,000 not_scanned rows (yesterday''s do not count), then false; a scanner verdict is still taken');
insert into public.upload_scans (recorded_at, surface, size_bytes, verdict)
  select now(), 'avatar', 1, 'clean' from generate_series(1, 998);
select is(
  array[pg_temp.rec('avatar', 1, 'unscannable', 'encrypted', null, null, null),
        pg_temp.rec('avatar', 1, 'found', null, 'Win.Test.EICAR_HDB-1', null, null),
        pg_temp.rec('avatar', 1, 'clean', null, null, null, null),
        pg_temp.now_text($q$select count(*) from public.upload_scans where recorded_at >= date_trunc('day', now(), 'UTC')$q$)],
  array['unscannable/encrypted/-/-/-/-', 'refused', 'refused', '3000'],
  '0488/32: and at most 1,000 rows with a scanner verdict (clean, found, unscannable together), then false');

-- ── 5. The summary ──────────────────────────────────────────────────────────
delete from public.upload_scans;
insert into public.upload_scans (recorded_at, organization_id, surface, size_bytes, verdict, reason, signature, engine, library_date) values
  -- On the 7-day window's edge (taken), and a microsecond before it (not taken; the newest library date).
  (now() - interval '7 days',                      null,  'item_photo',     10, 'clean',       null, null, 'ClamAV 1.4.5', '2026-11-20 00:00+00'),
  (now() - interval '7 days' - interval '1 microsecond', null, 'po_import_file', 68, 'found', null, 'Win.Test.EICAR_HDB-1', 'ClamAV 1.4.4', '2026-11-26 05:00+00'),
  (now() - interval '2 hours',                     :orgA, 'item_photo',     11, 'clean',       null, null, 'ClamAV 1.4.6', '2026-11-24 00:00+00'),
  (now() - interval '2 hours',                     :orgB, 'item_photo_thumb', 12, 'clean',     null, null, 'ClamAV 1.4.6', '2026-11-23 00:00+00'),
  (now() - interval '3 hours',                     :orgA, 'po_import_file', 68, 'found',       null, 'Win.Test.EICAR_HDB-1', 'ClamAV 1.4.6', '2026-11-24 00:00+00'),
  (now() - interval '4 hours',                     :orgA, 'po_attachment',  13, 'unscannable', 'encrypted', null, 'ClamAV 1.4.6', '2026-11-24 00:00+00'),
  (now() - interval '4 hours',                     :orgB, 'po_attachment',  14, 'unscannable', 'encrypted', null, 'ClamAV 1.4.6', '2026-11-24 00:00+00'),
  (now() - interval '5 hours',                     :orgA, 'avatar',         15, 'unscannable', 'type_not_supported', null, 'ClamAV 1.4.6', '2026-11-24 00:00+00'),
  (now() - interval '6 hours',                     :orgA, 'item_photo',     16, 'not_scanned', 'organization_ceiling', null, null, null),
  (now() - interval '6 hours',                     :orgA, 'item_photo',     17, 'not_scanned', 'organization_ceiling', null, null, null),
  (now() - interval '6 hours',                     :orgB, 'item_photo',     18, 'not_scanned', 'organization_ceiling', null, null, null),
  (now() - interval '6 hours',                     null,  'item_photo',     19, 'not_scanned', 'organization_ceiling', null, null, null),
  (now() - interval '7 hours',                     :orgC, 'item_photo',     20, 'not_scanned', 'global_ceiling', null, null, null),
  (now() - interval '7 hours',                     :orgC, 'item_photo',     21, 'not_scanned', 'global_ceiling', null, null, null),
  (now() - interval '7 hours',                     :orgC, 'item_photo',     22, 'not_scanned', 'global_ceiling', null, null, null),
  (now() - interval '8 hours',                     :orgC, 'procedure_video', 70000000, 'not_scanned', 'too_large', null, null, null),
  -- The newest row that names an engine (an error answer can carry one), then a newer one that names none.
  (now() - interval '1 minute',                    :orgA, 'avatar',         23, 'not_scanned', 'no_answer', null, 'ClamAV 1.5.0', null),
  (now() - interval '10 seconds',                  :orgA, 'avatar',         24, 'not_scanned', 'misconfigured', null, null, null);
select is(
  pg_temp.summary(7),
  '{"days": 7,
    "verdicts": {"clean": 3, "found": 1, "unscannable": 3, "not_scanned": 10},
    "rows": [{"verdict": "clean", "reason": null, "count": 3},
             {"verdict": "found", "reason": null, "count": 1},
             {"verdict": "unscannable", "reason": "encrypted", "count": 2},
             {"verdict": "unscannable", "reason": "type_not_supported", "count": 1},
             {"verdict": "not_scanned", "reason": "organization_ceiling", "count": 4},
             {"verdict": "not_scanned", "reason": "global_ceiling", "count": 3},
             {"verdict": "not_scanned", "reason": "misconfigured", "count": 1},
             {"verdict": "not_scanned", "reason": "no_answer", "count": 1},
             {"verdict": "not_scanned", "reason": "too_large", "count": 1}],
    "newest_library_date": "2026-11-24T00:00:00+00:00",
    "newest_engine": "ClamAV 1.5.0",
    "organizations_at_ceiling": 2,
    "record_cap_days": 0}'::jsonb,
  '0488/33: the summary of a fixed set: exact counts by verdict and by reason, the window''s edge taken, the newest library date and engine, two organizations at their ceiling (a row with none is counted in rows only), no day at a bound');
select is(
  array[(select (public.upload_scan_summary(7) ->> 'since')::timestamptz = now() - interval '7 days'),
        (pg_temp.summary(8) -> 'verdicts' ->> 'found') = '2',
        (pg_temp.summary(8) ->> 'newest_library_date') = '2026-11-26T05:00:00+00:00'],
  array[true, true, true],
  '0488/34: the window starts exactly p_days ago: a row a microsecond older is in the next day''s window, with its library date');
select is(
  array[pg_temp.summary(0) ->> 'days', pg_temp.summary(-5) ->> 'days', pg_temp.summary(null) ->> 'days',
        pg_temp.summary(31) ->> 'days', pg_temp.summary(32) ->> 'days', pg_temp.summary(2147483647) ->> 'days',
        (pg_temp.summary(1) -> 'verdicts')::text],
  array['1', '1', '1', '31', '31', '31', '{"clean": 2, "found": 1, "not_scanned": 10, "unscannable": 3}'],
  '0488/35: p_days is clamped to 1..31 (null is 1), never an error');
select is(
  (select array[position(:orgA in s::text), position(:orgB in s::text), position(:orgC in s::text),
                position('Scan Test Org' in s::text)]
     from (select public.upload_scan_summary(31) as s) x),
  array[0, 0, 0, 0],
  '0488/36: the answer names no organization, by id or by name');
select is(
  (select array_agg(distinct x.ks)
     from (select (select string_agg(k, ',' order by k) from jsonb_object_keys(r) k) as ks
             from jsonb_array_elements(pg_temp.summary(31) -> 'rows') r) x),
  array['count,reason,verdict'],
  '0488/37: each row of the answer is {verdict, reason, count} and nothing else (the web reader''s shape)');
-- A day at each bound: 2,000 not_scanned three days ago, 1,000 scanned five days ago.
insert into public.upload_scans (recorded_at, surface, size_bytes, verdict, reason)
  select date_trunc('day', now(), 'UTC') - interval '3 days' + interval '1 hour', 'avatar', 1, 'not_scanned', 'too_large'
    from generate_series(1, 2000);
insert into public.upload_scans (recorded_at, surface, size_bytes, verdict)
  select date_trunc('day', now(), 'UTC') - interval '5 days' + interval '1 hour', 'avatar', 1, 'clean'
    from generate_series(1, 1000);
select is(
  array[pg_temp.summary(7) ->> 'record_cap_days', pg_temp.summary(4) ->> 'record_cap_days',
        pg_temp.summary(2) ->> 'record_cap_days'],
  array['2', '1', '0'],
  '0488/38: the days on which a daily bound of the record was reached, by kind, within the window');
-- 250 reasons.
insert into public.upload_scans (recorded_at, surface, size_bytes, verdict, reason)
  select now() - interval '1 hour', 'avatar', 1, 'not_scanned', 'reason_' || g from generate_series(1, 250) g;
select is(
  array[jsonb_array_length(pg_temp.summary(1) -> 'rows'), (pg_temp.summary(1) -> 'verdicts' ->> 'not_scanned')::integer],
  array[200, 260],
  '0488/39: at most 200 rows; the verdict counts stay exact');
select is(
  (select array[p.provolatile::text, p.prorettype::regtype::text] from pg_proc p
    where p.oid = 'public.upload_scan_summary(integer)'::regprocedure),
  array['s', 'jsonb'],
  '0488/40: the summary is STABLE: Postgres refuses any write in it');

-- ── 6. Retention ────────────────────────────────────────────────────────────
delete from public.upload_scans;
insert into public.upload_scans (recorded_at, surface, size_bytes, verdict, reason)
  select now() - interval '90 days' - interval '1 second' - make_interval(secs => g), 'avatar', g, 'not_scanned', 'too_large'
    from generate_series(1, 5001) g;
insert into public.upload_scans (recorded_at, surface, size_bytes, verdict, reason) values
  (now() - interval '90 days', 'avatar', 0, 'not_scanned', 'too_large'),
  (now() - interval '89 days', 'avatar', 0, 'not_scanned', 'too_large'),
  (now(), 'avatar', 0, 'not_scanned', 'too_large');
select is(
  array[pg_temp.svc('select public.purge_upload_scans()::text'),
        pg_temp.now_text($q$select min(size_bytes)::text || '/' || count(*) from public.upload_scans where size_bytes > 0$q$),
        pg_temp.svc('select public.purge_upload_scans()::text'),
        pg_temp.svc('select public.purge_upload_scans()::text'),
        pg_temp.now_text('select count(*) from public.upload_scans')],
  array['{"deleted": 5000}', '1/1', '{"deleted": 1}', '{"deleted": 0}', '3'],
  '0488/41: the purge removes rows older than 90 days, 5,000 a call, oldest first, until none is left; 90 days and newer stay');

-- ── 7. An organization's deletion ───────────────────────────────────────────
delete from public.upload_scans;
insert into public.upload_scans (organization_id, surface, size_bytes, verdict, reason) values
  (:orgC, 'item_photo', 1, 'not_scanned', 'organization_ceiling'),
  (:orgC, 'item_photo', 2, 'not_scanned', 'too_large'),
  (:orgA, 'item_photo', 3, 'not_scanned', 'organization_ceiling');
delete from public.organizations where id = :orgC;
select is(
  (select array_agg(s.size_bytes || ':' || coalesce(s.organization_id::text, 'none') order by s.size_bytes)
     from public.upload_scans s),
  array['1:none', '2:none', '3:' || :orgA],
  '0488/42: deleting an organization keeps its rows and empties their organization; other rows are untouched');

-- ── 8. The file ─────────────────────────────────────────────────────────────
select is(
  pg_temp.replay(null, '$upload_scans_preflight$'),
  '55000|upload_scans_preflight|upload_scans_preflight: a table, index or type name this file creates is taken (or this file already ran); a function name this file creates is taken (or this file already ran);',
  '0488/43: on the schema as it is, the preflight refuses: every name is taken (a second run stops here)');
select is(
  array[pg_temp.replay(pg_temp.drops(), '$upload_scans_preflight$'),
        pg_temp.replay(pg_temp.drops() || '; create table public.upload_scans_other (x integer)', '$upload_scans_preflight$'),
        pg_temp.replay(pg_temp.drops() || $q$; create function public.purge_upload_scans() returns integer language sql as 'select 1'$q$,
                       '$upload_scans_preflight$'),
        pg_temp.replay(pg_temp.drops() || '; alter table public.organizations force row level security', '$upload_scans_preflight$')],
  array['ok',
        '55000|upload_scans_preflight|upload_scans_preflight: a table, index or type name this file creates is taken (or this file already ran);',
        '55000|upload_scans_preflight|upload_scans_preflight: a function name this file creates is taken (or this file already ran);',
        '55000|upload_scans_preflight|upload_scans_preflight: public.organizations is not as expected (kind r, owner postgres, forced row security true);'],
  '0488/44: on the schema without the migration the preflight passes; a name taken alone, or forced row security on organizations, is refused');
select is(
  array[pg_temp.replay(null, '$upload_scans_postcondition$'),
        split_part(pg_temp.replay('grant select on public.upload_scans to authenticated', '$upload_scans_postcondition$'), '|', 2),
        split_part(pg_temp.replay('grant select (surface) on public.upload_scans to service_role', '$upload_scans_postcondition$'), '|', 2),
        split_part(pg_temp.replay('grant execute on function public.upload_scan_summary(integer) to anon', '$upload_scans_postcondition$'), '|', 2),
        split_part(pg_temp.replay('grant execute on function public._upload_scan_limits() to service_role', '$upload_scans_postcondition$'), '|', 2),
        split_part(pg_temp.replay('create policy upload_scans_test on public.upload_scans for select to authenticated using (true)',
                                  '$upload_scans_postcondition$'), '|', 2),
        split_part(pg_temp.replay('create index upload_scans_test_idx on public.upload_scans (verdict)', '$upload_scans_postcondition$'), '|', 2),
        split_part(pg_temp.replay('alter table public.upload_scans add column file_name text', '$upload_scans_postcondition$'), '|', 2),
        split_part(pg_temp.replay('alter table public.upload_scans drop constraint upload_scans_signature', '$upload_scans_postcondition$'), '|', 2),
        split_part(pg_temp.replay('alter function public.upload_scan_summary(integer) volatile', '$upload_scans_postcondition$'), '|', 2),
        split_part(pg_temp.replay('alter table public.upload_scans disable row level security', '$upload_scans_postcondition$'), '|', 2),
        pg_temp.replay(null, '$upload_scans_postcondition_calls$'),
        pg_temp.replay('grant execute on function public.upload_scan_summary(integer) to anon', '$upload_scans_postcondition_calls$'),
        pg_temp.replay('grant execute on function public._upload_scan_limits() to service_role', '$upload_scans_postcondition_calls$'),
        pg_temp.replay('revoke execute on function public.purge_upload_scans() from service_role', '$upload_scans_postcondition_calls$')],
  array['ok'] || array_fill('upload_scans_postcondition'::text, array[10])
  || array['ok',
           '55000|upload_scans_postcondition|upload_scans_postcondition: upload_scan_summary(integer) is not service_role only;',
           '55000|upload_scans_postcondition|upload_scans_postcondition: _upload_scan_limits() is executable by an API role;',
           '55000|upload_scans_postcondition|upload_scans_postcondition: purge_upload_scans() is not service_role only;'],
  '0488/45: both post-condition blocks pass on the end state described and refuse each wrong one (a table grant, a column grant, a function grant, a policy, an index, a column, a check dropped, a volatility, row security off; who may call each function)');
create function pg_temp.prelude_locks() returns text language plpgsql as $$
declare
  v_sql text := pg_temp.mig('$upload_scans_lock$');
  v_before text[];
  v_after text[];
begin
  if v_sql = '' then
    return 'missing';
  end if;
  select coalesce(array_agg(c.relname || ':' || l.mode order by c.relname, l.mode), '{}') into v_before
    from pg_locks l join pg_class c on c.oid = l.relation
   where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted and c.relname = 'organizations';
  begin
    execute v_sql;
    select coalesce(array_agg(c.relname || ':' || l.mode order by c.relname, l.mode), '{}') into v_after
      from pg_locks l join pg_class c on c.oid = l.relation
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted and c.relname = 'organizations';
    raise exception 'pg_temp.prelude_locks: undone';
  exception when others then
    if sqlerrm <> 'pg_temp.prelude_locks: undone' then
      return 'raised:' || sqlstate;
    end if;
  end;
  return (select coalesce(string_agg(x, ',' order by x), 'none') from unnest(v_after) x where x <> all (v_before));
end;
$$;
select is(
  pg_temp.prelude_locks(),
  'organizations:ShareRowExclusiveLock',
  '0488/46: the lock prelude takes exactly SHARE ROW EXCLUSIVE on organizations (the foreign key''s lock), NOWAIT');
select is(
  (select array_agg(p.proname || ':' || coalesce((select c from unnest(p.proconfig) c where c like 'lock_timeout=%'), '-')
                    order by p.proname)
     from pg_proc p where pg_temp.is_ours(p.oid) and p.prosecdef),
  array['purge_upload_scans:lock_timeout=2s', 'record_upload_scan:lock_timeout=2s', 'upload_scan_summary:lock_timeout=2s'],
  '0488/47: every function waits for a lock at most 2 seconds');
select is(
  (select array[pg_temp.mig_first_last(true), pg_temp.mig_first_last(false)]),
  array['set lock_timeout = ''900ms''', 'reset lock_timeout'],
  '0488/48: the file sets its lock_timeout first and resets it last, so the setting does not carry into a later file of the same push');

select * from finish();
rollback;
