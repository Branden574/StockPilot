-- supabase/tests/0211_po_attachments.test.sql
-- Proves migration 0211: po_attachments RLS — any org member reads; only
-- managers OR members granted purchase_orders:manage write; the FK-org guard
-- blocks referencing another org's PO; and the bucket is size-capped.

begin;
select plan(7);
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

\set orgA   '\'ba000000-0000-0000-0000-0000000000ba\''
\set orgB   '\'bb000000-0000-0000-0000-0000000000bb\''
\set mgr    '\'b0000000-0000-0000-0000-0000000000b1\''
\set viewer '\'b0000000-0000-0000-0000-0000000000b2\''
\set gview  '\'b0000000-0000-0000-0000-0000000000b3\''
\set poA    '\'b0000000-0000-0000-0000-00000000000a\''
\set poB    '\'b0000000-0000-0000-0000-00000000000c\''

insert into auth.users (id, email, raw_user_meta_data) values
  (:mgr, 'mgr@att.test', '{}'::jsonb),
  (:viewer, 'view@att.test', '{}'::jsonb),
  (:gview, 'gview@att.test', '{}'::jsonb);
insert into public.organizations (id, name, slug) values
  (:orgA, 'Att Org A', 'att-org-a'),
  (:orgB, 'Att Org B', 'att-org-b');
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (:orgA, :mgr, 'manager', now()),
  (:orgA, :viewer, 'viewer', now()),
  (:orgA, :gview, 'viewer', now());
insert into public.purchase_orders (id, organization_id, po_number) values
  (:poA, :orgA, 'PO-ATT-A'),
  (:poB, :orgB, 'PO-ATT-B');
-- Grant gview purchase_orders:manage via a per-user override.
insert into public.user_permission_overrides (organization_id, user_id, permission, granted)
  values (:orgA, :gview, 'purchase_orders:manage', true);

-- ── Bucket is size-capped ──────────────────────────────────────────────────
select is(
  (select file_size_limit from storage.buckets where id = 'po-attachments'),
  (15 * 1024 * 1024)::bigint,
  'po-attachments bucket has a 15MB file size limit'
);

-- ── Viewer (member, no manage) ─────────────────────────────────────────────
set local "request.jwt.claim.sub" to 'b0000000-0000-0000-0000-0000000000b2'; -- viewer
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
select throws_ok(
  $$ insert into public.po_attachments (organization_id, purchase_order_id, storage_path)
       values ('ba000000-0000-0000-0000-0000000000ba','b0000000-0000-0000-0000-00000000000a','ba000000-0000-0000-0000-0000000000ba/x/f.pdf') $$,
  '42501', null,
  'viewer without purchase_orders:manage cannot insert a po_attachment'
);
reset role;

-- ── Manager can write + read ───────────────────────────────────────────────
set local "request.jwt.claim.sub" to 'b0000000-0000-0000-0000-0000000000b1'; -- manager
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
select lives_ok(
  $$ insert into public.po_attachments (organization_id, purchase_order_id, storage_path)
       values ('ba000000-0000-0000-0000-0000000000ba','b0000000-0000-0000-0000-00000000000a','ba000000-0000-0000-0000-0000000000ba/x/mgr.pdf') $$,
  'manager can insert a po_attachment'
);
-- Cross-org FK guard: manager of orgA cannot reference orgB's PO.
select throws_ok(
  $$ insert into public.po_attachments (organization_id, purchase_order_id, storage_path)
       values ('ba000000-0000-0000-0000-0000000000ba','b0000000-0000-0000-0000-00000000000c','ba000000-0000-0000-0000-0000000000ba/x/xtenant.pdf') $$,
  '42501', null,
  'cannot attach to another org''s PO (purchase_order_in_org guard)'
);
reset role;

-- ── Granted viewer (purchase_orders:manage via override) can write ─────────
set local "request.jwt.claim.sub" to 'b0000000-0000-0000-0000-0000000000b3'; -- gview
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
select lives_ok(
  $$ insert into public.po_attachments (organization_id, purchase_order_id, storage_path)
       values ('ba000000-0000-0000-0000-0000000000ba','b0000000-0000-0000-0000-00000000000a','ba000000-0000-0000-0000-0000000000ba/x/gview.pdf') $$,
  'viewer GRANTED purchase_orders:manage can insert a po_attachment'
);
reset role;

-- ── Any org member can READ the org's attachments ──────────────────────────
set local "request.jwt.claim.sub" to 'b0000000-0000-0000-0000-0000000000b2'; -- viewer
set local "request.jwt.claim.role" to 'authenticated';
set local role to 'authenticated';
select ok(
  (select count(*) from public.po_attachments
     where organization_id = 'ba000000-0000-0000-0000-0000000000ba') >= 2,
  'a plain viewer can READ the org''s po_attachments'
);
-- …but DELETE is RLS-filtered to a no-op (the delete policy needs manage, so the
-- rows aren't visible to the viewer's DELETE — it removes nothing, no error).
delete from public.po_attachments where organization_id = 'ba000000-0000-0000-0000-0000000000ba';
select ok(
  (select count(*) from public.po_attachments
     where organization_id = 'ba000000-0000-0000-0000-0000000000ba') >= 2,
  'viewer DELETE is a no-op — rows survive (only manage can delete)'
);
reset role;

select * from finish();
rollback;
