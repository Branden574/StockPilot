-- 0640_foreign_key_indexes.sql
--
-- Performance change, nothing a person sees: the same rows come back, deletes of a parent row find the rows
-- that point at it sooner. Adds 31 indexes that cover foreign keys on the large tables. Nothing is dropped. No
-- column, row, function, trigger, policy, privilege or constraint changes.
--
-- ── WHY ───────────────────────────────────────────────────────────────────
-- A foreign key with no index starting with its columns makes every delete (or key change) of a row in the
-- referenced table read the whole referencing table, to refuse the delete or to set the column to null. The parents that
-- are deleted in the app are members (every member can delete their account: one read per referencing table),
-- locations, suppliers, categories, warehouses and charters. On stock movements, items, orders, order lines and purchase
-- orders that read grows with the table. Each index below is on the key's columns and is partial (the rows that name a
-- parent) where the column may be null, so it holds only the rows the key can match.
--
-- ── ADDED ─────────────────────────────────────────────────────────────────
--   stock_movements.from_location_id  (stock_movements_from_location_id_fkey to public.locations, on delete set null)
--   stock_movements.to_location_id  (stock_movements_to_location_id_fkey to public.locations, on delete set null)
--   stock_movements.user_id  (stock_movements_user_id_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   inventory_items.category_id  (inventory_items_category_id_fkey to public.categories, on delete set null)
--   inventory_items.created_by  (inventory_items_created_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   inventory_items.deleted_by  (inventory_items_deleted_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   inventory_items.primary_location_id  (inventory_items_primary_location_id_fkey to public.locations, on delete set null)
--   inventory_items.supplier_id  (inventory_items_supplier_id_fkey to public.suppliers, on delete set null)
--   inventory_items.updated_by  (inventory_items_updated_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   order_request_lines.packed_by  (order_request_lines_packed_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   order_request_lines.picked_by  (order_request_lines_picked_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   order_requests.approved_by  (order_requests_approved_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   order_requests.assigned_delivery_by  (order_requests_assigned_delivery_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   order_requests.cancelled_by  (order_requests_cancelled_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   order_requests.completed_by  (order_requests_completed_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   order_requests.in_transit_by  (order_requests_in_transit_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   order_requests.packing_slip_generated_by  (order_requests_packing_slip_generated_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   order_requests.pick_slip_generated_by  (order_requests_pick_slip_generated_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   order_requests.picking_claimed_by  (order_requests_picking_claimed_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   order_requests.picking_completed_by  (order_requests_picking_completed_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   order_requests.staged_by  (order_requests_staged_by_fkey to public.user_profiles, on delete set null)  who-did-it, table in the four large ones
--   order_requests.replacement_for_return_id,organization_id  (order_requests_replacement_return_fkey to public.returns, on delete no action)
--   purchase_order_items.organization_id  (purchase_order_items_organization_id_fkey to public.organizations, on delete cascade)
--   receipts.reversed_receipt_id  (receipts_reversed_receipt_id_fkey to public.receipts, on delete restrict)
--   receipt_lines.item_id  (receipt_lines_item_id_fkey to public.inventory_items, on delete restrict)
--   lot_pick_events.item_id  (lot_pick_events_item_id_fkey to public.inventory_items, on delete restrict)
--   lot_pick_events.order_request_id  (lot_pick_events_order_request_id_fkey to public.order_requests, on delete set null)
--   inventory_items.charter_id  (inventory_items_charter_id_fkey to public.charters, on delete restrict)
--   inventory_items.warehouse_id,charter_id  (inventory_items_warehouse_charter_fk to public.warehouse_charters, on delete restrict)
--   purchase_orders.destination_location_id  (purchase_orders_destination_location_id_fkey to public.locations, on delete set null)
--   purchase_orders.supplier_id  (purchase_orders_supplier_id_fkey to public.suppliers, on delete set null)
-- inventory_items.warehouse_id needs no index of its own: the index on (warehouse_id, charter_id) starts with it. The
-- indexes that exist on inventory_items start with organization_id, or hold only rows with deleted_at null, which the
-- check a delete of a parent runs (a plain equality on the key) cannot use. purchase_orders.charter_id is covered by
-- purchase_orders_charter_idx. Who-did-it columns on other tables and keys on small tables are left out; the reason for
-- each is in the pull request.
--
-- ── LOCK AND BUILD TIME ───────────────────────────────────────────────────
-- A plain CREATE INDEX takes a SHARE lock on its table for the whole build: reads go on, writes wait. It is not
-- CONCURRENTLY because the CLI applies a migration inside one transaction (the 0634 precedent). That is acceptable
-- only while the tables are small: measured on a local stack with made-up rows (about 240 bytes of table per row,
-- 1,000,000 rows), six partial builds on inventory_items took about 1.2 s together, so writes wait about a quarter of a second
-- per 250,000 rows.
-- CEILING FOR THE KIT AUTHOR: the kit step refuses to apply this file when any of the 9 tables above holds more than
-- 250,000 rows and then builds the same indexes with CREATE INDEX CONCURRENTLY by hand (same names and definitions), outside
-- a transaction; after that this file only checks.
-- A prelude takes every table lock (SHARE, 9 tables) in one NOWAIT block, retrying up to 40 times with a 50 to 150 ms
-- pause that holds nothing, so the file never waits while holding one lock for another. After the 40th busy attempt it
-- ends with 55P03 and nothing is applied: run it again. lock_timeout 900ms bounds anything else; it does not bound the
-- builds.
--
-- ── STEPS ─────────────────────────────────────────────────────────────────
--   0. Preflight (55000, hint fk_indexes_preflight, nothing applied): each table and column exists; an index of one
--      of the new names, if there is one, has the definition below and is valid.
--   1. Lock prelude.
--   2. The indexes (IF NOT EXISTS) and their comments.
--   3. Post-check (55000, hint fk_indexes_postcheck): every new index exists, is valid and ready, with its definition.
--
-- ── RUNNING IT TWICE ──────────────────────────────────────────────────────
-- Safe: nothing is built the second time, the comments are replaced with the same text, the post-check passes.
--
-- ── ORDER ─────────────────────────────────────────────────────────────────
-- After 0639. Nothing depends on it. No grant rule applies: no table or function is created.

set lock_timeout = '900ms';

-- ═══ 0. Preflight ═══════════════════════════════════════════════════════════
do $pre0640$
declare
  v_bad text := '';
  r     record;
begin
  -- Reading an index definition can open the table; the read runs in a block that is always rolled back, so the
  -- file holds nothing between this check and the lock prelude.
  begin
    for r in
      select v.tbl, v.name, v.defn, v.cols, c.oid as relid, to_regclass('public.' || v.name) as idx
        from (values
      ('stock_movements', 'stock_movements_from_location_id_idx', 'CREATE INDEX stock_movements_from_location_id_idx ON public.stock_movements USING btree (from_location_id) WHERE (from_location_id IS NOT NULL)', 'from_location_id'),
      ('stock_movements', 'stock_movements_to_location_id_idx', 'CREATE INDEX stock_movements_to_location_id_idx ON public.stock_movements USING btree (to_location_id) WHERE (to_location_id IS NOT NULL)', 'to_location_id'),
      ('stock_movements', 'stock_movements_user_id_idx', 'CREATE INDEX stock_movements_user_id_idx ON public.stock_movements USING btree (user_id) WHERE (user_id IS NOT NULL)', 'user_id'),
      ('inventory_items', 'inventory_items_category_id_idx', 'CREATE INDEX inventory_items_category_id_idx ON public.inventory_items USING btree (category_id) WHERE (category_id IS NOT NULL)', 'category_id'),
      ('inventory_items', 'inventory_items_created_by_idx', 'CREATE INDEX inventory_items_created_by_idx ON public.inventory_items USING btree (created_by) WHERE (created_by IS NOT NULL)', 'created_by'),
      ('inventory_items', 'inventory_items_deleted_by_idx', 'CREATE INDEX inventory_items_deleted_by_idx ON public.inventory_items USING btree (deleted_by) WHERE (deleted_by IS NOT NULL)', 'deleted_by'),
      ('inventory_items', 'inventory_items_primary_location_id_idx', 'CREATE INDEX inventory_items_primary_location_id_idx ON public.inventory_items USING btree (primary_location_id) WHERE (primary_location_id IS NOT NULL)', 'primary_location_id'),
      ('inventory_items', 'inventory_items_supplier_id_idx', 'CREATE INDEX inventory_items_supplier_id_idx ON public.inventory_items USING btree (supplier_id) WHERE (supplier_id IS NOT NULL)', 'supplier_id'),
      ('inventory_items', 'inventory_items_updated_by_idx', 'CREATE INDEX inventory_items_updated_by_idx ON public.inventory_items USING btree (updated_by) WHERE (updated_by IS NOT NULL)', 'updated_by'),
      ('order_request_lines', 'order_request_lines_packed_by_idx', 'CREATE INDEX order_request_lines_packed_by_idx ON public.order_request_lines USING btree (packed_by) WHERE (packed_by IS NOT NULL)', 'packed_by'),
      ('order_request_lines', 'order_request_lines_picked_by_idx', 'CREATE INDEX order_request_lines_picked_by_idx ON public.order_request_lines USING btree (picked_by) WHERE (picked_by IS NOT NULL)', 'picked_by'),
      ('order_requests', 'order_requests_approved_by_idx', 'CREATE INDEX order_requests_approved_by_idx ON public.order_requests USING btree (approved_by) WHERE (approved_by IS NOT NULL)', 'approved_by'),
      ('order_requests', 'order_requests_assigned_delivery_by_idx', 'CREATE INDEX order_requests_assigned_delivery_by_idx ON public.order_requests USING btree (assigned_delivery_by) WHERE (assigned_delivery_by IS NOT NULL)', 'assigned_delivery_by'),
      ('order_requests', 'order_requests_cancelled_by_idx', 'CREATE INDEX order_requests_cancelled_by_idx ON public.order_requests USING btree (cancelled_by) WHERE (cancelled_by IS NOT NULL)', 'cancelled_by'),
      ('order_requests', 'order_requests_completed_by_idx', 'CREATE INDEX order_requests_completed_by_idx ON public.order_requests USING btree (completed_by) WHERE (completed_by IS NOT NULL)', 'completed_by'),
      ('order_requests', 'order_requests_in_transit_by_idx', 'CREATE INDEX order_requests_in_transit_by_idx ON public.order_requests USING btree (in_transit_by) WHERE (in_transit_by IS NOT NULL)', 'in_transit_by'),
      ('order_requests', 'order_requests_packing_slip_generated_by_idx', 'CREATE INDEX order_requests_packing_slip_generated_by_idx ON public.order_requests USING btree (packing_slip_generated_by) WHERE (packing_slip_generated_by IS NOT NULL)', 'packing_slip_generated_by'),
      ('order_requests', 'order_requests_pick_slip_generated_by_idx', 'CREATE INDEX order_requests_pick_slip_generated_by_idx ON public.order_requests USING btree (pick_slip_generated_by) WHERE (pick_slip_generated_by IS NOT NULL)', 'pick_slip_generated_by'),
      ('order_requests', 'order_requests_picking_claimed_by_idx', 'CREATE INDEX order_requests_picking_claimed_by_idx ON public.order_requests USING btree (picking_claimed_by) WHERE (picking_claimed_by IS NOT NULL)', 'picking_claimed_by'),
      ('order_requests', 'order_requests_picking_completed_by_idx', 'CREATE INDEX order_requests_picking_completed_by_idx ON public.order_requests USING btree (picking_completed_by) WHERE (picking_completed_by IS NOT NULL)', 'picking_completed_by'),
      ('order_requests', 'order_requests_staged_by_idx', 'CREATE INDEX order_requests_staged_by_idx ON public.order_requests USING btree (staged_by) WHERE (staged_by IS NOT NULL)', 'staged_by'),
      ('order_requests', 'order_requests_replacement_for_return_id_organization_id_idx', 'CREATE INDEX order_requests_replacement_for_return_id_organization_id_idx ON public.order_requests USING btree (replacement_for_return_id, organization_id)', 'replacement_for_return_id,organization_id'),
      ('purchase_order_items', 'purchase_order_items_organization_id_idx', 'CREATE INDEX purchase_order_items_organization_id_idx ON public.purchase_order_items USING btree (organization_id)', 'organization_id'),
      ('receipts', 'receipts_reversed_receipt_id_idx', 'CREATE INDEX receipts_reversed_receipt_id_idx ON public.receipts USING btree (reversed_receipt_id) WHERE (reversed_receipt_id IS NOT NULL)', 'reversed_receipt_id'),
      ('receipt_lines', 'receipt_lines_item_id_idx', 'CREATE INDEX receipt_lines_item_id_idx ON public.receipt_lines USING btree (item_id)', 'item_id'),
      ('lot_pick_events', 'lot_pick_events_item_id_idx', 'CREATE INDEX lot_pick_events_item_id_idx ON public.lot_pick_events USING btree (item_id)', 'item_id'),
      ('lot_pick_events', 'lot_pick_events_order_request_id_idx', 'CREATE INDEX lot_pick_events_order_request_id_idx ON public.lot_pick_events USING btree (order_request_id) WHERE (order_request_id IS NOT NULL)', 'order_request_id'),
      ('inventory_items', 'inventory_items_charter_id_idx', 'CREATE INDEX inventory_items_charter_id_idx ON public.inventory_items USING btree (charter_id) WHERE (charter_id IS NOT NULL)', 'charter_id'),
      ('inventory_items', 'inventory_items_warehouse_id_charter_id_idx', 'CREATE INDEX inventory_items_warehouse_id_charter_id_idx ON public.inventory_items USING btree (warehouse_id, charter_id)', 'warehouse_id,charter_id'),
      ('purchase_orders', 'purchase_orders_destination_location_id_idx', 'CREATE INDEX purchase_orders_destination_location_id_idx ON public.purchase_orders USING btree (destination_location_id) WHERE (destination_location_id IS NOT NULL)', 'destination_location_id'),
      ('purchase_orders', 'purchase_orders_supplier_id_idx', 'CREATE INDEX purchase_orders_supplier_id_idx ON public.purchase_orders USING btree (supplier_id) WHERE (supplier_id IS NOT NULL)', 'supplier_id')
      ) v(tbl, name, defn, cols)
        left join pg_class c on c.relnamespace = 'public'::regnamespace and c.relname = v.tbl and c.relkind in ('r', 'p')
    loop
      if r.relid is null then
        v_bad := v_bad || format(' public.%s missing;', r.tbl);
      elsif r.idx is not null and (not exists (select 1 from pg_index i where i.indexrelid = r.idx and i.indisvalid and i.indrelid = r.relid)
                                   or pg_get_indexdef(r.idx) is distinct from r.defn) then
        v_bad := v_bad || format(' %s exists but differs or is not valid;', r.name);
      elsif r.idx is null and exists (
          select 1 from unnest(string_to_array(r.cols, ',')) k(col)
           where not exists (select 1 from pg_attribute a where a.attrelid = r.relid and a.attname = k.col and not a.attisdropped)) then
        v_bad := v_bad || format(' a column of %s is missing;', r.name);
      end if;
    end loop;
    raise exception using errcode = 'XX640', message = v_bad;
  exception when sqlstate 'XX640' then
    get stacked diagnostics v_bad = message_text;
  end;
  if v_bad <> '' then
    raise exception 'fk_indexes_preflight:%', v_bad using errcode = '55000', hint = 'fk_indexes_preflight';
  end if;
end
$pre0640$;

-- ═══ 1. Lock prelude ════════════════════════════════════════════════════════
-- Inside DO because the CLI batch is not a transaction block (a top-level LOCK TABLE refuses there, 0373); the
-- locks last until the batch commits.
do $lock0640$
declare
  v_try integer := 0;
begin
  loop
    v_try := v_try + 1;
    begin
      lock table only public.inventory_items in share mode nowait;
      lock table only public.lot_pick_events in share mode nowait;
      lock table only public.order_request_lines in share mode nowait;
      lock table only public.order_requests in share mode nowait;
      lock table only public.purchase_order_items in share mode nowait;
      lock table only public.purchase_orders in share mode nowait;
      lock table only public.receipt_lines in share mode nowait;
      lock table only public.receipts in share mode nowait;
      lock table only public.stock_movements in share mode nowait;
      exit;
    exception when lock_not_available then
      if v_try >= 40 then
        raise;
      end if;
    end;
    perform pg_sleep(0.05 + random() * 0.1);
  end loop;
end
$lock0640$;

-- ═══ 2. The indexes ═════════════════════════════════════════════════════════
create index if not exists stock_movements_from_location_id_idx
  on public.stock_movements (from_location_id) where from_location_id IS NOT NULL;
comment on index public.stock_movements_from_location_id_idx is
  'Covers the foreign key stock_movements_from_location_id_fkey (from_location_id to public.locations, on delete set null), so a delete or key change of a row in public.locations finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists stock_movements_to_location_id_idx
  on public.stock_movements (to_location_id) where to_location_id IS NOT NULL;
comment on index public.stock_movements_to_location_id_idx is
  'Covers the foreign key stock_movements_to_location_id_fkey (to_location_id to public.locations, on delete set null), so a delete or key change of a row in public.locations finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists stock_movements_user_id_idx
  on public.stock_movements (user_id) where user_id IS NOT NULL;
comment on index public.stock_movements_user_id_idx is
  'Covers the foreign key stock_movements_user_id_fkey (user_id to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists inventory_items_category_id_idx
  on public.inventory_items (category_id) where category_id IS NOT NULL;
comment on index public.inventory_items_category_id_idx is
  'Covers the foreign key inventory_items_category_id_fkey (category_id to public.categories, on delete set null), so a delete or key change of a row in public.categories finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists inventory_items_created_by_idx
  on public.inventory_items (created_by) where created_by IS NOT NULL;
comment on index public.inventory_items_created_by_idx is
  'Covers the foreign key inventory_items_created_by_fkey (created_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists inventory_items_deleted_by_idx
  on public.inventory_items (deleted_by) where deleted_by IS NOT NULL;
comment on index public.inventory_items_deleted_by_idx is
  'Covers the foreign key inventory_items_deleted_by_fkey (deleted_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists inventory_items_primary_location_id_idx
  on public.inventory_items (primary_location_id) where primary_location_id IS NOT NULL;
comment on index public.inventory_items_primary_location_id_idx is
  'Covers the foreign key inventory_items_primary_location_id_fkey (primary_location_id to public.locations, on delete set null), so a delete or key change of a row in public.locations finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists inventory_items_supplier_id_idx
  on public.inventory_items (supplier_id) where supplier_id IS NOT NULL;
comment on index public.inventory_items_supplier_id_idx is
  'Covers the foreign key inventory_items_supplier_id_fkey (supplier_id to public.suppliers, on delete set null), so a delete or key change of a row in public.suppliers finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists inventory_items_updated_by_idx
  on public.inventory_items (updated_by) where updated_by IS NOT NULL;
comment on index public.inventory_items_updated_by_idx is
  'Covers the foreign key inventory_items_updated_by_fkey (updated_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists order_request_lines_packed_by_idx
  on public.order_request_lines (packed_by) where packed_by IS NOT NULL;
comment on index public.order_request_lines_packed_by_idx is
  'Covers the foreign key order_request_lines_packed_by_fkey (packed_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists order_request_lines_picked_by_idx
  on public.order_request_lines (picked_by) where picked_by IS NOT NULL;
comment on index public.order_request_lines_picked_by_idx is
  'Covers the foreign key order_request_lines_picked_by_fkey (picked_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists order_requests_approved_by_idx
  on public.order_requests (approved_by) where approved_by IS NOT NULL;
comment on index public.order_requests_approved_by_idx is
  'Covers the foreign key order_requests_approved_by_fkey (approved_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists order_requests_assigned_delivery_by_idx
  on public.order_requests (assigned_delivery_by) where assigned_delivery_by IS NOT NULL;
comment on index public.order_requests_assigned_delivery_by_idx is
  'Covers the foreign key order_requests_assigned_delivery_by_fkey (assigned_delivery_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists order_requests_cancelled_by_idx
  on public.order_requests (cancelled_by) where cancelled_by IS NOT NULL;
comment on index public.order_requests_cancelled_by_idx is
  'Covers the foreign key order_requests_cancelled_by_fkey (cancelled_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists order_requests_completed_by_idx
  on public.order_requests (completed_by) where completed_by IS NOT NULL;
comment on index public.order_requests_completed_by_idx is
  'Covers the foreign key order_requests_completed_by_fkey (completed_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists order_requests_in_transit_by_idx
  on public.order_requests (in_transit_by) where in_transit_by IS NOT NULL;
comment on index public.order_requests_in_transit_by_idx is
  'Covers the foreign key order_requests_in_transit_by_fkey (in_transit_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists order_requests_packing_slip_generated_by_idx
  on public.order_requests (packing_slip_generated_by) where packing_slip_generated_by IS NOT NULL;
comment on index public.order_requests_packing_slip_generated_by_idx is
  'Covers the foreign key order_requests_packing_slip_generated_by_fkey (packing_slip_generated_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists order_requests_pick_slip_generated_by_idx
  on public.order_requests (pick_slip_generated_by) where pick_slip_generated_by IS NOT NULL;
comment on index public.order_requests_pick_slip_generated_by_idx is
  'Covers the foreign key order_requests_pick_slip_generated_by_fkey (pick_slip_generated_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists order_requests_picking_claimed_by_idx
  on public.order_requests (picking_claimed_by) where picking_claimed_by IS NOT NULL;
comment on index public.order_requests_picking_claimed_by_idx is
  'Covers the foreign key order_requests_picking_claimed_by_fkey (picking_claimed_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists order_requests_picking_completed_by_idx
  on public.order_requests (picking_completed_by) where picking_completed_by IS NOT NULL;
comment on index public.order_requests_picking_completed_by_idx is
  'Covers the foreign key order_requests_picking_completed_by_fkey (picking_completed_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists order_requests_staged_by_idx
  on public.order_requests (staged_by) where staged_by IS NOT NULL;
comment on index public.order_requests_staged_by_idx is
  'Covers the foreign key order_requests_staged_by_fkey (staged_by to public.user_profiles, on delete set null), so a delete or key change of a row in public.user_profiles finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists order_requests_replacement_for_return_id_organization_id_idx
  on public.order_requests (replacement_for_return_id, organization_id);
comment on index public.order_requests_replacement_for_return_id_organization_id_idx is
  'Covers the foreign key order_requests_replacement_return_fkey (replacement_for_return_id,organization_id to public.returns, on delete no action), so a delete or key change of a row in public.returns finds the rows here by index and does not read the whole table.';
create index if not exists purchase_order_items_organization_id_idx
  on public.purchase_order_items (organization_id);
comment on index public.purchase_order_items_organization_id_idx is
  'Covers the foreign key purchase_order_items_organization_id_fkey (organization_id to public.organizations, on delete cascade), so a delete or key change of a row in public.organizations finds the rows here by index and does not read the whole table.';
create index if not exists receipts_reversed_receipt_id_idx
  on public.receipts (reversed_receipt_id) where reversed_receipt_id IS NOT NULL;
comment on index public.receipts_reversed_receipt_id_idx is
  'Covers the foreign key receipts_reversed_receipt_id_fkey (reversed_receipt_id to public.receipts, on delete restrict), so a delete or key change of a row in public.receipts finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists receipt_lines_item_id_idx
  on public.receipt_lines (item_id);
comment on index public.receipt_lines_item_id_idx is
  'Covers the foreign key receipt_lines_item_id_fkey (item_id to public.inventory_items, on delete restrict), so a delete or key change of a row in public.inventory_items finds the rows here by index and does not read the whole table.';
create index if not exists lot_pick_events_item_id_idx
  on public.lot_pick_events (item_id);
comment on index public.lot_pick_events_item_id_idx is
  'Covers the foreign key lot_pick_events_item_id_fkey (item_id to public.inventory_items, on delete restrict), so a delete or key change of a row in public.inventory_items finds the rows here by index and does not read the whole table.';
create index if not exists lot_pick_events_order_request_id_idx
  on public.lot_pick_events (order_request_id) where order_request_id IS NOT NULL;
comment on index public.lot_pick_events_order_request_id_idx is
  'Covers the foreign key lot_pick_events_order_request_id_fkey (order_request_id to public.order_requests, on delete set null), so a delete or key change of a row in public.order_requests finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists inventory_items_charter_id_idx
  on public.inventory_items (charter_id) where charter_id IS NOT NULL;
comment on index public.inventory_items_charter_id_idx is
  'Covers the foreign key inventory_items_charter_id_fkey (charter_id to public.charters, on delete restrict), so a delete or key change of a row in public.charters finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists inventory_items_warehouse_id_charter_id_idx
  on public.inventory_items (warehouse_id, charter_id);
comment on index public.inventory_items_warehouse_id_charter_id_idx is
  'Covers the foreign key inventory_items_warehouse_charter_fk (warehouse_id,charter_id to public.warehouse_charters, on delete restrict), so a delete or key change of a row in public.warehouse_charters finds the rows here by index and does not read the whole table.';
create index if not exists purchase_orders_destination_location_id_idx
  on public.purchase_orders (destination_location_id) where destination_location_id IS NOT NULL;
comment on index public.purchase_orders_destination_location_id_idx is
  'Covers the foreign key purchase_orders_destination_location_id_fkey (destination_location_id to public.locations, on delete set null), so a delete or key change of a row in public.locations finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';
create index if not exists purchase_orders_supplier_id_idx
  on public.purchase_orders (supplier_id) where supplier_id IS NOT NULL;
comment on index public.purchase_orders_supplier_id_idx is
  'Covers the foreign key purchase_orders_supplier_id_fkey (supplier_id to public.suppliers, on delete set null), so a delete or key change of a row in public.suppliers finds the rows here by index and does not read the whole table. Partial: only rows that name one, which is every row the key can match.';

-- ═══ 3. Post-check ══════════════════════════════════════════════════════════
do $post0640$
declare
  v_bad text := '';
  r     record;
begin
  for r in
    select v.name, v.defn, to_regclass('public.' || v.name) as idx
      from (values
        ('stock_movements', 'stock_movements_from_location_id_idx', 'CREATE INDEX stock_movements_from_location_id_idx ON public.stock_movements USING btree (from_location_id) WHERE (from_location_id IS NOT NULL)', 'from_location_id'),
        ('stock_movements', 'stock_movements_to_location_id_idx', 'CREATE INDEX stock_movements_to_location_id_idx ON public.stock_movements USING btree (to_location_id) WHERE (to_location_id IS NOT NULL)', 'to_location_id'),
        ('stock_movements', 'stock_movements_user_id_idx', 'CREATE INDEX stock_movements_user_id_idx ON public.stock_movements USING btree (user_id) WHERE (user_id IS NOT NULL)', 'user_id'),
        ('inventory_items', 'inventory_items_category_id_idx', 'CREATE INDEX inventory_items_category_id_idx ON public.inventory_items USING btree (category_id) WHERE (category_id IS NOT NULL)', 'category_id'),
        ('inventory_items', 'inventory_items_created_by_idx', 'CREATE INDEX inventory_items_created_by_idx ON public.inventory_items USING btree (created_by) WHERE (created_by IS NOT NULL)', 'created_by'),
        ('inventory_items', 'inventory_items_deleted_by_idx', 'CREATE INDEX inventory_items_deleted_by_idx ON public.inventory_items USING btree (deleted_by) WHERE (deleted_by IS NOT NULL)', 'deleted_by'),
        ('inventory_items', 'inventory_items_primary_location_id_idx', 'CREATE INDEX inventory_items_primary_location_id_idx ON public.inventory_items USING btree (primary_location_id) WHERE (primary_location_id IS NOT NULL)', 'primary_location_id'),
        ('inventory_items', 'inventory_items_supplier_id_idx', 'CREATE INDEX inventory_items_supplier_id_idx ON public.inventory_items USING btree (supplier_id) WHERE (supplier_id IS NOT NULL)', 'supplier_id'),
        ('inventory_items', 'inventory_items_updated_by_idx', 'CREATE INDEX inventory_items_updated_by_idx ON public.inventory_items USING btree (updated_by) WHERE (updated_by IS NOT NULL)', 'updated_by'),
        ('order_request_lines', 'order_request_lines_packed_by_idx', 'CREATE INDEX order_request_lines_packed_by_idx ON public.order_request_lines USING btree (packed_by) WHERE (packed_by IS NOT NULL)', 'packed_by'),
        ('order_request_lines', 'order_request_lines_picked_by_idx', 'CREATE INDEX order_request_lines_picked_by_idx ON public.order_request_lines USING btree (picked_by) WHERE (picked_by IS NOT NULL)', 'picked_by'),
        ('order_requests', 'order_requests_approved_by_idx', 'CREATE INDEX order_requests_approved_by_idx ON public.order_requests USING btree (approved_by) WHERE (approved_by IS NOT NULL)', 'approved_by'),
        ('order_requests', 'order_requests_assigned_delivery_by_idx', 'CREATE INDEX order_requests_assigned_delivery_by_idx ON public.order_requests USING btree (assigned_delivery_by) WHERE (assigned_delivery_by IS NOT NULL)', 'assigned_delivery_by'),
        ('order_requests', 'order_requests_cancelled_by_idx', 'CREATE INDEX order_requests_cancelled_by_idx ON public.order_requests USING btree (cancelled_by) WHERE (cancelled_by IS NOT NULL)', 'cancelled_by'),
        ('order_requests', 'order_requests_completed_by_idx', 'CREATE INDEX order_requests_completed_by_idx ON public.order_requests USING btree (completed_by) WHERE (completed_by IS NOT NULL)', 'completed_by'),
        ('order_requests', 'order_requests_in_transit_by_idx', 'CREATE INDEX order_requests_in_transit_by_idx ON public.order_requests USING btree (in_transit_by) WHERE (in_transit_by IS NOT NULL)', 'in_transit_by'),
        ('order_requests', 'order_requests_packing_slip_generated_by_idx', 'CREATE INDEX order_requests_packing_slip_generated_by_idx ON public.order_requests USING btree (packing_slip_generated_by) WHERE (packing_slip_generated_by IS NOT NULL)', 'packing_slip_generated_by'),
        ('order_requests', 'order_requests_pick_slip_generated_by_idx', 'CREATE INDEX order_requests_pick_slip_generated_by_idx ON public.order_requests USING btree (pick_slip_generated_by) WHERE (pick_slip_generated_by IS NOT NULL)', 'pick_slip_generated_by'),
        ('order_requests', 'order_requests_picking_claimed_by_idx', 'CREATE INDEX order_requests_picking_claimed_by_idx ON public.order_requests USING btree (picking_claimed_by) WHERE (picking_claimed_by IS NOT NULL)', 'picking_claimed_by'),
        ('order_requests', 'order_requests_picking_completed_by_idx', 'CREATE INDEX order_requests_picking_completed_by_idx ON public.order_requests USING btree (picking_completed_by) WHERE (picking_completed_by IS NOT NULL)', 'picking_completed_by'),
        ('order_requests', 'order_requests_staged_by_idx', 'CREATE INDEX order_requests_staged_by_idx ON public.order_requests USING btree (staged_by) WHERE (staged_by IS NOT NULL)', 'staged_by'),
        ('order_requests', 'order_requests_replacement_for_return_id_organization_id_idx', 'CREATE INDEX order_requests_replacement_for_return_id_organization_id_idx ON public.order_requests USING btree (replacement_for_return_id, organization_id)', 'replacement_for_return_id,organization_id'),
        ('purchase_order_items', 'purchase_order_items_organization_id_idx', 'CREATE INDEX purchase_order_items_organization_id_idx ON public.purchase_order_items USING btree (organization_id)', 'organization_id'),
        ('receipts', 'receipts_reversed_receipt_id_idx', 'CREATE INDEX receipts_reversed_receipt_id_idx ON public.receipts USING btree (reversed_receipt_id) WHERE (reversed_receipt_id IS NOT NULL)', 'reversed_receipt_id'),
        ('receipt_lines', 'receipt_lines_item_id_idx', 'CREATE INDEX receipt_lines_item_id_idx ON public.receipt_lines USING btree (item_id)', 'item_id'),
        ('lot_pick_events', 'lot_pick_events_item_id_idx', 'CREATE INDEX lot_pick_events_item_id_idx ON public.lot_pick_events USING btree (item_id)', 'item_id'),
        ('lot_pick_events', 'lot_pick_events_order_request_id_idx', 'CREATE INDEX lot_pick_events_order_request_id_idx ON public.lot_pick_events USING btree (order_request_id) WHERE (order_request_id IS NOT NULL)', 'order_request_id'),
        ('inventory_items', 'inventory_items_charter_id_idx', 'CREATE INDEX inventory_items_charter_id_idx ON public.inventory_items USING btree (charter_id) WHERE (charter_id IS NOT NULL)', 'charter_id'),
        ('inventory_items', 'inventory_items_warehouse_id_charter_id_idx', 'CREATE INDEX inventory_items_warehouse_id_charter_id_idx ON public.inventory_items USING btree (warehouse_id, charter_id)', 'warehouse_id,charter_id'),
        ('purchase_orders', 'purchase_orders_destination_location_id_idx', 'CREATE INDEX purchase_orders_destination_location_id_idx ON public.purchase_orders USING btree (destination_location_id) WHERE (destination_location_id IS NOT NULL)', 'destination_location_id'),
        ('purchase_orders', 'purchase_orders_supplier_id_idx', 'CREATE INDEX purchase_orders_supplier_id_idx ON public.purchase_orders USING btree (supplier_id) WHERE (supplier_id IS NOT NULL)', 'supplier_id')
    ) v(tbl, name, defn, cols)
  loop
    if r.idx is null then
      v_bad := v_bad || format(' %s missing;', r.name);
    elsif pg_get_indexdef(r.idx) is distinct from r.defn
          or not exists (select 1 from pg_index i where i.indexrelid = r.idx and i.indisvalid and i.indisready) then
      v_bad := v_bad || format(' %s is not as intended or not valid;', r.name);
    end if;
  end loop;
  if v_bad <> '' then
    raise exception 'fk_indexes_postcheck:%', v_bad using errcode = '55000', hint = 'fk_indexes_postcheck';
  end if;
end
$post0640$;

reset lock_timeout;
