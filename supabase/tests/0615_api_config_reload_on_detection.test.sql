-- supabase/tests/0615_api_config_reload_on_detection.test.sql
-- pgTAP proof for migration 0615: public.request_api_config_reload().
-- One call sends the notification the Data API listens for. Only the service
-- role may call it.
--
-- NUMBER: no check reads 0615. The migration's recorded statements are found
-- by its name (api_config_reload_on_detection) and its blocks by their tags
-- ($rl_pre$, $rl_post$). The latest writes-stage body is restated from the
-- recorded statement of its migration where the preflight is replayed.
--
-- G.  Grants: the exact ACL (owner and service_role), what each API role may
--     run, a call as each role (service_role answers, anon and authenticated
--     get 42501, nothing for PUBLIC).
-- F.  The function: void, SQL, SECURITY INVOKER, search_path empty, body (the
--     one notification), comment-free, no number in it, owned by postgres.
-- N.  The notification is the one the Data API listens for: the body names
--     pgrst and reload config; the function writes no row (a count of rows in
--     the tables of schema public is unchanged by a call).
-- A.  The preflight and post-check, replayed: before the migration, after it
--     (second run refused), a wrong pre-request body, a missing role; the
--     post-check against changed grants, security mode and body.
-- Z.  Every undone attempt changed nothing.
--
-- begin/rollback: nothing leaks.

begin;
select plan(29);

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

-- ══ G. Grants ══════════════════════════════════════════════════════════════
select is(
  (select coalesce(p.proacl::text, '') from pg_proc p where p.oid = to_regprocedure('public.request_api_config_reload()')),
  '{postgres=X/postgres,service_role=X/postgres}',
  'G1: the exact ACL: the owner and service_role, and no one else (nothing for PUBLIC)');
select is(
  (select string_agg(r || ':' || has_function_privilege(r, to_regprocedure('public.request_api_config_reload()'), 'EXECUTE')::text, ' ' order by r)
     from unnest(array['anon', 'authenticated', 'service_role', 'postgres']) r),
  'anon:false authenticated:false postgres:true service_role:true',
  'G2: what each role may run, by privilege check (direct or through PUBLIC)');
select is(
  pg_temp.undone('set local role service_role', 'select (public.request_api_config_reload() is null)::text'),
  'true', 'G3: as the service role the call answers (void)');
select is(
  pg_temp.undone('set local role anon', 'select public.request_api_config_reload()::text'),
  'ERR:42501:permission denied for function request_api_config_reload',
  'G4: as anon: 42501 permission denied');
select is(
  pg_temp.undone('set local role authenticated', 'select public.request_api_config_reload()::text'),
  'ERR:42501:permission denied for function request_api_config_reload',
  'G5: as authenticated: 42501 permission denied');
select is(
  pg_temp.undone('set local role authenticated; select set_config(''request.jwt.claims'', ''{"role":"authenticated","sub":"9b7e0615-0000-4000-8000-0000000000a1","aal":"aal2"}'', true)',
                 'select public.request_api_config_reload()::text'),
  'ERR:42501:permission denied for function request_api_config_reload',
  'G6: as authenticated at aal2: 42501 permission denied');
select is(
  (select count(*)::text from information_schema.routine_privileges
    where routine_schema = 'public' and routine_name = 'request_api_config_reload' and grantee = 'PUBLIC'),
  '0', 'G7: PUBLIC holds no privilege on it');

-- ══ F. The function ════════════════════════════════════════════════════════
select is(
  (select pg_get_function_identity_arguments(p.oid) || '|' || pg_get_function_result(p.oid) || '|' || l.lanname || '|'
          || p.prokind::text || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|'
          || coalesce(array_to_string(p.proconfig, ';'), '') || '|' || p.proisstrict::text || '|'
          || p.proleakproof::text || '|' || p.proparallel::text || '|' || pg_get_userbyid(p.proowner)
     from pg_proc p join pg_language l on l.oid = p.prolang
    where p.oid = to_regprocedure('public.request_api_config_reload()')),
  '|void|sql|f|false|v|search_path=""|false|false|u|postgres',
  'F1: no arguments, void, sql, SECURITY INVOKER, volatile, search_path empty, not strict, not leakproof, parallel unsafe, owned by postgres');
select is((select p.prosrc from pg_proc p where p.oid = to_regprocedure('public.request_api_config_reload()')),
  ' select pg_catalog.pg_notify(''pgrst'', ''reload config'') ', 'F2: the body is the one notification, every name qualified');
select is((select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.request_api_config_reload()')),
  md5(' select pg_catalog.pg_notify(''pgrst'', ''reload config'') '), 'F3: the body (md5)');
select is(
  (select (p.prosrc !~ '[0-9]{4}')::text from pg_proc p where p.oid = to_regprocedure('public.request_api_config_reload()')),
  'true', 'F4: the body carries no migration number');
select is(
  (select count(*)::text from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'request_api_config_reload'),
  '1', 'F5: one function of that name, no overload');
select is(
  (select count(*)::text from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosrc ~* 'reload config'),
  '1', 'F6: no other function in public sends the reload notification');
select is(
  (select count(*)::text from cron.job where command ~* 'reload config' or jobname ~* 'reload'),
  '0', 'F7: no scheduled job sends it (no every-minute reload)');
select is(
  (select count(*)::text from pg_trigger t join pg_proc p on p.oid = t.tgfoid where p.prosrc ~* 'request_api_config_reload'),
  '0', 'F8: no trigger calls it');
select is(
  (select count(*)::text from pg_proc p where p.oid <> to_regprocedure('public.request_api_config_reload()') and p.prosrc ~* 'request_api_config_reload'),
  '0', 'F9: no other database function calls it');

-- ══ N. What a call does ════════════════════════════════════════════════════
create function pg_temp.call_moves_rows() returns text language plpgsql as $$
declare b bigint; a bigint;
begin
  select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0) into b from pg_stat_xact_user_tables;
  perform public.request_api_config_reload();
  select coalesce(sum(n_tup_ins + n_tup_upd + n_tup_del), 0) into a from pg_stat_xact_user_tables;
  return (a - b)::text;
end $$;
select is(pg_temp.undone('set local role service_role', 'select pg_temp.call_moves_rows()'), '0',
  'N1: a call writes no row anywhere (the transaction''s own insert, update and delete counts do not move)');

-- ══ A. The migration's own statements ══════════════════════════════════════
create function pg_temp.rec(p_mig text, p_pat text) returns text language sql stable as $$
  select substr(st, position('create' in lower(st)))
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = p_mig and st ~* p_pat limit 1
$$;
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'api_config_reload_on_detection' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'api_config_reload_on_detection' and position(E'\ndo ' || p_tag in E'\n' || st) > 0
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
-- The state before the migration: the writes stage live, the function not there.
create function pg_temp.before() returns text language sql stable as $$
  select 'drop function public.request_api_config_reload(); '
         || pg_temp.rec('data_api_request_gate_writes', 'create or replace function gate\.aal2_pre_request')
$$;
create temp table _snap on commit drop as
  select (select string_agg(p.oid::regprocedure::text || '=' || md5(p.prosrc) || '/' || coalesce(p.proacl::text, ''), ',' order by p.oid::regprocedure::text)
            from pg_proc p where p.pronamespace in ('gate'::regnamespace, 'public'::regnamespace) and (p.proname = 'request_api_config_reload' or p.pronamespace = 'gate'::regnamespace)) as v;

select is(pg_temp.mig_count('$rl_pre$') || '/' || pg_temp.mig_count('$rl_post$'), '1/1',
  'A1: the CLI recorded the migration''s preflight and post-check once each');
select is(pg_temp.try_block('$rl_pre$', pg_temp.before()), 'ok',
  'A2: on the state before the migration (writes stage live, function absent) the preflight passes');
select is(pg_temp.try_block('$rl_pre$', null) like '55000:api_reload_preflight:%public.request_api_config_reload() already exists;%',
  true, 'A3: run again after the migration the preflight stops (55000): a second run changes nothing');
select is(pg_temp.try_block('$rl_pre$', pg_temp.before() || '; create or replace function gate.aal2_pre_request() returns void language plpgsql security invoker set search_path = '''' as $f$ begin null; end $f$'),
  '55000:api_reload_preflight:api_reload_preflight: gate.aal2_pre_request() body is ' || md5(' begin null; end ') || ', not the pinned writes stage;',
  'A4: another body of the pre-request function stops it (this file follows the writes stage)');
select is(pg_temp.try_block('$rl_pre$', pg_temp.before() || '; drop function gate.aal2_pre_request() cascade') like '55000:api_reload_preflight:%body is missing, not the pinned writes stage;%',
  true, 'A5: no pre-request function at all stops it');
select is(pg_temp.try_block('$rl_post$', null), 'ok', 'A6: the post-check passes on the state the migration leaves');
select is(pg_temp.try_block('$rl_post$', 'grant execute on function public.request_api_config_reload() to anon'),
  '55000:api_reload_postcheck:api_reload_postcheck: public.request_api_config_reload() ACL is {postgres=X/postgres,service_role=X/postgres,anon=X/postgres};',
  'A7: the post-check stops when anon holds the privilege');
select is(pg_temp.try_block('$rl_post$', 'revoke execute on function public.request_api_config_reload() from service_role'),
  '55000:api_reload_postcheck:api_reload_postcheck: public.request_api_config_reload() ACL is {postgres=X/postgres};',
  'A8: the post-check stops when the service role has lost it');
select is(pg_temp.try_block('$rl_post$', 'alter function public.request_api_config_reload() security definer'),
  '55000:api_reload_postcheck:api_reload_postcheck: public.request_api_config_reload() is not SQL, SECURITY INVOKER, void, search_path empty;',
  'A9: the post-check stops when the function is SECURITY DEFINER');
select is(pg_temp.try_block('$rl_post$', 'create or replace function public.request_api_config_reload() returns void language sql security invoker set search_path = '''' as $f$ select 1 $f$'),
  '55000:api_reload_postcheck:api_reload_postcheck: the body is not the one notification;',
  'A10: the post-check stops when the body is not the one notification');
select is(
  (select lower(btrim(regexp_replace(m.statements[array_upper(m.statements, 1)], '^\s*--[^\n]*\n', '', 'gn'), E' \n\t;'))
     from supabase_migrations.schema_migrations m where m.name = 'api_config_reload_on_detection'),
  'reset lock_timeout', 'A11: the migration''s last statement resets lock_timeout');

select is(
  (select string_agg(p.oid::regprocedure::text || '=' || md5(p.prosrc) || '/' || coalesce(p.proacl::text, ''), ',' order by p.oid::regprocedure::text)
            from pg_proc p where p.pronamespace in ('gate'::regnamespace, 'public'::regnamespace) and (p.proname = 'request_api_config_reload' or p.pronamespace = 'gate'::regnamespace)),
  (select v from _snap), 'Z1: every undone attempt changed nothing (the new function and the gate functions, bodies and ACLs)');

select * from finish();
rollback;
