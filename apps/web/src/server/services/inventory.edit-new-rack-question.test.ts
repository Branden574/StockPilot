import { beforeEach, describe, expect, it, vi } from 'vitest';

import { NEW_RACK_REQUIRES_CONFIRMATION } from '@stockpilot/core';

import {
  makeServiceContext,
  makeSupabaseStub,
  servedLikePostgrest,
  type SupabaseStub,
} from '@/test/supabase-mock';

/**
 * B16: "Create new rack 99?" asked on Edit item and bulk Set rack.
 *
 * New item, Add more sizes and Duplicate already ask before they create a rack
 * (inventory.new-rack-question.test.ts). Edit item and bulk Set rack placed the
 * item's stock onto the typed rack and created it when it did not exist, without
 * asking. Rule pinned here: when the CALLER ASKS (the web actions do; the phone
 * and every other caller keep their behaviour), a rack that does not exist for
 * an item with stock to place is refused BEFORE anything is written, unless the
 * request carries the person's yes. An existing rack is never asked about.
 */

vi.mock('./context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./context')>();
  return { ...actual, assertPermission: vi.fn(), assertPlanLimit: vi.fn() };
});
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({ hasAllAccess: true, writableIds: [], readableIds: [] })),
  forcedWarehouseId: vi.fn(async () => null),
  assertWarehouseAccess: vi.fn(async () => undefined),
  ForbiddenError: class extends Error {},
}));
vi.mock('./audit', () => ({
  audit: vi.fn(async () => undefined),
  auditMany: vi.fn(async (payloads: readonly unknown[]) => ({ written: payloads.length, lost: 0 })),
}));

import { ServiceError } from './context';
import { InventoryService } from './inventory';

const ORG = 'org-test';
const ITEM = 'item-1';

const RACKS = [
  { id: 'rack-17b', organization_id: ORG, warehouse_id: 'wh-1', kind: 'rack', name: '17-B', deleted_at: null },
  { id: 'rack-7b', organization_id: ORG, warehouse_id: 'wh-1', kind: 'rack', name: '7-B', deleted_at: null },
];
const WAREHOUSES = [
  { id: 'wh-1', organization_id: ORG, name: 'Warehouse A' },
  { id: 'wh-2', organization_id: ORG, name: 'DC7' },
  { id: 'wh-3', organization_id: ORG, name: 'Warehouse C' },
];

type Holding = {
  item_id: string;
  location_id: string;
  quantity: number;
  locations: { kind: string | null; type: string | null; warehouse_id: string | null };
};

function stubFor(
  opts: {
    quantity?: number;
    itemType?: string;
    bulk?: boolean;
    afterCf?: Record<string, unknown>;
    /** Holdings the placement reads (default: all the quantity, Unplaced, in wh-1). */
    holdings?: Holding[];
    /** The item rows a bulk read returns (default: ITEM in wh-1). */
    bulkRows?: Array<{ id: string; warehouse_id: string; quantity_on_hand: number }>;
  } = {},
) {
  const quantity = opts.quantity ?? 10;
  const before = {
    id: ITEM,
    organization_id: ORG,
    warehouse_id: 'wh-1',
    sku: 'SKU-1',
    name: '6 foot table',
    item_type: opts.itemType ?? 'product',
    tracking_type: 'none',
    status: 'active',
    deleted_at: null,
    quantity_on_hand: quantity,
    custom_fields: {},
  };
  let itemSelects = 0;
  return makeSupabaseStub({
    'inventory_items.select': () => {
      itemSelects += 1;
      // update(): the current row; bulkUpdate and the placement: the id rows.
      return itemSelects === 1 && !opts.bulk
        ? { data: before, error: null }
        : {
            data: (opts.bulkRows ?? [{ id: ITEM, warehouse_id: 'wh-1', quantity_on_hand: quantity }]).map(
              (r) => ({ ...r, bin_location: null }),
            ),
            error: null,
          };
    },
    'inventory_items.update': { data: { ...before, custom_fields: opts.afterCf ?? {} }, error: null },
    'item_stock_levels.select': {
      data:
        opts.holdings ??
        (quantity === 0
          ? []
          : [
              {
                item_id: ITEM,
                location_id: 'unp-1',
                quantity,
                locations: { kind: 'unplaced', type: 'other', warehouse_id: 'wh-1' },
              },
            ]),
      error: null,
    },
    'locations.select': servedLikePostgrest(RACKS),
    'locations.insert': { data: { id: 'rack-99-new' }, error: null },
    'warehouses.select': servedLikePostgrest(WAREHOUSES),
    'rpc:transfer_stock': { data: null, error: null },
    'rpc:inventory_set_rack': { data: 1, error: null },
    'categories.select': { data: null, error: null },
    'custom_field_definitions.select': { data: [], error: null },
  });
}

function writes(stub: SupabaseStub): string[] {
  return [
    ...[...stub.chainsAll.keys()].filter((k) => !k.endsWith('.select')),
    ...stub.rpcCalls.map((c) => `rpc:${c.name}`),
  ];
}

async function refusal(promise: Promise<unknown>): Promise<ServiceError> {
  const e = await promise.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(ServiceError);
  return e as ServiceError;
}

const svcOf = (stub: SupabaseStub) =>
  new InventoryService(makeServiceContext(stub.client, { role: 'admin' }) as never);

beforeEach(() => vi.clearAllMocks());

describe('InventoryService.update asks before an edit creates a rack', () => {
  const patch = { customFields: { rack_number: '99' } } as never;

  it('refuses a rack that does not exist before anything is written', async () => {
    const stub = stubFor({ afterCf: { rack_number: '99' } });
    const e = await refusal(svcOf(stub).update(ITEM, patch, { askBeforeNewRack: true }));

    expect(e.code).toBe('conflict');
    expect(e.details).toMatchObject({
      reason: NEW_RACK_REQUIRES_CONFIRMATION,
      label: '99',
      title: 'Create new rack 99?',
      canCreateRack: true,
    });
    expect(String(e.message)).toContain('99 does not exist in Warehouse A yet.');
    expect(writes(stub)).toEqual([]);
  });

  it('creates the rack and places the stock once the person confirmed it', async () => {
    const stub = stubFor({ afterCf: { rack_number: '99' } });
    await svcOf(stub).update(ITEM, patch, { askBeforeNewRack: true, confirmNewRack: true });

    expect(stub.chainArgs.get('locations.insert')?.[0]?.[0]).toMatchObject({ name: '99', kind: 'rack' });
    expect(stub.rpcCalls.some((c) => c.name === 'transfer_stock')).toBe(true);
  });

  it('never asks about a rack that exists', async () => {
    const stub = stubFor({ afterCf: { rack_number: '7', rack_row: 'B' } });
    await svcOf(stub).update(
      ITEM,
      { customFields: { rack_number: '7', rack_row: 'B' } } as never,
      { askBeforeNewRack: true },
    );

    expect(stub.chainArgs.get('locations.insert')).toBeUndefined();
    expect(stub.rpcCalls.some((c) => c.name === 'transfer_stock')).toBe(true);
  });

  it('does not ask when the item has no stock to place', async () => {
    const stub = stubFor({ quantity: 0, afterCf: { rack_number: '99' } });
    await svcOf(stub).update(ITEM, patch, { askBeforeNewRack: true });
    expect(stub.chainArgs.get('locations.insert')).toBeUndefined();
  });

  it('does not ask when the stock is split across racks: nothing would create the rack the question names', async () => {
    const rackHolding = (location_id: string, quantity: number): Holding => ({
      item_id: ITEM,
      location_id,
      quantity,
      locations: { kind: 'rack', type: 'shelf', warehouse_id: 'wh-1' },
    });
    const stub = stubFor({
      afterCf: { rack_number: '99' },
      holdings: [rackHolding('rack-17b', 6), rackHolding('rack-7b', 4)],
    });
    await svcOf(stub).update(ITEM, patch, { askBeforeNewRack: true });

    // Saved as a label only, as before the question existed: no rack, no move.
    expect(stub.chainArgs.get('locations.insert')).toBeUndefined();
    expect(stub.rpcCalls.some((c) => c.name === 'transfer_stock')).toBe(false);
  });

  it('still asks when one holding sits on a single rack, which the placement moves', async () => {
    const stub = stubFor({
      afterCf: { rack_number: '99' },
      holdings: [
        {
          item_id: ITEM,
          location_id: 'rack-17b',
          quantity: 10,
          locations: { kind: 'rack', type: 'shelf', warehouse_id: 'wh-1' },
        },
      ],
    });
    const e = await refusal(svcOf(stub).update(ITEM, patch, { askBeforeNewRack: true }));
    expect(String(e.message)).toContain('moves 10 units into it');
  });

  it('keeps its old behaviour for a caller that does not ask (the phone, imports)', async () => {
    const stub = stubFor({ afterCf: { rack_number: '99' } });
    await svcOf(stub).update(ITEM, patch);
    expect(stub.chainArgs.get('locations.insert')?.[0]?.[0]).toMatchObject({ name: '99' });
  });
});

describe('InventoryService.bulkUpdate set_rack asks before it creates a rack', () => {
  const op = { kind: 'set_rack' as const, rackNumber: '99', rackRow: null };

  it('refuses a rack that does not exist before the label or the stock is touched', async () => {
    const stub = stubFor({ bulk: true });
    const e = await refusal(svcOf(stub).bulkUpdate({ ids: [ITEM], op, askBeforeNewRack: true }));

    expect(e.code).toBe('conflict');
    expect(e.details).toMatchObject({
      reason: NEW_RACK_REQUIRES_CONFIRMATION,
      label: '99',
      title: 'Create new rack 99?',
    });
    expect(writes(stub)).toEqual([]);
  });

  it('creates the rack once confirmed', async () => {
    const stub = stubFor({ bulk: true });
    const res = await svcOf(stub).bulkUpdate({
      ids: [ITEM],
      op,
      askBeforeNewRack: true,
      confirmNewRack: true,
    });
    expect(res.ok).toBe(1);
    expect(stub.chainArgs.get('locations.insert')?.[0]?.[0]).toMatchObject({ name: '99' });
  });

  it('never asks about a rack that exists, nor when clearing the rack', async () => {
    const stub = stubFor({ bulk: true });
    await svcOf(stub).bulkUpdate({
      ids: [ITEM],
      op: { kind: 'set_rack', rackNumber: '7', rackRow: 'B' },
      askBeforeNewRack: true,
    });
    expect(stub.chainArgs.get('locations.insert')).toBeUndefined();

    const stub2 = stubFor({ bulk: true });
    await svcOf(stub2).bulkUpdate({
      ids: [ITEM],
      op: { kind: 'set_rack', rackNumber: null, rackRow: null },
      askBeforeNewRack: true,
    });
    expect(stub2.rpcCalls.some((c) => c.name === 'inventory_set_rack')).toBe(true);
  });

  const unplaced = (item_id: string, warehouse_id: string, quantity: number): Holding => ({
    item_id,
    location_id: `unp-${warehouse_id}`,
    quantity,
    locations: { kind: 'unplaced', type: 'other', warehouse_id },
  });

  it('names every warehouse the yes would create the rack in, and the units it moves', async () => {
    const stub = stubFor({
      bulk: true,
      bulkRows: [
        { id: 'item-1', warehouse_id: 'wh-1', quantity_on_hand: 10 },
        { id: 'item-2', warehouse_id: 'wh-2', quantity_on_hand: 5 },
        { id: 'item-3', warehouse_id: 'wh-3', quantity_on_hand: 2 },
      ],
      holdings: [unplaced('item-1', 'wh-1', 10), unplaced('item-2', 'wh-2', 5), unplaced('item-3', 'wh-3', 2)],
    });
    const e = await refusal(
      svcOf(stub).bulkUpdate({ ids: ['item-1', 'item-2', 'item-3'], op, askBeforeNewRack: true }),
    );
    expect(e.details).toMatchObject({ title: 'Create new rack 99?', canCreateRack: true });
    expect(String(e.message)).toContain(
      '99 does not exist in Warehouse A, DC7 and Warehouse C yet. Continuing creates it and moves 17 units into it.',
    );
    expect(writes(stub)).toEqual([]);
  });

  it('leaves out a warehouse that already has the rack, or whose stock the placement would not move', async () => {
    const rackHolding = (item_id: string, location_id: string): Holding => ({
      item_id,
      location_id,
      quantity: 3,
      locations: { kind: 'rack', type: 'shelf', warehouse_id: 'wh-3' },
    });
    const stub = stubFor({
      bulk: true,
      bulkRows: [
        { id: 'item-1', warehouse_id: 'wh-1', quantity_on_hand: 10 },
        { id: 'item-2', warehouse_id: 'wh-2', quantity_on_hand: 5 },
        { id: 'item-3', warehouse_id: 'wh-3', quantity_on_hand: 6 },
      ],
      // wh-3's item is split over two racks: the placement moves nothing there.
      holdings: [
        unplaced('item-1', 'wh-1', 10),
        unplaced('item-2', 'wh-2', 5),
        rackHolding('item-3', 'rack-a'),
        rackHolding('item-3', 'rack-b'),
      ],
    });
    const e = await refusal(
      svcOf(stub).bulkUpdate({ ids: ['item-1', 'item-2', 'item-3'], op, askBeforeNewRack: true }),
    );
    expect(String(e.message)).toContain(
      '99 does not exist in Warehouse A and DC7 yet. Continuing creates it and moves 15 units into it.',
    );
  });

  const createdIn = (stub: SupabaseStub) =>
    (stub.chainArgsAll.get('locations.insert') ?? [])
      .map((c) => (c[0]?.[0] as { warehouse_id: string }).warehouse_id)
      .sort();
  const splitHolding = (item_id: string, location_id: string, warehouse_id: string): Holding => ({
    item_id,
    location_id,
    quantity: 3,
    locations: { kind: 'rack', type: 'shelf', warehouse_id },
  });

  it('creates the rack only in the warehouses the question named, not where the stock is split', async () => {
    const stub = stubFor({
      bulk: true,
      bulkRows: [
        { id: 'item-1', warehouse_id: 'wh-1', quantity_on_hand: 10 },
        { id: 'item-2', warehouse_id: 'wh-2', quantity_on_hand: 5 },
        { id: 'item-3', warehouse_id: 'wh-3', quantity_on_hand: 6 },
      ],
      holdings: [
        unplaced('item-1', 'wh-1', 10),
        unplaced('item-2', 'wh-2', 5),
        splitHolding('item-3', 'rack-a', 'wh-3'),
        splitHolding('item-3', 'rack-b', 'wh-3'),
      ],
    });
    await svcOf(stub).bulkUpdate({
      ids: ['item-1', 'item-2', 'item-3'],
      op,
      askBeforeNewRack: true,
      confirmNewRack: true,
    });
    expect(createdIn(stub)).toEqual(['wh-1', 'wh-2']);
  });

  it('asks nothing and creates nothing in a warehouse whose only selected item is split', async () => {
    const stub = stubFor({
      bulk: true,
      bulkRows: [
        { id: 'item-1', warehouse_id: 'wh-1', quantity_on_hand: 10 },
        { id: 'item-2', warehouse_id: 'wh-2', quantity_on_hand: 6 },
      ],
      holdings: [
        { item_id: 'item-1', location_id: 'rack-17b', quantity: 10, locations: { kind: 'rack', type: 'shelf', warehouse_id: 'wh-1' } },
        splitHolding('item-2', 'rack-a', 'wh-2'),
        splitHolding('item-2', 'rack-b', 'wh-2'),
      ],
    });
    await svcOf(stub).bulkUpdate({
      ids: ['item-1', 'item-2'],
      op: { kind: 'set_rack', rackNumber: '17', rackRow: 'B' },
      askBeforeNewRack: true,
    });
    expect(createdIn(stub)).toEqual([]);
  });

  it('keeps its old behaviour for a caller that does not ask', async () => {
    const stub = stubFor({ bulk: true });
    await svcOf(stub).bulkUpdate({ ids: [ITEM], op });
    expect(stub.chainArgs.get('locations.insert')?.[0]?.[0]).toMatchObject({ name: '99' });
  });
});
