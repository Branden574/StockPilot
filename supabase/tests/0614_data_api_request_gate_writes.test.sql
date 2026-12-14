-- supabase/tests/0614_data_api_request_gate_writes.test.sql
-- pgTAP proof for migration 0614: gate.aal2_pre_request(), stage writes.
-- A request whose session owes its authenticator code, on a path off the
-- allowlist, with a verb other than GET and HEAD, is refused (42501, hint
-- aal2_required, "Enter your authenticator code to continue."). A GET or HEAD
-- is only logged. An unexpected error inside the function lets the request go
-- on. The response header says writes.
--
-- NUMBER: no check reads 0614. The migration's recorded statements are found
-- by its name (data_api_request_gate_writes) and its preflight and post-check
-- by their tags ($gw_pre$, $gw_post$). The function is restated from the
-- recorded statement at the start of this file (a later stage may be live
-- when the suite runs); the transaction is rolled back at the end.
--
-- R.  Refusals: every verb but GET and HEAD, on paths off the allowlist, for
--     a session that owes its code (aal1, no aal claim, aal3): SQLSTATE, hint
--     and message. POST function calls too, and /rpc/revoke_my_other_sessions
--     (taken off the allowlist).
-- K.  Kept working: the allowlist (three functions with any verb; GET and
--     HEAD on four own-row tables; DELETE on push_tokens); GET and HEAD off
--     the list (logged, not refused); anon, the service role, a request with
--     no account, an account with no verified factor, an account with only an
--     unverified factor, an enrolled account at aal2.
-- M.  The matrix: every (session, verb, path, header) cell against an oracle
--     written in this file; nothing raises but the refusal.
-- C.  The catch-all: a helper that raises, a premise check that raises,
--     claims that are not JSON: the request goes on and report_error is
--     logged; the refusal is not swallowed.
-- N.  Order: anon and service_role never reach the helper.
-- L.  Log lines: would_refuse for GET and HEAD only, no echo line, no account
--     id, email or token.
-- H.  Header values: writes, writes;catalog, writes;blind, writes;error.
-- D.  Structure: attributes, body (md5), comment, one RAISE EXCEPTION placed
--     after the handler, one handler.
-- S.  Setting and grants.
-- A.  The migration's preflight and post-check, replayed.
-- Z.  Every undone attempt changed nothing.
--
-- Synthetic ids and example.test addresses only. Namespace 9b7e0614.

begin;
select plan(83);

\set nofactor '\'9b7e0614-0000-4000-8000-0000000000a1\''
\set enrolled '\'9b7e0614-0000-4000-8000-0000000000a2\''
\set halfway  '\'9b7e0614-0000-4000-8000-0000000000a3\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:nofactor, 'writes-nofactor@example.test', '{}'::jsonb),
  (:enrolled, 'writes-enrolled@example.test', '{}'::jsonb),
  (:halfway,  'writes-halfway@example.test',  '{}'::jsonb)
on conflict (id) do nothing;
insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, phone) values
  ('9b7e0614-0000-4000-8000-000000000102', :enrolled, 'writes totp', 'totp', 'verified', now(), now(), null),
  ('9b7e0614-0000-4000-8000-000000000103', :halfway,  'writes half', 'totp', 'unverified', now(), now(), null);

-- A recorded statement of a migration (by name) that starts a function: the text from its CREATE on.
create function pg_temp.rec(p_mig text, p_pat text) returns text language sql stable as $$
  select substr(st, position('create' in lower(st)))
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = p_mig and st ~* p_pat limit 1
$$;
do $r$ begin execute (select pg_temp.rec('data_api_request_gate_writes', 'create or replace function gate\.aal2_pre_request')); end $r$;
do $r$ begin execute (select substr(st, position('comment' in lower(st))) from supabase_migrations.schema_migrations m, unnest(m.statements) st
                       where m.name = 'data_api_request_gate_writes' and st ~* 'comment on function gate\.aal2_pre_request'); end $r$;
-- The function as the writes stage left it (restated from the recorded statement of the migration under test).

-- One call of the function: 'OK|<response.headers after>' or 'ERR:<sqlstate>:<hint>:<message>'.
create function pg_temp.call(p_as text, p_sub uuid, p_aal text, p_method text, p_path text, p_hdrs text,
                             p_claims_raw text default null)
returns text language plpgsql as $$
declare v_claims jsonb; v_h text; v_st text; v_hint text; v_msg text;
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
    get stacked diagnostics v_st = returned_sqlstate, v_hint = pg_exception_hint, v_msg = message_text;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    return 'ERR:' || v_st || ':' || coalesce(v_hint, '') || ':' || v_msg;
  end;
  return 'OK|' || coalesce(v_h, '');
end $$;

create function pg_temp.hdr(p_as text, p_sub uuid, p_aal text, p_method text, p_path text, p_hdrs text)
returns text language sql as $$
  select case when r like 'OK|%' then substr(r, 4) else '(raised ' || r || ')' end
    from (select pg_temp.call(p_as, p_sub, p_aal, p_method, p_path, p_hdrs) as r) x
$$;

-- 'refused' | 'pass' | 'other:<result>' for one cell.
create function pg_temp.verdict(p_as text, p_sub uuid, p_aal text, p_method text, p_path text, p_hdrs text default '{}', p_claims text default null)
returns text language plpgsql as $$
declare r text := pg_temp.call(p_as, p_sub, p_aal, p_method, p_path, p_hdrs, p_claims);
begin
  if r like 'OK|%' then return 'pass'; end if;
  if r = 'ERR:42501:aal2_required:Enter your authenticator code to continue.' then return 'refused'; end if;
  return 'other:' || r;
end $$;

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

-- The rule, written independently of the function: 'refused' or 'pass'.
create function pg_temp.oracle(p_as text, p_sub uuid, p_aal text, p_method text, p_path text) returns text language plpgsql as $$
declare
  v_m text := upper(coalesce(p_method, ''));
  v_p text := '/' || ltrim(coalesce(p_path, ''), '/');
  v_owes boolean;
begin
  v_owes := p_as = 'authenticated' and p_sub is not null and coalesce(p_aal, 'aal1') <> 'aal2'
            and exists (select 1 from auth.mfa_factors f where f.user_id = p_sub and f.status = 'verified');
  if not v_owes then return 'pass'; end if;
  if v_p in ('/rpc/get_request_context', '/rpc/consume_mfa_recovery_code', '/rpc/list_my_sessions') then return 'pass'; end if;
  if v_m in ('GET', 'HEAD') then return 'pass'; end if;     -- reads are only logged in this stage
  if v_m = 'DELETE' and v_p = '/push_tokens' then return 'pass'; end if;
  return 'refused';
end $$;

-- Every cell: 'cells=<n> refused=<n> mismatch=<n> other=<n>'.
create function pg_temp.matrix() returns text language plpgsql as $$
declare
  v_cells int := 0; v_ref int := 0; v_bad int := 0; v_oth int := 0; v_r text; s record; m text; p text; h text;
begin
  for s in select * from (values
      ('anon',          null::uuid,                                         null::text),
      ('service_role',  null,                                               null),
      ('service_role',  '9b7e0614-0000-4000-8000-0000000000a2'::uuid,       'aal1'),
      ('authenticated', '9b7e0614-0000-4000-8000-0000000000a1'::uuid,       'aal1'),
      ('authenticated', '9b7e0614-0000-4000-8000-0000000000a3'::uuid,       'aal1'),
      ('authenticated', '9b7e0614-0000-4000-8000-0000000000a2'::uuid,       'aal1'),
      ('authenticated', '9b7e0614-0000-4000-8000-0000000000a2'::uuid,       'aal2'),
      ('authenticated', '9b7e0614-0000-4000-8000-0000000000a2'::uuid,       null),
      ('authenticated', '9b7e0614-0000-4000-8000-0000000000a2'::uuid,       'aal3'),
      ('authenticated', null,                                               'aal1')) t(r, u, a)
  loop
    foreach m in array array['GET','HEAD','POST','PATCH','PUT','DELETE','OPTIONS','get','post','delete',''] loop
      foreach p in array array['/rpc/get_request_context','/rpc/consume_mfa_recovery_code','/rpc/list_my_sessions',
                               '/rpc/revoke_my_other_sessions','/rpc/revoke_my_session','/user_profiles','/organization_members',
                               '/user_onboarding','/user_appearance','/push_tokens','/inventory_items','/rpc/anything','',
                               'no-slash/path','//double','rpc/list_my_sessions','/RPC/list_my_sessions'] loop
        foreach h in array array['{}','{"x-sp-gate-echo":"1"}','','not json'] loop
          v_cells := v_cells + 1;
          v_r := pg_temp.verdict(s.r, s.u, s.a, m, p, h);
          if v_r = 'refused' then v_ref := v_ref + 1; end if;
          if v_r like 'other:%' then v_oth := v_oth + 1;
          elsif v_r <> pg_temp.oracle(s.r, s.u, s.a, m, p) then v_bad := v_bad + 1; end if;
        end loop;
      end loop;
    end loop;
  end loop;
  return 'cells=' || v_cells || ' refused=' || v_ref || ' mismatch=' || v_bad || ' other=' || v_oth;
end $$;

-- ══ M. The matrix, against the oracle ══════════════════════════════════════
select is(pg_temp.matrix(), 'cells=7480 refused=1224 mismatch=0 other=0',
  'M1: 7480 cells (10 session shapes, 11 verbs, 17 paths, 4 header shapes): the function refuses exactly the cells the oracle names (1224), and nothing raises but that refusal');
select is(pg_temp.undone(
    $p$create or replace function gate.session_meets_mfa() returns boolean language plpgsql security definer set search_path = '' as $f$ begin raise exception 'helper broke' using errcode = 'XX000'; end $f$$p$,
    'select regexp_replace(pg_temp.matrix(), ''refused=\d+ mismatch=\d+'', ''refused=N mismatch=N'')'),
  'cells=7480 refused=N mismatch=N other=0',
  'M2: with the helper made to raise, no cell raises anything but the refusal shape (here none refuses: other=0)');

-- ══ R. Refusals ════════════════════════════════════════════════════════════
select is(pg_temp.call('authenticated', :enrolled::uuid, 'aal1', 'POST', '/inventory_items', '{}'),
  'ERR:42501:aal2_required:Enter your authenticator code to continue.',
  'R1: a session that owes its code, POST on a table: 42501, hint aal2_required, the sentence');
select is(
  (select string_agg(m || ':' || v, ',' order by m collate "C") from (
     select m, pg_temp.verdict('authenticated', :enrolled::uuid, 'aal1', m, '/inventory_items') v
       from unnest(array['POST','PATCH','PUT','DELETE','OPTIONS','post']) m) x),
  'DELETE:refused,OPTIONS:refused,PATCH:refused,POST:refused,PUT:refused,post:refused',
  'R2: every verb but GET and HEAD is refused on a table path, a lower-case verb as well');
select is(
  (select string_agg(p || ':' || v, ',' order by p) from (
     select p, pg_temp.verdict('authenticated', :enrolled::uuid, 'aal1', 'POST', p) v
       from unnest(array['/rpc/anything','/rpc/approve_order_request','/rpc/revoke_my_other_sessions','/rpc/revoke_my_session']) p) x),
  '/rpc/anything:refused,/rpc/approve_order_request:refused,/rpc/revoke_my_other_sessions:refused,/rpc/revoke_my_session:refused',
  'R3: every POST function call off the allowlist is refused, /rpc/revoke_my_other_sessions included (it is off the list: the function asks for the code itself)');
select is(
  (select string_agg(a, ',' order by a) from (
     select a, pg_temp.verdict('authenticated', :enrolled::uuid, nullif(a, 'none'), 'PATCH', '/user_profiles') v, a as a2
       from unnest(array['aal1','aal3','none']) a) x where v = 'refused'),
  'aal1,aal3,none',
  'R4: a token at aal1, at aal3 and with no aal claim all owe the code');
select is(pg_temp.verdict('authenticated', :enrolled::uuid, 'aal1', 'PATCH', '/user_profiles'), 'refused',
  'R5: the own-row tables are open to GET and HEAD only: PATCH on user_profiles is refused');
select is(pg_temp.verdict('authenticated', :enrolled::uuid, 'aal1', 'POST', '/push_tokens'), 'refused',
  'R6: push_tokens is open to DELETE only: POST is refused');
select is(pg_temp.verdict('authenticated', :enrolled::uuid, 'aal1', 'PATCH', '/user_appearance'), 'refused',
  'R7: an old phone''s write to user_appearance is refused');
select is(pg_temp.verdict('authenticated', :enrolled::uuid, 'aal1', 'DELETE', '/user_profiles'), 'refused',
  'R8: DELETE on any table but push_tokens is refused');
select is(pg_temp.verdict('authenticated', :enrolled::uuid, 'aal1', 'POST', '/rpc/get_request_context/extra'), 'refused',
  'R9: an allowlisted name with more path after it is another path: refused');
select is(pg_temp.verdict('authenticated', :enrolled::uuid, 'aal1', 'POST', ''), 'refused',
  'R10: an empty path is a path off the allowlist (/): refused for a write');

-- ══ K. Kept working ════════════════════════════════════════════════════════
select is(
  (select string_agg(v, ',' order by m || p) from (
     select m, p, pg_temp.verdict('authenticated', :enrolled::uuid, 'aal1', m, p) v from
       (values ('POST','/rpc/get_request_context'),('GET','/rpc/get_request_context'),('POST','/rpc/consume_mfa_recovery_code'),
               ('POST','/rpc/list_my_sessions'),('GET','/rpc/list_my_sessions'),('POST','rpc/list_my_sessions'),
               ('GET','/user_profiles'),('HEAD','/organization_members'),('GET','/user_onboarding'),('GET','/user_appearance'),
               ('get','/user_profiles'),('DELETE','/push_tokens')) t(m, p)) x),
  repeat('pass,', 11) || 'pass',
  'K1: the whole allowlist passes at aal1: three functions with any verb, GET and HEAD on four own-row tables, DELETE on push_tokens (no leading slash and lower-case verb read the same way)');
select is(
  (select string_agg(v, ',') from (
     select pg_temp.verdict('authenticated', :enrolled::uuid, 'aal1', m, '/inventory_items') v from unnest(array['GET','HEAD','get']) m) x),
  'pass,pass,pass',
  'K2: GET and HEAD of the same session on a path off the allowlist are not refused in this stage');
select is(pg_temp.verdict('authenticated', :enrolled::uuid, 'aal1', 'GET', '/rpc/approve_order_request'), 'pass',
  'K3: a GET function call is not refused in this stage');
select is(
  (select string_agg(v, ',') from (
     select pg_temp.verdict(r, u, a, 'POST', '/inventory_items') v from (values
       ('anon', null::uuid, null::text),
       ('service_role', null, null),
       ('service_role', '9b7e0614-0000-4000-8000-0000000000a2'::uuid, 'aal1'),
       ('authenticated', null, 'aal1')) t(r, u, a)) x),
  'pass,pass,pass,pass',
  'K4: anon, the service role (with or without an account on the token) and a request with no account are never refused');
select is(
  (select string_agg(v, ',') from (
     select pg_temp.verdict('authenticated', :nofactor::uuid, 'aal1', m, '/inventory_items') v from unnest(array['POST','PATCH','PUT','DELETE']) m) x),
  'pass,pass,pass,pass',
  'K5: an account with no verified factor, at aal1, writes as before');
select is(
  (select string_agg(v, ',') from (
     select pg_temp.verdict('authenticated', :halfway::uuid, 'aal1', m, '/inventory_items') v from unnest(array['POST','PATCH','DELETE']) m) x),
  'pass,pass,pass',
  'K6: an account with only an unverified factor (mid-enrolment) writes as before');
select is(
  (select string_agg(v, ',') from (
     select pg_temp.verdict('authenticated', :enrolled::uuid, 'aal2', m, '/inventory_items') v from unnest(array['POST','PATCH','PUT','DELETE','GET']) m) x),
  'pass,pass,pass,pass,pass',
  'K7: an enrolled account at aal2 is never refused');
select is(pg_temp.verdict('authenticated', :enrolled::uuid, 'aal1', 'POST', '/rpc/anything', 'not json'), 'refused',
  'K8: request headers that are not JSON change nothing for a write');

-- ══ C. The catch-all: a failure inside never refuses ═══════════════════════
select is(pg_temp.undone(
    $p$create or replace function gate.session_meets_mfa() returns boolean language plpgsql security definer set search_path = '' as $f$ begin raise exception 'helper broke' using errcode = 'XX000'; end $f$$p$,
    $q$select pg_temp.verdict('authenticated', '9b7e0614-0000-4000-8000-0000000000a2'::uuid, 'aal1', 'POST', '/inventory_items')$q$),
  'pass', 'C1: the helper raising does not refuse a write that would be refused (the request goes on)');
select is(pg_temp.undone(
    $p$create or replace function gate.session_meets_mfa() returns boolean language plpgsql security definer set search_path = '' as $f$ begin raise exception 'helper broke' using errcode = '55P03'; end $f$$p$,
    $q$select pg_temp.verdict('authenticated', '9b7e0614-0000-4000-8000-0000000000a1'::uuid, 'aal1', 'POST', '/inventory_items')$q$),
  'pass', 'C2: the helper failing with a lock timeout does not refuse an account with no factor either');
select is(pg_temp.undone(
    $p$create or replace function gate.factor_read_state() returns text language plpgsql security definer set search_path = '' as $f$ begin raise exception 'premise check broke' using errcode = 'XX000'; end $f$$p$,
    $q$select pg_temp.verdict('anon', null, null, 'POST', '/rpc/x')$q$),
  'pass', 'C3: the premise check raising does not refuse an anon request');
select is(pg_temp.verdict('authenticated', null, null, 'POST', '/inventory_items', '{}', 'not json'), 'pass',
  'C4: claims that are not JSON do not refuse (and are not an account)');
select is(pg_temp.verdict('authenticated', null, null, 'POST', '/inventory_items', '{}', '{"role":"authenticated","sub":"not-a-uuid","aal":"aal1"}'), 'pass',
  'C5: a sub that is not a uuid does not refuse');
select is(pg_temp.undone(
    $p$create or replace function gate.session_meets_mfa() returns boolean language plpgsql security definer set search_path = '' as $f$ begin return false; end $f$$p$,
    $q$select pg_temp.verdict('authenticated', '9b7e0614-0000-4000-8000-0000000000a1'::uuid, 'aal1', 'POST', '/inventory_items')$q$),
  'refused', 'C6: control: with the helper answering false (owes) the same call IS refused, so the refusal is not swallowed by the catch-all');

-- ══ N. Order: who reaches the helper ═══════════════════════════════════════
select is(pg_temp.undone(
    $p$create or replace function gate.session_meets_mfa() returns boolean language plpgsql security definer set search_path = '' as $f$ begin perform set_config('sp_gate.t_helper', '1', true); return true; end $f$$p$,
    $q$select concat_ws('/',
         pg_temp.verdict('anon', null, null, 'POST', '/x'),
         coalesce(nullif(current_setting('sp_gate.t_helper', true), ''), 'unset'),
         pg_temp.verdict('service_role', null, null, 'POST', '/x'),
         coalesce(nullif(current_setting('sp_gate.t_helper', true), ''), 'unset'),
         pg_temp.verdict('service_role', '9b7e0614-0000-4000-8000-0000000000a2'::uuid, 'aal1', 'POST', '/x'),
         coalesce(nullif(current_setting('sp_gate.t_helper', true), ''), 'unset'),
         pg_temp.verdict('authenticated', null, 'aal1', 'POST', '/x'),
         coalesce(nullif(current_setting('sp_gate.t_helper', true), ''), 'unset'),
         pg_temp.verdict('authenticated', '9b7e0614-0000-4000-8000-0000000000a2'::uuid, 'aal1', 'POST', '/x'),
         coalesce(nullif(current_setting('sp_gate.t_helper', true), ''), 'unset'))$q$),
  'pass/unset/pass/unset/pass/unset/pass/unset/pass/1',
  'N1: the helper is not called for anon, for service_role (with or without an account on the token) or for a request with no account; it is called for an authenticated account (the control)');
select is(pg_temp.undone(
    $p$create or replace function gate.factor_read_state() returns text language plpgsql security definer set search_path = '' as $f$ begin perform set_config('sp_gate.t_premise', '1', true); return 'ok'; end $f$$p$,
    $q$select concat_ws('/',
         pg_temp.verdict('service_role', null, null, 'GET', '/x'),
         coalesce(nullif(current_setting('sp_gate.t_premise', true), ''), 'unset'),
         pg_temp.verdict('authenticated', '9b7e0614-0000-4000-8000-0000000000a2'::uuid, 'aal1', 'GET', '/x'),
         coalesce(nullif(current_setting('sp_gate.t_premise', true), ''), 'unset'),
         pg_temp.verdict('anon', null, null, 'GET', '/x'),
         coalesce(nullif(current_setting('sp_gate.t_premise', true), ''), 'unset'))$q$),
  'pass/unset/pass/unset/pass/1',
  'N3: the premise check is called for anon only (not for service_role, not for an account), and for anon it is (the control)');
select is(
  (select count(*)::text from pg_proc p
    where p.oid = to_regprocedure('gate.aal2_pre_request()')
      and p.prosrc ~ 'if current_user = ''anon'' then' and p.prosrc ~ 'if current_user <> ''authenticated'' then'
      and p.prosrc !~* '\mand\M\s+gate\.'),
  '1', 'N2: the order is written with nested IFs: the role tests stand alone, and no AND is followed by a call into gate');

-- ══ L. Log lines ═══════════════════════════════════════════════════════════
create function pg_temp.cap(f text, variadic a text[]) returns void language plpgsql as $$
begin
  perform set_config('sp_t.log', coalesce(nullif(current_setting('sp_t.log', true), ''), '') || format(replace(f, '%', '%s'), variadic a) || ' ##', true);
end $$;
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
      v_out := v_out || case when v_r like 'OK|%' then 'ok' when v_r like 'ERR:42501:%' then 'refused' else v_r end || '~'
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

select is(
  (select regexp_replace(pg_get_functiondef(to_regprocedure('gate.aal2_pre_request()')), 'raise log ([^;]*);', 'perform pg_temp.cap(\1);', 'g') !~* 'raise log'
      and (select count(*) from regexp_matches(pg_get_functiondef(to_regprocedure('gate.aal2_pre_request()')), 'raise log ', 'g')) = 2),
  true, 'L0: the function holds exactly two RAISE LOG statements (would_refuse, report_error), and the twin replaces each');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :enrolled, 'aal1', 'GET', '/inventory_items'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'HEAD', '/rpc/approve_order_request'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'get', '/inventory_items'))),
  (select string_agg('ok~aal2_gate would_refuse method=' || m || ' path=' || p || ' acct=' || left(md5(:enrolled::uuid::text), 8) || ' ##', ' || ' order by o) || ' || '
     from (values (1,'GET','/inventory_items'),(2,'HEAD','/rpc/approve_order_request'),(3,'GET','/inventory_items')) t(o, m, p)),
  'L1: a GET or HEAD off the allowlist is logged (method, path, 8-character tag of md5(account id)) and not refused');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/inventory_items'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'DELETE', '/user_profiles'))),
  'refused~- || refused~- || ',
  'L2: a refused write writes no line of its own');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/rpc/get_request_context'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'GET',  '/user_profiles'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'HEAD', '/organization_members'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'DELETE', '/push_tokens'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/rpc/list_my_sessions'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/rpc/consume_mfa_recovery_code'))),
  repeat('ok~- || ', 6),
  'L3: every allowlist entry writes no line');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :nofactor, 'aal1', 'POST', '/inventory_items'),
    pg_temp.one('authenticated', :enrolled, 'aal2', 'POST', '/inventory_items'),
    pg_temp.one('authenticated', :enrolled, 'aal2', 'GET',  '/inventory_items'),
    pg_temp.one('service_role', null, null, 'POST', '/inventory_items'),
    pg_temp.one('service_role', :enrolled, 'aal1', 'POST', '/inventory_items'),
    pg_temp.one('authenticated', null, 'aal1', 'POST', '/inventory_items'))),
  repeat('ok~- || ', 6),
  'L4: no line for an account with no factor, an enrolled account at aal2, the service role or a request with no account');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('anon', null, null, 'GET', '/organizations', '{"x-sp-gate-echo":"1"}'),
    pg_temp.one('anon', null, null, 'POST', 'rpc/x', '{"x-sp-gate-echo":"yes"}'))),
  'ok~- || ok~- || ',
  'L5: the echo line is gone: an anon request that carries x-sp-gate-echo writes nothing');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/inventory_items', '{}', 'not json'))),
  'ok~aal2_gate report_error sqlstate=22P02 ## || ',
  'L6: a failing read (claims that are not JSON) writes one report_error line with the SQLSTATE and the request goes on');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/inventory_items')),
    $p$create or replace function gate.session_meets_mfa() returns boolean language plpgsql security definer set search_path = '' as $f$ begin raise exception 'x' using errcode = 'XX000'; end $f$$p$),
  'ok~aal2_gate report_error sqlstate=XX000 ## || ',
  'L7: the helper raising writes one report_error line with its SQLSTATE and the write goes on');
select is(pg_temp.logged(jsonb_build_array(
    pg_temp.one('authenticated', :enrolled, 'aal1', 'GET', '/inventory_items', '{"x-sp-gate-echo":"1"}'),
    pg_temp.one('authenticated', :enrolled, 'aal1', 'POST', '/inventory_items', '{"x-sp-gate-echo":"1"}'))) ~ ('(' || :enrolled || '|writes-enrolled|example\.test|eyJ)'),
  false, 'L8: no line holds the account id, its email or a token');

-- ══ H. Header values ═══════════════════════════════════════════════════════
select is(pg_temp.hdr('anon', null, null, 'GET', '/organizations', '{}'), '[{"X-SP-Gate": "writes"}]', 'H1: anon, premise check ok: writes');
select is(pg_temp.undone(
    $p$create or replace function gate.factor_read_state() returns text language sql security definer set search_path = '' as $f$ select 'catalog'::text $f$$p$,
    $q$select pg_temp.hdr('anon', null, null, 'GET', '/organizations', '{}')$q$),
  '[{"X-SP-Gate": "writes;catalog"}]', 'H2: anon, premise check says catalog: writes;catalog');
select is(pg_temp.undone(
    $p$create or replace function gate.factor_read_state() returns text language sql security definer set search_path = '' as $f$ select 'blind'::text $f$$p$,
    $q$select pg_temp.hdr('anon', null, null, 'GET', '/organizations', '{}')$q$),
  '[{"X-SP-Gate": "writes;blind"}]', 'H3: anon, premise check says blind: writes;blind');
select is(pg_temp.undone(
    $p$create or replace function gate.factor_read_state() returns text language sql security definer set search_path = '' as $f$ select 'error'::text $f$$p$,
    $q$select pg_temp.hdr('anon', null, null, 'GET', '/organizations', '{}')$q$),
  '[{"X-SP-Gate": "writes;error"}]', 'H4: anon, premise check says error: writes;error');
select is(pg_temp.hdr('service_role', null, null, 'POST', '/rpc/anything', '{}'), '[{"X-SP-Gate": "writes"}]', 'H5: service_role: writes');
select is(pg_temp.hdr('authenticated', :nofactor::uuid, 'aal1', 'POST', '/inventory_items', '{}'), '[{"X-SP-Gate": "writes"}]', 'H6: no factor at aal1: writes');
select is(pg_temp.hdr('authenticated', :enrolled::uuid, 'aal2', 'POST', '/inventory_items', '{}'), '[{"X-SP-Gate": "writes"}]', 'H7: enrolled at aal2: writes');
select is(pg_temp.hdr('authenticated', :enrolled::uuid, 'aal1', 'GET', '/inventory_items', '{}'), '[{"X-SP-Gate": "writes"}]', 'H8: enrolled at aal1, a read: writes');
select is(pg_temp.undone(
    $p$create or replace function gate.session_meets_mfa() returns boolean language plpgsql security definer set search_path = '' as $f$ begin perform set_config('sp_gate.catalog_error', '42P01', true); return true; end $f$$p$,
    $q$select pg_temp.hdr('authenticated', '9b7e0614-0000-4000-8000-0000000000a2'::uuid, 'aal1', 'GET', '/inventory_items', '{}')$q$),
  '[{"X-SP-Gate": "writes;catalog"}]', 'H9: the helper flagged a catalog error in the transaction: writes;catalog');
select is(
  (select bool_and(h <> '[{"X-SP-Gate": "report"}]' and h <> '[{"X-SP-Gate": "all"}]')
     from (values (pg_temp.hdr('anon', null, null, 'GET', '/x', '{}')),
                  (pg_temp.hdr('authenticated', :enrolled::uuid, 'aal2', 'GET', '/x', '{}'))) t(h)),
  true, 'H10: the stage word is writes, not report or all');

-- ══ D. Structure ═══════════════════════════════════════════════════════════
select is(
  (select pg_get_function_identity_arguments(p.oid) || '|' || pg_get_function_result(p.oid) || '|' || l.lanname || '|'
          || p.prokind::text || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|'
          || coalesce(array_to_string(p.proconfig, ';'), '') || '|' || p.proisstrict::text || '|'
          || p.proleakproof::text || '|' || p.proparallel::text || '|' || pg_get_userbyid(p.proowner)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('gate.aal2_pre_request()')),
  '|void|plpgsql|f|false|v|search_path=""|false|false|u|postgres',
  'D1: no arguments, void, plpgsql, SECURITY INVOKER, volatile, search_path empty, not strict, not leakproof, parallel unsafe, owned by postgres');
select is((select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('gate.aal2_pre_request()')),
  'e9e6472e759a0e5ae0d3c6d74571088d', 'D2: the body (md5)');
select is(
  (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('gate.session_meets_mfa()'))
  || ' ' || (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('gate.factor_read_state()')),
  '85bf4ab1b6a710b1bb8a5595bb0ffff7 452c02e2416cd29e84551e5338a3dee4',
  'D3: the two helpers are unchanged (md5)');
select is((select (obj_description(p.oid, 'pg_proc') like '%stage writes%')::text from pg_proc p where p.oid = to_regprocedure('gate.aal2_pre_request()')),
  'true', 'D4: the function carries a comment that names the stage');
select is(
  (select (p.prosrc !~ '\m0[0-9]{3}\M' and coalesce(obj_description(p.oid, 'pg_proc'), '') !~ '\m0[0-9]{3}\M')::text
     from pg_proc p where p.oid = to_regprocedure('gate.aal2_pre_request()')),
  'true', 'D5: neither the body nor the comment carries a migration number (no word of four digits that starts with 0)');
select is(
  (select count(*)::text from pg_proc p
    where p.oid = to_regprocedure('gate.aal2_pre_request()') and p.prosrc ~ '\mexception\M\s+when others then'
      and (select count(*) from regexp_matches(p.prosrc, '\mexception\M', 'gi')) = 2),
  '1', 'D6: one handler for every error (the other occurrence of the word is the one RAISE EXCEPTION)');
select is(
  (select (select count(*) from regexp_matches(p.prosrc, '\mraise\s+exception\M', 'gi')) || '|'
          || (position('raise exception' in p.prosrc) > position('when others then' in p.prosrc))::text
     from pg_proc p where p.oid = to_regprocedure('gate.aal2_pre_request()')),
  '1|true', 'D7: exactly one RAISE EXCEPTION, and it stands after the handler (outside the catch-all)');
select is(
  (select (p.prosrc ~ 'v_refuse := true;\s+exception\s+when others then')::text from pg_proc p where p.oid = to_regprocedure('gate.aal2_pre_request()')),
  'true', 'D8: the flag is set as the LAST statement of the inner block, immediately before the handler');
select is(
  (select (p.prosrc !~ 'revoke_my_other_sessions' and p.prosrc !~ 'echo')::text from pg_proc p where p.oid = to_regprocedure('gate.aal2_pre_request()')),
  'true', 'D9: the body names neither /rpc/revoke_my_other_sessions nor the echo header');
select is(
  (select ((select count(*) from pg_proc p where p.pronamespace = to_regnamespace('gate') and p.prosecdef)::text)),
  '3', 'D10: of schema gate''s functions only the three others are SECURITY DEFINER');
select is(
  (select string_agg(p.proname, ',' order by p.proname) from pg_proc p where p.pronamespace = to_regnamespace('gate')),
  'aal2_pre_request,factor_read_state,request_context_org,session_meets_mfa',
  'D11: schema gate holds the same four functions');

-- ══ S. The role setting and the grants ═════════════════════════════════════
select is(
  (select coalesce(string_agg(c, ' ; ' order by c), '') from pg_db_role_setting s, unnest(s.setconfig) c
    where s.setrole = (select oid from pg_roles where rolname = 'authenticator') and c like 'pgrst.%'),
  'pgrst.db_pre_request=gate.aal2_pre_request',
  'S1: authenticator carries exactly one pgrst.* setting, naming gate.aal2_pre_request');
select is(
  (select coalesce(p.proacl::text, '') from pg_proc p where p.oid = to_regprocedure('gate.aal2_pre_request()')),
  '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}',
  'S2: the exact ACL: anon, authenticated and service_role, the owner, and no one else');
select is(
  (select string_agg(r || ':' || has_function_privilege(r, to_regprocedure('gate.aal2_pre_request()'), 'EXECUTE')::text, ' ' order by r)
     from unnest(array['anon', 'authenticated', 'service_role']) r),
  'anon:true authenticated:true service_role:true',
  'S3: what each API role may run, by privilege check');

-- ══ A. The migration's own statements ══════════════════════════════════════
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'data_api_request_gate_writes' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'data_api_request_gate_writes' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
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
-- The state before the migration: the report stage's body, restated from the recorded statement of its migration.
create function pg_temp.before() returns text language sql stable as $$
  select replace(pg_temp.rec('data_api_request_gate_report_only', 'create function gate\.aal2_pre_request'), 'create function', 'create or replace function')
$$;

create function pg_temp.state() returns text language sql stable as $$
  select (select string_agg(p.oid::regprocedure::text || '=' || md5(p.prosrc) || '/' || coalesce(p.proacl::text, ''), ',' order by p.proname)
            from pg_proc p where p.pronamespace = to_regnamespace('gate'))
         || '|' || (select coalesce(string_agg(c, ';' order by c), '') from pg_db_role_setting s, unnest(s.setconfig) c
                     where s.setrole = (select oid from pg_roles where rolname = 'authenticator'))
         || '|' || (select count(*) from auth.mfa_factors where user_id::text like '9b7e0614-%')::text
$$;
create temp table _snap on commit drop as select pg_temp.state() as v;

select is(pg_temp.mig_count('$gw_pre$') || '/' || pg_temp.mig_count('$gw_post$'), '1/1',
  'A1: the CLI recorded the migration''s preflight and post-check once each');
select is(pg_temp.try_block('$gw_pre$', pg_temp.before()), 'ok',
  'A2: on the report stage (the state before the migration) the preflight passes');
select is(pg_temp.try_block('$gw_pre$', null) like '55000:gate_writes_preflight:%gate.aal2_pre_request() body is e9e6472e759a0e5ae0d3c6d74571088d, not the pinned report stage;%',
  true, 'A3: run again after the migration, the preflight stops (55000) naming the body it found: a second run changes nothing');
select is(pg_temp.try_block('$gw_pre$', pg_temp.before() || '; alter role authenticator reset pgrst.db_pre_request'),
  '55000:gate_writes_preflight:gate_writes_preflight: the role authenticator does not carry pgrst.db_pre_request = gate.aal2_pre_request;',
  'A4: without the role setting the preflight stops');
select is(pg_temp.try_block('$gw_pre$', pg_temp.before() || '; alter role authenticator set pgrst.db_pre_request = ''public.other'''),
  '55000:gate_writes_preflight:gate_writes_preflight: the role authenticator does not carry pgrst.db_pre_request = gate.aal2_pre_request;',
  'A5: a setting that names another function stops it');
select is(pg_temp.try_block('$gw_pre$', pg_temp.before() || '; revoke execute on function gate.aal2_pre_request() from service_role'),
  '55000:gate_writes_preflight:gate_writes_preflight: gate.aal2_pre_request() ACL is {postgres=X/postgres,anon=X/postgres,authenticated=X/postgres};',
  'A6: a changed ACL stops it');
select is(pg_temp.try_block('$gw_pre$', pg_temp.before() || '; alter function gate.aal2_pre_request() security definer'),
  '55000:gate_writes_preflight:gate_writes_preflight: gate.aal2_pre_request() is not PL/pgSQL, SECURITY INVOKER, void, search_path empty;',
  'A7: a SECURITY DEFINER function stops it');
-- A8 and A9 plant a missing helper with CASCADE (on a database where the table rules depend on a helper, a plain drop fails before the preflight runs). The control below counts the restrictive rules, the helpers and what depends on them before and after the undone blocks.
create temp table _a9pre on commit drop as select (select (select count(*) from pg_policy where not polpermissive)::text || '/' || (to_regprocedure('gate.session_meets_mfa()') is not null)::text || '/' || (to_regprocedure('gate.factor_read_state()') is not null)::text || '/' || (select count(*) from pg_depend d where d.refobjid in (to_regprocedure('gate.session_meets_mfa()'), to_regprocedure('gate.factor_read_state()')) and d.deptype = 'n')::text) as v;
select is(pg_temp.try_block('$gw_pre$', pg_temp.before() || '; drop function gate.factor_read_state() cascade'),
  '55000:gate_writes_preflight:gate_writes_preflight: gate.factor_read_state() missing;',
  'A8: a missing helper stops it');
select is(pg_temp.try_block('$gw_pre$', pg_temp.before() || '; drop function gate.session_meets_mfa() cascade'),
  '55000:gate_writes_preflight:gate_writes_preflight: gate.session_meets_mfa() missing;',
  'A9: the other missing helper stops it');
select is((select (select count(*) from pg_policy where not polpermissive)::text || '/' || (to_regprocedure('gate.session_meets_mfa()') is not null)::text || '/' || (to_regprocedure('gate.factor_read_state()') is not null)::text || '/' || (select count(*) from pg_depend d where d.refobjid in (to_regprocedure('gate.session_meets_mfa()'), to_regprocedure('gate.factor_read_state()')) and d.deptype = 'n')::text), (select v from _a9pre), 'A9b: the undone blocks left the restrictive rules, both helpers and what depends on them as they were');
select is(pg_temp.try_block('$gw_pre$', pg_temp.before() || '; set local role authenticated'),
  '55000:gate_writes_preflight:gate_writes_preflight: gate.aal2_pre_request() is owned by postgres, not the migration role (authenticated);',
  'A10: run by a role that does not own the function, it stops');
select is(pg_temp.try_block('$gw_pre$', 'create or replace function gate.aal2_pre_request() returns void language plpgsql security invoker set search_path = '''' as $f$ begin null; end $f$'),
  '55000:gate_writes_preflight:gate_writes_preflight: gate.aal2_pre_request() body is ' || md5(' begin null; end ') || ', not the pinned report stage;',
  'A11: any other body stops it');
select is(pg_temp.try_block('$gw_post$', null), 'ok', 'A12: the post-check passes on the state the migration leaves');
select is(pg_temp.try_block('$gw_post$', 'alter role authenticator reset pgrst.db_pre_request'),
  '55000:gate_writes_postcheck:gate_writes_postcheck: the setting pgrst.db_pre_request does not read back as gate.aal2_pre_request;',
  'A13: the post-check stops when the setting does not read back');
select is(pg_temp.try_block('$gw_post$', 'revoke execute on function gate.aal2_pre_request() from service_role'),
  '55000:gate_writes_postcheck:gate_writes_postcheck: gate.aal2_pre_request() ACL is {postgres=X/postgres,anon=X/postgres,authenticated=X/postgres};',
  'A14: the post-check stops when one of the three grants is missing');
select is(pg_temp.try_block('$gw_post$', 'alter function gate.aal2_pre_request() security definer'),
  '55000:gate_writes_postcheck:gate_writes_postcheck: gate.aal2_pre_request() is not SECURITY INVOKER, void, search_path empty;',
  'A15: the post-check stops when the function is SECURITY DEFINER');
select is(pg_temp.try_block('$gw_post$', pg_temp.before()) like '55000:gate_writes_postcheck:%body is a1d7fe849651dcff2b1202a8ef49c341, not the writes stage;%',
  true, 'A16: the post-check stops when the body is the report stage''s');
select is(
  (select lower(btrim(regexp_replace(m.statements[array_upper(m.statements, 1)], '^\s*--[^\n]*\n', '', 'gn'), E' \n\t;'))
     from supabase_migrations.schema_migrations m where m.name = 'data_api_request_gate_writes'),
  'reset lock_timeout',
  'A17: the migration''s last statement resets lock_timeout');
select is(
  (select count(*)::text from supabase_migrations.schema_migrations m, unnest(m.statements) st
    where m.name = 'data_api_request_gate_writes' and regexp_replace(st, '--[^\n]*', '', 'g') ~* 'alter\s+role|notify|create\s+table|alter\s+table|drop\s'),
  '0', 'A18: the migration records no role change, notify, table statement or drop');
select is(
  (select count(*)::text from supabase_migrations.schema_migrations m, unnest(m.statements) st
    where m.name = 'data_api_request_gate_writes' and st ~* 'create or replace function gate\.aal2_pre_request'),
  '1', 'A19: the migration restates the function once');

select is(coalesce(pg_temp.state(), 'missing'), (select v from _snap),
  'Z1: every undone attempt changed nothing (the gate functions, bodies and ACLs, the role''s settings, the fixture factors)');

select * from finish();
rollback;
