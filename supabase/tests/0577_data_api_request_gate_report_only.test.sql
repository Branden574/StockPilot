-- supabase/tests/0577_data_api_request_gate_report_only.test.sql
-- pgTAP proof for migration 0577: gate.aal2_pre_request(), stage report, and
-- the role setting that names it as the Data API's pre-request function.
-- The function runs before every Data API request of every role. In this
-- stage it refuses nothing: it sets the response header X-SP-Gate and, for a
-- session that owes its code on a path that is not on the allowlist, writes
-- one log line.
--
-- NUMBER: no check reads 0577. The migration's recorded statements are found
-- by its name (data_api_request_gate_report_only) and its preflight and
-- post-check by their tags ($prereq_pre$, $prereq_post$).
--
-- Log lines are read through a twin: inside an undone subtransaction the live
-- function is restated with each RAISE LOG replaced by a call that keeps the
-- formatted line, so the test sees exactly what the function would log.
--
-- C.  Never raises: the function called directly for every (session, method,
--     path, request.headers) cell, and again with the helper, then the
--     premise check, then both, made to fail: no cell raises.
-- S.  The role setting and the grants: one pgrst.* setting of authenticator,
--     naming the function; the exact ACL; what each API role may execute.
-- H.  Header values, by session shape; every value is JSON.
-- N.  Order: anon and service_role never reach the helper (a marker in a
--     stand-in helper stays unset), nor does a request with no account;
--     the premise check is called for anon only.
-- L.  Log lines: would_refuse for a session that owes its code on every
--     path off the allowlist and for every verb, none on any allowlist
--     entry, none for a session that meets the rule or has no factor; the
--     echo line for anon only; report_error for a failing read, with the
--     SQLSTATE; no line holds an account id or an email.
-- D.  Structure: header, body (md5), comment, what schema gate holds.
-- A.  The migration's preflight and post-check, replayed from the recorded
--     statements, and the last recorded statement.
-- Z.  Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every call runs through pg_temp.call
-- which sets the role and the request settings with set_config inside a
-- subtransaction. Synthetic ids and example.test addresses only. Namespace
-- 9b7e0000. begin/rollback: nothing leaks.

-- Re-pinned by 0582 (schema gate gains gate.request_context_org(uuid), a SECURITY DEFINER function: S7, D8 and the preflight replays A3 to A9 account for it).
-- Re-pinned by 0614 (a later stage is live at head: the report function and its comment are restated from the recorded 0577 statements at the start of the transaction).
begin;
select plan(62);

\set nofactor '\'9b7e0000-0000-4000-8000-0000000000a1\''
\set enrolled '\'9b7e0000-0000-4000-8000-0000000000a2\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:nofactor, 'prereq-nofactor@example.test', '{}'::jsonb),
  (:enrolled, 'prereq-enrolled@example.test', '{}'::jsonb)
on conflict (id) do nothing;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, phone) values
  ('9b7e0000-0000-4000-8000-000000000102', :enrolled, 'prereq totp', 'totp', 'verified', now(), now(), null);

do $r$ begin execute (select regexp_replace(substr(st, position('create' in lower(st))), '^create function', 'create or replace function', 'i') from supabase_migrations.schema_migrations m, unnest(m.statements) st
                       where m.name = 'data_api_request_gate_report_only' and st ~* 'create function gate\.aal2_pre_request' limit 1); end $r$;
do $r$ begin execute (select substr(st, position('comment' in lower(st))) from supabase_migrations.schema_migrations m, unnest(m.statements) st
                       where m.name = 'data_api_request_gate_report_only' and st ~* 'comment on function gate\.aal2_pre_request' limit 1); end $r$;

-- One call of the function: '<ok>|<response.headers after>' or 'ERR:<sqlstate>'.
-- p_as is the request role, p_sub the account (null: none), p_aal the aal
-- claim (null: none), p_claims_raw the raw claims text when not null.
-- request.method, request.path and request.headers are set as PostgREST
-- sets them; response.headers starts empty.
create function pg_temp.call(p_as text, p_sub uuid, p_aal text, p_method text, p_path text, p_hdrs text,
                             p_claims_raw text default null)
returns text language plpgsql as $$
declare v_claims jsonb; v_h text;
begin
  begin
    v_claims := jsonb_build_object('role', p_as);
    if p_sub is not null then v_claims := v_claims || jsonb_build_object('sub', p_sub); end if;
    if p_aal is not null then v_claims := v_claims || jsonb_build_object('aal', p_aal); end if;
    perform set_config('request.jwt.claim.sub', case when p_claims_raw is null then coalesce(p_sub::text, '') else '' end, true);
    perform set_config('request.jwt.claims', coalesce(p_claims_raw, v_claims::text), true);
    perform set_config('request.method', coalesce(p_method, ''), true);
    perform set_config('request.path', coalesce(p_path, ''), true);
    perform set_config('request.headers', coalesce(p_hdrs, ''), true);
    perform set_config('response.headers', '', true);
    perform set_config('role', p_as, true);
    perform gate.aal2_pre_request();
    perform set_config('role', 'none', true);
    v_h := current_setting('response.headers', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
  exception when others then
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    return 'ERR:' || sqlstate;
  end;
  return 'OK|' || coalesce(v_h, '');
end $$;

-- The header only: the value after '|', '(raised)' on an error.
create function pg_temp.hdr(p_as text, p_sub uuid, p_aal text, p_method text, p_path text, p_hdrs text)
returns text language sql as $$
  select case when r like 'OK|%' then substr(r, 4) else '(raised ' || r || ')' end
    from (select pg_temp.call(p_as, p_sub, p_aal, p_method, p_path, p_hdrs) as r) x
$$;

-- Runs p_prep (statements that break or replace things), then p_run (a
-- select returning text), and ALWAYS undoes both: the text, or 'ERR:<sqlstate>'.
create function pg_temp.undone(p_prep text, p_run text) returns text language plpgsql as $$
declare v text; v_state text; v_msg text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    execute p_run into v;
    raise exception using errcode = 'XX9A7', message = coalesce(v, '(null)');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    if v_state = 'XX9A7' then return v_msg; end if;
    return 'ERR:' || v_state || ':' || v_msg;
  end;
end $$;

-- Every cell of the matrix, as 'cells=<n> raised=<n>'.
create function pg_temp.matrix() returns text language plpgsql as $$
declare
  v_cells int := 0; v_raised int := 0; v_r text; s record; m text; p text; h text;
begin
  for s in select * from (values
      ('anon',          null::uuid,                                         null::text),
      ('service_role',  null,                                               null),
      ('service_role',  '9b7e0000-0000-4000-8000-0000000000a2'::uuid,       'aal1'),
      ('authenticated', '9b7e0000-0000-4000-8000-0000000000a1'::uuid,       'aal1'),
      ('authenticated', '9b7e0000-0000-4000-8000-0000000000a2'::uuid,       'aal1'),
      ('authenticated', '9b7e0000-0000-4000-8000-0000000000a2'::uuid,       'aal2'),
      ('authenticated', '9b7e0000-0000-4000-8000-0000000000a2'::uuid,       null),
      ('authenticated', '9b7e0000-0000-4000-8000-0000000000a2'::uuid,       'aal3'),
      ('authenticated', null,                                               'aal1')) t(r, u, a)
  loop
    foreach m in array array['GET','HEAD','POST','PATCH','PUT','DELETE','OPTIONS',''] loop
      foreach p in array array['/rpc/get_request_context','/rpc/consume_mfa_recovery_code','/rpc/list_my_sessions',
                               '/rpc/revoke_my_other_sessions','/user_profiles','/organization_members','/user_onboarding',
                               '/user_appearance','/push_tokens','/inventory_items','/rpc/anything','','no-slash/path','//double'] loop
        foreach h in array array['{}','{"x-sp-gate-echo":"1"}','','not json'] loop
          v_cells := v_cells + 1;
          v_r := pg_temp.call(s.r, s.u, s.a, m, p, h);
          if v_r like 'ERR:%' then v_raised := v_raised + 1; end if;
        end loop;
      end loop;
    end loop;
  end loop;
  -- claims that are not JSON, and a sub that is not a uuid
  foreach h in array array['not json', '{"role":"authenticated","sub":"not-a-uuid","aal":"aal1"}', '[]', 'null'] loop
    v_cells := v_cells + 1;
    if pg_temp.call('authenticated', null, null, 'GET', '/inventory_items', '{}', h) like 'ERR:%' then v_raised := v_raised + 1; end if;
  end loop;
  return 'cells=' || v_cells || ' raised=' || v_raised;
end $$;

-- ══ C. Never raises ════════════════════════════════════════════════════════
select is(pg_temp.matrix(), 'cells=4036 raised=0',
  'C1: for every (session, method, path, request.headers) cell the function does not raise (4036 cells; 9 session shapes, 8 methods, 14 paths, 4 header shapes, 4 odd claims)');
select is(pg_temp.undone(
    $p$create or replace function gate.session_meets_mfa() returns boolean language plpgsql security definer set search_path = '' as $f$ begin raise exception 'helper broke' using errcode = 'XX000'; end $f$$p$,
    'select pg_temp.matrix()'),
  'cells=4036 raised=0',
  'C2: with the helper made to raise, no cell raises');
select is(pg_temp.undone(
    $p$create or replace function gate.factor_read_state() returns text language plpgsql security definer set search_path = '' as $f$ begin raise exception 'premise check broke' using errcode = 'XX000'; end $f$$p$,
    'select pg_temp.matrix()'),
  'cells=4036 raised=0',
  'C3: with the premise check made to raise, no cell raises');
select is(pg_temp.undone(
    $p$create or replace function gate.session_meets_mfa() returns boolean language plpgsql security definer set search_path = '' as $f$ begin raise exception 'helper broke' using errcode = 'XX000'; end $f$;
       create or replace function gate.factor_read_state() returns text language plpgsql security definer set search_path = '' as $f$ begin raise exception 'premise check broke' using errcode = 'XX000'; end $f$$p$,
    'select pg_temp.matrix()'),
  'cells=4036 raised=0',
  'C4: with both made to raise, no cell raises');
select is(left(pg_temp.undone('select set_config(''request.jwt.claims'', ''not json'', true), set_config(''request.jwt.claim.sub'', '''', true)', 'select auth.uid()::text'), 9), 'ERR:22P02',
  'C5: control: with claims that are not JSON a bare auth.uid() raises 22P02, so the matrix cells with such claims stay silent only because of the exception block');

-- ══ S. The role setting and the grants ════════════════════════════════════
select is(
  (select coalesce(string_agg(c, ' ; ' order by c), '') from pg_db_role_setting s, unnest(s.setconfig) c
    where s.setrole = (select oid from pg_roles where rolname = 'authenticator') and c like 'pgrst.%'),
  'pgrst.db_pre_request=gate.aal2_pre_request',
  'S1: authenticator carries exactly one pgrst.* setting, pgrst.db_pre_request, naming gate.aal2_pre_request');
select is(
  (select count(*)::text from pg_db_role_setting s where s.setrole = (select oid from pg_roles where rolname = 'authenticator'))
  || '|' || (select count(*)::text from pg_db_role_setting s where s.setrole = (select oid from pg_roles where rolname = 'authenticator') and s.setdatabase = 0),
  '1|1',
  'S2: the setting is the cluster-level one (database 0), and the role has no other setting row');
select is(
  (select count(*) filter (where c not like 'pgrst.%')::text || '|' || bool_or(c = 'statement_timeout=8s')::text || '|' || bool_or(c = 'lock_timeout=8s')::text
     from pg_db_role_setting s, unnest(s.setconfig) c
    where s.setrole = (select oid from pg_roles where rolname = 'authenticator')),
  '3|true|true',
  'S3: the role''s three earlier settings (the two time limits and the preloaded libraries) are still there');
select is(
  (select coalesce(p.proacl::text, '') from pg_proc p where p.oid = to_regprocedure('gate.aal2_pre_request()')),
  '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}',
  'S4: the exact ACL: anon, authenticated and service_role, the owner, and no one else (nothing for PUBLIC)');
select is(
  (select string_agg(r || ':' || has_function_privilege(r, to_regprocedure('gate.aal2_pre_request()'), 'EXECUTE')::text, ' ' order by r)
     from unnest(array['anon', 'authenticated', 'service_role']) r),
  'anon:true authenticated:true service_role:true',
  'S5: what each API role may execute, by privilege check (direct or through PUBLIC)');
select is(
  (select string_agg(r || ':' || has_function_privilege(r, to_regprocedure('gate.aal2_pre_request()'), 'EXECUTE')::text, ' ' order by r)
     from (select 'postgres' as r) x),
  'postgres:true', 'S6: the owner may execute it');
select is(
  (select count(*)::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'gate') || '|'
  || (select string_agg(p.proname, ',' order by p.proname) from pg_proc p where p.pronamespace = to_regnamespace('gate')),
  '0|aal2_pre_request,factor_read_state,request_context_org,session_meets_mfa',
  'S7: schema gate holds exactly the three functions and no relation');

-- ══ H. Header values ═══════════════════════════════════════════════════════
select is(pg_temp.hdr('anon', null, null, 'GET', '/organizations', '{}'), '[{"X-SP-Gate": "report"}]',
  'H1: anon, premise check ok: report');
select is(pg_temp.undone(
    $p$create or replace function gate.factor_read_state() returns text language sql security definer set search_path = '' as $f$ select 'catalog'::text $f$$p$,
    $q$select pg_temp.hdr('anon', null, null, 'GET', '/organizations', '{}')$q$),
  '[{"X-SP-Gate": "report;catalog"}]', 'H2: anon, premise check says catalog: report;catalog');
select is(pg_temp.undone(
    $p$create or replace function gate.factor_read_state() returns text language sql security definer set search_path = '' as $f$ select 'blind'::text $f$$p$,
    $q$select pg_temp.hdr('anon', null, null, 'GET', '/organizations', '{}')$q$),
  '[{"X-SP-Gate": "report;blind"}]', 'H3: anon, premise check says blind: report;blind');
select is(pg_temp.undone(
    $p$create or replace function gate.factor_read_state() returns text language sql security definer set search_path = '' as $f$ select 'error'::text $f$$p$,
    $q$select pg_temp.hdr('anon', null, null, 'GET', '/organizations', '{}')$q$),
  '[{"X-SP-Gate": "report;error"}]', 'H4: anon, premise check says error: report;error');
select is(pg_temp.hdr('service_role', null, null, 'POST', '/rpc/anything', '{}'), '[{"X-SP-Gate": "report"}]',
  'H5: service_role: report');
select is(pg_temp.hdr('authenticated', :nofactor::uuid, 'aal1', 'GET', '/inventory_items', '{}'), '[{"X-SP-Gate": "report"}]',
  'H6: an account with no factor at aal1: report');
select is(pg_temp.hdr('authenticated', :enrolled::uuid, 'aal2', 'GET', '/inventory_items', '{}'), '[{"X-SP-Gate": "report"}]',
  'H7: an enrolled account at aal2: report');
select is(pg_temp.hdr('authenticated', :enrolled::uuid, 'aal1', 'POST', '/inventory_items', '{}'), '[{"X-SP-Gate": "report"}]',
  'H8: an enrolled account at aal1, on a path a later stage refuses: still report (nothing is refused)');
select is(pg_temp.undone(
    $p$create or replace function gate.session_meets_mfa() returns boolean language plpgsql security definer set search_path = '' as $f$ begin perform set_config('sp_gate.catalog_error', '42P01', true); return true; end $f$$p$,
    $q$select pg_temp.hdr('authenticated', '9b7e0000-0000-4000-8000-0000000000a2'::uuid, 'aal1', 'GET', '/inventory_items', '{}')$q$),
  '[{"X-SP-Gate": "report;catalog"}]', 'H9: the helper flagged a catalog error in the transaction: report;catalog');
select is(
  (select (count(*) filter (where v::json -> 0 ->> 'X-SP-Gate' like 'report%'))::text || '/' || count(*)::text
     from (values
       (pg_temp.hdr('anon', null, null, 'GET', '/x', '{}')),
       (pg_temp.hdr('service_role', null, null, 'GET', '/x', '{}')),
       (pg_temp.hdr('authenticated', :enrolled::uuid, 'aal1', 'GET', '/x', '{}')),
       (pg_temp.hdr('authenticated', :enrolled::uuid, 'aal2', 'GET', '/x', '{}')),
       (pg_temp.hdr('authenticated', :nofactor::uuid, 'aal1', 'GET', '/x', '{}'))) t(v)),
  '5/5', 'H10: every header value is a JSON list whose first entry is X-SP-Gate: report...');
select is(
  pg_temp.hdr('anon', null, null, 'GET', '/organizations', '{}') = '[{"X-SP-Gate": "report"}]'
  and pg_temp.hdr('anon', null, null, 'GET', '/organizations', '{}') <> '[{"X-SP-Gate": "writes"}]'
  and pg_temp.hdr('anon', null, null, 'GET', '/organizations', '{}') <> '[{"X-SP-Gate": "all"}]',
  true, 'H11: the stage word is report, not writes or all');

-- ══ N. Order: who reaches the helper ═══════════════════════════════════════
-- Stand-ins that keep a marker, so a call that reaches the helper is seen.
select is(pg_temp.undone(
    $p$create or replace function gate.session_meets_mfa() returns boolean language plpgsql security definer set search_path = '' as $f$ begin perform set_config('sp_gate.t_helper', '1', true); return true; end $f$$p$,
    $q$select concat_ws('/',
         (select pg_temp.call('anon', null, null, 'GET', '/x', '{}') is not null) ::text,
         coalesce(nullif(current_setting('sp_gate.t_helper', true), ''), 'unset'),
         (select pg_temp.call('service_role', null, null, 'GET', '/x', '{}') is not null)::text,
         coalesce(nullif(current_setting('sp_gate.t_helper', true), ''), 'unset'),
         (select pg_temp.call('service_role', '9b7e0000-0000-4000-8000-0000000000a2'::uuid, 'aal1', 'GET', '/x', '{}') is not null)::text,
         coalesce(nullif(current_setting('sp_gate.t_helper', true), ''), 'unset'),
         (select pg_temp.call('authenticated', null, 'aal1', 'GET', '/x', '{}') is not null)::text,
         coalesce(nullif(current_setting('sp_gate.t_helper', true), ''), 'unset'),
         (select pg_temp.call('authenticated', '9b7e0000-0000-4000-8000-0000000000a2'::uuid, 'aal1', 'GET', '/x', '{}') is not null)::text,
         coalesce(nullif(current_setting('sp_gate.t_helper', true), ''), 'unset'))$q$),
  'true/unset/true/unset/true/unset/true/unset/true/1',
  'N1: the helper is not called for anon, for service_role (with or without an account on the token) or for a request with no account; it is called for an authenticated account (the control)');
select is(pg_temp.undone(
    $p$create or replace function gate.factor_read_state() returns text language plpgsql security definer set search_path = '' as $f$ begin perform set_config('sp_gate.t_premise', '1', true); return 'ok'; end $f$$p$,
    $q$select concat_ws('/',
         (select pg_temp.call('service_role', null, null, 'GET', '/x', '{}') is not null)::text,
         coalesce(nullif(current_setting('sp_gate.t_premise', true), ''), 'unset'),
         (select pg_temp.call('authenticated', '9b7e0000-0000-4000-8000-0000000000a2'::uuid, 'aal1', 'GET', '/x', '{}') is not null)::text,
         coalesce(nullif(current_setting('sp_gate.t_premise', true), ''), 'unset'),
         (select pg_temp.call('anon', null, null, 'GET', '/x', '{}') is not null)::text,
         coalesce(nullif(current_setting('sp_gate.t_premise', true), ''), 'unset'))$q$),
  'true/unset/true/unset/true/1',
  'N2: the premise check is called for anon only (not for service_role, not for an account), and for anon it is (the control)');
select is(pg_temp.undone(
    $p$create or replace function gate.session_meets_mfa() returns boolean language plpgsql security definer set search_path = '' as $f$ begin raise exception 'the helper must not run here' using errcode = 'XX000'; end $f$$p$,
    $q$select pg_temp.matrix()$q$),
  'cells=4036 raised=0',
  'N3: the helper made to raise, no cell raises (anon and service_role cells never reach it; the others are caught)');
select is(
  (select count(*)::text from pg_proc p
    where p.oid = to_regprocedure('gate.aal2_pre_request()')
      and p.prosrc ~ 'if current_user = ''anon'' then' and p.prosrc ~ 'if current_user <> ''authenticated'' then'
      and p.prosrc !~* '\mand\M\s+gate\.'),
  '1', 'N4: the order is written with nested IFs: the role tests stand alone, and no AND is followed by a call into gate');

-- ══ L. Log lines ═══════════════════════════════════════════════════════════
create function pg_temp.cap(f text, variadic a text[]) returns void language plpgsql as $$
begin
  perform set_config('sp_t.log', coalesce(nullif(current_setting('sp_t.log', true), ''), '') || format(replace(f, '%', '%s'), variadic a) || ' ##', true);
end $$;

-- The live function restated with each RAISE LOG a call of pg_temp.cap, then
-- the calls in p_calls (a jsonb list of {as, sub, aal, method, path, hdrs}),
-- each as '<result>~<log lines>'; ALWAYS undone.
create function pg_temp.logged(p_calls jsonb, p_prep text default null) returns text language plpgsql as $$
declare
  v_def text := regexp_replace(pg_get_functiondef(to_regprocedure('gate.aal2_pre_request()')),
                               'raise log ([^;]*);', 'perform pg_temp.cap(\1);', 'g');
  v_out text := ''; c jsonb; v_r text; v_state text; v_msg text;
begin
  begin
    if p_prep is not null then execute p_prep; end if;
    execute v_def;
    for c in select * from jsonb_array_elements(p_calls) loop
      perform set_config('sp_t.log', '', true);
      v_r := pg_temp.call(c ->> 'as', nullif(c ->> 'sub', '')::uuid, c ->> 'aal', c ->> 'method', c ->> 'path', c ->> 'hdrs', c ->> 'claims');
      v_out := v_out || case when v_r like 'OK|%' then 'ok' else v_r end || '~'
               || coalesce(nullif(current_setting('sp_t.log', true), ''), '-') || ' || ';
    end loop;
    raise exception using errcode = 'XX9A7', message = v_out;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    if v_state = 'XX9A7' then return v_msg; end if;
    return 'ERR:' || v_state || ':' || v_msg;
  end;
end $$;

create function pg_temp.one(p_as text, p_sub text, p_aal text, p_method text, p_path text, p_hdrs text default '{}', p_claims text default null)
returns jsonb language sql as $$
  select jsonb_build_object('as', p_as, 'sub', p_sub, 'aal', p_aal, 'method', p_method, 'path', p_path, 'hdrs', p_hdrs, 'claims', p_claims)
$$;

-- the twin must be the live body but for the log calls (so the lines seen are the lines logged)
select is(
  (select regexp_replace(pg_get_functiondef(to_regprocedure('gate.aal2_pre_request()')), 'raise log ([^;]*);', 'perform pg_temp.cap(\1);', 'g')
          !~* 'raise log'
      and (select count(*) from regexp_matches(pg_get_functiondef(to_regprocedure('gate.aal2_pre_request()')), 'raise log ', 'g')) = 3),
  true, 'L0: the function holds exactly three RAISE LOG statements (echo, would_refuse, report_error), and the twin replaces each');

select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :enrolled, 'aal1', 'GET', '/inventory_items'))),
  'ok~aal2_gate would_refuse method=GET path=/inventory_items acct=' || left(md5(:enrolled::uuid::text), 8) || ' ## || ',
  'L1: an enrolled account at aal1 on a path off the allowlist: one would_refuse line, with the method, the path and the 8-character tag of md5(account id)');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/inventory_items'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'PATCH', '/rpc/anything'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'PUT', '/user_profiles'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'DELETE', '/user_appearance'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/push_tokens'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'GET', '/push_tokens'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/user_profiles'))),
  (select string_agg('ok~aal2_gate would_refuse method=' || m || ' path=' || p || ' acct=' || left(md5(:enrolled::uuid::text), 8) || ' ##', ' || ' order by o) || ' || '
     from (values (1,'POST','/inventory_items'),(2,'PATCH','/rpc/anything'),(3,'PUT','/user_profiles'),(4,'DELETE','/user_appearance'),
                  (5,'POST','/push_tokens'),(6,'GET','/push_tokens'),(7,'POST','/user_profiles')) t(o, m, p)),
  'L2: writes, other tables and other verbs on the allowlisted tables are logged (a table path is allowed for GET and HEAD only, push_tokens for DELETE only)');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/rpc/get_request_context'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'GET',  '/rpc/get_request_context'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/rpc/consume_mfa_recovery_code'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/rpc/list_my_sessions'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/rpc/revoke_my_other_sessions'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'GET',  '/user_profiles'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'HEAD', '/organization_members'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'GET',  '/user_onboarding'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'GET',  '/user_appearance'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'DELETE', '/push_tokens'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', 'rpc/list_my_sessions'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'get', '/user_profiles'))),
  repeat('ok~- || ', 12),
  'L3: every allowlist entry writes no line: the four functions with any verb, GET and HEAD on the four own-row tables, DELETE on push_tokens; a path without its leading slash and a lower-case verb are read the same way');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/rpc/revoke_my_other_sessions'))),
  'ok~- || ',
  'L4: /rpc/revoke_my_other_sessions stays allowed in this stage (a later stage may remove it)');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :nofactor, 'aal1', 'POST', '/inventory_items'),
    pg_temp.one('authenticated', :enrolled, 'aal2', 'POST', '/inventory_items'),
    pg_temp.one('authenticated', :enrolled, 'aal2', 'GET',  '/inventory_items'),
    pg_temp.one('service_role', null, null, 'POST', '/inventory_items'),
    pg_temp.one('service_role', :enrolled, 'aal1', 'POST', '/inventory_items'),
    pg_temp.one('authenticated', null, 'aal1', 'POST', '/inventory_items'))),
  repeat('ok~- || ', 6),
  'L5: no line for an account with no factor, an enrolled account at aal2, the service role (with or without an account on the token) or a request with no account');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :enrolled, null, 'GET', '/inventory_items'),
    pg_temp.one('authenticated', :enrolled, 'aal3', 'GET', '/inventory_items'))),
  (select string_agg('ok~aal2_gate would_refuse method=GET path=/inventory_items acct=' || left(md5(:enrolled::uuid::text), 8) || ' ##', ' || ') || ' || '
     from generate_series(1, 2)),
  'L6: a token with no aal claim and a token at aal3 owe the code like aal1');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('anon', null, null, 'GET', '/organizations', '{"x-sp-gate-echo":"1"}'),
    pg_temp.one('anon', null, null, 'POST', 'rpc/x', '{"x-sp-gate-echo":"yes","other":"a"}'),
    pg_temp.one('anon', null, null, 'GET', '/organizations', '{}'),
    pg_temp.one('anon', null, null, 'GET', '/organizations', '{"other":"1"}'),
    pg_temp.one('authenticated', :enrolled, 'aal2', 'GET', '/organizations', '{"x-sp-gate-echo":"1"}'),
    pg_temp.one('service_role', null, null, 'GET', '/organizations', '{"x-sp-gate-echo":"1"}'))),
  'ok~aal2_gate echo method=GET path=/organizations ## || '
  'ok~aal2_gate echo method=POST path=/rpc/x ## || '
  'ok~- || ok~- || ok~- || ok~- || ',
  'L7: the echo line is written for an anon request that carries x-sp-gate-echo (any value), with the method and the path normalised; not for anon without it, nor for any other role');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :enrolled, 'aal1', 'GET', '/inventory_items', '{}', 'not json'))),
  'ok~aal2_gate report_error sqlstate=22P02 ## || ',
  'L8: a failing read (claims that are not JSON) writes one report_error line with the SQLSTATE, and the call does not raise');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :enrolled, 'aal1', 'GET', '/inventory_items', 'not json')),
    $p$create or replace function gate.session_meets_mfa() returns boolean language plpgsql security definer set search_path = '' as $f$ begin raise exception 'x' using errcode = 'XX000'; end $f$$p$),
  'ok~aal2_gate report_error sqlstate=XX000 ## || ',
  'L9: the helper raising writes one report_error line with its SQLSTATE and the call does not raise');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :enrolled, 'aal1', 'GET', '/inventory_items', '{"x-sp-gate-echo":"1"}'),
    pg_temp.one('anon', null, null, 'GET', '/organizations', '{"x-sp-gate-echo":"1"}'))) ~ ('(' || :enrolled || '|prereq-enrolled|example\.test|eyJ)'),
  false,
  'L10: no line holds the account id, its email or a token');

-- ══ D. Structure ═══════════════════════════════════════════════════════════
select is(
  (select pg_get_function_identity_arguments(p.oid) || '|' || pg_get_function_result(p.oid) || '|' || l.lanname || '|'
          || p.prokind::text || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|'
          || coalesce(array_to_string(p.proconfig, ';'), '') || '|' || p.proisstrict::text || '|'
          || p.proleakproof::text || '|' || p.proparallel::text || '|' || pg_get_userbyid(p.proowner)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('gate.aal2_pre_request()')),
  '|void|plpgsql|f|false|v|search_path=""|false|false|u|postgres',
  'D1: gate.aal2_pre_request(): no arguments, void, plpgsql, SECURITY INVOKER, volatile, search_path empty, not strict, not leakproof, parallel unsafe, owned by postgres');
select is((select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('gate.aal2_pre_request()')),
  'a1d7fe849651dcff2b1202a8ef49c341', 'D2: the body (md5)');
select is(
  (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('gate.session_meets_mfa()'))
  || ' ' || (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('gate.factor_read_state()')),
  '85bf4ab1b6a710b1bb8a5595bb0ffff7 452c02e2416cd29e84551e5338a3dee4',
  'D3: the two earlier functions are unchanged (md5)');
select is(
  (select (obj_description(p.oid, 'pg_proc') is not null)::text from pg_proc p where p.oid = to_regprocedure('gate.aal2_pre_request()')),
  'true', 'D4: the function carries a comment');
select is(
  (select (position('0577' in p.prosrc) = 0 and position('0577' in coalesce(obj_description(p.oid, 'pg_proc'), '')) = 0)::text
     from pg_proc p where p.oid = to_regprocedure('gate.aal2_pre_request()')),
  'true', 'D5: neither the body nor the comment carries a migration number');
select is(
  (select count(*)::text from pg_proc p
    where p.oid = to_regprocedure('gate.aal2_pre_request()') and p.prosrc ~ '\mexception\M\s+when others then'
      and (select count(*) from regexp_matches(p.prosrc, '\mexception\M', 'gi')) = 1),
  '1', 'D6: one exception handler, for every error, around the whole body');
select is(
  (select count(*)::text from pg_proc p
    where p.oid = to_regprocedure('gate.aal2_pre_request()') and p.prosrc !~* '\mraise\s+exception\M'),
  '1', 'D7: the body holds no RAISE EXCEPTION (this stage refuses nothing)');
select is(
  (select ((select count(*) from pg_proc p where p.pronamespace = to_regnamespace('gate') and p.prosecdef)::text)),
  '3', 'D8: of schema gate''s functions only the two earlier ones are SECURITY DEFINER');

-- ══ A. The migration''s own statements ═════════════════════════════════════
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'data_api_request_gate_report_only' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'data_api_request_gate_report_only' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
-- The block tagged p_tag run again after p_prep, ALWAYS undone: 'ok', or '<sqlstate>:<hint>:<message>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text; v_blk text := pg_temp.mig(p_tag);
begin
  if v_blk = '' then return 'missing'; end if;
  begin
    if p_prep is not null then execute p_prep; end if;
    execute v_blk;
    raise exception using errcode = 'XX9A7', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX9A7' then return 'ok'; end if;
  return v_state || ':' || coalesce(v_hint, '') || ':' || coalesce(v_msg, '');
end $$;

create function pg_temp.state() returns text language sql stable as $$
  select (select string_agg(p.oid::regprocedure::text || '=' || md5(p.prosrc) || '/' || coalesce(p.proacl::text, ''), ',' order by p.proname)
            from pg_proc p where p.pronamespace = to_regnamespace('gate'))
         || '|' || (select coalesce(string_agg(c, ';' order by c), '') from pg_db_role_setting s, unnest(s.setconfig) c
                     where s.setrole = (select oid from pg_roles where rolname = 'authenticator'))
         || '|' || (select count(*) from auth.mfa_factors where user_id::text like '9b7e0000-%')::text
$$;
create temp table _snap on commit drop as select pg_temp.state() as v;

select is(pg_temp.mig_count('$prereq_pre$') || '/' || pg_temp.mig_count('$prereq_post$'), '1/1',
  'A1: the CLI recorded the migration''s preflight and post-check once each (this section runs that text)');
select is(pg_temp.try_block('$prereq_pre$', null) like '55000:prereq_preflight:%gate.aal2_pre_request() already exists;%'
          and pg_temp.try_block('$prereq_pre$', null) like '%role authenticator already carries 1 pgrst.* setting(s);%',
  true, 'A2: run again after the migration, the preflight stops before changing anything (55000) naming the function and the setting');
select is(pg_temp.try_block('$prereq_pre$', 'alter role authenticator reset pgrst.db_pre_request; drop function gate.aal2_pre_request(); drop function gate.request_context_org(uuid)'), 'ok',
  'A3: on the state before the migration the preflight passes');
select is(pg_temp.try_block('$prereq_pre$', 'alter role authenticator reset pgrst.db_pre_request; drop function gate.aal2_pre_request(); drop function gate.request_context_org(uuid); alter role authenticator set pgrst.max_rows = ''5'''),
  '55000:prereq_preflight:prereq_preflight: role authenticator already carries 1 pgrst.* setting(s);',
  'A4: any other pgrst.* setting already on the role stops it');
select is(pg_temp.try_block('$prereq_pre$', 'alter role authenticator reset pgrst.db_pre_request; drop function gate.aal2_pre_request(); drop function gate.request_context_org(uuid); alter role authenticator in database postgres set pgrst.max_rows = ''5'''),
  '55000:prereq_preflight:prereq_preflight: role authenticator already carries 1 pgrst.* setting(s);',
  'A5: the same for a setting made for one database');
select is(pg_temp.try_block('$prereq_pre$', 'alter role authenticator reset pgrst.db_pre_request; drop function gate.aal2_pre_request(); drop function gate.request_context_org(uuid); create or replace function gate.session_meets_mfa() returns boolean language plpgsql security definer set search_path = '''' as $f$ begin return false; end $f$'),
  '55000:prereq_preflight:prereq_preflight: gate.session_meets_mfa() body is ' || md5(' begin return false; end ') || ', not the pinned one;',
  'A6: a changed helper body stops it, naming the helper');
select is(pg_temp.try_block('$prereq_pre$', 'alter role authenticator reset pgrst.db_pre_request; drop function gate.aal2_pre_request(); drop function gate.request_context_org(uuid); grant execute on function gate.factor_read_state() to authenticated'),
  '55000:prereq_preflight:prereq_preflight: gate.factor_read_state() ACL is {postgres=X/postgres,anon=X/postgres,authenticated=X/postgres};',
  'A7: a changed ACL on the premise check stops it');
select is(pg_temp.try_block('$prereq_pre$', 'alter role authenticator reset pgrst.db_pre_request; drop function gate.aal2_pre_request(); drop function gate.request_context_org(uuid); create function gate.zz_extra() returns int language sql as ''select 1'''),
  '55000:prereq_preflight:prereq_preflight: schema gate holds 3 functions, not exactly 2;',
  'A8: an extra function in schema gate stops it');
select is(pg_temp.try_block('$prereq_pre$', 'alter role authenticator reset pgrst.db_pre_request; drop function gate.aal2_pre_request(); drop function gate.request_context_org(uuid); set local role authenticated'),
  '55000:prereq_preflight:prereq_preflight: gate.session_meets_mfa() is owned by postgres, not the migration role (authenticated); gate.factor_read_state() is owned by postgres, not the migration role (authenticated); the migration role (authenticated) is not a member of supabase_privileged_role;',
  'A9: run by a role that owns neither function and is no member of supabase_privileged_role, it stops naming all three');
select is(pg_temp.try_block('$prereq_post$', null), 'ok',
  'A10: the post-check passes on the state the migration leaves');
select is(pg_temp.try_block('$prereq_post$', 'alter role authenticator reset pgrst.db_pre_request'),
  '55000:prereq_postcheck:prereq_postcheck: the setting pgrst.db_pre_request does not read back as gate.aal2_pre_request;',
  'A11: the post-check stops when the setting does not read back');
select is(pg_temp.try_block('$prereq_post$', 'revoke execute on function gate.aal2_pre_request() from service_role'),
  '55000:prereq_postcheck:prereq_postcheck: gate.aal2_pre_request() ACL is {postgres=X/postgres,anon=X/postgres,authenticated=X/postgres};',
  'A12: the post-check stops when one of the three grants is missing');
select is(pg_temp.try_block('$prereq_post$', 'alter function gate.aal2_pre_request() security definer'),
  '55000:prereq_postcheck:prereq_postcheck: gate.aal2_pre_request() is not SECURITY INVOKER, void, search_path empty;',
  'A13: the post-check stops when the function is SECURITY DEFINER');
select is(
  (select lower(btrim(regexp_replace(m.statements[array_upper(m.statements, 1)], '^\s*--[^\n]*\n', '', 'gn'), E' \n\t;'))
     from supabase_migrations.schema_migrations m where m.name = 'data_api_request_gate_report_only'),
  'reset lock_timeout',
  'A14: the migration''s last statement resets lock_timeout, so its 900 ms bound does not carry to a later file');
select is(
  (select count(*)::text from supabase_migrations.schema_migrations m, unnest(m.statements) st
    where m.name = 'data_api_request_gate_report_only'
      and st ~* '^\s*(--[^\n]*\n\s*)*(alter\s+role\s+authenticator\s+set\s+pgrst\.db_pre_request\s*=\s*''gate\.aal2_pre_request''|notify\s+pgrst\s*,\s*''reload config'')'),
  '2', 'A15: the migration records the role setting and the notify as statements of their own');

select is(coalesce(pg_temp.state(), 'missing'), (select v from _snap),
  'Z1: every undone attempt changed nothing (the three functions, bodies and ACLs, the role''s settings, the fixture factor)');

select * from finish();
rollback;
