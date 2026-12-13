-- 0614_data_api_request_gate_writes.sql
--
-- gate.aal2_pre_request(), the Data API's pre-request function, moves from
-- stage report to stage writes. A request that carries the account's own
-- token, whose session owes its authenticator code (the account has a verified
-- factor and the token is not at aal2), and whose path is not on the
-- allowlist, is refused with SQLSTATE 42501, hint aal2_required and the
-- message "Enter your authenticator code to continue." when its verb is
-- anything but GET or HEAD. That includes every POST function call. A GET or
-- HEAD from the same session is still only logged. No policy changes, no row
-- of any table changes.
--
-- NUMBER. The number may change at stacking. Nothing in the database carries
-- it (the function body and its comment do not name it); the preflight is the
-- block tagged $gw_pre$ and the post-check the block tagged $gw_post$, and the
-- pgTAP file finds the statements the CLI recorded by the migration's name
-- (data_api_request_gate_writes). Only file names and cross-references in
-- comments carry the number.
--
-- ── WHAT IT DOES ───────────────────────────────────────────────────────────
--   0. A catalog preflight stops with 55000 (hint gate_writes_preflight),
--      naming what differs, before anything changes, unless: gate.aal2_pre_request()
--      exists with the body (md5) of the report stage, PL/pgSQL, SECURITY
--      INVOKER, search_path empty, void, owned by the migration role, with the
--      ACL of exactly postgres, anon, authenticated and service_role; the two
--      helpers it calls exist (gate.session_meets_mfa(), gate.factor_read_state());
--      and the role authenticator carries pgrst.db_pre_request naming
--      gate.aal2_pre_request. A second run stops: the body is no longer the
--      report stage's.
--   1. CREATE OR REPLACE of gate.aal2_pre_request(), stage writes. What stays
--      as it was: PL/pgSQL, SECURITY INVOKER, search_path empty, no argument,
--      every name schema-qualified, anon and service_role (and a request with
--      no account) return before the helper is called, in separate nested
--      IFs, and the response header X-SP-Gate (now writes, or writes;<state>
--      for a signed-out request whose premise check says anything but ok, or
--      writes;catalog when the helper flagged a catalog error).
--      What changes: a session that owes its code, off the allowlist, with a
--      verb other than GET and HEAD, is refused. The allowlist is the report
--      stage's minus /rpc/revoke_my_other_sessions (0579's function asks for
--      the code itself): the functions get_request_context,
--      consume_mfa_recovery_code and list_my_sessions with any verb; GET and
--      HEAD on user_profiles, organization_members, user_onboarding and
--      user_appearance; DELETE on push_tokens. The echo log line is gone.
--   2. WHAT IS INSIDE THE CATCH-ALL AND WHAT RAISES. Every statement that
--      reads or decides (the header, auth.uid(), the helper, the request
--      settings, the allowlist, the log line) sits in one inner block with an
--      exception handler for every error: an unexpected error there writes
--      "aal2_gate report_error sqlstate=%" and RETURNS, so the request goes on
--      and a failing helper never refuses anyone. The inner block ends by
--      setting one flag, v_refuse, as its LAST statement. The refusal itself is
--      the one RAISE EXCEPTION in the function and stands OUTSIDE the inner
--      block, after it, so the catch-all cannot swallow it, and it is only
--      reached when the inner block ran to its end with the flag set.
--      Not caught by that handler (PL/pgSQL never catches them): query
--      cancel (57014: statement_timeout) and an operator shutdown; those fail
--      the request as they always did.
--   3. The grants, restated: EXECUTE revoked from public, anon, authenticated
--      and service_role, then granted to anon, authenticated and service_role
--      (all three, or every request of the missing role fails). The comment
--      names the stage.
--   4. A post-check reads the function back (new body md5, attributes, ACL,
--      the role setting) and stops with 55000 (hint gate_writes_postcheck).
--   5. reset lock_timeout, so the bound does not carry to a later file.
--
-- WHO IS REFUSED: a request that carries the account's own token for an
-- account with a verified authenticator factor, at a level below aal2 (or
-- with no aal claim), on a path off the allowlist, with a verb other than
-- GET and HEAD. Not refused: anon; the service role (with or without an
-- account on the token); an account with no verified factor; a session at
-- aal2; reads (still logged); sign-in, token refresh and sign-out (they go to
-- the Auth server, not to the Data API).
--
-- DATA SAFETY: no row changes. The file writes catalog rows only.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- No table lock, at any point (no lock prelude: nothing to lock). The
-- preflight and the post-check read catalogs only. CREATE OR REPLACE FUNCTION
-- checks the PL/pgSQL body by parsing it, without opening a table (the body
-- declares no %TYPE or %ROWTYPE); it locks the one function row it replaces.
-- lock_timeout 900ms bounds anything unforeseen: the file then ends with 55P03
-- and nothing applied.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 (drift or a second run: nothing applied) or 55P03
-- (busy: nothing applied). Never 40001 or 40P01 (PostgREST retries those
-- forever).
--
-- ── ROLLBACK ───────────────────────────────────────────────────────────────
-- Restore the report stage's body exactly (the prepared revert holds it) and
-- its grants; or, to switch the whole function off, FIRST
-- alter role authenticator reset pgrst.db_pre_request; notify pgrst, 'reload config'.
-- The function is never dropped while the setting names it.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $gw_pre$
declare
  v_bad  pg_catalog.text := '';
  v_oid  pg_catalog.oid := pg_catalog.to_regprocedure('gate.aal2_pre_request()');
  v_md5  pg_catalog.text;
  v_acl  pg_catalog.text;
  v_own  pg_catalog.text;
  v_sec  pg_catalog.bool;
  v_ret  pg_catalog.oid;
  v_pcf  pg_catalog.text[];
  v_lang pg_catalog.text;
  v_cfg  pg_catalog.text[];
begin
  if v_oid is null then
    v_bad := v_bad || ' gate.aal2_pre_request() missing;';
  else
    select pg_catalog.md5(p.prosrc), coalesce(p.proacl::pg_catalog.text, ''), pg_catalog.pg_get_userbyid(p.proowner),
           p.prosecdef, p.prorettype, p.proconfig, l.lanname::pg_catalog.text
      into v_md5, v_acl, v_own, v_sec, v_ret, v_pcf, v_lang
      from pg_catalog.pg_proc p join pg_catalog.pg_language l on l.oid = p.prolang
     where p.oid = v_oid;
    if v_md5 is distinct from 'a1d7fe849651dcff2b1202a8ef49c341' then
      v_bad := v_bad || pg_catalog.format(' gate.aal2_pre_request() body is %s, not the pinned report stage;', v_md5);
    end if;
    if v_acl <> '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}' then
      v_bad := v_bad || pg_catalog.format(' gate.aal2_pre_request() ACL is %s;', v_acl);
    end if;
    if v_own is distinct from current_user then
      v_bad := v_bad || pg_catalog.format(' gate.aal2_pre_request() is owned by %s, not the migration role (%s);', v_own, current_user);
    end if;
    if v_sec or v_ret <> 'pg_catalog.void'::pg_catalog.regtype or v_lang <> 'plpgsql'
       or v_pcf is distinct from array['search_path=""'] then
      v_bad := v_bad || ' gate.aal2_pre_request() is not PL/pgSQL, SECURITY INVOKER, void, search_path empty;';
    end if;
  end if;

  if pg_catalog.to_regprocedure('gate.session_meets_mfa()') is null then
    v_bad := v_bad || ' gate.session_meets_mfa() missing;';
  end if;
  if pg_catalog.to_regprocedure('gate.factor_read_state()') is null then
    v_bad := v_bad || ' gate.factor_read_state() missing;';
  end if;

  select s.setconfig into v_cfg
    from pg_catalog.pg_db_role_setting s
   where s.setrole = (select r.oid from pg_catalog.pg_roles r where r.rolname = 'authenticator') and s.setdatabase = 0;
  if v_cfg is null or not ('pgrst.db_pre_request=gate.aal2_pre_request' = any (v_cfg)) then
    v_bad := v_bad || ' the role authenticator does not carry pgrst.db_pre_request = gate.aal2_pre_request;';
  end if;

  if v_bad <> '' then
    raise exception 'gate_writes_preflight:%', v_bad
      using errcode = '55000', hint = 'gate_writes_preflight';
  end if;
end
$gw_pre$;

-- ═══ 1. The function, stage writes ═════════════════════════════════════════
create or replace function gate.aal2_pre_request()
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_stage  constant pg_catalog.text := 'writes';
  v_method pg_catalog.text;
  v_path   pg_catalog.text;
  v_state  pg_catalog.text;
  v_refuse pg_catalog.bool := false;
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
    if v_path in ('/rpc/get_request_context', '/rpc/consume_mfa_recovery_code', '/rpc/list_my_sessions') then
      return;
    end if;
    if v_method in ('GET', 'HEAD')
       and v_path in ('/user_profiles', '/organization_members', '/user_onboarding', '/user_appearance') then
      return;
    end if;
    if v_method = 'DELETE' and v_path = '/push_tokens' then
      return;
    end if;
    if v_method in ('GET', 'HEAD') then
      -- Reads are logged in this stage, not refused.
      raise log 'aal2_gate would_refuse method=% path=% acct=%',
        v_method, v_path, pg_catalog.left(pg_catalog.md5(auth.uid()::pg_catalog.text), 8);
      return;
    end if;
    v_refuse := true;
  exception
    when others then
      raise log 'aal2_gate report_error sqlstate=%', sqlstate;
      return;
  end;
  -- Outside the catch-all: reached only when the inner block ended with the flag set.
  if v_refuse then
    raise exception 'Enter your authenticator code to continue.'
      using errcode = '42501', hint = 'aal2_required';
  end if;
end
$$;

revoke all on function gate.aal2_pre_request() from public, anon, authenticated, service_role;
grant execute on function gate.aal2_pre_request() to anon, authenticated, service_role;

comment on function gate.aal2_pre_request() is
  'The Data API pre-request function, stage writes: sets the X-SP-Gate response header, refuses a session that owes '
  'its authenticator code on a path off the allowlist for every verb but GET and HEAD (42501, hint aal2_required), '
  'logs what a later stage would refuse for GET and HEAD, and lets a request through when it fails inside. '
  'SECURITY INVOKER; EXECUTE for anon, authenticated and service_role.';

-- ═══ 2. Post-check ═════════════════════════════════════════════════════════
do $gw_post$
declare
  v_bad pg_catalog.text := '';
  v_oid pg_catalog.oid := pg_catalog.to_regprocedure('gate.aal2_pre_request()');
  v_md5 pg_catalog.text;
  v_sec pg_catalog.bool;
  v_ret pg_catalog.oid;
  v_pcf pg_catalog.text[];
  v_acl pg_catalog.text;
  v_cfg pg_catalog.text[];
begin
  if v_oid is null then
    v_bad := v_bad || ' gate.aal2_pre_request() missing;';
  else
    select pg_catalog.md5(p.prosrc), p.prosecdef, p.prorettype, p.proconfig, coalesce(p.proacl::pg_catalog.text, '')
      into v_md5, v_sec, v_ret, v_pcf, v_acl
      from pg_catalog.pg_proc p where p.oid = v_oid;
    if v_md5 is distinct from 'e9e6472e759a0e5ae0d3c6d74571088d' then
      v_bad := v_bad || pg_catalog.format(' gate.aal2_pre_request() body is %s, not the writes stage;', v_md5);
    end if;
    if v_sec or v_ret <> 'pg_catalog.void'::pg_catalog.regtype
       or v_pcf is distinct from array['search_path=""'] then
      v_bad := v_bad || ' gate.aal2_pre_request() is not SECURITY INVOKER, void, search_path empty;';
    end if;
    if v_acl <> '{postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}' then
      v_bad := v_bad || pg_catalog.format(' gate.aal2_pre_request() ACL is %s;', v_acl);
    end if;
  end if;

  select s.setconfig into v_cfg
    from pg_catalog.pg_db_role_setting s
   where s.setrole = (select r.oid from pg_catalog.pg_roles r where r.rolname = 'authenticator') and s.setdatabase = 0;
  if v_cfg is null or not ('pgrst.db_pre_request=gate.aal2_pre_request' = any (v_cfg)) then
    v_bad := v_bad || ' the setting pgrst.db_pre_request does not read back as gate.aal2_pre_request;';
  end if;

  if v_bad <> '' then
    raise exception 'gate_writes_postcheck:%', v_bad
      using errcode = '55000', hint = 'gate_writes_postcheck';
  end if;
end
$gw_post$;

-- The 900 ms bound applies to this file only.
reset lock_timeout;
