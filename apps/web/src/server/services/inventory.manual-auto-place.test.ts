import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

/**
 * Owner request 2026-08-04: "when I create an item by hand, type a rack, and
 * enter starting quantity, the stock should be placed on that rack" — no
 * more Unplaced/awaiting-put-away chip for manually created items.
 *
 * `create()` never writes a RACK into `primary_location_id`: it stays the
 * caller's SITE, because it is read far beyond the seeding trigger (the
 * location filter, exports, pickers all assume a site). Since 2026-09-24 (owner
 * rule: no rack -> Unplaced) a stocked manual create inserts WITHOUT it, so
 * `tg_seed_initial_level` (0199) seeds the warehouse's Unplaced bucket, and the
 * site is written back as a label after the opening movement. THEN
 * `InventoryService.create()` reuses the bulk "Set rack" placement path —
 * resolve-or-create the typed rack (findOrCreateRackLocation, shared with
 * placeItemsOntoRackByName) and transferStock the seeded holding onto it.
 *
 * PO/receiving paths (`opts.awaitingFirstReceipt`), the PO-import approve
 * path (`opts.source === 'import'`), and the CSV bulk importer
 * (`opts.planSlot`) are excluded — see the guard comment in create().
 */
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({ hasAllAccess: true, readableIds: [] })),
  forcedWarehouseId: vi.fn(async () => null),
  assertWarehouseAccess: vi.fn(async () => undefined),
  ForbiddenError: class extends Error {},
}));
vi.mock('./audit', () => ({
  audit: vi.fn(async () => undefined),
  auditMany: vi.fn(async (payloads: readonly unknown[]) => ({
    written: payloads.length,
    lost: 0,
  })),
}));
vi.mock('@/lib/ai/embeddings', () => ({ embedInventoryItem: vi.fn(async () => undefined) }));

import { audit, auditMany } from './audit';
import { InventoryService } from './inventory';

const BASE = {
  name: 'Test item',
  unitCost: 0,
  retailPrice: 0,
  quantityOnHand: 5,
  reorderPoint: 0,
  reorderQuantity: 0,
  trackingType: 'none' as const,
  itemType: 'product' as const,
  customFields: {},
  status: 'active' as const,
  expiryPolicy: 'warn' as const,
  warehouseId: 'wh-1',
  binLocation: '28-A',
};

// `tg_seed_initial_level` (0199) is a real Postgres trigger — this JS mock
// never executes it, so tests that need a seeded holding for
// placeManualCreateOnRack to move stub `item_stock_levels.select` directly,
// standing in for "the trigger already ran and put 5 units at wh-1's
// Unplaced bucket" (or wherever the item's own primary_location_id pointed).
//
// `item_id` is part of the row because it is part of the SELECT: the helper
// became list-taking on 2026-08-10 (so the size-run create path could share it
// — see inventory.sized-run-auto-place.test.ts) and now attributes each holding
// to its owning item instead of assuming a single one. Holdings whose item_id
// is not one of the requested ids are ignored, so a row without it is not
// placed at all.
const SEEDED_AT_UNPLACED = {
  'item_stock_levels.select': {
    data: [{ item_id: 'item-new', location_id: 'unplaced-wh1', quantity: 5 }],
    error: null,
  },
};

function buildStub(over: Record<string, unknown> = {}) {
  return makeSupabaseStub({
    'inventory_items.select': { data: null, error: null, count: 0 },
    'organizations.select': { data: { plan: 'enterprise' }, error: null },
    'custom_field_definitions.select': { data: [], error: null },
    'inventory_items.insert': { data: { id: 'item-new' }, error: null },
    // Opening stock through the ledger: the holding, on-hand and the
    // 'initial' movement are the function's; the service writes none of them.
    'rpc:open_item_stock': (call: { args: unknown[][] }) => ({
      data: (((call.args[0]?.[0] as { p_lines?: Array<{ itemId: string }> } | undefined)?.p_lines) ?? []).map(
        (l) => ({ opened_item_id: l.itemId }),
      ),
      error: null,
    }),
    'rpc:transfer_stock': { data: null, error: null },
    ...over,
  });
}

function insertedItemRow(stub: ReturnType<typeof buildStub>) {
  return stub.chainArgs.get('inventory_items.insert')?.[0]?.[0] as Record<string, unknown>;
}

/** The lines handed to open_item_stock, across every call. */
function openedLines(stub: ReturnType<typeof buildStub>) {
  return stub.rpcCalls
    .filter((c) => c.name === 'open_item_stock')
    .flatMap((c) => (c.args as { p_lines: unknown[] }).p_lines);
}

function transferCall(stub: ReturnType<typeof buildStub>) {
  return stub.rpcCalls.find((c) => c.name === 'transfer_stock');
}

beforeEach(() => vi.clearAllMocks());

describe('InventoryService.create — manual auto-place onto a typed rack', () => {
  it('(a) existing rack matching the typed bin_location: the seeded holding transfers onto it; primary_location_id/to_location_id are UNTOUCHED', async () => {
    const stub = buildStub({
      // findOrCreateRackOrCrate's resolve step finds an existing "28-A" rack
      // in wh-1 (case-insensitive exact match) — no insert needed.
      'locations.select': { data: [{ id: 'rack-28a', name: '28-A' }], error: null },
      ...SEEDED_AT_UNPLACED,
    });
    const svc = new InventoryService(makeServiceContext(stub.client));

    const item = await svc.create({ ...BASE });

    expect(item).toEqual({ id: 'item-new', quantity_on_hand: 5, placementFailed: null });
    // The item row and its ledger entry are BYTE-IDENTICAL to pre-feature
    // behavior — no primaryLocationId was supplied, so both stay null.
    expect(insertedItemRow(stub).primary_location_id).toBeNull();
    expect(openedLines(stub)).toEqual([{ itemId: 'item-new', quantity: 5 }]);
    // No new location was minted.
    expect(stub.chainArgs.get('locations.insert')).toBeUndefined();
    // The seeded holding physically moved onto the rack via transferStock.
    const transfer = transferCall(stub);
    expect(transfer).toBeDefined();
    expect(transfer!.args).toMatchObject({
      p_item_id: 'item-new',
      p_from_location_id: 'unplaced-wh1',
      p_to_location_id: 'rack-28a',
      p_quantity: 5,
    });
    // The move's stock.transferred row goes out with the run's batched audit
    // write, not as an INSERT of its own.
    expect(vi.mocked(audit).mock.calls.map(([p]) => p.event)).not.toContain('stock.transferred');
    expect(vi.mocked(auditMany).mock.calls.flatMap(([rows]) => rows)).toContainEqual(
      expect.objectContaining({
        event: 'stock.transferred',
        entityId: 'item-new',
        before: { location_id: 'unplaced-wh1' },
        after: { location_id: 'rack-28a' },
      }),
    );
  });

  it('(b) no matching location, and the person confirmed the new rack: a rack is created (kind rack, type shelf, parsed number/row) and the seeded holding transfers there', async () => {
    const stub = buildStub({
      'locations.select': { data: [], error: null },
      'locations.insert': { data: { id: 'rack-new' }, error: null },
      ...SEEDED_AT_UNPLACED,
    });
    const svc = new InventoryService(makeServiceContext(stub.client));

    // Since 2026-10-24 a new rack is created only on the person's yes; without
    // it the create is refused first (inventory.new-rack-question.test.ts).
    const item = await svc.create({ ...BASE, confirmNewRack: true });

    expect(item).toEqual({ id: 'item-new', quantity_on_hand: 5, placementFailed: null });
    const createdLoc = stub.chainArgs.get('locations.insert')?.[0]?.[0] as Record<
      string,
      unknown
    >;
    expect(createdLoc).toMatchObject({
      name: '28-A',
      kind: 'rack',
      type: 'shelf',
      warehouse_id: 'wh-1',
      rack_number: '28',
      rack_row: 'A',
    });
    expect(insertedItemRow(stub).primary_location_id).toBeNull();
    const transfer = transferCall(stub);
    expect(transfer).toBeDefined();
    expect(transfer!.args).toMatchObject({
      p_item_id: 'item-new',
      p_from_location_id: 'unplaced-wh1',
      p_to_location_id: 'rack-new',
      p_quantity: 5,
    });
  });

  it("(c) rack resolve+create both fail: create still succeeds, no holdings read and no transfer attempted — falls back to today's (unplaced-at-site) behavior", async () => {
    const stub = buildStub({
      'locations.select': { data: [], error: null },
      'locations.insert': { data: null, error: { message: 'plan limit exceeded' } },
      ...SEEDED_AT_UNPLACED,
    });
    const svc = new InventoryService(makeServiceContext(stub.client));

    // Confirmed, so the create reaches the rack create that then fails.
    const item = await svc.create({ ...BASE, confirmNewRack: true });

    // Create still succeeds — placement is never a precondition for it — but
    // it no longer succeeds SILENTLY. The item now carries a bin_location
    // naming a rack that does not exist, with its stock still at the site, so
    // the caller is handed the sentence that sends someone to look.
    expect(item).toEqual({
      id: 'item-new',
      quantity_on_hand: 5,
      placementFailed: { rackName: '28-A', count: 1 },
    });
    expect(insertedItemRow(stub).primary_location_id).toBeNull();
    expect(openedLines(stub)).toEqual([{ itemId: 'item-new', quantity: 5 }]);
    // placeManualCreateOnRack returns BEFORE reading holdings when the rack
    // never resolved — no wasted read, no transfer.
    expect(stub.chainArgs.get('item_stock_levels.select')).toBeUndefined();
    expect(transferCall(stub)).toBeUndefined();
  });

  it('fail-soft when the transfer itself throws (rack resolves, holding is found, but transferStock errors): create still succeeds', async () => {
    const stub = buildStub({
      'locations.select': { data: [{ id: 'rack-28a', name: '28-A' }], error: null },
      ...SEEDED_AT_UNPLACED,
      'rpc:transfer_stock': { data: null, error: { message: 'insufficient_stock' } },
    });
    const svc = new InventoryService(makeServiceContext(stub.client));

    // Must NOT throw — the item was already created successfully before
    // placement ran.
    const item = await svc.create({ ...BASE });

    expect(item).toEqual({
      id: 'item-new',
      quantity_on_hand: 5,
      placementFailed: { rackName: '28-A', count: 1 },
    });
    expect(insertedItemRow(stub).primary_location_id).toBeNull();
    // The attempt was made (proving we didn't just skip it)...
    expect(transferCall(stub)).toBeDefined();
    // ...its failure never escaped create() — and it is no longer swallowed
    // either. Fail-soft was always right; fail-soft AND silent was the defect.
  });

  it('(d1) quantityOnHand = 0: no location lookup at all, even with a typed bin_location', async () => {
    const stub = buildStub();
    const svc = new InventoryService(makeServiceContext(stub.client));

    await svc.create({ ...BASE, quantityOnHand: 0 });

    expect(stub.fromCalls).not.toContain('locations');
    expect(insertedItemRow(stub).primary_location_id).toBeNull();
    // qty 0 also means nothing is opened at all.
    expect(openedLines(stub)).toEqual([]);
    expect(transferCall(stub)).toBeUndefined();
  });

  it('(d2) blank/whitespace bin_location: no location lookup at all', async () => {
    const stub = buildStub();
    const svc = new InventoryService(makeServiceContext(stub.client));

    await svc.create({ ...BASE, binLocation: '   ' });

    expect(stub.fromCalls).not.toContain('locations');
    expect(insertedItemRow(stub).primary_location_id).toBeNull();
    expect(transferCall(stub)).toBeUndefined();
  });

  it('(e) import source: unchanged behavior — no location lookup, no transfer', async () => {
    const stub = buildStub({
      'locations.select': { data: [{ id: 'rack-28a', name: '28-A' }], error: null },
      ...SEEDED_AT_UNPLACED,
    });
    const svc = new InventoryService(makeServiceContext(stub.client));

    await svc.create({ ...BASE }, { source: 'import' });

    expect(stub.fromCalls).not.toContain('locations');
    expect(insertedItemRow(stub).primary_location_id).toBeNull();
    expect(openedLines(stub)).toEqual([{ itemId: 'item-new', quantity: 5 }]);
    expect(transferCall(stub)).toBeUndefined();
  });

  it('CSV bulk import (opts.planSlot present, no source): unchanged behavior', async () => {
    const stub = buildStub({
      'locations.select': { data: [{ id: 'rack-28a', name: '28-A' }], error: null },
      ...SEEDED_AT_UNPLACED,
    });
    const svc = new InventoryService(makeServiceContext(stub.client));
    const slot = { release: vi.fn() };

    await svc.create({ ...BASE }, { planSlot: slot as unknown as never });

    expect(stub.fromCalls).not.toContain('locations');
    expect(insertedItemRow(stub).primary_location_id).toBeNull();
    expect(transferCall(stub)).toBeUndefined();
  });

  it('PO-driven path (opts.awaitingFirstReceipt): unchanged behavior, keeps its own put-away step', async () => {
    const stub = buildStub({
      'locations.select': { data: [{ id: 'rack-28a', name: '28-A' }], error: null },
      ...SEEDED_AT_UNPLACED,
    });
    const svc = new InventoryService(makeServiceContext(stub.client));

    await svc.create({ ...BASE }, { awaitingFirstReceipt: true });

    expect(stub.fromCalls).not.toContain('locations');
    expect(insertedItemRow(stub).primary_location_id).toBeNull();
    expect(transferCall(stub)).toBeUndefined();
  });

  it('an explicit primaryLocationId is a LABEL: the insert omits it (stock seeds Unplaced), it is written straight after, and auto-place moves from Unplaced', async () => {
    // Owner decision 2026-09-24: a manual create never seeds stock AT the
    // primary location (a SITE such as "Warehouse A"); that printed "Warehouse A" in the Items
    // Rack column and kept the stock out of the put-away list.
    const stub = buildStub({
      'locations.select': { data: [{ id: 'rack-28a', name: '28-A' }], error: null },
      // The trigger saw no primary location, so it seeded the Unplaced bucket.
      ...SEEDED_AT_UNPLACED,
    });
    const svc = new InventoryService(makeServiceContext(stub.client));

    await svc.create({ ...BASE, primaryLocationId: 'site-chosen-by-caller' });

    expect(insertedItemRow(stub).primary_location_id).toBeNull();
    expect(openedLines(stub)).toEqual([{ itemId: 'item-new', quantity: 5 }]);
    // The caller's choice is still recorded, as the label, and never as the rack.
    expect(stub.chainArgs.get('inventory_items.update')?.[0]?.[0]).toEqual({
      primary_location_id: 'site-chosen-by-caller',
    });
    const transfer = transferCall(stub);
    expect(transfer).toBeDefined();
    expect(transfer!.args).toMatchObject({ p_to_location_id: 'rack-28a' });
    expect(transfer!.args).not.toMatchObject({ p_from_location_id: 'site-chosen-by-caller' });
  });

  it('with no rack typed, a primaryLocationId still leaves the stock in Unplaced (no transfer anywhere)', async () => {
    const stub = buildStub({ ...SEEDED_AT_UNPLACED });
    const svc = new InventoryService(makeServiceContext(stub.client));

    await svc.create({ ...BASE, binLocation: null, primaryLocationId: 'site-chosen-by-caller' });

    expect(insertedItemRow(stub).primary_location_id).toBeNull();
    expect(openedLines(stub)).toEqual([{ itemId: 'item-new', quantity: 5 }]);
    expect(stub.chainArgs.get('inventory_items.update')?.[0]?.[0]).toEqual({
      primary_location_id: 'site-chosen-by-caller',
    });
    expect(transferCall(stub)).toBeUndefined();
  });

  it('the label is written AFTER the opening, scoped to the new item in this org, and the returned item carries it', async () => {
    const order: string[] = [];
    const stub = buildStub({
      ...SEEDED_AT_UNPLACED,
      'locations.select': { data: [{ id: 'rack-28a', name: '28-A' }], error: null },
      'rpc:open_item_stock': (call: { args: unknown[][] }) => {
        order.push('opening');
        const lines = (call.args[0]?.[0] as { p_lines?: Array<{ itemId: string }> } | undefined)?.p_lines ?? [];
        return { data: lines.map((l) => ({ opened_item_id: l.itemId })), error: null };
      },
      'inventory_items.update': () => {
        order.push('label');
        return { data: { primary_location_id: 'site-warehouse-a' }, error: null };
      },
    });
    const svc = new InventoryService(makeServiceContext(stub.client));

    const created = (await svc.create({ ...BASE, primaryLocationId: 'site-warehouse-a' })) as unknown as {
      primary_location_id: string | null;
    };

    expect(order).toEqual(['opening', 'label']);
    const args = stub.chainArgsAll.get('inventory_items.update')?.[0] ?? [];
    expect(args).toContainEqual(['id', 'item-new']);
    expect(args.some((a) => a[0] === 'organization_id')).toBe(true);
    expect(created.primary_location_id).toBe('site-warehouse-a');
  });

  it('a label write that fails never fails the create (the item and its stock are saved)', async () => {
    const stub = buildStub({
      ...SEEDED_AT_UNPLACED,
      'locations.select': { data: [{ id: 'rack-28a', name: '28-A' }], error: null },
      'inventory_items.update': { data: null, error: { message: 'permission denied for table inventory_items' } },
    });
    const svc = new InventoryService(makeServiceContext(stub.client));
    await expect(svc.create({ ...BASE, primaryLocationId: 'site-warehouse-a' })).resolves.toBeTruthy();
    expect(transferCall(stub)).toBeDefined();
  });

  it('a create with NO opening stock keeps the primary on the insert (the trigger seeds nothing) and writes no label', async () => {
    const stub = buildStub({});
    const svc = new InventoryService(makeServiceContext(stub.client));
    await svc.create({ ...BASE, quantityOnHand: 0, binLocation: null, primaryLocationId: 'site-warehouse-a' });
    expect(insertedItemRow(stub).primary_location_id).toBe('site-warehouse-a');
    expect(stub.chainArgs.get('inventory_items.update')).toBeUndefined();
    expect(openedLines(stub)).toEqual([]);
  });

  it('an IMPORT create keeps seeding at the primary location (not a manual create)', async () => {
    const stub = buildStub({});
    const svc = new InventoryService(makeServiceContext(stub.client));

    await svc.create({ ...BASE, binLocation: null, primaryLocationId: 'site-chosen-by-caller' }, { source: 'import' } as never);

    expect(insertedItemRow(stub).primary_location_id).toBe('site-chosen-by-caller');
    expect(stub.chainArgs.get('inventory_items.update')).toBeUndefined();
  });

  it('a concurrent identical-rack create (23505 on the unique index) re-resolves instead of failing; still no transfer once resolution truly fails', async () => {
    let insertCalls = 0;
    const stub = buildStub({
      // First resolve finds nothing; the insert then races and loses.
      'locations.select': { data: [], error: null },
      'locations.insert': () => {
        insertCalls += 1;
        return {
          data: null,
          error: {
            message:
              'duplicate key value violates unique constraint "locations_unique_active_name"',
            code: '23505',
          },
        };
      },
      ...SEEDED_AT_UNPLACED,
    });
    const svc = new InventoryService(makeServiceContext(stub.client));

    // Should not throw — falls back to unplaced (the retry's resolve step
    // uses the SAME canned empty-array select, so it also finds nothing and
    // this degrades to fail-soft rather than looping forever). Confirmed, so
    // the create reaches the rack create at all.
    const item = await svc.create({ ...BASE, confirmNewRack: true });
    // Degrading to fail-soft is still a placement that did not happen, and the
    // retry succeeding at NOT looping is not the same as the stock arriving.
    // This is the subtlest of the three unplaced paths — the code did
    // everything right and the outcome is still a label pointing nowhere —
    // which is exactly why it has to report like the other two.
    expect(item).toEqual({
      id: 'item-new',
      quantity_on_hand: 5,
      placementFailed: { rackName: '28-A', count: 1 },
    });
    expect(insertCalls).toBe(2); // exactly one retry, not an infinite loop
    expect(insertedItemRow(stub).primary_location_id).toBeNull();
    expect(transferCall(stub)).toBeUndefined();
  });
});
