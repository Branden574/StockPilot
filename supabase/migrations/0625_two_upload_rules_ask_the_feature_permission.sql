-- 0625_two_upload_rules_ask_the_feature_permission.sql
--
-- Two row level security rules on storage.objects are dropped and created
-- again under their own names: "maintenance-photos org write" and
-- "exception-evidence org write" (INSERT, for authenticated). No row of any
-- table, no object, no bucket, no grant, no trigger and no function changes.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- An upload into a bucket is accepted when the first folder of its name is an
-- organization in which the caller holds what the feature that owns the bucket
-- asks, and the account is not disabled:
--   maintenance-photos  the permission maintenance_requests:submit AND the
--                       module maintenance_requests is on (a member of the
--                       organization, accepted, not on an expired Act-as seat:
--                       public.rls_orgs_with_permission and
--                       public.rls_orgs_with_module, the form 0542 and 0573
--                       give the other buckets);
--   exception-evidence  the whole name is {uuid}/{uuid}/{uuid}.(jpg|jpeg|png|
--                       webp) as before, AND the caller holds items:read AND
--                       stock:adjust in that organization. No module term:
--                       exceptions belong to the core inventory module, which
--                       is never off. No warehouse term: the warehouse check
--                       of the exception service is a function only the
--                       service role may call, and the service keeps asking it
--                       before it mints an upload address.
-- Each rule is restated whole, bucket term first, the not-disabled guard kept
-- as it was (the account_is_disabled() function is not executable by the
-- signed-in role, so the guard stays inline). The first folder of the name is
-- compared as TEXT in both rules: a first folder that is not a uuid is a plain
-- refusal (42501) in both and raises no cast error (22P02). The restrictive
-- rule aal2_gate (0587) is not touched: both rules are ANDed with it.
--
-- ── WHO IS ACCEPTED ───────────────────────────────────────────────────────
-- Owner (holds every permission by role), admin, manager, staff and viewer
-- hold maintenance_requests:submit by default; admin, manager, staff and
-- viewer hold items:read by default; admin, manager and staff hold
-- stock:adjust by default (viewer does not). A person's own setting, else the
-- role's setting for the organization, else the default decides, as in
-- has_permission. The upload addresses the two services mint for a member are
-- checked against these rules at the moment they are minted, and each service
-- already asks the same permission (and, for maintenance, the module) first.
--
-- ── WHAT A DEPLOYER MUST NOT DO AFTERWARDS ────────────────────────────────
-- Never restore either rule to a membership-only test, never add a rule for
-- anon or public on this table without reading it, and never put a statement
-- that takes another lock after the first rule statement of a file that
-- changes a rule on storage.objects (storage-policy-order guard). The
-- prepared revert (outside the repository) restores the two rules.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- Decided here: none is changed. The file holds no GRANT, no REVOKE and no
-- ALTER DEFAULT PRIVILEGES. The rules call the two helpers as the caller, so
-- authenticated must be able to execute them; the preflight and the
-- post-check read that.
--
-- ── EXISTING ROWS ─────────────────────────────────────────────────────────
-- Not read, written or removed. Objects already in either bucket stay; the
-- rules decide new uploads only (there is no select, update or delete rule on
-- either bucket, and the server reads and writes with the service role).
--
-- ── STATEMENTS, IN ORDER ──────────────────────────────────────────────────
--   0. set lock_timeout = 900ms.
--   1. Preflight (55000, hint upload_rules_preflight): storage.objects is a
--      table with row level security on and not forced, owned by
--      supabase_storage_admin; the two rules are exactly the text the
--      migrations 0315 and 0375 left (md5 of each, as the catalog deparses
--      it), so a second run stops here; no other rule names either bucket;
--      exactly one restrictive rule, aal2_gate, is on the table; both buckets
--      exist and are private; the helpers (rls_orgs_with_permission,
--      rls_orgs_with_module, has_permission, module_enabled, is_org_member)
--      are the bodies 0279, 0310, 0354 and 0514 created (md5, security mode,
--      volatility, owner, search_path); authenticated may execute the two
--      helpers and storage.foldername and use schema storage; the role
--      default holders of the three permissions are as listed above (the
--      lock-out guard: a default role keeps every permission its rule asks).
--      The catalog reads run in a block that is always undone; the md5 of
--      every other rule of the table is kept in a transaction setting for
--      the post-check.
--   2. The lock prelude (LOCKS below).
--   3. The post-check, defined as functions of the session's temporary schema
--      (no table lock).
--   4. LAST (storage-policy-order guard allows only rule statements, bucket
--      statements and RESET after the first storage rule statement): drop and
--      create of the first rule, drop and create of the second, then the
--      post-check called by an UPDATE of storage.buckets that matches no row
--      to write (55000, hint upload_rules_postcheck): the two rules are
--      exactly the new text, every other rule of the table is as before (md5),
--      row level security, the helpers and their grants are as before.
--   5. reset lock_timeout.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE and DROP POLICY on storage.objects go through supautils.policy_grants
-- (the table belongs to supabase_storage_admin) and take ACCESS EXCLUSIVE on
-- it, and the running role also takes ACCESS EXCLUSIVE on every table the
-- setting lists for it; CREATE POLICY also takes ACCESS SHARE on
-- public.user_profiles, which the guard of each rule names. The prelude takes
-- every lock first, NOWAIT, up to 40
-- tries 50 to 150 ms apart, each try in a subtransaction that is undone when a
-- table is busy, so nothing is held between tries; after the 40th busy try the
-- 55P03 is raised as it is and nothing is applied. The preflight reads
-- catalogs and public tables in a block it always undoes. No statement after
-- the prelude takes a new table lock (storage.buckets is among the tables the
-- setting lists). Proof: scripts/db-concurrency/0625_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint upload_rules_preflight: drift, or a second run; nothing applied.
-- 55000 hint upload_rules_postcheck: the file did not leave the intended
--   state; nothing applied.
-- 55P03: a table stayed busy (or the 900 ms cap); run it again.
-- Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0587 (the session rule the preflight expects) and every lower number.
-- Database only: no web or phone change, no ordering with a web deploy.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
-- Plain statements only (no dynamic SQL beside a catalog read).
do $pre_upload_rules_a$
declare
  v_bad     text := '';
  v_n       integer;
  v_rest    text;
  v_maint   text;
  v_exc     text;
  v_bucket  integer;
  v_names   text;
  v_def_sub text;
  v_def_read text;
  v_def_adj text;
  r         record;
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

  -- The rules, as the catalog deparses them, read in a block that is always
  -- undone with search_path pinned inside it. The variables keep their values
  -- when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    -- The two rules this file restates, one line each.
    select md5(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
               || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                     from unnest(pol.polroles) x)
               || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
               || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'))
      into v_maint
      from pg_policy pol
     where pol.polrelid = to_regclass('storage.objects') and pol.polname = 'maintenance-photos org write';
    select md5(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
               || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                     from unnest(pol.polroles) x)
               || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
               || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'))
      into v_exc
      from pg_policy pol
     where pol.polrelid = to_regclass('storage.objects') and pol.polname = 'exception-evidence org write';
    -- Every other rule of the table, kept for the post-check.
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname collate "C")
      into v_rest
      from pg_policy pol
     where pol.polrelid = to_regclass('storage.objects')
       and pol.polname not in ('maintenance-photos org write', 'exception-evidence org write');
    -- Rules that name either bucket (by name or in an expression) besides the two.
    select count(*), string_agg(pol.polname, ', ' order by pol.polname collate "C")
      into v_n, v_names
      from pg_policy pol
     where pol.polrelid = to_regclass('storage.objects')
       and pol.polname not in ('maintenance-photos org write', 'exception-evidence org write')
       and (pol.polname like '%maintenance-photos%' or pol.polname like '%exception-evidence%'
            or pg_get_expr(pol.polqual, pol.polrelid) like '%maintenance-photos%'
            or pg_get_expr(pol.polqual, pol.polrelid) like '%exception-evidence%'
            or pg_get_expr(pol.polwithcheck, pol.polrelid) like '%maintenance-photos%'
            or pg_get_expr(pol.polwithcheck, pol.polrelid) like '%exception-evidence%');
    -- The buckets: both present and private.
    select count(*) into v_bucket
      from storage.buckets b
     where b.id in ('maintenance-photos', 'exception-evidence') and not b.public;
    -- The role defaults of the three permissions (the lock-out guard).
    select string_agg(d.role, ',' order by d.role collate "C") into v_def_sub
      from public.role_default_permissions d where d.permission = 'maintenance_requests:submit';
    select string_agg(d.role, ',' order by d.role collate "C") into v_def_read
      from public.role_default_permissions d where d.permission = 'items:read';
    select string_agg(d.role, ',' order by d.role collate "C") into v_def_adj
      from public.role_default_permissions d where d.permission = 'stock:adjust';
    raise exception using errcode = 'XU625', message = 'undo';
  exception when sqlstate 'XU625' then
    null;
  end;

  if v_maint is distinct from '8f0111c24761bc408b15968c813e70f4' then
    v_bad := v_bad || format(' storage.objects(maintenance-photos org write) drifted (found md5 %s);', coalesce(v_maint, 'none'));
  end if;
  if v_exc is distinct from '6d655d58c7594321f138d763b450271e' then
    v_bad := v_bad || format(' storage.objects(exception-evidence org write) drifted (found md5 %s);', coalesce(v_exc, 'none'));
  end if;
  if v_n <> 0 then
    v_bad := v_bad || format(' storage.objects(other_rules) drifted (%s rule(s) name either bucket: %s);', v_n, v_names);
  end if;
  if v_bucket <> 2 then
    v_bad := v_bad || format(' storage.buckets drifted (%s of 2 present and private);', v_bucket);
  end if;
  if v_rest is null or position('aal2_gate|*|false|authenticated|' in v_rest) = 0 then
    v_bad := v_bad || ' storage.objects(session_rule) drifted;';
  end if;
  select count(*) into v_n
    from pg_policy pol
   where pol.polrelid = to_regclass('storage.objects') and not pol.polpermissive;
  if v_n <> 1 then
    v_bad := v_bad || format(' storage.objects(restrictive_rules) drifted (%s, expected 1);', v_n);
  end if;
  perform set_config('sp.upload_rules_rest_before', coalesce(md5(v_rest), 'none'), true);

  if v_def_sub is distinct from 'admin,manager,staff,viewer' then
    v_bad := v_bad || format(' role_default_permissions drifted (maintenance_requests:submit defaults %s);', coalesce(v_def_sub, 'none'));
  end if;
  if v_def_read is distinct from 'admin,manager,staff,viewer' then
    v_bad := v_bad || format(' role_default_permissions drifted (items:read defaults %s);', coalesce(v_def_read, 'none'));
  end if;
  if v_def_adj is distinct from 'admin,manager,staff' then
    v_bad := v_bad || format(' role_default_permissions drifted (stock:adjust defaults %s);', coalesce(v_def_adj, 'none'));
  end if;

  -- The helpers the rules call, as their migrations created them.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.provolatile::text as vol,
           pg_get_userbyid(p.proowner) as owner, coalesce(array_to_string(p.proconfig, ','), '-') as gotcfg
      from (values
        ('public.rls_orgs_with_permission(text)', 'c346a5c3447b75be554030c0e505a497', 'search_path=""'),
        ('public.rls_orgs_with_module(text)',      'ffe58d14e55e62bf5c8e98e67b1d3659', 'search_path=""'),
        ('public.has_permission(uuid,text)',       'cc0accdad7e2fdf4f88aa82aa887e85f', 'search_path=public'),
        ('public.module_enabled(uuid,text)',       'df3260cbcd15f986798e5377d1e95dce', 'search_path=public, pg_temp'),
        ('public.is_org_member(uuid)',             '76492a6556e9f6a7c33d942aa9726f9f', 'search_path=public')
      ) v(sig, want, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or not r.prosecdef or r.vol <> 's' or r.owner <> 'postgres' or r.gotcfg <> r.cfg then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, volatility %s, owner %s, config %s);',
                               r.sig, r.got, r.prosecdef, r.vol, r.owner, r.gotcfg);
    end if;
  end loop;

  if v_bad <> '' then
    raise exception 'upload_rules_preflight:%', v_bad using errcode = '55000', hint = 'upload_rules_preflight';
  end if;
end
$pre_upload_rules_a$;

-- The privileges the rules rely on, in a block of its own that reads no catalog table.
do $pre_upload_rules_b$
declare
  v_bad text := '';
begin
  if to_regprocedure('public.rls_orgs_with_permission(text)') is not null
     and not has_function_privilege('authenticated', 'public.rls_orgs_with_permission(text)', 'execute') then
    v_bad := v_bad || ' public.rls_orgs_with_permission(text) drifted (authenticated may not execute it);';
  end if;
  if to_regprocedure('public.rls_orgs_with_module(text)') is not null
     and not has_function_privilege('authenticated', 'public.rls_orgs_with_module(text)', 'execute') then
    v_bad := v_bad || ' public.rls_orgs_with_module(text) drifted (authenticated may not execute it);';
  end if;
  if to_regprocedure('storage.foldername(text)') is not null
     and not has_function_privilege('authenticated', 'storage.foldername(text)', 'execute') then
    v_bad := v_bad || ' storage.foldername(text) drifted (authenticated may not execute it);';
  end if;
  if to_regnamespace('storage') is not null
     and not has_schema_privilege('authenticated', 'storage', 'usage') then
    v_bad := v_bad || ' schema_storage drifted (authenticated holds no usage);';
  end if;

  if v_bad <> '' then
    raise exception 'upload_rules_preflight:%', v_bad using errcode = '55000', hint = 'upload_rules_preflight';
  end if;
end
$pre_upload_rules_b$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * storage.objects: ACCESS EXCLUSIVE (the rules);
--   * public.user_profiles: ACCESS SHARE (the not-disabled guard of each rule
--     reads it, and creating a rule takes that lock on every table its text
--     names; taken here so no rule statement ever waits for it holding the
--     others);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
do $lock_upload_rules$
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
      lock table only public.user_profiles
        in access share mode nowait;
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
end $lock_upload_rules$;

-- ═══ 2. The post-check, defined here and called by step 4 ═══════════════════
-- The storage-policy-order guard allows nothing but rule statements, bucket
-- statements and RESET after the first storage.objects rule statement, so the
-- post-check is a set of functions in the session's temporary schema (no table
-- lock), defined before the rules and called by the last statement but one.
create function pg_temp.post_upload_rules_a()
returns text
language plpgsql
as $post_upload_rules_a$
declare
  v_bad   text := '';
  v_maint text;
  v_exc   text;
  v_rest  text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname collate "C")
      into v_rest
      from pg_policy pol
     where pol.polrelid = to_regclass('storage.objects')
       and pol.polname not in ('maintenance-photos org write', 'exception-evidence org write');
    select pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
           || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                 from unnest(pol.polroles) x)
           || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
           || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-')
      into v_maint
      from pg_policy pol
     where pol.polrelid = to_regclass('storage.objects') and pol.polname = 'maintenance-photos org write';
    select pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
           || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                 from unnest(pol.polroles) x)
           || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
           || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-')
      into v_exc
      from pg_policy pol
     where pol.polrelid = to_regclass('storage.objects') and pol.polname = 'exception-evidence org write';
    raise exception using errcode = 'XU625', message = 'undo';
  exception when sqlstate 'XU625' then
    null;
  end;
  if v_maint is distinct from $maint_rule$maintenance-photos org write|a|true|authenticated|-|((bucket_id = 'maintenance-photos'::text) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_permission('maintenance_requests:submit'::text) o(o))) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_module('maintenance_requests'::text) o(o))) AND (NOT (EXISTS ( SELECT 1
   FROM user_profiles up
  WHERE ((up.id = ( SELECT auth.uid() AS uid)) AND (up.disabled_at IS NOT NULL))))))$maint_rule$ then
    v_bad := v_bad || format(' storage.objects(maintenance-photos org write) drifted (found md5 %s);', coalesce(md5(v_maint), 'none'));
  end if;
  if v_exc is distinct from $exc_rule$exception-evidence org write|a|true|authenticated|-|((bucket_id = 'exception-evidence'::text) AND (name ~ ((('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'::text) || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'::text) || '\.(jpg|jpeg|png|webp)$'::text)) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_permission('items:read'::text) o(o))) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_permission('stock:adjust'::text) o(o))) AND (NOT (EXISTS ( SELECT 1
   FROM user_profiles up
  WHERE ((up.id = ( SELECT auth.uid() AS uid)) AND (up.disabled_at IS NOT NULL))))))$exc_rule$ then
    v_bad := v_bad || format(' storage.objects(exception-evidence org write) drifted (found md5 %s);', coalesce(md5(v_exc), 'none'));
  end if;
  if md5(v_rest) is distinct from current_setting('sp.upload_rules_rest_before', true) then
    v_bad := v_bad || format(' storage.objects(policies) drifted (found md5 %s);', coalesce(md5(v_rest), 'none'));
  end if;
  if not exists (select 1 from pg_class c
                  where c.oid = to_regclass('storage.objects')
                    and c.relrowsecurity and not c.relforcerowsecurity) then
    v_bad := v_bad || ' storage.objects(rls) drifted;';
  end if;
  return v_bad;
end
$post_upload_rules_a$;

create function pg_temp.post_upload_rules_b()
returns text
language plpgsql
as $post_upload_rules_b$
begin
  if not has_function_privilege('authenticated', 'public.rls_orgs_with_permission(text)', 'execute')
     or not has_function_privilege('authenticated', 'public.rls_orgs_with_module(text)', 'execute')
     or not has_function_privilege('authenticated', 'storage.foldername(text)', 'execute')
     or not has_schema_privilege('authenticated', 'storage', 'usage') then
    return ' helpers drifted (a function or schema the rules call is not usable by authenticated);';
  end if;
  return '';
end
$post_upload_rules_b$;

create function pg_temp.post_upload_rules()
returns boolean
language plpgsql
as $post_upload_rules$
declare
  v_bad text;
begin
  v_bad := pg_temp.post_upload_rules_a() || pg_temp.post_upload_rules_b();
  if v_bad <> '' then
    raise exception 'upload_rules_postcheck:%', v_bad using errcode = '55000', hint = 'upload_rules_postcheck';
  end if;
  return false;
end
$post_upload_rules$;

-- ═══ 3. LAST: the two rules, then the post-check call (storage-policy-order guard) ═
-- No COMMENT ON POLICY: storage.objects belongs to the storage admin (0381).
drop policy if exists "maintenance-photos org write" on storage.objects;

create policy "maintenance-photos org write" on storage.objects
  for insert to authenticated
  with check (
    objects.bucket_id = 'maintenance-photos'
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('maintenance_requests:submit') o)
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('maintenance_requests') o)
    and not exists (
      select 1 from public.user_profiles up
       where up.id = (select auth.uid()) and up.disabled_at is not null
    )
  );

drop policy if exists "exception-evidence org write" on storage.objects;

create policy "exception-evidence org write" on storage.objects
  for insert to authenticated
  with check (
    objects.bucket_id = 'exception-evidence'
    and objects.name ~ ('^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
                || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
                || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
                || '\.(jpg|jpeg|png|webp)$')
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('items:read') o)
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('stock:adjust') o)
    and not exists (
      select 1 from public.user_profiles up
       where up.id = (select auth.uid()) and up.disabled_at is not null
    )
  );

-- Refuses (55000, hint upload_rules_postcheck, nothing applied) unless the two
-- rules are exactly the new text, every other rule of the table is as before,
-- row level security is as before and the helpers are callable by authenticated.
-- An UPDATE of storage.buckets that matches no row to write: the function
-- raises, or returns false. It takes no table lock the prelude did not take
-- (storage.buckets is among the tables supautils.policy_grants lists) and
-- writes no row.
update storage.buckets set public = public where id = 'maintenance-photos' and pg_temp.post_upload_rules();

reset lock_timeout;
