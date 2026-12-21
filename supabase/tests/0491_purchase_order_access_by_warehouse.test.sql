-- supabase/tests/0491_purchase_order_access_by_warehouse.test.sql
-- Re-pinned by 0560: R6 (was a control that lines stay readable by any member) now expects the line of a purchase order the member cannot read to be unreadable too.
-- pgTAP proof for migration 0491: purchase order reads go by
-- purchase_orders_select alone, and purchase order writes need 'View purchase
-- orders' and stay inside the warehouses the writer may change. Lines,
-- recurring templates, attachments (rows and stored files) and receipt
-- reversals follow the same rule; next_po_number counts every purchase order
-- for a writer; only a manager moves a place to another warehouse.
--
-- Run against the schema without 0491 (head 0490) the checks of what 0491
-- changes fail; the controls (F1, R1, R5, R6, W4, N1, RC1-RC3, LM3, LM4 and
-- the V5 control) pass on both by design.
--
-- Personas (organization A with warehouses A1 and A2; organization B):
--   own        owner                       mgr       manager
--   mgrNoMan   manager, purchase_orders:manage revoked
--   mgrNoRd    manager, purchase_orders:read revoked
--   admNoRd    admin, purchase_orders:read revoked
--   stf        staff in A1 (default set: read, no manage)
--   stfMan     staff in A1 with a purchase_orders:manage override
--   vwrMan     viewer in A1 with a purchase_orders:manage override (reads A1,
--              writes nowhere: user_can_access_warehouse 'write' is false)
--   stfManNoRd staff in A1 with manage granted and read revoked
--   loneMan    staff in no warehouse with a purchase_orders:manage override
--   bAdm       admin of organization B only
-- Purchase orders of A: A1 (to a place in A1), A2 (to a place in A2), ND (no
-- destination), OL (to a place in no warehouse), D1 and D2 (drafts to A1 and
-- A2); one more in B.
--
-- C.   The catalog: no FOR ALL policy on either table, the exact policy set,
--      the functions' posture, the comments, the restated reversal body.
-- R.   Reads: purchase_orders_select alone decides.
-- W.   Purchase order writes: update, redirect, cancel and place, insert.
-- V.   A viewer holding manage changes nothing in a warehouse they only view.
-- LM.  Only a manager moves a place to another warehouse.
-- L.   Line writes follow the parent purchase order.
-- N.   next_po_number counts every purchase order for a writer; a non-writer
--      gets 42501, and so does an API identity that is neither a user nor the
--      service role.
-- S.   save_purchase_order_draft end to end (it is SECURITY INVOKER).
-- RC.  Receiving: managers still post and reverse; a manager or admin without
--      read gets po_not_found for both, and nothing is written.
-- T.   Recurring PO templates follow the purchase order write rule.
-- AT.  PO attachments (rows and stored files) follow their purchase order.
-- PS.  po_status_in_org is no longer callable by members.
--
-- Roles: fixtures as the test superuser. Every attempt runs through pg_temp.u,
-- pg_temp.uc, pg_temp.u_loc or pg_temp.loc_move (always undone; u_loc, and
-- loc_move when asked, grant a locations:manage override inside the same
-- undone block), which switch role and claims with set_config inside a
-- subtransaction, so pgTAP's own statements never run as an API role.
-- begin/rollback: nothing leaks. Namespace 04910000.

begin;
-- Re-pinned by stack/0639: the pins follow the wrapped text of the rules (a sub-select around auth.uid() and current_setting()).
select plan(62);
-- Re-pinned by fix/attachment-rows-are-inserted-by-the-server-only: the two member insert rules and the INSERT and UPDATE privileges the migration 0629 removes are put back first (rolled back with the file), as this file proves the rules and privileges as they stood before it.
create policy "po_attachments manage insert" on public.po_attachments for insert to authenticated
  with check (
    ( ( select public.has_org_role(po_attachments.organization_id, 'manager') )
      or ( select public.has_permission(po_attachments.organization_id, 'purchase_orders:manage') ) )
    and exists (
      select 1 from public.purchase_orders p
       where p.id = po_attachments.purchase_order_id
         and p.organization_id = po_attachments.organization_id
    )
  );
comment on policy "po_attachments manage insert" on public.po_attachments is
  'A manager or purchase_orders:manage, and the purchase order readable by the caller, which also keeps it in the row''s organization (0491).';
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
revoke all on table public.po_attachments from anon, authenticated, service_role;
grant select, insert, update, delete on table public.po_attachments to anon;
grant select, insert, update, delete on table public.po_attachments to authenticated;
grant select, insert, update, delete, truncate, references, trigger, maintain on table public.po_attachments to service_role;
revoke all on table public.order_request_attachments from authenticated, service_role;
grant select, insert, delete on table public.order_request_attachments to authenticated;
grant select, insert, update, delete, truncate, references, trigger, maintain on table public.order_request_attachments to service_role;
-- Re-pinned by S6p: the session rule is taken out of this transaction before the pins.
do $s6p$ declare t text; n name; begin
foreach t in array array[
  'public.po_attachments',
  'public.purchase_order_items',
  'public.purchase_orders',
  'public.recurring_po_templates'
] loop for n in select polname from pg_policy where polname in ('aal2_gate', 'aal2_gate_select', 'aal2_gate_insert', 'aal2_gate_update', 'aal2_gate_delete') and polrelid = t::regclass loop execute format('drop policy %I on %s', n, t); end loop; end loop;
end $s6p$;

\set orgA       '\'04910000-0000-0000-0000-0000000000a0\''
\set orgB       '\'04910000-0000-0000-0000-0000000000b0\''
\set whA1       '\'04910000-0000-0000-0000-0000000001a1\''
\set whA2       '\'04910000-0000-0000-0000-0000000001a2\''
\set whB1       '\'04910000-0000-0000-0000-0000000001b1\''
\set locA1      '\'04910000-0000-0000-0000-0000000002a1\''
\set locA2      '\'04910000-0000-0000-0000-0000000002a2\''
\set locOrg     '\'04910000-0000-0000-0000-0000000002a9\''
\set locB1      '\'04910000-0000-0000-0000-0000000002b1\''
\set itA1       '\'04910000-0000-0000-0000-0000000003a1\''
\set itA2       '\'04910000-0000-0000-0000-0000000003a2\''
\set poA1       '\'04910000-0000-0000-0000-0000000004a1\''
\set poA2       '\'04910000-0000-0000-0000-0000000004a2\''
\set poND       '\'04910000-0000-0000-0000-0000000004a3\''
\set poOL       '\'04910000-0000-0000-0000-0000000004a4\''
\set drA1       '\'04910000-0000-0000-0000-0000000004d1\''
\set drA2       '\'04910000-0000-0000-0000-0000000004d2\''
\set poB1       '\'04910000-0000-0000-0000-0000000004b1\''
\set lnA1       '\'04910000-0000-0000-0000-0000000005a1\''
\set lnA2       '\'04910000-0000-0000-0000-0000000005a2\''
\set lnD1       '\'04910000-0000-0000-0000-0000000005d1\''
\set lnD2       '\'04910000-0000-0000-0000-0000000005d2\''
\set supA       '\'04910000-0000-0000-0000-0000000006a1\''
\set own        '\'04910000-0000-0000-0000-000000000901\''
\set mgr        '\'04910000-0000-0000-0000-000000000902\''
\set stf        '\'04910000-0000-0000-0000-000000000903\''
\set stfMan     '\'04910000-0000-0000-0000-000000000904\''
\set vwrMan     '\'04910000-0000-0000-0000-000000000905\''
\set mgrNoRd    '\'04910000-0000-0000-0000-000000000906\''
\set admNoRd    '\'04910000-0000-0000-0000-000000000907\''
\set stfManNoRd '\'04910000-0000-0000-0000-000000000908\''
\set loneMan    '\'04910000-0000-0000-0000-000000000909\''
\set mgrNoMan   '\'04910000-0000-0000-0000-00000000090a\''
\set bAdm       '\'04910000-0000-0000-0000-00000000090b\''
\set tplA1      '\'04910000-0000-0000-0000-00000000c0a1\''
\set tplA2      '\'04910000-0000-0000-0000-00000000c0a2\''
\set tplND      '\'04910000-0000-0000-0000-00000000c0a3\''
\set attA1      '\'04910000-0000-0000-0000-00000000d0a1\''
\set attA2      '\'04910000-0000-0000-0000-00000000d0a2\''
\set objA1      '\'04910000-0000-0000-0000-0000000000a0/04910000-0000-0000-0000-0000000004a1/po-scope-a1.pdf\''
\set objA2      '\'04910000-0000-0000-0000-0000000000a0/04910000-0000-0000-0000-0000000004a2/po-scope-a2.pdf\''

-- Runs p_sql as p_role with claim sub p_sub, then ALWAYS undoes it.
-- 'ok:<value or row count>' or 'err:<SQLSTATE>'.
create function pg_temp.u(p_sub uuid, p_sql text, p_role text default 'authenticated')
returns text language plpgsql as $$
declare v text; n bigint; st text; msg text;
begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    perform set_config('request.jwt.claim.role', p_role, true);
    perform set_config('role', p_role, true);
    if p_sql ~* '^\s*(select|with)\M' then
      execute p_sql into v;
    else
      execute p_sql;
      get diagnostics n = row_count;
      v := n::text;
    end if;
    raise exception using errcode = 'XX499', message = coalesce(v, 'null');
  exception when others then
    get stacked diagnostics st = returned_sqlstate, msg = message_text;
    if st = 'XX499' then return 'ok:' || msg; end if;
    return 'err:' || st;
  end;
end $$;

-- As pg_temp.u, with the claims as PostgREST sends them today: one JSON object
-- in request.jwt.claims, the per-claim settings cleared. ALWAYS undone.
create function pg_temp.uc(p_claims text, p_sql text, p_role text)
returns text language plpgsql as $$
declare v text; n bigint; st text; msg text;
begin
  begin
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', '', true);
    perform set_config('request.jwt.claims', p_claims, true);
    perform set_config('role', p_role, true);
    if p_sql ~* '^\s*(select|with)\M' then
      execute p_sql into v;
    else
      execute p_sql;
      get diagnostics n = row_count;
      v := n::text;
    end if;
    raise exception using errcode = 'XX499', message = coalesce(v, 'null');
  exception when others then
    get stacked diagnostics st = returned_sqlstate, msg = message_text;
    if st = 'XX499' then return 'ok:' || msg; end if;
    return 'err:' || st;
  end;
end $$;

-- Which of organization A's six purchase orders the caller reads (labels, sorted).
create function pg_temp.seen_q() returns text language sql as $q$
  select format($f$select coalesce(string_agg(t.l, ',' order by t.l), '')
                     from public.purchase_orders po
                     join (values (%L::uuid, 'A1'), (%L::uuid, 'A2'), (%L::uuid, 'ND'),
                                  (%L::uuid, 'OL'), (%L::uuid, 'D1'), (%L::uuid, 'D2')) t(id, l)
                       on t.id = po.id$f$,
    '04910000-0000-0000-0000-0000000004a1', '04910000-0000-0000-0000-0000000004a2',
    '04910000-0000-0000-0000-0000000004a3', '04910000-0000-0000-0000-0000000004a4',
    '04910000-0000-0000-0000-0000000004d1', '04910000-0000-0000-0000-0000000004d2')
$q$;

create function pg_temp.notes_q(p_po uuid) returns text language sql as $q$
  select format('update public.purchase_orders set notes = %L where id = %L', 'po scope probe', p_po)
$q$;
create function pg_temp.dest_q(p_po uuid, p_loc uuid) returns text language sql as $q$
  select format('update public.purchase_orders set destination_location_id = %L where id = %L', p_loc, p_po)
$q$;
create function pg_temp.status_q(p_po uuid, p_status text) returns text language sql as $q$
  select format('update public.purchase_orders set status = %L where id = %L', p_status, p_po)
$q$;
create function pg_temp.ins_q(p_loc uuid, p_returning boolean default false) returns text language sql as $q$
  select format('insert into public.purchase_orders (organization_id, po_number, status, destination_location_id) values (%L, %L, %L, %L)',
                '04910000-0000-0000-0000-0000000000a0', 'PO-SCOPE-NEW', 'draft', p_loc)
         || case when p_returning then ' returning id' else '' end
$q$;
create function pg_temp.line_ins_q(p_po uuid) returns text language sql as $q$
  select format('insert into public.purchase_order_items (organization_id, purchase_order_id, item_id, quantity_ordered, unit_cost) values (%L, %L, %L, 1, 1)',
                '04910000-0000-0000-0000-0000000000a0', p_po, '04910000-0000-0000-0000-0000000003a1')
$q$;
create function pg_temp.line_del_q(p_po uuid) returns text language sql as $q$
  select format('delete from public.purchase_order_items where purchase_order_id = %L', p_po)
$q$;
create function pg_temp.num_q() returns text language sql as $q$
  select format('select public.next_po_number(%L)', '04910000-0000-0000-0000-0000000000a0')
$q$;
-- save_purchase_order_draft as the app calls it; answers 'ok:saved' or the error.
create function pg_temp.save_q(p_po uuid, p_loc uuid, p_number text) returns text language sql as $q$
  select format($f$select case when (public.save_purchase_order_draft(%L, %L, %L, null, %L, null, null, %L, %L::jsonb)) ->> 'id' is not null then 'saved' else 'no id' end$f$,
                '04910000-0000-0000-0000-0000000000a0', p_po, p_number, p_loc, 'po scope probe',
                jsonb_build_array(jsonb_build_object('item_id', '04910000-0000-0000-0000-0000000003a1',
                                                     'quantity_ordered', 1, 'unit_cost', 1))::text)
$q$;
-- The same with the number next_po_number draws for the caller (the app's create path).
create function pg_temp.save_drawn_q(p_loc uuid) returns text language sql as $q$
  select format($f$select case when (public.save_purchase_order_draft(%L, null, public.next_po_number(%L), null, %L, null, null, %L, %L::jsonb)) ->> 'id' is not null then 'saved' else 'no id' end$f$,
                '04910000-0000-0000-0000-0000000000a0', '04910000-0000-0000-0000-0000000000a0', p_loc, 'po scope probe',
                jsonb_build_array(jsonb_build_object('item_id', '04910000-0000-0000-0000-0000000003a1',
                                                     'quantity_ordered', 1, 'unit_cost', 1))::text)
$q$;
create function pg_temp.post_q(p_po uuid, p_wh uuid, p_line uuid, p_key text) returns text language sql as $q$
  select format($f$select (public.post_receipt_v2(%L, %L, %L::jsonb, %L, %L)).id::text$f$,
                p_po, p_wh,
                jsonb_build_array(jsonb_build_object('po_line_id', p_line, 'qty_received', 1, 'qty_accepted', 1,
                                                     'qty_rejected', 0, 'unit_cost', 1))::text,
                p_key, 'hash-' || p_key)
$q$;
create function pg_temp.post_reverse_q(p_po uuid, p_wh uuid, p_line uuid, p_key text) returns text language sql as $q$
  select format($f$select (public.reverse_receipt((public.post_receipt_v2(%L, %L, %L::jsonb, %L, %L)).id, 'po scope probe')).id::text$f$,
                p_po, p_wh,
                jsonb_build_array(jsonb_build_object('po_line_id', p_line, 'qty_received', 1, 'qty_accepted', 1,
                                                     'qty_rejected', 0, 'unit_cost', 1))::text,
                p_key, 'hash-' || p_key)
$q$;
-- A manager (with read) posts 1 unit on A1's purchase order line, then p_rev
-- reverses that receipt. Answers what the reversal did, read as the
-- superuser between the steps; ALWAYS undone:
-- '<reversed or err:SQLSTATE:message>|line <before>-><after>|po <before>-><after>|receipt <status>|on_hand <before>-><after>'.
create function pg_temp.rev_scn(p_rev uuid, p_key text) returns text language plpgsql as $f$
declare
  v_rec uuid; v_res text; st text; msg text;
  q0 numeric; q1 numeric; s0 text; s1 text; rs text; oh0 numeric; oh1 numeric;
begin
  begin
    perform set_config('request.jwt.claim.sub', '04910000-0000-0000-0000-000000000902', true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    perform set_config('role', 'authenticated', true);
    v_rec := (public.post_receipt_v2('04910000-0000-0000-0000-0000000004a1', '04910000-0000-0000-0000-0000000001a1',
                jsonb_build_array(jsonb_build_object('po_line_id', '04910000-0000-0000-0000-0000000005a1',
                                                     'qty_received', 1, 'qty_accepted', 1, 'qty_rejected', 0, 'unit_cost', 1)),
                p_key, 'hash-' || p_key)).id;
    perform set_config('role', 'none', true);
    select quantity_received into q0 from public.purchase_order_items where id = '04910000-0000-0000-0000-0000000005a1';
    select status into s0 from public.purchase_orders where id = '04910000-0000-0000-0000-0000000004a1';
    select quantity_on_hand into oh0 from public.inventory_items where id = '04910000-0000-0000-0000-0000000003a1';
    perform set_config('request.jwt.claim.sub', p_rev::text, true);
    perform set_config('role', 'authenticated', true);
    begin
      perform public.reverse_receipt(v_rec, 'po scope probe');
      v_res := 'reversed';
    exception when others then
      get stacked diagnostics st = returned_sqlstate, msg = message_text;
      v_res := 'err:' || st || ':' || msg;
    end;
    perform set_config('role', 'none', true);
    select quantity_received into q1 from public.purchase_order_items where id = '04910000-0000-0000-0000-0000000005a1';
    select status into s1 from public.purchase_orders where id = '04910000-0000-0000-0000-0000000004a1';
    select status into rs from public.receipts where id = v_rec;
    select quantity_on_hand into oh1 from public.inventory_items where id = '04910000-0000-0000-0000-0000000003a1';
    raise exception using errcode = 'XX499',
      message = format('%s|line %s->%s|po %s->%s|receipt %s|on_hand %s->%s', v_res, q0::int, q1::int, s0, s1, rs, oh0::int, oh1::int);
  exception when others then
    get stacked diagnostics st = returned_sqlstate, msg = message_text;
    if st = 'XX499' then return msg; end if;
    return 'scenario-err:' || st || ':' || msg;
  end;
end $f$;
-- Recurring templates (section T): an auto-send template due now, as the
-- daily run would turn it into a purchase order and place it.
create function pg_temp.tpl_ins_q(p_loc uuid, p_name text) returns text language sql as $q$
  select format('insert into public.recurring_po_templates (organization_id, name, cadence, next_run_at, destination_location_id, send_mode, max_auto_send_cents, line_items) values (%L, %L, %L, now(), %L, %L, 100000, %L::jsonb)',
                '04910000-0000-0000-0000-0000000000a0', p_name, 'weekly', p_loc, 'send',
                jsonb_build_array(jsonb_build_object('itemId', '04910000-0000-0000-0000-0000000003a2',
                                                     'quantityOrdered', 1, 'unitCost', 1))::text)
$q$;
create function pg_temp.tpl_upd_q(p_tpl uuid, p_set text) returns text language sql as $q$
  select format('update public.recurring_po_templates set %s where id = %L', p_set, p_tpl)
$q$;
create function pg_temp.tpl_del_q(p_tpl uuid) returns text language sql as $q$
  select format('delete from public.recurring_po_templates where id = %L', p_tpl)
$q$;
-- PO attachments (section AT): the row and the stored file.
create function pg_temp.att_sel_q(p_att uuid) returns text language sql as $q$
  select format('select count(*)::text from public.po_attachments where id = %L', p_att)
$q$;
create function pg_temp.att_del_q(p_att uuid) returns text language sql as $q$
  select format('delete from public.po_attachments where id = %L', p_att)
$q$;
create function pg_temp.att_ins_q(p_po uuid, p_file text) returns text language sql as $q$
  select format('insert into public.po_attachments (organization_id, purchase_order_id, storage_path, file_name) values (%L, %L, %L, %L)',
                '04910000-0000-0000-0000-0000000000a0', p_po,
                '04910000-0000-0000-0000-0000000000a0/' || p_po::text || '/' || p_file, p_file)
$q$;
create function pg_temp.obj_sel_q(p_name text) returns text language sql as $q$
  select format('select count(*)::text from storage.objects where bucket_id = %L and name = %L', 'po-attachments', p_name)
$q$;
create function pg_temp.obj_ins_q(p_name text) returns text language sql as $q$
  select format('insert into storage.objects (bucket_id, name) values (%L, %L)', 'po-attachments', p_name)
$q$;
create function pg_temp.obj_upd_q(p_name text) returns text language sql as $q$
  select format('update storage.objects set metadata = %L::jsonb where bucket_id = %L and name = %L', '{}', 'po-attachments', p_name)
$q$;
create function pg_temp.obj_del_q(p_name text) returns text language sql as $q$
  select format('delete from storage.objects where bucket_id = %L and name = %L', 'po-attachments', p_name)
$q$;
-- Section LM: as pg_temp.u, with a locations:manage override granted to p_sub
-- first (as the superuser); the grant is ALWAYS undone with the rest.
create function pg_temp.u_loc(p_sub uuid, p_sql text, p_role text default 'authenticated')
returns text language plpgsql as $f$
declare v text; st text; msg text;
begin
  begin
    insert into public.user_permission_overrides (organization_id, user_id, permission, granted)
    values ('04910000-0000-0000-0000-0000000000a0', p_sub, 'locations:manage', true);
    v := pg_temp.u(p_sub, p_sql, p_role);
    raise exception using errcode = 'XX499', message = v;
  exception when others then
    get stacked diagnostics st = returned_sqlstate, msg = message_text;
    if st = 'XX499' then return msg; end if;
    return 'scenario-err:' || st || ':' || msg;
  end;
end $f$;
-- Section LM: as p_sub (granted locations:manage first when
-- p_grant), move place p_loc to warehouse p_wh (null: no warehouse), then
-- re-note and cancel purchase order p_po. ALWAYS undone. Answers
-- 'move:<rows or err:SQLSTATE> notes:<rows> cancel:<rows> po:<status> at:<the place's warehouse>',
-- the last two read as the superuser.
create function pg_temp.loc_move(p_sub uuid, p_grant boolean, p_loc uuid, p_wh uuid, p_po uuid)
returns text language plpgsql as $f$
declare st text; msg text; mv text; n1 int; n2 int; n3 int; v_status text; v_at text;
begin
  begin
    if p_grant then
      insert into public.user_permission_overrides (organization_id, user_id, permission, granted)
      values ('04910000-0000-0000-0000-0000000000a0', p_sub, 'locations:manage', true);
    end if;
    perform set_config('request.jwt.claim.sub', p_sub::text, true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    perform set_config('role', 'authenticated', true);
    begin
      update public.locations set warehouse_id = p_wh where id = p_loc;
      get diagnostics n1 = row_count;
      mv := n1::text;
    exception when others then
      get stacked diagnostics st = returned_sqlstate;
      mv := 'err:' || st;
    end;
    update public.purchase_orders set notes = 'po scope probe' where id = p_po;
    get diagnostics n2 = row_count;
    update public.purchase_orders set status = 'cancelled' where id = p_po;
    get diagnostics n3 = row_count;
    perform set_config('role', 'none', true);
    select po.status into v_status from public.purchase_orders po where po.id = p_po;
    select case l.warehouse_id when '04910000-0000-0000-0000-0000000001a1' then 'A1'
                               when '04910000-0000-0000-0000-0000000001a2' then 'A2'
                               else coalesce(l.warehouse_id::text, 'none') end
      into v_at from public.locations l where l.id = p_loc;
    raise exception using errcode = 'XX499',
      message = format('move:%s notes:%s cancel:%s po:%s at:%s', mv, n2, n3, v_status, v_at);
  exception when others then
    get stacked diagnostics st = returned_sqlstate, msg = message_text;
    if st = 'XX499' then return msg; end if;
    return 'scenario-err:' || st || ':' || msg;
  end;
end $f$;

-- ── Fixtures (superuser) ────────────────────────────────────────────────────
insert into auth.users (id, email, raw_user_meta_data) values
  (:own, 'po-scope-own@example.test', '{}'::jsonb), (:mgr, 'po-scope-mgr@example.test', '{}'::jsonb),
  (:stf, 'po-scope-stf@example.test', '{}'::jsonb), (:stfMan, 'po-scope-stfman@example.test', '{}'::jsonb),
  (:vwrMan, 'po-scope-vwrman@example.test', '{}'::jsonb), (:mgrNoRd, 'po-scope-mgrnord@example.test', '{}'::jsonb),
  (:admNoRd, 'po-scope-admnord@example.test', '{}'::jsonb), (:stfManNoRd, 'po-scope-stfmannord@example.test', '{}'::jsonb),
  (:loneMan, 'po-scope-loneman@example.test', '{}'::jsonb), (:mgrNoMan, 'po-scope-mgrnoman@example.test', '{}'::jsonb),
  (:bAdm, 'po-scope-badm@example.test', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (:orgA, 'PO Scope Probe A', 'po-scope-probe-a'), (:orgB, 'PO Scope Probe B', 'po-scope-probe-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :own, 'owner', now()), (:orgA, :mgr, 'manager', now()),
  (:orgA, :stf, 'staff', now()), (:orgA, :stfMan, 'staff', now()),
  (:orgA, :vwrMan, 'viewer', now()), (:orgA, :mgrNoRd, 'manager', now()),
  (:orgA, :admNoRd, 'admin', now()), (:orgA, :stfManNoRd, 'staff', now()),
  (:orgA, :loneMan, 'staff', now()), (:orgA, :mgrNoMan, 'manager', now()),
  (:orgB, :bAdm, 'admin', now());
insert into public.organization_modules (organization_id, module_id, enabled, tier, settings) values
  (:orgA, 'receiving', true, 'optional', '{}'::jsonb), (:orgA, 'purchase_orders', true, 'optional', '{}'::jsonb),
  (:orgB, 'receiving', true, 'optional', '{}'::jsonb), (:orgB, 'purchase_orders', true, 'optional', '{}'::jsonb)
on conflict (organization_id, module_id) do update set enabled = excluded.enabled;
insert into public.warehouses (id, organization_id, name, code, status) values
  (:whA1, :orgA, 'PO Scope A1', 'POSCA1', 'active'), (:whA2, :orgA, 'PO Scope A2', 'POSCA2', 'active'),
  (:whB1, :orgB, 'PO Scope B1', 'POSCB1', 'active');
insert into public.user_warehouse_assignments (organization_id, user_id, warehouse_id, is_primary) values
  (:orgA, :stf, :whA1, true), (:orgA, :stfMan, :whA1, true), (:orgA, :vwrMan, :whA1, true),
  (:orgA, :stfManNoRd, :whA1, true);
insert into public.user_permission_overrides (organization_id, user_id, permission, granted) values
  (:orgA, :stfMan, 'purchase_orders:manage', true),
  (:orgA, :vwrMan, 'purchase_orders:manage', true),
  (:orgA, :mgrNoRd, 'purchase_orders:read', false),
  (:orgA, :admNoRd, 'purchase_orders:read', false),
  (:orgA, :stfManNoRd, 'purchase_orders:manage', true),
  (:orgA, :stfManNoRd, 'purchase_orders:read', false),
  (:orgA, :loneMan, 'purchase_orders:manage', true),
  (:orgA, :mgrNoMan, 'purchase_orders:manage', false);
insert into public.locations (id, organization_id, warehouse_id, name, type, kind) values
  (:locA1, :orgA, :whA1, 'PO Scope Bin A1', 'bin', null),
  (:locA2, :orgA, :whA2, 'PO Scope Bin A2', 'bin', null),
  (:locOrg, :orgA, null, 'PO Scope Org Site', 'warehouse', null),
  (:locB1, :orgB, :whB1, 'PO Scope Bin B1', 'bin', null);
insert into public.inventory_items (id, organization_id, warehouse_id, sku, name, quantity_on_hand, status, tracking_type) values
  (:itA1, :orgA, :whA1, 'PO-SCOPE-A1', 'PO scope item A1', 0, 'active', 'none'),
  (:itA2, :orgA, :whA2, 'PO-SCOPE-A2', 'PO scope item A2', 0, 'active', 'none');
-- Numbered the way next_po_number numbers them (count + 1), in creation order.
insert into public.purchase_orders (id, organization_id, po_number, status, destination_location_id) values
  (:poA1, :orgA, 'PO-' || to_char(now(), 'YYYY') || '-0001', 'ordered', :locA1),
  (:poA2, :orgA, 'PO-' || to_char(now(), 'YYYY') || '-0002', 'ordered', :locA2),
  (:poND, :orgA, 'PO-' || to_char(now(), 'YYYY') || '-0003', 'ordered', null),
  (:poOL, :orgA, 'PO-' || to_char(now(), 'YYYY') || '-0004', 'ordered', :locOrg),
  (:drA1, :orgA, 'PO-' || to_char(now(), 'YYYY') || '-0005', 'draft',   :locA1),
  (:drA2, :orgA, 'PO-' || to_char(now(), 'YYYY') || '-0006', 'draft',   :locA2),
  (:poB1, :orgB, 'PO-' || to_char(now(), 'YYYY') || '-0001', 'ordered', :locB1);
insert into public.purchase_order_items (id, organization_id, purchase_order_id, item_id, quantity_ordered, quantity_received, unit_cost) values
  (:lnA1, :orgA, :poA1, :itA1, 10, 0, 1),
  (:lnA2, :orgA, :poA2, :itA2, 10, 0, 1),
  (:lnD1, :orgA, :drA1, :itA1, 10, 0, 1),
  (:lnD2, :orgA, :drA2, :itA2, 10, 0, 1);
insert into public.suppliers (id, organization_id, name) values (:supA, :orgA, 'PO Scope Supplier A');
-- Recurring templates to A1, to A2 and with no destination (section T).
insert into public.recurring_po_templates (id, organization_id, name, cadence, next_run_at, destination_location_id, line_items) values
  (:tplA1, :orgA, 'PO scope template A1', 'weekly', now() + interval '7 days', :locA1, '[]'::jsonb),
  (:tplA2, :orgA, 'PO scope template A2', 'weekly', now() + interval '7 days', :locA2, '[]'::jsonb),
  (:tplND, :orgA, 'PO scope template ND', 'weekly', now() + interval '7 days', null,   '[]'::jsonb);
-- An attachment, row and stored file, on A1's and on A2's purchase order
-- (section AT). The storage API deletes with storage.allow_delete_query set;
-- the AT deletes run the same way, so the policies decide.
insert into public.po_attachments (id, organization_id, purchase_order_id, storage_path, file_name, content_type) values
  (:attA1, :orgA, :poA1, :objA1, 'po-scope-a1.pdf', 'application/pdf'),
  (:attA2, :orgA, :poA2, :objA2, 'po-scope-a2.pdf', 'application/pdf');
insert into storage.objects (bucket_id, name) values ('po-attachments', :objA1), ('po-attachments', :objA2);
set local storage.allow_delete_query to 'true';

select is((select count(*)::int from public.purchase_orders where organization_id = :orgA), 6,
  'F1: organization A holds six purchase orders');

-- ═══ C. The catalog ═════════════════════════════════════════════════════════
select is(
  (select count(*)::int from pg_policies where schemaname = 'public'
      and tablename in ('purchase_orders', 'purchase_order_items') and cmd = 'ALL'),
  0, 'C1: no FOR ALL policy is left on purchase_orders or purchase_order_items (INV-35 shape)');
select is(
  (select string_agg(tablename || '.' || policyname || ':' || cmd, ',' order by tablename collate "C", policyname collate "C")
     from pg_policies where schemaname = 'public' and tablename in ('purchase_orders', 'purchase_order_items')),
  'purchase_order_items.purchase_order_items_delete:DELETE,purchase_order_items.purchase_order_items_insert:INSERT,purchase_order_items.purchase_order_items_select:SELECT,purchase_order_items.purchase_order_items_update:UPDATE,purchase_orders.purchase_orders_insert:INSERT,purchase_orders.purchase_orders_select:SELECT,purchase_orders.purchase_orders_update:UPDATE',
  'C2: the policy set: SELECT, INSERT and UPDATE on purchase_orders (DELETE stays revoked), and SELECT, INSERT, UPDATE and DELETE on purchase_order_items');
select is(
  (select p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|'
          || has_function_privilege('anon', p.oid, 'execute')::text || '|'
          || has_function_privilege('authenticated', p.oid, 'execute')::text || '|'
          || has_function_privilege('service_role', p.oid, 'execute')::text
     from pg_proc p where p.oid = 'public.next_po_number(uuid)'::regprocedure),
  'true|{search_path=public}|false|true|true',
  'C3: next_po_number is SECURITY DEFINER with search_path pinned; no anon EXECUTE; authenticated and service_role keep it');

-- ═══ R. Reads ═══════════════════════════════════════════════════════════════
select is(pg_temp.u(:own, pg_temp.seen_q()) || ' ' || pg_temp.u(:mgr, pg_temp.seen_q()) || ' ' || pg_temp.u(:mgrNoMan, pg_temp.seen_q()),
  'ok:A1,A2,D1,D2,ND,OL ok:A1,A2,D1,D2,ND,OL ok:A1,A2,D1,D2,ND,OL',
  'R1: the owner, a manager and a manager without purchase_orders:manage read all six');
select is(pg_temp.u(:stf, pg_temp.seen_q()) || ' ' || pg_temp.u(:stfMan, pg_temp.seen_q()) || ' ' || pg_temp.u(:vwrMan, pg_temp.seen_q()),
  'ok:A1,D1,ND,OL ok:A1,D1,ND,OL ok:A1,D1,ND,OL',
  'R2: staff in A1 with or without purchase_orders:manage, and a viewer in A1 with it, read A1''s purchase orders and the two with no warehouse, never A2''s');
select is(pg_temp.u(:loneMan, pg_temp.seen_q()),
  'ok:ND,OL',
  'R3: staff in no warehouse holding purchase_orders:manage read only the two purchase orders with no warehouse');
select is(pg_temp.u(:mgrNoRd, pg_temp.seen_q()) || ' ' || pg_temp.u(:admNoRd, pg_temp.seen_q()) || ' ' || pg_temp.u(:stfManNoRd, pg_temp.seen_q()),
  'ok: ok: ok:',
  'R4: a manager or admin without purchase_orders:read, and staff holding manage without read, read no purchase order');
select is(pg_temp.u(:bAdm, pg_temp.seen_q()), 'ok:',
  'R5: another organization''s admin reads none of organization A''s purchase orders');
select is(pg_temp.u(:stfMan, format('select count(*)::text from public.purchase_order_items where id = %L', :lnD2)),
  'ok:0',
  'R6: purchase order lines follow their purchase order (0560): staff in A1 holding manage read no line of A2''s draft');

-- ═══ W. Purchase order writes ═══════════════════════════════════════════════
select is(pg_temp.u(:stfMan, pg_temp.notes_q(:poA1)) || ' ' || pg_temp.u(:stfMan, pg_temp.notes_q(:poA2)) || ' '
          || pg_temp.u(:stfMan, pg_temp.notes_q(:poND)) || ' ' || pg_temp.u(:stfMan, pg_temp.notes_q(:poOL)),
  'ok:1 ok:0 ok:1 ok:1',
  'W1: staff holding manage update A1''s purchase order and the two with no warehouse, and match 0 rows on A2''s');
select is(pg_temp.u(:vwrMan, pg_temp.notes_q(:poA1)) || ' ' || pg_temp.u(:vwrMan, pg_temp.notes_q(:poA2)) || ' '
          || pg_temp.u(:loneMan, pg_temp.notes_q(:poA1)) || ' ' || pg_temp.u(:loneMan, pg_temp.notes_q(:poND)),
  'ok:0 ok:0 ok:0 ok:1',
  'W2: the viewer holding manage changes no purchase order of A1, where they only view (the write policies ask write access, not the read set), nor of A2; the manage holder in no warehouse only the purchase order with no destination');
select is(pg_temp.u(:mgrNoRd, pg_temp.notes_q(:poA1)) || ' ' || pg_temp.u(:admNoRd, pg_temp.notes_q(:poA1)) || ' '
          || pg_temp.u(:stfManNoRd, pg_temp.notes_q(:poA1)) || ' ' || pg_temp.u(:stf, pg_temp.notes_q(:poA1)),
  'ok:0 ok:0 ok:0 ok:0',
  'W3: without purchase_orders:read, or without manage below manager, an update matches 0 rows');
select is(pg_temp.u(:mgr, pg_temp.notes_q(:poA2)) || ' ' || pg_temp.u(:mgrNoMan, pg_temp.notes_q(:poA2)) || ' ' || pg_temp.u(:own, pg_temp.notes_q(:poA2)),
  'ok:1 ok:1 ok:1',
  'W4: managers (with or without purchase_orders:manage) and the owner update any purchase order');
select is(pg_temp.u(:stfMan, pg_temp.dest_q(:drA1, :locA2)) || ' ' || pg_temp.u(:stfMan, pg_temp.dest_q(:drA1, :locOrg)) || ' '
          || pg_temp.u(:stfMan, pg_temp.dest_q(:drA1, null)) || ' ' || pg_temp.u(:mgr, pg_temp.dest_q(:drA1, :locA2)),
  'err:42501 ok:1 ok:1 ok:1',
  'W5: staff holding manage cannot point their purchase order at A2 (42501), and may point it at a place in no warehouse or at none; a manager may point it at A2');
select is(pg_temp.u(:stfMan, pg_temp.status_q(:poA2, 'cancelled')) || ' ' || pg_temp.u(:stfMan, pg_temp.status_q(:drA2, 'ordered')) || ' '
          || pg_temp.u(:stfMan, pg_temp.status_q(:drA1, 'ordered')) || ' ' || pg_temp.u(:stfMan, pg_temp.status_q(:poA1, 'cancelled')),
  'ok:0 ok:0 ok:1 ok:1',
  'W6: staff holding manage cannot cancel or place A2''s purchase orders (0 rows), and still place and cancel A1''s');
select is(pg_temp.u(:stfMan, pg_temp.ins_q(:locA2)) || ' ' || pg_temp.u(:stfMan, pg_temp.ins_q(:locA1)) || ' '
          || pg_temp.u(:stfMan, pg_temp.ins_q(null)) || ' ' || pg_temp.u(:stfMan, pg_temp.ins_q(:locOrg)) || ' '
          || pg_temp.u(:stfMan, pg_temp.ins_q(:locA1, true)),
  'err:42501 ok:1 ok:1 ok:1 ok:1',
  'W7: staff holding manage cannot create a draft for A2, and can for A1, with no destination, for a place in no warehouse, and with RETURNING');
select is(pg_temp.u(:vwrMan, pg_temp.ins_q(:locA2)) || ' ' || pg_temp.u(:vwrMan, pg_temp.ins_q(:locA1)) || ' '
          || pg_temp.u(:vwrMan, pg_temp.ins_q(null)) || ' ' || pg_temp.u(:vwrMan, pg_temp.ins_q(:locOrg)) || ' '
          || pg_temp.u(:mgrNoRd, pg_temp.ins_q(null)) || ' ' || pg_temp.u(:stfManNoRd, pg_temp.ins_q(null)) || ' '
          || pg_temp.u(:stf, pg_temp.ins_q(null)) || ' ' || pg_temp.u(:mgr, pg_temp.ins_q(:locA2)),
  'err:42501 err:42501 ok:1 ok:1 err:42501 err:42501 err:42501 ok:1',
  'W8: the viewer holding manage creates none for a warehouse, not even their own (read-only there, as the web refuses), and may with no destination or a place in no warehouse; without read, or without manage below manager, refused; a manager anywhere');
select is(pg_temp.u(:vwrMan, pg_temp.dest_q(:poND, :locA1)) || ' ' || pg_temp.u(:vwrMan, pg_temp.dest_q(:drA1, :locOrg)) || ' '
          || pg_temp.u(:vwrMan, pg_temp.dest_q(:drA1, null)) || ' ' || pg_temp.u(:vwrMan, pg_temp.status_q(:drA1, 'ordered')),
  'err:42501 ok:0 ok:0 ok:0',
  'W9: the viewer holding manage cannot point a purchase order at their own warehouse (42501), nor point A1''s draft away or place it (0 rows: they only view A1)');

-- ═══ L. Line writes ═════════════════════════════════════════════════════════
select is(pg_temp.u(:stfMan, pg_temp.line_ins_q(:drA2)) || ' ' || pg_temp.u(:stfMan, pg_temp.line_ins_q(:drA1)) || ' '
          || pg_temp.u(:stfMan, pg_temp.line_del_q(:drA2)) || ' ' || pg_temp.u(:stfMan, pg_temp.line_del_q(:drA1)),
  'err:42501 ok:1 ok:0 ok:1',
  'L1: staff holding manage cannot add a line to, or delete the lines of, A2''s draft; A1''s still work');
select is(pg_temp.u(:mgr, pg_temp.line_ins_q(:drA2)) || ' ' || pg_temp.u(:mgrNoRd, pg_temp.line_ins_q(:drA1)) || ' '
          || pg_temp.u(:stf, pg_temp.line_ins_q(:drA1)),
  'ok:1 err:42501 err:42501',
  'L2: a manager adds a line anywhere; without read, or without manage below manager, refused');

-- ═══ N. Numbering ═══════════════════════════════════════════════════════════
select is(pg_temp.u(:stfMan, pg_temp.num_q()) || ' ' || pg_temp.u(:mgr, pg_temp.num_q()) || ' ' || pg_temp.u(:vwrMan, pg_temp.num_q()) || ' '
          || pg_temp.u(null, pg_temp.num_q(), 'service_role'),
  'ok:PO-' || to_char(now(), 'YYYY') || '-0007 ok:PO-' || to_char(now(), 'YYYY') || '-0007 ok:PO-' || to_char(now(), 'YYYY') || '-0007 ok:PO-' || to_char(now(), 'YYYY') || '-0007',
  'N1: next_po_number counts every purchase order of the organization for any writer and for the service role');
select is(pg_temp.u(:stf, pg_temp.num_q()) || ' ' || pg_temp.u(:bAdm, pg_temp.num_q()),
  'err:42501 err:42501',
  'N2: someone who may not write purchase orders in the organization gets 42501, so the definer count tells an outsider nothing');
-- With no auth.uid(), only the service role and a call with
-- no request claims get a number. anon has no EXECUTE (C3); it is granted
-- here, inside this test's transaction only, to reach the branch.
grant execute on function public.next_po_number(uuid) to anon;
select is(pg_temp.u(null, pg_temp.num_q(), 'anon') || ' ' || pg_temp.uc('{"role": "anon"}', pg_temp.num_q(), 'anon'),
  'err:42501 err:42501',
  'N3: anon gets 42501 whichever way the claims arrive (per-claim settings, or one request.jwt.claims object), even with EXECUTE');
select is(pg_temp.uc('{"role": "authenticated"}', pg_temp.num_q(), 'authenticated') || ' ' || pg_temp.u(null, pg_temp.num_q(), 'authenticated') || ' '
          || pg_temp.uc('{"iss": "po-scope-probe"}', pg_temp.num_q(), 'authenticated'),
  'err:42501 err:42501 err:42501',
  'N4: a token with no subject gets 42501: authenticated with no sub, either way the claims arrive, and claims with no role at all');
revoke execute on function public.next_po_number(uuid) from anon;
select is(pg_temp.uc('{"role": "service_role"}', pg_temp.num_q(), 'service_role') || ' ' || public.next_po_number(:orgA),
  'ok:PO-' || to_char(now(), 'YYYY') || '-0007 PO-' || to_char(now(), 'YYYY') || '-0007',
  'N5: the service role with its claims in request.jwt.claims (N1 has the per-claim settings), and a call with no claims (this test''s own session, as the database''s jobs), still get the next number');

-- ═══ S. save_purchase_order_draft ═══════════════════════════════════════════
select is(pg_temp.u(:stfMan, pg_temp.save_drawn_q(:locA1)) || ' ' || pg_temp.u(:stfMan, pg_temp.save_drawn_q(null)) || ' '
          || pg_temp.u(:stfMan, pg_temp.save_drawn_q(:locA2)),
  'ok:saved ok:saved err:42501',
  'S1: staff holding manage create a draft for A1, or with no destination, with a drawn number; A2 refused');
select is(pg_temp.u(:stfMan, pg_temp.save_q(:drA1, :locA1, 'PO-SCOPE-EDIT')) || ' ' || pg_temp.u(:stfMan, pg_temp.save_q(:drA2, :locA2, 'PO-SCOPE-EDIT')) || ' '
          || pg_temp.u(:mgr, pg_temp.save_q(:drA2, :locA2, 'PO-SCOPE-EDIT')) || ' ' || pg_temp.u(:mgrNoRd, pg_temp.save_drawn_q(null)),
  'ok:saved err:P0002 ok:saved err:42501',
  'S2: staff holding manage edit A1''s draft and do not find A2''s (P0002); a manager edits it; a manager without read cannot create');

-- ═══ RC. Receiving ═══════════════════════════════════════════════════════════
select is(pg_temp.u(:mgr, pg_temp.post_q(:poA2, :whA2, :lnA2, 'po-scope-k1')) ~ '^ok:[0-9a-f-]{36}$', true,
  'RC1: a manager still posts a receipt on A2''s purchase order');
select is(pg_temp.u(:mgrNoMan, pg_temp.post_q(:poA2, :whA2, :lnA2, 'po-scope-k2')) ~ '^ok:[0-9a-f-]{36}$', true,
  'RC2: a manager without purchase_orders:manage still posts (the manager arm of the update policy)');
select is(pg_temp.u(:mgr, pg_temp.post_reverse_q(:poA1, :whA1, :lnA1, 'po-scope-k3')) ~ '^ok:[0-9a-f-]{36}$'
          and pg_temp.rev_scn(:mgr, 'po-scope-k3b') = 'reversed|line 1->0|po partially_received->ordered|receipt reversed|on_hand 1->0',
  true,
  'RC3: a manager posts and reverses, and the reversal takes the stock back out, gives the PO line its units back and reopens the purchase order (the line update and recompute_po_status run as the caller)');
select is(pg_temp.u(:mgrNoRd, pg_temp.post_q(:poA1, :whA1, :lnA1, 'po-scope-k4')) || ' ' || pg_temp.u(:stfMan, pg_temp.post_q(:poA1, :whA1, :lnA1, 'po-scope-k5')),
  'err:P0002 err:42501',
  'RC4: a manager without purchase_orders:read gets po_not_found (P0002); staff holding manage are refused (posting stays managers only)');
select is(pg_temp.rev_scn(:mgrNoRd, 'po-scope-k6') || ' ' || pg_temp.rev_scn(:admNoRd, 'po-scope-k7'),
  'err:P0002:po_not_found|line 1->1|po partially_received->partially_received|receipt posted|on_hand 1->1 '
  'err:P0002:po_not_found|line 1->1|po partially_received->partially_received|receipt posted|on_hand 1->1',
  'RC5: a manager or admin without purchase_orders:read cannot reverse a receipt either: po_not_found (P0002) before anything is written, so the stock, the receipt, the PO line and the PO status stay as they were');

-- ═══ C (continued). Comments ════════════════════════════════════════════════
select is(
  (select string_agg(c.relname || '.' || pol.polname || ':' || (d.description is not null)::text, ','
                     order by c.relname collate "C", pol.polname collate "C")
     from pg_policy pol join pg_class c on c.oid = pol.polrelid
     left join pg_description d on d.objoid = pol.oid and d.classoid = 'pg_policy'::regclass
    where pol.polrelid in ('public.purchase_orders'::regclass, 'public.purchase_order_items'::regclass)
      and pol.polname <> all (array['purchase_orders_select', 'purchase_order_items_select']))
  || '|' || (obj_description('public.next_po_number(uuid)'::regprocedure, 'pg_proc') ~ 'SECURITY DEFINER since 0491')::text,
  'purchase_order_items.purchase_order_items_delete:true,purchase_order_items.purchase_order_items_insert:true,purchase_order_items.purchase_order_items_update:true,purchase_orders.purchase_orders_insert:true,purchase_orders.purchase_orders_update:true|true',
  'C4: every new policy and next_po_number say what they are in their comments');
-- ═══ T. Recurring templates ═════════════════════════════════════════════════
-- The daily run turns a due template into a purchase order as an owner and,
-- in send mode under its cap, places it. So a template is held to the rule a
-- purchase order is written under.
select is(pg_temp.u(:stfMan, pg_temp.tpl_ins_q(:locA2, 'PO scope T1a')) || ' ' || pg_temp.u(:vwrMan, pg_temp.tpl_ins_q(:locA2, 'PO scope T1b')) || ' '
          || pg_temp.u(:mgrNoRd, pg_temp.tpl_ins_q(:locA2, 'PO scope T1c')) || ' ' || pg_temp.u(:stfManNoRd, pg_temp.tpl_ins_q(:locA2, 'PO scope T1d')),
  'err:42501 err:42501 err:42501 err:42501',
  'T1: staff and a viewer holding manage in A1, a manager without read and staff holding manage without read cannot create an auto-send template for A2');
select is(pg_temp.u(:stfMan, pg_temp.tpl_ins_q(:locA1, 'PO scope T2a')) || ' ' || pg_temp.u(:mgr, pg_temp.tpl_ins_q(:locA2, 'PO scope T2b')) || ' '
          || pg_temp.u(:vwrMan, pg_temp.tpl_ins_q(:locA1, 'PO scope T2c')) || ' ' || pg_temp.u(:vwrMan, pg_temp.tpl_ins_q(null, 'PO scope T2d')) || ' '
          || pg_temp.u(:loneMan, pg_temp.tpl_ins_q(:locA1, 'PO scope T2e')),
  'ok:1 ok:1 err:42501 ok:1 err:42501',
  'T2: staff holding manage create one for A1 and a manager for A2; the viewer holding manage only with no destination; the manage holder in no warehouse not for A1');
select is(pg_temp.u(:stfMan, pg_temp.tpl_upd_q(:tplA2, 'send_mode = ''send'', max_auto_send_cents = 100000, next_run_at = now()')) || ' '
          || pg_temp.u(:stfMan, pg_temp.tpl_upd_q(:tplA1, 'destination_location_id = ' || quote_literal(:locA2))) || ' '
          || pg_temp.u(:mgrNoRd, pg_temp.tpl_upd_q(:tplA1, 'notes = ''po scope probe''')) || ' '
          || pg_temp.u(:stfManNoRd, pg_temp.tpl_upd_q(:tplA1, 'notes = ''po scope probe''')) || ' '
          || pg_temp.u(:stfMan, pg_temp.tpl_upd_q(:tplA1, 'notes = ''po scope probe''')) || ' '
          || pg_temp.u(:own, pg_temp.tpl_upd_q(:tplA2, 'notes = ''po scope probe''')),
  'ok:0 err:42501 ok:0 ok:0 ok:1 ok:1',
  'T3: staff holding manage in A1 cannot arm A2''s template (0 rows) or point theirs at A2 (42501); without read nobody changes one; A1''s and the owner''s still work');
select is(pg_temp.u(:stfMan, pg_temp.tpl_del_q(:tplA2)) || ' ' || pg_temp.u(:mgrNoRd, pg_temp.tpl_del_q(:tplA1)) || ' '
          || pg_temp.u(:stfMan, pg_temp.tpl_del_q(:tplA1)) || ' ' || pg_temp.u(:mgr, pg_temp.tpl_del_q(:tplA2)),
  'ok:0 ok:0 ok:1 ok:1',
  'T4: staff holding manage in A1 cannot delete A2''s template, nor a manager without read any; A1''s and a manager''s deletes still work');
select is(pg_temp.u(:vwrMan, pg_temp.tpl_upd_q(:tplND, 'destination_location_id = ' || quote_literal(:locA1))) || ' '
          || pg_temp.u(:vwrMan, pg_temp.tpl_upd_q(:tplA1, 'enabled = false')) || ' '
          || pg_temp.u(:vwrMan, pg_temp.tpl_upd_q(:tplA1, 'destination_location_id = ' || quote_literal(:locOrg))),
  'err:42501 ok:0 ok:0',
  'T5: the viewer holding manage cannot point a template at their own warehouse, nor pause A1''s or point it away (0 rows: they only view A1)');

-- ═══ V. A viewer holding manage changes nothing in a warehouse they only view
-- vwrMan is assigned to A1 as a viewer, so reads A1
-- (my_warehouse_ids, the read set) and may write nowhere
-- (user_can_access_warehouse 'write'). The write policies ask write access.
select is(pg_temp.u(:vwrMan, pg_temp.status_q(:poA1, 'cancelled')) || ' ' || pg_temp.u(:vwrMan, pg_temp.status_q(:poA1, 'draft')) || ' '
          || pg_temp.u(:vwrMan, format('update public.purchase_orders set subtotal = 12345, total = 12345 where id = %L', :drA1)) || ' '
          || pg_temp.u(:vwrMan, format('update public.purchase_orders set supplier_id = %L where id = %L', :supA, :drA1)) || ' '
          || pg_temp.u(:vwrMan, format('update public.purchase_orders set po_number = %L where id = %L', 'PO-SCOPE-RENAMED', :poA1)) || ' '
          || pg_temp.u(:vwrMan, format('update public.purchase_orders set expected_at = now() + interval %L where id = %L', '9 days', :poA1)),
  'ok:0 ok:0 ok:0 ok:0 ok:0 ok:0',
  'V1: the viewer holding manage cannot cancel A1''s purchase order or send it back to draft, change a draft''s amounts or supplier, or rename or re-date one (0 rows)');
select is(pg_temp.u(:vwrMan, pg_temp.save_q(:drA1, :locA1, 'PO-SCOPE-EDIT')) || ' ' || pg_temp.u(:vwrMan, pg_temp.save_q(:drA1, null, 'PO-SCOPE-EDIT')),
  'err:P0002 err:P0002',
  'V2: nor edit A1''s draft through save_purchase_order_draft, keeping its destination or moving it to none (its row lock reads under the update policy: po_not_found)');
select is(pg_temp.u(:vwrMan, pg_temp.line_ins_q(:drA1)) || ' ' || pg_temp.u(:vwrMan, pg_temp.line_del_q(:drA1)) || ' '
          || pg_temp.u(:vwrMan, format('update public.purchase_order_items set quantity_ordered = 5 where id = %L', :lnD1)),
  'err:42501 ok:0 ok:0',
  'V3: nor add a line to A1''s draft (42501), remove its lines or change one (0 rows): the line policies ask write access to the parent''s warehouse');
select is(pg_temp.u(:vwrMan, pg_temp.tpl_upd_q(:tplA1, 'send_mode = ''send'', max_auto_send_cents = 100000, next_run_at = now()')) || ' '
          || pg_temp.u(:vwrMan, pg_temp.tpl_upd_q(:tplA1, format('supplier_id = %L', :supA))) || ' '
          || pg_temp.u(:vwrMan, pg_temp.tpl_del_q(:tplA1)),
  'ok:0 ok:0 ok:0',
  'V4: nor arm A1''s recurring template, change its supplier or delete it (0 rows)');
select is(pg_temp.u(:vwrMan, pg_temp.seen_q()) || ' ' || pg_temp.u(:vwrMan, format('select count(*)::text from public.recurring_po_templates where id = %L', :tplA1)) || ' '
          || pg_temp.u(:vwrMan, pg_temp.status_q(:poND, 'cancelled')) || ' ' || pg_temp.u(:vwrMan, pg_temp.notes_q(:poOL)) || ' '
          || pg_temp.u(:vwrMan, pg_temp.tpl_upd_q(:tplND, 'enabled = false')) || ' '
          || pg_temp.u(:stfMan, pg_temp.status_q(:poA1, 'cancelled')) || ' ' || pg_temp.u(:stfMan, pg_temp.save_q(:drA1, :locA1, 'PO-SCOPE-EDIT')) || ' '
          || pg_temp.u(:stfMan, pg_temp.tpl_upd_q(:tplA1, 'send_mode = ''send'', max_auto_send_cents = 100000, next_run_at = now()')),
  'ok:A1,D1,ND,OL ok:1 ok:1 ok:1 ok:1 ok:1 ok:saved ok:1',
  'V5 (control): the viewer still reads A1''s purchase orders and templates and still changes those with no destination or a place in no warehouse; staff holding manage in A1 still cancel, edit and arm A1''s');

-- ═══ LM. Only a manager moves a place to another warehouse ══════════════════
-- The write policies (and purchase_orders_select) read the destination's
-- warehouse from locations.warehouse_id; a Data API move of a place to
-- another warehouse needs a manager (tg_location_warehouse_move_guard).
select is(pg_temp.loc_move(:vwrMan, false, :locA1, null, :poA1) || ' | ' || pg_temp.loc_move(:vwrMan, true, :locA1, null, :poA1),
  'move:0 notes:0 cancel:0 po:ordered at:A1 | move:err:42501 notes:0 cancel:0 po:ordered at:A1',
  'LM1: the viewer holding manage, with or without locations:manage, cannot move A1''s place to no warehouse (0 rows without it; 42501 with it), so A1''s purchase order stays theirs to read only');
select is(pg_temp.loc_move(:stfMan, false, :locA2, :whA1, :poA2) || ' | ' || pg_temp.loc_move(:stfMan, true, :locA2, :whA1, :poA2) || ' | '
          || pg_temp.u_loc(:stfMan, format('update public.locations set warehouse_id = %L where id = %L', :whA2, :locA1)) || ' '
          || pg_temp.u_loc(:stfMan, format('update public.locations set warehouse_id = %L where id = %L', :whA1, :locOrg)),
  'move:0 notes:0 cancel:0 po:ordered at:A2 | move:err:42501 notes:0 cancel:0 po:ordered at:A2 | err:42501 err:42501',
  'LM2: staff holding manage in A1, with locations:manage, cannot re-home A2''s place into A1 (42501; 0 rows without the grant), nor move their own place out or a place with no warehouse in');
select is(pg_temp.u_loc(:stfMan, format('update public.locations set name = %L, notes = %L where id = %L', 'PO Scope Bin A2 renamed', 'po scope probe', :locA2)) || ' '
          || pg_temp.u_loc(:stfMan, format('update public.locations set warehouse_id = %L, name = %L where id = %L', :whA2, 'PO Scope Bin A2 resent', :locA2)) || ' '
          || pg_temp.u_loc(:stfMan, format('update public.locations set deleted_at = now() where id = %L', :locA2)) || ' '
          || pg_temp.u_loc(:stfMan, format('insert into public.locations (organization_id, warehouse_id, name, type) values (%L, %L, %L, %L)', :orgA, :whA2, 'PO Scope Bin A2 new', 'bin')),
  'ok:1 ok:1 ok:1 ok:1',
  'LM3 (control): staff holding locations:manage still rename, re-note, archive and create places, and an update that sends the same warehouse back passes');
select is(pg_temp.u(:mgr, format('update public.locations set warehouse_id = %L where id = %L', :whA1, :locA2)) || ' '
          || pg_temp.u(:own, format('update public.locations set warehouse_id = null where id = %L', :locA1)) || ' '
          || pg_temp.u(:admNoRd, format('update public.locations set warehouse_id = %L where id = %L', :whA2, :locOrg)) || ' '
          || pg_temp.u(null, format('update public.locations set warehouse_id = %L where id = %L', :whA1, :locA2), 'service_role'),
  'ok:1 ok:1 ok:1 ok:1',
  'LM4 (control): a manager, the owner and an admin still move places between warehouses, and the service role is not asked');

-- ═══ AT. PO attachments: the row and the stored file follow the purchase order
select is(pg_temp.u(:stfMan, pg_temp.att_sel_q(:attA2)) || ' ' || pg_temp.u(:mgrNoRd, pg_temp.att_sel_q(:attA2)) || ' '
          || pg_temp.u(:stfManNoRd, pg_temp.att_sel_q(:attA2)) || ' ' || pg_temp.u(:stf, pg_temp.att_sel_q(:attA2)),
  'ok:0 ok:0 ok:0 ok:0',
  'AT1: an attachment of A2''s purchase order is not read by staff in A1 (with or without manage), a manager without read or staff holding manage without read');
select is(pg_temp.u(:mgr, pg_temp.att_sel_q(:attA2)) || ' ' || pg_temp.u(:own, pg_temp.att_sel_q(:attA2)) || ' '
          || pg_temp.u(:stf, pg_temp.att_sel_q(:attA1)) || ' ' || pg_temp.u(:vwrMan, pg_temp.att_sel_q(:attA1)) || ' '
          || pg_temp.u(:loneMan, pg_temp.att_sel_q(:attA1)),
  'ok:1 ok:1 ok:1 ok:1 ok:0',
  'AT2: whoever reads the purchase order reads its attachments (a manager and the owner A2''s, staff and the viewer in A1 A1''s); the manage holder in no warehouse not A1''s');
select is(pg_temp.u(:stfMan, pg_temp.att_del_q(:attA2)) || ' ' || pg_temp.u(:mgrNoRd, pg_temp.att_del_q(:attA1)) || ' '
          || pg_temp.u(:stfMan, pg_temp.att_del_q(:attA1)) || ' ' || pg_temp.u(:mgr, pg_temp.att_del_q(:attA2)),
  'ok:0 ok:0 ok:1 ok:1',
  'AT3: staff holding manage in A1 cannot delete an attachment of A2''s purchase order, nor a manager without read any; A1''s and a manager''s still work');
select is(pg_temp.u(:stfMan, pg_temp.att_ins_q(:poA2, 'at4a.pdf')) || ' ' || pg_temp.u(:mgrNoRd, pg_temp.att_ins_q(:poA1, 'at4b.pdf')) || ' '
          || pg_temp.u(:stfManNoRd, pg_temp.att_ins_q(:poA1, 'at4c.pdf')) || ' ' || pg_temp.u(:stfMan, pg_temp.att_ins_q(:poA1, 'at4d.pdf')) || ' '
          || pg_temp.u(:vwrMan, pg_temp.att_ins_q(:poA1, 'at4e.pdf')),
  'err:42501 err:42501 err:42501 ok:1 ok:1',
  'AT4: staff holding manage in A1 cannot attach to A2''s purchase order, nor anyone without read to any; manage holders attach to a purchase order they read (as the web''s add, which reads it first)');
select is(pg_temp.u(:mgrNoRd, pg_temp.obj_sel_q(:objA2)) || ' ' || pg_temp.u(:stf, pg_temp.obj_sel_q(:objA2)) || ' '
          || pg_temp.u(:stfMan, pg_temp.obj_sel_q(:objA2)) || ' ' || pg_temp.u(:stf, pg_temp.obj_sel_q(:objA1)) || ' '
          || pg_temp.u(:mgr, pg_temp.obj_sel_q(:objA2)),
  'ok:0 ok:0 ok:0 ok:1 ok:1',
  'AT5: the stored file of A2''s purchase order is not readable by a manager without read or by staff in A1; A1''s is, and a manager reads A2''s');
select is(pg_temp.u(:stfMan, pg_temp.obj_ins_q('04910000-0000-0000-0000-0000000000a0/04910000-0000-0000-0000-0000000004a2/at6a.pdf')) || ' '
          || pg_temp.u(:stfMan, pg_temp.obj_ins_q('04910000-0000-0000-0000-0000000000a0/04910000-0000-0000-0000-0000000004a1/at6b.pdf')) || ' '
          || pg_temp.u(:stfMan, pg_temp.obj_upd_q(:objA2)) || ' ' || pg_temp.u(:stfMan, pg_temp.obj_del_q(:objA2)) || ' '
          || pg_temp.u(:mgrNoRd, pg_temp.obj_ins_q('04910000-0000-0000-0000-0000000000a0/04910000-0000-0000-0000-0000000004a1/at6c.pdf')) || ' '
          || pg_temp.u(:stfMan, pg_temp.obj_ins_q('04910000-0000-0000-0000-0000000000a0/not-a-po/at6d.pdf')) || ' '
          || pg_temp.u(:mgr, pg_temp.obj_del_q(:objA2)),
  'err:42501 ok:1 ok:0 ok:0 err:42501 err:42501 ok:1',
  'AT6: staff holding manage in A1 cannot upload to, overwrite or delete in A2''s folder, a manager without read cannot upload at all, and a name that is not a purchase order''s folder is refused (not a cast error); A1''s upload and a manager''s delete still work');

-- ═══ PS. po_status_in_org (no caller since 0364) ═══════════════════════════
select is(pg_temp.u(:mgrNoRd, format('select coalesce(public.po_status_in_org(%L, %L), %L)', :poA2, :orgA, 'null')) || ' '
          || pg_temp.u(:mgr, format('select coalesce(public.po_status_in_org(%L, %L), %L)', :poA2, :orgA, 'null')) || ' '
          || pg_temp.u(null, format('select coalesce(public.po_status_in_org(%L, %L), %L)', :poA2, :orgA, 'null'), 'service_role'),
  'err:42501 err:42501 ok:ordered',
  'PS1: members cannot ask po_status_in_org a purchase order''s status any more (EXECUTE revoked; the line guard uses po_status_for_line_write since 0364); the service role still can');

-- ═══ C (continued). The catalog of the functions and template, attachment and bucket policies
select is(
  (select string_agg(x, E'\n' order by x collate "C") from (
     select 'ledger.reverse_receipt|' || p.prosecdef::text || '|' || coalesce(p.proconfig::text, '') || '|' || coalesce(p.proacl::text, '')
            || '|' || (p.prosrc ~ '''po_not_found''' and p.prosrc ~ '''po_line_not_found''' and p.prosrc ~* 'from public\.purchase_orders')::text as x
       from pg_proc p where p.oid = to_regprocedure('ledger.reverse_receipt(uuid,text)')
     union all
     select n.nspname || '.' || p.proname || '|' || p.prosecdef::text || '|' || p.provolatile::text || '|' || coalesce(p.proconfig::text, '') || '|'
            || has_function_privilege('anon', p.oid, 'execute')::text || '|'
            || has_function_privilege('authenticated', p.oid, 'execute')::text || '|'
            || has_function_privilege('service_role', p.oid, 'execute')::text
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where p.oid in (to_regprocedure('public.tg_po_destination_write_guard()'), to_regprocedure('public.po_attachment_object_visible(text)'),
                      to_regprocedure('public.po_status_in_org(uuid,uuid)'))) s),
  E'ledger.reverse_receipt|false|{"search_path=public, extensions"}|{postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres}|true\n'
  'public.po_attachment_object_visible|false|s|{search_path=public}|false|true|true\n'
  'public.po_status_in_org|true|s|{search_path=public}|false|false|true\n'
  'public.tg_po_destination_write_guard|false|v|{search_path=public}|false|false|true',
  'C6: the reversal body stays INVOKER with its search_path and grants and now locks the purchase order; the attachment helper is INVOKER for members; po_status_in_org lost authenticated; the destination guard is an INVOKER trigger nobody executes');
select is(
  (select string_agg(x, E'\n' order by x collate "C") from (
     select c.relname || '.' || pol.polname || ':' || pol.polcmd::text || ':'
            || (case when c.relname = 'recurring_po_templates' and pol.polcmd <> 'r'
                       then coalesce(pg_get_expr(pol.polqual, pol.polrelid), 'purchase_orders:read user_can_access_warehouse') ~ 'purchase_orders:read'
                            and coalesce(pg_get_expr(pol.polqual, pol.polrelid), 'purchase_orders:read user_can_access_warehouse') ~ 'user_can_access_warehouse'
                            and coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), 'purchase_orders:read user_can_access_warehouse') ~ 'purchase_orders:read'
                            and coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), 'purchase_orders:read user_can_access_warehouse') ~ 'user_can_access_warehouse'
                     when c.relname = 'recurring_po_templates'
                       then pg_get_expr(pol.polqual, pol.polrelid) ~ 'is_org_member'
                     when c.relname = 'po_attachments'
                       then (coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '')) ~ 'FROM purchase_orders'
                            and (coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), '')) !~ 'purchase_order_in_org'
                     else coalesce(pg_get_expr(pol.polqual, pol.polrelid), 'po_attachment_object_visible') ~ 'po_attachment_object_visible'
                          and coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), 'po_attachment_object_visible') ~ 'po_attachment_object_visible'
                end)::text as x
       from pg_policy pol join pg_class c on c.oid = pol.polrelid
      where c.oid in ('public.recurring_po_templates'::regclass, 'public.po_attachments'::regclass)
         or (c.oid = 'storage.objects'::regclass and pol.polname like 'po-attachments %')
     union all
     select c.relname || '.' || t.tgname || ':'
            || (pg_get_triggerdef(t.oid) ~ ('BEFORE INSERT OR UPDATE OF destination_location_id ON public\.' || c.relname
                                            || ' FOR EACH ROW EXECUTE FUNCTION tg_po_destination_write_guard\(\)'))::text
       from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where not t.tgisinternal and t.tgfoid = to_regprocedure('public.tg_po_destination_write_guard()')) s),
  E'objects.po-attachments manage delete:d:true\n'
  'objects.po-attachments manage update:w:true\n'
  'objects.po-attachments manage write:a:true\n'
  'objects.po-attachments read:r:true\n'
  'po_attachments.po_attachments manage delete:d:true\n'
  'po_attachments.po_attachments manage insert:a:true\n'
  'po_attachments.po_attachments read:r:true\n'
  'purchase_orders.trg_po_destination_write_guard:true\n'
  'recurring_po_templates.recurring_po_templates_delete:d:true\n'
  'recurring_po_templates.recurring_po_templates_insert:a:true\n'
  'recurring_po_templates.recurring_po_templates_select:r:true\n'
  'recurring_po_templates.recurring_po_templates_update:w:true\n'
  'recurring_po_templates.trg_po_destination_write_guard:true',
  'C7: the template writes carry purchase_orders:read and the warehouse rule at write level (user_can_access_warehouse; reads stay member-wide); the attachment rows follow their purchase order (no purchase_order_in_org); the four bucket policies ask po_attachment_object_visible; the destination guard fires before an insert, or an update of destination_location_id, on both tables');
select is(
  (select string_agg(x, ',' order by x collate "C") from (
     select c.relname || '.' || pol.polname || ':' || (d.description is not null)::text as x
       from pg_policy pol join pg_class c on c.oid = pol.polrelid
       left join pg_description d on d.objoid = pol.oid and d.classoid = 'pg_policy'::regclass
      where c.oid in ('public.recurring_po_templates'::regclass, 'public.po_attachments'::regclass) and pol.polcmd <> 'r'
         or (c.oid = 'public.po_attachments'::regclass and pol.polcmd = 'r')
     union all
     select p.proname || ':' || (obj_description(p.oid, 'pg_proc') ~ '0491')::text
       from pg_proc p
      where p.oid in (to_regprocedure('public.tg_po_destination_write_guard()'), to_regprocedure('public.po_attachment_object_visible(text)'),
                      to_regprocedure('ledger.reverse_receipt(uuid,text)'))) s),
  'po_attachment_object_visible:true,po_attachments.po_attachments manage delete:true,po_attachments.po_attachments manage insert:true,po_attachments.po_attachments read:true,recurring_po_templates.recurring_po_templates_delete:true,recurring_po_templates.recurring_po_templates_insert:true,recurring_po_templates.recurring_po_templates_update:true,reverse_receipt:true,tg_po_destination_write_guard:true',
  'C8: every template, attachment policy and function 0491 changed says what it is in its comment');

-- The restated reversal is its old text plus the marked additions, each
-- present exactly once: taken out, the old md5 (0195, in ledger since 0359)
-- comes back.
create function pg_temp.strip_md5(p_fn regprocedure, p_ins text[]) returns text language plpgsql as $f$
declare v text; i text; n int := 0;
begin
  select p.prosrc into v from pg_proc p where p.oid = p_fn;
  foreach i in array p_ins loop
    n := n + 1;
    if length(v) - length(replace(v, i, '')) <> length(i) then
      return 'addition ' || n || ' not found once';
    end if;
    v := replace(v, i, '');
  end loop;
  return md5(v);
end $f$;
select is(
  pg_temp.strip_md5('ledger.reverse_receipt(uuid,text)'::regprocedure, array[
    $m$  v_n       integer;
$m$,
    $m$  -- 0491: the purchase order next, locked as post_receipt_v2 locks it
  -- and read as the caller. One the caller may not read (purchase_orders_select:
  -- membership, purchase_orders:read and, below manager, the warehouse rule)
  -- is po_not_found before anything is written, never a reversal that takes
  -- the stock back out but cannot give the line its units back or reopen
  -- the purchase order.
  perform 1 from public.purchase_orders where id = v_orig.purchase_order_id for update;
  if not found then raise exception 'po_not_found' using errcode = 'P0002'; end if;
$m$,
    $m$    -- 0491: this update runs as the caller, so row security could
    -- match no row in silence; the line gets its units back or nothing does.
    get diagnostics v_n = row_count;
    if v_n <> 1 then raise exception 'po_line_not_found' using errcode = 'P0002'; end if;
$m$]),
  '11a98ae96479445f86c303d85c9e0b8f',
  'C9: ledger.reverse_receipt is its old text (md5 11a98ae9) plus the three marked 0491 additions and nothing else');

-- The re-pins this file forces elsewhere (the ledger.* fingerprint and the
-- purchase order trigger lists other suites pin) move only by what it
-- changed: with ledger.reverse_receipt at its old md5 the ledger.*
-- fingerprint is main's at 0490 again, and without the new trigger the PO
-- triggers line is main's (both computed as those tests compute them).
select is(
  (select md5(string_agg(p.oid::regprocedure::text || '|'
                         || case when p.oid = 'ledger.reverse_receipt(uuid,text)'::regprocedure
                                 then '11a98ae96479445f86c303d85c9e0b8f'
                                 -- 0495 restates the draw engine with lines tagged
                                 -- -- pick-rack (its P1 takes them out and gets the
                                 -- 0373 body, 9c3301fe), so it is swapped back too.
                                 when p.oid = 'ledger.apply_level_delta_for(uuid,numeric,text,boolean,uuid)'::regprocedure
                                 then '9c3301fedd607398dccc72c7b4cfe371'
                                 else md5(p.prosrc) end
                         || '|' || p.prosecdef || '|' || coalesce(p.proconfig::text, '') || '|' || pg_get_userbyid(p.proowner)
                         || '|' || coalesce(p.proacl::text, ''), E'\n' order by p.oid::regprocedure::text)) || '|' || count(*)
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'ledger')
  || ' ' ||
  (select md5(string_agg(c.relname || '|' || t.tgname || '|' || t.tgfoid::regproc::text || '|' || t.tgenabled::text || '|' || t.tgtype::text,
                         E'\n' order by c.relname, t.tgname)) || '|' || count(*)
     from pg_trigger t join pg_class c on c.oid = t.tgrelid
    where not t.tgisinternal and c.relnamespace = 'public'::regnamespace and c.relname in ('purchase_orders', 'purchase_order_items')
      and t.tgname <> 'trg_po_destination_write_guard'),
  -- Re-pinned by 0505 (was 7e62f415c0fee59d829acffae47f602c|18): ledger._seal's warehouse
  -- arm gained the act-as expiry term (docket S47).
  -- Re-pinned by 0525 (was ec4bb36a9cb4a70a6515377603aef19e|18): ledger.distribute_bundle
  -- gained its lines tagged -- 0525 and the four ledger.kit_* helpers of the
  -- staff hand-out path were added (0525 S6 ties the ledger.* move to those
  -- alone).
  'daf93409213d651a5dd75e77584dc394|22 b8cf49572ed3d9556416e8d4b89a7094|4',
  'C10: ledger.* with ledger.reverse_receipt (and 0495''s draw engine) at its old text, and the PO triggers without trg_po_destination_write_guard, are main''s at 0490, so the re-pins elsewhere move by this file''s changes alone');

-- Every write policy of the three tables asks write access
-- to the destination's warehouse (user_can_access_warehouse, 'write') and
-- never the read set (my_warehouse_ids, which lists a viewer's warehouses);
-- purchase_orders_select still asks the read set, and the two member-wide
-- reads ask neither.
select is(
  (select string_agg(c.relname || '.' || pol.polname || ':'
            || ((coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || ' ' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), ''))
                ~ 'user_can_access_warehouse\(\( SELECT auth\.uid\(\) AS uid\), l\.warehouse_id, ''write''')::text || '|'
            || ((coalesce(pg_get_expr(pol.polqual, pol.polrelid), '') || ' ' || coalesce(pg_get_expr(pol.polwithcheck, pol.polrelid), ''))
                ~ 'my_warehouse_ids')::text,
          ',' order by c.relname collate "C", pol.polname collate "C")
     from pg_policy pol join pg_class c on c.oid = pol.polrelid
    where c.oid in ('public.purchase_orders'::regclass, 'public.purchase_order_items'::regclass, 'public.recurring_po_templates'::regclass)),
  'purchase_order_items.purchase_order_items_delete:true|false,purchase_order_items.purchase_order_items_insert:true|false,'
  || 'purchase_order_items.purchase_order_items_select:false|false,purchase_order_items.purchase_order_items_update:true|false,'
  || 'purchase_orders.purchase_orders_insert:true|false,purchase_orders.purchase_orders_select:false|true,'
  || 'purchase_orders.purchase_orders_update:true|false,recurring_po_templates.recurring_po_templates_delete:true|false,'
  || 'recurring_po_templates.recurring_po_templates_insert:true|false,recurring_po_templates.recurring_po_templates_select:false|false,'
  || 'recurring_po_templates.recurring_po_templates_update:true|false',
  'C11: the purchase order, line and template write policies ask write access to the warehouse and never the read set; purchase_orders_select still reads by my_warehouse_ids');

-- The place-move guard's posture and its trigger.
select is(
  (select p.prosecdef::text || '|' || p.provolatile::text || '|' || coalesce(p.proconfig::text, '') || '|'
          || has_function_privilege('anon', p.oid, 'execute')::text || '|'
          || has_function_privilege('authenticated', p.oid, 'execute')::text || '|'
          || (obj_description(p.oid, 'pg_proc') ~ '0491')::text
     from pg_proc p where p.oid = to_regprocedure('public.tg_location_warehouse_move_guard()'))
  || E'\n' ||
  (select string_agg(pg_get_triggerdef(t.oid) || '|' || t.tgenabled::text, E'\n' order by t.tgname)
     from pg_trigger t where not t.tgisinternal and t.tgfoid = to_regprocedure('public.tg_location_warehouse_move_guard()')),
  E'false|v|{search_path=public}|false|false|true\n'
  'CREATE TRIGGER trg_location_warehouse_move_guard BEFORE UPDATE OF warehouse_id ON public.locations FOR EACH ROW EXECUTE FUNCTION tg_location_warehouse_move_guard()|O',
  'C12: the place-move guard is an INVOKER trigger function nobody executes, with its search_path and a 0491 comment, fired before an update of warehouse_id on locations and nowhere else');

select * from finish();
rollback;
