-- 0579_session_functions_need_the_authenticator_code.sql
--
-- public.revoke_my_other_sessions(uuid) and public.revoke_my_session(uuid)
-- end sessions of the signed-in account. Each now starts with one check:
-- a session that has not met its account's sign-in factors (gate.session_meets_mfa()
-- answers false) is refused with SQLSTATE 42501, hint aal2_required and the
-- message "Enter your authenticator code to continue." Nothing else in either
-- function changes. public.list_my_sessions() is not touched and stays callable.
--
-- NUMBER. The number may change at stacking. Nothing in the database carries
-- it (no function body, no comment): the preflight is the block tagged
-- $sess_pre$, the post-check the block tagged $sess_post$, and the pgTAP file
-- finds the statements the CLI recorded by the migration's name
-- (session_functions_need_the_authenticator_code). Only file names and
-- cross-references in comments carry the number.
--
-- ── WHAT IT DOES ───────────────────────────────────────────────────────────
--   0. A catalog preflight stops with 55000 (hint session_functions_preflight),
--      naming what differs, before anything changes, unless: each of the two
--      functions exists once in public (no overload), with the body md5
--      pinned below (the latest definition), PL/pgSQL, SECURITY DEFINER,
--      volatile, search_path = auth, public, no function comment, an owner
--      the migration role is a member of, and the ACL of exactly EXECUTE for
--      postgres, authenticated and service_role; the helper
--      gate.session_meets_mfa() exists returning boolean, SECURITY DEFINER,
--      with EXECUTE for authenticated; public.list_my_sessions() exists. A
--      second run stops: the pinned bodies are gone.
--   1. CREATE OR REPLACE of both functions: the same text as the latest
--      definition with one statement added first. Language, volatility,
--      security mode, search_path, owner, argument names and the result type
--      are as they were.
--   2. The grants, restated: EXECUTE revoked from public, anon, authenticated
--      and service_role, then granted to authenticated and service_role (the
--      ACL the functions have: postgres, authenticated, service_role).
--   3. A post-check reads both functions back: the new body md5, the same
--      attributes and ACL, and that the first statement of each body is the
--      check. It stops with 55000 (hint session_functions_postcheck) and
--      nothing is kept otherwise.
--   4. reset lock_timeout, so the bound does not carry to a later file.
--
-- WHO IS REFUSED: a session whose account has a verified authenticator and
-- whose token has not reached aal2. An account with no verified factor, a
-- session at aal2, and a request with no account on it (the service role) are
-- answered by the function's own body. The helper's rule decides all of them
-- (gate.session_meets_mfa()).
--
-- DATA SAFETY: no row changes. The file writes catalog rows only.
--
-- ── LOCKS ──────────────────────────────────────────────────────────────────
-- No table lock, at any point. The preflight and the post-check read catalogs
-- only. CREATE OR REPLACE FUNCTION checks a PL/pgSQL body by parsing it,
-- without opening a table (neither body declares %TYPE or %ROWTYPE); it locks
-- the two function rows it replaces, which only the file's own session writes.
-- REVOKE and GRANT write the same two function rows. lock_timeout 900ms bounds
-- anything unforeseen: the file then ends with 55P03 and nothing applied.
-- scripts/db-concurrency/0579_migration_lock_footprint.sh checks each of these.
--
-- ── ERRORS ─────────────────────────────────────────────────────────────────
-- The push raises 55000 (drift or a second run: nothing applied) or 55P03
-- (busy: nothing applied). Never 40001 or 40P01 (PostgREST retries those
-- forever, 0367). The refusal a caller sees is 42501 (hint aal2_required).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $sess_pre$
declare
  v_bad    pg_catalog.text := '';
  v_fn     pg_catalog.regprocedure;
  v_row    pg_catalog.pg_proc%rowtype;
  v_acl    pg_catalog.text;
  v_pinned_acl pg_catalog.text := 'authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres';
  v_name   pg_catalog.text;
  v_md5    pg_catalog.text;
  v_n      pg_catalog.int8;
begin
  for v_name, v_md5 in
    select * from (values
      ('public.revoke_my_other_sessions(uuid)', 'a93e355f0600edccd69afaaee192a3aa'),
      ('public.revoke_my_session(uuid)',        'd739d5b12b3e70eab13678de02fe534c')
    ) t(n, m)
  loop
    v_fn := pg_catalog.to_regprocedure(v_name);
    if v_fn is null then
      v_bad := v_bad || pg_catalog.format(' %s missing;', v_name);
      continue;
    end if;
    select * into v_row from pg_catalog.pg_proc p where p.oid = v_fn;
    select pg_catalog.count(*) into v_n from pg_catalog.pg_proc p
     where p.pronamespace = 'public'::pg_catalog.regnamespace and p.proname = v_row.proname;
    if v_n <> 1 then
      v_bad := v_bad || pg_catalog.format(' %s has %s overloads in public;', v_row.proname, v_n);
    end if;
    if pg_catalog.md5(v_row.prosrc) <> v_md5 then
      v_bad := v_bad || pg_catalog.format(' %s body is not the pinned one (md5 %s, expected %s);',
                                          v_row.proname, pg_catalog.md5(v_row.prosrc), v_md5);
    end if;
    if v_row.prolang <> (select l.oid from pg_catalog.pg_language l where l.lanname = 'plpgsql') then
      v_bad := v_bad || pg_catalog.format(' %s is not plpgsql;', v_row.proname);
    end if;
    if not v_row.prosecdef or v_row.provolatile <> 'v' then
      v_bad := v_bad || pg_catalog.format(' %s is not SECURITY DEFINER and volatile;', v_row.proname);
    end if;
    if v_row.proconfig is distinct from array['search_path=auth, public']::pg_catalog.text[] then
      v_bad := v_bad || pg_catalog.format(' %s settings are not search_path=auth, public;', v_row.proname);
    end if;
    if v_row.prorettype <> 'pg_catalog.int4'::pg_catalog.regtype then
      v_bad := v_bad || pg_catalog.format(' %s does not return integer;', v_row.proname);
    end if;
    if pg_catalog.obj_description(v_fn, 'pg_proc') is not null then
      v_bad := v_bad || pg_catalog.format(' %s carries a comment;', v_row.proname);
    end if;
    if not pg_catalog.pg_has_role(current_user, v_row.proowner, 'MEMBER') then
      v_bad := v_bad || pg_catalog.format(' the migration role (%s) is not a member of the owner of %s;',
                                          current_user, v_row.proname);
    end if;
    select coalesce(pg_catalog.string_agg(i::pg_catalog.text, ',' order by i::pg_catalog.text), '')
      into v_acl
      from pg_catalog.unnest(v_row.proacl) i;
    if v_acl <> v_pinned_acl then
      v_bad := v_bad || pg_catalog.format(' %s ACL is not the pinned one (%s);', v_row.proname, v_acl);
    end if;
  end loop;

  v_fn := pg_catalog.to_regprocedure('gate.session_meets_mfa()');
  if v_fn is null then
    v_bad := v_bad || ' gate.session_meets_mfa() missing;';
  else
    select * into v_row from pg_catalog.pg_proc p where p.oid = v_fn;
    if v_row.prorettype <> 'pg_catalog.bool'::pg_catalog.regtype or not v_row.prosecdef then
      v_bad := v_bad || ' gate.session_meets_mfa() is not a SECURITY DEFINER function returning boolean;';
    end if;
    if not exists (select 1 from pg_catalog.unnest(v_row.proacl) i where i::pg_catalog.text like 'authenticated=%') then
      v_bad := v_bad || ' authenticated cannot call gate.session_meets_mfa();';
    end if;
  end if;

  if pg_catalog.to_regprocedure('public.list_my_sessions()') is null then
    v_bad := v_bad || ' public.list_my_sessions() missing;';
  end if;

  if v_bad <> '' then
    raise exception 'session_functions_preflight:%', v_bad
      using errcode = '55000', hint = 'session_functions_preflight';
  end if;
end
$sess_pre$;

-- ═══ 1. The two functions ══════════════════════════════════════════════════
create or replace function public.revoke_my_other_sessions(p_keep_session_id uuid)
returns integer
language plpgsql
security definer
set search_path = auth, public
as $$
declare
  n integer;
begin
  if not gate.session_meets_mfa() then raise exception 'Enter your authenticator code to continue.' using errcode = '42501', hint = 'aal2_required'; end if;
  delete from auth.sessions
   where user_id = auth.uid()
     and id is distinct from p_keep_session_id;
  get diagnostics n = row_count;
  return n;
end;
$$;

create or replace function public.revoke_my_session(p_session_id uuid)
returns integer
language plpgsql
security definer
set search_path = auth, public
as $$
declare
  n integer;
begin
  if not gate.session_meets_mfa() then raise exception 'Enter your authenticator code to continue.' using errcode = '42501', hint = 'aal2_required'; end if;
  delete from auth.sessions
   where id = p_session_id and user_id = auth.uid();
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ═══ 2. The grants, restated ═══════════════════════════════════════════════
revoke all on function public.revoke_my_other_sessions(uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_my_other_sessions(uuid) to authenticated, service_role;
revoke all on function public.revoke_my_session(uuid) from public, anon, authenticated, service_role;
grant execute on function public.revoke_my_session(uuid) to authenticated, service_role;

-- ═══ 3. Post-check ═════════════════════════════════════════════════════════
do $sess_post$
declare
  v_bad  pg_catalog.text := '';
  v_row  pg_catalog.pg_proc%rowtype;
  v_acl  pg_catalog.text;
  v_pinned_acl pg_catalog.text := 'authenticated=X/postgres,postgres=X/postgres,service_role=X/postgres';
  v_name pg_catalog.text;
  v_md5  pg_catalog.text;
begin
  for v_name, v_md5 in
    select * from (values
      ('public.revoke_my_other_sessions(uuid)', 'b691807b8e6a171604b7002d4b363b33'),
      ('public.revoke_my_session(uuid)',        '5b1385a66a2724a28382508943c3d62b')
    ) t(n, m)
  loop
    select * into v_row from pg_catalog.pg_proc p where p.oid = pg_catalog.to_regprocedure(v_name);
    if not found then
      v_bad := v_bad || pg_catalog.format(' %s missing;', v_name);
      continue;
    end if;
    if pg_catalog.md5(v_row.prosrc) <> v_md5 then
      v_bad := v_bad || pg_catalog.format(' %s body md5 is %s, expected %s;', v_row.proname, pg_catalog.md5(v_row.prosrc), v_md5);
    end if;
    if pg_catalog.strpos(v_row.prosrc, 'begin' || pg_catalog.chr(10) || '  if not gate.session_meets_mfa() then raise exception ') = 0 then
      v_bad := v_bad || pg_catalog.format(' %s does not start with the check;', v_row.proname);
    end if;
    if v_row.prolang <> (select l.oid from pg_catalog.pg_language l where l.lanname = 'plpgsql')
       or not v_row.prosecdef or v_row.provolatile <> 'v'
       or v_row.proconfig is distinct from array['search_path=auth, public']::pg_catalog.text[]
       or v_row.prorettype <> 'pg_catalog.int4'::pg_catalog.regtype
       or pg_catalog.obj_description(v_row.oid, 'pg_proc') is not null then
      v_bad := v_bad || pg_catalog.format(' %s attributes differ from the pinned ones;', v_row.proname);
    end if;
    select coalesce(pg_catalog.string_agg(i::pg_catalog.text, ',' order by i::pg_catalog.text), '')
      into v_acl
      from pg_catalog.unnest(v_row.proacl) i;
    if v_acl <> v_pinned_acl then
      v_bad := v_bad || pg_catalog.format(' %s ACL differs (%s);', v_row.proname, v_acl);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 'session_functions_postcheck:%', v_bad
      using errcode = '55000', hint = 'session_functions_postcheck';
  end if;
end
$sess_post$;

-- The 900 ms bound applies to this file only.
reset lock_timeout;
