-- supabase/tests/0576_order_attachment_and_calendar_rules.test.sql
-- Proves migration 0576 (order attachment and calendar write rules).
--
-- A file is added to or removed from an order, and its stored file is added,
-- changed or removed in the order-attachments bucket, by a member who holds
-- orders:approve while the Orders module is on and who may write in the
-- order's warehouse (a new file also needs the order to be out for delivery or
-- completed). A calendar event is changed or deleted by a member who holds
-- schedule:manage while the Schedule module is on, when the event has no
-- warehouse or one the member may write in. Reads, the other rules, every
-- table privilege and every trigger are unchanged.
--
-- PART K  (K1-K9)    Kept working: owner, admin, manager, a live Act-as seat,
--                    staff holding orders:approve in the order's warehouse,
--                    staff holding schedule:manage, the service role, the
--                    manager of another organization in its own, and the real
--                    flows end to end.
-- PART G  (G1-G5)    The permission decides: a revoke for the person or for
--                    the role stops the writes, a grant for the role opens
--                    them.
-- PART R  (R1-R10)   Refused: staff without the permission, a viewer, staff
--                    outside the warehouse, the organization whose modules are
--                    off, a disabled account, an expired Act-as seat, a member
--                    of another organization, a non-member, anon, a file name
--                    that is not {organization}/{order}/{file}, an order that
--                    is not in a delivery or completed status (a new file).
-- PART H  (H1-H3)    The helper's answers.
-- PART S  (S1-S2)    Reads are unchanged.
-- PART T  (T1-T8)    The rules as the catalog deparses them, the helper,
--                    grants, triggers, comments, defaults.
-- PART P  (P0-P8)    The migration's own preflight, replayed from the
--                    statements the CLI recorded.
-- PART A  (A1-A3)    The lock prelude and the post-check, replayed the same way.
-- PART X  (X1-X19)   Mutation controls: each term is the one that refuses
--                    (every mutant is built in an undone block).
-- PART Z  (Z1)       Every undone attempt changed nothing.
--
-- Roles: fixtures as the test superuser. Every attempt as an API role runs
-- through pg_temp.att, which switches role and claims inside a subtransaction
-- that is always undone, so pgTAP's own statements never run as an API role.
-- Namespace e5760000. Run via `supabase test db` after `supabase db reset`.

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
-- The storage service refuses a direct delete unless this is set; the policy decides who may.
select set_config('storage.allow_delete_query', 'true', true);
select plan(69);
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

\set orgA  '\'e5760000-0000-4000-8000-00000000000a\''
\set orgB  '\'e5760000-0000-4000-8000-00000000000b\''
\set orgC  '\'e5760000-0000-4000-8000-00000000000c\''
\set orgD  '\'e5760000-0000-4000-8000-00000000000d\''
\set u_own '\'e5760000-0000-4000-8000-0000000000a1\''
\set u_adm '\'e5760000-0000-4000-8000-0000000000a2\''
\set u_mgr '\'e5760000-0000-4000-8000-0000000000a3\''
\set u_mrv '\'e5760000-0000-4000-8000-0000000000a4\''
\set u_sap '\'e5760000-0000-4000-8000-0000000000a5\''
\set u_sa2 '\'e5760000-0000-4000-8000-0000000000a6\''
\set u_ssc '\'e5760000-0000-4000-8000-0000000000a7\''
\set u_spl '\'e5760000-0000-4000-8000-0000000000a8\''
\set u_vwb '\'e5760000-0000-4000-8000-0000000000a9\''
\set u_dis '\'e5760000-0000-4000-8000-0000000000aa\''
\set u_exp '\'e5760000-0000-4000-8000-0000000000ab\''
\set u_liv '\'e5760000-0000-4000-8000-0000000000ac\''
\set u_mb  '\'e5760000-0000-4000-8000-0000000000b1\''
\set u_mc  '\'e5760000-0000-4000-8000-0000000000c1\''
\set u_md  '\'e5760000-0000-4000-8000-0000000000d1\''
\set u_sd  '\'e5760000-0000-4000-8000-0000000000d2\''
\set u_od  '\'e5760000-0000-4000-8000-0000000000d3\''
\set u_non '\'e5760000-0000-4000-8000-0000000000e1\''

-- ── Fixture ─────────────────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || i || '@s11f.invalid', '{}'::jsonb
  from unnest(array[:u_own, :u_adm, :u_mgr, :u_mrv, :u_sap, :u_sa2, :u_ssc, :u_spl, :u_vwb, :u_dis, :u_exp, :u_liv,
                    :u_mb, :u_mc, :u_md, :u_sd, :u_od, :u_non]::uuid[]) with ordinality as t(u, i);
insert into public.organizations (id, name, slug) values
  (:orgA, 'S11F Org A', 's11f-org-a'), (:orgB, 'S11F Org B', 's11f-org-b'),
  (:orgC, 'S11F Org C', 's11f-org-c'), (:orgD, 'S11F Org D', 's11f-org-d');
update public.organizations set mfa_policy = 'optional' where id in (:orgA, :orgB, :orgC, :orgD);
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_own, 'owner', now()),   (:orgA, :u_adm, 'admin', now()),   (:orgA, :u_mgr, 'manager', now()),
  (:orgA, :u_mrv, 'manager', now()), (:orgA, :u_sap, 'staff', now()),   (:orgA, :u_sa2, 'staff', now()),
  (:orgA, :u_ssc, 'staff', now()),   (:orgA, :u_spl, 'staff', now()),   (:orgA, :u_vwb, 'viewer', now()),
  (:orgA, :u_dis, 'manager', now()),
  (:orgB, :u_mb, 'manager', now()),
  (:orgC, :u_mc, 'manager', now()),
  (:orgD, :u_md, 'manager', now()),  (:orgD, :u_sd, 'staff', now()),    (:orgD, :u_od, 'owner', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour'),
  (:orgA, :u_liv, 'owner', now(), now() + interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :u_dis;
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :u_mrv, 'orders:approve', false),  -- a manager whose approve permission is revoked for the person
  (:orgA, :u_mrv, 'schedule:manage', false), -- and whose schedule permission is revoked
  (:orgA, :u_sap, 'orders:approve', true),   -- staff granted approve, assigned to the warehouse
  (:orgA, :u_sa2, 'orders:approve', true),   -- staff granted approve, assigned to the other warehouse
  (:orgA, :u_ssc, 'schedule:manage', true),  -- staff granted the schedule permission
  (:orgA, :u_vwb, 'orders:approve', true),   -- a viewer granted both
  (:orgA, :u_vwb, 'schedule:manage', true),
  (:orgA, :u_own, 'orders:approve', false);  -- a stray row on the owner
insert into public.role_permission_overrides (organization_id, role, permission, granted) values
  (:orgD, 'manager', 'orders:approve', false),  (:orgD, 'manager', 'schedule:manage', false),
  (:orgD, 'staff',   'orders:approve', true),   (:orgD, 'staff',   'schedule:manage', true);
-- The two modules: on in A, B and D, an explicit off row in C.
insert into public.organization_modules (organization_id, module_id, tier, enabled)
select o.org, m.module_id, 'core', o.on_
  from (values (:orgA::uuid, true), (:orgB::uuid, true), (:orgC::uuid, false), (:orgD::uuid, true)) o(org, on_),
       (values ('orders'), ('schedule')) m(module_id)
on conflict (organization_id, module_id) do update set enabled = excluded.enabled;

-- Per organization: a warehouse, a second warehouse, orders in four statuses,
-- a stored file with a row on the completed order, a stored file without a row
-- on the completed order and one on the pending order, and two calendar events
-- (one with no warehouse, one with the warehouse).
create temp table fx (org uuid, owner uuid, wh uuid, wh2 uuid, o_del uuid, o_done uuid, o_pend uuid, o_wh2 uuid,
                      att uuid, att2 uuid, ev_n uuid, ev_w uuid, p_att text, p_file text, p_pend text, p_wh2 text);
insert into fx
select o.org, o.owner, md5('e576-wh-' || o.org)::uuid, md5('e576-wh2-' || o.org)::uuid,
       md5('e576-od-' || o.org)::uuid, md5('e576-ok-' || o.org)::uuid, md5('e576-op-' || o.org)::uuid, md5('e576-o2-' || o.org)::uuid,
       md5('e576-att-' || o.org)::uuid, md5('e576-att2-' || o.org)::uuid, md5('e576-evn-' || o.org)::uuid, md5('e576-evw-' || o.org)::uuid,
       null, null, null, null
  from (values (:orgA::uuid, :u_mgr::uuid), (:orgB::uuid, :u_mb::uuid), (:orgC::uuid, :u_mc::uuid), (:orgD::uuid, :u_od::uuid)) o(org, owner);
-- the order ids in the path are the uuid text of o_*: build them from the same md5
update fx set p_att  = org::text || '/' || o_done::text || '/a1.jpg',
              p_file = org::text || '/' || o_done::text || '/d1.jpg',
              p_pend = org::text || '/' || o_pend::text || '/p1.jpg',
              p_wh2  = org::text || '/' || o_wh2::text  || '/w1.jpg';
insert into public.warehouses (id, organization_id, name, code)
select wh, org, 'S11F Depot ' || right(org::text, 1), 'S11FA' || right(org::text, 1) from fx
union all
select wh2, org, 'S11F Annex ' || right(org::text, 1), 'S11FB' || right(org::text, 1) from fx;
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id)
select :orgA::uuid, u, (select wh from fx where org = :orgA) from unnest(array[:u_sap, :u_ssc, :u_spl, :u_vwb]::uuid[]) u
union all
select :orgA::uuid, :u_sa2::uuid, (select wh2 from fx where org = :orgA)
union all
select :orgA::uuid, :u_vwb::uuid, (select wh2 from fx where org = :orgA)
union all
select :orgD::uuid, :u_sd::uuid, (select wh from fx where org = :orgD);
insert into public.order_requests (id, organization_id, warehouse_id, source, status, requester_user_id, fulfillment_type)
select o_del, org, wh, 'internal', 'staged_for_delivery', owner, 'pickup' from fx
union all select o_done, org, wh, 'internal', 'completed', owner, 'pickup' from fx
union all select o_pend, org, wh, 'internal', 'pending_approval', owner, 'pickup' from fx
union all select o_wh2, org, wh2, 'internal', 'completed', owner, 'pickup' from fx;
insert into storage.objects (bucket_id, name, owner, owner_id)
select 'order-attachments', p_att, null::uuid, null::text from fx
union all select 'order-attachments', p_file, null, null from fx
union all select 'order-attachments', p_pend, null, null from fx
union all select 'order-attachments', p_wh2, null, null from fx;
insert into public.order_request_attachments (id, organization_id, order_request_id, storage_path, kind, content_type, uploaded_by)
select att, org, o_done, p_att, 'dropoff_photo', 'image/jpeg', owner from fx
union all
select att2, org, o_wh2, p_wh2, 'dropoff_photo', 'image/jpeg', owner from fx;
insert into public.schedule_events (id, organization_id, title, starts_at, status, created_by, warehouse_id)
select ev_n, org, 'S11F no warehouse', now() + interval '2 days', 'scheduled', owner, null from fx
union all select ev_w, org, 'S11F warehouse', now() + interval '2 days', 'scheduled', owner, wh from fx;
-- a kit of each organization (the update rule keeps the kit term)
insert into public.bundles (id, organization_id, name)
select md5('e576-kit-' || org)::uuid, org, 'S11F kit' from fx;

-- ── Helpers ─────────────────────────────────────────────────────────────────
create function pg_temp.att(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_rows bigint;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql;
    get diagnostics v_rows = row_count;
    raise exception using errcode = 'XS11F', message = 'undo:' || v_rows;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XS11F' then
    return 'ok:' || substr(v_msg, 6);
  end if;
  return 'ERR:' || v_state || ':' || coalesce(v_msg, '');
end $$;

-- One result in short form: the rows written, E for a refusal by the rule
-- (42501), or ERR:<sqlstate> for anything else.
create function pg_temp.sh(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text := pg_temp.att(p_as, p_sub, p_sql);
begin
  if v like 'ok:%' then return substr(v, 4); end if;
  if v like 'ERR:42501:%' then return 'E'; end if;
  return split_part(v, ':', 1) || ':' || split_part(v, ':', 2);
end $$;
-- The same, after p_prep ran (as the test superuser), all undone.
create function pg_temp.sh_after(p_prep text, p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.sh(p_as, p_sub, p_sql);
    raise exception using errcode = 'XS11F', message = 'undo';
  exception when sqlstate 'XS11F' then
    null;
  end;
  return v;
end $$;

-- A select that returns one text value, as p_as with p_sub's claims.
create function pg_temp.val(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql into v;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XS11F', message = 'undo';
  exception when sqlstate 'XS11F' then
    null;
  when others then
    v := 'E:' || sqlstate;
  end;
  return v;
end $$;

-- The rules of one table as the catalog deparses them (search_path pinned in
-- an undone block, so the text does not depend on the session); for
-- storage.objects only the order-attachments rules.
create function pg_temp.pols(p_tbl text) returns text language plpgsql as $$
declare v text;
begin
  begin
    perform pg_temp.s6p_gate_off();
    perform set_config('search_path', 'public, extensions', true);
    select string_agg(pol.polname || '|' || pol.polcmd::text || '|' || pol.polpermissive::text || '|'
                      || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1)
                            from unnest(pol.polroles) x)
                      || '|' || coalesce(pg_get_expr(pol.polqual, pol.polrelid), '-')
                      || '|' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '-'), E'\n' order by pol.polname collate "C")
      into v
      from pg_policy pol
     where pol.polrelid = to_regclass(p_tbl)
       and (p_tbl <> 'storage.objects' or pol.polname like 'order-attachments %');
    raise exception using errcode = 'XS11F', message = 'undo';
  exception when sqlstate 'XS11F' then
    null;
  end;
  return v;
end $$;

-- The statements the CLI recorded for the migration that contain p_tag.
create function pg_temp.mig(p_tag text) returns text language sql stable as $$
  select coalesce(string_agg(st, E';\n'), '')
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'order_attachment_and_calendar_rules' and position(p_tag in st) > 0
$$;
create function pg_temp.mig_count(p_tag text) returns bigint language sql stable as $$
  select count(*)
    from supabase_migrations.schema_migrations m, unnest(m.statements) st
   where m.name = 'order_attachment_and_calendar_rules' and position(p_tag in st) > 0
$$;

-- A block of recorded statements run again after p_prep, ALWAYS undone:
-- 'ok', or '<sqlstate>:<hint>:<names>'.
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
    raise exception using errcode = 'XS11F', message = 'undo';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
  end;
  if v_state = 'XS11F' then
    return 'ok';
  end if;
  return v_state || ':' || coalesce(nullif(v_hint, ''), '-') || ':'
         || coalesce((select string_agg(m[1] || ' ' || m[2], ', ' order by m[1] collate "C")
                        from regexp_matches(v_msg, '([^ ;]+) (drifted|missing|exists|unexpected)', 'g') m), v_msg);
end $$;

-- The table locks this backend holds on the public, auth, storage and
-- realtime tables after p_sql, ALWAYS undone.
create function pg_temp.locks_after(p_sql text, p_schemas text[]) returns text language plpgsql as $$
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
       and n.nspname = any (p_schemas)
       and l.mode in ('ShareRowExclusiveLock', 'ExclusiveLock', 'AccessExclusiveLock', 'ShareLock', 'ShareUpdateExclusiveLock');
    raise exception using errcode = 'XS11F', message = 'undo';
  exception when sqlstate 'XS11F' then
    null;
  end;
  return v;
end $$;

-- The nine write shapes of the Data API against one organization's rows (fx),
-- as p_as with p_sub's claims, joined with '/':
--   attachment row insert (the order out for delivery; its stored file is put
--   there first, owned by the caller), attachment row delete, stored file
--   insert (order out for delivery), stored file update, stored file delete
--   (a file of the completed order), event update (with warehouse), event
--   update (no warehouse), event delete (with warehouse), event delete (no
--   warehouse).
create function pg_temp.shapes(p_as text, p_sub uuid, p_org uuid) returns text language plpgsql as $$
declare f fx%rowtype;
begin
  select * into f from fx where org = p_org;
  return pg_temp.sh_after(format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$,
                                 f.org::text || '/' || f.o_del::text || '/r1.jpg', p_sub::text),
                          p_as, p_sub,
                          format($q$insert into public.order_request_attachments (organization_id, order_request_id, storage_path, kind, uploaded_by) values (%L, %L, %L, 'dropoff_photo', %L)$q$,
                                 f.org, f.o_del, f.org::text || '/' || f.o_del::text || '/r1.jpg', p_sub))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.order_request_attachments where id = %L$q$, f.att))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$,
                                              f.org::text || '/' || f.o_del::text || '/b1.jpg', p_sub::text))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update storage.objects set version = 'v2' where bucket_id = 'order-attachments' and name = %L$q$, f.p_file))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from storage.objects where bucket_id = 'order-attachments' and name = %L$q$, f.p_file))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.schedule_events set title = 'changed' where id = %L$q$, f.ev_w))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$update public.schedule_events set title = 'changed' where id = %L$q$, f.ev_n))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.schedule_events where id = %L$q$, f.ev_w))
    || '/' || pg_temp.sh(p_as, p_sub, format($q$delete from public.schedule_events where id = %L$q$, f.ev_n));
end $$;

-- A mutant: the policy p_pol of p_tbl with the text p_from replaced by p_to
-- (in its USING and WITH CHECK), built in an undone block, then one attempt;
-- 'NOCHANGE' when the text was not found (the mutant would be no mutant).
create function pg_temp.mutated(p_tbl text, p_pol text, p_from text, p_to text, p_as text, p_sub uuid, p_sql text)
returns text language plpgsql as $$
declare
  v text; v_cmd "char"; v_q text; v_c text; v_q2 text; v_c2 text;
begin
  begin
    perform set_config('search_path', 'public, extensions', true);
    select pol.polcmd, pg_get_expr(pol.polqual, pol.polrelid), pg_get_expr(pol.polwithcheck, pol.polrelid)
      into v_cmd, v_q, v_c
      from pg_policy pol where pol.polrelid = p_tbl::regclass and pol.polname = p_pol;
    v_q2 := replace(v_q, p_from, p_to);
    v_c2 := replace(v_c, p_from, p_to);
    if v_q2 is not distinct from v_q and v_c2 is not distinct from v_c then
      v := 'NOCHANGE';
      raise exception using errcode = 'XS11F', message = 'undo';
    end if;
    execute format('drop policy %I on %s', p_pol, p_tbl);
    execute format('create policy %I on %s for %s to authenticated %s %s', p_pol, p_tbl,
                   case v_cmd when 'a' then 'insert' when 'w' then 'update' when 'd' then 'delete' else 'select' end,
                   case when v_q2 is null then '' else 'using (' || v_q2 || ')' end,
                   case when v_c2 is null then '' else 'with check (' || v_c2 || ')' end);
    v := pg_temp.sh(p_as, p_sub, p_sql);
    raise exception using errcode = 'XS11F', message = 'undo';
  exception when sqlstate 'XS11F' then
    null;
  end;
  return v;
end $$;
-- The same for an attempt that needs a stored file put in place first.
create function pg_temp.mutated_after(p_prep text, p_tbl text, p_pol text, p_from text, p_to text, p_as text, p_sub uuid, p_sql text)
returns text language plpgsql as $$
declare v text;
begin
  begin
    execute p_prep;
    v := pg_temp.mutated(p_tbl, p_pol, p_from, p_to, p_as, p_sub, p_sql);
    raise exception using errcode = 'XS11F', message = 'undo';
  exception when sqlstate 'XS11F' then
    null;
  end;
  return v;
end $$;

-- The real flows, end to end as p_sub (an approver of the organization), in one
-- undone block: store a file, file its row the way the app does (INSERT ...
-- RETURNING), read the rows back, remove the row and the stored file, then
-- add, change and remove a calendar event. '<file>/<row>/<listed>/<row gone>/<file gone>/<event>/<changed>/<removed>'.
create function pg_temp.flow(p_sub uuid, p_org uuid, p_files boolean, p_events boolean) returns text language plpgsql as $$
declare f fx%rowtype; v text; v_id uuid; v_path text; v_ev uuid := md5('e576-flow-' || p_sub)::uuid;
        n_file int; n_row int; n_list int; n_rowgone int; n_filegone int; n_ev int; n_chg int; n_rm int;
begin
  select * into f from fx where org = p_org;
  v_path := f.org::text || '/' || f.o_del::text || '/flow.jpg';
  begin
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_sub, 'role', 'authenticated', 'aal', 'aal1')::text, true);
    perform set_config('role', 'authenticated', true);
    n_file := 0; n_row := 0; n_list := 0; n_rowgone := 0; n_filegone := 0;
    if p_files then
      insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', v_path, p_sub::text);
      get diagnostics n_file = row_count;
      with i as (insert into public.order_request_attachments (organization_id, order_request_id, storage_path, kind, uploaded_by)
                   values (f.org, f.o_del, v_path, 'dropoff_photo', p_sub) returning id)
        select id into v_id from i;
      n_row := case when v_id is null then 0 else 1 end;
      select count(*) into n_list from public.order_request_attachments where order_request_id = f.o_del and id = v_id;
      delete from public.order_request_attachments where id = v_id;
      get diagnostics n_rowgone = row_count;
      delete from storage.objects where bucket_id = 'order-attachments' and name = v_path;
      get diagnostics n_filegone = row_count;
    end if;
    n_ev := 0; n_chg := 0; n_rm := 0;
    if p_events then
      insert into public.schedule_events (id, organization_id, title, starts_at, status, created_by, warehouse_id)
        values (v_ev, f.org, 'flow', now() + interval '3 days', 'scheduled', p_sub, f.wh);
      get diagnostics n_ev = row_count;
      update public.schedule_events set title = 'flow 2' where id = v_ev;
      get diagnostics n_chg = row_count;
      delete from public.schedule_events where id = v_ev;
      get diagnostics n_rm = row_count;
    end if;
    v := n_file || '/' || n_row || '/' || n_list || '/' || n_rowgone || '/' || n_filegone || '/' || n_ev || '/' || n_chg || '/' || n_rm;
    perform set_config('role', 'none', true);
    raise exception using errcode = 'XS11F', message = 'undo';
  exception when sqlstate 'XS11F' then
    null;
  when others then
    v := 'E:' || sqlstate;
  end;
  return v;
end $$;

-- The rules as they stood before the migration, restated in an undone block
-- (the bucket's rules first, then the function dropped, so it also runs on the
-- state after).
create function pg_temp.pre_state() returns text language sql as $f$
  select $p$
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
drop function if exists public.order_attachment_object_writable(text, boolean)
$p$
$f$;

-- ═══ PART K: kept working ══════════════════════════════════════════════════
-- Shape order: row ins, row del, file ins, file upd, file del, event upd (wh),
-- event upd (none), event del (wh), event del (none).
select is(
  pg_temp.shapes('authenticated', :u_own, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_adm, :orgA)
  || ' | ' || pg_temp.shapes('authenticated', :u_mgr, :orgA),
  '1/1/1/1/1/1/1/1/1 | 1/1/1/1/1/1/1/1/1 | 1/1/1/1/1/1/1/1/1',
  'K1: the owner (with a stray override row on it), an admin and a manager do all nine writes');
select is(
  pg_temp.shapes('authenticated', :u_liv, :orgA),
  '1/1/1/1/1/1/1/1/1',
  'K2: a live Act-as owner seat does the same');
select is(
  pg_temp.shapes('authenticated', :u_sap, :orgA),
  '1/1/1/1/1/0/0/0/0',
  'K3: staff granted orders:approve and assigned to the order''s warehouse add, change and remove the order''s files and rows, and no calendar event');
select is(
  pg_temp.shapes('authenticated', :u_ssc, :orgA),
  'E/0/E/0/0/1/1/1/1',
  'K4: staff granted schedule:manage and assigned to the warehouse change and remove any event of the warehouse and of no warehouse (not only their own), and no file or row');
select is(
  pg_temp.shapes('service_role', :u_own, :orgA),
  '1/1/1/1/1/1/1/1/1',
  'K5: the service role is not row-secured: every shape lands (the order flows, the reminder job, the held-upload release)');
select is(
  pg_temp.shapes('authenticated', :u_mb, :orgB) || ' | ' || pg_temp.shapes('authenticated', :u_od, :orgD),
  '1/1/1/1/1/1/1/1/1 | 1/1/1/1/1/1/1/1/1',
  'K6: a manager of another organization (and the owner of a fourth) write their own rows the same way');
select is(
  pg_temp.flow(:u_mgr, :orgA, true, true) || ' | ' || pg_temp.flow(:u_sap, :orgA, true, false) || ' | ' || pg_temp.flow(:u_ssc, :orgA, false, true),
  '1/1/1/1/1/1/1/1 | 1/1/1/1/1/0/0/0 | 0/0/0/0/0/1/1/1',
  'K7: the real flow end to end (store a file, file the row with INSERT ... RETURNING, read it, remove row and file; add, change and remove an event) works for a manager, for staff granted orders:approve (the file part) and for staff granted schedule:manage (the event part; their file part is refused, so it is not run)');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$insert into public.schedule_events (organization_id, title, starts_at, status, created_by, warehouse_id) values (%L, 'new', now(), 'scheduled', %L, %L)$q$, :orgA, :u_mgr, md5('e576-wh-' || :orgA::text)::uuid))
  || '/' || pg_temp.sh('authenticated', :u_ssc, format($q$insert into public.schedule_events (organization_id, title, starts_at, status, created_by) values (%L, 'new', now(), 'scheduled', %L)$q$, :orgA, :u_ssc))
  || '/' || pg_temp.sh('authenticated', :u_spl, format($q$insert into public.schedule_events (organization_id, title, starts_at, status, created_by) values (%L, 'new', now(), 'scheduled', %L)$q$, :orgA, :u_spl)),
  '1/1/E',
  'K8: the insert rule of the calendar is as it was: a manager and staff holding schedule:manage add their own events, staff without it do not');
select is(
  pg_temp.shapes('authenticated', :u_sd, :orgD) || ' | ' || pg_temp.shapes('authenticated', :u_md, :orgD),
  '1/1/1/1/1/1/1/1/1 | E/0/E/0/0/0/0/0/0',
  'K9: where the roles'' permissions are set for the whole organization, staff granted both do every write and a manager whose two are revoked does none');

-- ═══ PART G: the permission decides ════════════════════════════════════════
select is(
  pg_temp.shapes('authenticated', :u_mrv, :orgA),
  'E/0/E/0/0/0/0/0/0',
  'G1: a manager whose orders:approve and schedule:manage are revoked for the person does none of the nine writes');
select is(
  pg_temp.shapes('authenticated', :u_spl, :orgA),
  'E/0/E/0/0/0/0/0/0',
  'G2: staff holding neither permission do none of the nine writes');
select is(
  pg_temp.shapes('authenticated', :u_vwb, :orgA),
  'E/0/E/0/0/0/1/0/1',
  'G3: a viewer granted both permissions changes and removes only the events of no warehouse (a viewer writes in no warehouse), and no file or row');
select is(
  pg_temp.shapes('authenticated', :u_sa2, :orgA),
  'E/0/E/0/0/0/0/0/0',
  'G4: staff granted orders:approve and assigned to the other warehouse do none of the nine writes (the order''s warehouse is not theirs)');
select is(
  pg_temp.sh('authenticated', :u_sa2, format($q$delete from public.order_request_attachments where id = %L$q$, (select att2 from fx where org = :orgA)))
  || '/' || pg_temp.sh('authenticated', :u_sa2, format($q$delete from storage.objects where bucket_id = 'order-attachments' and name = %L$q$, (select p_wh2 from fx where org = :orgA)))
  || '/' || pg_temp.sh('authenticated', :u_sap, format($q$delete from storage.objects where bucket_id = 'order-attachments' and name = %L$q$, (select p_wh2 from fx where org = :orgA))),
  '1/1/0',
  'G5: staff granted orders:approve remove a row and a stored file of an order in a warehouse they are assigned to, and no one of a warehouse they are not assigned to');

-- ═══ PART R: refused ═══════════════════════════════════════════════════════
select is(
  pg_temp.shapes('authenticated', :u_mc, :orgC),
  'E/0/E/0/0/0/0/0/0',
  'R1: the manager of an organization whose Orders and Schedule modules are off does none of the nine writes');
select is(
  pg_temp.shapes('authenticated', :u_dis, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_exp, :orgA),
  'E/0/E/0/0/0/0/0/0 | E/0/E/0/0/0/0/0/0',
  'R2: a disabled account and an owner seat whose Act-as time has run out do none of the nine writes');
select is(
  pg_temp.shapes('authenticated', :u_mb, :orgA) || ' | ' || pg_temp.shapes('authenticated', :u_non, :orgA),
  'E/0/E/0/0/0/0/0/0 | E/0/E/0/0/0/0/0/0',
  'R3: a manager of another organization and a non-member do none of the nine writes on this one');
select is(
  pg_temp.shapes('anon', null, :orgA),
  'E/E/E/0/0/E/E/E/E',
  'R4: anon has no privilege to write any of the tables or the bucket');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, (select org::text || '/' || o_pend::text || '/n1.jpg' from fx where org = :orgA), :u_mgr))
  || '/' || pg_temp.sh_after(format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, (select org::text || '/' || o_pend::text || '/n2.jpg' from fx where org = :orgA), :u_mgr),
        'authenticated', :u_mgr, format($q$insert into public.order_request_attachments (organization_id, order_request_id, storage_path, kind, uploaded_by) values (%L, %L, %L, 'other', %L)$q$, :orgA, (select o_pend from fx where org = :orgA), (select org::text || '/' || o_pend::text || '/n2.jpg' from fx where org = :orgA), :u_mgr)),
  'E/E',
  'R5: a new file and a new row are refused for an order that is not out for delivery or completed (the statuses stay as they were)');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$delete from storage.objects where bucket_id = 'order-attachments' and name = %L$q$, (select p_pend from fx where org = :orgA)))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$update storage.objects set version = 'v2' where bucket_id = 'order-attachments' and name = %L$q$, (select p_pend from fx where org = :orgA))),
  '1/1',
  'R6: a stored file already in the bucket for an order in any status is removed and changed by an approver of its warehouse (only a new file asks the status)');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, 'not-a-uuid/' || (select o_del from fx where org = :orgA) || '/n3.jpg', :u_mgr))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, :orgA || '/not-a-uuid/n4.jpg', :u_mgr))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, :orgA || '/' || (select o_del from fx where org = :orgA) || '/sub/n5.jpg', :u_mgr))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, :orgA || '/n6.jpg', :u_mgr))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, :orgA || '/' || (select o_del from fx where org = :orgB) || '/n7.jpg', :u_mgr))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, :orgB || '/' || (select o_del from fx where org = :orgB) || '/n8.jpg', :u_mgr)),
  'E/E/E/E/E/E',
  'R7: a file name that is not {organization}/{order}/{file} (a first folder that is not a uuid, a second that is not, a deeper folder, no order folder, an order of another organization, the folder of another organization) is refused with the rule''s refusal, never an error');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, :orgA || '/' || (select o_wh2 from fx where org = :orgA) || '/n9.jpg', :u_mgr))
  || '/' || pg_temp.sh('authenticated', :u_sa2, format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, :orgA || '/' || (select o_wh2 from fx where org = :orgA) || '/n9.jpg', :u_sa2))
  || '/' || pg_temp.sh('authenticated', :u_sap, format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, :orgA || '/' || (select o_wh2 from fx where org = :orgA) || '/n9.jpg', :u_sap)),
  '1/1/E',
  'R8: a new file for an order of the second warehouse is stored by a manager and by staff assigned to that warehouse, and not by staff assigned to the first');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$delete from public.order_request_attachments where id = %L$q$, (select att from fx where org = :orgB)))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$delete from storage.objects where bucket_id = 'order-attachments' and name = %L$q$, (select p_att from fx where org = :orgB)))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$update public.schedule_events set title = 'x' where id = %L$q$, (select ev_n from fx where org = :orgB))),
  '0/0/0',
  'R9: a row, a stored file and an event of another organization are not reachable');
select is(
  pg_temp.sh('authenticated', :u_mgr, format($q$update public.schedule_events set warehouse_id = %L where id = %L$q$, (select wh from fx where org = :orgB), (select ev_w from fx where org = :orgA)))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$update public.schedule_events set bundle_id = %L where id = %L$q$, md5('e576-kit-' || :orgB::text)::uuid, (select ev_w from fx where org = :orgA)))
  || '/' || pg_temp.sh('authenticated', :u_ssc, format($q$update public.schedule_events set warehouse_id = %L where id = %L$q$, (select wh2 from fx where org = :orgA), (select ev_w from fx where org = :orgA)))
  || '/' || pg_temp.sh('authenticated', :u_mgr, format($q$update public.schedule_events set warehouse_id = %L where id = %L$q$, (select wh2 from fx where org = :orgA), (select ev_w from fx where org = :orgA))),
  'E/E/E/1',
  'R10: a changed event names a warehouse and a kit of its own organization and a warehouse the member may write in (a manager moves it to the other warehouse; staff assigned to one cannot)');

-- ═══ PART H: the helper ════════════════════════════════════════════════════
select is(
  pg_temp.val('authenticated', :u_mgr, format($q$select public.order_attachment_object_writable(%L, true)::text || '/' || public.order_attachment_object_writable(%L, false)::text || '/' || public.order_attachment_object_writable(%L, true)::text || '/' || public.order_attachment_object_writable(%L, false)::text$q$,
       (select org::text || '/' || o_del::text || '/h.jpg' from fx where org = :orgA),
       (select org::text || '/' || o_pend::text || '/h.jpg' from fx where org = :orgA),
       (select org::text || '/' || o_pend::text || '/h.jpg' from fx where org = :orgA),
       (select org::text || '/' || o_del::text || '/h.jpg' from fx where org = :orgB))),
  'true/true/false/false',
  'H1: the helper answers true for an order out for delivery, true for any status when only attachable is not asked, false for a new file on a pending order, false for another organization');
select is(
  pg_temp.val('authenticated', :u_mgr, $q$select coalesce(public.order_attachment_object_writable(null, true)::text, 'null') || '/' || public.order_attachment_object_writable('', true)::text || '/' || public.order_attachment_object_writable('a', false)::text || '/' || public.order_attachment_object_writable('x/y', false)::text || '/' || public.order_attachment_object_writable('E5760000-0000-4000-8000-00000000000A/E5760000-0000-4000-8000-0000000000FF/h.jpg', false)::text$q$),
  'false/false/false/false/false',
  'H2: a missing, empty or short name, and an order that does not exist, answer false (never an error)');
select is(
  pg_temp.val('authenticated', null, format($q$select public.order_attachment_object_writable(%L, true)::text$q$, (select org::text || '/' || o_del::text || '/h.jpg' from fx where org = :orgA)))
  || '/' || pg_temp.val('authenticated', :u_non, format($q$select public.order_attachment_object_writable(%L, true)::text$q$, (select org::text || '/' || o_del::text || '/h.jpg' from fx where org = :orgA)))
  || '/' || pg_temp.val('authenticated', :u_dis, format($q$select public.order_attachment_object_writable(%L, true)::text$q$, (select org::text || '/' || o_del::text || '/h.jpg' from fx where org = :orgA))),
  'false/false/false',
  'H3: with no end user, for a non-member and for a disabled account the helper answers false');

-- ═══ PART S: reads are unchanged ═══════════════════════════════════════════
select is(
  pg_temp.val('authenticated', :u_spl, format($q$select (select count(*) from public.order_request_attachments where organization_id = %L)::text || '/' || (select count(*) from public.schedule_events where organization_id = %L)::text$q$, :orgA, :orgA))
  || ' | ' || pg_temp.val('authenticated', :u_vwb, format($q$select (select count(*) from public.order_request_attachments where organization_id = %L)::text || '/' || (select count(*) from public.schedule_events where organization_id = %L)::text$q$, :orgA, :orgA))
  || ' | ' || pg_temp.val('authenticated', :u_mb, format($q$select (select count(*) from public.order_request_attachments where organization_id = %L)::text$q$, :orgA)),
  '2/2 | 2/2 | 0',
  'S1: members read the rows and events of their organization whatever they hold (a viewer too); nobody reads another organization''s');
select is(
  pg_temp.val('authenticated', :u_spl, format($q$select count(*)::text from storage.objects where bucket_id = 'order-attachments' and name like %L$q$, :orgA || '/%'))
  || '/' || pg_temp.val('authenticated', :u_mc, format($q$select count(*)::text from storage.objects where bucket_id = 'order-attachments' and name like %L$q$, :orgC || '/%')),
  '2/4',
  'S2: a member reads the stored files a row names (staff without orders:approve do not see the files no row names), an approver reads every file of the organization, and with the modules off the organization still reads what it filed');

-- ═══ PART T: the rules as deparsed ═════════════════════════════════════════
select is(
  (select string_agg(c.relname || ':' || pol.polname || ':' || pol.polcmd::text || ':'
                     || (select string_agg(case x when 0 then 'public' else x::regrole::text end, ',' order by 1) from unnest(pol.polroles) x),
                     ' ' order by c.relname, pol.polname collate "C")
     from pg_policy pol join pg_class c on c.oid = pol.polrelid
    where pol.polname not in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and ((c.relname in ('order_request_attachments', 'schedule_events') and c.relnamespace = 'public'::regnamespace)
       or (c.relname = 'objects' and c.relnamespace = 'storage'::regnamespace and pol.polname like 'order-attachments %'))),
  'objects:order-attachments manager delete:d:authenticated objects:order-attachments manager update:w:authenticated '
  'objects:order-attachments manager write:a:authenticated objects:order-attachments read:r:authenticated '
  'order_request_attachments:order_request_attachments manager delete:d:authenticated '
  'order_request_attachments:order_request_attachments manager insert:a:authenticated '
  'order_request_attachments:order_request_attachments read:r:authenticated '
  'schedule_events:schedule_events_delete:d:authenticated schedule_events:schedule_events_insert:a:authenticated '
  'schedule_events:schedule_events_select:r:authenticated schedule_events:schedule_events_update:w:authenticated',
  'T1: the two tables and the bucket hold exactly these eleven rules (the same names as before: nothing added, nothing dropped)');
select is(
  md5(pg_temp.pols('public.order_request_attachments')) || '/' || md5(pg_temp.pols('public.schedule_events')) || '/'
  || md5(pg_temp.pols('storage.objects')),
  '797f319c79f826d1fccfd479e9182b5f/15605317fc915fd2ccc0162c0ecdb026/6c1dc4ab87adf838f56665cc72b2d2cb',
  'T2: each table''s rules and the bucket''s order-attachments rules, deparsed, are the pinned text (the migration restates each whole; the bucket''s come last in the file and cannot be checked by it)');
select is(
  pg_temp.pols('storage.objects'),
  E'order-attachments manager delete|d|true|authenticated|((bucket_id = ''order-attachments''::text) AND order_attachment_object_writable(name, false) AND order_attachment_object_readable(name, COALESCE(owner_id, (owner)::text)))|-\n'
  'order-attachments manager update|w|true|authenticated|((bucket_id = ''order-attachments''::text) AND order_attachment_object_writable(name, false) AND order_attachment_object_readable(name, COALESCE(owner_id, (owner)::text)))|((bucket_id = ''order-attachments''::text) AND order_attachment_object_writable(name, false) AND order_attachment_object_readable(name, COALESCE(owner_id, (owner)::text)))\n'
  'order-attachments manager write|a|true|authenticated|-|((bucket_id = ''order-attachments''::text) AND order_attachment_object_writable(name, true))\n'
  'order-attachments read|r|true|authenticated|((bucket_id = ''order-attachments''::text) AND is_org_member(((storage.foldername(name))[1])::uuid) AND order_attachment_object_readable(name, COALESCE(owner_id, (owner)::text)))|-',
  'T3: the bucket''s write, update and delete rules ask the helper (a new file with the status, the others without) and the read rule is as it was');
select is(
  (select count(*)::text from pg_policy pol
    where pol.polrelid in ('public.order_request_attachments'::regclass, 'public.schedule_events'::regclass, 'storage.objects'::regclass)
      and obj_description(pol.oid, 'pg_policy') like 'S11-F:%'),
  '7',
  'T4: seven policy comments carry the S11-F marker');
select is(
  (select md5(prosrc) || '/' || prosecdef::text || '/' || provolatile::text || '/' || coalesce(proconfig::text, '-') || '/' || pg_get_userbyid(proowner) || '/' || array_to_string(proacl, ',')
     from pg_proc where oid = 'public.order_attachment_object_writable(text,boolean)'::regprocedure),
  'fd16d7baab3d0746a9890440001ffa38/true/s/{"search_path=\"\""}/postgres/postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres',
  'T5: the helper is SECURITY DEFINER, STABLE, search_path empty, owned by postgres, executable by authenticated and service_role and not by anon or public');
select is(
  (select string_agg(r2.role || '.' || c.t || '='
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'select') then 't' else 'f' end
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'insert') then 't' else 'f' end
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'update') then 't' else 'f' end
                     || case when has_table_privilege(r2.role, 'public.' || c.t, 'delete') then 't' else 'f' end, ' '
                     order by c.t collate "C", r2.role collate "C")
     from (values ('anon'), ('authenticated'), ('service_role')) r2(role),
          (values ('order_request_attachments'), ('schedule_events')) c(t)),
  'anon.order_request_attachments=ffff authenticated.order_request_attachments=ttft service_role.order_request_attachments=tttt '
  'anon.schedule_events=tfff authenticated.schedule_events=tfft service_role.schedule_events=tttt',
  'T6: the table privileges are as they were (the migration changes none)');
select is(
  (select string_agg(c.relname || '=' || coalesce((select string_agg(t.tgname || ':' || t.tgenabled::text, ',' order by t.tgname collate "C")
                                                    from pg_trigger t where t.tgrelid = c.oid and not t.tgisinternal), '-'),
                     ' ' order by c.relname)
     from pg_class c where c.relname in ('order_request_attachments', 'schedule_events') and c.relnamespace = 'public'::regnamespace),
  'order_request_attachments=- schedule_events=schedule_events_enforce_writer:O,schedule_events_touch_updated_at:O,trg_zz_record_schedule_event_added:O,trg_zz_record_schedule_event_changed:O,trg_zz_record_schedule_event_removed:O,zzz_deleted_users_ins:O,zzz_deleted_users_upd:O',
  'T7: the triggers of the two tables are as they were');
select is(
  (select string_agg(d.permission || '=' || d.roles, ' ' order by d.permission collate "C")
     from (select permission, string_agg(role, ',' order by role collate "C") as roles
             from public.role_default_permissions where permission in ('orders:approve', 'schedule:manage') group by permission) d)
  || ' | ' || (select string_agg(m.organization_id::text || ':' || m.module_id || '=' || m.enabled::text, ' ' order by m.organization_id, m.module_id)
                 from public.organization_modules m where m.organization_id = :orgC and m.module_id in ('orders', 'schedule')),
  'orders:approve=admin,manager schedule:manage=admin,manager | e5760000-0000-4000-8000-00000000000c:orders=false e5760000-0000-4000-8000-00000000000c:schedule=false',
  'T8: admin and manager hold orders:approve and schedule:manage by default (the owner holds every permission by role); the fixture''s fourth organization has both modules off');

-- ═══ PART P: the preflight, replayed ═══════════════════════════════════════
select is(
  pg_temp.mig_count('$pre_s11f$')::text || '/' || pg_temp.mig_count('$lock_s11f$')::text || '/' || pg_temp.mig_count('$post_s11f$')::text,
  '2/1/1',
  'P0: the CLI recorded the migration''s two preflight blocks, lock prelude and post-check (this file runs that text)');
select is(
  pg_temp.try_block('$pre_s11f$', null),
  '55000:s11f_preflight:objects(policies) drifted, order_request_attachments(policies) drifted, public.order_attachment_object_writable exists, schedule_events(policies) drifted',
  'P1: run again after the migration, the preflight stops before changing anything (55000): the rules are no longer the ones it replaces and the function is there');
select is(
  pg_temp.try_block('$pre_s11f$', pg_temp.pre_state()),
  'ok',
  'P2: on the rules before the migration the preflight passes (both blocks)');
select is(
  pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;
drop policy "order_request_attachments read" on public.order_request_attachments;
create policy "order_request_attachments read" on public.order_request_attachments for select to authenticated using (true)$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;
create policy zz_probe on public.schedule_events for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;
drop policy schedule_events_insert on public.schedule_events$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;
alter policy schedule_events_delete on public.schedule_events using (public.has_org_role(organization_id, 'manager'))$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;
create policy "order-attachments zz_probe" on storage.objects for select to authenticated using (false)$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;
alter policy "order-attachments read" on storage.objects using (bucket_id = 'order-attachments')$x$),
  '55000:s11f_preflight:order_request_attachments(policies) drifted / '
  '55000:s11f_preflight:schedule_events(policies) drifted / '
  '55000:s11f_preflight:schedule_events(policies) drifted / '
  '55000:s11f_preflight:schedule_events(policies) drifted / '
  '55000:s11f_preflight:objects(policies) drifted / '
  '55000:s11f_preflight:objects(policies) drifted',
  'P3: a changed read rule, an extra rule, a missing rule or a changed write expression on a table or on the bucket stops the preflight and names it');
select is(
  pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;
create or replace function public.user_can_access_warehouse(p_user_id uuid, p_warehouse_id uuid, p_op text default 'read') returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;
create or replace function public.has_permission(org_id uuid, perm text) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;alter function public.module_enabled(uuid, text) security invoker$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;alter function public.rls_orgs_with_permission(text) set search_path = public$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;alter function public.order_attachment_object_readable(text, text) set search_path = ''$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;
create or replace function public.bundle_in_org(p_bundle_id uuid, p_org_id uuid) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$x$),
  '55000:s11f_preflight:public.user_can_access_warehouse(uuid,uuid,text) drifted / '
  '55000:s11f_preflight:public.has_permission(uuid,text) drifted / '
  '55000:s11f_preflight:public.module_enabled(uuid,text) drifted / '
  '55000:s11f_preflight:public.rls_orgs_with_permission(text) drifted / '
  '55000:s11f_preflight:public.order_attachment_object_readable(text,text) drifted / '
  '55000:s11f_preflight:public.bundle_in_org(uuid,uuid) drifted',
  'P4: a changed body, security mode or search_path on a helper the rules call stops the preflight');
select is(
  pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'manager' and permission = 'orders:approve'$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;delete from public.role_default_permissions where role = 'admin' and permission = 'schedule:manage'$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('staff', 'orders:approve')$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;insert into public.role_default_permissions (role, permission) values ('owner', 'schedule:manage')$x$),
  '55000:s11f_preflight:role_default_permissions drifted / 55000:s11f_preflight:role_default_permissions drifted / '
  '55000:s11f_preflight:role_default_permissions drifted / 55000:s11f_preflight:role_default_permissions drifted',
  'P5: the preflight stops unless admin and manager hold orders:approve and schedule:manage by default and no other role does (the guard against leaving a default role without them)');
select is(
  pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;alter table public.order_request_attachments force row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;alter table public.schedule_events disable row level security$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;alter table public.order_requests disable row level security$x$),
  '55000:s11f_preflight:public.order_request_attachments(rls) drifted / 55000:s11f_preflight:public.schedule_events(rls) drifted / 55000:s11f_preflight:public.order_requests(rls) drifted',
  'P6: forced or disabled row level security stops the preflight');
select is(
  pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;create trigger zz_probe before insert on public.order_request_attachments for each row execute function public.tg_set_updated_at()$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;alter table public.schedule_events disable trigger schedule_events_touch_updated_at$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;revoke delete on public.order_request_attachments from authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;grant insert on public.order_request_attachments to anon$x$),
  '55000:s11f_preflight:triggers drifted / 55000:s11f_preflight:triggers drifted / 55000:s11f_preflight:privileges drifted / 55000:s11f_preflight:privileges drifted',
  'P7: an extra or a disabled trigger, and table privileges other than the ones this migration expects, stop the preflight');
select is(
  pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;revoke execute on function public.rls_orgs_with_module(text) from public, authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;revoke execute on function public.order_signature_photo_reader(uuid) from public, authenticated$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;comment on table public.schedule_events is 'unrelated change'$x$)
  || ' / ' || pg_temp.try_block('$pre_s11f$', pg_temp.pre_state() || $x$;create function public.order_attachment_object_writable(text) returns boolean language sql as $f$ select true $f$$x$),
  '55000:s11f_preflight:public.rls_orgs_with_module(text) drifted / 55000:s11f_preflight:public.order_signature_photo_reader(uuid) drifted / ok / '
  '55000:s11f_preflight:public.order_attachment_object_writable exists',
  'P8: a helper the signed-in role may not execute stops the preflight (the rules run as the writer), a function of the new name stops it, and a change the rules do not depend on does not');

-- ═══ PART A: the lock prelude and the post-check ═══════════════════════════
select is(
  (select v from repin_no_locks) || ' / '
  || pg_temp.locks_after(pg_temp.mig('$lock_s11f$'), array['public', 'auth', 'storage', 'realtime']),
  'none / ' || (
    select string_agg(n.nspname || '.' || c.relname || '=AccessExclusiveLock', ', ' order by n.nspname, c.relname)
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where c.relkind in ('r', 'p')
       and c.oid in (select to_regclass(x) from (
             select jsonb_array_elements_text(current_setting('supautils.policy_grants')::jsonb -> current_user::text) as x
             union select 'public.order_request_attachments' union select 'public.schedule_events'
             union select 'storage.objects') l)),
  'A1: the lock prelude takes ACCESS EXCLUSIVE on the two tables, storage.objects and every existing table supautils.policy_grants lists for the role, and nothing before it');
select is(
  pg_temp.try_block('$post_s11f$', null),
  'ok',
  'A2: the post-check passes on the state the migration leaves');
select is(
  pg_temp.try_block('$post_s11f$', pg_temp.pre_state())
  || ' / ' || pg_temp.try_block('$post_s11f$', $$revoke delete on public.schedule_events from authenticated$$)
  || ' / ' || pg_temp.try_block('$post_s11f$', $$comment on policy schedule_events_delete on public.schedule_events is null$$)
  || ' / ' || pg_temp.try_block('$post_s11f$', $y$create or replace function public.warehouse_in_org(p_warehouse_id uuid, p_org_id uuid) returns boolean language sql stable security definer set search_path = public as $f$ select true $f$$y$)
  || ' / ' || pg_temp.try_block('$post_s11f$', $$alter table public.schedule_events disable trigger schedule_events_touch_updated_at$$)
  || ' / ' || pg_temp.try_block('$post_s11f$', $$alter table public.order_request_attachments force row level security$$)
  || ' / ' || pg_temp.try_block('$post_s11f$', $y$create or replace function public.order_attachment_object_writable(p_name text, p_attachable_only boolean) returns boolean language sql stable security definer set search_path = '' as $f$ select true $f$$y$)
  || ' / ' || pg_temp.try_block('$post_s11f$', $$grant execute on function public.order_attachment_object_writable(text, boolean) to anon$$),
  '55000:s11f_postcheck:order_request_attachments(policies) drifted, public.order_attachment_object_writable(text,boolean) missing, schedule_events(policies) drifted / 55000:s11f_postcheck:privileges drifted / 55000:s11f_postcheck:comments drifted / 55000:s11f_postcheck:public.warehouse_in_org(uuid,uuid) drifted / 55000:s11f_postcheck:triggers drifted / 55000:s11f_postcheck:public.order_request_attachments(rls) drifted / 55000:s11f_postcheck:public.order_attachment_object_writable(text,boolean) drifted / 55000:s11f_postcheck:public.order_attachment_object_writable(text,boolean) drifted',
  'A3: the post-check stops the file when a rule, a comment, a helper, the new function, a trigger, row level security or a privilege is not as the migration intends');

-- ═══ PART X: mutation controls ═════════════════════════════════════════════
-- Each mutant is built in an undone block on the state after the migration:
-- one term of one rule is cut out of the deparsed text, and the attempt the
-- term refuses is made again.
select is(
  pg_temp.mutated_after(format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, (select org::text || '/' || o_del::text || '/m1.jpg' from fx where org = :orgA), :u_mrv),
    'public.order_request_attachments', 'order_request_attachments manager insert', '(organization_id IN ( SELECT rls_orgs_with_permission(''orders:approve''::text) AS rls_orgs_with_permission)) AND ', '', 'authenticated', :u_mrv,
    format($q$insert into public.order_request_attachments (organization_id, order_request_id, storage_path, kind, uploaded_by) values (%L, %L, %L, 'other', %L)$q$, :orgA, (select o_del from fx where org = :orgA), (select org::text || '/' || o_del::text || '/m1.jpg' from fx where org = :orgA), :u_mrv)),
  '1',
  'X1: a mutant row insert rule without the permission term lets a manager whose orders:approve is revoked file a row (G1)');
select is(
  pg_temp.mutated_after(format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, (select org::text || '/' || o_del::text || '/m2.jpg' from fx where org = :orgC), :u_mc),
    'public.order_request_attachments', 'order_request_attachments manager insert', ' AND (organization_id IN ( SELECT rls_orgs_with_module(''orders''::text) AS rls_orgs_with_module))', '', 'authenticated', :u_mc,
    format($q$insert into public.order_request_attachments (organization_id, order_request_id, storage_path, kind, uploaded_by) values (%L, %L, %L, 'other', %L)$q$, :orgC, (select o_del from fx where org = :orgC), (select org::text || '/' || o_del::text || '/m2.jpg' from fx where org = :orgC), :u_mc)),
  '1',
  'X2: a mutant row insert rule without the module term lets a manager file a row while Orders is off (R1)');
select is(
  pg_temp.mutated_after(format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, (select org::text || '/' || o_del::text || '/m3.jpg' from fx where org = :orgA), :u_sa2),
    'public.order_request_attachments', 'order_request_attachments manager insert', ' AND user_can_access_warehouse(( SELECT auth.uid() AS uid), o.warehouse_id, ''write''::text)', '', 'authenticated', :u_sa2,
    format($q$insert into public.order_request_attachments (organization_id, order_request_id, storage_path, kind, uploaded_by) values (%L, %L, %L, 'other', %L)$q$, :orgA, (select o_del from fx where org = :orgA), (select org::text || '/' || o_del::text || '/m3.jpg' from fx where org = :orgA), :u_sa2)),
  '1',
  'X3: a mutant row insert rule without the warehouse write term lets staff assigned to another warehouse file a row (G4)');
select is(
  pg_temp.mutated_after(format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, (select org::text || '/' || o_pend::text || '/m4.jpg' from fx where org = :orgA), :u_mgr),
    'public.order_request_attachments', 'order_request_attachments manager insert', ' AND (o.status = ANY (ARRAY[''staged_for_pickup''::text, ''staged_for_delivery''::text, ''in_transit''::text, ''signature_requested''::text, ''completed''::text]))', '', 'authenticated', :u_mgr,
    format($q$insert into public.order_request_attachments (organization_id, order_request_id, storage_path, kind, uploaded_by) values (%L, %L, %L, 'other', %L)$q$, :orgA, (select o_pend from fx where org = :orgA), (select org::text || '/' || o_pend::text || '/m4.jpg' from fx where org = :orgA), :u_mgr)),
  '1',
  'X4: a mutant row insert rule without the status term lets a manager file a row on a pending order (R5: the former term is kept)');
select is(
  pg_temp.mutated('public.order_request_attachments', 'order_request_attachments manager delete', '(organization_id IN ( SELECT rls_orgs_with_permission(''orders:approve''::text) AS rls_orgs_with_permission)) AND ', '', 'authenticated', :u_mrv,
    format($q$delete from public.order_request_attachments where id = %L$q$, (select att from fx where org = :orgA))),
  '1',
  'X5: a mutant row delete rule without the permission term lets a manager whose orders:approve is revoked remove a row (G1)');
select is(
  pg_temp.mutated('public.order_request_attachments', 'order_request_attachments manager delete', ' AND (organization_id IN ( SELECT rls_orgs_with_module(''orders''::text) AS rls_orgs_with_module))', '', 'authenticated', :u_mc,
    format($q$delete from public.order_request_attachments where id = %L$q$, (select att from fx where org = :orgC))),
  '1',
  'X6: a mutant row delete rule without the module term lets a manager remove a row while Orders is off (R1)');
select is(
  pg_temp.mutated('public.order_request_attachments', 'order_request_attachments manager delete', ' AND user_can_access_warehouse(( SELECT auth.uid() AS uid), o.warehouse_id, ''write''::text)', '', 'authenticated', :u_sa2,
    format($q$delete from public.order_request_attachments where id = %L$q$, (select att from fx where org = :orgA))),
  '1',
  'X7: a mutant row delete rule without the warehouse write term lets staff assigned to another warehouse remove a row (G4)');
select is(
  pg_temp.mutated('storage.objects', 'order-attachments manager write', 'order_attachment_object_writable(name, true)', 'true', 'authenticated', :u_spl,
    format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, (select org::text || '/' || o_del::text || '/m8.jpg' from fx where org = :orgA), :u_spl)),
  '1',
  'X8: a mutant bucket write rule without the helper lets staff without orders:approve store a file (G2)');
select is(
  pg_temp.mutated('storage.objects', 'order-attachments manager write', 'order_attachment_object_writable(name, true)', 'order_attachment_object_writable(name, false)', 'authenticated', :u_mgr,
    format($q$insert into storage.objects (bucket_id, name, owner_id) values ('order-attachments', %L, %L)$q$, (select org::text || '/' || o_pend::text || '/m9.jpg' from fx where org = :orgA), :u_mgr)),
  '1',
  'X9: a mutant bucket write rule that does not ask the status lets a manager store a new file for a pending order (R5)');
select is(
  pg_temp.mutated('storage.objects', 'order-attachments manager update', 'order_attachment_object_writable(name, false)', 'true', 'authenticated', :u_spl,
    format($q$update storage.objects set version = 'v2' where bucket_id = 'order-attachments' and name = %L$q$, (select p_att from fx where org = :orgA))),
  '1',
  'X10: a mutant bucket update rule without the helper lets staff without orders:approve change a stored file (G2)');
select is(
  pg_temp.mutated('storage.objects', 'order-attachments manager delete', 'order_attachment_object_writable(name, false)', 'true', 'authenticated', :u_spl,
    format($q$delete from storage.objects where bucket_id = 'order-attachments' and name = %L$q$, (select p_att from fx where org = :orgA))),
  '1',
  'X11: a mutant bucket delete rule without the helper lets staff without orders:approve remove a stored file (G2)');
select is(
  pg_temp.mutated('public.schedule_events', 'schedule_events_update', ' AND ( SELECT has_permission(schedule_events.organization_id, ''schedule:manage''::text) AS has_permission)', '', 'authenticated', :u_spl,
    format($q$update public.schedule_events set title = 'x' where id = %L$q$, (select ev_n from fx where org = :orgA))),
  '1',
  'X12: a mutant event update rule without the permission term lets staff without schedule:manage change an event (G2)');
select is(
  pg_temp.mutated('public.schedule_events', 'schedule_events_update', ' AND ( SELECT module_enabled(schedule_events.organization_id, ''schedule''::text) AS module_enabled)', '', 'authenticated', :u_mc,
    format($q$update public.schedule_events set title = 'x' where id = %L$q$, (select ev_n from fx where org = :orgC))),
  '1',
  'X13: a mutant event update rule without the module term lets a manager change an event while Schedule is off (R1)');
select is(
  pg_temp.mutated('public.schedule_events', 'schedule_events_update', '((warehouse_id IS NULL) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), warehouse_id, ''write''::text))', 'true', 'authenticated', :u_vwb,
    format($q$update public.schedule_events set title = 'x' where id = %L$q$, (select ev_w from fx where org = :orgA))),
  '1',
  'X14: a mutant event update rule without the warehouse write term lets a viewer granted schedule:manage change an event of a warehouse (G3)');
select is(
  pg_temp.mutated('public.schedule_events', 'schedule_events_delete', ' AND ( SELECT has_permission(schedule_events.organization_id, ''schedule:manage''::text) AS has_permission)', '', 'authenticated', :u_spl,
    format($q$delete from public.schedule_events where id = %L$q$, (select ev_n from fx where org = :orgA))),
  '1',
  'X15: a mutant event delete rule without the permission term lets staff without schedule:manage remove an event (G2)');
select is(
  pg_temp.mutated('public.schedule_events', 'schedule_events_delete', ' AND ( SELECT module_enabled(schedule_events.organization_id, ''schedule''::text) AS module_enabled)', '', 'authenticated', :u_mc,
    format($q$delete from public.schedule_events where id = %L$q$, (select ev_n from fx where org = :orgC))),
  '1',
  'X16: a mutant event delete rule without the module term lets a manager remove an event while Schedule is off (R1)');
select is(
  pg_temp.mutated('public.schedule_events', 'schedule_events_delete', '((warehouse_id IS NULL) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), warehouse_id, ''write''::text))', 'true', 'authenticated', :u_vwb,
    format($q$delete from public.schedule_events where id = %L$q$, (select ev_w from fx where org = :orgA))),
  '1',
  'X17: a mutant event delete rule without the warehouse write term lets a viewer granted schedule:manage remove an event of a warehouse (G3)');
select is(
  pg_temp.mutated('public.schedule_events', 'schedule_events_update', 'zz_no_such_text_zz', 'true', 'authenticated', :u_ssc,
    format($q$update public.schedule_events set warehouse_id = %L where id = %L$q$, (select wh2 from fx where org = :orgA), (select ev_w from fx where org = :orgA))),
  'NOCHANGE',
  'X18: control for the mutation harness: a replacement text that the rule does not hold changes nothing and is reported, so a mutant that matched nothing cannot pass for a kill');
select is(
  pg_temp.mutated('public.schedule_events', 'schedule_events_update', ' AND ((warehouse_id IS NULL) OR user_can_access_warehouse(( SELECT auth.uid() AS uid), warehouse_id, ''write''::text))', '', 'authenticated', :u_vwb,
    format($q$update public.schedule_events set warehouse_id = %L where id = %L$q$, (select wh2 from fx where org = :orgA), (select ev_w from fx where org = :orgA))),
  '1',
  'X19: a mutant event update rule without the warehouse write term lets a viewer granted schedule:manage and assigned to both warehouses move an event (R10)');

-- ═══ PART Z ═════════════════════════════════════════════════════════════════
select is(
  (select count(*)::text from public.order_request_attachments where organization_id in (select org from fx))
  || '/' || (select count(*)::text from public.schedule_events where organization_id in (select org from fx))
  || '/' || (select count(*)::text from public.schedule_events where title in ('changed', 'x', 'new'))
  || '/' || (select count(*)::text from storage.objects where bucket_id = 'order-attachments' and name like 'e5760000-%'),
  '8/8/0/16',
  'Z1: the undone attempts changed no row');

select * from finish();
rollback;
