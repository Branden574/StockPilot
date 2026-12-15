-- supabase/tests/0627_rate_limit_counts_concurrent_first_requests.test.sql
-- pgTAP proof for migration 0627: public.increment_rate_limit inserts a missing
-- bucket row with "on conflict (key) do nothing" and then counts through the
-- row lock like any later request, so two first requests of one key are both
-- answered and both counted (before, the second failed with a duplicate key).
-- Two sessions cannot be made in a pgTAP file: the concurrency itself is
-- proven by scripts/db-concurrency/0627_rate_limit_first_requests_race.sh.
-- This file proves what a single session can: the pinned header, body and
-- grants, the answers (count, cap, expired window, cleanup), that no insert of
-- a bucket is left without its conflict clause, and the preflight and
-- post-check replayed from the statements the CLI recorded.
--
-- Fixtures as the test superuser. Keys made up (rl0627:...). begin/rollback:
-- nothing leaks.

begin;
select plan(20);

-- 0048's body, as the function was before this file (md5 96d87ab1).
create function pg_temp.old_body_sql() returns text language sql as $f$
  select $old$
create or replace function public.increment_rate_limit(
  p_key       text,
  p_limit     integer,
  p_window_ms integer
)
returns table (allowed boolean, count integer, reset_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now           timestamptz := now();
  v_row           public.rate_limit_buckets%rowtype;
  v_window_ends   timestamptz;
begin
  -- Opportunistic cleanup: drop a handful of expired rows on every
  -- call so the table stays bounded without a separate cron. Postgres
  -- DELETE doesn't accept LIMIT directly — emulate via ctid subquery.
  delete from public.rate_limit_buckets
   where ctid in (
     select ctid from public.rate_limit_buckets
      where expires_at < v_now - interval '1 minute'
      limit 50
   );

  select * into v_row
    from public.rate_limit_buckets
   where key = p_key
   for update;

  if not found then
    v_window_ends := v_now + (p_window_ms || ' milliseconds')::interval;
    insert into public.rate_limit_buckets (key, count, window_started_at, window_ms, expires_at)
    values (p_key, 1, v_now, p_window_ms, v_window_ends);
    return query select true, 1, v_window_ends;
    return;
  end if;

  v_window_ends := v_row.window_started_at + (v_row.window_ms || ' milliseconds')::interval;

  -- Window expired — reset.
  if v_window_ends <= v_now then
    v_window_ends := v_now + (p_window_ms || ' milliseconds')::interval;
    update public.rate_limit_buckets
       set count = 1,
           window_started_at = v_now,
           window_ms = p_window_ms,
           expires_at = v_window_ends
     where key = p_key;
    return query select true, 1, v_window_ends;
    return;
  end if;

  -- Window active but at the cap.
  if v_row.count >= p_limit then
    return query select false, v_row.count, v_window_ends;
    return;
  end if;

  -- Increment.
  update public.rate_limit_buckets
     set count = v_row.count + 1
   where key = p_key;
  return query select true, v_row.count + 1, v_window_ends;
end;
$$
$old$
$f$;

-- The statements the CLI recorded for this migration (found by its name) that
-- open the block tagged p_tag, and how many there are.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'rate_limit_counts_concurrent_first_requests' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'rate_limit_counts_concurrent_first_requests' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;

-- The recorded block run again after p_prep, ALWAYS undone: 'ok', or
-- '<sqlstate>:<hint>:' and what its message names, sorted.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_blk text := pg_temp.mig(p_tag);
begin
  if v_blk = '' then
    return 'missing';
  end if;
  begin
    if p_prep is not null then
      execute p_prep;
    end if;
    execute v_blk;
    raise exception using errcode = 'XX627', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX627' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(v_hint, '') || ':'
         || coalesce((select string_agg(m[1], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '(public\.increment_rate_limit\(text, integer, integer\) (?:drifted|missing)|[0-9]+ functions named|public\.rate_limit_buckets has no primary key)', 'g') m),
                     v_msg);
end $$;

-- ══ H. The header, the body, the grants ═══════════════════════════════════
select is(
  (select md5(p.prosrc) || '|' || p.prosecdef::text || '|' || coalesce(array_to_string(p.proconfig, ';'), '') || '|'
          || pg_get_userbyid(p.proowner) || '|' || pg_get_function_result(p.oid) || '|' || p.provolatile::text || '|' || (select l.lanname from pg_language l where l.oid = p.prolang)
     from pg_proc p where p.oid = 'public.increment_rate_limit(text, integer, integer)'::regprocedure),
  '59dc698c9b7fb184ee62f0ff0ae24244|true|search_path=public|postgres|TABLE(allowed boolean, count integer, reset_at timestamp with time zone)|v|plpgsql',
  'H1: the body is 0627''s (md5 59dc698c), SECURITY DEFINER, search_path public, owned by postgres, same answer shape, volatile, plpgsql');
select is(
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'increment_rate_limit'),
  1::bigint, 'H2: the only function of its name');
select is(
  (select p.proacl::text from pg_proc p where p.oid = 'public.increment_rate_limit(text, integer, integer)'::regprocedure),
  '{postgres=X/postgres,service_role=X/postgres}',
  'H3: the grants are 0318''s: postgres and service_role only');
select is(
  has_function_privilege('anon', 'public.increment_rate_limit(text, integer, integer)', 'EXECUTE')::text
  || has_function_privilege('authenticated', 'public.increment_rate_limit(text, integer, integer)', 'EXECUTE')::text
  || has_function_privilege('service_role', 'public.increment_rate_limit(text, integer, integer)', 'EXECUTE')::text,
  'falsefalsetrue', 'H4: anon and authenticated cannot run it, service_role can');
select is(
  (select (select count(*) from regexp_matches(p.prosrc, 'insert into public\.rate_limit_buckets', 'gi'))::text
          || '|' || (select count(*) from regexp_matches(p.prosrc, 'on conflict \(key\) do nothing', 'g'))::text
          || '|' || (position('on conflict (key) do nothing' in p.prosrc) > position('insert into public.rate_limit_buckets' in p.prosrc))::text
     from pg_proc p where p.oid = 'public.increment_rate_limit(text, integer, integer)'::regprocedure),
  '1|1|true', 'H5: the one insert of a bucket row carries its conflict clause (a plain insert would fail with a duplicate key when two first requests meet)');
select is(
  (select md5(substring(b from '[$][$](.*)[$][$]'))
     from (select pg_temp.old_body_sql() as b) x),
  '96d87ab16d9ff63468ac261a3f76139f', 'H6: the saved 0048 body is the one 0548 and 0627 pin');

-- ══ A. The answers, as before ═════════════════════════════════════════════
select is(
  (select string_agg(r.allowed::text || ':' || r.count::text, ',' order by g)
     from generate_series(1, 5) g, lateral public.increment_rate_limit('rl0627:cap' || (g * 0)::text, 3, 60000) r),
  'true:1,true:2,true:3,false:3,false:3', 'A1: a new key counts 1, 2, 3, and the fourth and fifth are refused without counting (limit 3)');
select is(
  (select count || '|' || window_ms || '|' || (expires_at > window_started_at)::text
     from public.rate_limit_buckets where key = 'rl0627:cap0'),
  '3|60000|true', 'A2: the row holds the count, the window and an end');
select is(
  (select count(distinct r.reset_at) from generate_series(1, 3) g, lateral public.increment_rate_limit('rl0627:one' || (g * 0)::text, 10, 60000) r),
  1::bigint, 'A3: every answer of a window carries the same reset time');
insert into public.rate_limit_buckets (key, count, window_started_at, window_ms, expires_at)
values ('rl0627:old', 7, now() - interval '2 hours', 1000, now() - interval '2 hours');
select is(
  (select r.allowed::text || ':' || r.count::text from public.increment_rate_limit('rl0627:old', 10, 60000) r),
  'true:1', 'A4: an expired window is reset: the call is allowed and counts 1');
select is(
  (select count || '|' || window_ms from public.rate_limit_buckets where key = 'rl0627:old'),
  '1|60000', 'A5: and the row carries the new window');
insert into public.rate_limit_buckets (key, count, window_started_at, window_ms, expires_at)
values ('rl0627:gone', 1, now() - interval '3 hours', 1000, now() - interval '3 hours');
select public.increment_rate_limit('rl0627:other', 10, 60000);
select is(
  (select count(*) from public.rate_limit_buckets where key = 'rl0627:gone'),
  0::bigint, 'A6: a call still removes expired rows (the cleanup is kept)');
select is(
  (select r.allowed::text || ':' || r.count::text from public.increment_rate_limit('rl0627:zero', 0, 60000) r),
  'true:1', 'A7: the first call of a key is allowed even with a limit of 0, as before (the cap applies from the second)');
select is(
  (select r.allowed::text || ':' || r.count::text from public.increment_rate_limit('rl0627:zero', 0, 60000) r),
  'false:1', 'A8: and the second is refused');

-- ══ P. The preflight, replayed ════════════════════════════════════════════
select is(pg_temp.mig_count('$rl_pre$') || ' / ' || pg_temp.mig_count('$rl_post$'), '1 / 1',
  'P1: the CLI recorded the preflight and the post-check once each');
select is(pg_temp.try_block('$rl_pre$', null),
  '55000:rate_limit_race_preflight:public.increment_rate_limit(text, integer, integer) drifted',
  'P2: run again after the migration, the preflight stops before changing anything (55000) and names the function');
select is(pg_temp.try_block('$rl_pre$', pg_temp.old_body_sql()), 'ok',
  'P3: on the state before the migration (0048''s body) the preflight passes');
select is(
  pg_temp.try_block('$rl_pre$', replace(pg_temp.old_body_sql(), E'\nbegin\n', E'\nbegin\n  -- drift probe\n'))
  || ' / ' || pg_temp.try_block('$rl_pre$', pg_temp.old_body_sql() || ';' || 'grant execute on function public.increment_rate_limit(text, integer, integer) to authenticated')
  || ' / ' || pg_temp.try_block('$rl_pre$', pg_temp.old_body_sql() || ';' || 'drop function public.increment_rate_limit(text, integer, integer)')
  || ' / ' || pg_temp.try_block('$rl_pre$', pg_temp.old_body_sql() || ';' || 'create function public.increment_rate_limit(p_key text) returns integer language sql as ''select 1'''),
  '55000:rate_limit_race_preflight:public.increment_rate_limit(text, integer, integer) drifted'
  || ' / 55000:rate_limit_race_preflight:public.increment_rate_limit(text, integer, integer) drifted'
  || ' / 55000:rate_limit_race_preflight:0 functions named, public.increment_rate_limit(text, integer, integer) missing'
  || ' / 55000:rate_limit_race_preflight:2 functions named',
  'P4: on that state, a changed body, a changed ACL, a missing function and a second function of the name each stop it (55000), named');
select is(pg_temp.try_block('$rl_post$', null), 'ok',
  'P5: the post-check, run again on the state after the migration, passes');
select is(
  pg_temp.try_block('$rl_post$', pg_temp.old_body_sql())
  || ' / ' || pg_temp.try_block('$rl_post$', 'grant execute on function public.increment_rate_limit(text, integer, integer) to authenticated'),
  '55000:rate_limit_race_postcheck:public.increment_rate_limit(text, integer, integer) drifted'
  || ' / 55000:rate_limit_race_postcheck:public.increment_rate_limit(text, integer, integer) drifted',
  'P6: after the migration, 0048''s body or a changed ACL each stop the post-check (55000), named');

select * from finish();
rollback;
