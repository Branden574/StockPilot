-- supabase/tests/0640_foreign_key_indexes.test.sql
-- pgTAP proof for migration 0640 (a performance change: 31 indexes that cover foreign keys on the large tables; nothing is
-- dropped). Made-up data only: nothing here writes a row; begin/rollback.
--
-- I. Each new index exists, is valid and ready, and has its pinned definition (partial on "column is not null" where the column
--    may be null).
-- D. Two inventory_items indexes start with the same columns as others and are left alone on purpose (inventory_items_item_type_idx
--    and inventory_items_warehouse_idx): both are still there, valid, with their definitions; no index is dropped.
-- K. Every key the file covers now has an index that starts with its columns; the keys still without one on these tables are
--    exactly the pinned list (so a key left out stays a decision).
-- E. The database finds the rows by the new index: the plan of the check a delete of a parent row runs
--    (select ... from only child where $1 = key for key share, as a cached generic plan) names the index (the tables are
--    empty here, so the read of items by organization and item type or warehouse is shown on seeded rows in the evidence, not here).
-- C. No invalid index in schema public; the migration is recorded under its own name.
begin;

select plan(48);

-- The plan of a statement, as one text.
create function pg_temp.plan_of(p_sql text) returns text language plpgsql as $$
declare v text := ''; r record;
begin
  for r in execute 'explain (costs off) ' || p_sql loop
    v := v || (r."QUERY PLAN") || E'\n';
  end loop;
  return v;
end $$;

-- I. The new indexes
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.stock_movements_from_location_id_idx')),
  'CREATE INDEX stock_movements_from_location_id_idx ON public.stock_movements USING btree (from_location_id) WHERE (from_location_id IS NOT NULL)',
  'I: stock_movements_from_location_id_idx covers stock_movements.from_location_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.stock_movements_to_location_id_idx')),
  'CREATE INDEX stock_movements_to_location_id_idx ON public.stock_movements USING btree (to_location_id) WHERE (to_location_id IS NOT NULL)',
  'I: stock_movements_to_location_id_idx covers stock_movements.to_location_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.stock_movements_user_id_idx')),
  'CREATE INDEX stock_movements_user_id_idx ON public.stock_movements USING btree (user_id) WHERE (user_id IS NOT NULL)',
  'I: stock_movements_user_id_idx covers stock_movements.user_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.inventory_items_category_id_idx')),
  'CREATE INDEX inventory_items_category_id_idx ON public.inventory_items USING btree (category_id) WHERE (category_id IS NOT NULL)',
  'I: inventory_items_category_id_idx covers inventory_items.category_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.inventory_items_created_by_idx')),
  'CREATE INDEX inventory_items_created_by_idx ON public.inventory_items USING btree (created_by) WHERE (created_by IS NOT NULL)',
  'I: inventory_items_created_by_idx covers inventory_items.created_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.inventory_items_deleted_by_idx')),
  'CREATE INDEX inventory_items_deleted_by_idx ON public.inventory_items USING btree (deleted_by) WHERE (deleted_by IS NOT NULL)',
  'I: inventory_items_deleted_by_idx covers inventory_items.deleted_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.inventory_items_primary_location_id_idx')),
  'CREATE INDEX inventory_items_primary_location_id_idx ON public.inventory_items USING btree (primary_location_id) WHERE (primary_location_id IS NOT NULL)',
  'I: inventory_items_primary_location_id_idx covers inventory_items.primary_location_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.inventory_items_supplier_id_idx')),
  'CREATE INDEX inventory_items_supplier_id_idx ON public.inventory_items USING btree (supplier_id) WHERE (supplier_id IS NOT NULL)',
  'I: inventory_items_supplier_id_idx covers inventory_items.supplier_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.inventory_items_updated_by_idx')),
  'CREATE INDEX inventory_items_updated_by_idx ON public.inventory_items USING btree (updated_by) WHERE (updated_by IS NOT NULL)',
  'I: inventory_items_updated_by_idx covers inventory_items.updated_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.order_request_lines_packed_by_idx')),
  'CREATE INDEX order_request_lines_packed_by_idx ON public.order_request_lines USING btree (packed_by) WHERE (packed_by IS NOT NULL)',
  'I: order_request_lines_packed_by_idx covers order_request_lines.packed_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.order_request_lines_picked_by_idx')),
  'CREATE INDEX order_request_lines_picked_by_idx ON public.order_request_lines USING btree (picked_by) WHERE (picked_by IS NOT NULL)',
  'I: order_request_lines_picked_by_idx covers order_request_lines.picked_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.order_requests_approved_by_idx')),
  'CREATE INDEX order_requests_approved_by_idx ON public.order_requests USING btree (approved_by) WHERE (approved_by IS NOT NULL)',
  'I: order_requests_approved_by_idx covers order_requests.approved_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.order_requests_assigned_delivery_by_idx')),
  'CREATE INDEX order_requests_assigned_delivery_by_idx ON public.order_requests USING btree (assigned_delivery_by) WHERE (assigned_delivery_by IS NOT NULL)',
  'I: order_requests_assigned_delivery_by_idx covers order_requests.assigned_delivery_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.order_requests_cancelled_by_idx')),
  'CREATE INDEX order_requests_cancelled_by_idx ON public.order_requests USING btree (cancelled_by) WHERE (cancelled_by IS NOT NULL)',
  'I: order_requests_cancelled_by_idx covers order_requests.cancelled_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.order_requests_completed_by_idx')),
  'CREATE INDEX order_requests_completed_by_idx ON public.order_requests USING btree (completed_by) WHERE (completed_by IS NOT NULL)',
  'I: order_requests_completed_by_idx covers order_requests.completed_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.order_requests_in_transit_by_idx')),
  'CREATE INDEX order_requests_in_transit_by_idx ON public.order_requests USING btree (in_transit_by) WHERE (in_transit_by IS NOT NULL)',
  'I: order_requests_in_transit_by_idx covers order_requests.in_transit_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.order_requests_packing_slip_generated_by_idx')),
  'CREATE INDEX order_requests_packing_slip_generated_by_idx ON public.order_requests USING btree (packing_slip_generated_by) WHERE (packing_slip_generated_by IS NOT NULL)',
  'I: order_requests_packing_slip_generated_by_idx covers order_requests.packing_slip_generated_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.order_requests_pick_slip_generated_by_idx')),
  'CREATE INDEX order_requests_pick_slip_generated_by_idx ON public.order_requests USING btree (pick_slip_generated_by) WHERE (pick_slip_generated_by IS NOT NULL)',
  'I: order_requests_pick_slip_generated_by_idx covers order_requests.pick_slip_generated_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.order_requests_picking_claimed_by_idx')),
  'CREATE INDEX order_requests_picking_claimed_by_idx ON public.order_requests USING btree (picking_claimed_by) WHERE (picking_claimed_by IS NOT NULL)',
  'I: order_requests_picking_claimed_by_idx covers order_requests.picking_claimed_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.order_requests_picking_completed_by_idx')),
  'CREATE INDEX order_requests_picking_completed_by_idx ON public.order_requests USING btree (picking_completed_by) WHERE (picking_completed_by IS NOT NULL)',
  'I: order_requests_picking_completed_by_idx covers order_requests.picking_completed_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.order_requests_staged_by_idx')),
  'CREATE INDEX order_requests_staged_by_idx ON public.order_requests USING btree (staged_by) WHERE (staged_by IS NOT NULL)',
  'I: order_requests_staged_by_idx covers order_requests.staged_by');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.order_requests_replacement_for_return_id_organization_id_idx')),
  'CREATE INDEX order_requests_replacement_for_return_id_organization_id_idx ON public.order_requests USING btree (replacement_for_return_id, organization_id)',
  'I: order_requests_replacement_for_return_id_organization_id_idx covers order_requests.replacement_for_return_id,organization_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.purchase_order_items_organization_id_idx')),
  'CREATE INDEX purchase_order_items_organization_id_idx ON public.purchase_order_items USING btree (organization_id)',
  'I: purchase_order_items_organization_id_idx covers purchase_order_items.organization_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.receipts_reversed_receipt_id_idx')),
  'CREATE INDEX receipts_reversed_receipt_id_idx ON public.receipts USING btree (reversed_receipt_id) WHERE (reversed_receipt_id IS NOT NULL)',
  'I: receipts_reversed_receipt_id_idx covers receipts.reversed_receipt_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.receipt_lines_item_id_idx')),
  'CREATE INDEX receipt_lines_item_id_idx ON public.receipt_lines USING btree (item_id)',
  'I: receipt_lines_item_id_idx covers receipt_lines.item_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.lot_pick_events_item_id_idx')),
  'CREATE INDEX lot_pick_events_item_id_idx ON public.lot_pick_events USING btree (item_id)',
  'I: lot_pick_events_item_id_idx covers lot_pick_events.item_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.lot_pick_events_order_request_id_idx')),
  'CREATE INDEX lot_pick_events_order_request_id_idx ON public.lot_pick_events USING btree (order_request_id) WHERE (order_request_id IS NOT NULL)',
  'I: lot_pick_events_order_request_id_idx covers lot_pick_events.order_request_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.inventory_items_charter_id_idx')),
  'CREATE INDEX inventory_items_charter_id_idx ON public.inventory_items USING btree (charter_id) WHERE (charter_id IS NOT NULL)',
  'I: inventory_items_charter_id_idx covers inventory_items.charter_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.inventory_items_warehouse_id_charter_id_idx')),
  'CREATE INDEX inventory_items_warehouse_id_charter_id_idx ON public.inventory_items USING btree (warehouse_id, charter_id)',
  'I: inventory_items_warehouse_id_charter_id_idx covers inventory_items.warehouse_id,charter_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.purchase_orders_destination_location_id_idx')),
  'CREATE INDEX purchase_orders_destination_location_id_idx ON public.purchase_orders USING btree (destination_location_id) WHERE (destination_location_id IS NOT NULL)',
  'I: purchase_orders_destination_location_id_idx covers purchase_orders.destination_location_id');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.purchase_orders_supplier_id_idx')),
  'CREATE INDEX purchase_orders_supplier_id_idx ON public.purchase_orders USING btree (supplier_id) WHERE (supplier_id IS NOT NULL)',
  'I: purchase_orders_supplier_id_idx covers purchase_orders.supplier_id');

-- D. The two indexes that stay
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.inventory_items_item_type_idx')), 'CREATE INDEX inventory_items_item_type_idx ON public.inventory_items USING btree (organization_id, item_type) WHERE (deleted_at IS NULL)', 'D: inventory_items_item_type_idx is still there, valid, with its definition');
select is((select case when i.indisvalid and i.indisready then pg_get_indexdef(i.indexrelid) end from pg_index i where i.indexrelid = to_regclass('public.inventory_items_warehouse_idx')), 'CREATE INDEX inventory_items_warehouse_idx ON public.inventory_items USING btree (organization_id, warehouse_id) WHERE (deleted_at IS NULL)', 'D: inventory_items_warehouse_idx is still there, valid, with its definition');

-- K. The keys
select is((select count(*)::int from (values
  ('stock_movements', 'from_location_id'),
  ('stock_movements', 'to_location_id'),
  ('stock_movements', 'user_id'),
  ('inventory_items', 'category_id'),
  ('inventory_items', 'created_by'),
  ('inventory_items', 'deleted_by'),
  ('inventory_items', 'primary_location_id'),
  ('inventory_items', 'supplier_id'),
  ('inventory_items', 'updated_by'),
  ('order_request_lines', 'packed_by'),
  ('order_request_lines', 'picked_by'),
  ('order_requests', 'approved_by'),
  ('order_requests', 'assigned_delivery_by'),
  ('order_requests', 'cancelled_by'),
  ('order_requests', 'completed_by'),
  ('order_requests', 'in_transit_by'),
  ('order_requests', 'packing_slip_generated_by'),
  ('order_requests', 'pick_slip_generated_by'),
  ('order_requests', 'picking_claimed_by'),
  ('order_requests', 'picking_completed_by'),
  ('order_requests', 'staged_by'),
  ('order_requests', 'replacement_for_return_id,organization_id'),
  ('purchase_order_items', 'organization_id'),
  ('receipts', 'reversed_receipt_id'),
  ('receipt_lines', 'item_id'),
  ('lot_pick_events', 'item_id'),
  ('lot_pick_events', 'order_request_id'),
  ('inventory_items', 'charter_id'),
  ('inventory_items', 'warehouse_id,charter_id'),
  ('purchase_orders', 'destination_location_id'),
  ('purchase_orders', 'supplier_id')
) k(tbl, cols)
 where not exists (
   select 1
     from pg_constraint f join pg_class c on c.oid = f.conrelid and c.relnamespace = 'public'::regnamespace and c.relname = k.tbl
          join pg_index i on i.indrelid = c.oid and i.indisvalid
    where f.contype = 'f'
      and (select string_agg(a.attname, ',' order by u.o) from unnest(f.conkey) with ordinality u(n, o) join pg_attribute a on a.attrelid = f.conrelid and a.attnum = u.n) = k.cols
      and i.indnkeyatts >= cardinality(f.conkey)
      and (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(f.conkey)] @> f.conkey::int2[]
      and (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(f.conkey)] <@ f.conkey::int2[])), 0,
  'K1: every key this file covers has a valid index that starts with its columns');
select is((select string_agg(x, ' ' order by x collate "C") from (
   select c.relname || ':' || (select string_agg(a.attname, ',' order by u.o) from unnest(f.conkey) with ordinality u(n, o) join pg_attribute a on a.attrelid = f.conrelid and a.attnum = u.n) as x
   from pg_constraint f join pg_class c on c.oid = f.conrelid and c.relnamespace = 'public'::regnamespace and c.relname in ('inventory_items', 'lot_pick_events', 'order_request_lines', 'order_requests', 'purchase_order_items', 'purchase_orders', 'receipt_lines', 'receipts', 'stock_movements')
  where f.contype = 'f'
    and not exists (select 1 from pg_index i where i.indrelid = c.oid and i.indisvalid and i.indnkeyatts >= cardinality(f.conkey)
      and (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(f.conkey)] @> f.conkey::int2[]
      and (string_to_array(i.indkey::text, ' ')::int2[])[1:cardinality(f.conkey)] <@ f.conkey::int2[])) s),
  'lot_pick_events:picked_by purchase_orders:created_by purchase_orders:updated_by receipts:received_by',
  'K2: the keys on these tables still without an index are the ones this file leaves out, and no others');

-- E. The plans
set local enable_seqscan = off;
set local plan_cache_mode = force_generic_plan;
prepare ri_stock_movements_from_location_id(uuid) as select 1 from only public.stock_movements x where $1 operator(pg_catalog.=) from_location_id for key share of x;
select ok(pg_temp.plan_of('execute ri_stock_movements_from_location_id(''00000000-0000-0000-0000-000000000000'')') like '%stock_movements_from_location_id_idx%', 'E: the check for a delete of a parent row reads stock_movements.from_location_id by stock_movements_from_location_id_idx (cached generic plan)');
prepare ri_inventory_items_category_id(uuid) as select 1 from only public.inventory_items x where $1 operator(pg_catalog.=) category_id for key share of x;
select ok(pg_temp.plan_of('execute ri_inventory_items_category_id(''00000000-0000-0000-0000-000000000000'')') like '%inventory_items_category_id_idx%', 'E: the check for a delete of a parent row reads inventory_items.category_id by inventory_items_category_id_idx (cached generic plan)');
prepare ri_order_requests_approved_by(uuid) as select 1 from only public.order_requests x where $1 operator(pg_catalog.=) approved_by for key share of x;
select ok(pg_temp.plan_of('execute ri_order_requests_approved_by(''00000000-0000-0000-0000-000000000000'')') like '%order_requests_approved_by_idx%', 'E: the check for a delete of a parent row reads order_requests.approved_by by order_requests_approved_by_idx (cached generic plan)');
prepare ri_receipt_lines_item_id(uuid) as select 1 from only public.receipt_lines x where $1 operator(pg_catalog.=) item_id for key share of x;
select ok(pg_temp.plan_of('execute ri_receipt_lines_item_id(''00000000-0000-0000-0000-000000000000'')') like '%receipt_lines_item_id_idx%', 'E: the check for a delete of a parent row reads receipt_lines.item_id by receipt_lines_item_id_idx (cached generic plan)');
prepare ri_lot_pick_events_order_request_id(uuid) as select 1 from only public.lot_pick_events x where $1 operator(pg_catalog.=) order_request_id for key share of x;
select ok(pg_temp.plan_of('execute ri_lot_pick_events_order_request_id(''00000000-0000-0000-0000-000000000000'')') like '%lot_pick_events_order_request_id_idx%', 'E: the check for a delete of a parent row reads lot_pick_events.order_request_id by lot_pick_events_order_request_id_idx (cached generic plan)');
prepare ri_order_request_lines_picked_by(uuid) as select 1 from only public.order_request_lines x where $1 operator(pg_catalog.=) picked_by for key share of x;
select ok(pg_temp.plan_of('execute ri_order_request_lines_picked_by(''00000000-0000-0000-0000-000000000000'')') like '%order_request_lines_picked_by_idx%', 'E: the check for a delete of a parent row reads order_request_lines.picked_by by order_request_lines_picked_by_idx (cached generic plan)');
prepare ri_receipts_reversed_receipt_id(uuid) as select 1 from only public.receipts x where $1 operator(pg_catalog.=) reversed_receipt_id for key share of x;
select ok(pg_temp.plan_of('execute ri_receipts_reversed_receipt_id(''00000000-0000-0000-0000-000000000000'')') like '%receipts_reversed_receipt_id_idx%', 'E: the check for a delete of a parent row reads receipts.reversed_receipt_id by receipts_reversed_receipt_id_idx (cached generic plan)');
prepare ri_inventory_items_charter_id(uuid) as select 1 from only public.inventory_items x where $1 operator(pg_catalog.=) charter_id for key share of x;
select ok(pg_temp.plan_of('execute ri_inventory_items_charter_id(''00000000-0000-0000-0000-000000000000'')') like '%inventory_items_charter_id_idx%', 'E: the check for a delete of a parent row reads inventory_items.charter_id by inventory_items_charter_id_idx (cached generic plan)');
prepare ri_inventory_items_warehouse_id(uuid) as select 1 from only public.inventory_items x where $1 operator(pg_catalog.=) warehouse_id for key share of x;
select ok(pg_temp.plan_of('execute ri_inventory_items_warehouse_id(''00000000-0000-0000-0000-000000000000'')') like '%inventory_items_warehouse_id_charter_id_idx%', 'E: the check for a delete of a parent row reads inventory_items.warehouse_id by inventory_items_warehouse_id_charter_id_idx (cached generic plan)');
prepare ri_purchase_orders_supplier_id(uuid) as select 1 from only public.purchase_orders x where $1 operator(pg_catalog.=) supplier_id for key share of x;
select ok(pg_temp.plan_of('execute ri_purchase_orders_supplier_id(''00000000-0000-0000-0000-000000000000'')') like '%purchase_orders_supplier_id_idx%', 'E: the check for a delete of a parent row reads purchase_orders.supplier_id by purchase_orders_supplier_id_idx (cached generic plan)');
prepare ri_purchase_orders_destination_location_id(uuid) as select 1 from only public.purchase_orders x where $1 operator(pg_catalog.=) destination_location_id for key share of x;
select ok(pg_temp.plan_of('execute ri_purchase_orders_destination_location_id(''00000000-0000-0000-0000-000000000000'')') like '%purchase_orders_destination_location_id_idx%', 'E: the check for a delete of a parent row reads purchase_orders.destination_location_id by purchase_orders_destination_location_id_idx (cached generic plan)');

-- C. The set
select is((select count(*)::int from pg_index i join pg_class c on c.oid = i.indrelid where c.relnamespace = 'public'::regnamespace and not i.indisvalid), 0, 'C1: no invalid index in schema public'); 
select ok(exists (select 1 from supabase_migrations.schema_migrations where name = 'foreign_key_indexes'), 'C2: the migration is recorded under its own name');

select * from finish();
rollback;
