-- supabase/tests/0579_session_functions_need_the_authenticator_code.test.sql
-- pgTAP proof for migration 0579: public.revoke_my_other_sessions(uuid) and
-- public.revoke_my_session(uuid) start with one check. A session that has
-- not met its account's sign-in factors (gate.session_meets_mfa() false) is
-- refused with SQLSTATE 42501, hint aal2_required and the message "Enter your
-- authenticator code to continue."; nothing else in either function changes,
-- and public.list_my_sessions() is not touched.
--
-- NUMBER: no check reads 0579. A finds the statements the CLI recorded by
-- the migration's name (session_functions_need_the_authenticator_code) and
-- its blocks by their tags ($sess_pre$, $sess_post$), so the file can move to
-- another number with no check changed.
--
-- R.  The rule, one session shape per check: an account with a verified
--     factor at aal1 is refused by both functions; the same with no aal
--     claim; its sessions are all still there; its session list is still
--     readable. aal3 is refused (only aal2 passes).
-- K.  What keeps working: the same account at aal2 ends other sessions and
--     one session; another account's session is never touched; an account
--     with no factor, and one with only an unverified factor, at aal1 behave
--     as they did (the helper answers true for them); the service role (no
--     account on the request) answers 0 for both; anon may not call either
--     (42501, no hint).
-- N.  The shape PostgREST sends (only request.jwt.claims) and the older
--     setup (request.jwt.claim.sub only, no claims: aal1).
-- H.  Structure: bodies (md5), the check is the only difference from the
--     latest definition and is the first statement, attributes, ACLs (exact),
--     no comment, list_my_sessions and the helper unchanged, no other
--     function calls either session function.
-- M.  Mutation: with the check made inert in either function (undone), the
--     enrolled account at aal1 is not refused; with its SQLSTATE or hint
--     changed, the refusal differs.
-- A.  The migration's own preflight and post-check, replayed from the
--     recorded statements: recorded once; run again it stops (55000); on the
--     state before the migration it passes; drift of a comment, an ACL, an
--     overload, the helper or the role stops it; the post-check passes now and
--     stops on the earlier bodies. The last recorded statement resets
--     lock_timeout.
-- Z.  Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every call runs through pg_temp.run
-- (and its two variants), which set the role and the claims with set_config
-- inside a subtransaction, so pgTAP's own statements never run as an API
-- role. Synthetic ids and example.test addresses only. Namespace 5e570000.
-- begin/rollback: nothing leaks.

begin;
select plan(49);
-- Re-pinned by S6p: every session rule is taken out of this transaction first (each depends on the helper this file drops).
do $s6p$ declare r record; begin
for r in select schemaname, tablename, policyname from pg_policies where policyname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') loop execute format('drop policy %I on %I.%I', r.policyname, r.schemaname, r.tablename); end loop;
end $s6p$;

\set enr1 '\'5e570000-0000-4000-8000-0000000000a1\''
\set enr2 '\'5e570000-0000-4000-8000-0000000000a2\''
\set enr3 '\'5e570000-0000-4000-8000-0000000000a3\''
\set enr4 '\'5e570000-0000-4000-8000-0000000000a4\''
\set nof  '\'5e570000-0000-4000-8000-0000000000a5\''
\set unv  '\'5e570000-0000-4000-8000-0000000000a6\''
\set oth  '\'5e570000-0000-4000-8000-0000000000a7\''
\set enr5 '\'5e570000-0000-4000-8000-0000000000a8\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:enr1, 'sess-enr1@example.test', '{}'::jsonb),
  (:enr2, 'sess-enr2@example.test', '{}'::jsonb),
  (:enr3, 'sess-enr3@example.test', '{}'::jsonb),
  (:enr4, 'sess-enr4@example.test', '{}'::jsonb),
  (:nof,  'sess-nof@example.test',  '{}'::jsonb),
  (:unv,  'sess-unv@example.test',  '{}'::jsonb),
  (:oth,  'sess-oth@example.test',  '{}'::jsonb),
  (:enr5, 'sess-enr5@example.test', '{}'::jsonb)
on conflict (id) do nothing;

insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at) values
  ('5e570000-0000-4000-8000-000000000101', :enr1, 'sess one',   'totp', 'verified',   now(), now()),
  ('5e570000-0000-4000-8000-000000000102', :enr2, 'sess two',   'totp', 'verified',   now(), now()),
  ('5e570000-0000-4000-8000-000000000103', :enr3, 'sess three', 'totp', 'verified',   now(), now()),
  ('5e570000-0000-4000-8000-000000000104', :enr4, 'sess four',  'totp', 'verified',   now(), now()),
  ('5e570000-0000-4000-8000-000000000106', :unv,  'sess unver', 'totp', 'unverified', now(), now()),
  ('5e570000-0000-4000-8000-000000000108', :enr5, 'sess five',  'totp', 'verified',   now(), now());

-- Sessions: three each for the enrolled accounts, the account with no factor
-- and the one with an unverified factor get two or three, another account one.
insert into auth.sessions (id, user_id, created_at, updated_at) values
  ('5e570000-0000-4000-8000-000000000b11', :enr1, now() - interval '3 hours', now() - interval '3 min'),
  ('5e570000-0000-4000-8000-000000000b12', :enr1, now() - interval '2 hours', now() - interval '2 min'),
  ('5e570000-0000-4000-8000-000000000b13', :enr1, now() - interval '1 hour',  now() - interval '1 min'),
  ('5e570000-0000-4000-8000-000000000b21', :enr2, now() - interval '3 hours', now() - interval '3 min'),
  ('5e570000-0000-4000-8000-000000000b22', :enr2, now() - interval '2 hours', now() - interval '2 min'),
  ('5e570000-0000-4000-8000-000000000b23', :enr2, now() - interval '1 hour',  now() - interval '1 min'),
  ('5e570000-0000-4000-8000-000000000b31', :enr3, now() - interval '2 hours', now() - interval '2 min'),
  ('5e570000-0000-4000-8000-000000000b32', :enr3, now() - interval '1 hour',  now() - interval '1 min'),
  ('5e570000-0000-4000-8000-000000000b41', :enr4, now() - interval '3 hours', now() - interval '3 min'),
  ('5e570000-0000-4000-8000-000000000b42', :enr4, now() - interval '2 hours', now() - interval '2 min'),
  ('5e570000-0000-4000-8000-000000000b43', :enr4, now() - interval '1 hour',  now() - interval '1 min'),
  ('5e570000-0000-4000-8000-000000000b51', :nof,  now() - interval '3 hours', now() - interval '3 min'),
  ('5e570000-0000-4000-8000-000000000b52', :nof,  now() - interval '2 hours', now() - interval '2 min'),
  ('5e570000-0000-4000-8000-000000000b53', :nof,  now() - interval '1 hour',  now() - interval '1 min'),
  ('5e570000-0000-4000-8000-000000000b61', :unv,  now() - interval '2 hours', now() - interval '2 min'),
  ('5e570000-0000-4000-8000-000000000b62', :unv,  now() - interval '1 hour',  now() - interval '1 min'),
  ('5e570000-0000-4000-8000-000000000b71', :oth,  now() - interval '1 hour',  now() - interval '1 min'),
  ('5e570000-0000-4000-8000-000000000b81', :enr5, now() - interval '2 hours', now() - interval '2 min'),
  ('5e570000-0000-4000-8000-000000000b82', :enr5, now() - interval '1 hour',  now() - interval '1 min');

-- One call as p_as, signed in as p_sub (null: no account) with an aal claim
-- (null: no aal claim at all): the answer as text, or
-- ERR:<sqlstate>:<hint>:<message>. A subtransaction: the role and the claims
-- are reset either way. EXECUTE, so each call is prepared afresh.
create function pg_temp.run(p_as text, p_sub uuid, p_sql text, p_aal text)
returns text language plpgsql as $$
declare v_state text; v_hint text; v_msg text; v text; v_claims jsonb;
begin
  begin
    v_claims := jsonb_build_object('role', p_as);
    if p_sub is not null then
      v_claims := v_claims || jsonb_build_object('sub', p_sub);
    end if;
    if p_aal is not null then
      v_claims := v_claims || jsonb_build_object('aal', p_aal);
    end if;
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims', v_claims::text, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_msg = message_text;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    return 'ERR:' || v_state || ':' || coalesce(v_hint, '') || ':' || coalesce(v_msg, '');
  end;
  return coalesce(v, 'null');
end $$;

-- The shape PostgREST sends: only request.jwt.claims (request.jwt.claim.sub is
-- empty).
create function pg_temp.run_claims(p_sub uuid, p_sql text, p_aal text)
returns text language plpgsql as $$
declare v_state text; v_hint text; v_msg text; v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('role', 'authenticated', 'sub', p_sub, 'aal', p_aal)::text, true);
    perform set_config('role', 'authenticated', true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_msg = message_text;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claims', '', true);
    return 'ERR:' || v_state || ':' || coalesce(v_hint, '') || ':' || coalesce(v_msg, '');
  end;
  return coalesce(v, 'null');
end $$;

-- The setup older tests use: request.jwt.claim.sub and the role only, no
-- request.jwt.claims (so auth.jwt() is null).
create function pg_temp.run_sub_only(p_sub uuid, p_sql text)
returns text language plpgsql as $$
declare v_state text; v_hint text; v_msg text; v text;
begin
  begin
    perform set_config('request.jwt.claims', '', true);
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    perform set_config('role', 'authenticated', true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', '', true);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_msg = message_text;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', '', true);
    return 'ERR:' || v_state || ':' || coalesce(v_hint, '') || ':' || coalesce(v_msg, '');
  end;
  return coalesce(v, 'null');
end $$;

-- The two calls as SQL text.
create function pg_temp.others(p_keep text) returns text language sql immutable as $$
  select format('select public.revoke_my_other_sessions(%L)::text', p_keep)
$$;
create function pg_temp.one(p_id text) returns text language sql immutable as $$
  select format('select public.revoke_my_session(%L)::text', p_id)
$$;

-- How many sessions an account has (as the test superuser).
create function pg_temp.n(p_user uuid) returns bigint language sql stable as $$
  select count(*) from auth.sessions where user_id = p_user
$$;

-- The refusal, whole.
create function pg_temp.refusal() returns text language sql immutable as $$
  select 'ERR:42501:aal2_required:Enter your authenticator code to continue.'
$$;

-- The line the migration adds, and the earlier definition of each function
-- (the current definition without that line), as CREATE statements.
create function pg_temp.chk() returns text language sql immutable as $$
  select 'if not gate.session_meets_mfa() then raise exception ''Enter your authenticator code to continue.'' using errcode = ''42501'', hint = ''aal2_required''; end if;'
$$;
create function pg_temp.earlier(p_sig text) returns text language sql stable as $$
  select replace(pg_get_functiondef(to_regprocedure(p_sig)), '  ' || pg_temp.chk() || E'\n', '')
$$;
create function pg_temp.restore() returns text language sql stable as $$
  select pg_temp.earlier('public.revoke_my_other_sessions(uuid)') || E';\n' ||
         pg_temp.earlier('public.revoke_my_session(uuid)')
$$;

-- The ACL of a function as sorted text.
create function pg_temp.acl(p_sig text) returns text language sql stable as $$
  select coalesce(string_agg(coalesce(r.rolname, 'PUBLIC') || ':' || a.privilege_type, ',' order by coalesce(r.rolname, 'PUBLIC')), '')
    from pg_proc p, aclexplode(p.proacl) a left join pg_roles r on r.oid = a.grantee
   where p.oid = to_regprocedure(p_sig)
$$;

-- ══ R. The rule ════════════════════════════════════════════════════════════
select is(pg_temp.run('authenticated', :enr1, pg_temp.others('5e570000-0000-4000-8000-000000000b11'), 'aal1'),
  pg_temp.refusal(),
  'R1: an account with a verified factor, at aal1: revoke_my_other_sessions is refused (42501, hint aal2_required, the sentence)');
select is(pg_temp.run('authenticated', :enr1, pg_temp.one('5e570000-0000-4000-8000-000000000b12'), 'aal1'),
  pg_temp.refusal(),
  'R2: the same account at aal1: revoke_my_session is refused the same way');
select is(
  pg_temp.run('authenticated', :enr1, pg_temp.others('5e570000-0000-4000-8000-000000000b11'), null) || '|' ||
  pg_temp.run('authenticated', :enr1, pg_temp.one('5e570000-0000-4000-8000-000000000b12'), null),
  pg_temp.refusal() || '|' || pg_temp.refusal(),
  'R3: the same account with no aal claim counts as aal1: both refused');
select is(
  pg_temp.run('authenticated', :enr1, pg_temp.others('5e570000-0000-4000-8000-000000000b11'), 'aal3') || '|' ||
  pg_temp.run('authenticated', :enr1, pg_temp.one('5e570000-0000-4000-8000-000000000b12'), 'aal3'),
  pg_temp.refusal() || '|' || pg_temp.refusal(),
  'R4: an aal3 claim is refused too (only aal2 passes)');
select is(pg_temp.n(:enr1), 3::bigint,
  'R5: after the refusals the account still has all three of its sessions');
select is(pg_temp.run('authenticated', :enr1, 'select count(*)::text from public.list_my_sessions()', 'aal1'), '3',
  'R6: list_my_sessions stays callable at aal1 for that account and answers its three sessions');
select is(pg_temp.run('authenticated', :enr1, 'select count(*)::text from public.list_my_sessions()', null), '3',
  'R7: list_my_sessions with no aal claim answers the same');

-- ══ K. What keeps working ═════════════════════════════════════════════════
select is(pg_temp.run('authenticated', :enr2, pg_temp.others('5e570000-0000-4000-8000-000000000b21'), 'aal2'), '2',
  'K1: the enrolled account at aal2: revoke_my_other_sessions keeps the named session and ends the other two (answer 2)');
select is(pg_temp.n(:enr2), 1::bigint,
  'K2: one session is left, the one named');
select is(pg_temp.run('authenticated', :enr3, pg_temp.one('5e570000-0000-4000-8000-000000000b31'), 'aal2'), '1',
  'K3: the enrolled account at aal2: revoke_my_session ends its own session (answer 1)');
select is(pg_temp.run('authenticated', :enr3, pg_temp.one('5e570000-0000-4000-8000-000000000b71'), 'aal2') || '|' || pg_temp.n(:oth),
  '0|1',
  'K4: at aal2, another account''s session is not touched (answer 0, the session is still there)');
select is(pg_temp.run('authenticated', :nof, pg_temp.others('5e570000-0000-4000-8000-000000000b51'), 'aal1'), '2',
  'K5: an account with no factor, at aal1: revoke_my_other_sessions answers 2 (the helper answers true for it)');
select is(pg_temp.run('authenticated', :nof, pg_temp.one('5e570000-0000-4000-8000-000000000b51'), 'aal1'), '1',
  'K6: the same account at aal1: revoke_my_session answers 1');
select is(pg_temp.run('authenticated', :unv, pg_temp.others('5e570000-0000-4000-8000-000000000b61'), 'aal1'), '1',
  'K7: an account whose only factor is unverified, at aal1: not refused (answer 1)');
select is(
  pg_temp.run('service_role', null, pg_temp.others('5e570000-0000-4000-8000-000000000b81'), null) || '|' ||
  pg_temp.run('service_role', null, pg_temp.one('5e570000-0000-4000-8000-000000000b81'), null) || '|' || pg_temp.n(:enr5),
  '0|0|2',
  'K8: the service role (no account on the request) answers 0 for both and ends nothing');
select is(
  pg_temp.run('anon', null, pg_temp.others('5e570000-0000-4000-8000-000000000b81'), null),
  'ERR:42501::permission denied for function revoke_my_other_sessions',
  'K9: anon may not call revoke_my_other_sessions (42501 permission denied, no hint)');
select is(
  pg_temp.run('anon', null, pg_temp.one('5e570000-0000-4000-8000-000000000b81'), null),
  'ERR:42501::permission denied for function revoke_my_session',
  'K10: anon may not call revoke_my_session either');

-- ══ N. The shape PostgREST sends, and the older setup ═════════════════════
select is(
  pg_temp.run_claims(:enr4, pg_temp.others('5e570000-0000-4000-8000-000000000b41'), 'aal1') || '|' ||
  pg_temp.run_claims(:enr4, pg_temp.one('5e570000-0000-4000-8000-000000000b42'), 'aal1'),
  pg_temp.refusal() || '|' || pg_temp.refusal(),
  'N1: only request.jwt.claims set, the enrolled account at aal1: both refused');
select is(
  pg_temp.run_sub_only(:enr4, pg_temp.others('5e570000-0000-4000-8000-000000000b41')) || '|' ||
  pg_temp.run_sub_only(:enr4, pg_temp.one('5e570000-0000-4000-8000-000000000b42')),
  pg_temp.refusal() || '|' || pg_temp.refusal(),
  'N2: only request.jwt.claim.sub set (no claims: aal1), the enrolled account: both refused');
select is(pg_temp.n(:enr4), 3::bigint,
  'N3: its three sessions are still there');
select is(pg_temp.run_claims(:enr4, pg_temp.one('5e570000-0000-4000-8000-000000000b42'), 'aal2'), '1',
  'N4: only request.jwt.claims set, the enrolled account at aal2: revoke_my_session answers 1');
select is(pg_temp.run_claims(:enr4, pg_temp.others('5e570000-0000-4000-8000-000000000b41'), 'aal2'), '1',
  'N5: and revoke_my_other_sessions at aal2 answers 1 (b43 ends; b41 is kept)');

-- ══ H. Structure ══════════════════════════════════════════════════════════
select is(
  (select string_agg(md5(prosrc), '|' order by proname) from pg_proc
    where pronamespace = 'public'::regnamespace and proname in ('revoke_my_other_sessions', 'revoke_my_session')),
  'b691807b8e6a171604b7002d4b363b33|5b1385a66a2724a28382508943c3d62b',
  'H1: both bodies are the new ones (md5)');
select is(
  (select string_agg(md5(replace(prosrc, '  ' || pg_temp.chk() || E'\n', '')), '|' order by proname) from pg_proc
    where pronamespace = 'public'::regnamespace and proname in ('revoke_my_other_sessions', 'revoke_my_session')),
  'a93e355f0600edccd69afaaee192a3aa|d739d5b12b3e70eab13678de02fe534c',
  'H2: with the one added line taken out, each body is the latest earlier definition, byte for byte (md5)');
select is(
  (select string_agg(btrim(substring(prosrc from '(?s)begin(.*?)delete from'), E' \n\t'), '|' order by proname) from pg_proc
    where pronamespace = 'public'::regnamespace and proname in ('revoke_my_other_sessions', 'revoke_my_session')),
  pg_temp.chk() || '|' || pg_temp.chk(),
  'H3: the added line is the first statement of each body (nothing between begin and the delete but the check)');
select is(
  (select string_agg(p.proname || ':' || l.lanname || ':' || p.prosecdef::text || ':' || p.provolatile::text || ':' || p.proconfig::text || ':'
                     || p.proowner::regrole || ':' || p.prorettype::regtype || ':' || p.proargnames::text || ':'
                     || coalesce(obj_description(p.oid, 'pg_proc'), 'nocomment'), '|' order by p.proname)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.pronamespace = 'public'::regnamespace and p.proname in ('revoke_my_other_sessions', 'revoke_my_session')),
  'revoke_my_other_sessions:plpgsql:true:v:{"search_path=auth, public"}:postgres:integer:{p_keep_session_id}:nocomment|'
  'revoke_my_session:plpgsql:true:v:{"search_path=auth, public"}:postgres:integer:{p_session_id}:nocomment',
  'H4: language, security mode, volatility, search_path, owner, result type, argument names and comment are as they were');
select is(
  pg_temp.acl('public.revoke_my_other_sessions(uuid)') || '|' || pg_temp.acl('public.revoke_my_session(uuid)'),
  'authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE|authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE',
  'H5: the ACL of each is postgres, authenticated and service_role EXECUTE and nothing else (no PUBLIC, no anon)');
select is(
  (select md5(prosrc) || ':' || proconfig::text || ':' || pg_temp.acl('public.list_my_sessions()') from pg_proc
    where oid = 'public.list_my_sessions()'::regprocedure),
  'dfbdf181ab53e615a5c7435e5eadade0:{"search_path=auth, public"}:authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE',
  'H6: list_my_sessions is untouched (body md5, settings, ACL)');
select is(
  (select md5(prosrc) from pg_proc where oid = 'gate.session_meets_mfa()'::regprocedure),
  '85bf4ab1b6a710b1bb8a5595bb0ffff7',
  'H7: the helper is the one 0571 added (body md5)');
-- Re-pinned by 0577 (gate.aal2_pre_request() names the path in its allowlist text; it does not call the functions).
select is(
  (select count(*) from pg_proc p
    where p.prosrc ~ 'revoke_my_other_sessions|revoke_my_session'
      and p.proname not in ('revoke_my_other_sessions', 'revoke_my_session')
      and p.oid <> 'gate.aal2_pre_request()'::regprocedure
      and p.pronamespace::regnamespace::text not like 'pg_temp%'),
  0::bigint,
  'H8: no other function in the database calls either session function');
select is(
  (select count(*) from pg_proc where pronamespace = 'public'::regnamespace
      and proname in ('revoke_my_other_sessions', 'revoke_my_session', 'list_my_sessions')),
  3::bigint,
  'H9: one function of each name in public (no overload)');

-- ══ M. Mutation ═══════════════════════════════════════════════════════════
-- The live definition with p_from replaced by p_to (everything undone), and
-- one call of it: its answer.
create function pg_temp.mutant(p_sig text, p_from text, p_to text, p_sql text, p_sub uuid, p_aal text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute replace(pg_get_functiondef(to_regprocedure(p_sig)), p_from, p_to);
    v := pg_temp.run('authenticated', p_sub, p_sql, p_aal);
    raise exception using errcode = 'XX579', message = 'undo';
  exception
    when sqlstate 'XX579' then null;
    when others then return 'ERR:' || sqlstate;
  end;
  return v;
end $$;

select is(pg_temp.mutant('public.revoke_my_other_sessions(uuid)', 'if not gate.session_meets_mfa() then', 'if false then',
  pg_temp.others('5e570000-0000-4000-8000-000000000b81'), :enr5, 'aal1'), '1',
  'M1: with the check made inert in revoke_my_other_sessions (undone), the enrolled account at aal1 is not refused: R1 comes from that line');
select is(pg_temp.mutant('public.revoke_my_session(uuid)', 'if not gate.session_meets_mfa() then', 'if false then',
  pg_temp.one('5e570000-0000-4000-8000-000000000b82'), :enr5, 'aal1'), '1',
  'M2: with the check made inert in revoke_my_session (undone), the enrolled account at aal1 is not refused: R2 comes from that line');
select is(pg_temp.mutant('public.revoke_my_other_sessions(uuid)', 'if not gate.session_meets_mfa() then', 'if gate.session_meets_mfa() then',
  pg_temp.others('5e570000-0000-4000-8000-000000000b81'), :enr5, 'aal2'), pg_temp.refusal(),
  'M3: with the check turned round (undone), the enrolled account at aal2 is refused: K1 comes from the direction of the check');
select is(pg_temp.mutant('public.revoke_my_session(uuid)', 'errcode = ''42501''', 'errcode = ''P0001''',
  pg_temp.one('5e570000-0000-4000-8000-000000000b82'), :enr5, 'aal1'),
  'ERR:P0001:aal2_required:Enter your authenticator code to continue.',
  'M4: with the SQLSTATE changed (undone) the refusal differs: R2 pins 42501');
select is(pg_temp.mutant('public.revoke_my_session(uuid)', ', hint = ''aal2_required''', '',
  pg_temp.one('5e570000-0000-4000-8000-000000000b82'), :enr5, 'aal1'),
  'ERR:42501::Enter your authenticator code to continue.',
  'M5: with the hint taken out (undone) the refusal differs: R2 pins the hint');

-- ══ A. The migration's own preflight and post-check ═══════════════════════
-- The statements the CLI recorded for this migration (found by its name, not
-- its number) that open the block tagged p_tag, and how many there are.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'session_functions_need_the_authenticator_code' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'session_functions_need_the_authenticator_code' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;

-- The block tagged p_tag run after p_prep, ALWAYS undone: 'ok', or
-- '<sqlstate>:<hint>:<message>'. 'missing' when the CLI recorded no such block.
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
    raise exception using errcode = 'XX579', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX579' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(v_hint, '') || ':' || coalesce(v_msg, '');
end $$;

-- The earlier bodies, as one statement list (the two CREATE OR REPLACE statements).
create function pg_temp.back() returns text language sql stable as $$
  select 'set local client_min_messages = warning; ' || pg_temp.restore()
$$;

select is(pg_temp.mig_count('$sess_pre$') || '/' || pg_temp.mig_count('$sess_post$'), '1/1',
  'A1: the CLI recorded the migration''s preflight and post-check once each (this section runs that text)');
select is(pg_temp.try_block('$sess_pre$', null),
  '55000:session_functions_preflight:session_functions_preflight:'
  || ' revoke_my_other_sessions body is not the pinned one (md5 b691807b8e6a171604b7002d4b363b33, expected a93e355f0600edccd69afaaee192a3aa);'
  || ' revoke_my_session body is not the pinned one (md5 5b1385a66a2724a28382508943c3d62b, expected d739d5b12b3e70eab13678de02fe534c);',
  'A2: run again after the migration, the preflight stops before changing anything (55000) and names both bodies');
select is(pg_temp.try_block('$sess_pre$', pg_temp.back()), 'ok',
  'A3: on the state before the migration (the earlier bodies) the preflight passes');
select is(pg_temp.try_block('$sess_pre$', pg_temp.back() || '; comment on function public.revoke_my_session(uuid) is ''x'''),
  '55000:session_functions_preflight:session_functions_preflight: revoke_my_session carries a comment;',
  'A4: a comment on a function stops it (55000) naming the function');
select is(pg_temp.try_block('$sess_pre$', pg_temp.back() || '; grant execute on function public.revoke_my_other_sessions(uuid) to anon'),
  '55000:session_functions_preflight:session_functions_preflight:'
  || ' revoke_my_other_sessions ACL is not the pinned one'
  || ' (anon=X/postgres,authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres);',
  'A5: a changed ACL (EXECUTE for anon) stops it (55000) naming the ACL');
select is(pg_temp.try_block('$sess_pre$', pg_temp.back() || '; drop function gate.session_meets_mfa()'),
  '55000:session_functions_preflight:session_functions_preflight: gate.session_meets_mfa() missing;',
  'A6: with the helper missing it stops (55000)');
select is(pg_temp.try_block('$sess_pre$', pg_temp.back() || '; revoke execute on function gate.session_meets_mfa() from authenticated'),
  '55000:session_functions_preflight:session_functions_preflight: authenticated cannot call gate.session_meets_mfa();',
  'A6b: with the helper not callable by authenticated it stops (55000)');
select is(pg_temp.try_block('$sess_pre$', pg_temp.back() || '; create function public.revoke_my_session(text) returns int language sql as ''select 1'''),
  '55000:session_functions_preflight:session_functions_preflight: revoke_my_session has 2 overloads in public;',
  'A7: an overload of a function stops it (55000)');
select is(pg_temp.try_block('$sess_pre$', pg_temp.back() || '; set local role authenticated'),
  '55000:session_functions_preflight:session_functions_preflight:'
  || ' the migration role (authenticated) is not a member of the owner of revoke_my_other_sessions;'
  || ' the migration role (authenticated) is not a member of the owner of revoke_my_session;',
  'A8: run by a role that is not a member of the functions'' owner it stops (55000) naming both');
select is(pg_temp.try_block('$sess_post$', null), 'ok',
  'A9: the post-check passes on the state the migration leaves');
select is(left(pg_temp.try_block('$sess_post$', pg_temp.back()), 34),
  '55000:session_functions_postcheck:',
  'A10: the post-check stops (55000) when the bodies are the earlier ones');
select is(
  (select lower(btrim(regexp_replace(m.statements[array_upper(m.statements, 1)], '^\s*--[^\n]*\n', '', 'gn'), E' \n\t;'))
     from supabase_migrations.schema_migrations m where m.name = 'session_functions_need_the_authenticator_code'),
  'reset lock_timeout',
  'A11: the migration''s last statement resets lock_timeout, so its 900 ms bound does not carry to a later file');

select is(
  (select string_agg(md5(prosrc) || ':' || pg_temp.acl(p.oid::regprocedure::text), '|' order by proname)
     from pg_proc p where pronamespace = 'public'::regnamespace
      and proname in ('revoke_my_other_sessions', 'revoke_my_session')),
  'b691807b8e6a171604b7002d4b363b33:authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE'
  || '|5b1385a66a2724a28382508943c3d62b:authenticated:EXECUTE,postgres:EXECUTE,service_role:EXECUTE',
  'Z1: every undone attempt changed nothing (both bodies and ACLs as at the start)');

select * from finish();
rollback;
