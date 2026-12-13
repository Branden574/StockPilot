-- 0615_api_config_reload_on_detection.sql
--
-- Adds public.request_api_config_reload(): one call asks the Data API to read
-- its configuration again (it sends the notification the Data API listens
-- for). Only the service role may call it. The canary job in the web app calls
-- it once when the signed-out answer of the Data API carries no X-SP-Gate
-- header (the pre-request setting was not loaded), waits, and checks again.
-- No schedule in the database, no row of any table changes, no other function
-- changes.
--
-- NUMBER. The number may change at stacking. Nothing in the database carries
-- it; the preflight is the block tagged $rl_pre$ and the post-check the block
-- tagged $rl_post$, and the pgTAP file finds the statements the CLI recorded
-- by the migration's name (api_config_reload_on_detection). Only file names
-- and cross-references in comments carry the number.
--
-- ── WHAT IT DOES ───────────────────────────────────────────────────────────
--   0. A catalog preflight stops with 55000 (hint api_reload_preflight),
--      naming what differs, before anything changes, unless:
--      public.request_api_config_reload() does not exist (a second run stops
--      here); gate.aal2_pre_request() has the body (md5) of the writes stage
--      (this file follows it); the roles anon, authenticated and service_role
--      exist.
--   1. public.request_api_config_reload() returns void. SQL, SECURITY INVOKER
--      (the notification needs no privilege), search_path empty, no argument.
--      One statement: pg_catalog.pg_notify('pgrst', 'reload config').
--   2. The grants: EXECUTE revoked from public, anon, authenticated and
--      service_role, then granted to service_role alone. The ACL is exactly
--      postgres and service_role.
--   3. A post-check reads the function back (attributes, body, ACL) and stops
--      with 55000 (hint api_reload_postcheck).
--   4. reset lock_timeout, so the bound does not carry to a later file.
--
-- WHO CAN CALL IT: the service role only. A signed-in member and a signed-out
-- caller get 42501 (permission denied).
--
-- DATA SAFETY: no row changes. The notification carries no data and is
-- delivered only when a transaction that sends it commits.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- No table lock, at any point (no lock prelude: nothing to lock). CREATE
-- FUNCTION of an SQL function parses the body, which names no table.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 (drift or a second run: nothing applied) or 55P03
-- (busy: nothing applied). Never 40001 or 40P01 (PostgREST retries those
-- forever).
--
-- ── ROLLBACK ───────────────────────────────────────────────────────────────
-- drop function public.request_api_config_reload(); nothing else depends on
-- it in the database. The web canary then reports the missing function in its
-- answer and goes on.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $rl_pre$
declare
  v_bad pg_catalog.text := '';
  v_md5 pg_catalog.text;
  v_r   pg_catalog.text;
begin
  if pg_catalog.to_regprocedure('public.request_api_config_reload()') is not null then
    v_bad := v_bad || ' public.request_api_config_reload() already exists;';
  end if;

  select pg_catalog.md5(p.prosrc) into v_md5
    from pg_catalog.pg_proc p where p.oid = pg_catalog.to_regprocedure('gate.aal2_pre_request()');
  if v_md5 is distinct from 'e9e6472e759a0e5ae0d3c6d74571088d' then
    v_bad := v_bad || pg_catalog.format(' gate.aal2_pre_request() body is %s, not the pinned writes stage;', coalesce(v_md5, 'missing'));
  end if;

  foreach v_r in array array['anon', 'authenticated', 'service_role'] loop
    if pg_catalog.to_regrole(v_r) is null then
      v_bad := v_bad || pg_catalog.format(' role %s missing;', v_r);
    end if;
  end loop;

  if v_bad <> '' then
    raise exception 'api_reload_preflight:%', v_bad
      using errcode = '55000', hint = 'api_reload_preflight';
  end if;
end
$rl_pre$;

-- ═══ 1. The function ═══════════════════════════════════════════════════════
create function public.request_api_config_reload()
returns void
language sql
security invoker
set search_path = ''
as $$ select pg_catalog.pg_notify('pgrst', 'reload config') $$;

-- ═══ 2. The grants ═════════════════════════════════════════════════════════
revoke all on function public.request_api_config_reload() from public, anon, authenticated, service_role;
grant execute on function public.request_api_config_reload() to service_role;

-- ═══ 3. Post-check ═════════════════════════════════════════════════════════
do $rl_post$
declare
  v_bad pg_catalog.text := '';
  v_oid pg_catalog.oid := pg_catalog.to_regprocedure('public.request_api_config_reload()');
  v_src pg_catalog.text;
  v_sec pg_catalog.bool;
  v_ret pg_catalog.oid;
  v_pcf pg_catalog.text[];
  v_acl pg_catalog.text;
  v_lang pg_catalog.text;
begin
  if v_oid is null then
    v_bad := v_bad || ' public.request_api_config_reload() missing;';
  else
    select p.prosrc, p.prosecdef, p.prorettype, p.proconfig, coalesce(p.proacl::pg_catalog.text, ''), l.lanname::pg_catalog.text
      into v_src, v_sec, v_ret, v_pcf, v_acl, v_lang
      from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid = p.prolang
     where p.oid = v_oid;
    if v_src <> ' select pg_catalog.pg_notify(''pgrst'', ''reload config'') ' then
      v_bad := v_bad || ' the body is not the one notification;';
    end if;
    if v_sec or v_lang <> 'sql' or v_ret <> 'pg_catalog.void'::pg_catalog.regtype
       or v_pcf is distinct from array['search_path=""'] then
      v_bad := v_bad || ' public.request_api_config_reload() is not SQL, SECURITY INVOKER, void, search_path empty;';
    end if;
    if v_acl <> '{postgres=X/postgres,service_role=X/postgres}' then
      v_bad := v_bad || pg_catalog.format(' public.request_api_config_reload() ACL is %s;', v_acl);
    end if;
  end if;

  if v_bad <> '' then
    raise exception 'api_reload_postcheck:%', v_bad
      using errcode = '55000', hint = 'api_reload_postcheck';
  end if;
end
$rl_post$;

-- The 900 ms bound applies to this file only.
reset lock_timeout;
