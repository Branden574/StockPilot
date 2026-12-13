-- 0577_data_api_request_gate_report_only.sql
--
-- Adds gate.aal2_pre_request() in its first stage, report, and names it as
-- the Data API's pre-request function. The function runs before every Data
-- API request of every role. In this stage it refuses nothing, ever: it sets
-- one response header, and for a request that a later stage would refuse it
-- writes one log line. No policy changes, no row of any table changes, no web
-- or phone code changes.
--
-- NUMBER. The number may change at stacking. Nothing in the database carries
-- it (the function body and its comment do not name it), the preflight is the
-- block tagged $prereq_pre$ and the post-check the block tagged $prereq_post$,
-- and the pgTAP file finds the statements the CLI recorded by the migration's
-- name (data_api_request_gate_report_only). Only file names and
-- cross-references in comments carry the number.
--
-- ── WHAT IT DOES ───────────────────────────────────────────────────────────
--   0. A catalog preflight stops with 55000 (hint prereq_preflight), naming
--      what differs, before anything changes, unless: schema gate holds
--      exactly gate.session_meets_mfa() and gate.factor_read_state(), each
--      with the body (md5) and the ACL the previous file left, owned by the
--      migration role; gate.aal2_pre_request() does not exist; the role
--      authenticator exists and carries no pgrst.* setting, at the cluster
--      level or for any database; and, where the role supabase_privileged_role
--      exists, the migration role is a member of it (the hosted platform lets
--      the migration role change the setting of a platform role through that
--      membership; where the role does not exist, as on a plain PostgreSQL,
--      this check has nothing to read and is skipped: ALTER ROLE then either
--      works or fails with 42501 and nothing is applied). A second run stops:
--      the function exists.
--   1. gate.aal2_pre_request() returns void. PL/pgSQL, SECURITY INVOKER,
--      search_path empty, no argument, every name schema-qualified. The whole
--      body sits inside one block with an exception handler for every error,
--      which writes one LOG line carrying the SQLSTATE and lets the request
--      through: the function cannot fail a request. It
--        - sets the response header X-SP-Gate to report; for a signed-out
--          request (role anon) it says report;<state> when
--          gate.factor_read_state() answers anything but ok;
--        - for a request that carries an account: when the account's session
--          meets the rule (gate.session_meets_mfa()) and the helper flagged a
--          catalog error in this transaction, it says report;catalog;
--        - for a session that owes its code, on a path that is not on the
--          allowlist, it only writes the LOG line
--          "aal2_gate would_refuse method=% path=% acct=%" where acct is the
--          first 8 hex characters of md5 of the account id: never a token, an
--          id or an email;
--        - for a signed-out request that carries the header x-sp-gate-echo it
--          writes the LOG line "aal2_gate echo method=% path=%", so the log
--          always holds a line to find after a deploy.
--      Anon and service_role return before the helper is called: separate
--      nested IFs, never one condition joined with AND (the planner may
--      evaluate both sides of an AND, and the helper is not granted to
--      either role). Execute: anon, authenticated and service_role, all
--      three, or every request of the missing role fails.
--   2. alter role authenticator set pgrst.db_pre_request =
--      'gate.aal2_pre_request'; notify pgrst, 'reload config'. The setting
--      is read by the Data API when it loads its configuration; the notify
--      makes it load now.
--   3. A post-check reads the setting back and the three grants.
--   4. reset lock_timeout, so the bound does not carry to a later file.
--
-- WHO CHANGES: no one using StockPilot. Nothing is refused. The Data API
-- answers every request as before, plus one response header.
--
-- DATA SAFETY: no row changes. The file writes catalog rows only (a function,
-- its grants and comment, one role setting).
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- No table lock, at any point (no lock prelude: nothing to lock). The
-- preflight reads catalogs only. CREATE FUNCTION checks the PL/pgSQL body by
-- parsing it, without opening a table (the body declares no %TYPE or
-- %ROWTYPE). ALTER ROLE ... SET writes one pg_db_role_setting row. The
-- function and grant statements lock only the new function and the roles it
-- is granted to. scripts/db-concurrency/0577_migration_lock_footprint.sh
-- checks each of these, including with ACCESS EXCLUSIVE held by another
-- session on every table the migration role can lock.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 (drift or a second run: nothing applied) or 55P03
-- (busy: nothing applied) or 42501 (the migration role may not change the
-- role's setting: nothing applied). Never 40001 or 40P01 (PostgREST retries
-- those forever).
--
-- ── ROLLBACK ───────────────────────────────────────────────────────────────
-- FIRST statement: alter role authenticator reset pgrst.db_pre_request;
-- notify pgrst, 'reload config'. The function may stay. The function is never
-- dropped while the setting names it: every request of every role would then
-- fail.
--
-- ── HOSTED PLATFORM ────────────────────────────────────────────────────────
-- Nothing here proves that the hosted platform lets the migration role set
-- this role setting. The first proof is the push itself (the preflight reads
-- the membership; the ALTER ROLE and the post-check are the test).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $prereq_pre$
declare
  v_bad   pg_catalog.text := '';
  v_n     pg_catalog.int4;
  v_auth  pg_catalog.oid := (select r.oid from pg_catalog.pg_roles r where r.rolname = 'authenticator');
  v_acl1  pg_catalog.text;
  v_acl2  pg_catalog.text;
  v_md51  pg_catalog.text;
  v_md52  pg_catalog.text;
  v_own1  pg_catalog.text;
  v_own2  pg_catalog.text;
begin
  if pg_catalog.to_regnamespace('gate') is null then
    v_bad := v_bad || ' schema gate missing;';
  else
    select pg_catalog.count(*)::pg_catalog.int4 into v_n
      from pg_catalog.pg_proc p where p.pronamespace = pg_catalog.to_regnamespace('gate');
    if v_n <> 2 then
      v_bad := v_bad || pg_catalog.format(' schema gate holds %s functions, not exactly 2;', v_n);
    end if;
    if pg_catalog.to_regprocedure('gate.aal2_pre_request()') is not null then
      v_bad := v_bad || ' gate.aal2_pre_request() already exists;';
    end if;

    select pg_catalog.md5(p.prosrc), coalesce(p.proacl::pg_catalog.text, ''), pg_catalog.pg_get_userbyid(p.proowner)
      into v_md51, v_acl1, v_own1
      from pg_catalog.pg_proc p where p.oid = pg_catalog.to_regprocedure('gate.session_meets_mfa()');
    if v_md51 is distinct from '85bf4ab1b6a710b1bb8a5595bb0ffff7' then
      v_bad := v_bad || pg_catalog.format(' gate.session_meets_mfa() body is %s, not the pinned one;', coalesce(v_md51, 'missing'));
    end if;
    if v_acl1 <> '{postgres=X/postgres,authenticated=X/postgres}' then
      v_bad := v_bad || pg_catalog.format(' gate.session_meets_mfa() ACL is %s;', v_acl1);
    end if;
    if v_own1 is distinct from current_user then
      v_bad := v_bad || pg_catalog.format(' gate.session_meets_mfa() is owned by %s, not the migration role (%s);', coalesce(v_own1, 'nobody'), current_user);
    end if;

    select pg_catalog.md5(p.prosrc), coalesce(p.proacl::pg_catalog.text, ''), pg_catalog.pg_get_userbyid(p.proowner)
      into v_md52, v_acl2, v_own2
      from pg_catalog.pg_proc p where p.oid = pg_catalog.to_regprocedure('gate.factor_read_state()');
    if v_md52 is distinct from '452c02e2416cd29e84551e5338a3dee4' then
      v_bad := v_bad || pg_catalog.format(' gate.factor_read_state() body is %s, not the pinned one;', coalesce(v_md52, 'missing'));
    end if;
    if v_acl2 <> '{postgres=X/postgres,anon=X/postgres}' then
      v_bad := v_bad || pg_catalog.format(' gate.factor_read_state() ACL is %s;', v_acl2);
    end if;
    if v_own2 is distinct from current_user then
      v_bad := v_bad || pg_catalog.format(' gate.factor_read_state() is owned by %s, not the migration role (%s);', coalesce(v_own2, 'nobody'), current_user);
    end if;
  end if;

  if v_auth is null then
    v_bad := v_bad || ' role authenticator missing;';
  else
    -- Any pgrst.* setting of the role, for the cluster (database 0) or for any database.
    select pg_catalog.count(*)::pg_catalog.int4 into v_n
      from pg_catalog.pg_db_role_setting s, pg_catalog.unnest(s.setconfig) c
     where s.setrole = v_auth and c like 'pgrst.%';
    if v_n <> 0 then
      v_bad := v_bad || pg_catalog.format(' role authenticator already carries %s pgrst.* setting(s);', v_n);
    end if;
  end if;

  if pg_catalog.to_regrole('supabase_privileged_role') is not null
     and not pg_catalog.pg_has_role(current_user, 'supabase_privileged_role', 'member') then
    v_bad := v_bad || pg_catalog.format(' the migration role (%s) is not a member of supabase_privileged_role;', current_user);
  end if;

  if v_bad <> '' then
    raise exception 'prereq_preflight:%', v_bad
      using errcode = '55000', hint = 'prereq_preflight';
  end if;
end
$prereq_pre$;

-- ═══ 1. The function ═══════════════════════════════════════════════════════
create function gate.aal2_pre_request()
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_stage  constant pg_catalog.text := 'report';
  v_method pg_catalog.text;
  v_path   pg_catalog.text;
  v_state  pg_catalog.text;
begin
  begin
    perform pg_catalog.set_config('response.headers', '[{"X-SP-Gate": "' || v_stage || '"}]', true);
    if auth.uid() is null then
      -- No account on the request. A signed-out request also says whether the factor table can be read.
      if current_user = 'anon' then
        v_state := gate.factor_read_state();
        if v_state <> 'ok' then
          perform pg_catalog.set_config('response.headers', '[{"X-SP-Gate": "' || v_stage || ';' || v_state || '"}]', true);
        end if;
        if nullif(pg_catalog.current_setting('request.headers', true), '')::pg_catalog.json ->> 'x-sp-gate-echo' is not null then
          raise log 'aal2_gate echo method=% path=%',
            pg_catalog.upper(coalesce(pg_catalog.current_setting('request.method', true), '')),
            '/' || pg_catalog.ltrim(coalesce(pg_catalog.current_setting('request.path', true), ''), '/');
        end if;
      end if;
      return;
    end if;
    -- Only the role authenticated reaches the helper (it is granted to no other role).
    if current_user <> 'authenticated' then
      return;
    end if;
    if gate.session_meets_mfa() then
      if coalesce(pg_catalog.current_setting('sp_gate.catalog_error', true), '') <> '' then
        perform pg_catalog.set_config('response.headers', '[{"X-SP-Gate": "' || v_stage || ';catalog"}]', true);
      end if;
      return;
    end if;
    -- The session owes its code.
    v_method := pg_catalog.upper(coalesce(pg_catalog.current_setting('request.method', true), ''));
    v_path   := '/' || pg_catalog.ltrim(coalesce(pg_catalog.current_setting('request.path', true), ''), '/');
    if v_path in ('/rpc/get_request_context', '/rpc/consume_mfa_recovery_code',
                  '/rpc/list_my_sessions', '/rpc/revoke_my_other_sessions') then
      return;
    end if;
    if v_method in ('GET', 'HEAD')
       and v_path in ('/user_profiles', '/organization_members', '/user_onboarding', '/user_appearance') then
      return;
    end if;
    if v_method = 'DELETE' and v_path = '/push_tokens' then
      return;
    end if;
    raise log 'aal2_gate would_refuse method=% path=% acct=%',
      v_method, v_path, pg_catalog.left(pg_catalog.md5(auth.uid()::pg_catalog.text), 8);
  exception
    when others then
      raise log 'aal2_gate report_error sqlstate=%', sqlstate;
  end;
end
$$;

revoke all on function gate.aal2_pre_request() from public, anon, authenticated, service_role;
grant execute on function gate.aal2_pre_request() to anon, authenticated, service_role;

comment on function gate.aal2_pre_request() is
  'The Data API pre-request function, stage report: sets the X-SP-Gate response header and logs what a later '
  'stage would refuse; refuses nothing and never raises. SECURITY INVOKER; EXECUTE for anon, authenticated and '
  'service_role.';

-- ═══ 2. The role setting ═══════════════════════════════════════════════════
alter role authenticator set pgrst.db_pre_request = 'gate.aal2_pre_request';
notify pgrst, 'reload config';

-- ═══ 3. Post-check ═════════════════════════════════════════════════════════
do $prereq_post$
declare
  v_bad pg_catalog.text := '';
  v_cfg pg_catalog.text[];
  v_oid pg_catalog.oid := pg_catalog.to_regprocedure('gate.aal2_pre_request()');
  v_sec pg_catalog.bool;
  v_ret pg_catalog.oid;
  v_pcf pg_catalog.text[];
  v_acl pg_catalog.text;
begin
  select s.setconfig into v_cfg
    from pg_catalog.pg_db_role_setting s
   where s.setrole = (select r.oid from pg_catalog.pg_roles r where r.rolname = 'authenticator') and s.setdatabase = 0;
  if v_cfg is null or not ('pgrst.db_pre_request=gate.aal2_pre_request' = any (v_cfg)) then
    v_bad := v_bad || ' the setting pgrst.db_pre_request does not read back as gate.aal2_pre_request;';
  end if;

  if v_oid is null then
    v_bad := v_bad || ' gate.aal2_pre_request() missing;';
  else
    select p.prosecdef, p.prorettype, p.proconfig, coalesce(p.proacl::pg_catalog.text, '')
      into v_sec, v_ret, v_pcf, v_acl
      from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_sec or v_ret <> 'pg_catalog.void'::pg_catalog.regtype
       or v_pcf is distinct from array['search_path=""'] then
      v_bad := v_bad || ' gate.aal2_pre_request() is not SECURITY INVOKER, void, search_path empty;';
    end if;
    -- The exact ACL below says which roles may call it (one entry each, no others).
    if v_acl <> '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}' then
      v_bad := v_bad || pg_catalog.format(' gate.aal2_pre_request() ACL is %s;', v_acl);
    end if;
  end if;

  if v_bad <> '' then
    raise exception 'prereq_postcheck:%', v_bad
      using errcode = '55000', hint = 'prereq_postcheck';
  end if;
end
$prereq_post$;

-- The 900 ms bound applies to this file only.
reset lock_timeout;
