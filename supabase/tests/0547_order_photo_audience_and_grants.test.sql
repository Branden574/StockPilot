-- supabase/tests/0547_order_photo_audience_and_grants.test.sql
-- pgTAP proof for migration 0547 (docket S3, part S3c).
--
-- A. Wet signature photos (kind 'signature'), rows and stored files: read and
--    removed by people who may approve orders (orders:approve, any role, any
--    warehouse), the order's driver (read) and the person who added it. Each
--    stored file is named by at most one row, a row's path is exactly
--    {organization}/{its order}/{file} with the web's file-name rule
--    (OBJECT_FILENAME_SEGMENT), the stored file is already in the bucket and
--    readable to the caller, and a row names the caller or nobody as the
--    person who added it. A stored file no row names is read by the member
--    who uploaded it and by approvers of its organization. The bucket's
--    update and delete rules ask the same as its read rule. The web's and the
--    phone's file names and the app's INSERT ... RETURNING pass; the service
--    role writes under the privileges it holds.
-- G. Table privileges: anon holds nothing on order_request_attachments,
--    shipments or shipment_lines; authenticated holds SELECT, INSERT and
--    DELETE on attachments, no SELECT, INSERT, UPDATE or DELETE on shipments
--    or shipment_lines, and no DELETE on order_requests; service_role keeps
--    its privileges.
-- S. Schedule events: every write asks schedule:manage and the Schedule
--    module; an insert or update names a kit of the event's organization; the
--    creator or a manager updates and deletes. The web's, the phone's and the
--    admin client's writes are covered.
-- F. The three helpers: SECURITY DEFINER, STABLE, search_path pinned, no
--    EXECUTE for anon; what each answers.
-- P. Policy text: the restated policies carry the new terms and keep every
--    earlier one; the unique index.
-- R. The file's preflight, lock prelude and post-check, run again from the
--    statements the CLI recorded (0538's pattern): each stops on drift and
--    passes on the state it expects; the prelude's lock footprint.
-- K. What every default role keeps doing.
-- Personas: anon, a viewer, staff, staff granted orders:approve, staff who
-- drives the order, staff granted schedule:manage, a manager, two managers
-- whose orders:approve is turned off, a manager whose schedule:manage is
-- turned off, an admin, the owner, a manager of another organization, a
-- pending manager, a disabled manager, a manager on an expired act-as seat,
-- and the service role. Made-up data only.

begin;
-- Re-pinned by stack/0639: the pins follow the wrapped text of the rules; the replay of an earlier file's own checks (undone blocks only) runs on the rules as that file left them.
create function pg_temp.at0639(p_tbl text, p_pol text, p_md5 text) returns boolean language plpgsql as $$
declare v_sp text := current_setting('search_path'); v boolean;
begin
  perform set_config('search_path', '', true);
  select md5(coalesce(pg_get_expr(polqual, polrelid), '-') || '|' || coalesce(pg_get_expr(polwithcheck, polrelid), '-')) = p_md5 into v
    from pg_policy where polrelid = ('public.' || quote_ident(p_tbl))::regclass and polname = p_pol;
  perform set_config('search_path', v_sp, true);
  return coalesce(v, false);
end $$;
create function pg_temp.back0639() returns void language plpgsql as $$
begin
  if pg_temp.at0639('organization_members', 'organization_members_delete', 'cf184702c2bb3899bd2f1654aee9b710') then alter policy organization_members_delete on public.organization_members using (((user_id = auth.uid()) OR (( SELECT public.has_org_role(organization_members.organization_id, 'admin'::text) AS has_org_role) AND ( SELECT public.has_permission(organization_members.organization_id, 'members:remove'::text) AS has_permission)))); end if;
  if pg_temp.at0639('schedule_events', 'schedule_events_delete', 'cf17479c563e26052bdd17e0b33d0e4c') then alter policy schedule_events_delete on public.schedule_events using ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))); end if;
  if pg_temp.at0639('schedule_events', 'schedule_events_insert', 'a48b1b9ebaf4158b9d7bd43c0da4f3a1') then alter policy schedule_events_insert on public.schedule_events with check ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND (created_by = auth.uid()) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)) AND ( SELECT public.warehouse_in_org(schedule_events.bundle_warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT public.order_request_in_org(schedule_events.order_request_id, schedule_events.organization_id) AS order_request_in_org) AND ( SELECT public.warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT public.bundle_in_org(schedule_events.bundle_id, schedule_events.organization_id) AS bundle_in_org) AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled))); end if;
  if pg_temp.at0639('schedule_events', 'schedule_events_select', '6aaa4f342bc40860e365813e84682a39') then alter policy schedule_events_select on public.schedule_events using ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'read'::text)))); end if;
  if pg_temp.at0639('schedule_events', 'schedule_events_update', 'e1267d962b001068caad2a07238c47f7') then alter policy schedule_events_update on public.schedule_events using ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))) with check ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member) AND ( SELECT public.warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT public.warehouse_in_org(schedule_events.bundle_warehouse_id, schedule_events.organization_id) AS warehouse_in_org) AND ( SELECT public.order_request_in_org(schedule_events.order_request_id, schedule_events.organization_id) AS order_request_in_org) AND ( SELECT public.bundle_in_org(schedule_events.bundle_id, schedule_events.organization_id) AS bundle_in_org) AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission) AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled) AND ((warehouse_id IS NULL) OR public.user_can_access_warehouse(auth.uid(), warehouse_id, 'write'::text)))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_orgmates', '730f6d189e4eef7fde84f84e7af684a7') then alter policy user_profiles_select_orgmates on public.user_profiles using ((EXISTS ( SELECT 1 FROM (public.organization_members me JOIN public.organization_members them ON ((them.organization_id = me.organization_id))) WHERE ((me.user_id = auth.uid()) AND (me.accepted_at IS NOT NULL) AND (them.user_id = user_profiles.id))))); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_select_self', 'fced6467551fd197302c0fbf7098b298') then alter policy user_profiles_select_self on public.user_profiles using ((id = auth.uid())); end if;
  if pg_temp.at0639('user_profiles', 'user_profiles_update_self', '7e8f0ccaf39b6f8f4b693541ab982da6') then alter policy user_profiles_update_self on public.user_profiles using ((id = auth.uid())) with check ((id = auth.uid())); end if;
  if pg_temp.at0639('user_warehouse_assignments', 'uwa_select_own', '77c2a4ef442e93891b23291189f8450e') then alter policy uwa_select_own on public.user_warehouse_assignments using (((user_id = auth.uid()) OR ( SELECT public.has_org_role(user_warehouse_assignments.organization_id, 'admin'::text) AS has_org_role))); end if;
  if pg_temp.at0639('warehouses', 'warehouses_select', '20d05de01b363d6099bab963f4c0ba02') then alter policy warehouses_select on public.warehouses using ((( SELECT public.is_org_member(warehouses.organization_id) AS is_org_member) AND (( SELECT public.has_org_role(warehouses.organization_id, 'manager'::text) AS has_org_role) OR public.user_can_access_warehouse(auth.uid(), id, 'read'::text)))); end if;
end $$;
select plan(95);
-- Re-pinned by fix/attachment-rows-are-inserted-by-the-server-only: the member insert rule and the INSERT privilege of order_request_attachments that the migration 0629 removes are put back first (rolled back with the file), as this file proves the rules and privileges as they stood before it.
create temp table repin_no_locks as
select 'none'::text as v
 where not exists (select 1 from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
                    where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted and c.relkind in ('r', 'p')
                      and n.nspname in ('public', 'auth', 'storage', 'realtime')
                      and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock'));
create policy "order_request_attachments manager insert" on public.order_request_attachments for insert to authenticated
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
comment on policy "order_request_attachments manager insert" on public.order_request_attachments is
  'S11-F: a member who holds orders:approve, with the Orders module on, adds an attachment to an order of the '
  'organization in a delivery or completed status whose warehouse they may write in; its path is exactly '
  '{organization}/{order}/{file} with the web''s file-name rule, the stored file is in the bucket and readable to the '
  'caller under order_attachment_object_readable, and uploaded_by is the caller or empty. The name is historical.';
revoke all on table public.order_request_attachments from authenticated, service_role;
grant select, insert, delete on table public.order_request_attachments to authenticated;
grant select, insert, update, delete, truncate, references, trigger, maintain on table public.order_request_attachments to service_role;
-- Re-pinned by S6p: the session rule is taken out inside each undone block before the pins.
create function pg_temp.s6p_gate_off() returns void language plpgsql as $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.order_request_attachments',
  'public.schedule_events'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA   '\'e5547000-0000-4000-8000-00000000000a\''
\set orgB   '\'e5547000-0000-4000-8000-00000000000b\''
\set own    '\'e5547000-0000-4000-8000-0000000000a0\''
\set mgrY   '\'e5547000-0000-4000-8000-0000000000a1\''
\set mgrN   '\'e5547000-0000-4000-8000-0000000000a2\''
\set mgrN2  '\'e5547000-0000-4000-8000-0000000000a3\''
\set stf    '\'e5547000-0000-4000-8000-0000000000a4\''
\set stfAp  '\'e5547000-0000-4000-8000-0000000000a5\''
\set stfDrv '\'e5547000-0000-4000-8000-0000000000a6\''
\set stfSch '\'e5547000-0000-4000-8000-0000000000a7\''
\set vwr    '\'e5547000-0000-4000-8000-0000000000a8\''
\set adm    '\'e5547000-0000-4000-8000-0000000000a9\''
\set mgrS0  '\'e5547000-0000-4000-8000-0000000000aa\''
\set mgrP   '\'e5547000-0000-4000-8000-0000000000ab\''
\set mgrD   '\'e5547000-0000-4000-8000-0000000000ac\''
\set mgrX   '\'e5547000-0000-4000-8000-0000000000ad\''
\set mgrB   '\'e5547000-0000-4000-8000-0000000000b1\''
\set whA    '\'e5547000-0000-4000-8000-0000000000d1\''
\set whB    '\'e5547000-0000-4000-8000-0000000000d2\''
\set oDone  '\'e5547000-0000-4000-8000-000000000201\''
\set oDone2 '\'e5547000-0000-4000-8000-000000000202\''
\set bunA   '\'e5547000-0000-4000-8000-000000000401\''
\set bunB   '\'e5547000-0000-4000-8000-000000000402\''
\set evA    '\'e5547000-0000-4000-8000-000000000501\''
\set evSch  '\'e5547000-0000-4000-8000-000000000502\''
\set evStf  '\'e5547000-0000-4000-8000-000000000503\''
\set P1     '\'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/11111111-1111-4111-8111-111111111111.jpg\''
\set P2     '\'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/22222222-2222-4222-8222-222222222222.jpg\''
\set P3     '\'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000202/33333333-3333-4333-8333-333333333333.jpg\''
\set P4     '\'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/44444444-4444-4444-8444-444444444444.jpg\''
\set P5     '\'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/55555555-5555-4555-8555-555555555555.jpg\''
\set R1     '\'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/r1r1r1r1r1r1.jpg\''
\set R2     '\'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/r2r2r2r2r2r2.jpg\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:own,    's3-own@example.test',    '{}'::jsonb), (:mgrY,  's3-mgry@example.test',  '{}'::jsonb),
  (:mgrN,   's3-mgrn@example.test',   '{}'::jsonb), (:mgrN2, 's3-mgrn2@example.test', '{}'::jsonb),
  (:stf,    's3-stf@example.test',    '{}'::jsonb), (:stfAp, 's3-stfap@example.test', '{}'::jsonb),
  (:stfDrv, 's3-stfdrv@example.test', '{}'::jsonb), (:stfSch, 's3-stfsch@example.test', '{}'::jsonb),
  (:vwr,    's3-vwr@example.test',    '{}'::jsonb), (:adm,   's3-adm@example.test',   '{}'::jsonb),
  (:mgrS0,  's3-mgrs0@example.test',  '{}'::jsonb), (:mgrP,  's3-mgrp@example.test',  '{}'::jsonb),
  (:mgrD,   's3-mgrd@example.test',   '{}'::jsonb), (:mgrX,  's3-mgrx@example.test',  '{}'::jsonb),
  (:mgrB,   's3-mgrb@example.test',   '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'S3 Test A', 's3-test-a'), (:orgB, 'S3 Test B', 's3-test-b');
update public.organizations set mfa_policy = 'optional' where id in (:orgA, :orgB);
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :own, 'owner', now(), null),   (:orgA, :adm, 'admin', now(), null),
  (:orgA, :mgrY, 'manager', now(), null), (:orgA, :mgrN, 'manager', now(), null), (:orgA, :mgrN2, 'manager', now(), null),
  (:orgA, :mgrS0, 'manager', now(), null),
  (:orgA, :stf, 'staff', now(), null),   (:orgA, :stfAp, 'staff', now(), null),
  (:orgA, :stfDrv, 'staff', now(), null), (:orgA, :stfSch, 'staff', now(), null),
  (:orgA, :vwr, 'viewer', now(), null),
  (:orgA, :mgrP, 'manager', null, null),                         -- invited, not accepted
  (:orgA, :mgrD, 'manager', now(), null),                        -- disabled below
  (:orgA, :mgrX, 'manager', now(), now() - interval '1 hour'),   -- act-as seat, expired
  (:orgB, :mgrB, 'manager', now(), null);
update public.user_profiles set disabled_at = now(), disabled_reason = 'policy_violation' where id = :mgrD;
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA, :orgA, 'S3 Main', 'WH-S3CA', 'active'), (:whB, :orgB, 'S3 B', 'WH-S3CB', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, charter_id, is_primary) values
  (:orgA, :stf, :whA, null, true), (:orgA, :stfAp, :whA, null, true),
  (:orgA, :stfDrv, :whA, null, true), (:orgA, :stfSch, :whA, null, true);
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :mgrN, 'orders:approve', false), (:orgA, :mgrN2, 'orders:approve', false),
  (:orgA, :stfAp, 'orders:approve', true), (:orgA, :stfSch, 'schedule:manage', true),
  (:orgA, :mgrS0, 'schedule:manage', false);

-- Two completed orders: oDone is driven by stfDrv, oDone2 has no driver.
insert into public.order_requests (id, organization_id, warehouse_id, source, status, requester_user_id,
                                   fulfillment_type, assigned_delivery_user_id) values
  (:oDone,  :orgA, :whA, 'internal', 'completed', :stf, 'pickup', :stfDrv),
  (:oDone2, :orgA, :whA, 'internal', 'completed', :stf, 'pickup', null);
insert into public.bundles (id, organization_id, name) values
  (:bunA, :orgA, 'S3 A kit'), (:bunB, :orgB, 'S3 B kit');

-- Rows: on oDone a drop-off photo and a Wet signature photo added by the
-- approving manager, and a Wet signature photo with no uploader (an older
-- phone's write); on oDone2 a Wet signature photo. Files for each, and two
-- files no row names yet, uploaded by mgrN2 (owner_id on this storage server;
-- owner alone on an older one).
insert into public.order_request_attachments (organization_id, order_request_id, storage_path, kind, content_type, uploaded_by) values
  (:orgA, :oDone,  :P1, 'dropoff_photo', 'image/jpeg', :mgrY),
  (:orgA, :oDone,  :P2, 'signature',     'image/jpeg', :mgrY),
  (:orgA, :oDone2, :P3, 'signature',     'image/jpeg', :mgrY),
  (:orgA, :oDone,  :P5, 'signature',     'image/jpeg', null);
insert into storage.objects (bucket_id, name, owner, owner_id) values
  ('order-attachments', :P1, null, null), ('order-attachments', :P2, null, null),
  ('order-attachments', :P3, null, null), ('order-attachments', :P5, null, null),
  ('order-attachments', :R1, null, 'e5547000-0000-4000-8000-0000000000a3'),
  ('order-attachments', :R2, :mgrN2, null);
insert into public.schedule_events (id, organization_id, title, starts_at, status, created_by) values
  (:evA,   :orgA, 'S3 manager event', now() + interval '2 days', 'scheduled', :mgrY),
  (:evSch, :orgA, 'S3 staff event',   now() + interval '2 days', 'scheduled', :stfSch),
  (:evStf, :orgA, 'S3 older event',   now() + interval '2 days', 'scheduled', :stf);

-- Runs p_sql as p_as with p_sub's claims; returns its single value, or
-- ERR:<sqlstate>. The role and claims are put back either way.
create function pg_temp.run(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    return 'ERR:' || v_state;
  end;
  return coalesce(v, 'null');
end $$;
-- Runs a write (no RETURNING needed) as p_as, reads p_check as postgres, then
-- undoes both: returns 'rows=<affected>' plus '|<check>', or ERR:<sqlstate>.
create function pg_temp.undo(p_as text, p_sub uuid, p_sql text, p_check text default null) returns text language plpgsql as $$
declare v_n bigint; v_c text; v_state text; v_msg text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_n = row_count;
    perform set_config('role', 'none', true);
    if p_check is not null then execute p_check into v_c; end if;
    raise exception using errcode = 'XS3C0', message = 'rows=' || v_n || coalesce('|' || v_c, '');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    if v_state = 'XS3C0' then return v_msg; end if;
    return 'ERR:' || v_state;
  end;
end $$;
-- The app's attachment write (OrderAttachmentsService.add): INSERT ... RETURNING id.
create function pg_temp.ins(p_order uuid, p_path text, p_kind text, p_uploader text) returns text language sql as $$
  select format($q$with i as (insert into public.order_request_attachments (organization_id, order_request_id, storage_path, kind, uploaded_by)
                               values (%L, %L, %L, %L, %s) returning id) select count(*)::text from i$q$,
                'e5547000-0000-4000-8000-00000000000a', p_order, p_path, p_kind, p_uploader)
$$;
-- Puts a stored file at p_path (owner and owner_id p_owner) when p_obj, files
-- a row for it as p_sub through the app's INSERT ... RETURNING, and undoes
-- both: returns the insert's value, or ERR:<sqlstate>.
create function pg_temp.tryf(p_sub uuid, p_order uuid, p_path text, p_owner uuid, p_obj boolean default true,
                             p_kind text default 'dropoff_photo', p_uploader text default '(select auth.uid())',
                             p_as text default 'authenticated') returns text language plpgsql as $$
declare v text; v_state text; v_msg text;
begin
  begin
    if p_obj then
      insert into storage.objects (bucket_id, name, owner, owner_id)
      values ('order-attachments', p_path, p_owner, p_owner::text);
    end if;
    v := pg_temp.run(p_as, p_sub, pg_temp.ins(p_order, p_path, p_kind, p_uploader));
    raise exception using errcode = 'XS3C0', message = v;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    if v_state = 'XS3C0' then return v_msg; end if;
    return 'ERR:' || v_state;
  end;
end $$;
-- Signature rows / other rows the caller reads in org A.
create function pg_temp.sig() returns text language sql as $$
  select $q$select count(*) filter (where kind = 'signature')::text || '/' || count(*) filter (where kind <> 'signature')::text
              from public.order_request_attachments where organization_id = 'e5547000-0000-4000-8000-00000000000a'$q$
$$;
-- Stored files the caller reads in org A's folder.
create function pg_temp.objs() returns text language sql as $$
  select $q$select count(*)::text from storage.objects where bucket_id = 'order-attachments' and name like 'e5547000-0000-4000-8000-00000000000a/%'$q$
$$;
create function pg_temp.obj(p_name text) returns text language sql as $$
  select format($q$select count(*)::text from storage.objects where bucket_id = 'order-attachments' and name = %L$q$, p_name)
$$;
-- Events in the web's shape (ScheduleService.create), with an optional kit,
-- and in the phone's shape (apps/mobile/app/schedule/new.tsx: no created_by).
create function pg_temp.ev_web(p_sub uuid, p_bundle uuid) returns text language sql as $$
  select format($q$with i as (insert into public.schedule_events (organization_id, title, starts_at, status, bundle_id, bundle_quantity, bundle_warehouse_id, created_by)
                    values (%L, 'S3 event', now() + interval '1 day', 'scheduled', %L, %s, %L, %L) returning 1) select count(*)::text from i$q$,
                'e5547000-0000-4000-8000-00000000000a', p_bundle,
                case when p_bundle is null then 'null' else '1' end,
                case when p_bundle is null then null else 'e5547000-0000-4000-8000-0000000000d1' end, p_sub)
$$;
create function pg_temp.ev_phone() returns text language sql as $$
  select $q$with i as (insert into public.schedule_events (organization_id, title, starts_at, ends_at, all_day, location_text, warehouse_id, requester_name)
              values ('e5547000-0000-4000-8000-00000000000a', 'S3 phone', now() + interval '1 day', now() + interval '1 day 1 hour',
                      false, 'Dock 2', 'e5547000-0000-4000-8000-0000000000d1', 'Sample School') returning 1) select count(*)::text from i$q$
$$;

create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = '0547' and position(p_tag in st) > 0
$$;
-- The table locks this backend holds above ROW EXCLUSIVE in the public,
-- auth, storage and realtime schemas after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    if p_sql is not null then
      execute p_sql;
    end if;
    select coalesce(string_agg(n.nspname || '.' || c.relname || '=' || l.mode, ', ' order by n.nspname, c.relname, l.mode), 'none') into v
      from pg_locks l join pg_class c on c.oid = l.relation join pg_namespace n on n.oid = c.relnamespace
     where l.pid = pg_backend_pid() and l.locktype = 'relation' and l.granted
       and c.relkind in ('r', 'p')
       and n.nspname in ('public', 'auth', 'storage', 'realtime')
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XX547', message = 'undo';
  exception when sqlstate 'XX547' then
    null;
  end;
  return v;
end $$;
select is(
  (select v from repin_no_locks) || ' / ' || pg_temp.locks_after(pg_temp.mig('$lock547$')),
  'none / auth.audit_log_entries=AccessExclusiveLock, auth.flow_state=AccessExclusiveLock, auth.identities=AccessExclusiveLock, '
  'auth.instances=AccessExclusiveLock, auth.mfa_amr_claims=AccessExclusiveLock, auth.mfa_challenges=AccessExclusiveLock, '
  'auth.mfa_factors=AccessExclusiveLock, auth.oauth_clients=AccessExclusiveLock, auth.one_time_tokens=AccessExclusiveLock, '
  'auth.refresh_tokens=AccessExclusiveLock, auth.saml_providers=AccessExclusiveLock, auth.saml_relay_states=AccessExclusiveLock, '
  'auth.sessions=AccessExclusiveLock, auth.sso_domains=AccessExclusiveLock, auth.sso_providers=AccessExclusiveLock, '
  'auth.users=AccessExclusiveLock, public.order_request_attachments=AccessExclusiveLock, public.schedule_events=AccessExclusiveLock, '
  'realtime.messages=AccessExclusiveLock, realtime.subscription=AccessExclusiveLock, storage.buckets=AccessExclusiveLock, '
  'storage.buckets_analytics=AccessExclusiveLock, storage.objects=AccessExclusiveLock, '
  'storage.s3_multipart_uploads=AccessExclusiveLock, storage.s3_multipart_uploads_parts=AccessExclusiveLock',
  'R8: the lock prelude takes ACCESS EXCLUSIVE on the two public tables, storage.objects and the tables supautils.policy_grants lists for the role (the policy statements take them), and no other table lock above ACCESS SHARE');
-- Re-pinned by 0576: this file proves the rules 0547 left, so they are put back here (the later rules are proven in 0576's file).
alter policy "order_request_attachments manager insert" on public.order_request_attachments
  with check (
    public.has_org_role(organization_id, 'manager')
    and exists (select 1 from public.order_requests o
      where o.id = order_request_attachments.order_request_id and o.organization_id = order_request_attachments.organization_id
        and o.status in ('staged_for_pickup', 'staged_for_delivery', 'in_transit', 'signature_requested', 'completed'))
    and split_part(storage_path, '/', 1) = organization_id::text
    and storage_path = organization_id::text || '/' || order_request_id::text || '/' || split_part(storage_path, '/', 3)
    and split_part(storage_path, '/', 3) ~ '^[A-Za-z0-9_-]{1,120}(\.[A-Za-z0-9]{1,10}){1,3}$'
    and exists (select 1 from storage.objects so
       where so.bucket_id = 'order-attachments' and so.name = order_request_attachments.storage_path
         and public.order_attachment_object_readable(so.name, coalesce(so.owner_id, so.owner::text)))
    and (uploaded_by is null or uploaded_by = (select auth.uid())));
alter policy "order_request_attachments manager delete" on public.order_request_attachments
  using (public.has_org_role(organization_id, 'manager')
    and (kind <> 'signature' or uploaded_by = (select auth.uid()) or public.order_signature_photo_reader(order_request_id)));
alter policy schedule_events_update on public.schedule_events
  using ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member)
      AND ((created_by = auth.uid()) OR ( SELECT public.has_org_role(schedule_events.organization_id, 'manager'::text) AS has_org_role)))
    AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission)
    AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled))
  with check ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member)
      AND ((created_by = auth.uid()) OR ( SELECT public.has_org_role(schedule_events.organization_id, 'manager'::text) AS has_org_role))
      AND ( SELECT public.warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id) AS warehouse_in_org)
      AND ( SELECT public.warehouse_in_org(schedule_events.bundle_warehouse_id, schedule_events.organization_id) AS warehouse_in_org)
      AND ( SELECT public.order_request_in_org(schedule_events.order_request_id, schedule_events.organization_id) AS order_request_in_org))
    AND ( SELECT public.bundle_in_org(schedule_events.bundle_id, schedule_events.organization_id) AS bundle_in_org)
    AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission)
    AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled));
alter policy schedule_events_delete on public.schedule_events
  using ((( SELECT public.is_org_member(schedule_events.organization_id) AS is_org_member)
      AND ((created_by = auth.uid()) OR ( SELECT public.has_org_role(schedule_events.organization_id, 'manager'::text) AS has_org_role)))
    AND ( SELECT public.has_permission(schedule_events.organization_id, 'schedule:manage'::text) AS has_permission)
    AND ( SELECT public.module_enabled(schedule_events.organization_id, 'schedule'::text) AS module_enabled));
comment on policy "order_request_attachments manager insert" on public.order_request_attachments is
  'A manager adds an attachment to an order of the same organization in a delivery or completed status; '
  'its path is exactly {organization}/{order}/{file} with the web''s file-name rule, the stored '
  'file is in the bucket and readable to the caller under order_attachment_object_readable, and uploaded_by is the '
  'caller or empty (S3).';
comment on policy "order_request_attachments manager delete" on public.order_request_attachments is
  'A manager removes an attachment of their organization; a Wet signature photo only '
  'when they added it or order_signature_photo_reader says yes (S3).';
comment on policy schedule_events_update on public.schedule_events is
  'The creator or a manager, holding schedule:manage with the Schedule module on, updates an event; '
  'the new row keeps both warehouses, its linked order and its kit in the organization (S3).';
comment on policy schedule_events_delete on public.schedule_events is
  'The creator or a manager, holding schedule:manage with the Schedule module on, deletes an event (S3).';

drop policy if exists "order-attachments manager write" on storage.objects;
drop policy if exists "order-attachments manager update" on storage.objects;
drop policy if exists "order-attachments manager delete" on storage.objects;
create policy "order-attachments manager write" on storage.objects for insert to authenticated
  with check (bucket_id = 'order-attachments' and public.has_org_role((storage.foldername(name))[1]::uuid, 'manager'));
create policy "order-attachments manager update" on storage.objects for update to authenticated
  using (bucket_id = 'order-attachments' and public.has_org_role((storage.foldername(name))[1]::uuid, 'manager')
         and public.order_attachment_object_readable(name, coalesce(owner_id, owner::text)))
  with check (bucket_id = 'order-attachments' and public.has_org_role((storage.foldername(name))[1]::uuid, 'manager')
         and public.order_attachment_object_readable(name, coalesce(owner_id, owner::text)));
create policy "order-attachments manager delete" on storage.objects for delete to authenticated
  using (bucket_id = 'order-attachments' and public.has_org_role((storage.foldername(name))[1]::uuid, 'manager')
         and public.order_attachment_object_readable(name, coalesce(owner_id, owner::text)));
comment on policy "order-attachments manager write" on storage.objects is null;
comment on policy "order-attachments manager update" on storage.objects is null;
comment on policy "order-attachments manager delete" on storage.objects is null;
drop function if exists public.order_attachment_object_writable(text, boolean);

-- ══ A. Wet signature photos ════════════════════════════════════════════════
insert into storage.objects (bucket_id, name, owner, owner_id) values ('order-attachments', :P4, :mgrN, :mgrN);
select is(
  pg_temp.run('authenticated', :mgrN, pg_temp.ins(:oDone, :P4, 'signature', '(select auth.uid())')),
  '1',
  'A1: a manager whose orders:approve is off uploads a Wet signature photo and adds its row through INSERT ... RETURNING');

select is(
  pg_temp.run('authenticated', :mgrN, pg_temp.sig()) || ' ' || pg_temp.run('authenticated', :mgrN2, pg_temp.sig()),
  '1/1 0/1',
  'A2: a manager whose orders:approve is off reads the Wet signature photo they added and none other');
select is(
  pg_temp.run('authenticated', :vwr, pg_temp.sig()) || ' ' || pg_temp.run('authenticated', :stf, pg_temp.sig()),
  '0/1 0/1',
  'A3: a viewer and a staff member read no Wet signature photo');
select is(
  pg_temp.run('authenticated', :stfDrv, pg_temp.sig()),
  '3/1',
  'A4: the driver of an order reads the Wet signature photos of that order only');
select is(
  pg_temp.run('authenticated', :stfAp, pg_temp.sig()) || ' ' || pg_temp.run('authenticated', :mgrY, pg_temp.sig())
  || ' ' || pg_temp.run('authenticated', :adm, pg_temp.sig()) || ' ' || pg_temp.run('authenticated', :own, pg_temp.sig()),
  '4/1 4/1 4/1 4/1',
  'A5: staff granted orders:approve, a manager, an admin and the owner read every Wet signature photo');
select is(
  pg_temp.run('authenticated', :mgrB, pg_temp.sig()) || ' ' || pg_temp.run('anon', null, pg_temp.sig())
  || ' ' || pg_temp.run('service_role', null, pg_temp.sig()),
  '0/0 ERR:42501 4/1',
  'A6: a manager of another organization reads no row of this one; anon holds no privilege; the service role reads every row');
select is(
  pg_temp.run('authenticated', :vwr, format('select count(*)::text from public.order_request_attachments where storage_path = %L', :P5))
  || ' ' || pg_temp.run('authenticated', :mgrN2, format('select count(*)::text from public.order_request_attachments where storage_path = %L', :P5))
  || ' ' || pg_temp.run('authenticated', :stfAp, format('select count(*)::text from public.order_request_attachments where storage_path = %L', :P5))
  || ' ' || pg_temp.run('authenticated', :vwr, pg_temp.obj(:P5))
  || ' ' || pg_temp.run('authenticated', :mgrN2, pg_temp.obj(:P5))
  || ' ' || pg_temp.run('authenticated', :stfAp, pg_temp.obj(:P5)),
  '0 0 1 0 0 1',
  'A7: a Wet signature photo with no uploader is read, row and file, by approvers only');
select is(
  pg_temp.run('authenticated', :mgrP, pg_temp.sig()) || ' ' || pg_temp.run('authenticated', :mgrD, pg_temp.sig())
  || ' ' || pg_temp.run('authenticated', :mgrX, pg_temp.sig())
  || ' ' || pg_temp.run('authenticated', :mgrP, pg_temp.objs()) || ' ' || pg_temp.run('authenticated', :mgrD, pg_temp.objs())
  || ' ' || pg_temp.run('authenticated', :mgrX, pg_temp.objs()),
  '0/0 0/0 0/0 0 0 0',
  'A8: a pending manager, a disabled manager and a manager on an expired act-as seat read no row and no file');

-- The insert rule.
select is(
  pg_temp.tryf(:mgrN, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/66666666-6666-4666-8666-666666666666.jpg', :mgrN,
               true, 'signature', quote_literal('e5547000-0000-4000-8000-0000000000a1')),
  'ERR:42501',
  'A9: a row names the caller or nobody as the person who added it');
insert into storage.objects (bucket_id, name, owner, owner_id) values
  ('order-attachments', 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/77777777-7777-4777-8777-777777777777.jpg', :mgrY, :mgrY);
select is(
  pg_temp.run('authenticated', :mgrY, pg_temp.ins(:oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/77777777-7777-4777-8777-777777777777.jpg', 'dropoff_photo', 'null'))
  || ' ' || pg_temp.run('authenticated', :vwr, pg_temp.ins(:oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/88888888-8888-4888-8888-888888888888.jpg', 'dropoff_photo', '(select auth.uid())')),
  '1 ERR:42501',
  'A10: a manager adds a row with no uploader named; a viewer adds none');
-- The rest of the file reads the bucket as it was: the A10 row stays, its file goes.
do $$ begin
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects where bucket_id = 'order-attachments'
     and name = 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/77777777-7777-4777-8777-777777777777.jpg';
  perform set_config('storage.allow_delete_query', 'false', true);
end $$;
select is(
  pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000202/99999999-9999-4999-8999-999999999999.jpg', :mgrY)
  || ' ' || pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/', :mgrY)
  || ' ' || pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/sub/a1.jpg', :mgrY)
  || ' ' || pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/a2.jpg', :mgrY),
  'ERR:42501 ERR:42501 ERR:42501 ERR:42501',
  'A11: a row''s path is exactly {organization}/{its order}/{file}: another order''s folder, an empty file part, a fourth part and a two-part path are refused');
select is(
  pg_temp.run('authenticated', :mgrN2, pg_temp.ins(:oDone, :P1, 'dropoff_photo', '(select auth.uid())'))
  || ' ' || pg_temp.run('authenticated', :mgrY, pg_temp.ins(:oDone, :P2, 'other', '(select auth.uid())'))
  || ' ' || pg_temp.run('authenticated', :mgrN2, pg_temp.ins(:oDone, :P3, 'dropoff_photo', '(select auth.uid())'))
  || ' ' || pg_temp.run('service_role', null, pg_temp.ins(:oDone, :P2, 'other', 'null')),
  'ERR:23505 ERR:23505 ERR:42501 ERR:23505',
  'A12: a second row naming a stored file another row names is refused (the unique path; another order''s file by the path rule too), for the service role as well');
select is(
  pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/a1b2c3d4e5f6.jpg?x', :mgrY)
  || ' ' || pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/a1b2c3d4e5f6.jpg#x', :mgrY)
  || ' ' || pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/a1b2c3d4e5f6.jpg/', :mgrY)
  || ' ' || pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/a1b2c3d4e5f6.jpg ', :mgrY)
  || ' ' || pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/a1b2c3d4e5f6.jpg;x', :mgrY)
  || ' ' || pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/a1b2c3d4e5f6.jpg&x', :mgrY)
  || ' ' || pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/a1b2c3d4e5f6', :mgrY)
  || ' ' || pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/' || repeat('a', 121) || '.jpg', :mgrY),
  'ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501',
  'A23: the file part follows the web''s file-name rule: a name with ?, #, a trailing slash, a trailing space, ; or &, with no extension, or longer than 120 before its extension is refused');
select is(
  pg_temp.tryf(:mgrN, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/0b7f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4.webp', :mgrN)
  || ' ' || pg_temp.tryf(:mgrN, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/k3j9x0q2m7ab.jpg', :mgrN, true, 'signature')
  || ' ' || pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/0b7f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c5.pdf', :mgrY)
  || ' ' || pg_temp.tryf(:mgrN, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/' || repeat('a', 120) || '.jpg', :mgrN),
  '1 1 1 1',
  'A24: the web''s {uuid}.{ext} and the phone''s {12 base-36}.{ext} names pass through INSERT ... RETURNING, for the uploader whose orders:approve is off and for an approver; 120 before the extension passes');
select is(
  pg_temp.tryf(:mgrN, :oDone, :R1, null, false)
  || ' ' || pg_temp.tryf(:mgrN2, :oDone, :R1, null, false)
  || ' ' || pg_temp.tryf(:mgrN2, :oDone, :R2, null, false)
  || ' ' || pg_temp.tryf(:mgrY, :oDone, :R1, null, false)
  || ' ' || pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/c0ffee000001.jpg', null, false),
  'ERR:42501 1 1 1 ERR:42501',
  'A25: a row names a stored file the caller reads: another manager without orders:approve cannot file a row for a file someone else uploaded; its uploader (owner_id, or owner) and an approver can; a path with no stored file is refused');
insert into public.order_requests (id, organization_id, warehouse_id, source, status, requester_user_id, fulfillment_type)
  values ('e5547000-0000-4000-8000-000000000203', :orgA, :whA, 'internal', 'approved', :stf, 'pickup');
select is(
  pg_temp.tryf(:mgrY, 'e5547000-0000-4000-8000-000000000203', 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000203/a27a27a27a27.jpg', :mgrY)
  || ' ' || pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/a27b27b27b27.jpg', :mgrY, true, 'dropoff_photo', format('%L::uuid', :mgrN))
  || ' ' || pg_temp.tryf(:mgrY, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/a27c27c27c27.jpg', :mgrY, true, 'dropoff_photo', 'null'),
  'ERR:42501 ERR:42501 1',
  'A27: a row is added only to an order at a stage that takes attachments, and names the caller or no one as its uploader');
select is(
  pg_temp.tryf(null, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/c0ffee000002.jpg', null, false, 'other', 'null', 'service_role')
  || ' ' || pg_temp.tryf(null, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/c0ffee000003.jpg?x', null, true, 'other', 'null', 'service_role'),
  '1 1',
  'A26: the service role files a row and its file under the privileges it holds');

-- Stored files.
select is(
  pg_temp.run('authenticated', :vwr, pg_temp.objs()) || ' ' || pg_temp.run('authenticated', :stf, pg_temp.objs())
  || ' ' || pg_temp.run('authenticated', :mgrN, pg_temp.objs()) || ' ' || pg_temp.run('authenticated', :mgrN2, pg_temp.objs()),
  '1 1 2 3',
  'A13: files follow their rows: a viewer and staff read the drop-off file; a manager whose orders:approve is off reads it and the files they uploaded');
select is(
  pg_temp.run('authenticated', :stfDrv, pg_temp.objs()) || ' ' || pg_temp.run('authenticated', :stfAp, pg_temp.objs())
  || ' ' || pg_temp.run('authenticated', :mgrY, pg_temp.objs()) || ' ' || pg_temp.run('authenticated', :own, pg_temp.objs()),
  '4 7 7 7',
  'A14: the driver reads the files of the order they drive; an approver, a manager and the owner read every file');
select is(
  pg_temp.run('authenticated', :mgrB, pg_temp.objs()) || ' ' || pg_temp.run('anon', null, pg_temp.objs())
  || ' ' || pg_temp.run('service_role', null, pg_temp.objs()),
  '0 0 7',
  'A15: another organization''s manager and anon read no file; the service role reads every file');
select is(
  pg_temp.run('authenticated', :mgrN2, pg_temp.obj(:R1)) || ' ' || pg_temp.run('authenticated', :mgrN2, pg_temp.obj(:R2))
  || ' ' || pg_temp.run('authenticated', :mgrN, pg_temp.obj(:R1)) || ' ' || pg_temp.run('authenticated', :vwr, pg_temp.obj(:R1))
  || ' ' || pg_temp.run('authenticated', :stfDrv, pg_temp.obj(:R1)) || ' ' || pg_temp.run('authenticated', :stfAp, pg_temp.obj(:R1)),
  '1 1 0 0 0 1',
  'A16: a file no row names is read by the member who uploaded it (owner_id, or owner) and by an approver of its organization');

-- Removal and replacement of rows and files. The Storage API's delete sets
-- storage.allow_delete_query for its statement (storage.protect_delete asks
-- it); the test does the same. Every write below is undone.
do $$ begin perform set_config('storage.allow_delete_query', 'true', true); end $$;
select is(
  pg_temp.undo('authenticated', :mgrN2, format('delete from public.order_request_attachments where id = %L', (select id from public.order_request_attachments where storage_path = :P2 and uploaded_by = :mgrY limit 1)),
               format('select count(*)::text from public.order_request_attachments where storage_path = %L', :P2)),
  'rows=0|1',
  'A17: a manager whose orders:approve is off removes, by id and without RETURNING, no Wet signature row they did not add');
select is(
  pg_temp.undo('authenticated', :mgrN2, 'delete from public.order_request_attachments where true',
               $q$select count(*) filter (where kind = 'signature')::text || '/' || count(*)::text from public.order_request_attachments where organization_id = 'e5547000-0000-4000-8000-00000000000a'$q$),
  'rows=2|4/4',
  'A18: that manager''s delete with no column filter removes the two other rows only; every Wet signature row is kept');
select is(
  pg_temp.undo('authenticated', :mgrN2, format('delete from storage.objects where bucket_id = %L and name = %L', 'order-attachments', :P2),
               format('select count(*)::text from storage.objects where name = %L', :P2))
  || ' ' || pg_temp.undo('authenticated', :mgrN2, $q$delete from storage.objects where true$q$,
               $q$select count(*)::text from storage.objects where bucket_id = 'order-attachments' and name like 'e5547000-0000-4000-8000-00000000000a/%'$q$),
  'rows=0|1 rows=3|4',
  'A19: that manager removes no Wet signature file; a delete with no column filter removes only the drop-off file and the files they uploaded');
select is(
  pg_temp.undo('authenticated', :mgrN2, format($q$update storage.objects set name = %L where bucket_id = 'order-attachments' and name = %L$q$,
                                              'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/moved.jpg', :P2))
  || ' ' || pg_temp.undo('authenticated', :mgrN2, $q$update storage.objects set version = 'v2' where bucket_id = 'order-attachments'$q$)
  || ' ' || pg_temp.undo('authenticated', :mgrN2, format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)
                                                         on conflict (bucket_id, name) do update set version = 'v3'$q$, :P2, :mgrN2)),
  'rows=0 rows=3 ERR:42501',
  'A20: that manager cannot move, update or upsert over a Wet signature file; a bucket-wide update reaches only the files they read');
select is(
  pg_temp.undo('authenticated', :mgrY, format('delete from public.order_request_attachments where storage_path = %L', :P3))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format('delete from storage.objects where bucket_id = %L and name = %L', 'order-attachments', :P3))
  || ' ' || pg_temp.undo('authenticated', :mgrN, format('delete from public.order_request_attachments where storage_path = %L', :P4))
  || ' ' || pg_temp.undo('authenticated', :mgrN, format('delete from storage.objects where bucket_id = %L and name = %L', 'order-attachments', :P4)),
  'rows=1 rows=1 rows=1 rows=1',
  'A21: an approving manager removes a Wet signature row and file; the manager who added one removes theirs');
select is(
  pg_temp.undo('authenticated', :mgrN2, format('delete from storage.objects where bucket_id = %L and name = %L', 'order-attachments', :R1))
  || ' ' || pg_temp.undo('authenticated', :mgrN, format('delete from storage.objects where bucket_id = %L and name = %L', 'order-attachments', :R1)),
  'rows=1 rows=0',
  'A22: a file no row names is removed by the manager who uploaded it (the panel''s clean-up) and not by another manager without orders:approve');
do $$ begin perform set_config('storage.allow_delete_query', 'false', true); end $$;

-- ══ G. Table privileges ════════════════════════════════════════════════════
select is(
  coalesce((select string_agg(p, ',' order by p)
              from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p
             where has_table_privilege('anon', 'public.order_request_attachments', p)), '-')
  || '|' || (select string_agg(p, ',' order by p) from unnest(array['SELECT','INSERT','UPDATE','DELETE']) p
              where has_table_privilege('authenticated', 'public.order_request_attachments', p))
  || '|' || (select string_agg(p, ',' order by p) from unnest(array['SELECT','INSERT','UPDATE','DELETE']) p
              where has_table_privilege('service_role', 'public.order_request_attachments', p)),
  '-|DELETE,INSERT,SELECT|DELETE,INSERT,SELECT,UPDATE',
  'G1: anon holds nothing on order_request_attachments; authenticated holds SELECT, INSERT and DELETE; service_role holds all four');
select is(
  coalesce((select string_agg(r || ':' || t || ':' || p, ',' order by r, t, p)
     from unnest(array['anon', 'authenticated']) r,
          unnest(array['public.shipments', 'public.shipment_lines']) t,
          unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) p
    where has_table_privilege(r, t, p) and not (r = 'authenticated' and p in ('TRUNCATE','REFERENCES','TRIGGER','MAINTAIN'))), '-'),
  '-',
  'G2: anon holds nothing on shipments or shipment_lines, and authenticated holds no SELECT, INSERT, UPDATE or DELETE on them');
select ok(
  (select bool_and(has_table_privilege('service_role', t, p))
     from unnest(array['public.shipments', 'public.shipment_lines']) t,
          unnest(array['SELECT','INSERT','UPDATE','DELETE']) p),
  'G3: service_role holds SELECT, INSERT, UPDATE and DELETE on shipments and shipment_lines');
select is(
  pg_temp.run('authenticated', :mgrY, $q$select count(*)::text from public.shipments$q$)
  || ' ' || pg_temp.run('authenticated', :mgrY, $q$select count(*)::text from public.shipment_lines$q$)
  || ' ' || pg_temp.run('service_role', null, $q$select (count(*) >= 0)::text from public.shipments$q$),
  'ERR:42501 ERR:42501 true',
  'G4: a manager reads neither legacy shipment table; the service role reads them');
select is(
  has_table_privilege('authenticated', 'public.order_requests', 'DELETE')::text
  || '|' || has_table_privilege('authenticated', 'public.order_requests', 'SELECT')::text
  || '|' || has_table_privilege('service_role', 'public.order_requests', 'DELETE')::text,
  'false|true|true',
  'G5: authenticated holds no DELETE on order_requests and holds SELECT; service_role holds DELETE');
select is(
  pg_temp.run('authenticated', :own, format($q$with d as (delete from public.order_requests where id = %L returning 1) select count(*)::text from d$q$, :oDone2)),
  'ERR:42501',
  'G6: the owner cannot delete an order row through the API');
select is(
  pg_temp.run('authenticated', :mgrY, format($q$select status from public.order_requests where id = %L$q$, :oDone)),
  'completed',
  'G7: a member reads an order of their organization');

-- ══ S. Schedule events ═════════════════════════════════════════════════════
select is(
  pg_temp.run('authenticated', :mgrY, pg_temp.ev_web(:mgrY, :bunB)) || ' ' || pg_temp.run('authenticated', :mgrY, pg_temp.ev_web(:mgrY, :bunA)),
  'ERR:42501 1',
  'S1: an event names a kit of its own organization (the web''s insert with a kit)');
select is(
  pg_temp.run('authenticated', :vwr, pg_temp.ev_web(:vwr, null)) || ' ' || pg_temp.run('authenticated', :stf, pg_temp.ev_phone())
  || ' ' || pg_temp.run('authenticated', :mgrS0, pg_temp.ev_web(:mgrS0, null)),
  'ERR:42501 ERR:42501 ERR:42501',
  'S2: adding an event asks schedule:manage (a viewer, staff, and a manager with schedule:manage turned off are refused)');
select is(
  pg_temp.run('authenticated', :stfSch, pg_temp.ev_phone()) || ' ' || pg_temp.run('authenticated', :own, pg_temp.ev_web(:own, null))
  || ' ' || pg_temp.run('authenticated', :adm, pg_temp.ev_web(:adm, null)),
  '1 1 1',
  'S3: staff granted schedule:manage add an event the phone''s way; the owner and an admin add one the web''s way');
select is(
  pg_temp.run('authenticated', :mgrB, pg_temp.ev_web(:mgrB, null)),
  'ERR:42501',
  'S4: a manager of another organization cannot add an event to this one');
select is(
  pg_temp.undo('authenticated', :mgrS0, format($q$update public.schedule_events set title = 'S3 x' where id = %L$q$, :evA))
  || ' ' || pg_temp.undo('authenticated', :mgrS0, format('delete from public.schedule_events where id = %L', :evA))
  || ' ' || pg_temp.undo('authenticated', :stf, format($q$update public.schedule_events set title = 'S3 x', bundle_id = %L, bundle_quantity = 1, bundle_warehouse_id = %L where id = %L$q$, :bunA, :whA, :evStf))
  || ' ' || pg_temp.undo('authenticated', :stf, format('delete from public.schedule_events where id = %L', :evStf)),
  'rows=0 rows=0 rows=0 rows=0',
  'S5: updating or deleting an event asks schedule:manage (a manager with it turned off, and an event''s creator without it)');
update public.organization_modules set enabled = false where organization_id = :orgA and module_id = 'schedule';
select is(
  pg_temp.run('authenticated', :mgrY, pg_temp.ev_web(:mgrY, null)) || ' ' || pg_temp.run('authenticated', :stfSch, pg_temp.ev_phone())
  || ' ' || pg_temp.undo('authenticated', :mgrY, format($q$update public.schedule_events set title = 'S3 x' where id = %L$q$, :evA))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format('delete from public.schedule_events where id = %L', :evA)),
  'ERR:42501 ERR:42501 rows=0 rows=0',
  'S6: every event write asks the Schedule module');
update public.organization_modules set enabled = true where organization_id = :orgA and module_id = 'schedule';
select is(
  pg_temp.run('authenticated', :mgrY, format($q$with u as (update public.schedule_events set bundle_id = %L, bundle_quantity = 1, bundle_warehouse_id = %L where id = %L returning 1) select count(*)::text from u$q$, :bunB, :whA, :evA))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format($q$update public.schedule_events set bundle_id = %L, bundle_quantity = 1, bundle_warehouse_id = %L where id = %L$q$, :bunA, :whA, :evA)),
  'ERR:42501 rows=1',
  'S7: an update keeps the event''s kit in its organization');
select is(
  pg_temp.undo('authenticated', :stfSch, format($q$update public.schedule_events set title = 'S3 moved' where id = %L$q$, :evSch))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format($q$update public.schedule_events set title = 'S3 manager edit' where id = %L$q$, :evSch))
  || ' ' || pg_temp.undo('authenticated', :stfSch, format('delete from public.schedule_events where id = %L', :evSch))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format('delete from public.schedule_events where id = %L', :evSch))
  || ' ' || pg_temp.undo('authenticated', :stfSch, format($q$update public.schedule_events set title = 'S3 other' where id = %L$q$, :evA)),
  'rows=1 rows=1 rows=1 rows=1 rows=0',
  'S8: with schedule:manage the creator and a manager update and delete an event; staff update only their own');
select is(
  pg_temp.run('service_role', null, format($q$with i as (insert into public.schedule_events (organization_id, title, starts_at, status, created_by, order_request_id, assigned_user_id)
       values (%L, 'S3 order event', now() + interval '3 days', 'scheduled', %L, %L, %L) returning 1) select count(*)::text from i$q$, :orgA, :mgrY, :oDone, :stfDrv))
  || ' ' || pg_temp.undo('service_role', null, format($q$update public.schedule_events set status = 'completed' where order_request_id = %L$q$, :oDone)),
  '1 rows=1',
  'S9: the admin client links an order''s event and closes it (autoScheduleFromOrder, syncOrderScheduleEvent)');

-- ══ F. The helpers ═════════════════════════════════════════════════════════
select is(
  (select string_agg(p.oid::regprocedure::text || ':' || p.prosecdef::text || ':' || p.provolatile::text || ':'
                     || coalesce(array_to_string(p.proconfig, ';'), '-') || ':'
                     || has_function_privilege('anon', p.oid, 'execute')::text || ':'
                     || has_function_privilege('authenticated', p.oid, 'execute')::text || ':'
                     || has_function_privilege('service_role', p.oid, 'execute')::text, ' ' order by p.proname)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('bundle_in_org', 'order_attachment_object_readable', 'order_signature_photo_reader')),
  'bundle_in_org(uuid,uuid):true:s:search_path=public:false:true:true '
  || 'order_attachment_object_readable(text,text):true:s:search_path=public, pg_temp:false:true:true '
  || 'order_signature_photo_reader(uuid):true:s:search_path=public, pg_temp:false:true:true',
  'F1: the three helpers are SECURITY DEFINER and STABLE with search_path pinned (bundle_in_org as the other *_in_org helpers: public); authenticated and service_role may run them, anon may not');
select is(
  pg_temp.run('authenticated', :mgrY, format('select public.bundle_in_org(%L, %L)::text', :bunA, :orgA))
  || ' ' || pg_temp.run('authenticated', :mgrY, format('select public.bundle_in_org(%L, %L)::text', :bunB, :orgA))
  || ' ' || pg_temp.run('authenticated', :mgrY, format('select public.bundle_in_org(null, %L)::text', :orgA))
  || ' ' || pg_temp.run('authenticated', :mgrB, format('select public.bundle_in_org(%L, %L)::text', :bunA, :orgA))
  || ' ' || pg_temp.run('service_role', null, format('select public.bundle_in_org(%L, %L)::text', :bunA, :orgA)),
  'true false true false true',
  'F2: bundle_in_org: own kit true, another organization''s kit false, no kit true, asked by a non-member false, no end user true');
select is(
  pg_temp.run('authenticated', :stfDrv, format('select public.order_signature_photo_reader(%L)::text', :oDone))
  || ' ' || pg_temp.run('authenticated', :stfDrv, format('select public.order_signature_photo_reader(%L)::text', :oDone2))
  || ' ' || pg_temp.run('authenticated', :stfAp, format('select public.order_signature_photo_reader(%L)::text', :oDone2))
  || ' ' || pg_temp.run('authenticated', :mgrN, format('select public.order_signature_photo_reader(%L)::text', :oDone))
  || ' ' || pg_temp.run('authenticated', :mgrB, format('select public.order_signature_photo_reader(%L)::text', :oDone))
  || ' ' || pg_temp.run('authenticated', :mgrP, format('select public.order_signature_photo_reader(%L)::text', :oDone))
  || ' ' || pg_temp.run('authenticated', :mgrD, format('select public.order_signature_photo_reader(%L)::text', :oDone))
  || ' ' || pg_temp.run('authenticated', :mgrX, format('select public.order_signature_photo_reader(%L)::text', :oDone))
  || ' ' || pg_temp.run('anon', null, format('select public.order_signature_photo_reader(%L)::text', :oDone)),
  'true false true false false false false false ERR:42501',
  'F3: order_signature_photo_reader: the driver for their order, an approver for any order, false for others (pending, disabled, expired act-as and another organization included); anon may not call it');
select is(
  pg_temp.run('authenticated', :stfAp, format('select public.order_attachment_object_readable(%L, null)::text', 'not-a-uuid/x/y.jpg'))
  || ' ' || pg_temp.run('authenticated', :stfAp, format('select public.order_attachment_object_readable(%L, null)::text', :R1))
  || ' ' || pg_temp.run('authenticated', :vwr, format('select public.order_attachment_object_readable(%L, %L)::text', :R1, :mgrN2))
  || ' ' || pg_temp.run('authenticated', :mgrN2, format('select public.order_attachment_object_readable(%L, %L)::text', :R1, :mgrN2)),
  'false true false true',
  'F4: order_attachment_object_readable for a name no row names: false when its first folder is not an organization id, true for an approver or the uploader, false for others');

-- ══ P. Policy text and the index ═══════════════════════════════════════════
select is(
  (select string_agg(policyname || ':' || cmd || ':' || array_to_string(roles, ','), ',' order by policyname) from pg_policies
    where schemaname = 'public' and tablename = 'order_request_attachments' and policyname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete')),
  'order_request_attachments manager delete:DELETE:authenticated,order_request_attachments manager insert:INSERT:authenticated,order_request_attachments read:SELECT:authenticated',
  'P1: order_request_attachments has three policies to authenticated (read, insert, delete)');
select ok(
  (select qual like '%is_org_member(organization_id)%'
      and qual like '%kind <> ''signature''::text%'
      and qual like '%uploaded_by = ( SELECT auth.uid()%'
      and qual like '%order_signature_photo_reader(order_request_id)%'
     from pg_policies
    where schemaname = 'public' and tablename = 'order_request_attachments' and policyname = 'order_request_attachments read'),
  'P2: the attachments read policy: membership, and a Wet signature photo for its uploader or order_signature_photo_reader');
select ok(
  (select with_check like '%has_org_role(organization_id, ''manager''::text)%'
      and with_check like '%staged_for_pickup%signature_requested%completed%'
      and with_check like '%storage_path = %(organization_id)::text%(order_request_id)::text%split_part(storage_path, ''/''::text, 3)%'
      and strpos(with_check, 'split_part(storage_path, ''/''::text, 3) ~ ''^[A-Za-z0-9_-]{1,120}(\.[A-Za-z0-9]{1,10}){1,3}$''::text') > 0
      and with_check like '%storage.objects so%so.bucket_id = ''order-attachments''::text%so.name = order_request_attachments.storage_path%order_attachment_object_readable(so.name, COALESCE(so.owner_id, (so.owner)::text))%'
      and with_check like '%uploaded_by IS NULL%uploaded_by = ( SELECT auth.uid()%'
     from pg_policies
    where schemaname = 'public' and tablename = 'order_request_attachments' and policyname = 'order_request_attachments manager insert'),
  'P3: the attachments insert policy: 0143''s manager, order, status and folder terms, the exact path with the web''s file-name rule, the stored file the caller reads, and the uploader term');
select ok(
  (select qual like '%has_org_role(organization_id, ''manager''::text)%'
      and qual like '%kind <> ''signature''::text%uploaded_by = ( SELECT auth.uid()%order_signature_photo_reader(order_request_id)%'
     from pg_policies
    where schemaname = 'public' and tablename = 'order_request_attachments' and policyname = 'order_request_attachments manager delete'),
  'P4: the attachments delete policy: a manager, and a Wet signature photo for its uploader or order_signature_photo_reader');
select is(
  (select string_agg(policyname || ':' || cmd
                     || ':' || (coalesce(qual, '') like '%order_attachment_object_readable(name, COALESCE(owner_id, (owner)::text))%')::text
                     || ':' || (coalesce(with_check, '') like '%order_attachment_object_readable(name, COALESCE(owner_id, (owner)::text))%')::text,
                     ',' order by policyname)
     from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'order-attachments %'),
  'order-attachments manager delete:DELETE:true:false,order-attachments manager update:UPDATE:true:true,'
  || 'order-attachments manager write:INSERT:false:false,order-attachments read:SELECT:true:false',
  'P5: the bucket has four policies; read, update (USING and WITH CHECK) and delete ask the file''s rule');
select ok(
  (select bool_and(coalesce(qual, '') || coalesce(with_check, '') like '%bucket_id = ''order-attachments''::text%')
      and bool_and(case when cmd = 'SELECT' then qual like '%is_org_member(((storage.foldername(name))[1])::uuid)%'
                        else coalesce(qual, with_check) like '%has_org_role(((storage.foldername(name))[1])::uuid, ''manager''::text)%' end)
     from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname like 'order-attachments %'),
  'P6: the bucket policies keep 0142''s bucket, membership and manager terms');
select ok(
  (select with_check like '%is_org_member%created_by = ( SELECT auth.uid() AS uid)%user_can_access_warehouse%warehouse_in_org(schedule_events.bundle_warehouse_id%order_request_in_org%warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id)%bundle_in_org(schedule_events.bundle_id, schedule_events.organization_id)%has_permission(schedule_events.organization_id, ''schedule:manage''::text)%module_enabled(schedule_events.organization_id, ''schedule''::text)%'
     from pg_policies
    where schemaname = 'public' and tablename = 'schedule_events' and policyname = 'schedule_events_insert'),
  'P7: schedule_events_insert: its six terms (the member, their own event, the warehouse they may write, the bundle source warehouse, the order and the warehouse in the organization), the kit, schedule:manage and the module');
select ok(
  (select qual like '%is_org_member%created_by = auth.uid()%has_org_role%has_permission(schedule_events.organization_id, ''schedule:manage''::text)%module_enabled(schedule_events.organization_id, ''schedule''::text)%'
      and with_check like '%is_org_member%created_by = auth.uid()%has_org_role%warehouse_in_org(schedule_events.warehouse_id%warehouse_in_org(schedule_events.bundle_warehouse_id%order_request_in_org%bundle_in_org(schedule_events.bundle_id, schedule_events.organization_id)%has_permission(schedule_events.organization_id, ''schedule:manage''::text)%module_enabled(schedule_events.organization_id, ''schedule''::text)%'
     from pg_policies
    where schemaname = 'public' and tablename = 'schedule_events' and policyname = 'schedule_events_update'),
  'P8: schedule_events_update: the creator or a manager, schedule:manage and the module in USING and WITH CHECK, and 0384''s and the kit''s terms in WITH CHECK');
select ok(
  (select qual like '%is_org_member%created_by = auth.uid()%has_org_role%has_permission(schedule_events.organization_id, ''schedule:manage''::text)%module_enabled(schedule_events.organization_id, ''schedule''::text)%'
     from pg_policies
    where schemaname = 'public' and tablename = 'schedule_events' and policyname = 'schedule_events_delete'),
  'P9: schedule_events_delete: the creator or a manager, schedule:manage and the module');
select is(
  (select i.indisunique::text || ':' || pg_get_indexdef(i.indexrelid)
     from pg_index i where i.indexrelid = to_regclass('public.order_request_attachments_storage_path_key')),
  'true:CREATE UNIQUE INDEX order_request_attachments_storage_path_key ON public.order_request_attachments USING btree (storage_path)',
  'P10: order_request_attachments_storage_path_key is a unique index on storage_path');
select is(
  (select string_agg(policyname || ':' || cmd, ',' order by policyname) from pg_policies
    where schemaname = 'public' and tablename = 'schedule_events' and policyname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete')),
  'schedule_events_delete:DELETE,schedule_events_insert:INSERT,schedule_events_select:SELECT,schedule_events_update:UPDATE',
  'P11: schedule_events has the same four policies');


select is(
  (select string_agg(pol.polname || ':' || md5(pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                     || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1) from unnest(pol.polroles) x)
                     || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '')
                     || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '')), ',' order by pol.polname)
     from pg_policy pol
    where pol.polrelid = 'storage.objects'::regclass and pol.polname like 'order-attachments %'),
  'order-attachments manager delete:f054da87b1927616645a499d3b90e326,order-attachments manager update:c3facaf54aaf7b6f7718fef7ce8faa5e,'
  || 'order-attachments manager write:40ec634fc037fe7b46e6c15cc3d70226,order-attachments read:2c86185451f4609000e3aa07309a76f5',
  'P12: the four order-attachments policies on storage.objects have the pinned text (the file cannot check them itself: they come last)');

-- ══ K. What every default role keeps doing ═════════════════════════════════
select is(
  pg_temp.run('authenticated', :own, pg_temp.sig()) || ' ' || pg_temp.run('authenticated', :adm, pg_temp.sig())
  || ' ' || pg_temp.run('authenticated', :mgrY, pg_temp.sig()) || ' ' || pg_temp.run('authenticated', :stf, pg_temp.sig())
  || ' ' || pg_temp.run('authenticated', :vwr, pg_temp.sig()),
  '4/2 4/2 4/2 0/2 0/2',
  'K1: the owner, an admin, a manager, staff and a viewer each read the two drop-off photos; the first three read every Wet signature photo');
select is(
  pg_temp.tryf(:own, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/k1own0000001.jpg', :own, true, 'signature')
  || ' ' || pg_temp.tryf(:adm, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/k1adm0000001.jpg', :adm, true, 'dropoff_photo')
  || ' ' || pg_temp.tryf(:stf, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/k1stf0000001.jpg', :stf, true, 'dropoff_photo')
  || ' ' || pg_temp.tryf(:vwr, :oDone, 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/k1vwr0000001.jpg', :vwr, true, 'dropoff_photo'),
  '1 1 ERR:42501 ERR:42501',
  'K2: the owner and an admin add attachment rows (their own uploads); staff and a viewer add none');
select is(
  pg_temp.undo('authenticated', :own, format($q$update public.schedule_events set title = 'S3 x' where id = %L$q$, :evA))
  || ' ' || pg_temp.undo('authenticated', :adm, format($q$update public.schedule_events set title = 'S3 x' where id = %L$q$, :evA))
  || ' ' || pg_temp.undo('authenticated', :own, format('delete from public.schedule_events where id = %L', :evA))
  || ' ' || pg_temp.undo('authenticated', :adm, format('delete from public.schedule_events where id = %L', :evA))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format($q$update public.schedule_events set title = 'S3 x' where id = %L$q$, :evA))
  || ' ' || pg_temp.undo('authenticated', :vwr, format($q$update public.schedule_events set title = 'S3 x' where id = %L$q$, :evA))
  || ' ' || pg_temp.undo('authenticated', :stf, format($q$update public.schedule_events set title = 'S3 x' where id = %L$q$, :evA)),
  'rows=1 rows=1 rows=1 rows=1 rows=1 rows=0 rows=0',
  'K3: the owner, an admin and a manager update and delete a manager''s event; a viewer and staff who did not create it change nothing');
select is(
  pg_temp.run('authenticated', :mgrY, pg_temp.ev_web(:mgrY, :bunA)) || ' ' || pg_temp.run('authenticated', :adm, pg_temp.ev_web(:adm, :bunA))
  || ' ' || pg_temp.run('authenticated', :mgrY, pg_temp.ev_phone()) || ' ' || pg_temp.run('authenticated', :vwr, pg_temp.ev_phone()),
  '1 1 1 ERR:42501',
  'K4: a manager and an admin add an event with a kit of their organization; the phone''s event shape works for a manager and is refused for a viewer');
select is(
  pg_temp.run('authenticated', :own, format($q$with i as (insert into public.schedule_events (organization_id, title, starts_at, warehouse_id, created_by)
                                           values (%L, 'S3 x', now() + interval '1 day', %L, %L) returning 1) select count(*)::text from i$q$, :orgA, :whB, :own))
  || ' ' || pg_temp.run('authenticated', :own, format($q$with i as (insert into public.schedule_events (organization_id, title, starts_at, bundle_warehouse_id, bundle_quantity, bundle_id, created_by)
                                           values (%L, 'S3 x', now() + interval '1 day', %L, 1, %L, %L) returning 1) select count(*)::text from i$q$, :orgA, :whB, :bunA, :own)),
  'ERR:42501 ERR:42501',
  'K5: an event names a warehouse and a bundle source warehouse of its own organization, for the owner too');


-- ══ T. The kit rule on schedule events ═════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values ('e5547000-0000-4000-8000-0000000000ae', 's3-both@example.test', '{}'::jsonb);
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, 'e5547000-0000-4000-8000-0000000000ae', 'admin', now()), (:orgB, 'e5547000-0000-4000-8000-0000000000ae', 'admin', now());
insert into public.bundles (id, organization_id, name) values ('e5547000-0000-4000-8000-000000000403', :orgA, 'S3 A kit two');
-- Kept working: each default role that holds schedule:manage files an event with its own organization's kit and with no kit.
select is(
  pg_temp.run('authenticated', :own, pg_temp.ev_web(:own, :bunA)) || ' ' || pg_temp.run('authenticated', :adm, pg_temp.ev_web(:adm, :bunA))
  || ' ' || pg_temp.run('authenticated', :mgrY, pg_temp.ev_web(:mgrY, :bunA)) || ' ' || pg_temp.run('authenticated', :stfSch, pg_temp.ev_web(:stfSch, :bunA))
  || ' ' || pg_temp.run('authenticated', :own, pg_temp.ev_web(:own, null)) || ' ' || pg_temp.run('authenticated', :mgrY, pg_temp.ev_web(:mgrY, null)),
  '1 1 1 1 1 1',
  'T1: the owner, an admin, a manager and staff holding schedule:manage add an event with a kit of their organization; an event with no kit is added too');
-- Refused: another organization's kit, for every role, on insert; also as an admin of both organizations (the kit is asked against the event's organization), a disabled member, an expired act-as seat, a non-member and anon.
select is(
  pg_temp.run('authenticated', :own, pg_temp.ev_web(:own, :bunB)) || ' ' || pg_temp.run('authenticated', :adm, pg_temp.ev_web(:adm, :bunB))
  || ' ' || pg_temp.run('authenticated', :mgrY, pg_temp.ev_web(:mgrY, :bunB)) || ' ' || pg_temp.run('authenticated', :stfSch, pg_temp.ev_web(:stfSch, :bunB))
  || ' ' || pg_temp.run('authenticated', 'e5547000-0000-4000-8000-0000000000ae', pg_temp.ev_web('e5547000-0000-4000-8000-0000000000ae', :bunB))
  || ' ' || pg_temp.run('authenticated', 'e5547000-0000-4000-8000-0000000000ae', pg_temp.ev_web('e5547000-0000-4000-8000-0000000000ae', :bunA))
  || ' ' || pg_temp.run('authenticated', :mgrD, pg_temp.ev_web(:mgrD, :bunA)) || ' ' || pg_temp.run('authenticated', :mgrX, pg_temp.ev_web(:mgrX, :bunA))
  || ' ' || pg_temp.run('authenticated', :mgrB, pg_temp.ev_web(:mgrB, :bunA)) || ' ' || pg_temp.run('anon', null, pg_temp.ev_web(null, :bunA)),
  'ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501 1 ERR:42501 ERR:42501 ERR:42501 ERR:42501',
  'T2: another organization''s kit is refused on insert for every role, also for an admin of both (their own organization''s kit lands); a disabled member, an expired act-as seat, a member of another organization and anon add nothing');
-- Update: give, clear (all three paired columns), switch to another kit of the organization, refuse another organization's kit; a manager edits another member's event; a viewer changes nothing.
select is(
  pg_temp.undo('authenticated', :mgrY, format($q$update public.schedule_events set bundle_id = %L, bundle_quantity = 1, bundle_warehouse_id = %L where id = %L$q$, :bunA, :whA, :evStf))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format($q$update public.schedule_events set bundle_id = 'e5547000-0000-4000-8000-000000000403', bundle_quantity = 1, bundle_warehouse_id = %L where id = %L$q$, :whA, :evA))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format($q$update public.schedule_events set bundle_id = null, bundle_quantity = null, bundle_warehouse_id = null where id = %L$q$, :evA))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format($q$update public.schedule_events set bundle_id = %L, bundle_quantity = 1, bundle_warehouse_id = %L where id = %L$q$, :bunB, :whA, :evStf))
  || ' ' || pg_temp.undo('authenticated', :vwr, format($q$update public.schedule_events set title = 'x' where id = %L$q$, :evA))
  || ' ' || pg_temp.undo('authenticated', :stfSch, format($q$update public.schedule_events set title = 'x' where id = %L$q$, :evSch)),
  'rows=1 rows=1 rows=1 ERR:42501 rows=0 rows=1',
  'T3: an update gives, switches or clears an event''s kit within the organization, a manager does so on another member''s event, another organization''s kit is refused, a viewer changes nothing');
-- Upsert onto an existing event and as a new row, naming another organization's kit.
select is(
  pg_temp.run('authenticated', :mgrY, format($q$insert into public.schedule_events (id, organization_id, title, starts_at, status, bundle_id, bundle_quantity, bundle_warehouse_id, created_by)
     values (%L, %L, 'S3 up', now(), 'scheduled', %L, 1, %L, %L) on conflict (id) do update set bundle_id = excluded.bundle_id returning 1$q$, :evA, :orgA, :bunB, :whA, :mgrY))
  || ' ' || pg_temp.run('authenticated', :mgrY, format($q$insert into public.schedule_events (id, organization_id, title, starts_at, status, bundle_id, bundle_quantity, bundle_warehouse_id, created_by)
     values (gen_random_uuid(), %L, 'S3 up', now(), 'scheduled', %L, 1, %L, %L) on conflict (id) do nothing returning 1$q$, :orgA, :bunB, :whA, :mgrY)),
  'ERR:42501 ERR:42501',
  'T4: an upsert naming another organization''s kit is refused, onto an existing event and as a new row');
-- The helper: own kit true, another organization's kit false, none true, unknown false; an outsider is told false of an own kit; no end user (service role) true.
select is(
  pg_temp.run('authenticated', :mgrY, format('select (public.bundle_in_org(%L, %L))::text', :bunA, :orgA)) || ' '
  || pg_temp.run('authenticated', :mgrY, format('select (public.bundle_in_org(%L, %L))::text', :bunB, :orgA)) || ' '
  || pg_temp.run('authenticated', :mgrY, format('select (public.bundle_in_org(null, %L))::text', :orgA)) || ' '
  || pg_temp.run('authenticated', :mgrY, format('select (public.bundle_in_org(%L, %L))::text', 'e5547000-0000-4000-8000-0000000009ff', :orgA)) || ' '
  || pg_temp.run('authenticated', :mgrB, format('select (public.bundle_in_org(%L, %L))::text', :bunA, :orgA)) || ' '
  || pg_temp.run('service_role', null, format('select (public.bundle_in_org(%L, %L))::text', :bunA, :orgA)) || ' '
  || pg_temp.run('anon', null, format('select (public.bundle_in_org(%L, %L))::text', :bunA, :orgA)),
  'true false true false false true ERR:42501',
  'T7: the kit helper answers true for an own kit and for none, false for another organization''s or an unknown kit, tells an outsider false of an own kit, and answers true when no end user is acting; anon may not call it');

-- ══ U. The kit rule, further cases ═════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values ('e5547000-0000-4000-8000-0000000000af', 's3-actas@example.test', '{}'::jsonb);
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at)
  values (:orgA, 'e5547000-0000-4000-8000-0000000000af', 'owner', now(), now() + interval '1 hour');
create function pg_temp.msg(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_msg text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XS3C1', message = 'no error';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    perform set_config('role', 'none', true);
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claims', '', true);
    return v_msg;
  end;
end $$;
create function public.s3_kit_definer(p_bundle uuid) returns text language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  insert into public.schedule_events (organization_id, title, starts_at, status, bundle_id, bundle_quantity, bundle_warehouse_id, created_by)
    values ('e5547000-0000-4000-8000-00000000000a', 'S3 definer', now(), 'scheduled', p_bundle, 1, 'e5547000-0000-4000-8000-0000000000d1', 'e5547000-0000-4000-8000-0000000000a1')
    returning id into v_id;
  update public.schedule_events set title = 'S3 definer 2', bundle_id = p_bundle where id = v_id;
  return 'ok';
end $$;
grant execute on function public.s3_kit_definer(uuid) to authenticated;

select is(
  pg_temp.run('authenticated', 'e5547000-0000-4000-8000-0000000000af', pg_temp.ev_web('e5547000-0000-4000-8000-0000000000af', :bunA)) || ' '
  || pg_temp.run('authenticated', 'e5547000-0000-4000-8000-0000000000af', pg_temp.ev_web('e5547000-0000-4000-8000-0000000000af', :bunB)),
  '1 ERR:42501',
  'U1: a live act-as owner seat files an event with its organization''s kit, and is refused another organization''s kit');
select is(
  pg_temp.run('authenticated', :mgrY, format('select public.s3_kit_definer(%L)', :bunB)) || ' ' || pg_temp.run('authenticated', :mgrY, format('select public.s3_kit_definer(%L)', :bunA)),
  'ok ok',
  'U2: a definer function owned by postgres inserts and edits an event with any kit (the row rules do not apply to it)');
select is(
  pg_temp.msg('authenticated', :mgrY, pg_temp.ev_web(:mgrY, :bunB)) || ' | '
  || pg_temp.msg('authenticated', :mgrY, format($q$update public.schedule_events set bundle_id = %L, bundle_quantity = 1, bundle_warehouse_id = %L where id = %L$q$, :bunB, :whA, :evA)),
  'new row violates row-level security policy for table "schedule_events" | new row violates row-level security policy for table "schedule_events"',
  'U3: another organization''s kit is refused with the row-level security message, on insert and on update');
select is(
  pg_temp.run('authenticated', :mgrY, format($q$with i as (insert into public.schedule_events (organization_id, title, starts_at, status, warehouse_id, created_by) values (%L, 'S3 w', now(), 'scheduled', %L, %L) returning 1) select count(*)::text from i$q$, :orgA, :whB, :mgrY))
  || ' ' || pg_temp.run('authenticated', :mgrY, format($q$with i as (insert into public.schedule_events (organization_id, title, starts_at, status, bundle_id, bundle_quantity, bundle_warehouse_id, created_by) values (%L, 'S3 w', now(), 'scheduled', %L, 1, %L, %L) returning 1) select count(*)::text from i$q$, :orgA, :bunA, :whB, :mgrY))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format('update public.schedule_events set warehouse_id = %L where id = %L', :whB, :evA))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format('update public.schedule_events set bundle_id = %L, bundle_quantity = 1, bundle_warehouse_id = %L where id = %L', :bunA, :whB, :evA))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format('update public.schedule_events set organization_id = %L where id = %L', :orgB, :evA)),
  'ERR:42501 ERR:42501 ERR:42501 ERR:42501 ERR:42501',
  'U4: another organization''s warehouse or source warehouse is refused on insert and on update, and an event cannot be moved to another organization');
select is(
  pg_temp.run('authenticated', :mgrY, format($q$with i as (insert into public.schedule_events (organization_id, title, starts_at, status, created_by) values (%L, 'S3 cb', now(), 'scheduled', %L) returning created_by) select created_by::text from i$q$, :orgA, :own))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format('update public.schedule_events set order_request_id = %L where id = %L', :oDone, :evA))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format('update public.schedule_events set assigned_user_id = %L where id = %L', :mgrY, :evA)),
  'e5547000-0000-4000-8000-0000000000a1 ERR:42501 ERR:42501',
  'U5: an event is filed in the caller''s own name (the stamp overrides another name); the order link and the assignee stay unwritable for members');
-- A saved row whose kit is not its organization's (planted below as the owner of the table).
insert into public.schedule_events (id, organization_id, title, starts_at, status, bundle_id, bundle_quantity, bundle_warehouse_id, created_by)
  values ('e5547000-0000-4000-8000-000000000504', :orgA, 'S3 odd row', now() + interval '3 days', 'scheduled', :bunB, 1, :whA, :mgrY);
select is(
  pg_temp.undo('authenticated', :mgrY, format($q$update public.schedule_events set title = 'edited' where id = 'e5547000-0000-4000-8000-000000000504'$q$))
  || ' ' || pg_temp.undo('authenticated', :mgrY, $q$update public.schedule_events set bundle_id = null, bundle_quantity = null, bundle_warehouse_id = null where id = 'e5547000-0000-4000-8000-000000000504'$q$)
  || ' ' || pg_temp.undo('authenticated', :mgrY, format($q$update public.schedule_events set bundle_id = %L where id = 'e5547000-0000-4000-8000-000000000504'$q$, :bunA))
  || ' ' || pg_temp.undo('authenticated', :mgrY, $q$delete from public.schedule_events where id = 'e5547000-0000-4000-8000-000000000504'$q$)
  || ' ' || pg_temp.undo('service_role', null, $q$update public.schedule_events set reminded_24h_at = now(), reminded_1h_at = now() where id = 'e5547000-0000-4000-8000-000000000504'$q$),
  'ERR:42501 rows=1 rows=1 rows=1 rows=1',
  'U6: an edit of another column on a row whose saved kit is not its organization''s is refused; clearing the kit or giving the organization''s own lands; the delete rule is unchanged; the service role''s reminder stamps land');
select is(
  pg_temp.undo('authenticated', :stfSch, format('delete from public.schedule_events where id = %L', :evSch))
  || ' ' || pg_temp.undo('authenticated', :mgrY, format('delete from public.schedule_events where id = %L', :evStf))
  || ' ' || pg_temp.undo('authenticated', :vwr, format('delete from public.schedule_events where id = %L', :evA))
  || ' ' || pg_temp.undo('authenticated', :stf, format('delete from public.schedule_events where id = %L', :evStf)),
  'rows=1 rows=1 rows=0 rows=0',
  'U7: a member holding schedule:manage removes their own event, a manager removes another member''s, a viewer and a member without schedule:manage remove nothing');
-- The file rule asked directly (a helper any signed-in caller may call): it answers for a member of the
-- organization concerned only, and the same call by a member answers by the row's or the folder's rule.
select is(
  pg_temp.run('authenticated', :mgrB, format('select public.order_attachment_object_readable(%L, null)::text', :P1))
  || ' ' || pg_temp.run('authenticated', :mgrY, format('select public.order_attachment_object_readable(%L, null)::text', :P1)),
  'false true',
  'V1: another organization''s non-signature row path is answered false to a non-member and true to a member');
select is(
  pg_temp.run('authenticated', :mgrB, format('select public.order_attachment_object_readable(%L, null)::text', :P2))
  || ' ' || pg_temp.run('authenticated', :mgrY, format('select public.order_attachment_object_readable(%L, null)::text', :P2)),
  'false true',
  'V2: another organization''s Wet signature row path is answered false to a non-member and by the row''s rule to a member');
select is(
  pg_temp.run('authenticated', :mgrB, format('select public.order_attachment_object_readable(%L, %L)::text', 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/v3v3v3v3v3v3.jpg', :mgrB))
  || ' ' || pg_temp.run('authenticated', :mgrY, format('select public.order_attachment_object_readable(%L, %L)::text', 'e5547000-0000-4000-8000-00000000000a/e5547000-0000-4000-8000-000000000201/v3v3v3v3v3v3.jpg', :mgrY))
  || ' ' || pg_temp.run('authenticated', :mgrB, format('select public.order_attachment_object_readable(%L, %L)::text', 'e5547000-0000-4000-8000-00000000000b/e5547000-0000-4000-8000-000000000201/v3v3v3v3v3v3.jpg', :mgrB)),
  'false true true',
  'V3: a path with no row and the caller''s own id as owner is false for a non-member of the path''s organization, true for a member of it, and true for a member of the organization the path names');
-- Past the rules: the service role and a definer function owned by postgres write any kit.
select is(
  pg_temp.run('service_role', null, format($q$with i as (insert into public.schedule_events (organization_id, title, starts_at, status, bundle_id, bundle_quantity, bundle_warehouse_id, created_by)
     values (%L, 'S3 svc', now(), 'scheduled', %L, 1, %L, %L) returning 1) select count(*)::text from i$q$, :orgA, :bunB, :whA, :mgrY)),
  '1',
  'T5: the service role writes an event with any kit (row rules do not apply to it)');
-- The kit pairing: deleting a kit an event names is refused by the paired-columns constraint.
select is(
  pg_temp.undo('postgres', null, format('delete from public.bundles where id = %L', :bunA)),
  'ERR:23514',
  'T6: deleting a kit an event names is refused by schedule_events_bundle_paired_chk (23514)');

-- ══ R. The preflight, the lock prelude and the post-check, run again ═══════
-- The statements the CLI recorded for the migration whose version holds the
-- tag.
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.version = '0547' and position(p_tag in st) > 0
$$;
-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<message with its md5 values replaced>'.
create function pg_temp.try_block(p_tag text, p_prep text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_hint text;
begin
  begin
    perform pg_temp.back0639();
    perform pg_temp.s6p_gate_off();
    if p_prep is not null then
      execute p_prep;
    end if;
    execute pg_temp.mig(p_tag);
    raise exception using errcode = 'XX547', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XX547' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || regexp_replace(regexp_replace(v_msg, '\([0-9a-f]{32}\)', '(md5)', 'g'), '^S3 post-check refused: |^s3_preflight: ?', '');
end $$;
-- The state the file expects to find, rebuilt in an undone subtransaction:
-- the eleven policies with the text the preflight pins, none of the file's
-- functions or index, and the privileges the file takes away.
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
alter policy "order_request_attachments read" on public.order_request_attachments
  using (public.is_org_member(organization_id));
alter policy "order_request_attachments manager delete" on public.order_request_attachments
  using (public.has_org_role(organization_id, 'manager'));
alter policy "order_request_attachments manager insert" on public.order_request_attachments
  with check (
    public.has_org_role(organization_id, 'manager')
    and exists (
      select 1 from public.order_requests o
      where o.id = order_request_attachments.order_request_id
        and o.organization_id = order_request_attachments.organization_id
        and o.status in ('staged_for_pickup', 'staged_for_delivery', 'in_transit', 'signature_requested', 'completed')
    )
    and split_part(storage_path, '/', 1) = organization_id::text
  );
alter policy schedule_events_insert on public.schedule_events
  with check (
    ( select public.is_org_member(schedule_events.organization_id) )
    and schedule_events.created_by = auth.uid()
    and ( schedule_events.warehouse_id is null
          or public.user_can_access_warehouse(auth.uid(), schedule_events.warehouse_id, 'write') )
    and ( select public.warehouse_in_org(schedule_events.bundle_warehouse_id, schedule_events.organization_id) )
    and ( select public.order_request_in_org(schedule_events.order_request_id, schedule_events.organization_id) )
    and ( select public.warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id) )
  );
alter policy schedule_events_update on public.schedule_events
  using (
    ( select public.is_org_member(schedule_events.organization_id) )
    and ( created_by = auth.uid() or ( select public.has_org_role(schedule_events.organization_id, 'manager') ) )
  )
  with check (
    ( select public.is_org_member(schedule_events.organization_id) )
    and ( created_by = auth.uid() or ( select public.has_org_role(schedule_events.organization_id, 'manager') ) )
    and ( select public.warehouse_in_org(schedule_events.warehouse_id, schedule_events.organization_id) )
    and ( select public.warehouse_in_org(schedule_events.bundle_warehouse_id, schedule_events.organization_id) )
    and ( select public.order_request_in_org(schedule_events.order_request_id, schedule_events.organization_id) )
  );
alter policy schedule_events_delete on public.schedule_events
  using (
    ( select public.is_org_member(schedule_events.organization_id) )
    and ( created_by = auth.uid() or ( select public.has_org_role(schedule_events.organization_id, 'manager') ) )
  );
drop policy "order-attachments read" on storage.objects;
drop policy "order-attachments manager write" on storage.objects;
drop policy "order-attachments manager update" on storage.objects;
drop policy "order-attachments manager delete" on storage.objects;
create policy "order-attachments read"
  on storage.objects for select to authenticated
  using (bucket_id = 'order-attachments' and public.is_org_member((storage.foldername(name))[1]::uuid));
create policy "order-attachments manager write"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'order-attachments' and public.has_org_role((storage.foldername(name))[1]::uuid, 'manager'));
create policy "order-attachments manager update"
  on storage.objects for update to authenticated
  using (bucket_id = 'order-attachments' and public.has_org_role((storage.foldername(name))[1]::uuid, 'manager'))
  with check (bucket_id = 'order-attachments' and public.has_org_role((storage.foldername(name))[1]::uuid, 'manager'));
create policy "order-attachments manager delete"
  on storage.objects for delete to authenticated
  using (bucket_id = 'order-attachments' and public.has_org_role((storage.foldername(name))[1]::uuid, 'manager'));
drop function public.order_attachment_object_readable(text, text);
drop function public.bundle_in_org(uuid, uuid);
drop function public.order_signature_photo_reader(uuid);
drop index public.order_request_attachments_storage_path_key;
grant all on table public.order_request_attachments to anon;
grant update on table public.order_request_attachments to authenticated;
grant all on table public.shipments, public.shipment_lines to anon;
grant select, insert, update, delete on table public.shipments, public.shipment_lines to authenticated;
grant delete on table public.order_requests to authenticated
$p$
$f$;

select is(
  pg_temp.mig_count('$pre547$')::text || '/' || pg_temp.mig_count('$lock547$')::text || '/'
  || pg_temp.mig_count('$dup547$')::text || '/' || pg_temp.mig_count('$post547$')::text,
  '1/1/1/1',
  'R0: the CLI recorded the preflight, the lock prelude, the duplicate check and the post-check exactly once each (this file runs that text)');
select is(
  pg_temp.try_block('$pre547$', null),
  '55000:s3_preflight:policy order_request_attachments manager delete on public.order_request_attachments drifted (md5); '
  || 'policy order_request_attachments manager insert on public.order_request_attachments drifted (md5); '
  || 'policy order_request_attachments read on public.order_request_attachments drifted (md5); '
  || 'policy schedule_events_delete on public.schedule_events drifted (md5); '
  || 'policy schedule_events_insert on public.schedule_events drifted (md5); '
  || 'policy schedule_events_update on public.schedule_events drifted (md5); '
  || 'policy order-attachments manager delete on storage.objects drifted (md5); '
  || 'policy order-attachments manager update on storage.objects drifted (md5); '
  || 'policy order-attachments read on storage.objects drifted (md5); '
  || 'a function or index this file adds already exists;',
  'R1: run again after the file, the preflight stops before changing anything (55000): ten of the eleven policies differ (the bucket''s write policy and the select policy are unchanged) and the file''s objects exist');
select is(
  pg_temp.try_block('$pre547$', pg_temp.pre_state()),
  'ok',
  'R2: on the state the file expects (the eleven policies as pinned, no helper, no index) the preflight passes');
select is(
  pg_temp.try_block('$pre547$', pg_temp.pre_state() || $x$;
alter policy schedule_events_insert on public.schedule_events
  with check (( select public.is_org_member(schedule_events.organization_id) ) and schedule_events.created_by = auth.uid())$x$)
  || ' / ' || pg_temp.try_block('$pre547$', pg_temp.pre_state() || $x$;
alter policy schedule_events_update on public.schedule_events using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre547$', pg_temp.pre_state() || $x$;
alter policy "order-attachments manager update" on storage.objects using (bucket_id = 'order-attachments')$x$)
  || ' / ' || pg_temp.try_block('$pre547$', pg_temp.pre_state() || $x$;
alter policy "order_request_attachments read" on public.order_request_attachments to anon$x$),
  '55000:s3_preflight:policy schedule_events_insert on public.schedule_events drifted (md5); / '
  || '55000:s3_preflight:policy schedule_events_update on public.schedule_events drifted (md5); / '
  || '55000:s3_preflight:policy order-attachments manager update on storage.objects drifted (md5); / '
  || '55000:s3_preflight:policy order_request_attachments read on public.order_request_attachments drifted (md5);',
  'R3: a changed policy on either table or the bucket (the Schedule insert without a term the pin holds, an update with another expression, the bucket''s update, a changed role list) stops the preflight and is named');
select is(
  pg_temp.try_block('$pre547$', pg_temp.pre_state() || $x$;
create policy zz_probe on public.schedule_events for select to authenticated using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre547$', pg_temp.pre_state() || $x$;
create policy "order-attachments zz_probe" on storage.objects for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre547$', pg_temp.pre_state() || $x$;
create policy zz_probe on public.order_request_attachments for select to authenticated using (true)$x$),
  '55000:s3_preflight:unexpected policy zz_probe on public.schedule_events; / '
  || '55000:s3_preflight:unexpected policy order-attachments zz_probe on storage.objects; / '
  || '55000:s3_preflight:unexpected policy zz_probe on public.order_request_attachments;',
  'R4: an extra policy on schedule_events, on order_request_attachments or under the order-attachments name stops the preflight');
select is(
  pg_temp.try_block('$pre547$', pg_temp.pre_state() || $x$;
create function public.bundle_in_org(uuid, uuid) returns boolean language sql as 'select true'$x$)
  || ' / ' || pg_temp.try_block('$pre547$', pg_temp.pre_state() || $x$;
create index zz_probe_ix on public.order_request_attachments (id);
alter index zz_probe_ix rename to order_request_attachments_storage_path_key$x$),
  '55000:s3_preflight:a function or index this file adds already exists; / '
  || '55000:s3_preflight:a function or index this file adds already exists;',
  'R5: a function or the index the file adds, already there, stops the preflight');
select is(
  pg_temp.try_block('$dup547$', pg_temp.pre_state()),
  'ok',
  'R6: with no two rows naming one stored file the duplicate check passes');
select is(
  pg_temp.try_block('$dup547$', pg_temp.pre_state() || format($x$;
insert into public.order_request_attachments (organization_id, order_request_id, storage_path, kind)
values (%L, %L, %L, 'other')$x$, :orgA, :oDone2, :P1)),
  '55000:s3_preflight:1 stored file path(s) are named by more than one attachment row; resolve them before this migration',
  'R7: two rows naming one stored file stop the file, with the count only');
select is(
  pg_temp.try_block('$post547$', null),
  'ok',
  'R9: the post-check passes on the state the file leaves');
select is(
  pg_temp.try_block('$post547$', $$grant update on public.order_request_attachments to authenticated$$)
  || ' / ' || pg_temp.try_block('$post547$', $$grant select on public.order_request_attachments to anon$$)
  || ' / ' || pg_temp.try_block('$post547$', $$grant select on public.shipments to authenticated$$)
  || ' / ' || pg_temp.try_block('$post547$', $$grant insert on public.shipment_lines to anon$$)
  || ' / ' || pg_temp.try_block('$post547$', $$grant delete on public.order_requests to authenticated$$)
  || ' / ' || pg_temp.try_block('$post547$', $$revoke delete on public.order_request_attachments from authenticated$$)
  || ' / ' || pg_temp.try_block('$post547$', $$revoke select on public.order_requests from authenticated$$)
  || ' / ' || pg_temp.try_block('$post547$', $$revoke delete on public.shipments from service_role$$),
  '55000:s3_postcheck:order_request_attachments privileges drifted (authenticated); / '
  '55000:s3_postcheck:anon privileges drifted (select); / '
  '55000:s3_postcheck:shipments privileges drifted (authenticated); / '
  '55000:s3_postcheck:anon privileges drifted (insert); / '
  '55000:s3_postcheck:order_requests privileges drifted (authenticated); / '
  '55000:s3_postcheck:order_request_attachments privileges drifted (authenticated); / '
  '55000:s3_postcheck:order_requests privileges drifted (authenticated); / '
  '55000:s3_postcheck:public.shipments privileges drifted (service_role lost delete);',
  'R10: the post-check stops the file when a privilege is kept, lost or granted again (anon, authenticated and service_role, on the four tables)');
select is(
  pg_temp.try_block('$post547$', $$alter function public.bundle_in_org(uuid, uuid) set search_path = public, pg_temp$$)
  || ' / ' || pg_temp.try_block('$post547$', $$alter function public.order_signature_photo_reader(uuid) security invoker$$)
  || ' / ' || pg_temp.try_block('$post547$', $$grant execute on function public.order_attachment_object_readable(text, text) to anon$$)
  || ' / ' || pg_temp.try_block('$post547$', $$revoke execute on function public.bundle_in_org(uuid, uuid) from authenticated$$)
  || ' / ' || pg_temp.try_block('$post547$', $$grant execute on function public.order_signature_photo_reader(uuid) to public$$)
  || ' / ' || pg_temp.try_block('$post547$', $$create or replace function public.bundle_in_org(p_bundle_id uuid, p_org_id uuid) returns boolean language sql stable security definer set search_path = public as 'select true'$$),
  '55000:s3_postcheck:public.bundle_in_org(uuid,uuid) drifted; / '
  '55000:s3_postcheck:public.order_signature_photo_reader(uuid) drifted; / '
  '55000:s3_postcheck:public.order_attachment_object_readable(text,text) drifted; / '
  '55000:s3_postcheck:public.bundle_in_org(uuid,uuid) drifted; / '
  '55000:s3_postcheck:public.order_signature_photo_reader(uuid) drifted; / '
  '55000:s3_postcheck:public.bundle_in_org(uuid,uuid) drifted;',
  'R11: the post-check stops the file when a helper has another search_path, security mode or body, or is run by anon, PUBLIC or not by authenticated');
select is(
  pg_temp.try_block('$post547$', $$alter policy schedule_events_insert on public.schedule_events with check (true)$$)
  || ' / ' || pg_temp.try_block('$post547$', $$alter policy "order_request_attachments read" on public.order_request_attachments using (true)$$)
  || ' / ' || pg_temp.try_block('$post547$', $$alter policy schedule_events_select on public.schedule_events using (true)$$)
  || ' / ' || pg_temp.try_block('$post547$', $$create policy zz_probe on public.schedule_events for select to authenticated using (true)$$)
  || ' / ' || pg_temp.try_block('$post547$', $$drop index public.order_request_attachments_storage_path_key$$),
  '55000:s3_postcheck:policy schedule_events_insert on public.schedule_events drifted (md5); / '
  '55000:s3_postcheck:policy order_request_attachments read on public.order_request_attachments drifted (md5); / '
  '55000:s3_postcheck:policy schedule_events_select on public.schedule_events drifted (md5); / '
  '55000:s3_postcheck:policy set drifted; / '
  '55000:s3_postcheck:order_request_attachments_storage_path_key drifted;',
  'R12: the post-check stops the file when a table policy has other text, there is an extra policy, or the index is gone');
select is(
  (select count(*)::text from pg_policy where polname like 'zz\_probe%')
  || '/' || (select count(*)::text from pg_proc where pronamespace = 'public'::regnamespace and proname like 'zz\_probe%'),
  '0/0',
  'R13: every planted probe was undone');

select * from finish();
rollback;
