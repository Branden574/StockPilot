-- supabase/tests/po_status_with_a_short_line.test.sql
-- pgTAP proof for migration 0633 (purchase_order_status_line_by_line).
--
-- The rule it states: a purchase order that has had something received is
-- 'received' only when EVERY line (of the order's own organization) has
-- received at least its ordered quantity; otherwise it is 'partially_received'.
-- A line received past its ordered quantity counts as complete (0285). Nothing
-- received keeps the roll-back to 'ordered' / 'expected_inbound'. A cancelled
-- order is never moved.
--
-- Before 0633 recompute_po_status compared the SUM received with the SUM
-- ordered, so 20 received on line A (ordered 10) closed an order whose line B
-- (ordered 10) had received nothing, and B could then not be received.
--
-- Method as 0349's test: everything runs as the test superuser with
-- `set local "request.jwt.claim.sub"` (has_org_role inside post_receipt_v2
-- reads auth.uid()). Ids come from pg_temp.u(kind, n): a fixed made-up uuid
-- 0fa10000-0000-0000-0000-<kind, 10 digits><n, 2 digits> (kinds: 1 org,
-- 2 user, 3 warehouse, 4 item, 5 order, 6 order line). Made-up data only.
-- Run via `supabase test db` after `supabase db reset`; begin/rollback so
-- nothing leaks.

begin;

select plan(33);

create function pg_temp.u(k int, n int) returns uuid language sql immutable as
$$ select ('0fa10000-0000-0000-0000-' || lpad(k::text, 10, '0') || lpad(n::text, 2, '0'))::uuid $$;

-- One receipt of one line (received = accepted), as the manager.
create function pg_temp.rcv(p_po uuid, p_line uuid, p_qty numeric, p_key text)
returns text language plpgsql as $$
begin
  return public.post_receipt_v2(
    p_po, pg_temp.u(3, 1),
    jsonb_build_array(jsonb_build_object(
      'po_line_id', p_line, 'qty_received', p_qty, 'qty_accepted', p_qty,
      'qty_rejected', 0, 'unit_cost', 5)),
    p_key, 'hash-' || p_key, null)::text;
end $$;

-- Reverse the one posted receipt that carries a given order line.
create function pg_temp.rev(p_line uuid) returns void language plpgsql as $$
begin
  perform public.reverse_receipt(
    (select r.id from public.receipts r
       join public.receipt_lines l on l.receipt_id = r.id
      where l.purchase_order_line_id = p_line and r.status = 'posted'
      limit 1),
    'short-line test reversal');
end $$;

create function pg_temp.st(p_po uuid) returns text language sql as
$$ select status from public.purchase_orders where id = p_po $$;
create function pg_temp.done(p_po uuid) returns boolean language sql as
$$ select received_at is not null from public.purchase_orders where id = p_po $$;

-- ══ Fixtures ═════════════════════════════════════════════════════════════
insert into auth.users (id, email, raw_user_meta_data) values
  (pg_temp.u(2, 1), 'short-line-mgr@test.local', '{}'::jsonb)
  on conflict (id) do nothing;
insert into public.organizations (id, name, slug) values
  (pg_temp.u(1, 1), 'Short Line Org',       'short-line-org'),
  (pg_temp.u(1, 2), 'Short Line Other Org', 'short-line-other-org')
  on conflict (id) do nothing;
insert into public.organization_members (organization_id, user_id, role, accepted_at) values
  (pg_temp.u(1, 1), pg_temp.u(2, 1), 'manager', now()) on conflict do nothing;
insert into public.warehouses (id, organization_id, name, code, status) values
  (pg_temp.u(3, 1), pg_temp.u(1, 1), 'Short Line Main',  'WH-SL',  'active'),
  (pg_temp.u(3, 2), pg_temp.u(1, 2), 'Short Line Other', 'WH-SLO', 'active')
  on conflict (id) do nothing;

-- Items: order n uses items n*10+1 and n*10+2 (n = 1..9); order 10 uses 1, 2;
-- item 3 belongs to the other organization.
insert into public.inventory_items
  (id, organization_id, warehouse_id, name, sku, quantity_on_hand, status)
select pg_temp.u(4, i), pg_temp.u(1, 1), pg_temp.u(3, 1),
       'Short Line Widget ' || i, 'SKU-SL-' || i, 0, 'active'
  from unnest(array[11,12,21,22,31,32,41,51,52,61,62,71,72,81,82,91,92,1,2]) i
on conflict (id) do nothing;
insert into public.inventory_items
  (id, organization_id, warehouse_id, name, sku, quantity_on_hand, status) values
  (pg_temp.u(4, 3), pg_temp.u(1, 2), pg_temp.u(3, 2), 'Short Line Other Widget', 'SKU-SL-O', 0, 'active')
  on conflict (id) do nothing;

-- Orders: 1 over on A then B;  2 exact;  3 equal totals but one short;
-- 4 single line over;  5 reversals with an over line;  6 reversal below
-- complete;  7 import-created (never ordered);  8 cancelled, all complete;
-- 9 cancelled, one line short;  10 a line of another organization under it.
insert into public.purchase_orders (id, organization_id, po_number, status, ordered_at) values
  (pg_temp.u(5, 1),  pg_temp.u(1, 1), 'PO-SL-1',  'ordered', now()),
  (pg_temp.u(5, 2),  pg_temp.u(1, 1), 'PO-SL-2',  'ordered', now()),
  (pg_temp.u(5, 3),  pg_temp.u(1, 1), 'PO-SL-3',  'ordered', now()),
  (pg_temp.u(5, 4),  pg_temp.u(1, 1), 'PO-SL-4',  'ordered', now()),
  (pg_temp.u(5, 5),  pg_temp.u(1, 1), 'PO-SL-5',  'ordered', now()),
  (pg_temp.u(5, 6),  pg_temp.u(1, 1), 'PO-SL-6',  'ordered', now()),
  (pg_temp.u(5, 10), pg_temp.u(1, 1), 'PO-SL-10', 'ordered', now())
  on conflict (id) do nothing;
insert into public.purchase_orders (id, organization_id, po_number, status, ordered_at) values
  (pg_temp.u(5, 7), pg_temp.u(1, 1), 'PO-SL-7', 'expected_inbound', null)
  on conflict (id) do nothing;
insert into public.purchase_orders (id, organization_id, po_number, status, ordered_at) values
  (pg_temp.u(5, 8), pg_temp.u(1, 1), 'PO-SL-8', 'cancelled', now()),
  (pg_temp.u(5, 9), pg_temp.u(1, 1), 'PO-SL-9', 'cancelled', now())
  on conflict (id) do nothing;

insert into public.purchase_order_items
  (id, organization_id, purchase_order_id, item_id, quantity_ordered, quantity_received, unit_cost) values
  (pg_temp.u(6, 11), pg_temp.u(1, 1), pg_temp.u(5, 1), pg_temp.u(4, 11), 10, 0, 5),
  (pg_temp.u(6, 12), pg_temp.u(1, 1), pg_temp.u(5, 1), pg_temp.u(4, 12), 10, 0, 5),
  (pg_temp.u(6, 21), pg_temp.u(1, 1), pg_temp.u(5, 2), pg_temp.u(4, 21), 10, 0, 5),
  (pg_temp.u(6, 22), pg_temp.u(1, 1), pg_temp.u(5, 2), pg_temp.u(4, 22), 10, 0, 5),
  (pg_temp.u(6, 31), pg_temp.u(1, 1), pg_temp.u(5, 3), pg_temp.u(4, 31), 10, 0, 5),
  (pg_temp.u(6, 32), pg_temp.u(1, 1), pg_temp.u(5, 3), pg_temp.u(4, 32), 10, 0, 5),
  (pg_temp.u(6, 41), pg_temp.u(1, 1), pg_temp.u(5, 4), pg_temp.u(4, 41), 10, 0, 5),
  (pg_temp.u(6, 51), pg_temp.u(1, 1), pg_temp.u(5, 5), pg_temp.u(4, 51), 10, 0, 5),
  (pg_temp.u(6, 52), pg_temp.u(1, 1), pg_temp.u(5, 5), pg_temp.u(4, 52), 10, 0, 5),
  (pg_temp.u(6, 61), pg_temp.u(1, 1), pg_temp.u(5, 6), pg_temp.u(4, 61), 10, 0, 5),
  (pg_temp.u(6, 62), pg_temp.u(1, 1), pg_temp.u(5, 6), pg_temp.u(4, 62), 10, 0, 5),
  (pg_temp.u(6, 71), pg_temp.u(1, 1), pg_temp.u(5, 7), pg_temp.u(4, 71), 10, 0, 5),
  (pg_temp.u(6, 72), pg_temp.u(1, 1), pg_temp.u(5, 7), pg_temp.u(4, 72), 10, 0, 5),
  -- cancelled orders carry their receipts already
  (pg_temp.u(6, 81), pg_temp.u(1, 1), pg_temp.u(5, 8), pg_temp.u(4, 81), 10, 10, 5),
  (pg_temp.u(6, 82), pg_temp.u(1, 1), pg_temp.u(5, 8), pg_temp.u(4, 82), 10, 12, 5),
  (pg_temp.u(6, 91), pg_temp.u(1, 1), pg_temp.u(5, 9), pg_temp.u(4, 91), 10, 20, 5),
  (pg_temp.u(6, 92), pg_temp.u(1, 1), pg_temp.u(5, 9), pg_temp.u(4, 92), 10, 0, 5),
  -- order 10: its own line, and a line of the OTHER organization under its id
  (pg_temp.u(6, 1), pg_temp.u(1, 1), pg_temp.u(5, 10), pg_temp.u(4, 1), 10, 0, 5),
  (pg_temp.u(6, 2), pg_temp.u(1, 2), pg_temp.u(5, 10), pg_temp.u(4, 3), 10, 0, 5)
  on conflict (id) do nothing;

-- Order 7 is import-created: an approved import row points at it.
insert into public.po_imports
  (organization_id, uploaded_by, source_type, file_name, file_mime_type,
   file_size, storage_path, sha256, status, approved_po_id) values
  (pg_temp.u(1, 1), pg_temp.u(2, 1), 'pdf', 'sl-7.pdf', 'application/pdf', 1024,
   'org/sl/7.pdf', repeat('c', 64), 'approved', pg_temp.u(5, 7));

set local "request.jwt.claim.sub" to '0fa10000-0000-0000-0000-000000000201';
set local "request.jwt.claim.role" to 'authenticated';

-- ══ Order 1: A over (20 of 10), B untouched ═══════════════════════════════
select pg_temp.rcv(pg_temp.u(5, 1), pg_temp.u(6, 11), 20, 'sl-1a');

select is(pg_temp.st(pg_temp.u(5, 1)), 'partially_received',
  '1: line A over-received (20 of 10) and line B untouched (0 of 10): partially_received');
select is((select received_at from public.purchase_orders where id = pg_temp.u(5, 1)), null::timestamptz,
  '2: received_at stays empty while a line is short');

-- The short line can still be received; completing it closes the order.
select lives_ok(
  $$ select pg_temp.rcv(pg_temp.u(5, 1), pg_temp.u(6, 12), 10, 'sl-1b') $$,
  '3: the short line B can still be received after line A went over');
select is(pg_temp.st(pg_temp.u(5, 1)), 'received',
  '4: B received in full (A stays over): received');
select ok(pg_temp.done(pg_temp.u(5, 1)),
  '5: received_at is set once every line is complete');
select is(public.recompute_po_status(pg_temp.u(5, 1)), 'received',
  '6: recomputing an already received order returns received and changes nothing');
select is(pg_temp.st(pg_temp.u(5, 1)), 'received',
  '7: the order is still received after the second recompute');

-- ══ Order 2: both lines exact ═════════════════════════════════════════════
select pg_temp.rcv(pg_temp.u(5, 2), pg_temp.u(6, 21), 10, 'sl-2a');
select is(pg_temp.st(pg_temp.u(5, 2)), 'partially_received',
  '8: one of two lines received exactly: partially_received');
select pg_temp.rcv(pg_temp.u(5, 2), pg_temp.u(6, 22), 10, 'sl-2b');
select is(pg_temp.st(pg_temp.u(5, 2)), 'received',
  '9: every line received exactly its ordered quantity: received');
select ok(pg_temp.done(pg_temp.u(5, 2)),
  '10: the full-receipt date is set when every line is complete');

-- ══ Order 3: equal totals (20 of 20) but one line short ═══════════════════
select pg_temp.rcv(pg_temp.u(5, 3), pg_temp.u(6, 31), 15, 'sl-3a');
select pg_temp.rcv(pg_temp.u(5, 3), pg_temp.u(6, 32), 5, 'sl-3b');
select is(pg_temp.st(pg_temp.u(5, 3)), 'partially_received',
  '11: A 15 of 10 and B 5 of 10 (totals equal): partially_received');
select ok(not pg_temp.done(pg_temp.u(5, 3)),
  '12: no full-receipt date while B is short');

-- ══ Order 4: a single line over-received (the 0285 decision) ══════════════
select pg_temp.rcv(pg_temp.u(5, 4), pg_temp.u(6, 41), 25, 'sl-4a');
select is(pg_temp.st(pg_temp.u(5, 4)), 'received',
  '13: a one-line order received past its ordered quantity is received');
select is((select quantity_received from public.purchase_order_items where id = pg_temp.u(6, 41)), 25::numeric,
  '14: the over-received quantity is kept on the line');

-- ══ Order 5: reversing the over-receipt while B is short ══════════════════
select pg_temp.rcv(pg_temp.u(5, 5), pg_temp.u(6, 51), 20, 'sl-5a');
select pg_temp.rcv(pg_temp.u(5, 5), pg_temp.u(6, 52), 5, 'sl-5b');
select is(pg_temp.st(pg_temp.u(5, 5)), 'partially_received',
  '15: A 20 of 10 and B 5 of 10: partially_received');
select pg_temp.rev(pg_temp.u(6, 51));
select is(pg_temp.st(pg_temp.u(5, 5)), 'partially_received',
  '16: A over-receipt reversed, B still has 5 received: partially_received');
select pg_temp.rev(pg_temp.u(6, 52));
select is(pg_temp.st(pg_temp.u(5, 5)), 'ordered',
  '17: everything reversed: back to the open state (ordered), as before');
select ok(not pg_temp.done(pg_temp.u(5, 5)),
  '18: received_at is clear after everything is reversed');

-- ══ Order 6: a reversal that takes a received order below complete ════════
select pg_temp.rcv(pg_temp.u(5, 6), pg_temp.u(6, 61), 10, 'sl-6a');
select pg_temp.rcv(pg_temp.u(5, 6), pg_temp.u(6, 62), 10, 'sl-6b');
select is(pg_temp.st(pg_temp.u(5, 6)), 'received',
  '19: both lines complete: received');
select pg_temp.rev(pg_temp.u(6, 62));
select is(pg_temp.st(pg_temp.u(5, 6)), 'partially_received',
  '20: reversing the receipt of B (A stays complete): partially_received');
select ok(not pg_temp.done(pg_temp.u(5, 6)),
  '21: received_at is cleared when a reversal takes the order below complete');

-- ══ Order 7: import-created order, nothing received rolls back to expected_inbound
select pg_temp.rcv(pg_temp.u(5, 7), pg_temp.u(6, 71), 20, 'sl-7a');
select is(pg_temp.st(pg_temp.u(5, 7)), 'partially_received',
  '22: import-created order, A over and B untouched: partially_received');
select pg_temp.rev(pg_temp.u(6, 71));
select is(pg_temp.st(pg_temp.u(5, 7)), 'expected_inbound',
  '23: full reversal of an import-created order restores expected_inbound');
select ok(not pg_temp.done(pg_temp.u(5, 7)),
  '24: received_at is clear after that reversal');

-- ══ Orders 8 and 9: a cancelled order is never moved ══════════════════════
select public.recompute_po_status(pg_temp.u(5, 8));
select public.recompute_po_status(pg_temp.u(5, 9));
select is(pg_temp.st(pg_temp.u(5, 8)), 'cancelled',
  '25: a cancelled order whose lines are all complete stays cancelled');
select ok(not pg_temp.done(pg_temp.u(5, 8)),
  '26: and gets no full-receipt date');
select is(pg_temp.st(pg_temp.u(5, 9)), 'cancelled',
  '27: a cancelled order with a short line stays cancelled');
select ok(not pg_temp.done(pg_temp.u(5, 9)),
  '28: and gets no full-receipt date either');

-- ══ Order 10: a short line of another organization is ignored ═════════════
select pg_temp.rcv(pg_temp.u(5, 10), pg_temp.u(6, 1), 10, 'sl-10a');
select is(pg_temp.st(pg_temp.u(5, 10)), 'received',
  '29: the order own line is complete; a short line of another organization under the same order id is ignored');
select ok(pg_temp.done(pg_temp.u(5, 10)),
  '30: and the full-receipt date is set');
select is((select quantity_received from public.purchase_order_items where id = pg_temp.u(6, 2)), 0::numeric,
  '31: the other organization line is untouched');

-- ══ Nothing here touched an order that was not asked to move ══════════════
select is(pg_temp.st(pg_temp.u(5, 3)), 'partially_received',
  '32: order 3 (still short on B) is unchanged by later receipts elsewhere');
select is(public.recompute_po_status(pg_temp.u(5, 3)), 'partially_received',
  '33: recomputing order 3 returns partially_received');

select * from finish();
rollback;
