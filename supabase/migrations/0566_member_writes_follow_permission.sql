-- NNNN_member_writes_follow_permission.sql
--
-- Membership write rules follow the app's checks. Two row level security
-- rules of organization_members are dropped and created again, and one
-- function with one trigger is added. No row of any table changes, and no
-- table, column or privilege is created, changed or dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- Each write below asks the database for the same permission the app asks
-- before it (services/team.ts), on top of the role the rule already asked
-- for. The owner, and an owner-level Act-as seat, hold every permission by
-- role. Members below admin write nothing here, with or without the
-- permission: the role floor stays. Reads are as they were.
--   organization_members_update  FOR UPDATE TO authenticated
--     USING and WITH CHECK  admin and (members:update_role or members:invite)
--                 The rule cannot see which column changes, so it asks
--                 either of the two permissions the app asks for the three
--                 columns an admin may change; the trigger below asks the
--                 right one for each column.
--   organization_members_delete  FOR DELETE TO authenticated
--     USING       the member's own row, or admin and members:remove
--   _guard_organization_member_permissions  and its trigger
--                 trg_zz_organization_members_permission_guard, BEFORE
--                 UPDATE per row, for anon and authenticated only (the
--                 service role, the table's owner and SECURITY DEFINER code
--                 pass untouched): a change of role or is_delivery_driver
--                 needs members:update_role, a change of all_warehouses
--                 needs members:invite. Raises 42501 with a plain sentence.
-- organization_members_insert is not touched: it is not in use (0473 revoked
-- the INSERT privilege from both API roles and a trigger refuses their rows),
-- and no web or phone path inserts a membership with a person's own token.
-- Each rule is restated whole in USING and in WITH CHECK, with every column
-- of its own table qualified, and dropped and created, never altered. The
-- 0393 guard on this table and its pins are not touched.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- Decided here: none is changed. The file holds no GRANT, no ALTER DEFAULT
-- PRIVILEGES and no REVOKE on a table. Its one REVOKE is on the new function:
-- EXECUTE for public, anon, authenticated and service_role (a trigger needs
-- no EXECUTE by its caller). The privilege checks read select, insert, update
-- and delete only, so the queued clean-up of TRUNCATE, REFERENCES, TRIGGER
-- and MAINTAIN may land before or after this file.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight, two blocks (catalog reads and role_default_permissions in an
--      always-undone sub-block; then the EXECUTE check, which reads no
--      catalog table): refuse (55000, hint s61b_preflight, nothing applied)
--      unless the helpers the rules and the function call and the functions
--      the table's triggers run are the bodies this file was written against
--      (md5 of prosrc, SECURITY DEFINER or not, owner postgres, search_path
--      as pinned, executable by authenticated where the rules call them); row
--      level security is on and not forced; the table holds exactly the rules
--      and triggers this file replaces or keeps; the privileges are as
--      expected; the function and its trigger do not exist yet; and the admin
--      role holds members:update_role, members:invite and members:remove by
--      default (the lock-out guard: without them every admin would lose the
--      write). A second run stops here.
--   1. The lock prelude (LOCKS below).
--   2. The two rules; the function, its REVOKE and its trigger; the comments.
--   3. Post-check (55000, hint s61b_postcheck): the table holds exactly the
--      new rules, the helpers and privileges are as expected, the function
--      has its posture and body, the trigger its definition, the comments
--      exist.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY, CREATE POLICY, COMMENT ON POLICY and CREATE TRIGGER take
-- ACCESS EXCLUSIVE on organization_members, which almost every membership
-- check reads, and through supautils ACCESS EXCLUSIVE on every existing table
-- supautils.policy_grants lists for this role (auth, storage and realtime
-- tables, auth.users and auth.sessions among them), as 0514, 0539 and 0541
-- measured. The prelude takes every lock at once, NOWAIT, retrying up to 40
-- times with a 50 to 150 ms pause that holds nothing, and no later statement
-- takes a new table lock: the file never waits while holding one, so it
-- cannot deadlock. The hold is milliseconds; readers wait for it.
-- lock_timeout 900ms bounds anything unforeseen. The trigger is made with
-- CREATE OR REPLACE TRIGGER, never DROP TRIGGER (under supautils a DROP
-- TRIGGER locks the auth, storage and realtime tables, 0373). The matching
-- lock footprint script is scripts/db-concurrency/NNNN_migration_lock_footprint.sh.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s61b_preflight or s61b_postcheck: drift, or a second run; nothing
-- applied. 55P03: busy after 40 attempts, or the 900 ms cap; nothing applied,
-- run it again. Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number. The other triggers on this table that act
-- on role changes and removals (0393, 0473, 0515, 0467) are pinned and not
-- touched.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre_s61b$
declare
  v_bad     text := '';
  v_found   text;
  v_defs    integer[];
  v_priv    text;
  r         record;
  -- The rules before this file, as the catalog deparses them (search_path
  -- 'public, extensions'): polname|polcmd|polpermissive|roles|using|check.
  v_members_old constant text := E'organization_members_delete|d|true|authenticated|((user_id = auth.uid()) OR ( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role))|-\norganization_members_insert|a|true|authenticated|-|( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role)\norganization_members_select|r|true|authenticated|( SELECT is_org_member(organization_members.organization_id) AS is_org_member)|-\norganization_members_update|w|true|authenticated|( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role)|( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role)';
  v_priv_want constant text :=
    'anon.organization_members=tftt authenticated.organization_members=tftt service_role.organization_members=tttt';
begin
  for r in
    select v.sig, v.want, v.definer, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',     '10422b29a6e15acd003d4f11ed28e90c', true,  array['search_path=public']),
        ('public.has_permission(uuid,text)',   'cc0accdad7e2fdf4f88aa82aa887e85f', true,  array['search_path=public']),
        ('public.is_org_member(uuid)',         '76492a6556e9f6a7c33d942aa9726f9f', true,  array['search_path=public']),
        ('public._guard_organization_member_changes()', 'b48c165e5ff1ae0e8bbf159ab97c0d42', true, array['search_path=public']),
        ('public.tg_membership_rows_added_by_server()', '55e3edc02cb3bccdf9c0fa97a3c10555', false, array['search_path=""']),
        ('public.tg_record_member_role_change()', '01c462764e39a56b9b7fd5a7490e5cfd', true, array['search_path=""']),
        ('public.tg_organization_members_release_open_work()', '06e2bbe565d5cc078ba2861777b38c11', true, array['search_path=public, pg_temp', 'lock_timeout=5s'])
      ) v(sig, want, definer, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null then
      v_bad := v_bad || format(' %s missing;', r.sig);
    elsif r.got <> r.want or r.prosecdef is distinct from r.definer or r.owner <> 'postgres'
          or r.proconfig is distinct from r.cfg then
      v_bad := v_bad || format(' %s drifted (md5 %s, definer %s, owner %s, config %s);',
                               r.sig, r.got, r.prosecdef, r.owner, r.proconfig);
    end if;
  end loop;

  -- The function this file adds does not exist yet.
  if to_regprocedure('public._guard_organization_member_permissions()') is not null then
    v_bad := v_bad || ' public._guard_organization_member_permissions() exists;';
  end if;

  -- Row level security is on and not forced.
  for r in
    select c.relrowsecurity, c.relforcerowsecurity
      from pg_class c where c.oid = to_regclass('public.organization_members')
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || ' public.organization_members(rls) drifted;';
    end if;
  end loop;
  if to_regclass('public.organization_members') is null then
    v_bad := v_bad || ' public.organization_members missing;';
  end if;

  -- The rules, deparsed in a block that is always undone, with search_path
  -- pinned inside it, so the text does not depend on the session's
  -- search_path and nothing the block locks outlives it. The same block
  -- counts the default permission rows. Variables keep their values when the
  -- block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('public.organization_members');
    select array[
             count(*) filter (where d.role = 'admin' and d.permission = 'members:update_role'),
             count(*) filter (where d.role = 'admin' and d.permission = 'members:invite'),
             count(*) filter (where d.role = 'admin' and d.permission = 'members:remove')]::integer[]
      into v_defs
      from public.role_default_permissions d;
    raise exception using errcode = 'XX61B', message = 'undo';
  exception when sqlstate 'XX61B' then
    null;
  end;
  if v_found is distinct from v_members_old then
    v_bad := v_bad || format(' public.organization_members(policies) drifted (found md5 %s);', coalesce(md5(v_found), 'none'));
  end if;

  -- The lock-out guard: the admin role holds members:update_role,
  -- members:invite and members:remove by default.
  if v_defs is distinct from array[1, 1, 1] then
    v_bad := v_bad || format(' role_default_permissions drifted (found %s);', v_defs);
  end if;

  -- The triggers of the table.
  select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
    into v_found
    from pg_trigger t
   where t.tgrelid = to_regclass('public.organization_members') and not t.tgisinternal;
  if v_found is distinct from 'organization_members_role_guard:O,trg_organization_members_release_open_work:O,trg_zz_forget_draw_scope:O,trg_zz_organization_members_added_by_server:O,trg_zz_record_member_flags_changed:O,trg_zz_record_member_removed:O,trg_zz_record_member_role_change:O' then
    v_bad := v_bad || format(' triggers drifted (public.organization_members: %s);', coalesce(v_found, 'none'));
  end if;

  -- The privileges (this file changes none). Select, insert, update and
  -- delete only: the maintenance set (TRUNCATE, REFERENCES, TRIGGER,
  -- MAINTAIN) is not read, so its clean-up may come before or after.
  select string_agg(r2.role || '.organization_members='
                    || case when has_table_privilege(r2.role, 'public.organization_members', 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_members', 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_members', 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_members', 'delete') then 't' else 'f' end,
                    ' ' order by r2.role)
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's61b_preflight:%', v_bad using errcode = '55000', hint = 's61b_preflight';
  end if;
end
$pre_s61b$;

-- The preflight's second part: authenticated may call each helper (the rules
-- and the function run as the writer). The block above has found every one
-- of them.
do $pre_s61b$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.has_org_role(uuid,text)',
    'public.has_permission(uuid,text)',
    'public.is_org_member(uuid)']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's61b_preflight:%', v_bad using errcode = '55000', hint = 's61b_preflight';
  end if;
end
$pre_s61b$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * organization_members: ACCESS EXCLUSIVE (rules, trigger, comments);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock_s61b$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.organization_members in access exclusive mode nowait;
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
end $lock_s61b$;

-- ═══ 2a. The two rules ══════════════════════════════════════════════════════
drop policy if exists organization_members_update on public.organization_members;
create policy organization_members_update on public.organization_members
  for update to authenticated
  using (
    ( select public.has_org_role(organization_members.organization_id, 'admin') )
    and (
      ( select public.has_permission(organization_members.organization_id, 'members:update_role') )
      or ( select public.has_permission(organization_members.organization_id, 'members:invite') )
    )
  )
  with check (
    ( select public.has_org_role(organization_members.organization_id, 'admin') )
    and (
      ( select public.has_permission(organization_members.organization_id, 'members:update_role') )
      or ( select public.has_permission(organization_members.organization_id, 'members:invite') )
    )
  );

drop policy if exists organization_members_delete on public.organization_members;
create policy organization_members_delete on public.organization_members
  for delete to authenticated
  using (
    organization_members.user_id = auth.uid()
    or (
      ( select public.has_org_role(organization_members.organization_id, 'admin') )
      and ( select public.has_permission(organization_members.organization_id, 'members:remove') )
    )
  );

-- ═══ 2b. The column guard ═══════════════════════════════════════════════════
-- SECURITY INVOKER, search_path empty (every name below is qualified). It
-- acts only when current_user is anon or authenticated: the service role,
-- the table's owner (SECURITY DEFINER code, foreign key actions) and the
-- crons pass untouched. It runs after the 0393 guard (trigger names fire in
-- name order), so an owner row or an unlisted column keeps that guard's own
-- refusal. A new column an admin may change belongs in this function: the
-- comment on it says so.
create function public._guard_organization_member_permissions()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $guard$
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  if (new.role is distinct from old.role
      or new.is_delivery_driver is distinct from old.is_delivery_driver)
     and not coalesce(public.has_permission(old.organization_id, 'members:update_role'), false) then
    raise exception 'Your account is not allowed to change member roles.' using errcode = '42501';
  end if;

  if new.all_warehouses is distinct from old.all_warehouses
     and not coalesce(public.has_permission(old.organization_id, 'members:invite'), false) then
    raise exception 'Your account is not allowed to change warehouse access.' using errcode = '42501';
  end if;

  return new;
end;
$guard$;

-- No role needs EXECUTE: a trigger fires without it, and no API role may call
-- the function.
revoke all on function public._guard_organization_member_permissions() from public, anon, authenticated, service_role;

-- The name sorts after organization_members_role_guard (0393), so that guard
-- speaks first.
create or replace trigger trg_zz_organization_members_permission_guard
  before update on public.organization_members
  for each row execute function public._guard_organization_member_permissions();

-- ═══ 2c. Comments ═══════════════════════════════════════════════════════════
comment on policy organization_members_update on public.organization_members is
  'member-writes: an admin of the organization who holds members:update_role or members:invite changes a membership row; the trigger trg_zz_organization_members_permission_guard asks the right one for each column (the web asks the same).';
comment on policy organization_members_delete on public.organization_members is
  'member-writes: a member removes their own row, and an admin of the organization who holds members:remove removes any other (the web asks the same).';
comment on function public._guard_organization_member_permissions() is
  'Row trigger function of organization_members. For anon and authenticated only (other roles pass untouched): a change of role or is_delivery_driver needs members:update_role, a change of all_warehouses needs members:invite. Raises 42501. SECURITY INVOKER, search_path empty, EXECUTE for no API role. A new column an admin may change belongs here.';
comment on trigger trg_zz_organization_members_permission_guard on public.organization_members is
  'BEFORE UPDATE row trigger: the rules of _guard_organization_member_permissions. Not dropped or disabled in passing: a DROP TRIGGER locks the auth, storage and realtime tables on this platform.';

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post_s61b$
declare
  v_bad     text := '';
  v_found   text;
  v_priv    text;
  r         record;
  v_members_new constant text := E'organization_members_delete|d|true|authenticated|((user_id = auth.uid()) OR (( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_members.organization_id, ''members:remove''::text) AS has_permission)))|-\norganization_members_insert|a|true|authenticated|-|( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role)\norganization_members_select|r|true|authenticated|( SELECT is_org_member(organization_members.organization_id) AS is_org_member)|-\norganization_members_update|w|true|authenticated|(( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role) AND (( SELECT has_permission(organization_members.organization_id, ''members:update_role''::text) AS has_permission) OR ( SELECT has_permission(organization_members.organization_id, ''members:invite''::text) AS has_permission)))|(( SELECT has_org_role(organization_members.organization_id, ''admin''::text) AS has_org_role) AND (( SELECT has_permission(organization_members.organization_id, ''members:update_role''::text) AS has_permission) OR ( SELECT has_permission(organization_members.organization_id, ''members:invite''::text) AS has_permission)))';
  v_priv_want constant text :=
    'anon.organization_members=tftt authenticated.organization_members=tftt service_role.organization_members=tttt';
begin
  -- The rules: the new text, the others as they were.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('public.organization_members');
    raise exception using errcode = 'XX61B', message = 'undo';
  exception when sqlstate 'XX61B' then
    null;
  end;
  if v_found is distinct from v_members_new then
    v_bad := v_bad || format(' public.organization_members(policies) drifted (found md5 %s);', coalesce(md5(v_found), 'none'));
  end if;

  -- The comments: the two rules, the function and the trigger.
  if (select count(*)
        from pg_policy pol
       where pol.polrelid = to_regclass('public.organization_members')
         and pol.polname in ('organization_members_update', 'organization_members_delete')
         and obj_description(pol.oid, 'pg_policy') like 'member-writes:%') <> 2 then
    v_bad := v_bad || ' comments drifted;';
  end if;
  if obj_description(to_regprocedure('public._guard_organization_member_permissions()'), 'pg_proc') is null
     or (select count(*) from pg_trigger t
          where t.tgrelid = to_regclass('public.organization_members')
            and t.tgname = 'trg_zz_organization_members_permission_guard'
            and obj_description(t.oid, 'pg_trigger') is not null) <> 1 then
    v_bad := v_bad || ' function or trigger comments drifted;';
  end if;

  -- The helpers, the functions of the other triggers and the new function.
  for r in
    select v.sig, v.want, v.definer, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',     '10422b29a6e15acd003d4f11ed28e90c', true,  array['search_path=public']),
        ('public.has_permission(uuid,text)',   'cc0accdad7e2fdf4f88aa82aa887e85f', true,  array['search_path=public']),
        ('public.is_org_member(uuid)',         '76492a6556e9f6a7c33d942aa9726f9f', true,  array['search_path=public']),
        ('public._guard_organization_member_changes()', 'b48c165e5ff1ae0e8bbf159ab97c0d42', true, array['search_path=public']),
        ('public.tg_membership_rows_added_by_server()', '55e3edc02cb3bccdf9c0fa97a3c10555', false, array['search_path=""']),
        ('public.tg_record_member_role_change()', '01c462764e39a56b9b7fd5a7490e5cfd', true, array['search_path=""']),
        ('public.tg_organization_members_release_open_work()', '06e2bbe565d5cc078ba2861777b38c11', true, array['search_path=public, pg_temp', 'lock_timeout=5s']),
        ('public._guard_organization_member_permissions()', 'c0ddc1c2fc733268c916fd98494ec448', false, array['search_path=""'])
      ) v(sig, want, definer, cfg)
      left join pg_proc p on p.oid = to_regprocedure(v.sig)
  loop
    if r.poid is null
       or r.got <> r.want or r.prosecdef is distinct from r.definer or r.owner <> 'postgres'
       or r.proconfig is distinct from r.cfg then
      v_bad := v_bad || format(' %s drifted;', r.sig);
    end if;
  end loop;

  -- Row level security as before.
  for r in
    select c.relrowsecurity, c.relforcerowsecurity
      from pg_class c where c.oid = to_regclass('public.organization_members')
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || ' public.organization_members(rls) drifted;';
    end if;
  end loop;

  -- The triggers: as before, and the new one.
  select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
    into v_found
    from pg_trigger t
   where t.tgrelid = to_regclass('public.organization_members') and not t.tgisinternal;
  if v_found is distinct from 'organization_members_role_guard:O,trg_organization_members_release_open_work:O,trg_zz_forget_draw_scope:O,trg_zz_organization_members_added_by_server:O,trg_zz_organization_members_permission_guard:O,trg_zz_record_member_flags_changed:O,trg_zz_record_member_removed:O,trg_zz_record_member_role_change:O' then
    v_bad := v_bad || format(' triggers drifted (public.organization_members: %s);', coalesce(v_found, 'none'));
  end if;
  -- Its definition: the function, the timing and the event (BEFORE UPDATE
  -- row = 19), enabled, no WHEN clause.
  if not exists (select 1 from pg_trigger t
                  where t.tgrelid = to_regclass('public.organization_members')
                    and t.tgname = 'trg_zz_organization_members_permission_guard'
                    and not t.tgisinternal and t.tgenabled = 'O' and t.tgqual is null
                    and t.tgfoid = to_regprocedure('public._guard_organization_member_permissions()')
                    and t.tgtype = 19) then
    v_bad := v_bad || ' trigger trg_zz_organization_members_permission_guard definition drifted;';
  end if;

  -- The privileges, unchanged.
  select string_agg(r2.role || '.organization_members='
                    || case when has_table_privilege(r2.role, 'public.organization_members', 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_members', 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_members', 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_members', 'delete') then 't' else 'f' end,
                    ' ' order by r2.role)
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's61b_postcheck:%', v_bad using errcode = '55000', hint = 's61b_postcheck';
  end if;
end
$post_s61b$;

-- The post-check's second part: the function's EXECUTE, no API role, and not
-- PUBLIC (a PUBLIC grant would show as a grant to each of the three). A block
-- of its own, as the preflight's second part is, so the block above, which
-- reads the catalogs, holds no EXECUTE.
do $post_s61b$
begin
  if exists (select 1 from (values ('anon'), ('authenticated'), ('service_role')) q(role)
              where has_function_privilege(q.role, to_regprocedure('public._guard_organization_member_permissions()'), 'execute')) then
    raise exception 's61b_postcheck: public._guard_organization_member_permissions() execute drifted;'
      using errcode = '55000', hint = 's61b_postcheck';
  end if;
end
$post_s61b$;

reset lock_timeout;
