-- 0623_procedure_video_rows_name_paths_of_their_own_procedure.sql
--
-- A procedure video row names the stored files of its own organization and its
-- own procedure. Two row level security rules of public.procedure_videos are
-- restated (ALTER POLICY, whole, in USING and in WITH CHECK):
-- procedure_videos_insert and procedure_videos_update. No row of any table
-- changes, and no table, column, constraint, trigger, function, grant or
-- privilege is created, changed or dropped.
--
-- ── THE RULE ──────────────────────────────────────────────────────────────
-- The new row of every insert and update holds a storage_path, and a
-- thumbnail_path when it is not null, of the shape the web writes for that
-- row (apps/web lib/storage-path.ts procedureVideoPathShape, and the path the
-- upload action mints):
--     {organization_id}/{procedure_id}/{file}
-- where {organization_id} and {procedure_id} are the row's own columns, as
-- Postgres renders a uuid, and {file} is one to 120 characters of letters,
-- digits, underscore or hyphen, then one to three extensions of one to ten
-- letters or digits each (the video is {uuid}.{ext}, its poster
-- {uuid}.poster.jpg). The whole text is matched, so no further folder, dot
-- segment, escape, backslash, percent sign or control character can appear.
-- The terms are in WITH CHECK only. USING is restated word for word, so a row
-- that already holds another path can still be seen and removed by the people
-- who could remove it before; a change to it is judged by the new terms.
--
-- ── MECHANISM ─────────────────────────────────────────────────────────────
-- Rule terms in the two WITH CHECK clauses, written inline (no helper
-- function: nothing is created, so no grant is decided), which is what 0381
-- did for item photo rows (a rule term on the row's own columns). A table
-- constraint was weighed and not chosen: it would bind the service role too,
-- but it can only be added NOT VALID over stored rows that do not fit and it
-- is checked on every later update of such a row; the service role is already
-- held to the same shape by the web (record() before the insert, and the
-- signer, which signs only a path of the member's organization and the row's
-- procedure). The service role bypasses row level security and meets nothing
-- here; it is not changed. The row rules bind a member's direct write through
-- the Data API (insert and update), which is the write the web does not
-- control.
--
-- Callers checked (every writer of the table): apps/web ProcedureVideosService
-- record() is the only writer (one insert through the member's own client; the
-- path is {org}/{procedure}/{uuid}.{ext}, the poster {org}/{procedure}/
-- {uuid}.poster.jpg, the extension at most five letters or digits, both
-- minted by createUploadUrl from the server's own ids and checked again
-- against procedureVideoPathShape before the insert); delete() deletes only;
-- reads are unchanged. apps/mobile, packages, scripts, seed data and every
-- database function (latest definitions) never write the table. Every path
-- the apps write today fits the shape, so no write an app makes is refused.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight, two blocks (catalog reads; then the EXECUTE check, which
--      reads no catalog table): refuse (55000, hint s138_preflight, nothing
--      applied) unless the helpers the rules call are the bodies this file
--      was written against (md5 of prosrc), SECURITY DEFINER, owned by
--      postgres, with the search_path set; row level security is on and not
--      forced on the table; the table holds exactly the rules this file
--      restates or keeps (the four rules in full text, the session rule by
--      name); the table has no trigger and its two path constraints are
--      validated; its privileges are as expected; admin and manager are
--      exactly the roles that hold categories:manage by default (so the
--      change cannot leave a default role without it); and no stored row
--      holds a path that the new terms would not accept (a count above zero
--      stops the file for a decision; rows are never changed by it). A
--      second run stops here, because the rules are no longer the ones it
--      restates.
--   1. The lock prelude (LOCKS below).
--   2. The two statements, then their comments.
--   3. Post-check (55000, hint s138_postcheck): the table holds exactly the
--      new rules, the helpers, triggers, constraints and privileges are
--      unchanged, and the two comments exist.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- ALTER POLICY and COMMENT ON POLICY take ACCESS EXCLUSIVE on
-- public.procedure_videos and, through supautils (image 17.6.1.166), ACCESS
-- EXCLUSIVE on every existing table supautils.policy_grants lists for this
-- role (auth, storage and realtime tables, auth.users and auth.sessions among
-- them), as 0514 and later files measured. The rules read public.procedures,
-- which the parser opens ACCESS SHARE until the commit; the preflight deparses
-- the rules inside a block that is always undone, whose first statement takes
-- ACCESS SHARE NOWAIT on the tables it opens, so it ends holding no table
-- lock. The prelude takes all the locks at once, NOWAIT, retrying up to 40
-- times with a 50 to 150 ms pause that holds nothing, and no later statement
-- takes a new table lock: the file never waits while holding one, so it cannot
-- deadlock. From the prelude to the commit (ms), reads of the locked tables,
-- sign-ins, token refreshes and storage and realtime requests wait for the
-- hold. lock_timeout 900ms bounds anything unforeseen. scripts/db-concurrency/
-- 0623_migration_lock_footprint.sh measures all of this. The file holds no
-- trigger statement.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s138_preflight or s138_postcheck: drift, a second run, or a stored
-- row the new rules would not accept; nothing applied. 55P03: busy after 40
-- attempts, or the 900 ms cap; nothing applied, run it again. Never 40001 or
-- 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number (written against the stack at 0621). The number
-- appears in no function body or pinned text: the test finds the recorded
-- statements by the migration's name.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre_s138$
declare
  v_bad      text := '';
  v_found    text;
  v_names    text;
  v_defaults text;
  v_trig     text;
  v_cons     text;
  v_priv     text;
  v_rows     text;
  r          record;
  -- The rules before this file, as the catalog deparses them (search_path
  -- 'public, extensions'): polname|polcmd|polpermissive|roles|using|check,
  -- the session rule (aal2_gate) left out.
  v_old constant text := $q$procedure_videos_delete|d|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)))|-
procedure_videos_insert|a|true|authenticated|-|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1
   FROM procedures p
  WHERE ((p.id = procedure_videos.procedure_id) AND (p.organization_id = procedure_videos.organization_id)))))
procedure_videos_select|r|true|authenticated|( SELECT is_org_member(procedure_videos.organization_id) AS is_org_member)|-
procedure_videos_update|w|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)))|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1
   FROM procedures p
  WHERE ((p.id = procedure_videos.procedure_id) AND (p.organization_id = procedure_videos.organization_id)))))$q$;
  -- Select, insert, update and delete of anon, authenticated and service_role
  -- on the table, as the catalog reports them.
  v_priv_want constant text :=
    'anon.procedure_videos=tttt authenticated.procedure_videos=tttt service_role.procedure_videos=tttt';
begin
  -- The helpers the rules call: the bodies this file was written against,
  -- definer, owned by postgres, the search_path they were written with. That
  -- authenticated may call them is checked in the next block, which reads no
  -- catalog table.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.rls_orgs_with_permission(text)', 'c346a5c3447b75be554030c0e505a497', '{"search_path=\"\""}'),
        ('public.rls_orgs_with_module(text)',     'ffe58d14e55e62bf5c8e98e67b1d3659', '{"search_path=\"\""}'),
        ('public.is_org_member(uuid)',            '76492a6556e9f6a7c33d942aa9726f9f', '{search_path=public}')
      ) v(sig, want, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
          or r.gotcfg is distinct from r.cfg then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s, config %s);',
                               r.sig, r.got, r.prosecdef, r.owner, r.gotcfg);
    end if;
  end loop;

  -- Row level security is on and not forced on the table and on the table the
  -- rules read.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.procedure_videos'), ('public.procedures')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The rules, deparsed in a block that is always undone, with search_path
  -- pinned inside it, so the text does not depend on the session's search_path
  -- and nothing the block locks outlives it. The same block lists the rule
  -- names, reads the roles that hold categories:manage by default, and counts
  -- the stored rows the new terms would not accept. Variables keep their
  -- values when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    -- Deparsing a rule opens its table (ACCESS SHARE until this block is
    -- undone). Take the tables NOWAIT first, so that a table held ACCESS
    -- EXCLUSIVE by someone else fails this block at once (55P03, nothing
    -- applied) and the file never waits here holding a lock on another one.
    lock table only public.procedure_videos, public.procedures in access share mode nowait;
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                      E'\n' order by pol.polname collate "C")
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('public.procedure_videos')
       and pol.polname not like 'aal2\_gate%';
    select string_agg(pol.polname || ':' || pol.polcmd::text || ':' || pol.polpermissive::text,
                      ',' order by pol.polname collate "C")
      into v_names
      from pg_policy pol
     where pol.polrelid = to_regclass('public.procedure_videos');
    select string_agg(role, ',' order by role collate "C")
      into v_defaults
      from public.role_default_permissions
     where permission = 'categories:manage';
    select (select count(*)
              from public.procedure_videos pv
             where pv.storage_path !~ ('^' || pv.organization_id::text || '/' || pv.procedure_id::text
                                       || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'))::text
           || '/' ||
           (select count(*)
              from public.procedure_videos pv
             where pv.thumbnail_path is not null
               and pv.thumbnail_path !~ ('^' || pv.organization_id::text || '/' || pv.procedure_id::text
                                         || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'))::text
      into v_rows;
    raise exception using errcode = 'XS138', message = 'undo';
  exception when sqlstate 'XS138' then
    null;
  end;
  if v_found is distinct from v_old then
    v_bad := v_bad || format(' procedure_videos(policies) drifted (found md5 %s);', coalesce(md5(v_found), 'none'));
  end if;
  -- The rules by name, command and kind: the four rules and, besides them, the
  -- session rule (aal2_gate, restrictive, every command), so an extra or a
  -- missing rule stops the file.
  if v_names is distinct from 'aal2_gate:*:false,procedure_videos_delete:d:true,procedure_videos_insert:a:true,procedure_videos_select:r:true,procedure_videos_update:w:true' then
    v_bad := v_bad || format(' procedure_videos(rule_names) drifted (found %s);', coalesce(v_names, 'none'));
  end if;

  -- The lock-out guard: admin and manager hold categories:manage by default,
  -- and the owner has no default row of its own (it holds every permission by
  -- role). The rules ask this permission, so a different set would change who
  -- keeps it.
  if v_defaults is distinct from 'admin,manager' then
    v_bad := v_bad || format(' role_default_permissions drifted (categories:manage defaults %s);',
                             coalesce(v_defaults, 'none'));
  end if;

  -- The stored rows whose paths the new terms would not accept (storage_path/
  -- thumbnail_path): none expected. This file changes no row; a count above
  -- zero is a decision for a person.
  if v_rows is distinct from '0/0' then
    v_bad := v_bad || format(' existing_rows exists (storage_path, thumbnail_path: %s);', v_rows);
  end if;

  -- The table has no trigger (this file creates none).
  select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
    into v_trig
    from pg_trigger t
   where t.tgrelid = to_regclass('public.procedure_videos') and not t.tgisinternal;
  if v_trig is not null then
    v_bad := v_bad || ' triggers drifted (' || v_trig || ');';
  end if;

  -- The two path constraints (traversal and size), present and validated.
  select string_agg(c.conname || ':' || c.convalidated::text, ',' order by c.conname collate "C")
    into v_cons
    from pg_constraint c
   where c.conrelid = to_regclass('public.procedure_videos') and c.contype = 'c';
  if v_cons is distinct from 'procedure_videos_storage_path_safe:true,procedure_videos_thumbnail_path_safe:true' then
    v_bad := v_bad || format(' constraints drifted (found %s);', coalesce(v_cons, 'none'));
  end if;

  -- The privileges (this file changes none).
  select string_agg(r2.role || '.' || c.t || '='
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                    ' ' order by c.t collate "C", r2.role collate "C")
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('procedure_videos')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's138_preflight:%', v_bad using errcode = '55000', hint = 's138_preflight';
  end if;
end
$pre_s138$;

-- The preflight's second part: authenticated may call each helper (the rules
-- run as the writer). The block above has found every one of them.
do $pre_s138$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.rls_orgs_with_permission(text)',
    'public.rls_orgs_with_module(text)',
    'public.is_org_member(uuid)']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's138_preflight:%', v_bad using errcode = '55000', hint = 's138_preflight';
  end if;
end
$pre_s138$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * public.procedures: ACCESS SHARE (the parser opens it for the rules);
--   * public.procedure_videos: ACCESS EXCLUSIVE (the rule statements);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock_s138$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.procedures in access share mode nowait;
      lock table only public.procedure_videos in access exclusive mode nowait;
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
end $lock_s138$;

-- ═══ 2a. procedure_videos_insert ════════════════════════════════════════════
-- WITH CHECK is the rule as it was and, in addition, the video path (and the
-- poster path, when there is one) is {organization}/{procedure}/{file} of the
-- row's own organization and procedure.
alter policy procedure_videos_insert on public.procedure_videos
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (
      select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id
         and p.organization_id = procedure_videos.organization_id
    )
    and procedure_videos.storage_path ~ ('^' || procedure_videos.organization_id::text || '/'
          || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$')
    and (procedure_videos.thumbnail_path is null
         or procedure_videos.thumbnail_path ~ ('^' || procedure_videos.organization_id::text || '/'
              || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'))
  );

-- ═══ 2b. procedure_videos_update ════════════════════════════════════════════
-- USING is the rule as it was. WITH CHECK is insert's rule.
alter policy procedure_videos_update on public.procedure_videos
  using (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
  )
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (
      select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id
         and p.organization_id = procedure_videos.organization_id
    )
    and procedure_videos.storage_path ~ ('^' || procedure_videos.organization_id::text || '/'
          || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$')
    and (procedure_videos.thumbnail_path is null
         or procedure_videos.thumbnail_path ~ ('^' || procedure_videos.organization_id::text || '/'
              || procedure_videos.procedure_id::text || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'))
  );

-- ═══ 2c. Comments ═══════════════════════════════════════════════════════════
comment on policy procedure_videos_insert on public.procedure_videos is
  'S138: a member who holds categories:manage adds a procedure video while the procedures module is on; the procedure named is the organization''s and the video path and poster path are {organization}/{procedure}/{file} of the row''s own organization and procedure.';
comment on policy procedure_videos_update on public.procedure_videos is
  'S138: a member who holds categories:manage changes a procedure video while the procedures module is on; the changed row names a procedure of the organization and its video path and poster path are {organization}/{procedure}/{file} of the row''s own organization and procedure.';

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_s138$
declare
  v_bad   text := '';
  v_found text;
  v_names text;
  v_trig  text;
  v_cons  text;
  v_priv  text;
  r       record;
  v_new constant text := $q$procedure_videos_delete|d|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)))|-
procedure_videos_insert|a|true|authenticated|-|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1
   FROM procedures p
  WHERE ((p.id = procedure_videos.procedure_id) AND (p.organization_id = procedure_videos.organization_id)))) AND (storage_path ~ (((('^'::text || (organization_id)::text) || '/'::text) || (procedure_id)::text) || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'::text)) AND ((thumbnail_path IS NULL) OR (thumbnail_path ~ (((('^'::text || (organization_id)::text) || '/'::text) || (procedure_id)::text) || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'::text))))
procedure_videos_select|r|true|authenticated|( SELECT is_org_member(procedure_videos.organization_id) AS is_org_member)|-
procedure_videos_update|w|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)))|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1
   FROM procedures p
  WHERE ((p.id = procedure_videos.procedure_id) AND (p.organization_id = procedure_videos.organization_id)))) AND (storage_path ~ (((('^'::text || (organization_id)::text) || '/'::text) || (procedure_id)::text) || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'::text)) AND ((thumbnail_path IS NULL) OR (thumbnail_path ~ (((('^'::text || (organization_id)::text) || '/'::text) || (procedure_id)::text) || '/[A-Za-z0-9_-]{1,120}([.][A-Za-z0-9]{1,10}){1,3}$'::text))))$q$;
  v_priv_want constant text :=
    'anon.procedure_videos=tttt authenticated.procedure_videos=tttt service_role.procedure_videos=tttt';
begin
  -- The rules: the new text only.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                      E'\n' order by pol.polname collate "C")
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('public.procedure_videos')
       and pol.polname not like 'aal2\_gate%';
    select string_agg(pol.polname || ':' || pol.polcmd::text || ':' || pol.polpermissive::text,
                      ',' order by pol.polname collate "C")
      into v_names
      from pg_policy pol
     where pol.polrelid = to_regclass('public.procedure_videos');
    raise exception using errcode = 'XS138', message = 'undo';
  exception when sqlstate 'XS138' then
    null;
  end;
  if v_found is distinct from v_new then
    v_bad := v_bad || format(' procedure_videos(policies) drifted (found md5 %s);', coalesce(md5(v_found), 'none'));
  end if;
  if v_names is distinct from 'aal2_gate:*:false,procedure_videos_delete:d:true,procedure_videos_insert:a:true,procedure_videos_select:r:true,procedure_videos_update:w:true' then
    v_bad := v_bad || format(' procedure_videos(rule_names) drifted (found %s);', coalesce(v_names, 'none'));
  end if;

  -- The comments.
  if (select count(*)
        from pg_policy pol
       where pol.polrelid = to_regclass('public.procedure_videos')
         and obj_description(pol.oid, 'pg_policy') like 'S138:%') <> 2 then
    v_bad := v_bad || ' comments drifted;';
  end if;

  -- The helpers, unchanged.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.rls_orgs_with_permission(text)', 'c346a5c3447b75be554030c0e505a497', '{"search_path=\"\""}'),
        ('public.rls_orgs_with_module(text)',     'ffe58d14e55e62bf5c8e98e67b1d3659', '{"search_path=\"\""}'),
        ('public.is_org_member(uuid)',            '76492a6556e9f6a7c33d942aa9726f9f', '{search_path=public}')
      ) v(sig, want, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null
       or r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
       or r.gotcfg is distinct from r.cfg then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
  end loop;

  -- Row level security as before.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.procedure_videos'), ('public.procedures')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- No trigger, as before.
  select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
    into v_trig
    from pg_trigger t
   where t.tgrelid = to_regclass('public.procedure_videos') and not t.tgisinternal;
  if v_trig is not null then
    v_bad := v_bad || ' triggers drifted (' || v_trig || ');';
  end if;

  -- The two path constraints, as before.
  select string_agg(c.conname || ':' || c.convalidated::text, ',' order by c.conname collate "C")
    into v_cons
    from pg_constraint c
   where c.conrelid = to_regclass('public.procedure_videos') and c.contype = 'c';
  if v_cons is distinct from 'procedure_videos_storage_path_safe:true,procedure_videos_thumbnail_path_safe:true' then
    v_bad := v_bad || format(' constraints drifted (found %s);', coalesce(v_cons, 'none'));
  end if;

  -- The privileges, as before.
  select string_agg(r2.role || '.' || c.t || '='
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                    ' ' order by c.t collate "C", r2.role collate "C")
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('procedure_videos')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's138_postcheck:%', v_bad using errcode = '55000', hint = 's138_postcheck';
  end if;
end
$post_s138$;

reset lock_timeout;
