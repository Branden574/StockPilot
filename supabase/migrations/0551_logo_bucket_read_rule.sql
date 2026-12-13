-- 0551_logo_bucket_read_rule.sql
--
-- The logo bucket's read rule. One row level security rule on storage.objects
-- is dropped and one is created. No row of any table changes, no object of
-- any bucket changes, and no table, column, function, trigger or privilege is
-- created, changed or dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- Replaced: "org-logos public read" (FOR SELECT TO anon, authenticated USING
--   bucket_id = 'org-logos', 0003).
-- By: "org-logos admin read" FOR SELECT TO authenticated, USING
--   bucket_id = 'org-logos' and the caller holds the admin role (or above) in
--   the organization named by the first folder of the object name. The first
--   folder is tested against the form of a uuid before it is cast, so a name
--   whose first folder is not a uuid is simply not readable by anyone and
--   raises nothing for any other object (a bare cast would fail the whole
--   statement with 22P02 for every authenticated caller as long as such an
--   object exists).
-- Kept as they are, by name: "org-logos admin write" (INSERT), "org-logos
-- admin update" (UPDATE) and "org-logos admin delete" (DELETE), each for an
-- admin of the folder's organization. The bucket stays public: a logo is
-- served by its public address without any rule (page header, branded PDFs,
-- the public catalog page, emails, the image optimizer), and the server
-- removes and reads objects with the service role, which no rule applies to.
-- Why an admin read rule exists: the settings page uploads with upsert on,
-- and an upsert (an insert that may conflict, returning the row) asks the read
-- rule; so does an admin's removal through the Storage API. The rules the
-- bucket needs for these are the admin's, for the admin's own folder.
--
-- WHAT A DEPLOYER MUST NOT DO AFTERWARDS. Do not re-create a read rule on this
-- bucket for anon or for every authenticated caller. The prepared revert
-- (outside this folder, in the release kit) recreates the old rule and drops
-- the new one; it changes no object. The leftover objects of earlier logo
-- replacements and the logos of organizations that no longer exist are not
-- touched by this file.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight, in two blocks (catalog reads; then the EXECUTE check, which
--      reads no catalog table): refuse (55000, hint
--      s76_preflight, nothing applied) unless has_org_role is the body this
--      file was written against (md5 of prosrc, SECURITY DEFINER, owned by
--      postgres, search_path public) and authenticated may call it; row level
--      security is on and not forced on storage.objects, which is owned by
--      supabase_storage_admin; the org-logos bucket exists and is public; the
--      rules that name the bucket are exactly the four this file was written
--      against (deparsed text); and "org-logos admin read" does not exist. A
--      second run stops here.
--   1. The lock prelude (LOCKS below).
--   2. The post-check, defined as a function in the session's temporary
--      schema (CREATE FUNCTION pg_temp.post_s76: no table lock).
--   3. LAST (storage-policy-order guard): DROP POLICY the public read rule,
--      CREATE POLICY the admin read rule. No COMMENT ON POLICY: storage.objects
--      belongs to the storage admin (0381).
--   4. The post-check, called by the one statement the guard allows after a
--      storage rule: UPDATE storage.buckets ... WHERE id = 'org-logos' AND
--      pg_temp.post_s76(), which matches no row. It refuses (55000, hint
--      s76_postcheck, nothing applied) unless the bucket holds exactly the
--      four new rules and no rule of anon or PUBLIC reaches it. The table is
--      locked by the prelude already, and no row is written.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY and CREATE POLICY take ACCESS EXCLUSIVE on storage.objects, and
-- through supautils (images 17.6.1.166 and 17.6.1.167) ACCESS EXCLUSIVE on every existing
-- table supautils.policy_grants lists for this role (auth, storage and
-- realtime tables, auth.users and auth.sessions among them), as 0514 and
-- later files measured. The preflight reads catalogs only. The prelude takes
-- all the locks at once, NOWAIT, retrying up to 40 times with a 50 to 150 ms
-- pause that holds nothing, and no later statement takes a new table lock:
-- the file never waits while holding one, so it cannot deadlock. From the
-- prelude to the commit, reads of the locked tables, sign-ins, token
-- refreshes and storage and realtime requests wait for the hold.
-- lock_timeout 900ms bounds anything unforeseen. Proof:
-- scripts/db-concurrency/0551_migration_lock_footprint.sh. Push it in a quiet
-- hour. The file holds no trigger statement.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s76_preflight or s76_postcheck: drift, or a second run; nothing
-- applied. 55P03: busy after 40 attempts, or the 900 ms cap; nothing applied,
-- run it again. Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number (written against main with 0538 applied). Of
-- those, none changed a rule of the org-logos bucket or the body of
-- has_org_role.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre_s76$
declare
  v_bad   text := '';
  v_found text;
  v_exist text;
  v_own   text;
  v_pub   boolean;
  r       record;
  -- The rules that name the bucket before this file, as the catalog deparses
  -- them (search_path 'public, extensions'):
  -- polname|polcmd|polpermissive|roles|using|check.
  v_old constant text :=
    'org-logos admin delete|d|true|authenticated|((bucket_id = ''org-logos''::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, ''admin''::text) AS has_org_role))|-' || E'\n' ||
    'org-logos admin update|w|true|authenticated|((bucket_id = ''org-logos''::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, ''admin''::text) AS has_org_role))|((bucket_id = ''org-logos''::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, ''admin''::text) AS has_org_role))' || E'\n' ||
    'org-logos admin write|a|true|authenticated|-|((bucket_id = ''org-logos''::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, ''admin''::text) AS has_org_role))' || E'\n' ||
    'org-logos public read|r|true|anon,authenticated|(bucket_id = ''org-logos''::text)|-';
begin
  -- The helper the write rules and the new read rule call: the body this file
  -- was written against, definer, owned by postgres, the search_path it was
  -- written with. That authenticated may call it is checked in the next block,
  -- which reads no catalog table.
  select p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
         pg_get_userbyid(p.proowner) as owner
    into r
    from (select 1) x
    left join pg_proc p on p.oid = to_regprocedure('public.has_org_role(uuid,text)');
  if r.poid is null then
    v_bad := v_bad || ' public.has_org_role(uuid,text) missing;';
  elsif r.got <> '10422b29a6e15acd003d4f11ed28e90c' or not r.prosecdef or r.owner <> 'postgres'
        or r.gotcfg is distinct from '{search_path=public}' then
    v_bad := v_bad || format(' public.has_org_role(uuid,text) drifted (md5 %s, definer %s, owner %s, config %s);',
                             r.got, r.prosecdef, r.owner, r.gotcfg);
  end if;

  -- storage.objects: row level security on and not forced; its owner.
  select c.relowner::regrole::text into v_own from pg_class c where c.oid = to_regclass('storage.objects');
  if v_own is distinct from 'supabase_storage_admin' then
    v_bad := v_bad || format(' storage.objects(owner) drifted (%s);', coalesce(v_own, 'missing'));
  end if;
  if not exists (select 1 from pg_class c where c.oid = to_regclass('storage.objects')
                  and c.relrowsecurity and not c.relforcerowsecurity) then
    v_bad := v_bad || ' storage.objects(rls) drifted;';
  end if;

  -- The rules that name the bucket, deparsed in a block that is always
  -- undone, with search_path pinned inside it, so the text does not depend on
  -- the session's search_path. The same block lists the new rule's name if it
  -- exists already and reads the bucket row. Variables keep their values when
  -- the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                      E'\n' order by pol.polname collate "C")
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('storage.objects')
       and (pol.polname like 'org-logos%'
            or pg_get_expr(pol.polqual, pol.polrelid) like '%org-logos%'
            or pg_get_expr(pol.polwithcheck, pol.polrelid) like '%org-logos%');
    select string_agg(pol.polname, ', ' order by pol.polname collate "C")
      into v_exist
      from pg_policy pol
     where pol.polrelid = to_regclass('storage.objects') and pol.polname = 'org-logos admin read';
    -- The bucket row is a data table: read it here, so the read lock goes
    -- with the undone block and the prelude's retries hold nothing.
    select b.public into v_pub from storage.buckets b where b.id = 'org-logos';
    raise exception using errcode = 'XS76X', message = 'undo';
  exception when sqlstate 'XS76X' then
    null;
  end;
  if v_found is distinct from v_old then
    v_bad := v_bad || format(' org-logos(policies) drifted (found md5 %s);', coalesce(md5(v_found), 'none'));
  end if;
  if v_exist is not null then
    v_bad := v_bad || format(' new_rules exists (%s);', v_exist);
  end if;
  if v_pub is distinct from true then
    v_bad := v_bad || format(' org-logos(bucket) drifted (public %s);', coalesce(v_pub::text, 'missing'));
  end if;

  if v_bad <> '' then
    raise exception 's76_preflight:%', v_bad using errcode = '55000', hint = 's76_preflight';
  end if;
end
$pre_s76$;

-- The preflight's second part: authenticated may call the helper (the rules run
-- as the caller). The block above has found it.
do $pre_s76$
begin
  if not has_function_privilege('authenticated', to_regprocedure('public.has_org_role(uuid,text)'), 'execute') then
    raise exception 's76_preflight: public.has_org_role(uuid,text) drifted (authenticated may not call it);'
      using errcode = '55000', hint = 's76_preflight';
  end if;
end
$pre_s76$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * storage.objects: ACCESS EXCLUSIVE (the rule statements);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock_s76$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only storage.objects in access exclusive mode nowait;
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
end $lock_s76$;

-- ═══ 2. The post-check, defined here and called by step 4 ═════════════════
-- The storage-policy-order guard allows nothing but rule statements, bucket
-- statements and RESET after the first storage.objects rule statement, so the
-- post-check is a function in the session's temporary schema, defined before
-- the rules and called by the last statement of the file: an UPDATE of
-- storage.buckets that matches no row (the function returns false, or raises
-- 55000 hint s76_postcheck). That statement takes no table lock the prelude
-- did not take (storage.buckets is in the prelude's list) and writes no row.
create function pg_temp.post_s76()
returns boolean
language plpgsql
as $post_s76$
declare
  v_bad   text := '';
  v_found text;
  v_open  text;
  -- The rules that name the bucket after this file, deparsed as in the preflight.
  v_new constant text :=
    'org-logos admin delete|d|true|authenticated|((bucket_id = ''org-logos''::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, ''admin''::text) AS has_org_role))|-' || E'\n' ||
    'org-logos admin read|r|true|authenticated|((bucket_id = ''org-logos''::text) AND ( SELECT' || E'\n' ||
    '        CASE' || E'\n' ||
    '            WHEN ((storage.foldername(objects.name))[1] ~* ''^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$''::text) THEN has_org_role(((storage.foldername(objects.name))[1])::uuid, ''admin''::text)' || E'\n' ||
    '            ELSE false' || E'\n' ||
    '        END AS "case"))|-' || E'\n' ||
    'org-logos admin update|w|true|authenticated|((bucket_id = ''org-logos''::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, ''admin''::text) AS has_org_role))|((bucket_id = ''org-logos''::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, ''admin''::text) AS has_org_role))' || E'\n' ||
    'org-logos admin write|a|true|authenticated|-|((bucket_id = ''org-logos''::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, ''admin''::text) AS has_org_role))';
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by case x when 0 then 'public' else x::regrole::text end)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                      E'\n' order by pol.polname collate "C")
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('storage.objects')
       and (pol.polname like 'org-logos%'
            or pg_get_expr(pol.polqual, pol.polrelid) like '%org-logos%'
            or pg_get_expr(pol.polwithcheck, pol.polrelid) like '%org-logos%');
    -- No rule of anon or PUBLIC that reads (or covers every command) and is
    -- not limited to another bucket reaches this one.
    select string_agg(pol.polname, ', ' order by pol.polname collate "C")
      into v_open
      from pg_policy pol
     where pol.polrelid = to_regclass('storage.objects')
       and pol.polcmd in ('r', '*')
       and (0::oid = any (pol.polroles) or exists (select 1 from unnest(pol.polroles) x where x::regrole::text = 'anon'))
       and (pg_get_expr(pol.polqual, pol.polrelid) is null
            or pg_get_expr(pol.polqual, pol.polrelid) like '%org-logos%');
    raise exception using errcode = 'XS76X', message = 'undo';
  exception when sqlstate 'XS76X' then
    null;
  end;
  if v_found is distinct from v_new then
    v_bad := v_bad || format(' org-logos(policies) unexpected (found md5 %s);', coalesce(md5(v_found), 'none'));
  end if;
  if v_open is not null then
    v_bad := v_bad || format(' open_read exists (%s);', v_open);
  end if;
  if v_bad <> '' then
    raise exception 's76_postcheck:%', v_bad using errcode = '55000', hint = 's76_postcheck';
  end if;
  return false;
end
$post_s76$;

-- ═══ 3. LAST: the logo bucket's read rule (storage-policy-order guard) ══════
-- No COMMENT ON POLICY: storage.objects belongs to the storage admin (0381).
drop policy if exists "org-logos public read" on storage.objects;

create policy "org-logos admin read" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'org-logos'
    and (select case
                  when (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    then public.has_org_role(((storage.foldername(name))[1])::uuid, 'admin')
                  else false
                end)
  );

-- ═══ 4. Post-check call (the function of step 2): refuse (55000, hint s76_postcheck, nothing
-- applied) unless the bucket holds exactly the four new rules and no rule of
-- anon or PUBLIC reaches it. Writes no row.
update storage.buckets set public = public where id = 'org-logos' and pg_temp.post_s76();

reset lock_timeout;
