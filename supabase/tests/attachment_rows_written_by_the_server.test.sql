-- supabase/tests/attachment_rows_written_by_the_server.test.sql
-- Proves what the web service relies on when it writes a row of
-- public.po_attachments or public.order_request_attachments with the
-- service-role client (PoAttachmentsService.add, OrderAttachmentsService.add):
--
--   S1-S3  the tables hold no trigger of their own besides the foreign-key
--          ones, so nothing reads the caller's identity, claim or role when the
--          row is written, and the service role holds INSERT;
--   S4-S5  the columns the service does not pass are the table's own defaults
--          (id, created_at, kind) and uploaded_by has none, so the service
--          passes it;
--   S6-S9  a row written as the service role is stored as given: the
--          organization, the parent, the path, the sniffed type, the size, the
--          kind and the uploader;
--   S10-S12 the table's checks still run for the service role: a path that
--          climbs, and a second row for one stored order file, are refused;
--   Q1-Q9  the two database functions the service asks again right before the
--          write (has_permission, user_can_access_warehouse) answer for the
--          caller: a manager holds the purchase order and order permissions,
--          a viewer does not, a disabled account and an ended act-as seat are
--          refused, staff hold the warehouse only when assigned.
--
-- Fixtures as the test superuser; every API-role attempt runs through
-- pg_temp.as_role, which switches role and claims inside a subtransaction that
-- is always undone. Namespace e1550000. Run via `supabase test db`.

begin;
select plan(21);

\set orgA  '\'e1550000-0000-4000-8000-00000000000a\''
\set u_mgr '\'e1550000-0000-4000-8000-0000000000a1\''
\set u_viw '\'e1550000-0000-4000-8000-0000000000a2\''
\set u_dis '\'e1550000-0000-4000-8000-0000000000a3\''
\set u_exp '\'e1550000-0000-4000-8000-0000000000a4\''
\set u_sas '\'e1550000-0000-4000-8000-0000000000a5\''
\set u_sno '\'e1550000-0000-4000-8000-0000000000a6\''
\set wh    '\'e1550000-0000-4000-8000-0000000000c1\''
\set po    '\'e1550000-0000-4000-8000-0000000000d1\''
\set ord   '\'e1550000-0000-4000-8000-0000000000d2\''

insert into auth.users (id, email, raw_user_meta_data)
select u, 'u' || i || '@s155.invalid', '{}'::jsonb
  from unnest(array[:u_mgr, :u_viw, :u_dis, :u_exp, :u_sas, :u_sno]::uuid[]) with ordinality as t(u, i);
insert into public.organizations (id, name, slug) values (:orgA, 'S155 Org A', 's155-org-a');
update public.organizations set mfa_policy = 'optional' where id = :orgA;
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :u_mgr, 'manager', now()), (:orgA, :u_viw, 'viewer', now()), (:orgA, :u_dis, 'manager', now()),
  (:orgA, :u_sas, 'staff', now()), (:orgA, :u_sno, 'staff', now());
insert into public.organization_members (organization_id, user_id, role, accepted_at, impersonation_expires_at) values
  (:orgA, :u_exp, 'owner', now() - interval '2 hours', now() - interval '1 hour');
update public.user_profiles set disabled_at = now() where id = :u_dis;
insert into public.warehouses (id, organization_id, name, code) values (:wh, :orgA, 'S155 Depot', 'S155A');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id) values (:orgA, :u_sas, :wh);
insert into public.purchase_orders (id, organization_id, po_number) values (:po, :orgA, 'PO-S155-A');
insert into public.order_requests (id, organization_id, warehouse_id, source, status, requester_user_id, fulfillment_type)
  values (:ord, :orgA, :wh, 'internal', 'completed', :u_mgr, 'pickup');

create function pg_temp.as_role(p_as text, p_sub uuid, p_sql text) returns text language plpgsql as $$
declare v_state text; v_msg text; v_out text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub', p_sub, 'role', p_as, 'aal', 'aal1')::text, true);
    perform set_config('role', p_as, true);
    execute p_sql into v_out;
    raise exception using errcode = 'XS155', message = 'undo:' || coalesce(v_out, '');
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  end;
  if v_state = 'XS155' then return substr(v_msg, 6); end if;
  return 'ERR:' || v_state;
end $$;

-- S1-S3: no trigger of the tables' own; the service role may insert.
select is(
  (select count(*) from pg_trigger t where t.tgrelid = 'public.po_attachments'::regclass and not t.tgisinternal),
  0::bigint, 'S1: po_attachments holds no trigger of its own');
select is(
  (select count(*) from pg_trigger t where t.tgrelid = 'public.order_request_attachments'::regclass and not t.tgisinternal),
  0::bigint, 'S2: order_request_attachments holds no trigger of its own');
select ok(
  has_table_privilege('service_role', 'public.po_attachments', 'INSERT')
  and has_table_privilege('service_role', 'public.order_request_attachments', 'INSERT'),
  'S3: the service role holds INSERT on both tables');

-- S4-S5: the defaults.
select is(
  (select string_agg(column_name || '=' || coalesce(column_default, '-'), ',' order by column_name)
     from information_schema.columns
    where table_schema = 'public' and table_name = 'po_attachments'
      and column_name in ('id', 'created_at', 'uploaded_by')),
  'created_at=now(),id=gen_random_uuid(),uploaded_by=-',
  'S4: po_attachments defaults are id and created_at only; uploaded_by has none');
select is(
  (select string_agg(column_name || '=' || coalesce(column_default, '-'), ',' order by column_name)
     from information_schema.columns
    where table_schema = 'public' and table_name = 'order_request_attachments'
      and column_name in ('id', 'created_at', 'kind', 'uploaded_by')),
  'created_at=now(),id=gen_random_uuid(),kind=''other''::text,uploaded_by=-',
  'S5: order_request_attachments defaults are id, created_at and kind only; uploaded_by has none');

-- S6-S9: a row written as the service role is stored as given.
select is(
  pg_temp.as_role('service_role', null, format($q$
    with r as (
      insert into public.po_attachments
        (organization_id, purchase_order_id, storage_path, file_name, content_type, size_bytes, uploaded_by)
      values (%L, %L, %L, 'slip.pdf', 'application/pdf', 1234, %L)
      returning organization_id, purchase_order_id, storage_path, file_name, content_type, size_bytes, uploaded_by,
                id is not null as has_id, created_at is not null as has_ts)
    select r::text from r$q$, :orgA, :po, 'e1550000-0000-4000-8000-00000000000a/e1550000-0000-4000-8000-0000000000d1/a1.pdf', :u_mgr)),
  '(e1550000-0000-4000-8000-00000000000a,e1550000-0000-4000-8000-0000000000d1,e1550000-0000-4000-8000-00000000000a/e1550000-0000-4000-8000-0000000000d1/a1.pdf,slip.pdf,application/pdf,1234,e1550000-0000-4000-8000-0000000000a1,t,t)',
  'S6: a po_attachments row written as the service role is stored as given, with its own id and time');
select is(
  pg_temp.as_role('service_role', null, format($q$
    with r as (
      insert into public.order_request_attachments
        (organization_id, order_request_id, storage_path, file_name, content_type, size_bytes, kind, uploaded_by)
      values (%L, %L, %L, 'proof.jpg', 'image/jpeg', 10, 'signature', %L)
      returning organization_id, order_request_id, storage_path, file_name, content_type, size_bytes, kind, uploaded_by,
                id is not null as has_id, created_at is not null as has_ts)
    select r::text from r$q$, :orgA, :ord, 'e1550000-0000-4000-8000-00000000000a/e1550000-0000-4000-8000-0000000000d2/a1.jpg', :u_mgr)),
  '(e1550000-0000-4000-8000-00000000000a,e1550000-0000-4000-8000-0000000000d2,e1550000-0000-4000-8000-00000000000a/e1550000-0000-4000-8000-0000000000d2/a1.jpg,proof.jpg,image/jpeg,10,signature,e1550000-0000-4000-8000-0000000000a1,t,t)',
  'S7: an order_request_attachments row written as the service role is stored as given');
select is(
  pg_temp.as_role('service_role', null, format($q$
    with r as (
      insert into public.order_request_attachments (organization_id, order_request_id, storage_path, uploaded_by)
      values (%L, %L, %L, %L) returning kind)
    select kind from r$q$, :orgA, :ord, 'e1550000-0000-4000-8000-00000000000a/e1550000-0000-4000-8000-0000000000d2/k1.jpg', :u_mgr)),
  'other', 'S8: a kind that is not passed is the default, other');
select is(
  pg_temp.as_role('service_role', null, format($q$
    with r as (
      insert into public.po_attachments (organization_id, purchase_order_id, storage_path)
      values (%L, %L, %L) returning uploaded_by)
    select coalesce(uploaded_by::text, 'null') from r$q$, :orgA, :po, 'e1550000-0000-4000-8000-00000000000a/e1550000-0000-4000-8000-0000000000d1/n1.pdf')),
  'null', 'S9: an uploader that is not passed stays empty, so the service passes the caller');

-- S10-S12: the tables' own checks still run for the service role.
select is(
  pg_temp.as_role('service_role', null, format($q$
    insert into public.po_attachments (organization_id, purchase_order_id, storage_path)
    values (%L, %L, %L) returning id::text$q$, :orgA, :po, 'e1550000-0000-4000-8000-00000000000a/../x/a.pdf')),
  'ERR:23514', 'S10: a path that climbs is refused by the po_attachments check');
select is(
  pg_temp.as_role('service_role', null, format($q$
    insert into public.order_request_attachments (organization_id, order_request_id, storage_path)
    values (%L, %L, %L) returning id::text$q$, :orgA, :ord, 'e1550000-0000-4000-8000-00000000000a/../x/a.jpg')),
  'ERR:23514', 'S11: a path that climbs is refused by the order_request_attachments check');
insert into public.order_request_attachments (organization_id, order_request_id, storage_path, uploaded_by)
  values (:orgA, :ord, 'e1550000-0000-4000-8000-00000000000a/e1550000-0000-4000-8000-0000000000d2/dup.jpg', :u_mgr);
select is(
  pg_temp.as_role('service_role', null, format($q$
    insert into public.order_request_attachments (organization_id, order_request_id, storage_path)
    values (%L, %L, %L) returning id::text$q$, :orgA, :ord, 'e1550000-0000-4000-8000-00000000000a/e1550000-0000-4000-8000-0000000000d2/dup.jpg')),
  'ERR:23505', 'S12: a second row for one stored order file is refused by the unique path index');

-- Q1-Q9: the two functions the service asks again, as the caller.
select is(pg_temp.as_role('authenticated', :u_mgr, $$ select public.has_permission('e1550000-0000-4000-8000-00000000000a', 'purchase_orders:manage')::text $$),
  'true', 'Q1: a manager holds purchase_orders:manage');
select is(pg_temp.as_role('authenticated', :u_mgr, $$ select public.has_permission('e1550000-0000-4000-8000-00000000000a', 'orders:approve')::text $$),
  'true', 'Q2: a manager holds orders:approve');
select is(pg_temp.as_role('authenticated', :u_viw, $$ select public.has_permission('e1550000-0000-4000-8000-00000000000a', 'purchase_orders:manage')::text $$),
  'false', 'Q3: a viewer does not hold purchase_orders:manage');
select is(pg_temp.as_role('authenticated', :u_dis, $$ select public.has_permission('e1550000-0000-4000-8000-00000000000a', 'purchase_orders:manage')::text $$),
  'false', 'Q4: a disabled account holds nothing');
select is(pg_temp.as_role('authenticated', :u_exp, $$ select public.has_permission('e1550000-0000-4000-8000-00000000000a', 'orders:approve')::text $$),
  'false', 'Q5: an ended act-as seat holds nothing');
select is(
  pg_temp.as_role('authenticated', :u_mgr, format($q$ select public.user_can_access_warehouse(%L, %L, 'write')::text $q$, :u_mgr, :wh)),
  'true', 'Q6: a manager may write in the warehouse');
select is(
  pg_temp.as_role('authenticated', :u_sas, format($q$ select public.user_can_access_warehouse(%L, %L, 'write')::text $q$, :u_sas, :wh)),
  'true', 'Q7: assigned staff may write in the warehouse');
select is(
  pg_temp.as_role('authenticated', :u_sno, format($q$ select public.user_can_access_warehouse(%L, %L, 'write')::text $q$, :u_sno, :wh)),
  'false', 'Q8: staff who are not assigned may not');
select is(
  pg_temp.as_role('authenticated', :u_dis, format($q$ select public.user_can_access_warehouse(%L, %L, 'write')::text $q$, :u_dis, :wh)),
  'false', 'Q9: a disabled account may not');

select * from finish();
rollback;
