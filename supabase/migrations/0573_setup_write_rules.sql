-- 0573_setup_write_rules.sql
--
-- Write rules follow the app's checks: bins, tags, procedures. Eight row level
-- security rules are dropped (bins_write, tags_write, procedures_write,
-- procedure_videos_write, procedure_comments_insert and, on the
-- procedure-videos bucket of storage.objects, the insert, update and delete
-- rules) and sixteen created (twelve on five public tables, three on the
-- bucket, and procedure_comments_insert restated), one function (set_default_bin) is restated, and thirteen
-- policy comments are set. No row of any table changes, and no table, column,
-- trigger or privilege is created, changed or dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- Each write below asks the database for the permission the app asks before
-- it. The owner, and an owner-level Act-as seat, hold every permission by
-- role. Whoever holds a permission is read from has_permission's rules (the
-- member's own grant or deny, the role's grant or deny, then the role
-- default), through rls_orgs_with_permission, which the planner answers once
-- per statement. The role is not asked.
--
--   Bins (public.bins). The one rule for all commands is replaced by an
--   insert, an update and a delete rule. Each asks locations:manage for the
--   row's organization and write access to the row's warehouse
--   (user_can_access_warehouse, op 'write'). Insert, and the new row of an
--   update, also name a warehouse of the row's own organization
--   (warehouse_in_org, as before). bins_select is unchanged.
--
--   set_default_bin(p_organization_id, p_warehouse_id, p_bin_type, p_bin_id).
--   The one test that changed is its gate: has_permission for
--   locations:manage in the organization and user_can_access_warehouse for
--   write on the warehouse, in place of the manager role. The two updates are
--   word for word as they were; security definer, search_path and grants are
--   kept.
--
--   Tags (public.tags). The one rule for all commands is replaced by an
--   insert, an update and a delete rule asking categories:manage.
--   tags_select is unchanged. (Tags on items, item_tags, are 0567's.)
--
--   Procedures (public.procedures). The one rule for all commands is replaced
--   by an insert, an update and a delete rule asking categories:manage and
--   the procedures module for the row's organization. The authoring
--   warehouse guard of 0203 is kept in the rows a write leaves behind.
--   procedures_select is unchanged.
--
--   Procedure videos (public.procedure_videos). The one rule for all commands
--   is replaced by an insert, an update and a delete rule asking
--   categories:manage and the procedures module; the row a write leaves
--   behind names a procedure of the row's own organization.
--   procedure_videos_select is unchanged.
--
--   Procedure comments (public.procedure_comments). procedure_comments_insert
--   keeps its two terms (the caller is a member of the organization, and the
--   author is the caller), swaps the manager role for categories:manage and
--   the procedures module, and adds that the procedure named is the row's
--   organization's. The read rule and the own-or-admin update and delete
--   rules are unchanged.
--
--   The procedure-videos bucket (storage.objects). An upload, an overwrite and
--   a removal ask categories:manage and the procedures module for the
--   organization named by the first folder of the object name. The first
--   folder is compared as text with the organizations the helpers return, so
--   a name whose first folder is not a uuid is refused (42501) and raises
--   nothing. procedure_videos_read is unchanged. The three rules are renamed
--   ("procedure-videos categories insert", "... update", "... delete").
--
-- Every rule is restated whole in USING and in WITH CHECK, with every column
-- of its own table qualified, and dropped and created, never altered. Rows
-- that already exist are not touched; a row the new terms would not accept
-- stays as it is (a change to it is judged by the new terms). Every privilege
-- is as it was: this file decides none, so the table privileges stay what
-- 0402 left them (the clean-up of unused write privileges belongs to the S9
-- line of work, and a command without a rule is refused by row security).
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight, two blocks (catalog reads; then the EXECUTE check, which
--      reads no catalog table): refuse (55000, hint s11d_preflight, nothing
--      applied) unless the helpers the rules call are the bodies this file
--      was written against (md5 of prosrc), SECURITY DEFINER, owned by
--      postgres, with the search_path set; set_default_bin is the body it
--      replaces, with its grants; row level security is on and not forced on
--      the five tables and on storage.objects; each table holds exactly the
--      rules this file replaces or keeps, and the bucket holds exactly its
--      four rules; none of the names this file creates exists; the triggers
--      and privileges of the five tables are as expected; and admin and
--      manager are exactly the roles that hold locations:manage and
--      categories:manage by default (the owner holds every permission by
--      role), so the change cannot leave a default role without them. A
--      second run stops here.
--   1. The lock prelude (LOCKS below).
--   2. The post-check, defined as a function in the session's temporary
--      schema (no table lock), before any rule statement.
--   3. The function, the rules on the five public tables, then their comments.
--   4. LAST (storage-policy-order guard): the bucket's rules, then the
--      post-check called by an UPDATE of storage.buckets that matches no row
--      (55000, hint s11d_postcheck): the five tables and the bucket hold
--      exactly the new rules, the helpers, triggers and privileges are
--      unchanged, set_default_bin is the new pinned body with its grants, and
--      the thirteen comments exist.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY, CREATE POLICY and COMMENT ON POLICY take ACCESS EXCLUSIVE on
-- public.bins, public.tags, public.procedures, public.procedure_videos,
-- public.procedure_comments and storage.objects, and through supautils (image
-- 17.6.1.166) ACCESS EXCLUSIVE on every existing table supautils.policy_grants
-- lists for this role (auth, storage and realtime tables, auth.users and
-- auth.sessions among them), as 0514 and later files measured. The video and
-- comment rules read public.procedures, which the prelude already holds. The
-- preflight deparses the rules inside a block that is always undone, whose
-- first statement takes ACCESS SHARE NOWAIT on the tables it opens, so it ends
-- holding no table lock. The prelude takes all the locks at once, NOWAIT,
-- retrying up to 40 times with a 50 to 150 ms pause that holds nothing, and no
-- later statement takes a new table lock: the file never waits while holding
-- one, so it cannot deadlock. CREATE OR REPLACE FUNCTION takes no table lock.
-- From the prelude to the commit (ms), reads of the locked tables, sign-ins,
-- token refreshes and storage and realtime requests wait for the hold.
-- lock_timeout 900ms bounds anything unforeseen.
-- scripts/db-concurrency/0573_migration_lock_footprint.sh measures all of
-- this. The file holds no trigger statement.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s11d_preflight or s11d_postcheck: drift, or a second run; nothing
-- applied. 55P03: busy after 40 attempts, or the 900 ms cap; nothing applied,
-- run it again. Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number (written against the stack at 0572). The number
-- appears in no function body or pinned text: the test finds the recorded
-- statements by the migration's name.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre_s11d$
declare
  v_bad      text := '';
  v_found    jsonb := '{}'::jsonb;
  v_defaults text;
  v_exist    text := '';
  v_trig     text;
  v_priv     text;
  r          record;
  -- The rules before this file, as the catalog deparses them (search_path
  -- 'public, extensions'): polname|polcmd|polpermissive|roles|using|check.
  v_bins_old  constant text := $q$bins_select|r|true|public|(EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = bins.organization_id) AND (m.accepted_at IS NOT NULL))))|-
bins_write|*|true|authenticated|( SELECT has_org_role(bins.organization_id, 'manager'::text) AS has_org_role)|(( SELECT has_org_role(bins.organization_id, 'manager'::text) AS has_org_role) AND ( SELECT warehouse_in_org(bins.warehouse_id, bins.organization_id) AS warehouse_in_org))$q$;
  v_tags_old  constant text := $q$tags_select|r|true|authenticated|( SELECT is_org_member(tags.organization_id) AS is_org_member)|-
tags_write|*|true|authenticated|( SELECT has_org_role(tags.organization_id, 'manager'::text) AS has_org_role)|( SELECT has_org_role(tags.organization_id, 'manager'::text) AS has_org_role)$q$;
  v_proc_old  constant text := $q$procedures_select|r|true|authenticated|( SELECT is_org_member(procedures.organization_id) AS is_org_member)|-
procedures_write|*|true|authenticated|( SELECT has_org_role(procedures.organization_id, 'manager'::text) AS has_org_role)|(( SELECT has_org_role(procedures.organization_id, 'manager'::text) AS has_org_role) AND ( SELECT warehouse_in_org(procedures.authoring_warehouse_id, procedures.organization_id) AS warehouse_in_org))$q$;
  v_vid_old   constant text := $q$procedure_videos_select|r|true|authenticated|( SELECT is_org_member(procedure_videos.organization_id) AS is_org_member)|-
procedure_videos_write|*|true|authenticated|( SELECT has_org_role(procedure_videos.organization_id, 'manager'::text) AS has_org_role)|( SELECT has_org_role(procedure_videos.organization_id, 'manager'::text) AS has_org_role)$q$;
  v_com_old   constant text := $q$procedure_comments_delete_own|d|true|authenticated|(( SELECT is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = auth.uid()) OR ( SELECT has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role)))|-
procedure_comments_insert|a|true|authenticated|-|(( SELECT is_org_member(procedure_comments.organization_id) AS is_org_member) AND (author_id = auth.uid()) AND ( SELECT has_org_role(procedure_comments.organization_id, 'manager'::text) AS has_org_role))
procedure_comments_select|r|true|authenticated|( SELECT is_org_member(procedure_comments.organization_id) AS is_org_member)|-
procedure_comments_update_own|w|true|authenticated|(( SELECT is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = auth.uid()) OR ( SELECT has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role)))|(( SELECT is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = auth.uid()) OR ( SELECT has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role)))$q$;
  v_obj_old   constant text := $q$procedure_videos_delete|d|true|authenticated|((bucket_id = 'procedure-videos'::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, 'manager'::text) AS has_org_role))|-
procedure_videos_insert|a|true|authenticated|-|((bucket_id = 'procedure-videos'::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, 'manager'::text) AS has_org_role))
procedure_videos_read|r|true|authenticated|((bucket_id = 'procedure-videos'::text) AND ( SELECT is_org_member(((storage.foldername(objects.name))[1])::uuid) AS is_org_member))|-
procedure_videos_update|w|true|authenticated|((bucket_id = 'procedure-videos'::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, 'manager'::text) AS has_org_role))|((bucket_id = 'procedure-videos'::text) AND ( SELECT has_org_role(((storage.foldername(objects.name))[1])::uuid, 'manager'::text) AS has_org_role))$q$;
  -- Select, insert, update and delete of anon, authenticated and service_role
  -- on the five tables, as the catalog reports them (procedure_comments has
  -- column grants for update, so the table-level update is false for the two
  -- API roles).
  v_priv_want constant text :=
    'anon.bins=tttt authenticated.bins=tttt service_role.bins=tttt '
    'anon.procedure_comments=ttft authenticated.procedure_comments=ttft service_role.procedure_comments=tttt '
    'anon.procedure_videos=tttt authenticated.procedure_videos=tttt service_role.procedure_videos=tttt '
    'anon.procedures=tttt authenticated.procedures=tttt service_role.procedures=tttt '
    'anon.tags=tttt authenticated.tags=tttt service_role.tags=tttt';
begin
  -- The helpers the rules call, and the function this file restates: the
  -- bodies this file was written against, definer, owned by postgres, the
  -- search_path they were written with. That authenticated may call them is
  -- checked in the next block, which reads no catalog table.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',                       '10422b29a6e15acd003d4f11ed28e90c', '{search_path=public}'),
        ('public.has_permission(uuid,text)',                     'cc0accdad7e2fdf4f88aa82aa887e85f', '{search_path=public}'),
        ('public.is_org_member(uuid)',                           '76492a6556e9f6a7c33d942aa9726f9f', '{search_path=public}'),
        ('public.module_enabled(uuid,text)',                     'df3260cbcd15f986798e5377d1e95dce', '{"search_path=public, pg_temp"}'),
        ('public.warehouse_in_org(uuid,uuid)',                   'f2be5534bb6d64be28a9ee2dacc3d46d', '{search_path=public}'),
        ('public.user_can_access_warehouse(uuid,uuid,text)',     '6b0d95acda0562cdf5d87ab8c1afad44', '{search_path=public}'),
        ('public.rls_orgs_with_permission(text)',                'c346a5c3447b75be554030c0e505a497', '{"search_path=\"\""}'),
        ('public.rls_orgs_with_module(text)',                    'ffe58d14e55e62bf5c8e98e67b1d3659', '{"search_path=\"\""}'),
        ('public.set_default_bin(uuid,uuid,text,uuid)',          'fab1d57b1e51b877cbbc35ab0d5f66f1', '{search_path=public}')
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
  -- set_default_bin's access list: the owner, the service role and authenticated.
  if (select p.proacl::text from pg_proc p where p.oid = to_regprocedure('public.set_default_bin(uuid,uuid,text,uuid)'))
       is distinct from '{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}' then
    v_bad := v_bad || ' public.set_default_bin(uuid,uuid,text,uuid) drifted (grants);';
  end if;

  -- Row level security is on and not forced on the five tables and on
  -- storage.objects.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.bins'), ('public.tags'), ('public.procedures'), ('public.procedure_videos'),
                   ('public.procedure_comments'), ('storage.objects')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The rules of the five tables and of the bucket, deparsed in a block that
  -- is always undone, with search_path pinned inside it, so the text does not
  -- depend on the session's search_path and nothing the block locks outlives
  -- it. The same block lists any name this file creates that already exists,
  -- and reads the roles that hold the two permissions by default. Variables
  -- keep their values when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    -- Deparsing a rule opens its table (ACCESS SHARE until this block is
    -- undone). Take the tables NOWAIT first, so that a table held ACCESS
    -- EXCLUSIVE by someone else fails this block at once (55P03, nothing
    -- applied) and the file never waits here holding a lock on another one.
    lock table only public.bins, public.tags, public.procedures, public.procedure_videos,
                    public.procedure_comments, storage.objects
      in access share mode nowait;
    for r in
      select c.relname::text as tbl,
             string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                        || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                              from unnest(pol.polroles) x)
                        || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                        || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                        E'\n' order by pol.polname collate "C") as pols
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
       where pol.polrelid in (to_regclass('public.bins'), to_regclass('public.tags'), to_regclass('public.procedures'),
                              to_regclass('public.procedure_videos'), to_regclass('public.procedure_comments'))
          or (pol.polrelid = to_regclass('storage.objects')
              and (pol.polname like 'procedure%'
                   or pg_get_expr(pol.polqual, pol.polrelid) like '%procedure-videos%'
                   or pg_get_expr(pol.polwithcheck, pol.polrelid) like '%procedure-videos%'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    select coalesce(string_agg(c.relname::text || '.' || pol.polname, ', ' order by c.relname::text, pol.polname collate "C"), '')
      into v_exist
      from pg_policy pol
      join pg_class c on c.oid = pol.polrelid
     where (pol.polrelid = to_regclass('public.bins') and pol.polname in ('bins_insert', 'bins_update', 'bins_delete'))
        or (pol.polrelid = to_regclass('public.tags') and pol.polname in ('tags_insert', 'tags_update', 'tags_delete'))
        or (pol.polrelid = to_regclass('public.procedures')
            and pol.polname in ('procedures_insert', 'procedures_update', 'procedures_delete'))
        or (pol.polrelid = to_regclass('public.procedure_videos')
            and pol.polname in ('procedure_videos_insert', 'procedure_videos_update', 'procedure_videos_delete'))
        or (pol.polrelid = to_regclass('storage.objects')
            and pol.polname in ('procedure-videos categories insert', 'procedure-videos categories update',
                                'procedure-videos categories delete'));
    select string_agg(d.permission || '=' || d.roles, ' ' order by d.permission collate "C")
      into v_defaults
      from (select permission, string_agg(role, ',' order by role collate "C") as roles
              from public.role_default_permissions
             where permission in ('locations:manage', 'categories:manage')
             group by permission) d;
    raise exception using errcode = 'XS11D', message = 'undo';
  exception when sqlstate 'XS11D' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('bins', v_bins_old), ('tags', v_tags_old), ('procedures', v_proc_old),
                   ('procedure_videos', v_vid_old), ('procedure_comments', v_com_old), ('objects', v_obj_old)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' %s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;
  if v_exist <> '' then
    v_bad := v_bad || format(' new_rules exists (%s);', v_exist);
  end if;

  -- The lock-out guard: the roles that hold locations:manage and
  -- categories:manage by default are admin and manager, and the owner has no
  -- default row of its own (it holds every permission by role). The rules ask
  -- these permissions, so a different set would change who keeps them.
  if v_defaults is distinct from 'categories:manage=admin,manager locations:manage=admin,manager' then
    v_bad := v_bad || format(' role_default_permissions drifted (locations:manage and categories:manage defaults %s);',
                             coalesce(v_defaults, 'none'));
  end if;

  -- The triggers of the five tables.
  for r in
    select v.tbl, v.want, (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                             from pg_trigger t
                            where t.tgrelid = to_regclass(v.tbl) and not t.tgisinternal) as got
      from (values
        ('public.bins', 'bins_updated_at:O,trg_zz_bins_organization_fixed:O'),
        ('public.tags', null),
        ('public.procedures', 'procedures_set_updated_at:O'),
        ('public.procedure_videos', null),
        ('public.procedure_comments', null)
      ) v(tbl, want)
  loop
    if r.got is distinct from r.want then
      v_trig := coalesce(v_trig, '') || format(' %s: %s;', r.tbl, coalesce(r.got, 'none'));
    end if;
  end loop;
  if v_trig is not null then
    v_bad := v_bad || ' triggers drifted (' || v_trig || ');';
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
         (values ('bins'), ('tags'), ('procedures'), ('procedure_videos'), ('procedure_comments')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's11d_preflight:%', v_bad using errcode = '55000', hint = 's11d_preflight';
  end if;
end
$pre_s11d$;

-- The preflight's second part: authenticated may call each helper (the rules
-- run as the writer). The block above has found every one of them.
do $pre_s11d$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.has_org_role(uuid,text)',
    'public.has_permission(uuid,text)',
    'public.is_org_member(uuid)',
    'public.module_enabled(uuid,text)',
    'public.warehouse_in_org(uuid,uuid)',
    'public.user_can_access_warehouse(uuid,uuid,text)',
    'public.rls_orgs_with_permission(text)',
    'public.rls_orgs_with_module(text)',
    'public.set_default_bin(uuid,uuid,text,uuid)']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's11d_preflight:%', v_bad using errcode = '55000', hint = 's11d_preflight';
  end if;
end
$pre_s11d$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * the five tables and storage.objects: ACCESS EXCLUSIVE (their rule
--     statements);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock_s11d$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.bins, public.tags, public.procedures, public.procedure_videos,
                       public.procedure_comments, storage.objects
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
end $lock_s11d$;

-- ═══ 2. The post-check, defined here and called by step 4 ═════════════════
-- The storage-policy-order guard allows nothing but rule statements, bucket
-- statements and RESET after the first storage.objects rule statement, so the
-- post-check is a function in the session's temporary schema (no table lock),
-- defined before the rules and called by the last statement of the file.
create function pg_temp.post_s11d()
returns boolean
language plpgsql
as $post_s11d$
declare
  v_bad      text := '';
  v_found    jsonb := '{}'::jsonb;
  v_defaults text;
  v_priv     text;
  v_trig     text;
  r          record;
  v_bins_new  constant text := $q$bins_delete|d|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))|-
bins_insert|a|true|authenticated|-|((organization_id IN ( SELECT rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT warehouse_in_org(bins.warehouse_id, bins.organization_id) AS warehouse_in_org) AND ( SELECT user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))
bins_select|r|true|public|(EXISTS ( SELECT 1
   FROM organization_members m
  WHERE ((m.user_id = auth.uid()) AND (m.organization_id = bins.organization_id) AND (m.accepted_at IS NOT NULL))))|-
bins_update|w|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))|((organization_id IN ( SELECT rls_orgs_with_permission('locations:manage'::text) AS rls_orgs_with_permission)) AND ( SELECT warehouse_in_org(bins.warehouse_id, bins.organization_id) AS warehouse_in_org) AND ( SELECT user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write'::text) AS user_can_access_warehouse))$q$;
  v_tags_new  constant text := $q$tags_delete|d|true|authenticated|(organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission))|-
tags_insert|a|true|authenticated|-|(organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission))
tags_select|r|true|authenticated|( SELECT is_org_member(tags.organization_id) AS is_org_member)|-
tags_update|w|true|authenticated|(organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission))|(organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission))$q$;
  v_proc_new  constant text := $q$procedures_delete|d|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)))|-
procedures_insert|a|true|authenticated|-|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND ( SELECT warehouse_in_org(procedures.authoring_warehouse_id, procedures.organization_id) AS warehouse_in_org))
procedures_select|r|true|authenticated|( SELECT is_org_member(procedures.organization_id) AS is_org_member)|-
procedures_update|w|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)))|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND ( SELECT warehouse_in_org(procedures.authoring_warehouse_id, procedures.organization_id) AS warehouse_in_org))$q$;
  v_vid_new   constant text := $q$procedure_videos_delete|d|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)))|-
procedure_videos_insert|a|true|authenticated|-|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1
   FROM procedures p
  WHERE ((p.id = procedure_videos.procedure_id) AND (p.organization_id = procedure_videos.organization_id)))))
procedure_videos_select|r|true|authenticated|( SELECT is_org_member(procedure_videos.organization_id) AS is_org_member)|-
procedure_videos_update|w|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)))|((organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1
   FROM procedures p
  WHERE ((p.id = procedure_videos.procedure_id) AND (p.organization_id = procedure_videos.organization_id)))))$q$;
  v_com_new   constant text := $q$procedure_comments_delete_own|d|true|authenticated|(( SELECT is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = auth.uid()) OR ( SELECT has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role)))|-
procedure_comments_insert|a|true|authenticated|-|(( SELECT is_org_member(procedure_comments.organization_id) AS is_org_member) AND (author_id = auth.uid()) AND (organization_id IN ( SELECT rls_orgs_with_permission('categories:manage'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('procedures'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1
   FROM procedures p
  WHERE ((p.id = procedure_comments.procedure_id) AND (p.organization_id = procedure_comments.organization_id)))))
procedure_comments_select|r|true|authenticated|( SELECT is_org_member(procedure_comments.organization_id) AS is_org_member)|-
procedure_comments_update_own|w|true|authenticated|(( SELECT is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = auth.uid()) OR ( SELECT has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role)))|(( SELECT is_org_member(procedure_comments.organization_id) AS is_org_member) AND ((author_id = auth.uid()) OR ( SELECT has_org_role(procedure_comments.organization_id, 'admin'::text) AS has_org_role)))$q$;
  v_obj_new   constant text := $q$procedure-videos categories delete|d|true|authenticated|((bucket_id = 'procedure-videos'::text) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_permission('categories:manage'::text) o(o))) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_module('procedures'::text) o(o))))|-
procedure-videos categories insert|a|true|authenticated|-|((bucket_id = 'procedure-videos'::text) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_permission('categories:manage'::text) o(o))) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_module('procedures'::text) o(o))))
procedure-videos categories update|w|true|authenticated|((bucket_id = 'procedure-videos'::text) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_permission('categories:manage'::text) o(o))) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_module('procedures'::text) o(o))))|((bucket_id = 'procedure-videos'::text) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_permission('categories:manage'::text) o(o))) AND ((storage.foldername(name))[1] IN ( SELECT (o.o)::text AS o
   FROM rls_orgs_with_module('procedures'::text) o(o))))
procedure_videos_read|r|true|authenticated|((bucket_id = 'procedure-videos'::text) AND ( SELECT is_org_member(((storage.foldername(objects.name))[1])::uuid) AS is_org_member))|-$q$;
  v_priv_want constant text :=
    'anon.bins=tttt authenticated.bins=tttt service_role.bins=tttt '
    'anon.procedure_comments=ttft authenticated.procedure_comments=ttft service_role.procedure_comments=tttt '
    'anon.procedure_videos=tttt authenticated.procedure_videos=tttt service_role.procedure_videos=tttt '
    'anon.procedures=tttt authenticated.procedures=tttt service_role.procedures=tttt '
    'anon.tags=tttt authenticated.tags=tttt service_role.tags=tttt';
begin
  -- The rules: the new text on the five tables and the bucket.
  begin
    perform set_config('search_path', 'public, extensions', true);
    for r in
      select c.relname::text as tbl,
             string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                        || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                              from unnest(pol.polroles) x)
                        || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                        || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'),
                        E'\n' order by pol.polname collate "C") as pols
        from pg_policy pol
        join pg_class c on c.oid = pol.polrelid
       where pol.polrelid in (to_regclass('public.bins'), to_regclass('public.tags'), to_regclass('public.procedures'),
                              to_regclass('public.procedure_videos'), to_regclass('public.procedure_comments'))
          or (pol.polrelid = to_regclass('storage.objects')
              and (pol.polname like 'procedure%'
                   or pg_get_expr(pol.polqual, pol.polrelid) like '%procedure-videos%'
                   or pg_get_expr(pol.polwithcheck, pol.polrelid) like '%procedure-videos%'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    select string_agg(d.permission || '=' || d.roles, ' ' order by d.permission collate "C")
      into v_defaults
      from (select permission, string_agg(role, ',' order by role collate "C") as roles
              from public.role_default_permissions
             where permission in ('locations:manage', 'categories:manage')
             group by permission) d;
    raise exception using errcode = 'XS11D', message = 'undo';
  exception when sqlstate 'XS11D' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('bins', v_bins_new), ('tags', v_tags_new), ('procedures', v_proc_new),
                   ('procedure_videos', v_vid_new), ('procedure_comments', v_com_new), ('objects', v_obj_new)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' %s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;
  if v_defaults is distinct from 'categories:manage=admin,manager locations:manage=admin,manager' then
    v_bad := v_bad || ' role_default_permissions drifted;';
  end if;

  -- The comments (public tables only; storage.objects takes none).
  if (select count(*)
        from pg_policy pol
       where pol.polrelid in (to_regclass('public.bins'), to_regclass('public.tags'), to_regclass('public.procedures'),
                              to_regclass('public.procedure_videos'), to_regclass('public.procedure_comments'))
         and obj_description(pol.oid, 'pg_policy') like 'S11-D:%') <> 13 then
    v_bad := v_bad || ' comments drifted;';
  end if;

  -- The helpers, unchanged; set_default_bin, the new body with its grants.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',                       '10422b29a6e15acd003d4f11ed28e90c', '{search_path=public}'),
        ('public.has_permission(uuid,text)',                     'cc0accdad7e2fdf4f88aa82aa887e85f', '{search_path=public}'),
        ('public.is_org_member(uuid)',                           '76492a6556e9f6a7c33d942aa9726f9f', '{search_path=public}'),
        ('public.module_enabled(uuid,text)',                     'df3260cbcd15f986798e5377d1e95dce', '{"search_path=public, pg_temp"}'),
        ('public.warehouse_in_org(uuid,uuid)',                   'f2be5534bb6d64be28a9ee2dacc3d46d', '{search_path=public}'),
        ('public.user_can_access_warehouse(uuid,uuid,text)',     '6b0d95acda0562cdf5d87ab8c1afad44', '{search_path=public}'),
        ('public.rls_orgs_with_permission(text)',                'c346a5c3447b75be554030c0e505a497', '{"search_path=\"\""}'),
        ('public.rls_orgs_with_module(text)',                    'ffe58d14e55e62bf5c8e98e67b1d3659', '{"search_path=\"\""}'),
        ('public.set_default_bin(uuid,uuid,text,uuid)',          '6d5cf06bda33ede5b0d71b4888175626', '{search_path=public}')
      ) v(sig, want, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null
       or r.got <> r.want or not r.prosecdef or r.owner <> 'postgres'
       or r.gotcfg is distinct from r.cfg then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
  end loop;
  if (select p.proacl::text from pg_proc p where p.oid = to_regprocedure('public.set_default_bin(uuid,uuid,text,uuid)'))
       is distinct from '{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}' then
    v_bad := v_bad || ' public.set_default_bin(uuid,uuid,text,uuid) drifted (grants);';
  end if;

  -- Row level security as before.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.bins'), ('public.tags'), ('public.procedures'), ('public.procedure_videos'),
                   ('public.procedure_comments'), ('storage.objects')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The triggers, as before.
  for r in
    select v.tbl, v.want, (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                             from pg_trigger t
                            where t.tgrelid = to_regclass(v.tbl) and not t.tgisinternal) as got
      from (values
        ('public.bins', 'bins_updated_at:O,trg_zz_bins_organization_fixed:O'),
        ('public.tags', null),
        ('public.procedures', 'procedures_set_updated_at:O'),
        ('public.procedure_videos', null),
        ('public.procedure_comments', null)
      ) v(tbl, want)
  loop
    if r.got is distinct from r.want then
      v_trig := coalesce(v_trig, '') || format(' %s: %s;', r.tbl, coalesce(r.got, 'none'));
    end if;
  end loop;
  if v_trig is not null then
    v_bad := v_bad || ' triggers drifted (' || v_trig || ');';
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
         (values ('bins'), ('tags'), ('procedures'), ('procedure_videos'), ('procedure_comments')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's11d_postcheck:%', v_bad using errcode = '55000', hint = 's11d_postcheck';
  end if;
  return false;
end
$post_s11d$;

-- ═══ 3. The function, the rules on the five public tables ═════════════════
-- ═══ 2a. set_default_bin ════════════════════════════════════════════════════
-- Only the gate changes: the manager role is replaced by locations:manage for
-- the organization and write access to the warehouse, the two terms the bin
-- rules ask. The two updates are as they were, word for word. The function
-- stays SECURITY DEFINER with its search_path and its grants (CREATE OR
-- REPLACE keeps them).
create or replace function public.set_default_bin(
  p_organization_id uuid,
  p_warehouse_id    uuid,
  p_bin_type        text,
  p_bin_id          uuid
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  -- Permission gate: the caller holds locations:manage for this org and may
  -- write this warehouse. has_permission and user_can_access_warehouse read
  -- the membership of auth.uid(), so this is safe to call from RLS-bypassed
  -- contexts.
  if not public.has_permission(p_organization_id, 'locations:manage')
     or not public.user_can_access_warehouse(auth.uid(), p_warehouse_id, 'write') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- B7: only clear `is_default` on ACTIVE rows. Archived rows are
  -- already excluded from the (warehouse_id, bin_type) WHERE-default
  -- unique index anyway, but the service used to clear them too and
  -- would write a no-op UPDATE on archived rows. Scoping the clear to
  -- 'active' is the correct semantics.
  update public.bins
     set is_default = false,
         updated_at = now()
   where organization_id = p_organization_id
     and warehouse_id    = p_warehouse_id
     and bin_type        = p_bin_type
     and is_default      = true
     and status          = 'active'
     and id              <> p_bin_id;

  -- Set the requested bin as default. Idempotent.
  update public.bins
     set is_default = true,
         updated_at = now()
   where organization_id = p_organization_id
     and id              = p_bin_id
     and warehouse_id    = p_warehouse_id
     and bin_type        = p_bin_type
     and status          = 'active';
end;
$$;


-- ═══ 2b. bins ═══════════════════════════════════════════════════════════════
-- The warehouse of the row is the organization's (warehouse_in_org, as the
-- rule for all commands asked) and the member may write that warehouse
-- (user_can_access_warehouse, op 'write': owner, admin and manager always;
-- staff by assignment; viewers never). bins_select is unchanged.
drop policy if exists bins_write on public.bins;

create policy bins_insert on public.bins
  for insert to authenticated
  with check (
    bins.organization_id in (select public.rls_orgs_with_permission('locations:manage'))
    and ( select public.warehouse_in_org(bins.warehouse_id, bins.organization_id) )
    and ( select public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write') )
  );

create policy bins_update on public.bins
  for update to authenticated
  using (
    bins.organization_id in (select public.rls_orgs_with_permission('locations:manage'))
    and ( select public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write') )
  )
  with check (
    bins.organization_id in (select public.rls_orgs_with_permission('locations:manage'))
    and ( select public.warehouse_in_org(bins.warehouse_id, bins.organization_id) )
    and ( select public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write') )
  );

create policy bins_delete on public.bins
  for delete to authenticated
  using (
    bins.organization_id in (select public.rls_orgs_with_permission('locations:manage'))
    and ( select public.user_can_access_warehouse(auth.uid(), bins.warehouse_id, 'write') )
  );

-- ═══ 2c. tags ═══════════════════════════════════════════════════════════════
-- tags_select is unchanged (every member of the organization).
drop policy if exists tags_write on public.tags;

create policy tags_insert on public.tags
  for insert to authenticated
  with check (
    tags.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
  );

create policy tags_update on public.tags
  for update to authenticated
  using (
    tags.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
  )
  with check (
    tags.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
  );

create policy tags_delete on public.tags
  for delete to authenticated
  using (
    tags.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
  );

-- ═══ 2d. procedures ═════════════════════════════════════════════════════════
-- categories:manage and the procedures module. The guard of 0203 is kept: the
-- authoring warehouse (NULL allowed) is the organization's, in the rows a
-- write leaves behind. procedures_select is unchanged.
drop policy if exists procedures_write on public.procedures;

create policy procedures_insert on public.procedures
  for insert to authenticated
  with check (
    procedures.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedures.organization_id in (select public.rls_orgs_with_module('procedures'))
    and ( select public.warehouse_in_org(procedures.authoring_warehouse_id, procedures.organization_id) )
  );

create policy procedures_update on public.procedures
  for update to authenticated
  using (
    procedures.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedures.organization_id in (select public.rls_orgs_with_module('procedures'))
  )
  with check (
    procedures.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedures.organization_id in (select public.rls_orgs_with_module('procedures'))
    and ( select public.warehouse_in_org(procedures.authoring_warehouse_id, procedures.organization_id) )
  );

create policy procedures_delete on public.procedures
  for delete to authenticated
  using (
    procedures.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedures.organization_id in (select public.rls_orgs_with_module('procedures'))
  );

-- ═══ 2e. procedure_videos ═══════════════════════════════════════════════════
-- The same two terms, and a row's procedure is a procedure of the row's own
-- organization (read under the member's own rules: procedures_select). Rows a
-- member removes or changes are judged by the first two terms alone in USING.
drop policy if exists procedure_videos_write on public.procedure_videos;

create policy procedure_videos_insert on public.procedure_videos
  for insert to authenticated
  with check (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (
      select 1 from public.procedures p
       where p.id = procedure_videos.procedure_id
         and p.organization_id = procedure_videos.organization_id
    )
  );

create policy procedure_videos_update on public.procedure_videos
  for update to authenticated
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
  );

create policy procedure_videos_delete on public.procedure_videos
  for delete to authenticated
  using (
    procedure_videos.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_videos.organization_id in (select public.rls_orgs_with_module('procedures'))
  );

-- ═══ 2f. procedure_comments ═════════════════════════════════════════════════
-- The insert rule keeps its two terms (a member of the organization, and the
-- author is the caller) and swaps the manager role for categories:manage and
-- the procedures module, and adds that the procedure is the organization's.
-- The own-or-admin update and delete rules and the read rule are unchanged.
drop policy if exists procedure_comments_insert on public.procedure_comments;

create policy procedure_comments_insert on public.procedure_comments
  for insert to authenticated
  with check (
    ( select public.is_org_member(procedure_comments.organization_id) )
    and procedure_comments.author_id = auth.uid()
    and procedure_comments.organization_id in (select public.rls_orgs_with_permission('categories:manage'))
    and procedure_comments.organization_id in (select public.rls_orgs_with_module('procedures'))
    and exists (
      select 1 from public.procedures p
       where p.id = procedure_comments.procedure_id
         and p.organization_id = procedure_comments.organization_id
    )
  );

-- ═══ 2g. Comments ═══════════════════════════════════════════════════════════
comment on policy bins_insert on public.bins is
  'S11-D: a member who holds locations:manage and may write the warehouse adds a bin; the warehouse named is the organization''s.';
comment on policy bins_update on public.bins is
  'S11-D: a member who holds locations:manage and may write the bin''s warehouse changes a bin; the changed row names a warehouse of the organization that the member may write.';
comment on policy bins_delete on public.bins is
  'S11-D: a member who holds locations:manage and may write the bin''s warehouse removes a bin.';
comment on policy tags_insert on public.tags is
  'S11-D: a member who holds categories:manage adds a tag to their organization.';
comment on policy tags_update on public.tags is
  'S11-D: a member who holds categories:manage changes a tag of their organization.';
comment on policy tags_delete on public.tags is
  'S11-D: a member who holds categories:manage removes a tag of their organization.';
comment on policy procedures_insert on public.procedures is
  'S11-D: a member who holds categories:manage adds a procedure while the procedures module is on; the authoring warehouse named is the organization''s.';
comment on policy procedures_update on public.procedures is
  'S11-D: a member who holds categories:manage changes or archives a procedure while the procedures module is on; the changed row names a warehouse of the organization.';
comment on policy procedures_delete on public.procedures is
  'S11-D: a member who holds categories:manage removes a procedure while the procedures module is on.';
comment on policy procedure_videos_insert on public.procedure_videos is
  'S11-D: a member who holds categories:manage adds a procedure video while the procedures module is on; the procedure named is the organization''s.';
comment on policy procedure_videos_update on public.procedure_videos is
  'S11-D: a member who holds categories:manage changes a procedure video while the procedures module is on; the changed row names a procedure of the organization.';
comment on policy procedure_videos_delete on public.procedure_videos is
  'S11-D: a member who holds categories:manage removes a procedure video while the procedures module is on.';
comment on policy procedure_comments_insert on public.procedure_comments is
  'S11-D: a member who holds categories:manage writes a procedure comment under their own name while the procedures module is on; the procedure named is the organization''s.';

-- ═══ 3. LAST: the procedure-videos bucket (storage-policy-order guard) ══════
-- The first folder of the name is the organization. It is compared as text,
-- so a name whose first folder is not a uuid is refused and raises nothing.
-- procedure_videos_read is unchanged. No COMMENT ON POLICY: storage.objects
-- belongs to the storage admin (0381).
drop policy if exists procedure_videos_insert on storage.objects;
drop policy if exists procedure_videos_update on storage.objects;
drop policy if exists procedure_videos_delete on storage.objects;

create policy "procedure-videos categories insert" on storage.objects
  for insert to authenticated
  with check (
    objects.bucket_id = 'procedure-videos'
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('categories:manage') o)
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('procedures') o)
  );

create policy "procedure-videos categories update" on storage.objects
  for update to authenticated
  using (
    objects.bucket_id = 'procedure-videos'
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('categories:manage') o)
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('procedures') o)
  )
  with check (
    objects.bucket_id = 'procedure-videos'
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('categories:manage') o)
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('procedures') o)
  );

create policy "procedure-videos categories delete" on storage.objects
  for delete to authenticated
  using (
    objects.bucket_id = 'procedure-videos'
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_permission('categories:manage') o)
    and (storage.foldername(objects.name))[1] in (select o::text from public.rls_orgs_with_module('procedures') o)
  );


-- ═══ 4. Post-check call (the function of step 2) ═══════════════════════════
-- Refuses (55000, hint s11d_postcheck, nothing applied) unless the five tables
-- hold exactly the new rules, the bucket holds its read rule and the three new
-- ones, the helpers, triggers and privileges are unchanged, set_default_bin is
-- the pinned body with its grants and the thirteen comments exist. An UPDATE of
-- storage.buckets that matches no row: the function returns false, or raises.
-- It takes no table lock the prelude did not take (storage.buckets is among the
-- tables supautils.policy_grants lists) and writes no row.
update storage.buckets set public = public where id = 'procedure-videos' and pg_temp.post_s11d();

reset lock_timeout;
