-- supabase/tests/0485_platform_console_tools.test.sql
-- Proves migration 0485: the platform console's read of one account's
-- sessions, its "end one session" function, and the platform audit words of
-- the next console tools.
--
-- WHAT IS PINNED
--   1. public.admin_list_user_sessions(uuid) and
--      public.admin_revoke_session(uuid, uuid), and no other function of
--      those names: plpgsql, SECURITY DEFINER, not STRICT, owned by the role
--      that owns 0308's admin_revoke_user_sessions (the migration role, which
--      may read and delete auth.sessions rows), search_path pg_catalog,
--      pg_temp, lock_timeout 2s; the list STABLE, the end VOLATILE. EXECUTE
--      for service_role only (nothing for PUBLIC, anon or authenticated); a
--      signed-in member and a signed-out caller are refused by the grant,
--      and, if a grant ever slipped, by the second lock in each body (and
--      INV-25 would name both).
--   2. The list: exactly list_my_sessions()'s columns, of its types (pinned
--      as text, so a column added later is a deliberate edit), and for the
--      account's own sessions the same values list_my_sessions() gives the
--      account itself; no body names a token, a token hash or a key. Only
--      that account's sessions; newest activity first (the last refresh,
--      else the sign-in), then the session id; at most 50. A null or unknown
--      account: no rows.
--   3. The end: it deletes the session only when it belongs to the account
--      named, and returns that account; a session of another account, a
--      null in either argument, an unknown id and an id already ended return
--      null and delete nothing; the same account's other session and another
--      account's session survive; the deleted session's refresh tokens,
--      authenticator claims and name go with it (Auth's own foreign keys,
--      every one onto auth.sessions ON DELETE CASCADE) while the others'
--      stay; the account itself is not touched.
--   4. platform_admin_audit's action check accepts exactly the fourteen words
--      0476 left and the twenty-two this file adds; each of the thirty-six
--      inserts; an unknown word and near misses of new words are still
--      refused by the action check itself; the check is validated; the
--      table's other constraints and its posture (row security on, no
--      policy) are unchanged.
--
-- Every account, session, token and address is made up (the addresses from
-- the documentation ranges). Times are compared as text in UTC. Wrapped in
-- begin/rollback: nothing leaks. Run via `supabase test db` after
-- `supabase db reset`.
begin;

select plan(42);

set local timezone = 'UTC';

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- Every grant on a function other than its owner's, as role:privilege.
create function pg_temp.grants_of(p regprocedure) returns text[] language sql as $$
  select coalesce(array_agg(case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end
                            || ':' || x.privilege_type order by 1), '{}'::text[])
    from pg_proc pr, aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) x
   where pr.oid = p and x.grantee <> pr.proowner;
$$;
-- The SQLSTATE and message of a refused statement, or 'no error' (a
-- statement that runs is kept).
create function pg_temp.refusal(p_sql text) returns text language plpgsql as $$
declare
  v_state text;
  v_msg   text;
begin
  execute p_sql;
  return 'no error';
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  return v_state || '|' || v_msg;
end;
$$;
grant execute on function pg_temp.refusal(text) to anon, authenticated, service_role;
-- Runs a statement and undoes it: 'ok', or the SQLSTATE and the constraint
-- it raised for.
create function pg_temp.try(p_sql text) returns text language plpgsql as $$
declare
  v_state text;
  v_con   text;
begin
  begin
    execute p_sql;
    raise exception 'pg_temp.try: undone';
  exception when others then
    if sqlerrm = 'pg_temp.try: undone' then
      return 'ok';
    end if;
    get stacked diagnostics v_state = returned_sqlstate, v_con = constraint_name;
    return v_state || ':' || coalesce(v_con, '-');
  end;
end;
$$;
-- This file's two functions.
create function pg_temp.is_ours(p oid) returns boolean language sql stable as $$
  select exists (select 1 from pg_proc x
                  where x.oid = p and x.pronamespace = 'public'::regnamespace
                    and x.proname in ('admin_list_user_sessions', 'admin_revoke_session'));
$$;
-- security_invariants INV-25 over this file's functions: its conditions, its
-- strip pass and its gate words, word for word. The names it would report.
create function pg_temp.inv25_names() returns text language sql as $$
  select coalesce(string_agg(p.proname, ', ' order by p.proname collate "C"), '')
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
-- The fixture sessions of u1 and u2 still there, by their last digit (1 to
-- 4), in order.
create function pg_temp.sessions_left() returns text language sql as $$
  select coalesce(string_agg(right(s.id::text, 1), ',' order by s.id), '')
    from auth.sessions s
   where s.id::text like 'c0485000-0000-4000-8000-00000000000_';
$$;
-- One row of a session list as text, in the columns' order.
create function pg_temp.row_text(p_id uuid, p_ua text, p_ip text, p_created timestamptz, p_refreshed timestamptz,
                                 p_aal text, p_not_after timestamptz, p_name text)
returns text language sql as $$
  select concat_ws('|', right(p_id::text, 3), coalesce(p_ua, '-'), coalesce(p_ip, '-'), coalesce(p_created::text, '-'),
                   coalesce(p_refreshed::text, '-'), coalesce(p_aal, '-'), coalesce(p_not_after::text, '-'),
                   coalesce(p_name, '-'));
$$;

-- Made-up ids: accounts u1 (the one whose session ends), u2 (another
-- account), u3 (an account with 55 sessions), the actor of the audit rows;
-- sessions s1 and s2 of u1, s3 of u2, s4 never made, and u3's 101 to 155.
\set u1    '\'b0485000-0000-4000-8000-000000000001\''
\set u2    '\'b0485000-0000-4000-8000-000000000002\''
\set u3    '\'b0485000-0000-4000-8000-000000000003\''
\set u9    '\'b0485000-0000-4000-8000-000000000009\''
\set actor '\'b0485000-0000-4000-8000-0000000000d1\''
\set s1    '\'c0485000-0000-4000-8000-000000000001\''
\set s2    '\'c0485000-0000-4000-8000-000000000002\''
\set s3    '\'c0485000-0000-4000-8000-000000000003\''
\set s4    '\'c0485000-0000-4000-8000-000000000004\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:u1,    'one@ad85.test',   '{}'::jsonb),
  (:u2,    'two@ad85.test',   '{}'::jsonb),
  (:u3,    'three@ad85.test', '{}'::jsonb),
  (:actor, 'actor@ad85.test', '{}'::jsonb) on conflict (id) do nothing;

-- refreshed_at is stored without a zone, in UTC (Auth's clock).
insert into auth.sessions (id, user_id, created_at, updated_at, refreshed_at, aal, user_agent, ip, not_after) values
  (:s1, :u1, '2026-03-01 08:00:00+00', now(), '2026-03-01 10:00:00', 'aal2', 'Mozilla/5.0 (made-up laptop)',
   '203.0.113.7', null),
  (:s2, :u1, '2026-03-01 09:00:00+00', now(), null, 'aal1', 'made-up phone app', '2001:db8::5',
   '2026-04-01 00:00:00+00'),
  (:s3, :u2, '2026-03-01 11:00:00+00', now(), '2026-03-01 12:00:00', 'aal1', 'made-up tablet', '198.51.100.9', null);
-- u3: session 100 + n. A multiple of 3 was never refreshed and signed in at
-- T0 + n minutes; any other signed in a day before T0 and was last refreshed
-- at T0 + n minutes; but 155's last refresh is at T0 + 54 minutes, the same
-- time as 154's sign-in (the id decides).
insert into auth.sessions (id, user_id, created_at, updated_at, refreshed_at, aal)
select ('c0485000-0000-4000-8000-' || lpad((100 + n)::text, 12, '0'))::uuid, :u3,
       case when n % 3 = 0 then timestamptz '2026-03-02 00:00:00+00' + n * interval '1 minute'
            else timestamptz '2026-03-01 00:00:00+00' end,
       now(),
       case when n % 3 = 0 then null
            else (timestamptz '2026-03-02 00:00:00+00' + least(n, 54) * interval '1 minute') at time zone 'UTC' end,
       'aal1'
  from generate_series(1, 55) n;
insert into auth.refresh_tokens (token, user_id, session_id, revoked, created_at, updated_at) values
  ('ad85-token-1a', :u1, :s1, false, now(), now()),
  ('ad85-token-1b', :u1, :s1, true,  now(), now()),
  ('ad85-token-2',  :u1, :s2, false, now(), now()),
  ('ad85-token-3',  :u2, :s3, false, now(), now());
insert into auth.mfa_amr_claims (id, session_id, created_at, updated_at, authentication_method) values
  ('e0485000-0000-4000-8000-000000000001', :s1, now(), now(), 'password'),
  ('e0485000-0000-4000-8000-000000000002', :s1, now(), now(), 'totp'),
  ('e0485000-0000-4000-8000-000000000003', :s2, now(), now(), 'password');
-- s3's name row names another account (u1): no function writes such a row,
-- and list_my_sessions() shows a name only to the account that wrote it.
insert into public.user_session_names (session_id, user_id, name) values
  (:s1, :u1, 'Test laptop'),
  (:s2, :u1, 'Test phone'),
  (:s3, :u1, 'Not theirs');

-- ── 1. The functions, their owner and their privileges ─────────────────────
select has_function('public', 'admin_list_user_sessions', array['uuid'],
  '0485/1: admin_list_user_sessions(uuid) exists');
select has_function('public', 'admin_revoke_session', array['uuid', 'uuid'],
  '0485/2: admin_revoke_session(uuid, uuid) exists');
select is(
  (select array_agg(p.proname || '(' || pg_get_function_arguments(p.oid) || ') ' || pg_get_function_result(p.oid)
                    || ':' || l.lanname || ':' || p.prosecdef::text || ':' || p.provolatile::text || ':'
                    || p.proisstrict::text || ':' || array_to_string(p.proconfig, ',')
                    order by p.proname collate "C")
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.pronamespace = 'public'::regnamespace and p.proname in ('admin_list_user_sessions', 'admin_revoke_session')),
  array['admin_list_user_sessions(p_user_id uuid) TABLE(id uuid, user_agent text, ip text, created_at timestamp with time zone, refreshed_at timestamp with time zone, aal text, not_after timestamp with time zone, custom_name text):plpgsql:true:s:false:search_path=pg_catalog, pg_temp,lock_timeout=2s',
        'admin_revoke_session(p_session_id uuid, p_user_id uuid) uuid:plpgsql:true:v:false:search_path=pg_catalog, pg_temp,lock_timeout=2s'],
  '0485/3: exactly the two functions, with the designed arguments and results (the list''s columns pinned); plpgsql, SECURITY DEFINER, not STRICT, the list STABLE and the end VOLATILE, search_path pg_catalog, pg_temp, a lock wait of at most 2 s');
select is(
  pg_get_function_result('public.admin_list_user_sessions(uuid)'::regprocedure),
  pg_get_function_result('public.list_my_sessions()'::regprocedure),
  '0485/4: the list''s columns are list_my_sessions()''s, name for name and type for type');
select is(
  (select array_agg(pg_get_userbyid(p.proowner) || ':'
                    || has_table_privilege(p.proowner, 'auth.sessions', 'select')::text || ':'
                    || has_table_privilege(p.proowner, 'auth.sessions', 'delete')::text
                    order by p.proname collate "C")
     from pg_proc p where pg_temp.is_ours(p.oid)),
  (select array_fill(pg_get_userbyid(p.proowner) || ':true:true', array[2])
     from pg_proc p where p.oid = 'public.admin_revoke_user_sessions(uuid)'::regprocedure),
  '0485/5: both owned by the role that owns 0308''s admin_revoke_user_sessions, which may read and delete auth.sessions rows');
select is(
  array[pg_temp.grants_of('public.admin_list_user_sessions(uuid)')::text,
        pg_temp.grants_of('public.admin_revoke_session(uuid, uuid)')::text],
  array['{service_role:EXECUTE}', '{service_role:EXECUTE}'],
  '0485/6: the only grant on each is EXECUTE to service_role: nothing for PUBLIC, anon or authenticated');
select is(
  array[has_function_privilege('service_role', 'public.admin_list_user_sessions(uuid)', 'execute'),
        has_function_privilege('authenticated', 'public.admin_list_user_sessions(uuid)', 'execute'),
        has_function_privilege('anon', 'public.admin_list_user_sessions(uuid)', 'execute'),
        has_function_privilege('service_role', 'public.admin_revoke_session(uuid, uuid)', 'execute'),
        has_function_privilege('authenticated', 'public.admin_revoke_session(uuid, uuid)', 'execute'),
        has_function_privilege('anon', 'public.admin_revoke_session(uuid, uuid)', 'execute')],
  array[true, false, false, true, false, false],
  '0485/7: service_role may execute both; authenticated and anon may not');
select is(
  (select count(*)::int from pg_proc p
    where pg_temp.is_ours(p.oid)
      and p.prosrc ~* '(auth\.uid|auth\.jwt|has_org_role|has_permission|is_org_member)'),
  0,
  '0485/8: no body names a membership helper or the signed-in account (so INV-25 would see a leaked grant)');
select is(
  (select count(*)::int from pg_proc p
    where pg_temp.is_ours(p.oid)
      and p.prosrc ~* '(refresh_token|token_hash|hmac|secret|encrypted|password)'),
  0,
  '0485/9: no body names a refresh token, a token hash, a key or a password: the list cannot return one');
select is(pg_temp.inv25_names(), '',
  '0485/10: as granted, INV-25 has nothing to say about them (authenticated cannot execute them)');

set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', 'b0485000-0000-4000-8000-000000000002', 'role', 'authenticated', 'aal', 'aal2')::text, true);
select is(
  array[pg_temp.refusal($$ select * from public.admin_list_user_sessions('b0485000-0000-4000-8000-000000000001') $$),
        pg_temp.refusal($$ select public.admin_revoke_session('c0485000-0000-4000-8000-000000000001', 'b0485000-0000-4000-8000-000000000001') $$)],
  array['42501|permission denied for function admin_list_user_sessions',
        '42501|permission denied for function admin_revoke_session'],
  '0485/11: a signed-in member, even one holding the second step, can call neither');
reset role;
set local role anon;
select set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
select is(
  array[pg_temp.refusal($$ select * from public.admin_list_user_sessions('b0485000-0000-4000-8000-000000000001') $$),
        pg_temp.refusal($$ select public.admin_revoke_session('c0485000-0000-4000-8000-000000000001', 'b0485000-0000-4000-8000-000000000001') $$)],
  array['42501|permission denied for function admin_list_user_sessions',
        '42501|permission denied for function admin_revoke_session'],
  '0485/12: a signed-out caller can call neither');
reset role;
select set_config('request.jwt.claims', '', true);

-- If a grant to the member roles ever slipped in: INV-25 names both, and the
-- second lock in each body still refuses the call before anything is read
-- or deleted. Undone by the savepoint.
savepoint slipped_grant;
grant execute on function public.admin_list_user_sessions(uuid) to authenticated, anon;
grant execute on function public.admin_revoke_session(uuid, uuid) to authenticated, anon;
select is(pg_temp.inv25_names(), 'admin_list_user_sessions, admin_revoke_session',
  '0485/13: with EXECUTE granted to authenticated, INV-25 names both');
set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', 'b0485000-0000-4000-8000-000000000001', 'role', 'authenticated', 'aal', 'aal2')::text, true);
select is(
  array[pg_temp.refusal($$ select * from public.admin_list_user_sessions('b0485000-0000-4000-8000-000000000002') $$),
        pg_temp.refusal($$ select * from public.admin_list_user_sessions('b0485000-0000-4000-8000-000000000001') $$),
        pg_temp.refusal($$ select public.admin_revoke_session('c0485000-0000-4000-8000-000000000003', 'b0485000-0000-4000-8000-000000000002') $$),
        pg_temp.refusal($$ select public.admin_revoke_session('c0485000-0000-4000-8000-000000000001', 'b0485000-0000-4000-8000-000000000001') $$)],
  array['42501|admin_list_user_sessions_not_allowed', '42501|admin_list_user_sessions_not_allowed',
        '42501|admin_revoke_session_not_allowed', '42501|admin_revoke_session_not_allowed'],
  '0485/14: and even then the second lock refuses a signed-in member, for another account and for its own');
reset role;
set local role anon;
select set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
select is(
  array[pg_temp.refusal($$ select * from public.admin_list_user_sessions('b0485000-0000-4000-8000-000000000001') $$),
        pg_temp.refusal($$ select public.admin_revoke_session('c0485000-0000-4000-8000-000000000001', 'b0485000-0000-4000-8000-000000000001') $$)],
  array['42501|admin_list_user_sessions_not_allowed', '42501|admin_revoke_session_not_allowed'],
  '0485/15: the second lock refuses a signed-out caller as well');
reset role;
select set_config('request.jwt.claims', '', true);
select is(pg_temp.sessions_left(), '1,2,3',
  '0485/16: no refused call ended a session');
rollback to savepoint slipped_grant;
select is(
  array[has_function_privilege('authenticated', 'public.admin_list_user_sessions(uuid)', 'execute'),
        has_function_privilege('anon', 'public.admin_list_user_sessions(uuid)', 'execute'),
        has_function_privilege('authenticated', 'public.admin_revoke_session(uuid, uuid)', 'execute'),
        has_function_privilege('anon', 'public.admin_revoke_session(uuid, uuid)', 'execute')],
  array[false, false, false, false],
  '0485/17: the savepoint took the grants back');

-- ── 2. The list ─────────────────────────────────────────────────────────────
set local role service_role;
select is(
  (select array_agg(pg_temp.row_text(t.id, t.user_agent, t.ip, t.created_at, t.refreshed_at, t.aal, t.not_after,
                                     t.custom_name) order by t.n)
     from public.admin_list_user_sessions(:u1)
          with ordinality as t(id, user_agent, ip, created_at, refreshed_at, aal, not_after, custom_name, n)),
  array['001|Mozilla/5.0 (made-up laptop)|203.0.113.7|2026-03-01 08:00:00+00|2026-03-01 10:00:00+00|aal2|-|Test laptop',
        '002|made-up phone app|2001:db8::5|2026-03-01 09:00:00+00|-|aal1|2026-04-01 00:00:00+00|Test phone'],
  '0485/18: called as service_role, it lists that account''s two sessions, newest activity first, with every column');
reset role;
-- The member's own list, asked as that member (list_my_sessions reads the
-- signed-in account from the request): the same rows, the same values.
select set_config('request.jwt.claims',
  json_build_object('sub', 'b0485000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);
select is(
  (select array_agg(pg_temp.row_text(t.id, t.user_agent, t.ip, t.created_at, t.refreshed_at, t.aal, t.not_after,
                                     t.custom_name) order by t.id)
     from public.admin_list_user_sessions(:u1) t),
  (select array_agg(pg_temp.row_text(t.id, t.user_agent, t.ip, t.created_at, t.refreshed_at, t.aal, t.not_after,
                                     t.custom_name) order by t.id)
     from public.list_my_sessions() t),
  '0485/19: for an account''s own sessions it gives the values list_my_sessions() gives the account itself');
select set_config('request.jwt.claims', '', true);
set local role service_role;
select is(
  (select array_agg(pg_temp.row_text(t.id, t.user_agent, t.ip, t.created_at, t.refreshed_at, t.aal, t.not_after,
                                     t.custom_name))
     from public.admin_list_user_sessions(:u2) t),
  array['003|made-up tablet|198.51.100.9|2026-03-01 11:00:00+00|2026-03-01 12:00:00+00|aal1|-|-'],
  '0485/20: another account''s list holds only its own session, and not a name another account gave it (as list_my_sessions)');
select is(
  (select count(*)::int from public.admin_list_user_sessions(null))
  || ':' || (select count(*)::int from public.admin_list_user_sessions(:u9)),
  '0:0',
  '0485/21: a null account and an unknown account list nothing');
select is(
  (select string_agg(right(t.id::text, 3), ',' order by t.n)
     from public.admin_list_user_sessions(:u3)
          with ordinality as t(id, user_agent, ip, created_at, refreshed_at, aal, not_after, custom_name, n)),
  '154,155,' || (select string_agg((100 + n)::text, ',' order by n desc) from generate_series(6, 53) n),
  '0485/22: at most 50 rows, newest activity first (a session never refreshed by its sign-in time), the id breaking a tie; the five oldest are left out');
-- Whatever the caller's time zone, the last refresh is read as the UTC time
-- Auth wrote.
set local timezone = 'Asia/Tokyo';
select is(
  (select t.refreshed_at = timestamptz '2026-03-01 10:00:00+00'
     from public.admin_list_user_sessions(:u1) t where t.id = :s1),
  true,
  '0485/23: the last refresh is read in UTC whatever the caller''s time zone');
set local timezone = 'UTC';
reset role;

-- ── 3. It ends exactly one session of the account named ────────────────────
-- What the delete takes with it is Auth's own schema: every foreign key onto
-- auth.sessions cascades (none could refuse the delete), and the refresh
-- tokens' is one of them.
select is(
  (select array_agg(k.conrelid::regclass::text || ':' || k.confdeltype::text order by k.conrelid::regclass::text collate "C")
     from pg_constraint k
    where k.contype = 'f' and k.confrelid = 'auth.sessions'::regclass and k.confdeltype <> 'c'),
  null,
  '0485/24: every foreign key onto auth.sessions is ON DELETE CASCADE, so nothing can refuse the delete');
select ok(
  exists (select 1 from pg_constraint k
           where k.conrelid = 'auth.refresh_tokens'::regclass and k.contype = 'f'
             and k.confrelid = 'auth.sessions'::regclass and k.confdeltype = 'c' and k.convalidated),
  '0485/25: auth.refresh_tokens.session_id references auth.sessions ON DELETE CASCADE (a deleted session cannot be refreshed)');

set local role service_role;
select is(
  array[public.admin_revoke_session(:s3, :u1)::text, public.admin_revoke_session(:s1, :u2)::text,
        public.admin_revoke_session(:s2, :u3)::text],
  array[null, null, null]::text[],
  '0485/26: a session named with another account returns null');
reset role;
select is(pg_temp.sessions_left(), '1,2,3',
  '0485/27: and ends nothing: the database refuses the mismatch itself');

set local role service_role;
select is(
  array[public.admin_revoke_session(null, :u1)::text, public.admin_revoke_session(:s1, null)::text,
        public.admin_revoke_session(null, null)::text],
  array[null, null, null]::text[],
  '0485/28: a null session, a null account or both return null');
reset role;
select is(pg_temp.sessions_left(), '1,2,3',
  '0485/29: and end nothing');

set local role service_role;
select is(
  public.admin_revoke_session(:s1, :u1),
  :u1::uuid,
  '0485/30: the session named with its own account ends, and its account is returned');
reset role;
select is(pg_temp.sessions_left(), '2,3',
  '0485/31: only that session is gone: the same account''s other session and another account''s session survive');
select is(
  (select string_agg(t.token, ',' order by t.token) from auth.refresh_tokens t where t.token like 'ad85-token-%')
  || '|' || (select string_agg(right(c.id::text, 1), ',' order by c.id) from auth.mfa_amr_claims c
              where c.id::text like 'e0485000-0000-4000-8000-00000000000_')
  || '|' || (select string_agg(n.name, ',' order by n.name) from public.user_session_names n
              where n.session_id in (:s1, :s2)),
  'ad85-token-2,ad85-token-3|3|Test phone',
  '0485/32: its refresh tokens (both, revoked or not), its authenticator claims and its name went with it; the other sessions'' stayed');
select is(
  (select count(*)::int from auth.users u where u.id in (:u1, :u2) and u.deleted_at is null)
  || ':' || (select count(*)::int from public.user_profiles p where p.id in (:u1, :u2)),
  '2:2',
  '0485/33: the accounts and their profiles are not touched');

set local role service_role;
select is(
  array[public.admin_revoke_session(:s1, :u1)::text, public.admin_revoke_session(:s4, :u1)::text],
  array[null, null]::text[],
  '0485/34: a session already ended and an unknown id return null');
select is(
  (select array_agg(right(t.id::text, 3)) from public.admin_list_user_sessions(:u1) t),
  array['002'],
  '0485/35: the account''s list no longer holds the ended session');
reset role;
select is(pg_temp.sessions_left(), '2,3',
  '0485/36: and nothing more was deleted');

-- ── 4. The audit words ──────────────────────────────────────────────────────
select is(
  (select string_agg(m[1], ',' order by m[1] collate "C")
     from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z0-9_]+)''::text', 'g') as m
    where c.conrelid = 'public.platform_admin_audit'::regclass and c.conname = 'platform_admin_audit_action_check'),
  'acted_as_end,acted_as_start,api_key_paused,api_key_released,api_key_revoked_by_platform,'
  'automatic_response_changed,automatic_response_undone,billing_changed,deletion_passphrase_set,'
  'held_file_released,held_file_removed,item_thumbnails_made,limiter_family_restored,limiter_family_tightened,'
  'member_notified,org_deleted,org_form_closed,org_form_reopened,org_lockdown_released,org_locked_down,org_mfa_required,'
  'org_mfa_requirement_restored,org_passkeys_switched,org_provisioned,org_signed_out,org_webhooks_paused,'
  'org_webhooks_released,passkeys_switched,password_reset_sent,permission_exception_changed,ticket_updated,'
  'user_disabled,user_password_reset_forced,user_reenabled,user_sessions_ended,user_sign_in_method_removed,'
  'viewed_org',
  '0485/37: the check accepts the fourteen words 0476 left and the twenty-two this file adds, and nothing else (0510 later adds item_thumbnails_made; its own test pins it)');

-- Each word inserts (an actor who exists, as 0476's test: since 0393 a null
-- actor that is not stamped deleted is refused by another check).
create function pg_temp.new_words() returns text[] language sql immutable as $$
  select array['user_sessions_ended', 'user_password_reset_forced', 'api_key_paused', 'api_key_released',
               'api_key_revoked_by_platform', 'org_mfa_required', 'org_mfa_requirement_restored',
               'org_form_closed', 'org_form_reopened', 'user_sign_in_method_removed', 'org_webhooks_paused',
               'org_webhooks_released', 'org_signed_out', 'org_locked_down', 'org_lockdown_released',
               'member_notified', 'limiter_family_tightened', 'limiter_family_restored', 'held_file_released',
               'held_file_removed', 'automatic_response_changed', 'automatic_response_undone'];
$$;
create function pg_temp.old_words() returns text[] language sql immutable as $$
  select array['viewed_org', 'acted_as_start', 'acted_as_end', 'billing_changed', 'password_reset_sent',
               'org_provisioned', 'ticket_updated', 'deletion_passphrase_set', 'org_deleted', 'user_disabled',
               'user_reenabled', 'permission_exception_changed', 'passkeys_switched', 'org_passkeys_switched'];
$$;
create function pg_temp.record_each(p_words text[]) returns text[] language sql as $$
  select array_agg(w || ':' || pg_temp.try(format(
           $f$insert into public.platform_admin_audit (actor_user_id, actor_email, action, detail)
              values ('b0485000-0000-4000-8000-0000000000d1', 'actor@ad85.test', %L, '{}'::jsonb)$f$, w))
         order by n)
    from unnest(p_words) with ordinality as t(w, n);
$$;
select is(
  pg_temp.record_each(pg_temp.new_words()),
  (select array_agg(w || ':ok' order by n) from unnest(pg_temp.new_words()) with ordinality as t(w, n)),
  '0485/38: each of the twenty-two new words can be recorded');
select is(
  pg_temp.record_each(pg_temp.old_words()),
  (select array_agg(w || ':ok' order by n) from unnest(pg_temp.old_words()) with ordinality as t(w, n)),
  '0485/39: each of the fourteen words it accepted before can still be recorded');
select is(
  pg_temp.record_each(array['user_vaporized', 'user_session_ended', 'held_upload_released', 'auto_response_changed',
                            'limiter_family_lifted', 'Org_signed_out', 'org_signed_out ', '']),
  array['user_vaporized:23514:platform_admin_audit_action_check',
        'user_session_ended:23514:platform_admin_audit_action_check',
        'held_upload_released:23514:platform_admin_audit_action_check',
        'auto_response_changed:23514:platform_admin_audit_action_check',
        'limiter_family_lifted:23514:platform_admin_audit_action_check',
        'Org_signed_out:23514:platform_admin_audit_action_check',
        'org_signed_out :23514:platform_admin_audit_action_check',
        ':23514:platform_admin_audit_action_check'],
  '0485/40: an unknown word, near misses of the new words, another case, a trailing space and an empty word are still refused, by the action check');
select is(
  (select count(*)::int from public.platform_admin_audit where actor_email = 'actor@ad85.test'),
  0,
  '0485/41: (each try above was undone: nothing was recorded)');

-- The check is validated, and the table is otherwise as it was: the same
-- constraints, row security on, no policy.
select is(
  (select c.convalidated::text from pg_constraint c
    where c.conrelid = 'public.platform_admin_audit'::regclass and c.conname = 'platform_admin_audit_action_check')
  || '|' || (select string_agg(c.conname || ':' || c.contype::text, ',' order by c.conname collate "C")
               from pg_constraint c where c.conrelid = 'public.platform_admin_audit'::regclass)
  || '|' || (select relrowsecurity::text from pg_class where oid = 'public.platform_admin_audit'::regclass)
  || '|' || (select count(*)::text from pg_policy where polrelid = 'public.platform_admin_audit'::regclass),
  'true|platform_admin_audit_action_check:c,platform_admin_audit_actor_user_id_deleted_chk:c,'
  'platform_admin_audit_actor_user_id_fkey:f,platform_admin_audit_pkey:p,'
  'platform_admin_audit_target_organization_id_fkey:f,platform_admin_audit_target_user_id_fkey:f|true|0',
  '0485/42: the check is validated (every existing row was read against it); the table keeps its other constraints, row security on and no policy');

select * from finish();
rollback;
