-- 0587_stored_files_need_the_authenticator_code.sql
--
-- One RESTRICTIVE row level security rule on storage.objects, for every
-- command. A request on the table is accepted by it only when the session it
-- carries has met its account's sign-in factors (gate.session_meets_mfa(),
-- 0571: the session is at the second level, or its account has no verified
-- factor). There is no exception: no stored file is listed, read, uploaded,
-- changed or removed by a session that still owes its authenticator code.
-- The table's existing rules, grants, triggers and rows are not touched.
-- Realtime and the other storage tables have no rule from this file. One table.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   aal2_gate  RESTRICTIVE FOR ALL TO authenticated
--     USING ((select gate.session_meets_mfa()))
--     WITH CHECK ((select gate.session_meets_mfa()))
--
-- A restrictive rule grants nothing: it only narrows what the table's other
-- rules (one set per private bucket, all for authenticated) accept. For a
-- session that owes its code: a listing finds no object, a read or a download
-- through the member's own token finds none, a signed address made with the
-- member's token is refused (the storage service checks the object under the
-- caller's rules first), an upload, an overwrite and a removal are refused.
-- What it does not touch:
--   * the two public buckets (org-logos, user-avatars) served at their public
--     address: that route runs no row level security at all and needs no
--     session;
--   * a signed address that already exists (it carries its own token and the
--     service reads the object for it), and addresses made by the server's own
--     service client (the service role is not subject to row level security);
--   * a session at the second level, an account with no verified factor, an
--     account with only an unverified factor, anon and the service role, which
--     pass the rule unchanged.
-- Nothing is written to storage.objects by this file, and no object changes.
--
-- ── WHAT A DEPLOYER MUST NOT DO AFTERWARDS ────────────────────────────────
-- Never drop the rule alone, never give it an exception, and never create a
-- permissive rule for anon or public on this table without reading it: the
-- rule is for authenticated only. A migration that changes a rule on
-- storage.objects goes through supautils.policy_grants and puts its rule
-- statements last (storage-policy-order guard). The prepared revert drops the
-- rule (the same lock prelude first).
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- Decided here: none is changed. The file holds no GRANT, no REVOKE and no
-- ALTER DEFAULT PRIVILEGES. Execution of gate.session_meets_mfa() by
-- authenticated, and USAGE on schema gate, are the grants of 0571 that the
-- rule relies on; the preflight and the post-check read them (a storage
-- request of any signed-in session would otherwise fail).
--
-- ── EXISTING ROWS ─────────────────────────────────────────────────────────
-- Not read, written or removed.
--
-- ── STATEMENTS, IN ORDER ──────────────────────────────────────────────────
--   0. set lock_timeout = 900ms.
--   1. Preflight (55000, hint stored_files_gate_preflight): storage.objects is
--      a table with row level security on and not forced, owned by
--      supabase_storage_admin; it carries no rule named aal2_gate and no
--      restrictive rule (so a second run stops here), and every rule it
--      carries is for authenticated alone (the new rule covers exactly those
--      sessions; a rule for anon or public would be outside it); the bucket
--      the post-check is called from exists; the helper and the readiness
--      check are the bodies 0571 created (md5) and authenticated may call the
--      helper and use schema gate; and gate.factor_read_state() answers 'ok'.
--      That call runs in its own block, in a subtransaction it always undoes,
--      before the prelude. The rules the table carries are read once, as the
--      catalog deparses them, and their md5 is kept in a transaction setting
--      for the post-check.
--   2. The lock prelude (LOCKS below).
--   3. The post-check, defined as a function of the session's temporary
--      schema (no table lock), and called by the file's last statement but one.
--   4. LAST (storage-policy-order guard allows only rule statements, bucket
--      statements and RESET after the first storage rule statement): the rule,
--      then the post-check called by an UPDATE of storage.buckets that matches
--      no row to write (55000, hint stored_files_gate_postcheck): the rules of
--      the table are exactly the ones it had plus this one, as the catalog
--      deparses them; row level security and the helper's grants are as
--      before; gate.factor_read_state() answers 'ok' again.
--   5. reset lock_timeout.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE POLICY on storage.objects goes through supautils.policy_grants (the
-- table belongs to supabase_storage_admin) and takes ACCESS EXCLUSIVE on it,
-- and the running role also takes ACCESS EXCLUSIVE on every table the setting
-- lists for it (auth, storage and realtime tables: auth.users, auth.sessions
-- and auth.mfa_factors among them). storage.objects is read by every
-- attachment render and upload, so the prelude takes every lock first,
-- NOWAIT, up to 40 tries 50 to 150 ms apart, each try in a subtransaction
-- that is undone when a table is busy, so nothing is held between tries.
-- After the 40th busy try the 55P03 is raised as it is and nothing is
-- applied. The preflight reads catalogs only, in blocks it always undoes; the
-- one table read, gate.factor_read_state() (a read of auth.mfa_factors, an
-- ACCESS SHARE lock), runs BEFORE the prelude inside a subtransaction that is
-- undone, which releases that lock. The post-check's readiness call runs
-- after the prelude, when this transaction already holds auth.mfa_factors.
-- No statement after the prelude takes a new table lock (storage.buckets is
-- among the tables the setting lists). Proof:
-- scripts/db-concurrency/0587_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint stored_files_gate_preflight: drift, or a second run; nothing
--   applied.
-- 55000 hint stored_files_gate_postcheck: the file did not leave the intended
--   state; nothing applied.
-- 55P03: a table stayed busy (or the 900 ms cap); run it again.
-- Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0571 (the helper) and every lower number.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Plain statements only (no dynamic SQL beside a catalog read).
do $pre_stored_files_gate_a$
declare
  v_bad   text := '';
  v_found text;
  v_n     integer;
  v_bucket boolean;
  r       record;
begin
  -- The table: present, a plain table, row level security on and not forced, owned by the storage admin.
  select c.relkind, c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner) as owner
    into r
    from pg_class c
   where c.oid = to_regclass('storage.objects');
  if not found then
    v_bad := v_bad || ' storage.objects missing;';
  elsif r.relkind <> 'r' or not r.relrowsecurity or r.relforcerowsecurity or r.owner <> 'supabase_storage_admin' then
    v_bad := v_bad || format(' storage.objects drifted (kind %s, rls %s, forced %s, owner %s);',
                    r.relkind, r.relrowsecurity, r.relforcerowsecurity, r.owner);
  end if;

  -- A rule of the new kind exists already (a second run, or another file).
  select count(*) into v_n
    from pg_policy pol
   where pol.polrelid = to_regclass('storage.objects')
     and (pol.polname like 'aal2\_gate%' or not pol.polpermissive);
  if v_n <> 0 then
    v_bad := v_bad || format(' storage.objects has %s session rule(s) already;', v_n);
  end if;

  -- Every rule the table carries is for authenticated alone: the new rule is
  -- for that role, so a rule for anon or public would sit outside it.
  select count(*) into v_n
    from pg_policy pol
   where pol.polrelid = to_regclass('storage.objects')
     and pol.polroles <> array['authenticated'::regrole::oid];
  if v_n <> 0 then
    v_bad := v_bad || format(' storage.objects(policies) drifted (%s rule(s) not for authenticated alone);', v_n);
  end if;

  -- The rules the table carries, as the catalog deparses them, deparsed in a
  -- block that is always undone, with search_path pinned inside it. The
  -- variable keeps its value when the block is undone; its md5 is kept for the
  -- post-check.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('storage.objects');
    -- The bucket the post-check is called from exists (the call matches its row).
    -- Read here, in the undone block, so no lock on storage.buckets outlives it.
    select exists (select 1 from storage.buckets b where b.id = 'user-avatars') into v_bucket;
    raise exception using errcode = 'XX587', message = 'undo';
  exception when sqlstate 'XX587' then
    null;
  end;
  if v_found is null then
    v_bad := v_bad || ' storage.objects carries no rule at all;';
  end if;
  perform set_config('sp.stored_files_gate_before', coalesce(md5(v_found), 'none'), true);

  if not v_bucket then
    v_bad := v_bad || ' bucket user-avatars missing;';
  end if;

  -- The helper and the readiness check, as 0571 created them (md5(prosrc), two halves each).
  select md5(p.prosrc) as got, p.prosecdef, p.provolatile::text as vol,
         pg_get_userbyid(p.proowner) as owner, coalesce(array_to_string(p.proconfig, ','), '-') as cfg
    into r
    from pg_proc p
   where p.oid = to_regprocedure('gate.session_meets_mfa()');
  if not found then
    v_bad := v_bad || ' gate.session_meets_mfa() missing;';
  elsif r.got <> ('85bf4ab1b6a710b1' || 'bb8a5595bb0ffff7') or not r.prosecdef or r.vol <> 's'
        or r.owner <> 'postgres' or r.cfg <> 'search_path=""' then
    v_bad := v_bad || format(' gate.session_meets_mfa() drifted (md5 %s, definer %s, volatility %s, owner %s, config %s);',
                    r.got, r.prosecdef, r.vol, r.owner, r.cfg);
  end if;
  select md5(p.prosrc) as got, p.prosecdef, p.provolatile::text as vol,
         pg_get_userbyid(p.proowner) as owner, coalesce(array_to_string(p.proconfig, ','), '-') as cfg
    into r
    from pg_proc p
   where p.oid = to_regprocedure('gate.factor_read_state()');
  if not found then
    v_bad := v_bad || ' gate.factor_read_state() missing;';
  elsif r.got <> ('452c02e2416cd29e' || '84551e5338a3dee4') or not r.prosecdef or r.vol <> 's'
        or r.owner <> 'postgres' or r.cfg <> 'search_path=""' then
    v_bad := v_bad || format(' gate.factor_read_state() drifted (md5 %s, definer %s, volatility %s, owner %s, config %s);',
                    r.got, r.prosecdef, r.vol, r.owner, r.cfg);
  end if;

  if v_bad <> '' then
    raise exception 'stored_files_gate_preflight:%', v_bad using errcode = '55000', hint = 'stored_files_gate_preflight';
  end if;
end
$pre_stored_files_gate_a$;

-- The privileges the rule relies on, in a block of its own that reads no catalog table.
do $pre_stored_files_gate_b$
declare
  v_bad text := '';
begin
  -- Lock-out guards: the rule calls the helper as the caller, so the caller's
  -- role must be able to.
  if to_regprocedure('gate.session_meets_mfa()') is not null
     and not has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute') then
    v_bad := v_bad || ' authenticated may not execute gate.session_meets_mfa();';
  end if;
  if to_regnamespace('gate') is not null
     and not has_schema_privilege('authenticated', 'gate', 'usage') then
    v_bad := v_bad || ' authenticated holds no USAGE on schema gate;';
  end if;

  if v_bad <> '' then
    raise exception 'stored_files_gate_preflight:%', v_bad using errcode = '55000', hint = 'stored_files_gate_preflight';
  end if;
end
$pre_stored_files_gate_b$;

-- The helper can read the factor table: gate.factor_read_state() answers 'ok'.
-- Run in a subtransaction that is always undone (releasing its read lock); the
-- variable keeps its value. A busy table (55P03) is raised as it is.
do $pre_stored_files_gate_c$
declare
  v_state text;
begin
  begin
    v_state := gate.factor_read_state();
    raise exception using errcode = 'XX587', message = 'undo';
  exception
    when sqlstate 'XX587' then
      null;
    when lock_not_available then
      raise;
    when others then
      v_state := 'error ' || sqlstate;
  end;
  if v_state is distinct from 'ok' then
    raise exception 'stored_files_gate_preflight: gate.factor_read_state() answered %', coalesce(v_state, 'null')
      using errcode = '55000', hint = 'stored_files_gate_preflight';
  end if;
end
$pre_stored_files_gate_c$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * storage.objects: ACCESS EXCLUSIVE (the rule);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
do $lock_stored_files_gate$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only storage.objects
        in access exclusive mode nowait;
      if v_grants is not null then
        for v_name in
          select jsonb_array_elements_text(coalesce(v_grants::jsonb -> current_user::text, '[]'::jsonb))
        loop
          v_rel := to_regclass(v_name);
          if v_rel is not null then
            execute format('lock table only %s in access exclusive mode nowait', v_rel);
          end if;
        end loop;
      end if;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $lock_stored_files_gate$;

-- ═══ 2. The post-check, defined here and called by step 3 ═══════════════════
-- The storage-policy-order guard allows nothing but rule statements, bucket
-- statements and RESET after the first storage.objects rule statement, so the
-- post-check is a function in the session's temporary schema (no table lock),
-- defined before the rule and called by the last statement but one. Three
-- functions, one per kind of read, and one that calls them.
create function pg_temp.post_stored_files_gate_a()
returns text
language plpgsql
as $post_stored_files_gate_a$
declare
  v_bad   text := '';
  v_found text;
  v_rule  text;
  v_rest  text;
begin
  -- The rules of the table, deparsed as in the preflight, in a block that is always undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_rest
      from pg_policy pol
     where pol.polrelid = to_regclass('storage.objects')
       and pol.polname <> 'aal2_gate';
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_rule
      from pg_policy pol
     where pol.polrelid = to_regclass('storage.objects')
       and pol.polname = 'aal2_gate';
    raise exception using errcode = 'XX587', message = 'undo';
  exception when sqlstate 'XX587' then
    null;
  end;
  -- The new rule exactly, and every rule the table had, unchanged.
  if v_rule is distinct from 'aal2_gate|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)' then
    v_bad := v_bad || format(' storage.objects(aal2_gate) drifted (found md5 %s);', coalesce(md5(v_rule), 'none'));
  end if;
  v_found := current_setting('sp.stored_files_gate_before', true);
  if md5(v_rest) is distinct from v_found then
    v_bad := v_bad || format(' storage.objects(policies) drifted (found md5 %s);', coalesce(md5(v_rest), 'none'));
  end if;
  if not exists (select 1 from pg_class c
                  where c.oid = to_regclass('storage.objects')
                    and c.relrowsecurity and not c.relforcerowsecurity) then
    v_bad := v_bad || ' storage.objects(rls) drifted;';
  end if;
  return v_bad;
end
$post_stored_files_gate_a$;

create function pg_temp.post_stored_files_gate_b()
returns text
language plpgsql
as $post_stored_files_gate_b$
begin
  if not has_function_privilege('authenticated', 'gate.session_meets_mfa()', 'execute')
     or not has_schema_privilege('authenticated', 'gate', 'usage') then
    return ' the helper is not callable by authenticated;';
  end if;
  return '';
end
$post_stored_files_gate_b$;

create function pg_temp.post_stored_files_gate_c()
returns text
language plpgsql
as $post_stored_files_gate_c$
declare
  v_state text;
begin
  begin
    v_state := gate.factor_read_state();
    raise exception using errcode = 'XX587', message = 'undo';
  exception
    when sqlstate 'XX587' then
      null;
    when lock_not_available then
      raise;
    when others then
      v_state := 'error ' || sqlstate;
  end;
  if v_state is distinct from 'ok' then
    return format(' gate.factor_read_state() answered %s;', coalesce(v_state, 'null'));
  end if;
  return '';
end
$post_stored_files_gate_c$;

create function pg_temp.post_stored_files_gate()
returns boolean
language plpgsql
as $post_stored_files_gate$
declare
  v_bad text;
begin
  v_bad := pg_temp.post_stored_files_gate_a() || pg_temp.post_stored_files_gate_b() || pg_temp.post_stored_files_gate_c();
  if v_bad <> '' then
    raise exception 'stored_files_gate_postcheck:%', v_bad using errcode = '55000', hint = 'stored_files_gate_postcheck';
  end if;
  return false;
end
$post_stored_files_gate$;

-- ═══ 3. LAST: the rule, then the post-check call (storage-policy-order guard) ═
create policy aal2_gate on storage.objects
  as restrictive for all to authenticated
  using ((select gate.session_meets_mfa()))
  with check ((select gate.session_meets_mfa()));

-- Refuses (55000, hint stored_files_gate_postcheck, nothing applied) unless the
-- table holds exactly its old rules and the new one, row level security and the
-- helper's grants are as before and the readiness check answers ok. An UPDATE of
-- storage.buckets that matches no row to write: the function raises, or returns
-- false. It takes no table lock the prelude did not take (storage.buckets is
-- among the tables supautils.policy_grants lists) and writes no row.
update storage.buckets set public = public where id = 'user-avatars' and pg_temp.post_stored_files_gate();

reset lock_timeout;
