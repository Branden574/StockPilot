-- 0576_order_attachment_and_calendar_rules.sql
--
-- Write rules follow the app's checks: order attachments (the table rows and
-- the stored files) and calendar events. Four row level security rules are
-- restated whole (order_request_attachments insert and delete, schedule_events
-- update and delete), three rules of the order-attachments bucket are dropped
-- and created again, and one read-only helper function is created. No row of
-- any table changes, and no table, column, trigger or table privilege is
-- created, changed or dropped.
--
-- ── WHAT ──────────────────────────────────────────────────────────────────
-- Each write below asks the database for what the app asks before it
-- (OrderAttachmentsService, ScheduleService): the member holds the
-- permission, the feature's module is on for the organization, and the member
-- may write in the warehouse the row belongs to. The owner, and an
-- owner-level Act-as seat, hold every permission by role. Whoever holds a
-- permission or a module is read through rls_orgs_with_permission and
-- rls_orgs_with_module, which the planner answers once per statement.
--
--   order_request_attachments, "order_request_attachments manager insert"
--     WITH CHECK  orders:approve; the Orders module; an order of the
--            organization in a delivery or completed status whose warehouse the
--            member may write in (user_can_access_warehouse with 'write':
--            owner, admin and manager in every warehouse of the organization,
--            staff in the ones they are assigned to, a viewer in none); then
--            every other term as it stood: the path is exactly
--            {organization}/{this order}/{file} with the web's file-name rule,
--            the stored file is in the bucket and readable to the caller, and
--            uploaded_by is the caller or empty.
--   order_request_attachments, "order_request_attachments manager delete"
--     USING  orders:approve; the Orders module; an order of the organization
--            whose warehouse the member may write in; and, for a Wet signature
--            photo, the audience as it stood (its uploader, or
--            order_signature_photo_reader).
--   order-attachments bucket (storage.objects), the write rule and the update
--   and delete rules, through the new
--   public.order_attachment_object_writable(p_name text, p_attachable_only
--   boolean): the stored file's name is exactly {organization}/{order}/{file},
--   the first two parts are uuids, the member holds orders:approve in that
--   organization, the Orders module is on, and the order is the
--   organization's, in a warehouse the member may write in; with
--   p_attachable_only (the write rule) the order is also in a delivery or
--   completed status. The update and delete rules keep the file's read rule
--   (order_attachment_object_readable) in front, as they did. A name that is
--   not of that shape answers false (a refusal), never an error. The read rule
--   is not changed. The three rules keep their names.
--   schedule_events_update  USING  a member of the organization; schedule:manage;
--            the Schedule module; the event has no warehouse, or one the member
--            may write in. WITH CHECK  the same, for the changed row, with
--            the terms the rule already held on it: its warehouse, the kit's
--            source warehouse and its order belong to the organization, and the
--            kit is the organization's.
--   schedule_events_delete  USING  a member of the organization; schedule:manage;
--            the Schedule module; the event has no warehouse, or one the member
--            may write in.
--   The insert rule of schedule_events and every read rule are as they were.
-- Rows that already exist are not touched; a change to one is judged by the
-- new terms.
--
-- ── GRANTS ────────────────────────────────────────────────────────────────
-- Decided here: no table privilege is changed (no GRANT or REVOKE on a table,
-- no ALTER DEFAULT PRIVILEGES). The new function is revoked from public and
-- anon and granted to authenticated and service_role (the rules run it as the
-- writer; its result is a boolean about the caller's own access).
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight, two blocks (catalog reads; then the EXECUTE check, which
--      reads no catalog table): refuse (55000, hint s11f_preflight, nothing
--      applied) unless the helpers the rules call are the bodies this file
--      was written against (md5 of prosrc), SECURITY DEFINER, owned by
--      postgres, with the search_path set; row level security is on and not
--      forced on the tables the rules touch; the two tables and the bucket
--      hold exactly the rules this file replaces or keeps (so a second run
--      stops here); the new function is not there; the triggers and
--      privileges of the two tables are as expected; and admin and manager are
--      exactly the roles that hold orders:approve and schedule:manage by
--      default (the owner holds every permission by role), so the change
--      cannot leave a default role without them.
--   1. The lock prelude (LOCKS below).
--   2. The function, the table rules, their comments.
--   3. Post-check (55000, hint s11f_postcheck): the two tables hold exactly
--      the new rules, the function, the helpers, triggers and privileges are as
--      expected, and the comments exist. It runs before the bucket's rules,
--      which come last in the file (the storage-policy order guard); their
--      text is pinned by the test.
--   4. The three bucket rules, then their comments.
--
-- ── LOCKS ─────────────────────────────────────────────────────────────────
-- DROP POLICY, CREATE POLICY, ALTER POLICY and COMMENT ON POLICY take ACCESS
-- EXCLUSIVE on public.order_request_attachments, public.schedule_events and
-- storage.objects and, through supautils (image 17.6.1.166), ACCESS EXCLUSIVE
-- on every existing table supautils.policy_grants lists for this role (auth,
-- storage and realtime tables, auth.users and auth.sessions among them), as
-- 0514 and later files measured. The rules and the function read
-- public.order_requests; the parser opens it ACCESS SHARE until the commit, so
-- the prelude takes that lock too, NOWAIT. The preflight deparses the rules
-- inside a block that is always undone, whose first statement takes ACCESS
-- SHARE NOWAIT on the tables it opens, so it ends holding no table lock. The
-- prelude takes all the locks at once, NOWAIT, retrying up to 40 times with a
-- 50 to 150 ms pause that holds nothing, and no later statement takes a new
-- table lock: the file never waits while holding one, so it cannot deadlock.
-- From the prelude to the commit (ms), reads of the locked tables, sign-ins,
-- token refreshes and storage and realtime requests wait for the hold.
-- lock_timeout 900ms bounds anything unforeseen.
-- scripts/db-concurrency/0576_migration_lock_footprint.sh measures all of
-- this. The file holds no trigger statement.
--
-- ── ERRORS ────────────────────────────────────────────────────────────────
-- 55000 hint s11f_preflight or s11f_postcheck: drift, or a second run; nothing
-- applied. 55P03: busy after 40 attempts, or the 900 ms cap; nothing applied,
-- run it again. Never 40001 or 40P01 (PostgREST retries those, 0367).
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After every lower number (written against the stack at 0572). The number
-- appears in no function body or pinned text: the test finds the recorded
-- statements by the migration's name.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre_s11f$
declare
  v_bad      text := '';
  v_found    jsonb := '{}'::jsonb;
  v_defaults text;
  v_trig     text;
  v_priv     text;
  r          record;
  -- The rules before this file, as the catalog deparses them (search_path
  -- 'public, extensions'): polname|polcmd|polpermissive|roles|using|check.
  v_att_old constant text := $q$order_request_attachments manager delete|d|true|authenticated|(has_org_role(organization_id, 'manager'::text) AND ((kind <> 'signature'::text) OR (uploaded_by = ( SELECT auth.uid() AS uid)) OR order_signature_photo_reader(order_request_id)))|-
order_request_attachments manager insert|a|true|authenticated|-|(has_org_role(organization_id, 'manager'::text) AND (EXISTS ( SELECT 1
   FROM order_requests o
  WHERE ((o.id = order_request_attachments.order_request_id) AND (o.organization_id = order_request_attachments.organization_id) AND (o.status = ANY (ARRAY['staged_for_pickup'::text, 'staged_for_delivery'::text, 'in_transit'::text, 'signature_requested'::text, 'completed'::text]))))) AND (split_part(storage_path, '/'::text, 1) = (organization_id)::text) AND (storage_path = (((((organization_id)::text || '/'::text) || (order_request_id)::text) || '/'::text) || split_part(storage_path, '/'::text, 3))) AND (split_part(storage_path, '/'::text, 3) ~ '^[A-Za-z0-9_-]{1,120}(\.[A-Za-z0-9]{1,10}){1,3}$'::text) AND (EXISTS ( SELECT 1
   FROM storage.objects so
  WHERE ((so.bucket_id = 'order-attachments'::text) AND (so.name = order_request_attachments.storage_path) AND order_attachment_object_readable(so.name, COALESCE(so.owner_id, (so.owner)::text))))) AND ((uploaded_by IS NULL) OR (uploaded_by = ( SELECT auth.uid() AS uid))))
order_request_attachments read|r|true|authenticated|(is_org_member(organization_id) AND ((kind <> 'signature'::text) OR (uploaded_by = ( SELECT auth.uid() AS uid)) OR order_signature_photo_reader(order_request_id)))|-$q$;
  v_sch_old constant text := $q$schedule_events_delete|d|true|authenticated|(( SELECT is_org_member(schedule_events.organization_id) AS is_org_member) AND ((created_by = auth.uid()) OR ( SELECT has_org_role(schedule_events.organization_id, 'manager'::text) AS has_org_role)) AND ( SELECT has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled))|-
schedule_events_insert|a|true|authenticated|-|(( SELECT is_org_member(schedule_events.organization_id) AS is_org_member) AND (created_by = auth.uid()) AND ((warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND ( SELECT warehouse_in_org(schedule_events.bundle_warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT order_request_in_org(schedule_events.order_request_id, schedule_events.organization_id) AS order_request_in_org) AND ( SELECT warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT bundle_in_org(schedule_events.bundle_id, schedule_events.organization_id) AS bundle_in_org) AND ( SELECT has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled))
schedule_events_select|r|true|authenticated|(( SELECT is_org_member(schedule_events.organization_id) AS is_org_member) AND ((warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, 'read'::text)))|-
schedule_events_update|w|true|authenticated|(( SELECT is_org_member(schedule_events.organization_id) AS is_org_member) AND ((created_by = auth.uid()) OR ( SELECT has_org_role(schedule_events.organization_id, 'manager'::text) AS has_org_role)) AND ( SELECT has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled))|(( SELECT is_org_member(schedule_events.organization_id) AS is_org_member) AND ((created_by = auth.uid()) OR ( SELECT has_org_role(schedule_events.organization_id, 'manager'::text) AS has_org_role)) AND ( SELECT warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT warehouse_in_org(schedule_events.bundle_warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT order_request_in_org(schedule_events.order_request_id, schedule_events.organization_id) AS order_request_in_org) AND ( SELECT bundle_in_org(schedule_events.bundle_id, schedule_events.organization_id) AS bundle_in_org) AND ( SELECT has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled))$q$;
  v_sto_old constant text := $q$order-attachments manager delete|d|true|authenticated|((bucket_id = 'order-attachments'::text) AND has_org_role(((storage.foldername(name))[1])::uuid, 'manager'::text) AND order_attachment_object_readable(name, COALESCE(owner_id, (owner)::text)))|-
order-attachments manager update|w|true|authenticated|((bucket_id = 'order-attachments'::text) AND has_org_role(((storage.foldername(name))[1])::uuid, 'manager'::text) AND order_attachment_object_readable(name, COALESCE(owner_id, (owner)::text)))|((bucket_id = 'order-attachments'::text) AND has_org_role(((storage.foldername(name))[1])::uuid, 'manager'::text) AND order_attachment_object_readable(name, COALESCE(owner_id, (owner)::text)))
order-attachments manager write|a|true|authenticated|-|((bucket_id = 'order-attachments'::text) AND has_org_role(((storage.foldername(name))[1])::uuid, 'manager'::text))
order-attachments read|r|true|authenticated|((bucket_id = 'order-attachments'::text) AND is_org_member(((storage.foldername(name))[1])::uuid) AND order_attachment_object_readable(name, COALESCE(owner_id, (owner)::text)))|-$q$;
  -- Select, insert, update and delete of anon, authenticated and service_role
  -- on the two tables, as the catalog reports them.
  v_priv_want constant text :=
    'anon.order_request_attachments=ffff authenticated.order_request_attachments=ttft service_role.order_request_attachments=tttt '
    'anon.schedule_events=tfff authenticated.schedule_events=tfft service_role.schedule_events=tttt';
begin
  -- The helpers the rules call: the bodies this file was written against,
  -- definer, owned by postgres, the search_path they were written with. That
  -- authenticated may call them is checked in the next block, which reads no
  -- catalog table.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.is_org_member(uuid)',                     '76492a6556e9f6a7c33d942aa9726f9f', '{search_path=public}'),
        ('public.has_permission(uuid,text)',               'cc0accdad7e2fdf4f88aa82aa887e85f', '{search_path=public}'),
        ('public.module_enabled(uuid,text)',               'df3260cbcd15f986798e5377d1e95dce', '{"search_path=public, pg_temp"}'),
        ('public.warehouse_in_org(uuid,uuid)',             'f2be5534bb6d64be28a9ee2dacc3d46d', '{search_path=public}'),
        ('public.order_request_in_org(uuid,uuid)',         '4d88c3f9eef0c34cece9d2d5bdd46b5f', '{search_path=public}'),
        ('public.bundle_in_org(uuid,uuid)',                '3c0ac30cf008e2a82e853cc30399d531', '{search_path=public}'),
        ('public.user_can_access_warehouse(uuid,uuid,text)', '6b0d95acda0562cdf5d87ab8c1afad44', '{search_path=public}'),
        ('public.rls_orgs_with_permission(text)',          'c346a5c3447b75be554030c0e505a497', '{"search_path=\"\""}'),
        ('public.rls_orgs_with_module(text)',              'ffe58d14e55e62bf5c8e98e67b1d3659', '{"search_path=\"\""}'),
        ('public.order_signature_photo_reader(uuid)',      '134e42576bea6b46504d84b32366e11f', '{"search_path=public, pg_temp"}'),
        ('public.order_attachment_object_readable(text,text)', 'd20e411aa633bf7c3de23af9b6743fe1', '{"search_path=public, pg_temp"}')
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

  -- The function the rules read the stored file's name with, and the one this
  -- file adds (it is not there yet; a second run stops here).
  if to_regprocedure('storage.foldername(text)') is null then
    v_bad := v_bad || ' storage.foldername(text) missing;';
  end if;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace
                and p.proname = 'order_attachment_object_writable') then
    v_bad := v_bad || ' public.order_attachment_object_writable exists;';
  end if;

  -- Row level security is on and not forced on the tables the rules touch.
  for r in
    select v.tbl, c.relrowsecurity, c.relforcerowsecurity
      from (values ('public.order_request_attachments'), ('public.schedule_events'),
                   ('public.order_requests'), ('storage.objects')) v(tbl)
      left join pg_class c on c.oid = to_regclass(v.tbl)
  loop
    if r.relrowsecurity is distinct from true or r.relforcerowsecurity is distinct from false then
      v_bad := v_bad || format(' %s(rls) drifted;', r.tbl);
    end if;
  end loop;

  -- The rules of the two tables and the order-attachments rules of the bucket,
  -- deparsed in a block that is always undone, with search_path pinned inside
  -- it, so the text does not depend on the session's search_path and nothing
  -- the block locks outlives it. The same block reads the roles that hold the
  -- two permissions by default. Variables keep their values when the block is
  -- undone.
  begin
    perform set_config('search_path', 'public, extensions', true);
    -- Deparsing a rule opens its table (ACCESS SHARE until this block is
    -- undone). Take the tables NOWAIT first, so that a table held ACCESS
    -- EXCLUSIVE by someone else fails this block at once (55P03, nothing
    -- applied) and the file never waits here holding a lock on another one.
    lock table only public.order_request_attachments, public.schedule_events,
                    public.order_requests, storage.objects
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
       where pol.polrelid in (to_regclass('public.order_request_attachments'), to_regclass('public.schedule_events'))
          or (pol.polrelid = to_regclass('storage.objects') and pol.polname like 'order-attachments %')
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    select string_agg(d.permission || '=' || d.roles, ' ' order by d.permission collate "C")
      into v_defaults
      from (select permission, string_agg(role, ',' order by role collate "C") as roles
              from public.role_default_permissions
             where permission in ('orders:approve', 'schedule:manage')
             group by permission) d;
    raise exception using errcode = 'XS11F', message = 'undo';
  exception when sqlstate 'XS11F' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('order_request_attachments', v_att_old), ('schedule_events', v_sch_old),
                   ('objects', v_sto_old)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' %s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;

  -- The lock-out guard: admin and manager hold orders:approve and
  -- schedule:manage by default, and the owner has no default row of its own
  -- (it holds every permission by role). The rules ask these permissions, so
  -- a different set would change who keeps the writes.
  if v_defaults is distinct from 'orders:approve=admin,manager schedule:manage=admin,manager' then
    v_bad := v_bad || format(' role_default_permissions drifted (defaults %s);',
                             coalesce(v_defaults, 'none'));
  end if;

  -- The triggers of the two tables.
  for r in
    select v.tbl, v.want, (select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                             from pg_trigger t
                            where t.tgrelid = to_regclass(v.tbl) and not t.tgisinternal) as got
      from (values
        ('public.order_request_attachments', null),
        ('public.schedule_events', 'schedule_events_enforce_writer:O,schedule_events_touch_updated_at:O,trg_zz_record_schedule_event_added:O,trg_zz_record_schedule_event_changed:O,trg_zz_record_schedule_event_removed:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O')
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
         (values ('order_request_attachments'), ('schedule_events')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's11f_preflight:%', v_bad using errcode = '55000', hint = 's11f_preflight';
  end if;
end
$pre_s11f$;

-- The preflight's second part: authenticated may call each helper (the rules
-- run as the writer). The block above has found every one of them.
do $pre_s11f$
declare
  v_bad text := '';
  v_sig text;
begin
  foreach v_sig in array array[
    'public.is_org_member(uuid)',
    'public.has_permission(uuid,text)',
    'public.module_enabled(uuid,text)',
    'public.warehouse_in_org(uuid,uuid)',
    'public.order_request_in_org(uuid,uuid)',
    'public.bundle_in_org(uuid,uuid)',
    'public.user_can_access_warehouse(uuid,uuid,text)',
    'public.rls_orgs_with_permission(text)',
    'public.rls_orgs_with_module(text)',
    'public.order_signature_photo_reader(uuid)',
    'public.order_attachment_object_readable(text,text)',
    'storage.foldername(text)']
  loop
    if not has_function_privilege('authenticated', v_sig::regprocedure, 'execute') then
      v_bad := v_bad || format(' %s drifted (authenticated may not call it);', v_sig);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 's11f_preflight:%', v_bad using errcode = '55000', hint = 's11f_preflight';
  end if;
end
$pre_s11f$;

-- ═══ 1. The lock prelude (see LOCKS above) ══════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level
-- LOCK TABLE refuses there, 0373); the locks last until the batch commits.
--   * public.order_requests: ACCESS SHARE (the parser opens it for the rules
--     and the function);
--   * the two tables and storage.objects: ACCESS EXCLUSIVE (their rule
--     statements);
--   * every existing table supautils.policy_grants lists for this role, the
--     parent only of a partitioned one: ACCESS EXCLUSIVE (supautils takes it
--     whenever this role runs a rule statement).
-- A busy table fails the attempt at once; the rollback releases what it took
-- and the next attempt starts after 50 to 150 ms holding no table lock. After
-- the 40th busy attempt the 55P03 is raised as it is and nothing is applied.
do $lock_s11f$
declare
  v_grants text := nullif(current_setting('supautils.policy_grants', true), '');
  v_name   text;
  v_rel    regclass;
  v_try    integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.order_requests in access share mode nowait;
      lock table only public.order_request_attachments, public.schedule_events, storage.objects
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
end $lock_s11f$;

-- ═══ 2a. The stored file's write rule ═══════════════════════════════════════
-- True when the file's name is exactly {organization}/{order}/{file} (two
-- folders, both uuids), the caller holds orders:approve in that organization,
-- the Orders module is on there, and the order is the organization's, in a
-- warehouse the caller may write in; with p_attachable_only the order is also
-- in a delivery or completed status (the statuses the attachments rule
-- accepts). Any other name, caller or order answers false.
create function public.order_attachment_object_writable(p_name text, p_attachable_only boolean)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select public.has_permission(f.org, 'orders:approve')
       and public.module_enabled(f.org, 'orders')
       and exists (
         select 1
           from public.order_requests o
          where o.id = f.ord
            and o.organization_id = f.org
            and (not p_attachable_only
                 or o.status in ('staged_for_pickup', 'staged_for_delivery', 'in_transit',
                                 'signature_requested', 'completed'))
            and public.user_can_access_warehouse((select auth.uid()), o.warehouse_id, 'write')
       )
      from (select case when f0.parts[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                        then f0.parts[1]::uuid end as org,
                   case when f0.parts[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                        then f0.parts[2]::uuid end as ord
              from (select storage.foldername(p_name) as parts) f0
             where coalesce(array_length(f0.parts, 1), 0) = 2) f
  ), false);
$$;
revoke all on function public.order_attachment_object_writable(text, boolean) from public, anon;
grant execute on function public.order_attachment_object_writable(text, boolean) to authenticated, service_role;
comment on function public.order_attachment_object_writable(text, boolean) is
  'S11-F: the write rule for a stored file in the order-attachments bucket, answered for the caller only: the name is '
  '{organization}/{order}/{file} (both uuids), the caller holds orders:approve in that organization with the Orders '
  'module on, and the order is the organization''s, in a warehouse the caller may write in; with p_attachable_only '
  'the order is also in a delivery or completed status. Any other name answers false. Read-only boolean used by the '
  'bucket''s write, update and delete rules.';

-- ═══ 2b. order_request_attachments ══════════════════════════════════════════
-- The insert check: the permission, the module and the warehouse term, then
-- every other term restated word for word.
alter policy "order_request_attachments manager insert" on public.order_request_attachments
  with check (
    organization_id in (select public.rls_orgs_with_permission('orders:approve'))
    and organization_id in (select public.rls_orgs_with_module('orders'))
    and exists (
      select 1 from public.order_requests o
      where o.id = order_request_attachments.order_request_id
        and o.organization_id = order_request_attachments.organization_id
        and o.status in (
          'staged_for_pickup', 'staged_for_delivery',
          'in_transit', 'signature_requested', 'completed'
        )
        and public.user_can_access_warehouse((select auth.uid()), o.warehouse_id, 'write')
    )
    and split_part(storage_path, '/', 1) = organization_id::text
    and storage_path = organization_id::text || '/' || order_request_id::text || '/'
                       || split_part(storage_path, '/', 3)
    and split_part(storage_path, '/', 3) ~ '^[A-Za-z0-9_-]{1,120}(\.[A-Za-z0-9]{1,10}){1,3}$'
    and exists (
      select 1 from storage.objects so
       where so.bucket_id = 'order-attachments'
         and so.name = order_request_attachments.storage_path
         and public.order_attachment_object_readable(so.name, coalesce(so.owner_id, so.owner::text))
    )
    and (uploaded_by is null or uploaded_by = (select auth.uid()))
  );

-- The delete check: the permission, the module and the warehouse term, then
-- the Wet signature photo audience restated word for word.
alter policy "order_request_attachments manager delete" on public.order_request_attachments
  using (
    organization_id in (select public.rls_orgs_with_permission('orders:approve'))
    and organization_id in (select public.rls_orgs_with_module('orders'))
    and exists (
      select 1 from public.order_requests o
      where o.id = order_request_attachments.order_request_id
        and o.organization_id = order_request_attachments.organization_id
        and public.user_can_access_warehouse((select auth.uid()), o.warehouse_id, 'write')
    )
    and (   kind <> 'signature'
         or uploaded_by = (select auth.uid())
         or public.order_signature_photo_reader(order_request_id))
  );

-- ═══ 2c. schedule_events ════════════════════════════════════════════════════
-- The update check: USING for the stored row, WITH CHECK for the changed row,
-- each asking the permission, the module and write access to the event's
-- warehouse (none passes), the changed row also keeping the terms it held.
alter policy schedule_events_update on public.schedule_events
  using (
    ( select public.is_org_member(schedule_events.organization_id) )
    and ( select public.has_permission(schedule_events.organization_id, 'schedule:manage') )
    and ( select public.module_enabled(schedule_events.organization_id, 'schedule') )
    and ( schedule_events.warehouse_id is null
          or public.user_can_access_warehouse(auth.uid(), schedule_events.warehouse_id, 'write') )
  )
  with check (
    ( select public.is_org_member(schedule_events.organization_id) )
    and ( select public.warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id) )
    and ( select public.warehouse_in_org(schedule_events.bundle_warehouse_id, schedule_events.organization_id) )
    and ( select public.order_request_in_org(schedule_events.order_request_id, schedule_events.organization_id) )
    and ( select public.bundle_in_org(schedule_events.bundle_id, schedule_events.organization_id) )
    and ( select public.has_permission(schedule_events.organization_id, 'schedule:manage') )
    and ( select public.module_enabled(schedule_events.organization_id, 'schedule') )
    and ( schedule_events.warehouse_id is null
          or public.user_can_access_warehouse(auth.uid(), schedule_events.warehouse_id, 'write') )
  );

alter policy schedule_events_delete on public.schedule_events
  using (
    ( select public.is_org_member(schedule_events.organization_id) )
    and ( select public.has_permission(schedule_events.organization_id, 'schedule:manage') )
    and ( select public.module_enabled(schedule_events.organization_id, 'schedule') )
    and ( schedule_events.warehouse_id is null
          or public.user_can_access_warehouse(auth.uid(), schedule_events.warehouse_id, 'write') )
  );

-- ═══ 2d. Comments ═══════════════════════════════════════════════════════════
comment on policy "order_request_attachments manager insert" on public.order_request_attachments is
  'S11-F: a member who holds orders:approve, with the Orders module on, adds an attachment to an order of the '
  'organization in a delivery or completed status whose warehouse they may write in; its path is exactly '
  '{organization}/{order}/{file} with the web''s file-name rule, the stored file is in the bucket and readable to the '
  'caller under order_attachment_object_readable, and uploaded_by is the caller or empty. The name is historical.';
comment on policy "order_request_attachments manager delete" on public.order_request_attachments is
  'S11-F: a member who holds orders:approve, with the Orders module on, removes an attachment of an order of the '
  'organization whose warehouse they may write in; a Wet signature photo only when they added it or '
  'order_signature_photo_reader says yes. The name is historical.';
comment on policy schedule_events_update on public.schedule_events is
  'S11-F: a member who holds schedule:manage, with the Schedule module on, updates an event that has no warehouse or '
  'one they may write in; the new row keeps both warehouses, its linked order and its kit in the organization and '
  'names no warehouse they may not write in.';
comment on policy schedule_events_delete on public.schedule_events is
  'S11-F: a member who holds schedule:manage, with the Schedule module on, deletes an event that has no warehouse or '
  'one they may write in.';

-- ═══ 3. Post-check (everything but the bucket's rules) ══════════════════════
-- The bucket's rules come after this block and nothing may follow them but
-- comments (storage-policy-order.guard.test.ts), so the test pins their text.
do $post_s11f$
declare
  v_bad      text := '';
  v_found    jsonb := '{}'::jsonb;
  v_priv     text;
  v_trig     text;
  r          record;
  v_att_new constant text := $q$order_request_attachments manager delete|d|true|authenticated|((organization_id IN ( SELECT rls_orgs_with_permission('orders:approve'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('orders'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1
   FROM order_requests o
  WHERE ((o.id = order_request_attachments.order_request_id) AND (o.organization_id = order_request_attachments.organization_id) AND user_can_access_warehouse(( SELECT auth.uid() AS uid), o.warehouse_id, 'write'::text)))) AND ((kind <> 'signature'::text) OR (uploaded_by = ( SELECT auth.uid() AS uid)) OR order_signature_photo_reader(order_request_id)))|-
order_request_attachments manager insert|a|true|authenticated|-|((organization_id IN ( SELECT rls_orgs_with_permission('orders:approve'::text) AS rls_orgs_with_permission)) AND (organization_id IN ( SELECT rls_orgs_with_module('orders'::text) AS rls_orgs_with_module)) AND (EXISTS ( SELECT 1
   FROM order_requests o
  WHERE ((o.id = order_request_attachments.order_request_id) AND (o.organization_id = order_request_attachments.organization_id) AND (o.status = ANY (ARRAY['staged_for_pickup'::text, 'staged_for_delivery'::text, 'in_transit'::text, 'signature_requested'::text, 'completed'::text])) AND user_can_access_warehouse(( SELECT auth.uid() AS uid), o.warehouse_id, 'write'::text)))) AND (split_part(storage_path, '/'::text, 1) = (organization_id)::text) AND (storage_path = (((((organization_id)::text || '/'::text) || (order_request_id)::text) || '/'::text) || split_part(storage_path, '/'::text, 3))) AND (split_part(storage_path, '/'::text, 3) ~ '^[A-Za-z0-9_-]{1,120}(\.[A-Za-z0-9]{1,10}){1,3}$'::text) AND (EXISTS ( SELECT 1
   FROM storage.objects so
  WHERE ((so.bucket_id = 'order-attachments'::text) AND (so.name = order_request_attachments.storage_path) AND order_attachment_object_readable(so.name, COALESCE(so.owner_id, (so.owner)::text))))) AND ((uploaded_by IS NULL) OR (uploaded_by = ( SELECT auth.uid() AS uid))))
order_request_attachments read|r|true|authenticated|(is_org_member(organization_id) AND ((kind <> 'signature'::text) OR (uploaded_by = ( SELECT auth.uid() AS uid)) OR order_signature_photo_reader(order_request_id)))|-$q$;
  v_sch_new constant text := $q$schedule_events_delete|d|true|authenticated|(( SELECT is_org_member(schedule_events.organization_id) AS is_org_member) AND ( SELECT has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled) AND ((warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))|-
schedule_events_insert|a|true|authenticated|-|(( SELECT is_org_member(schedule_events.organization_id) AS is_org_member) AND (created_by = auth.uid()) AND ((warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND ( SELECT warehouse_in_org(schedule_events.bundle_warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT order_request_in_org(schedule_events.order_request_id, schedule_events.organization_id) AS order_request_in_org) AND ( SELECT warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT bundle_in_org(schedule_events.bundle_id, schedule_events.organization_id) AS bundle_in_org) AND ( SELECT has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled))
schedule_events_select|r|true|authenticated|(( SELECT is_org_member(schedule_events.organization_id) AS is_org_member) AND ((warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, 'read'::text)))|-
schedule_events_update|w|true|authenticated|(( SELECT is_org_member(schedule_events.organization_id) AS is_org_member) AND ( SELECT has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled) AND ((warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))|(( SELECT is_org_member(schedule_events.organization_id) AS is_org_member) AND ( SELECT warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT warehouse_in_org(schedule_events.bundle_warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT order_request_in_org(schedule_events.order_request_id, schedule_events.organization_id) AS order_request_in_org) AND ( SELECT bundle_in_org(schedule_events.bundle_id, schedule_events.organization_id) AS bundle_in_org) AND ( SELECT has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled) AND ((warehouse_id IS NULL) OR user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))$q$;
  v_priv_want constant text :=
    'anon.order_request_attachments=ffff authenticated.order_request_attachments=ttft service_role.order_request_attachments=tttt '
    'anon.schedule_events=tfff authenticated.schedule_events=tfft service_role.schedule_events=tttt';
begin
  -- The rules: the new text only.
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
       where pol.polrelid in (to_regclass('public.order_request_attachments'), to_regclass('public.schedule_events'))
       group by c.relname
    loop
      v_found := v_found || jsonb_build_object(r.tbl, r.pols);
    end loop;
    raise exception using errcode = 'XS11F', message = 'undo';
  exception when sqlstate 'XS11F' then
    null;
  end;
  for r in
    select v.tbl, v.want
      from (values ('order_request_attachments', v_att_new), ('schedule_events', v_sch_new)) v(tbl, want)
  loop
    if (v_found ->> r.tbl) is distinct from r.want then
      v_bad := v_bad || format(' %s(policies) drifted (found md5 %s);', r.tbl,
                               coalesce(md5(v_found ->> r.tbl), 'none'));
    end if;
  end loop;

  -- The comments.
  if (select count(*)
        from pg_policy pol
       where pol.polrelid in (to_regclass('public.order_request_attachments'), to_regclass('public.schedule_events'))
         and obj_description(pol.oid, 'pg_policy') like 'S11-F:%') <> 4 then
    v_bad := v_bad || ' comments drifted;';
  end if;

  -- The new function: body, security mode, volatility, search_path, owner,
  -- who may run it, comment.
  for r in
    select p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.provolatile, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner, array_to_string(p.proacl, ',') as acl,
           obj_description(p.oid, 'pg_proc') as cmt
      from (select to_regprocedure('public.order_attachment_object_writable(text,boolean)') as o) v
      left join pg_proc p on p.oid = v.o
  loop
    if r.poid is null then
      v_bad := v_bad || ' public.order_attachment_object_writable(text,boolean) missing;';
    elsif r.got <> 'fd16d7baab3d0746a9890440001ffa38' or not r.prosecdef or r.provolatile <> 's'
          or r.gotcfg is distinct from '{"search_path=\"\""}' or r.owner <> 'postgres'
          or r.acl is distinct from 'postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres'
          or r.cmt is null or r.cmt not like 'S11-F:%' then
      v_bad := v_bad || ' public.order_attachment_object_writable(text,boolean) drifted;';
    end if;
  end loop;

  -- The helpers the rules call, unchanged.
  for r in
    select v.sig, v.want, v.cfg, p.oid as poid, md5(p.prosrc) as got, p.prosecdef, p.proconfig::text as gotcfg,
           pg_get_userbyid(p.proowner) as owner
      from (values
        ('public.is_org_member(uuid)',                     '76492a6556e9f6a7c33d942aa9726f9f', '{search_path=public}'),
        ('public.has_permission(uuid,text)',               'cc0accdad7e2fdf4f88aa82aa887e85f', '{search_path=public}'),
        ('public.module_enabled(uuid,text)',               'df3260cbcd15f986798e5377d1e95dce', '{"search_path=public, pg_temp"}'),
        ('public.warehouse_in_org(uuid,uuid)',             'f2be5534bb6d64be28a9ee2dacc3d46d', '{search_path=public}'),
        ('public.order_request_in_org(uuid,uuid)',         '4d88c3f9eef0c34cece9d2d5bdd46b5f', '{search_path=public}'),
        ('public.bundle_in_org(uuid,uuid)',                '3c0ac30cf008e2a82e853cc30399d531', '{search_path=public}'),
        ('public.user_can_access_warehouse(uuid,uuid,text)', '6b0d95acda0562cdf5d87ab8c1afad44', '{search_path=public}'),
        ('public.rls_orgs_with_permission(text)',          'c346a5c3447b75be554030c0e505a497', '{"search_path=\"\""}'),
        ('public.rls_orgs_with_module(text)',              'ffe58d14e55e62bf5c8e98e67b1d3659', '{"search_path=\"\""}'),
        ('public.order_signature_photo_reader(uuid)',      '134e42576bea6b46504d84b32366e11f', '{"search_path=public, pg_temp"}'),
        ('public.order_attachment_object_readable(text,text)', 'd20e411aa633bf7c3de23af9b6743fe1', '{"search_path=public, pg_temp"}')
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
      from (values ('public.order_request_attachments'), ('public.schedule_events'),
                   ('public.order_requests'), ('storage.objects')) v(tbl)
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
        ('public.order_request_attachments', null),
        ('public.schedule_events', 'schedule_events_enforce_writer:O,schedule_events_touch_updated_at:O,trg_zz_record_schedule_event_added:O,trg_zz_record_schedule_event_changed:O,trg_zz_record_schedule_event_removed:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O')
      ) v(tbl, want)
  loop
    if r.got is distinct from r.want then
      v_trig := coalesce(v_trig, '') || format(' %s: %s;', r.tbl, coalesce(r.got, 'none'));
    end if;
  end loop;
  if v_trig is not null then
    v_bad := v_bad || ' triggers drifted (' || v_trig || ');';
  end if;

  -- The table privileges, as before.
  select string_agg(r2.role || '.' || c.t || '='
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                    || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end,
                    ' ' order by c.t collate "C", r2.role collate "C")
    into v_priv
    from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
         (values ('order_request_attachments'), ('schedule_events')) c(t);
  if v_priv is distinct from v_priv_want then
    v_bad := v_bad || format(' privileges drifted (found %s);', v_priv);
  end if;

  if v_bad <> '' then
    raise exception 's11f_postcheck:%', v_bad using errcode = '55000', hint = 's11f_postcheck';
  end if;
end
$post_s11f$;

-- ═══ 4. The order-attachments bucket (last: storage) ════════════════════════
-- The write, update and delete rules dropped and created again, each through
-- order_attachment_object_writable; the update and delete rules keep the
-- file's read rule in front. The read rule stays. Nothing may follow these
-- statements but comments on them and the lock_timeout reset
-- (storage-policy-order.guard.test.ts).
drop policy "order-attachments manager write" on storage.objects;
drop policy "order-attachments manager update" on storage.objects;
drop policy "order-attachments manager delete" on storage.objects;

create policy "order-attachments manager write"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'order-attachments'
    and public.order_attachment_object_writable(name, true)
  );

create policy "order-attachments manager update"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'order-attachments'
    and public.order_attachment_object_writable(name, false)
    and public.order_attachment_object_readable(name, coalesce(owner_id, owner::text))
  )
  with check (
    bucket_id = 'order-attachments'
    and public.order_attachment_object_writable(name, false)
    and public.order_attachment_object_readable(name, coalesce(owner_id, owner::text))
  );

create policy "order-attachments manager delete"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'order-attachments'
    and public.order_attachment_object_writable(name, false)
    and public.order_attachment_object_readable(name, coalesce(owner_id, owner::text))
  );

comment on policy "order-attachments manager write" on storage.objects is
  'S11-F: a stored file is added to the order-attachments bucket by a member who holds orders:approve, with the Orders '
  'module on, for an order of the organization in a delivery or completed status whose warehouse they may write in '
  '(order_attachment_object_writable), and the name is {organization}/{order}/{file}. The name is historical.';
comment on policy "order-attachments manager update" on storage.objects is
  'S11-F: a stored file in the order-attachments bucket is changed by a member who holds orders:approve, with the '
  'Orders module on, for an order of the organization whose warehouse they may write in, and who may read the file '
  '(order_attachment_object_writable, order_attachment_object_readable). The name is historical.';
comment on policy "order-attachments manager delete" on storage.objects is
  'S11-F: a stored file in the order-attachments bucket is removed by a member who holds orders:approve, with the '
  'Orders module on, for an order of the organization whose warehouse they may write in, and who may read the file '
  '(order_attachment_object_writable, order_attachment_object_readable). The name is historical.';

reset lock_timeout;
