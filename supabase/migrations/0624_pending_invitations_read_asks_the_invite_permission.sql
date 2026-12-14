-- 0624_pending_invitations_read_asks_the_invite_permission.sql
--
-- Read rule: reading an organization's invitations asks the same two things the
-- table's insert, update and delete rules ask: the admin role of the
-- organization and the members:invite permission. One row level security rule
-- is dropped and created. No row, column, trigger, function or privilege
-- changes, and the stored invitation link value is as it was.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
--   organization_invites_select  FOR SELECT TO authenticated
--     USING       admin and members:invite
-- The owner, and an owner-level Act-as seat, hold every permission by role
-- (has_permission). The admin role holds members:invite by default
-- (role_default_permissions), so a default admin reads as before; a person or
-- a role whose members:invite was set off by an owner or an admin reads no
-- invitation of that organization. Members below admin read none, with or
-- without the permission: the role floor stays. A row an invitation names is
-- read by the invited person, the sign-up and accept paths and the removal
-- counts through the service role or SECURITY DEFINER code, which this rule
-- does not touch. The restrictive aal2_gate rule, the insert, update and
-- delete rules, the pin trigger and every grant are pinned as they are.
-- The rule is restated whole, with every column of its own table qualified,
-- dropped and created, never altered.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- Decided here: none is changed. The file holds no GRANT, no ALTER DEFAULT
-- PRIVILEGES and no REVOKE. The privilege checks read select, insert, update
-- and delete only, so the queued clean-up of TRUNCATE, REFERENCES, TRIGGER and
-- MAINTAIN may land before or after this file.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight, two blocks (catalog reads and role_default_permissions in an
--      always-undone sub-block; then the EXECUTE check, which reads no catalog
--      table): refuse (55000, hint s149_preflight, nothing applied) unless the
--      two helpers the rules call and the invite pin function are the bodies
--      this file was written against (md5 of prosrc, SECURITY DEFINER or not,
--      owner postgres, search_path as pinned, executable by authenticated);
--      row level security is on and not forced; the table holds exactly the
--      five rules it holds today, as the catalog deparses them (the second run
--      stops here); its triggers and the privileges are as expected; and the
--      lock-out guard: the admin role holds members:invite by default and no
--      other role does. A second run stops here.
--   1. The lock prelude (LOCKS below).
--   2. The rule, and its comment.
--   3. Post-check (55000, hint s149_postcheck): the table holds exactly the
--      new rule text with the four other rules as they were, the helpers,
--      privileges and triggers are as expected, the comment exists.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY, CREATE POLICY and COMMENT ON POLICY take ACCESS EXCLUSIVE on
-- their table, and through supautils ACCESS EXCLUSIVE on every existing table
-- supautils.policy_grants lists for this role (auth, storage and realtime
-- tables, auth.users and auth.sessions among them), as 0514 and 0541 measured.
-- The prelude takes every lock at once, NOWAIT, retrying up to 40 times with a
-- 50 to 150 ms pause that holds nothing, and no later statement takes a new
-- table lock: the file never waits while holding one, so it cannot deadlock.
-- Readers of organization_invites wait for the hold (milliseconds).
-- lock_timeout 900ms bounds anything unforeseen. The file holds no trigger
-- statement. scripts/db-concurrency/0624_migration_lock_footprint.sh measures
-- this.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s149_preflight or s149_postcheck: drift, or a second run; nothing
-- applied. 55P03: busy after 40 attempts, or the 900 ms cap; nothing applied,
-- run it again. Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number, and after the web change that makes the Admin
-- overview ask members:invite before it counts pending invitations (a page
-- that read the table without asking would read 0 for an admin without the
-- permission).

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre149$
declare
  v_bad     text := '';
  v_found   text;
  v_defs    integer[];
  v_priv    text;
  r         record;
  -- The table's rules before this file, as the catalog deparses them
  -- (search_path 'public, extensions'): polname|polcmd|polpermissive|roles|using|check.
  v_old constant text := E'aal2_gate|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)\norganization_invites_delete|d|true|authenticated|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission))|-\norganization_invites_insert|a|true|authenticated|-|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission) AND ( SELECT warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(organization_invites.charter_id, organization_invites.organization_id) AS charter_in_org) AND (NOT (EXISTS ( SELECT 1\n   FROM unnest(organization_invites.charter_ids) c(id)\n  WHERE (NOT charter_in_org(c.id, organization_invites.organization_id))))))\norganization_invites_select|r|true|authenticated|( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role)|-\norganization_invites_update|w|true|authenticated|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission) AND (accepted_at IS NULL) AND (revoked_at IS NULL))|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission) AND (accepted_at IS NULL) AND (revoked_at IS NULL) AND ( SELECT warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(organization_invites.charter_id, organization_invites.organization_id) AS charter_in_org) AND (NOT (EXISTS ( SELECT 1\n   FROM unnest(organization_invites.charter_ids) c(id)\n  WHERE (NOT charter_in_org(c.id, organization_invites.organization_id))))))';
  v_priv_want constant text :=
    'anon.organization_invites=tttt authenticated.organization_invites=tttt service_role.organization_invites=tttt';
begin
  -- The helpers the rules call and the pin function: the bodies this file was
  -- written against. That authenticated may call the helpers is checked in the
  -- next block, which reads no catalog table.
  for r in
    select v.sig, v.want, v.definer, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',     '10422b29a6e15acd003d4f11ed28e90c', true,  array['search_path=public']),
        ('public.has_permission(uuid,text)',   'cc0accdad7e2fdf4f88aa82aa887e85f', true,  array['search_path=public']),
        ('public.tg_organization_invites_pin()', 'e9f3550b91d8939aafa17ec29c0ac49e', false, array['search_path=""'])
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

  -- Row level security is on and not forced.
  for r in
    select c.relrowsecurity, c.relforcerowsecurity from pg_class c where c.oid = to_regclass('public.organization_invites')
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || ' public.organization_invites(rls) drifted;';
    end if;
  end loop;
  if to_regclass('public.organization_invites') is null then
    v_bad := v_bad || ' public.organization_invites missing;';
  end if;

  -- The rules of the table, deparsed in a block that is always undone, with
  -- search_path pinned inside it, so the text does not depend on the
  -- session's search_path and nothing the block locks outlives it. The same
  -- block counts the default permission rows. Variables keep their values
  -- when the block is undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('public.organization_invites');
    select array[
             count(*) filter (where d.role = 'admin' and d.permission = 'members:invite'),
             count(*) filter (where d.permission = 'members:invite')]::integer[]
      into v_defs
      from public.role_default_permissions d;
    raise exception using errcode = 'XX49A', message = 'undo';
  exception when sqlstate 'XX49A' then
    null;
  end;
  if v_found is distinct from v_old then
    v_bad := v_bad || format(' public.organization_invites(policies) drifted (found md5 %s);',
                             coalesce(md5(v_found), 'none'));
  end if;

  -- The lock-out guard: the admin role holds members:invite by default, and
  -- it is the only role that does (the owner holds every permission by role).
  if v_defs is distinct from array[1, 1] then
    v_bad := v_bad || format(' role_default_permissions drifted (found %s);', v_defs);
  end if;

  -- The triggers of the table.
  for r in
    select (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
              from pg_trigger t
             where t.tgrelid = to_regclass('public.organization_invites') and not t.tgisinternal) as got
  loop
    if r.got is distinct from 'trg_zz_organization_invites_pin:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O' then
      v_bad := v_bad || format(' triggers drifted (%s);', coalesce(r.got, 'none'));
    end if;
  end loop;

  -- The privileges (this file changes none). Select, insert, update and
  -- delete only: the maintenance set (TRUNCATE, REFERENCES, TRIGGER,
  -- MAINTAIN) is not read, so its clean-up may come before or after.
  select string_agg(r2.role || '.organization_invites='
                    || case when has_table_privilege(r2.role, 'public.organization_invites', 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_invites', 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_invites', 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_invites', 'delete') then 't' else 'f' end,
                    ' ' order by r2.role)
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's149_preflight:%', v_bad using errcode = '55000', hint = 's149_preflight';
  end if;
end
$pre149$;

-- The preflight's second part: authenticated may call each helper (the rules
-- run as the reader). The block above has found both of them.
do $pre149$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.has_org_role(uuid,text)',
    'public.has_permission(uuid,text)']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's149_preflight:%', v_bad using errcode = '55000', hint = 's149_preflight';
  end if;
end
$pre149$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * organization_invites: ACCESS EXCLUSIVE;
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock149$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.organization_invites in access exclusive mode nowait;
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
end $lock149$;

-- ═══ 2. The statements ══════════════════════════════════════════════════════
drop policy if exists organization_invites_select on public.organization_invites;
create policy organization_invites_select on public.organization_invites
  for select to authenticated
  using (
    ( select public.has_org_role(organization_invites.organization_id, 'admin') )
    and ( select public.has_permission(organization_invites.organization_id, 'members:invite') )
  );

comment on policy organization_invites_select on public.organization_invites is
  'invite-reads: an admin of the organization who holds members:invite reads its invitations (the web asks the same).';

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post149$
declare
  v_bad     text := '';
  v_found   text;
  r         record;
  v_priv    text;
  v_new constant text := E'aal2_gate|*|false|authenticated|( SELECT gate.session_meets_mfa() AS session_meets_mfa)|( SELECT gate.session_meets_mfa() AS session_meets_mfa)\norganization_invites_delete|d|true|authenticated|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission))|-\norganization_invites_insert|a|true|authenticated|-|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission) AND ( SELECT warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(organization_invites.charter_id, organization_invites.organization_id) AS charter_in_org) AND (NOT (EXISTS ( SELECT 1\n   FROM unnest(organization_invites.charter_ids) c(id)\n  WHERE (NOT charter_in_org(c.id, organization_invites.organization_id))))))\norganization_invites_select|r|true|authenticated|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission))|-\norganization_invites_update|w|true|authenticated|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission) AND (accepted_at IS NULL) AND (revoked_at IS NULL))|(( SELECT has_org_role(organization_invites.organization_id, ''admin''::text) AS has_org_role) AND ( SELECT has_permission(organization_invites.organization_id, ''members:invite''::text) AS has_permission) AND (accepted_at IS NULL) AND (revoked_at IS NULL) AND ( SELECT warehouse_in_org(organization_invites.warehouse_id, organization_invites.organization_id) AS warehouse_in_org) AND ( SELECT charter_in_org(organization_invites.charter_id, organization_invites.organization_id) AS charter_in_org) AND (NOT (EXISTS ( SELECT 1\n   FROM unnest(organization_invites.charter_ids) c(id)\n  WHERE (NOT charter_in_org(c.id, organization_invites.organization_id))))))';
  v_priv_want constant text :=
    'anon.organization_invites=tttt authenticated.organization_invites=tttt service_role.organization_invites=tttt';
begin
  -- The rules: the new text for the select rule, the other four as they were.
  begin
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname)
      into v_found
      from pg_policy pol
     where pol.polrelid = to_regclass('public.organization_invites');
    raise exception using errcode = 'XX49A', message = 'undo';
  exception when sqlstate 'XX49A' then
    null;
  end;
  if v_found is distinct from v_new then
    v_bad := v_bad || format(' public.organization_invites(policies) drifted (found md5 %s);',
                             coalesce(md5(v_found), 'none'));
  end if;

  -- The comment.
  if (select count(*)
        from pg_policy pol
       where pol.polrelid = to_regclass('public.organization_invites')
         and pol.polname = 'organization_invites_select'
         and obj_description(pol.oid, 'pg_policy') like 'invite-reads:%') <> 1 then
    v_bad := v_bad || ' comments drifted;';
  end if;

  -- The helpers and the pin function, unchanged.
  for r in
    select v.sig, v.want, v.definer, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.has_org_role(uuid,text)',     '10422b29a6e15acd003d4f11ed28e90c', true,  array['search_path=public']),
        ('public.has_permission(uuid,text)',   'cc0accdad7e2fdf4f88aa82aa887e85f', true,  array['search_path=public']),
        ('public.tg_organization_invites_pin()', 'e9f3550b91d8939aafa17ec29c0ac49e', false, array['search_path=""'])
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
    select c.relrowsecurity, c.relforcerowsecurity from pg_class c where c.oid = to_regclass('public.organization_invites')
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || ' public.organization_invites(rls) drifted;';
    end if;
  end loop;

  -- The triggers, as before.
  for r in
    select (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
              from pg_trigger t
             where t.tgrelid = to_regclass('public.organization_invites') and not t.tgisinternal) as got
  loop
    if r.got is distinct from 'trg_zz_organization_invites_pin:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O' then
      v_bad := v_bad || format(' triggers drifted (%s);', coalesce(r.got, 'none'));
    end if;
  end loop;

  -- The privileges, unchanged.
  select string_agg(r2.role || '.organization_invites='
                    || case when has_table_privilege(r2.role, 'public.organization_invites', 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_invites', 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_invites', 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.organization_invites', 'delete') then 't' else 'f' end,
                    ' ' order by r2.role)
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's149_postcheck:%', v_bad using errcode = '55000', hint = 's149_postcheck';
  end if;
end
$post149$;

reset lock_timeout;
