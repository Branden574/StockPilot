-- 0627_rate_limit_counts_concurrent_first_requests.sql
--
-- The limiter's counting step (public.increment_rate_limit, 0048) answers and
-- counts every request, including requests that are the first of their key
-- and arrive together. Before this file the second of two such requests
-- found no row (the row lock of "select ... for update" locks nothing when
-- there is no row), tried the same insert, waited for the first to commit and
-- then failed with a duplicate key on rate_limit_buckets_pkey (23505): that
-- request got an error instead of an answer, and its count was lost. The
-- web limiter turns an error into "allowed" (open mode) or "refused" (closed
-- mode); the account recovery-code check, which calls the function directly,
-- fails the call.
--
-- WHAT: the function is restated whole from 0048 with one change: the insert
-- of a missing row is "on conflict (key) do nothing". A request that lost the
-- insert waits for the winner to finish, then takes the row lock and goes
-- through the same steps as any later request (count, cap, expired window),
-- so both requests are answered and both are counted. The lookup and insert
-- repeat, at most five times, in case the row is removed between the two
-- (a claim given back); past that the call raises P0001, hint
-- rate_limit_busy. Every limit, window, key, grant and answer is as before.
--
-- WHO CHANGES: no one using StockPilot in the normal way. A request that
-- would have failed with a duplicate key is answered.
--
-- DATA SAFETY: no stored row changes and nothing is dropped.
--
-- WHAT A DEPLOYER MUST NOT DO AFTERWARDS: do not restore 0048's body; do not
-- grant the function to authenticated or anon.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- No table lock, at any point: the preflight reads catalogs only, and CREATE
-- OR REPLACE FUNCTION locks no table. The function's catalog row is written;
-- a call in flight does not hold the file up. lock_timeout 900ms bounds
-- anything unforeseen (55P03, nothing applied).
-- scripts/db-concurrency/0627_rate_limit_first_requests_race.sh checks the
-- behaviour with real sessions.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- 55000 hint rate_limit_race_preflight: drift or a second run; nothing
--   applied.
-- 55000 hint rate_limit_race_postcheck: the file did not leave the intended
--   state; nothing applied.
-- 55P03: busy; run it again.
--
-- ── ORDER ──────────────────────────────────────────────────────────────────
-- After 0048 (the function), 0318 (its grants) and 0548 (a caller that pins
-- the 0048 body; it is re-pinned by this file's branch).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $rl_pre$
declare
  v_bad text := '';
  v_n   integer;
  r     record;
begin
  select count(*) into v_n
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname = 'increment_rate_limit';
  if v_n <> 1 then
    v_bad := v_bad || format(' %s functions named public.increment_rate_limit;', v_n);
  end if;

  select md5(p.prosrc) as got_src, p.prosecdef as got_definer, p.proconfig as got_config,
         pg_get_userbyid(p.proowner) as got_owner, coalesce(p.proacl::text, '') as got_acl,
         pg_get_function_result(p.oid) as got_res
    into r
    from pg_proc p
   where p.oid = to_regprocedure('public.increment_rate_limit(text, integer, integer)');
  if not found then
    v_bad := v_bad || ' public.increment_rate_limit(text, integer, integer) missing;';
  elsif r.got_src <> '96d87ab16d9ff63468ac261a3f76139f'
        or r.got_definer is not true
        or r.got_config is distinct from array['search_path=public']
        or r.got_owner <> 'postgres'
        or r.got_acl <> '{postgres=X/postgres,service_role=X/postgres}'
        or r.got_res <> 'TABLE(allowed boolean, count integer, reset_at timestamp with time zone)' then
    v_bad := v_bad || format(' public.increment_rate_limit(text, integer, integer) drifted (md5 %s, definer %s, config %s, owner %s, grants %s, returns %s);',
                             r.got_src, r.got_definer, r.got_config, r.got_owner, r.got_acl, r.got_res);
  end if;

  -- The conflict target is the primary key on key alone.
  if not exists (select 1
                   from pg_constraint c
                  where c.conrelid = 'public.rate_limit_buckets'::regclass
                    and c.contype = 'p'
                    and (select array_agg(a.attname::text) from pg_attribute a
                          where a.attrelid = c.conrelid and a.attnum = any (c.conkey)) = array['key']) then
    v_bad := v_bad || ' public.rate_limit_buckets has no primary key on key alone;';
  end if;

  if v_bad <> '' then
    raise exception 'rate_limit_race_preflight:%', v_bad
      using errcode = '55000', hint = 'rate_limit_race_preflight';
  end if;
end;
$rl_pre$;

-- ═══ 1. The function, restated from 0048 with the one change ══════════════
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
  v_try           integer;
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

  -- Take the row lock; when there is no row, make it. A request that loses
  -- the insert to a request of the same key waits for it, inserts nothing
  -- and looks again: it then finds the row and counts like any later request.
  for v_try in 1..5 loop
    select * into v_row
      from public.rate_limit_buckets
     where key = p_key
     for update;

    exit when found;

    v_window_ends := v_now + (p_window_ms || ' milliseconds')::interval;
    insert into public.rate_limit_buckets (key, count, window_started_at, window_ms, expires_at)
    values (p_key, 1, v_now, p_window_ms, v_window_ends)
    on conflict (key) do nothing;
    if found then
      return query select true, 1, v_window_ends;
      return;
    end if;
  end loop;

  if v_row.key is null then
    raise exception 'rate_limit_bucket_busy' using errcode = 'P0001', hint = 'rate_limit_busy';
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
$$;

-- Grants as 0318 left them: nothing new is granted or taken away. CREATE OR
-- REPLACE keeps the ACL; the post-check proves it.

-- ═══ 2. Post-check ═════════════════════════════════════════════════════════
do $rl_post$
declare
  v_bad text := '';
  r     record;
begin
  select md5(p.prosrc) as got_src, p.prosecdef as got_definer, p.proconfig as got_config,
         pg_get_userbyid(p.proowner) as got_owner, coalesce(p.proacl::text, '') as got_acl,
         pg_get_function_result(p.oid) as got_res
    into r
    from pg_proc p
   where p.oid = to_regprocedure('public.increment_rate_limit(text, integer, integer)');
  if not found then
    v_bad := v_bad || ' public.increment_rate_limit(text, integer, integer) missing;';
  elsif r.got_src <> '59dc698c9b7fb184ee62f0ff0ae24244'
        or r.got_definer is not true
        or r.got_config is distinct from array['search_path=public']
        or r.got_owner <> 'postgres'
        or r.got_acl <> '{postgres=X/postgres,service_role=X/postgres}'
        or r.got_res <> 'TABLE(allowed boolean, count integer, reset_at timestamp with time zone)' then
    v_bad := v_bad || format(' public.increment_rate_limit(text, integer, integer) drifted (md5 %s, definer %s, config %s, owner %s, grants %s, returns %s);',
                             r.got_src, r.got_definer, r.got_config, r.got_owner, r.got_acl, r.got_res);
  end if;
  if v_bad <> '' then
    raise exception 'rate_limit_race_postcheck:%', v_bad
      using errcode = '55000', hint = 'rate_limit_race_postcheck';
  end if;
end;
$rl_post$;

reset lock_timeout;
