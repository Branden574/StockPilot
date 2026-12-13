-- 0562_membership_changes_recorded_by_the_database.sql
--
-- Every change a signed-in member makes to a membership, a member's warehouse
-- assignments or a member's permission exceptions leaves an audit row written
-- by the database, in the transaction of the change, whichever client made it
-- (docket S107). Triggers and functions only: no stored row of any table
-- changes, by this file or by the functions it creates (the recorders only
-- insert audit rows), and no rule, grant or existing trigger changes. One
-- trigger is replaced, zz_fold_app_copy on audit_logs, in its WHEN list only.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- 0. Preflight (the first block): the function and trigger names are free,
--    the four tables carry exactly the triggers pinned in THE CENSUS below,
--    0467's two recorders and the fold function are as 0467 made them, the
--    columns the recorders name exist, and audit_logs is as 0467 found it
--    (owned by postgres, the role running this file; row level security on,
--    not forced, no rule other than SELECT). Else 55000 (hint s107_pre),
--    nothing applied. A second run stops here too. A second, small block
--    (reads no catalog table) refuses unless this role may call auth.uid()
--    and auth.jwt().
-- 1. Three recorders, each run only as a trigger:
--      public.tg_record_member_change()          per row, update / delete of
--                                                organization_members
--      public.tg_record_assignment_change()      per statement, insert /
--                                                update / delete of
--                                                user_warehouse_assignments
--      public.tg_record_override_change()        per statement, insert /
--                                                update / delete of
--                                                user_permission_overrides
--    Events written (the database's own names, except the driver pair, which
--    are the web's names and are folded, see 3):
--      organization_member.row.deleted           a membership removed
--      user.driver.marked / user.driver.unmarked is_delivery_driver changed
--      organization_member.all_warehouses.changed  all_warehouses changed
--      user_warehouse_assignment.row.created / .changed / .deleted
--      user_permission_override.row.created / .changed / .deleted
--    A role change is 0467's (user.role.changed) and stays as it is.
--    One audit row per changed membership row. A statement that touches
--    assignment or exception rows leaves one row per organization and member
--    it touched (not one per row), with the count and a bounded list: the
--    first twenty warehouse and charter ids, or the first fifty permission
--    names with their state (allow, deny or default). The form is 0467's and
--    0556's (the keys the audit pages read):
--      organization_id   the row's organization
--      user_id           the token's subject when it is an account
--                        (auth.uid(), looked up in user_profiles), else null
--      metadata          entity_type, entity_id (the membership's id; for
--                        assignments and exceptions the member's account
--                        id, as the web's rows name it), warehouse_id (when
--                        one warehouse is named), before / after, reason
--                        null, source 'database', made_as 'authenticated',
--                        aal (the token's claim, or null), target_user_id,
--                        changed_keys for a changed assignment. ip and
--                        user_agent are null.
--    No secret: ids, flags, counts, role and permission names only.
--    The recorders run only for a write made as the signed-in member's own
--    role: each trigger's WHEN names current_user = 'authenticated', which
--    the database sets itself (inside a SECURITY DEFINER function it names
--    that function's owner, for the service role it is service_role, for a
--    foreign key's delete or set null it is the table's owner). So the
--    service role's writes (invitation acceptance, the removal clean-up of
--    assignments, Act-as seats, the platform console), the stored functions
--    that run as their owner, direct SQL and every cascade (an organization
--    removed, an account deleted, a warehouse deleted) write no row here:
--    those carry their own audit rows, or are the app's own writes, and a
--    cascade is never blocked by a recorder. A deleted membership whose
--    organization no longer exists writes nothing (its audit row could not
--    name it). SECURITY DEFINER, owned by postgres, search_path empty, every
--    name schema-qualified: audit_logs takes inserts from its owner only.
--    EXECUTE is revoked from PUBLIC, anon, authenticated and service_role:
--    they run only as triggers. If the audit row cannot be written the
--    change is refused: the change and its record are one transaction.
-- 2. Seven triggers, all CREATE OR REPLACE TRIGGER, AFTER, named
--    trg_zz_record_*. The existing triggers of the tables are not touched.
-- 3. The web's own row. The web writes an audit row of its own for a driver
--    flag change (user.driver.marked / unmarked, before and after
--    {is_delivery_driver}). One change is one row, so zz_fold_app_copy
--    (0467, BEFORE INSERT on audit_logs, its function unchanged) now also
--    judges those two events: the web's copy of a change the database
--    recorded (same organization, event, member, before, after and actor,
--    within ten minutes) is not stored, and any other copy is stored as it
--    was sent. The other changes have a web row of a different kind (the
--    removal's clean-up counts, a warehouse access summary, a permission
--    change) and a database row of its own event name, told apart by
--    metadata.source; nothing of the web's is dropped.
-- 4. Post-check (the last block): all of it is this file's, or 55000.
--
-- ── THE CENSUS (the one place to re-pin) ───────────────────────────────────
-- The preflight's list of the triggers each of the four tables carries
-- before this file, marked CENSUS-BEGIN / CENSUS-END below. A migration that
-- adds, renames or removes a trigger on one of the four tables changes that
-- list and nothing else in this file. The post-check compares the tables'
-- other triggers with what the preflight saw, so it needs no list of its own.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- The three recorders: REVOKE ALL FROM PUBLIC, anon, authenticated,
-- service_role (owner postgres only). No grant on any table changes.
--
-- ── WHO CHANGES ───────────────────────────────────────────────────────────
-- Nobody is refused anything new. Every change a member makes to these
-- tables has a database audit row, in addition to the web's own where it
-- writes one.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- CREATE TRIGGER takes SHARE ROW EXCLUSIVE on its table: writers of
-- organization_members, user_warehouse_assignments, user_permission_overrides
-- and audit_logs wait for the hold (milliseconds), readers do not. No rule
-- statement, so supautils takes nothing. CREATE FUNCTION, REVOKE and COMMENT
-- take no table lock. So the prelude takes the four tables, NOWAIT, retrying
-- up to 40 times with a 50 to 150 ms pause that holds nothing, and no later
-- statement takes a new table lock. lock_timeout 900ms ends the file with
-- 55P03 and nothing applied; run it again.
--
-- ── DATA SAFETY ───────────────────────────────────────────────────────────
-- Tier A: three functions and seven triggers created, one trigger's WHEN
-- list extended. No row written by the file. Revert: a prepared script that
-- makes every new trigger's WHEN false and puts back the fold trigger's old
-- list (a trigger is never dropped) and leaves the audit rows already
-- written.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ══════════════════════════════════════════════════════════
do $s107_pre$
declare
  v_bad    text := '';
  v_n      integer;
  v_census text;
  r        record;
begin
  for r in
    select p.oid::regprocedure::text as sig
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace
       and p.proname in ('tg_record_member_change', 'tg_record_assignment_change', 'tg_record_override_change')
  loop
    v_bad := v_bad || format(' function %s exists already;', r.sig);
  end loop;

  -- CENSUS-BEGIN: the non-internal triggers of the four tables, as
  -- table:name:tgtype:enabled, before this file.
  select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' '
                    order by c.relname, t.tgname)
    into v_census
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.relnamespace = 'public'::regnamespace
     and c.relname in ('organization_members', 'user_warehouse_assignments', 'user_permission_overrides', 'audit_logs')
     and not t.tgisinternal;
  if v_census is distinct from 'audit_logs:zz_fold_app_copy:7:O audit_logs:zzz_deleted_users_ins:7:O audit_logs:zzz_deleted_users_upd:19:O organization_members:organization_members_role_guard:31:O organization_members:trg_organization_members_release_open_work:9:O organization_members:trg_zz_forget_draw_scope:60:O organization_members:trg_zz_organization_members_added_by_server:7:O organization_members:trg_zz_record_member_role_change:17:O user_permission_overrides:trg_zz_platform_managed_permission_guard:31:O user_warehouse_assignments:trg_zz_forget_draw_scope:60:O' then
    v_bad := v_bad || format(' the triggers of the four tables are not the expected ones (%s);', coalesce(v_census, 'none'));
  end if;
  -- CENSUS-END
  perform set_config('s107.census', coalesce(v_census, ''), true);

  -- 0467's two functions are as 0467 made them: the fold function (not
  -- changed here) and the role recorder (not changed here), and the fold
  -- trigger carries 0467's two events.
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.tg_audit_logs_fold_app_copy()'))
       is distinct from '40649a4104e742a7279becac17be93e0' then
    v_bad := v_bad || ' tg_audit_logs_fold_app_copy() is not the one 0467 made;';
  end if;
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.tg_record_member_role_change()'))
       is distinct from '01c462764e39a56b9b7fd5a7490e5cfd' then
    v_bad := v_bad || ' tg_record_member_role_change() is not the one 0467 made;';
  end if;
  select substring(pg_get_triggerdef(t.oid) from 'WHEN \((.*)\) [A-Z]+ FUNCTION') into v_census
    from pg_trigger t
   where t.tgrelid = to_regclass('public.audit_logs') and t.tgname = 'zz_fold_app_copy' and not t.tgisinternal;
  if v_census is distinct from '(new.event = ANY (ARRAY[''user.role.changed''::text, ''organization.mfa_policy.changed''::text]))' then
    v_bad := v_bad || format(' the fold trigger''s condition is not 0467''s (%s);', coalesce(v_census, 'none'));
  end if;

  for r in
    select v.tbl, v.col
      from (values
        ('public.audit_logs', 'organization_id'), ('public.audit_logs', 'user_id'), ('public.audit_logs', 'event'),
        ('public.audit_logs', 'metadata'),
        ('public.organizations', 'id'), ('public.user_profiles', 'id'),
        ('public.organization_members', 'id'), ('public.organization_members', 'organization_id'),
        ('public.organization_members', 'user_id'), ('public.organization_members', 'role'),
        ('public.organization_members', 'is_delivery_driver'), ('public.organization_members', 'all_warehouses'),
        ('public.organization_members', 'accepted_at'), ('public.organization_members', 'impersonation_expires_at'),
        ('public.user_warehouse_assignments', 'id'), ('public.user_warehouse_assignments', 'organization_id'),
        ('public.user_warehouse_assignments', 'user_id'), ('public.user_warehouse_assignments', 'warehouse_id'),
        ('public.user_warehouse_assignments', 'charter_id'), ('public.user_warehouse_assignments', 'is_primary'),
        ('public.user_permission_overrides', 'organization_id'), ('public.user_permission_overrides', 'user_id'),
        ('public.user_permission_overrides', 'permission'), ('public.user_permission_overrides', 'granted')
      ) v(tbl, col)
     where not exists (select 1 from pg_attribute a
                        where a.attrelid = to_regclass(v.tbl) and a.attname = v.col
                          and a.attnum > 0 and not a.attisdropped)
  loop
    v_bad := v_bad || format(' column %s.%s is missing;', r.tbl, r.col);
  end loop;

  select c.relrowsecurity, c.relforcerowsecurity, pg_get_userbyid(c.relowner)::text as owner
    into r
    from pg_class c
   where c.oid = to_regclass('public.audit_logs');
  if not found then
    v_bad := v_bad || ' public.audit_logs is missing;';
  elsif r.owner <> 'postgres' or r.owner <> current_user::text or not r.relrowsecurity or r.relforcerowsecurity then
    v_bad := v_bad || format(' public.audit_logs is not as expected (owner %s, this role %s, row level security %s, forced %s);',
                             r.owner, current_user::text, r.relrowsecurity, r.relforcerowsecurity);
  end if;
  select count(*) into v_n
    from pg_policy pol
   where pol.polrelid = to_regclass('public.audit_logs') and pol.polcmd <> 'r';
  if v_n <> 0 then
    v_bad := v_bad || format(' public.audit_logs has %s rule(s) other than SELECT;', v_n);
  end if;

  if to_regprocedure('auth.uid()') is null or to_regprocedure('auth.jwt()') is null then
    v_bad := v_bad || ' auth.uid() or auth.jwt() is missing;';
  end if;

  if v_bad <> '' then
    raise exception 's107_pre:%', v_bad using errcode = '55000', hint = 's107_pre';
  end if;
end
$s107_pre$;

-- ═══ 0b. Preflight, second block: the recorders call auth.uid() and ═══════
-- auth.jwt() as the role running this file (they are owned by it). Reads no
-- catalog table: only the privilege functions.
do $s107_priv$
begin
  if has_function_privilege(current_user, to_regprocedure('auth.uid()'), 'execute') is not true
     or has_function_privilege(current_user, to_regprocedure('auth.jwt()'), 'execute') is not true then
    raise exception 's107_pre: this role may not call auth.uid() or auth.jwt()'
      using errcode = '55000', hint = 's107_pre';
  end if;
end
$s107_priv$;

-- ═══ Lock prelude (see LOCKS above) ════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there); the locks last until the batch commits.
do $s107_lock$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.organization_members, public.user_warehouse_assignments,
                      public.user_permission_overrides, public.audit_logs
        in share row exclusive mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end $s107_lock$;

-- ═══ 1. The recorders ══════════════════════════════════════════════════════
create function public.tg_record_member_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid;
  v_aal   text;
begin
  -- A deleted membership whose organization is gone is not recorded: its
  -- audit row could not name the organization.
  if tg_op = 'DELETE'
     and not exists (select 1 from public.organizations o where o.id = old.organization_id) then
    return null;
  end if;

  -- The token's subject and its aal claim. A subject that is not a uuid, or
  -- claims that are not JSON, count as no actor and no aal.
  begin
    v_actor := auth.uid();
  exception when invalid_text_representation then
    v_actor := null;
  end;
  begin
    v_aal := auth.jwt() ->> 'aal';
  exception when invalid_text_representation then
    v_aal := null;
  end;
  v_actor := (select p.id from public.user_profiles p where p.id = v_actor);

  if tg_op = 'DELETE' then
    insert into public.audit_logs (organization_id, user_id, event, metadata)
    values (
      old.organization_id,
      v_actor,
      'organization_member.row.deleted',
      jsonb_build_object(
        'entity_type',    'organization_member',
        'entity_id',      old.id,
        'warehouse_id',   null,
        'before',         jsonb_build_object('role', old.role, 'is_delivery_driver', old.is_delivery_driver,
                                             'all_warehouses', old.all_warehouses,
                                             'pending', old.accepted_at is null,
                                             'act_as_seat', old.impersonation_expires_at is not null),
        'after',          null,
        'reason',         null,
        'source',         'database',
        'made_as',        'authenticated',
        'aal',            v_aal,
        'target_user_id', old.user_id
      )
    );
    return null;
  end if;

  -- UPDATE: one row for each of the two flags that changed.
  if old.is_delivery_driver is distinct from new.is_delivery_driver then
    insert into public.audit_logs (organization_id, user_id, event, metadata)
    values (
      new.organization_id,
      v_actor,
      case when new.is_delivery_driver then 'user.driver.marked' else 'user.driver.unmarked' end,
      jsonb_build_object(
        'entity_type',    'organization_member',
        'entity_id',      new.id,
        'warehouse_id',   null,
        'before',         jsonb_build_object('is_delivery_driver', old.is_delivery_driver),
        'after',          jsonb_build_object('is_delivery_driver', new.is_delivery_driver),
        'reason',         null,
        'source',         'database',
        'made_as',        'authenticated',
        'aal',            v_aal,
        'target_user_id', new.user_id
      )
    );
  end if;
  if old.all_warehouses is distinct from new.all_warehouses then
    insert into public.audit_logs (organization_id, user_id, event, metadata)
    values (
      new.organization_id,
      v_actor,
      'organization_member.all_warehouses.changed',
      jsonb_build_object(
        'entity_type',    'organization_member',
        'entity_id',      new.id,
        'warehouse_id',   null,
        'before',         jsonb_build_object('all_warehouses', old.all_warehouses),
        'after',          jsonb_build_object('all_warehouses', new.all_warehouses),
        'reason',         null,
        'source',         'database',
        'made_as',        'authenticated',
        'aal',            v_aal,
        'target_user_id', new.user_id
      )
    );
  end if;
  return null;
end;
$$;

revoke all on function public.tg_record_member_change() from public, anon, authenticated, service_role;

create function public.tg_record_assignment_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid;
  v_aal   text;
begin
  begin
    v_actor := auth.uid();
  exception when invalid_text_representation then
    v_actor := null;
  end;
  begin
    v_aal := auth.jwt() ->> 'aal';
  exception when invalid_text_representation then
    v_aal := null;
  end;
  v_actor := (select p.id from public.user_profiles p where p.id = v_actor);

  if tg_op = 'INSERT' then
    insert into public.audit_logs (organization_id, user_id, event, metadata)
    select g.organization_id, v_actor, 'user_warehouse_assignment.row.created',
           jsonb_build_object(
             'entity_type', 'user', 'entity_id', g.user_id,
             'warehouse_id', case when g.n_wh = 1 then g.wh1 end,
             'before', null,
             'after', jsonb_build_object('count', g.n, 'warehouse_ids', to_jsonb(g.whs), 'charter_ids', to_jsonb(g.chs)),
             'changed_keys', null, 'reason', null, 'source', 'database', 'made_as', 'authenticated',
             'aal', v_aal, 'target_user_id', g.user_id)
      from (select r.organization_id, r.user_id, count(*) as n,
                   count(distinct r.warehouse_id) as n_wh, min(r.warehouse_id::text)::uuid as wh1,
                   (array_agg(distinct r.warehouse_id order by r.warehouse_id))[1:20] as whs,
                   coalesce((array_agg(distinct r.charter_id order by r.charter_id) filter (where r.charter_id is not null))[1:20], '{}') as chs
              from new_rows r
              join public.organizations o on o.id = r.organization_id
             group by r.organization_id, r.user_id) g;

  elsif tg_op = 'DELETE' then
    insert into public.audit_logs (organization_id, user_id, event, metadata)
    select g.organization_id, v_actor, 'user_warehouse_assignment.row.deleted',
           jsonb_build_object(
             'entity_type', 'user', 'entity_id', g.user_id,
             'warehouse_id', case when g.n_wh = 1 then g.wh1 end,
             'before', jsonb_build_object('count', g.n, 'warehouse_ids', to_jsonb(g.whs), 'charter_ids', to_jsonb(g.chs)),
             'after', null,
             'changed_keys', null, 'reason', null, 'source', 'database', 'made_as', 'authenticated',
             'aal', v_aal, 'target_user_id', g.user_id)
      from (select r.organization_id, r.user_id, count(*) as n,
                   count(distinct r.warehouse_id) as n_wh, min(r.warehouse_id::text)::uuid as wh1,
                   (array_agg(distinct r.warehouse_id order by r.warehouse_id))[1:20] as whs,
                   coalesce((array_agg(distinct r.charter_id order by r.charter_id) filter (where r.charter_id is not null))[1:20], '{}') as chs
              from old_rows r
              join public.organizations o on o.id = r.organization_id
             group by r.organization_id, r.user_id) g;

  else
    -- UPDATE: only the rows whose warehouse, charter, primary flag or member
    -- changed (a stamp such as assigned_at alone writes nothing).
    insert into public.audit_logs (organization_id, user_id, event, metadata)
    select g.organization_id, v_actor, 'user_warehouse_assignment.row.changed',
           jsonb_build_object(
             'entity_type', 'user', 'entity_id', g.user_id,
             'warehouse_id', case when g.n_wh = 1 and g.n_owh = 1 and g.wh1 = g.owh1 then g.wh1 end,
             'before', jsonb_build_object('count', g.n, 'warehouse_ids', to_jsonb(g.owhs), 'charter_ids', to_jsonb(g.ochs)),
             'after', jsonb_build_object('count', g.n, 'warehouse_ids', to_jsonb(g.whs), 'charter_ids', to_jsonb(g.chs)),
             'changed_keys', (select coalesce(jsonb_agg(k.name order by k.name), '[]'::jsonb)
                                from (values ('warehouse_id', g.c_wh), ('charter_id', g.c_ch),
                                             ('is_primary', g.c_pr), ('user_id', g.c_us)) k(name, changed)
                               where k.changed),
             'reason', null, 'source', 'database', 'made_as', 'authenticated',
             'aal', v_aal, 'target_user_id', g.user_id)
      from (select n.organization_id, n.user_id, count(*) as n,
                   count(distinct n.warehouse_id) as n_wh, min(n.warehouse_id::text)::uuid as wh1,
                   count(distinct o.warehouse_id) as n_owh, min(o.warehouse_id::text)::uuid as owh1,
                   (array_agg(distinct n.warehouse_id order by n.warehouse_id))[1:20] as whs,
                   coalesce((array_agg(distinct n.charter_id order by n.charter_id) filter (where n.charter_id is not null))[1:20], '{}') as chs,
                   (array_agg(distinct o.warehouse_id order by o.warehouse_id))[1:20] as owhs,
                   coalesce((array_agg(distinct o.charter_id order by o.charter_id) filter (where o.charter_id is not null))[1:20], '{}') as ochs,
                   bool_or(o.warehouse_id is distinct from n.warehouse_id) as c_wh,
                   bool_or(o.charter_id is distinct from n.charter_id) as c_ch,
                   bool_or(o.is_primary is distinct from n.is_primary) as c_pr,
                   bool_or(o.user_id is distinct from n.user_id) as c_us
              from old_rows o
              join new_rows n on n.id = o.id
              join public.organizations og on og.id = n.organization_id
             where (o.warehouse_id, o.charter_id, o.is_primary, o.user_id)
                   is distinct from (n.warehouse_id, n.charter_id, n.is_primary, n.user_id)
             group by n.organization_id, n.user_id) g;
  end if;
  return null;
end;
$$;

revoke all on function public.tg_record_assignment_change() from public, anon, authenticated, service_role;

create function public.tg_record_override_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid;
  v_aal   text;
begin
  begin
    v_actor := auth.uid();
  exception when invalid_text_representation then
    v_actor := null;
  end;
  begin
    v_aal := auth.jwt() ->> 'aal';
  exception when invalid_text_representation then
    v_aal := null;
  end;
  v_actor := (select p.id from public.user_profiles p where p.id = v_actor);

  -- Each state is allow (an exception that grants), deny (a restriction) or
  -- default (no exception row). The maps hold the first fifty permissions of
  -- the member's change, by name; count is all of them.
  if tg_op = 'INSERT' then
    insert into public.audit_logs (organization_id, user_id, event, metadata)
    select g.organization_id, v_actor, 'user_permission_override.row.created',
           jsonb_build_object(
             'entity_type', 'user_permission_override', 'entity_id', g.user_id, 'warehouse_id', null,
             'before', jsonb_build_object('count', g.n, 'permissions', g.bmap),
             'after',  jsonb_build_object('count', g.n, 'permissions', g.amap),
             'reason', null, 'source', 'database', 'made_as', 'authenticated',
             'aal', v_aal, 'target_user_id', g.user_id)
      from (select c.organization_id, c.user_id, count(*) as n,
                   jsonb_object_agg(c.permission, 'default'::text) filter (where c.rn <= 50) as bmap,
                   jsonb_object_agg(c.permission, case when c.granted then 'allow' else 'deny' end) filter (where c.rn <= 50) as amap
              from (select r.organization_id, r.user_id, r.permission, r.granted,
                           row_number() over (partition by r.organization_id, r.user_id order by r.permission) as rn
                      from new_rows r
                      join public.organizations o on o.id = r.organization_id) c
             group by c.organization_id, c.user_id) g;

  elsif tg_op = 'DELETE' then
    insert into public.audit_logs (organization_id, user_id, event, metadata)
    select g.organization_id, v_actor, 'user_permission_override.row.deleted',
           jsonb_build_object(
             'entity_type', 'user_permission_override', 'entity_id', g.user_id, 'warehouse_id', null,
             'before', jsonb_build_object('count', g.n, 'permissions', g.bmap),
             'after',  jsonb_build_object('count', g.n, 'permissions', g.amap),
             'reason', null, 'source', 'database', 'made_as', 'authenticated',
             'aal', v_aal, 'target_user_id', g.user_id)
      from (select c.organization_id, c.user_id, count(*) as n,
                   jsonb_object_agg(c.permission, case when c.granted then 'allow' else 'deny' end) filter (where c.rn <= 50) as bmap,
                   jsonb_object_agg(c.permission, 'default'::text) filter (where c.rn <= 50) as amap
              from (select r.organization_id, r.user_id, r.permission, r.granted,
                           row_number() over (partition by r.organization_id, r.user_id order by r.permission) as rn
                      from old_rows r
                      join public.organizations o on o.id = r.organization_id) c
             group by c.organization_id, c.user_id) g;

  else
    -- UPDATE: only the rows whose grant or restriction changed (updated_at
    -- or updated_by alone writes nothing).
    insert into public.audit_logs (organization_id, user_id, event, metadata)
    select g.organization_id, v_actor, 'user_permission_override.row.changed',
           jsonb_build_object(
             'entity_type', 'user_permission_override', 'entity_id', g.user_id, 'warehouse_id', null,
             'before', jsonb_build_object('count', g.n, 'permissions', g.bmap),
             'after',  jsonb_build_object('count', g.n, 'permissions', g.amap),
             'reason', null, 'source', 'database', 'made_as', 'authenticated',
             'aal', v_aal, 'target_user_id', g.user_id)
      from (select c.organization_id, c.user_id, count(*) as n,
                   jsonb_object_agg(c.permission, case when c.ogranted then 'allow' else 'deny' end) filter (where c.rn <= 50) as bmap,
                   jsonb_object_agg(c.permission, case when c.granted then 'allow' else 'deny' end) filter (where c.rn <= 50) as amap
              from (select n.organization_id, n.user_id, n.permission, n.granted, o.granted as ogranted,
                           row_number() over (partition by n.organization_id, n.user_id order by n.permission) as rn
                      from old_rows o
                      join new_rows n on n.organization_id = o.organization_id and n.user_id = o.user_id
                                     and n.permission = o.permission
                      join public.organizations og on og.id = n.organization_id
                     where o.granted is distinct from n.granted) c
             group by c.organization_id, c.user_id) g;
  end if;
  return null;
end;
$$;

revoke all on function public.tg_record_override_change() from public, anon, authenticated, service_role;

-- ═══ 2. The triggers ═══════════════════════════════════════════════════════
create or replace trigger trg_zz_record_member_removed
  after delete on public.organization_members
  for each row
  when (current_user = 'authenticated')
  execute function public.tg_record_member_change();

create or replace trigger trg_zz_record_member_flags_changed
  after update on public.organization_members
  for each row
  when (current_user = 'authenticated'
        and (old.is_delivery_driver, old.all_warehouses)
            is distinct from
            (new.is_delivery_driver, new.all_warehouses))
  execute function public.tg_record_member_change();

create or replace trigger trg_zz_record_assignments_added
  after insert on public.user_warehouse_assignments
  referencing new table as new_rows
  for each statement
  when (current_user = 'authenticated')
  execute function public.tg_record_assignment_change();

create or replace trigger trg_zz_record_assignments_changed
  after update on public.user_warehouse_assignments
  referencing old table as old_rows new table as new_rows
  for each statement
  when (current_user = 'authenticated')
  execute function public.tg_record_assignment_change();

create or replace trigger trg_zz_record_assignments_removed
  after delete on public.user_warehouse_assignments
  referencing old table as old_rows
  for each statement
  when (current_user = 'authenticated')
  execute function public.tg_record_assignment_change();

create or replace trigger trg_zz_record_overrides_added
  after insert on public.user_permission_overrides
  referencing new table as new_rows
  for each statement
  when (current_user = 'authenticated')
  execute function public.tg_record_override_change();

create or replace trigger trg_zz_record_overrides_changed
  after update on public.user_permission_overrides
  referencing old table as old_rows new table as new_rows
  for each statement
  when (current_user = 'authenticated')
  execute function public.tg_record_override_change();

create or replace trigger trg_zz_record_overrides_removed
  after delete on public.user_permission_overrides
  referencing old table as old_rows
  for each statement
  when (current_user = 'authenticated')
  execute function public.tg_record_override_change();

-- The fold trigger (0467): the same function, now also for the two driver
-- events. The name still sorts before zzz_deleted_users_ins.
create or replace trigger zz_fold_app_copy
  before insert on public.audit_logs
  for each row
  when (new.event in ('user.role.changed', 'organization.mfa_policy.changed', 'user.driver.marked', 'user.driver.unmarked'))
  execute function public.tg_audit_logs_fold_app_copy();

-- ═══ 3. Comments ═══════════════════════════════════════════════════════════
comment on function public.tg_record_member_change() is
  'AFTER row trigger on organization_members: writes one audit row per membership a signed-in member removes '
  '(organization_member.row.deleted), per change of the delivery driver flag (user.driver.marked or unmarked) and per '
  'change of the all warehouses flag (organization_member.all_warehouses.changed), in the transaction of the change: '
  'actor from the token, the membership as the entity, target_user_id, before, after, source database, made_as, aal. '
  'Writes nothing for a row removed with its organization. SECURITY DEFINER (audit_logs takes inserts from its owner '
  'only); runs only as a trigger.';

comment on function public.tg_record_assignment_change() is
  'AFTER statement trigger on user_warehouse_assignments: writes one audit row per organization and member a signed-in '
  'member''s insert, update or delete statement touched (user_warehouse_assignment.row.created, .changed or .deleted), '
  'with the count and the first twenty warehouse and charter ids, in the transaction of the change. An update that '
  'changes neither warehouse, charter, primary flag nor member writes nothing. SECURITY DEFINER; runs only as a trigger.';

comment on function public.tg_record_override_change() is
  'AFTER statement trigger on user_permission_overrides: writes one audit row per organization and member a signed-in '
  'member''s insert, update or delete statement touched (user_permission_override.row.created, .changed or .deleted), '
  'with the count and the first fifty permission names with their state (allow, deny or default), in the transaction '
  'of the change. An update that leaves every grant or restriction as it was writes nothing. SECURITY DEFINER; runs '
  'only as a trigger.';

comment on trigger trg_zz_record_member_removed on public.organization_members is
  'Records a membership a signed-in member removes in audit_logs, in the transaction of the change. The role test is in the WHEN.';
comment on trigger trg_zz_record_member_flags_changed on public.organization_members is
  'Records a change of the delivery driver flag or the all warehouses flag that a signed-in member makes in audit_logs, '
  'in the transaction of the change. A save that changes neither writes nothing.';
comment on trigger trg_zz_record_assignments_added on public.user_warehouse_assignments is
  'Records the warehouse assignments a signed-in member''s insert statement adds in audit_logs as one row per member, '
  'in the transaction of the change.';
comment on trigger trg_zz_record_assignments_changed on public.user_warehouse_assignments is
  'Records the warehouse assignments a signed-in member''s update statement changes in audit_logs as one row per member, '
  'in the transaction of the change.';
comment on trigger trg_zz_record_assignments_removed on public.user_warehouse_assignments is
  'Records the warehouse assignments a signed-in member''s delete statement removes in audit_logs as one row per member, '
  'in the transaction of the change.';
comment on trigger trg_zz_record_overrides_added on public.user_permission_overrides is
  'Records the permission exceptions a signed-in member''s insert statement adds in audit_logs as one row per member, '
  'in the transaction of the change.';
comment on trigger trg_zz_record_overrides_changed on public.user_permission_overrides is
  'Records the permission exceptions a signed-in member''s update statement changes in audit_logs as one row per member, '
  'in the transaction of the change.';
comment on trigger trg_zz_record_overrides_removed on public.user_permission_overrides is
  'Records the permission exceptions a signed-in member''s delete statement removes in audit_logs as one row per member, '
  'in the transaction of the change.';

comment on trigger zz_fold_app_copy on public.audit_logs is
  'Keeps one audit row per role, sign-in policy or delivery driver change: the app''s row for a change the database '
  'recorded is not stored. Created and dropped together with the recording triggers of those changes. The name sorts '
  'before zzz_deleted_users_ins, which stays the last BEFORE INSERT row trigger by name.';

-- ═══ 4. Post-check ═════════════════════════════════════════════════════════
do $s107_post$
declare
  v_bad   text := '';
  v_txt   text;
  r       record;
begin
  for r in
    select v.fn, v.want, md5(p.prosrc) as got_src, p.prosecdef as got_secdef,
           coalesce(array_to_string(p.proconfig, ';'), '') as got_cfg,
           pg_get_userbyid(p.proowner) as got_owner, coalesce(array_to_string(p.proacl, ','), '') as got_acl
      from (values
        ('tg_record_member_change',     'd4fbd04da978db110872e1a690e0bcfd'),
        ('tg_record_assignment_change', '059717bc82149da91970cbd75035ce51'),
        ('tg_record_override_change',   'eaca888a6dbee3c8fafb8f48412f67ea')
      ) v(fn, want)
      left join pg_proc p on p.oid = to_regprocedure('public.' || v.fn || '()')
  loop
    if r.got_src is distinct from r.want or r.got_secdef is not true or r.got_cfg <> 'search_path=""'
       or r.got_owner is distinct from 'postgres' or r.got_acl <> 'postgres=X/postgres' then
      v_bad := v_bad || format(' %s is not this file''s (md5 %s, definer %s, %s, owner %s, grants %s);',
                               r.fn, r.got_src, r.got_secdef, r.got_cfg, r.got_owner, r.got_acl);
    end if;
  end loop;

  -- 0467's functions are as the preflight saw them.
  if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.tg_audit_logs_fold_app_copy()'))
       is distinct from '40649a4104e742a7279becac17be93e0'
     or (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.tg_record_member_role_change()'))
       is distinct from '01c462764e39a56b9b7fd5a7490e5cfd' then
    v_bad := v_bad || ' one of 0467''s functions changed;';
  end if;

  -- The eight new triggers, by name, table, type and state.
  select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' '
                    order by c.relname, t.tgname) into v_txt
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.relnamespace = 'public'::regnamespace and not t.tgisinternal
     and t.tgname in ('trg_zz_record_member_removed', 'trg_zz_record_member_flags_changed',
                      'trg_zz_record_assignments_added', 'trg_zz_record_assignments_changed',
                      'trg_zz_record_assignments_removed', 'trg_zz_record_overrides_added',
                      'trg_zz_record_overrides_changed', 'trg_zz_record_overrides_removed');
  if v_txt is distinct from 'organization_members:trg_zz_record_member_flags_changed:17:O organization_members:trg_zz_record_member_removed:9:O user_permission_overrides:trg_zz_record_overrides_added:4:O user_permission_overrides:trg_zz_record_overrides_changed:16:O user_permission_overrides:trg_zz_record_overrides_removed:8:O user_warehouse_assignments:trg_zz_record_assignments_added:4:O user_warehouse_assignments:trg_zz_record_assignments_changed:16:O user_warehouse_assignments:trg_zz_record_assignments_removed:8:O' then
    v_bad := v_bad || format(' the triggers are not this file''s (%s);', coalesce(v_txt, 'none'));
  end if;

  -- The fold trigger: enabled, 0467's function, now four events.
  select substring(pg_get_triggerdef(t.oid) from 'WHEN \((.*)\) [A-Z]+ FUNCTION') || ':' || t.tgenabled::text || ':' || t.tgtype::text
         || ':' || (select p.proname from pg_proc p where p.oid = t.tgfoid)
    into v_txt
    from pg_trigger t
   where t.tgrelid = to_regclass('public.audit_logs') and t.tgname = 'zz_fold_app_copy' and not t.tgisinternal;
  if v_txt is distinct from '(new.event = ANY (ARRAY[''user.role.changed''::text, ''organization.mfa_policy.changed''::text, ''user.driver.marked''::text, ''user.driver.unmarked''::text])):O:7:tg_audit_logs_fold_app_copy' then
    v_bad := v_bad || format(' the fold trigger is not this file''s (%s);', coalesce(v_txt, 'none'));
  end if;

  -- Every other trigger of the four tables is as the preflight saw it.
  select string_agg(c.relname || ':' || t.tgname || ':' || t.tgtype::text || ':' || t.tgenabled::text, ' '
                    order by c.relname, t.tgname) into v_txt
    from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.relnamespace = 'public'::regnamespace and not t.tgisinternal
     and t.tgname not in ('trg_zz_record_member_removed', 'trg_zz_record_member_flags_changed',
                          'trg_zz_record_assignments_added', 'trg_zz_record_assignments_changed',
                          'trg_zz_record_assignments_removed', 'trg_zz_record_overrides_added',
                          'trg_zz_record_overrides_changed', 'trg_zz_record_overrides_removed')
     and c.relname in ('organization_members', 'user_warehouse_assignments', 'user_permission_overrides', 'audit_logs');
  if coalesce(v_txt, '') is distinct from coalesce(current_setting('s107.census', true), '') then
    v_bad := v_bad || ' the other triggers of the four tables changed;';
  end if;

  if v_bad <> '' then
    raise exception 's107_post:%', v_bad using errcode = '55000', hint = 's107_post';
  end if;
end
$s107_post$;

reset lock_timeout;
