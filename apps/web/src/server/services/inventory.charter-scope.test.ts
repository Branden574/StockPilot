import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CHARTER_NOT_YOURS_COPY } from '@stockpilot/core';

import { callArgs, makeServiceContext, makeSupabaseStub, type SupabaseStub } from '@/test/supabase-mock';

/**
 * An item is saved under a charter only by someone who works in it, on every
 * create and edit path of the service: create, a size run, a bulk create and
 * an edit that moves the item. Members with no charter limit (owner, admin,
 * manager, staff assigned to a whole warehouse) are not asked anything extra,
 * and generic stock stays the warehouse rules' question.
 */

vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({ hasAllAccess: false, readableIds: ['wh-1'], writableIds: ['wh-1'] })),
  forcedWarehouseId: vi.fn(async () => null),
  assertWarehouseAccess: vi.fn(async () => undefined),
  ForbiddenError: class ForbiddenError extends Error {
    readonly accessUnreadable: boolean;
    constructor(message = 'Forbidden', opts: { accessUnreadable?: boolean } = {}) {
      super(message);
      this.accessUnreadable = opts.accessUnreadable === true;
    }
  },
  WAREHOUSE_ACCESS_NOT_CHECKED_MESSAGE: "Your warehouse access couldn't be checked just now.",
}));
vi.mock('./audit', () => ({
  audit: vi.fn(async () => undefined),
  auditMany: vi.fn(async (payloads: readonly unknown[]) => ({ written: payloads.length, lost: 0 })),
}));
vi.mock('./lib/inventory-list-cache', () => ({ invalidateInventoryListAfterWrite: vi.fn() }));
vi.mock('@/lib/ai/embeddings', () => ({ embedInventoryItem: vi.fn(async () => undefined) }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => {
    const p: Record<string, unknown> = {};
    for (const m of ['from', 'update', 'select', 'eq', 'neq', 'is', 'order', 'range']) p[m] = () => p;
    (p as { then: unknown }).then = (res: (v: unknown) => unknown) => res({ data: [], error: null });
    return p;
  },
}));

import { getWarehouseAccess } from '@/lib/auth/warehouse';

import { ServiceError } from './context';
import { InventoryService } from './inventory';

const BASE = {
  name: 'Charter item',
  unitCost: 0,
  retailPrice: 0,
  quantityOnHand: 0,
  reorderPoint: 0,
  reorderQuantity: 0,
  trackingType: 'none' as const,
  itemType: 'product' as const,
  customFields: {},
  status: 'active' as const,
  expiryPolicy: 'warn' as const,
  warehouseId: 'wh-1',
};

/** The insert answers with a sentinel, so a save that reaches it stops there. */
const REACHED_WRITE = 'reached the write';

type Assignment = { warehouse_id: string; charter_id: string | null };

function buildStub(assignments: Assignment[] | 'unreadable', over: Record<string, unknown> = {}) {
  return makeSupabaseStub({
    'inventory_items.select': { data: null, error: null, count: 0 },
    'organizations.select': { data: { plan: 'enterprise' }, error: null },
    'custom_field_definitions.select': { data: [], error: null },
    // Every charter is serviced by wh-1.
    'warehouse_charters.select': { data: { charter_id: 'ch-any' }, error: null },
    'user_warehouse_assignments.select':
      assignments === 'unreadable'
        ? { data: null, error: { message: 'boom', code: 'XX000' } }
        : { data: assignments, error: null },
    'inventory_items.insert': { data: null, error: { code: 'XX000', message: REACHED_WRITE } },
    'categories.select': {
      data: {
        id: 'cat-1',
        parent_id: null,
        tracking_mode: null,
        size_scale_id: null,
        default_unit_of_measure: null,
        sports_subcategory_key: null,
        tracking_profile: null,
      },
      error: null,
    },
    ...over,
  });
}

function svcFor(stub: SupabaseStub, role: 'owner' | 'admin' | 'manager' | 'staff') {
  return new InventoryService(makeServiceContext(stub.client, { role }));
}

async function outcome(p: Promise<unknown>): Promise<Error & { code?: string; details?: unknown; internalDetail?: unknown }> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(Error);
  return e as never;
}

const wrote = (stub: SupabaseStub, op: 'insert' | 'update') => stub.chainsAll.has(`inventory_items.${op}`);
const readAssignments = (stub: SupabaseStub) => stub.chainsAll.has('user_warehouse_assignments.select');

const ONLY_Y: Assignment[] = [{ warehouse_id: 'wh-1', charter_id: 'ch-y' }];
const WHOLE: Assignment[] = [{ warehouse_id: 'wh-1', charter_id: null }];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getWarehouseAccess).mockResolvedValue({
    hasAllAccess: false,
    readableIds: ['wh-1'],
    writableIds: ['wh-1'],
  } as never);
});

describe('InventoryService.create: the charter must be one the person works in', () => {
  it('refuses another charter of their warehouse, in a sentence, before anything is written', async () => {
    const stub = buildStub(ONLY_Y);
    const e = await outcome(svcFor(stub, 'staff').create({ ...BASE, charterId: 'ch-x' }));

    expect(e).toBeInstanceOf(ServiceError);
    expect(e.code).toBe('forbidden');
    expect(e.message).toBe(CHARTER_NOT_YOURS_COPY);
    expect(e.details).toEqual({ reason: 'charter_not_yours' });
    expect(wrote(stub, 'insert')).toBe(false);
    expect(stub.chainArgsAll.get('user_warehouse_assignments.select')?.[0]).toEqual(
      expect.arrayContaining([['user_id', 'user-test']]),
    );
  });

  it('lets them save under their own charter, and staff of the whole warehouse under any of its charters', async () => {
    for (const [assignments, charterId] of [
      [ONLY_Y, 'ch-y'],
      [WHOLE, 'ch-x'],
    ] as const) {
      const stub = buildStub([...assignments]);
      const e = await outcome(svcFor(stub, 'staff').create({ ...BASE, charterId }));
      expect(e.internalDetail).toBe(REACHED_WRITE);
      expect(wrote(stub, 'insert')).toBe(true);
    }
  });

  it('asks nothing extra of a manager, an admin, an owner, or for generic stock', async () => {
    for (const role of ['manager', 'admin', 'owner'] as const) {
      const stub = buildStub([]);
      await outcome(svcFor(stub, role).create({ ...BASE, charterId: 'ch-x' }));
      expect(readAssignments(stub)).toBe(false);
      expect(wrote(stub, 'insert')).toBe(true);
    }
    const generic = buildStub(ONLY_Y);
    await outcome(svcFor(generic, 'staff').create({ ...BASE, charterId: null }));
    expect(readAssignments(generic)).toBe(false);
    expect(wrote(generic, 'insert')).toBe(true);
  });

  it('refuses a charter for a member with no assignments at all', async () => {
    const stub = buildStub([]);
    const e = await outcome(svcFor(stub, 'staff').create({ ...BASE, charterId: 'ch-x' }));
    expect(e.message).toBe(CHARTER_NOT_YOURS_COPY);
    expect(wrote(stub, 'insert')).toBe(false);
  });

  it('refuses, and says the check could not be made, when their assignments cannot be read', async () => {
    const stub = buildStub('unreadable');
    const e = await outcome(svcFor(stub, 'staff').create({ ...BASE, charterId: 'ch-x' }));
    expect(e.message).toBe("Your warehouse access couldn't be checked just now.");
    expect((e as { accessUnreadable?: boolean }).accessUnreadable).toBe(false);
    expect(wrote(stub, 'insert')).toBe(false);
  });

  it('answers the retryable try-again when the caller says nothing was written before it (the phone route)', async () => {
    const stub = buildStub('unreadable');
    const e = await outcome(
      svcFor(stub, 'staff').create({ ...BASE, charterId: 'ch-x' }, { retryableWhenAccessUnreadable: true }),
    );
    expect((e as { accessUnreadable?: boolean }).accessUnreadable).toBe(true);
    expect(wrote(stub, 'insert')).toBe(false);
  });
});

describe('members with the all-warehouses flag get the answer the assignment rows give', () => {
  // Setting the flag writes one no-charter assignment row per warehouse the
  // member does not already cover (Team page, invite accept) and a trigger
  // keeps it so; the rule reads assignment rows.
  const asFlagMember = () =>
    vi.mocked(getWarehouseAccess).mockResolvedValue({
      hasAllAccess: true,
      readableIds: ['wh-1'],
      writableIds: ['wh-1'],
    } as never);

  it('flag with a whole-warehouse row: any charter of that warehouse', async () => {
    asFlagMember();
    const stub = buildStub(WHOLE);
    const e = await outcome(svcFor(stub, 'staff').create({ ...BASE, charterId: 'ch-x' }));
    expect(e.internalDetail).toBe(REACHED_WRITE);
  });

  it('flag with only a charter row at that warehouse: that charter only, as without the flag', async () => {
    asFlagMember();
    const stub = buildStub(ONLY_Y);
    const refused = await outcome(svcFor(stub, 'staff').create({ ...BASE, charterId: 'ch-x' }));
    expect(refused.message).toBe(CHARTER_NOT_YOURS_COPY);
    const own = buildStub(ONLY_Y);
    expect((await outcome(svcFor(own, 'staff').create({ ...BASE, charterId: 'ch-y' }))).internalDetail).toBe(
      REACHED_WRITE,
    );
  });

  it('flag and no assignment rows: no charter, the answer the read rule gives (it reads rows only)', async () => {
    asFlagMember();
    const stub = buildStub([]);
    const e = await outcome(svcFor(stub, 'staff').create({ ...BASE, charterId: 'ch-x' }));
    expect(e.message).toBe(CHARTER_NOT_YOURS_COPY);
    expect(wrote(stub, 'insert')).toBe(false);
  });

  it('no flag and a whole-warehouse row: any charter of that warehouse', async () => {
    vi.mocked(getWarehouseAccess).mockResolvedValue({ hasAllAccess: false, readableIds: ['wh-1'], writableIds: ['wh-1'] } as never);
    const stub = buildStub(WHOLE);
    const e = await outcome(svcFor(stub, 'staff').create({ ...BASE, charterId: 'ch-x' }));
    expect(e.internalDetail).toBe(REACHED_WRITE);
  });
});

describe('InventoryService.bulkCreateSizedVariants: the same rule for a size run', () => {
  const run = (charterId: string | null) => ({
    baseName: 'Charter shirt',
    baseSku: 'X-SHIRT',
    baseBarcode: null,
    description: null,
    categoryId: 'cat-1',
    supplierId: null,
    warehouseId: 'wh-1',
    charterId,
    primaryLocationId: null,
    binLocation: null,
    retailPrice: 0,
    unitCost: 0,
    reorderPoint: 0,
    reorderQuantity: 0,
    variants: [{ size: 'S', quantity: 0 }],
  });

  it('refuses a run under a charter the person does not work in, before anything is written', async () => {
    const stub = buildStub(ONLY_Y);
    const e = await outcome(svcFor(stub, 'staff').bulkCreateSizedVariants(run('ch-x')));
    expect(e.code).toBe('forbidden');
    expect(e.message).toBe(CHARTER_NOT_YOURS_COPY);
    expect(wrote(stub, 'insert')).toBe(false);
  });

  it('lets a run through under their own charter', async () => {
    const stub = buildStub(ONLY_Y);
    await outcome(svcFor(stub, 'staff').bulkCreateSizedVariants(run('ch-y')));
    expect(wrote(stub, 'insert')).toBe(true);
  });
});

describe('InventoryService.bulkCreate: the same rule for a batch', () => {
  const batch = (charterId: string | null) => ({
    warehouseId: 'wh-1',
    charterId,
    items: [{ name: 'Item 1', barcode: '9780000000001', itemType: 'product' as const, quantityOnHand: 0, unitCost: 1, retailPrice: 1 }],
  });

  it('refuses a batch under a charter the person does not work in, before anything is written', async () => {
    const stub = buildStub(ONLY_Y);
    const e = await outcome(svcFor(stub, 'staff').bulkCreate(batch('ch-x')));
    expect(e.code).toBe('forbidden');
    expect(e.message).toBe(CHARTER_NOT_YOURS_COPY);
    expect(wrote(stub, 'insert')).toBe(false);
  });

  it('lets a batch through under their own charter', async () => {
    const stub = buildStub(ONLY_Y);
    await outcome(svcFor(stub, 'staff').bulkCreate(batch('ch-y')));
    expect(wrote(stub, 'insert')).toBe(true);
  });
});

describe('InventoryService.update: moving an item between charters', () => {
  const RECORD = {
    id: 'item-1',
    organization_id: 'org-test',
    sku: 'CB-1',
    name: 'Chromebook',
    warehouse_id: 'wh-1',
    charter_id: 'ch-y',
    bin_location: null,
    custom_fields: {},
    status: 'active',
    item_type: 'product',
    tracking_type: 'none',
    quantity_on_hand: 4,
    category_id: null,
    group_id: null,
    deleted_at: null,
  };

  function updateStub(assignments: Assignment[], record: Record<string, unknown> = RECORD) {
    return buildStub(assignments, {
      'inventory_items.select': { data: record, error: null },
      'inventory_items.update': (call: unknown) => ({
        data: { ...record, ...((callArgs(call as never, 'update')?.[0] ?? {}) as object) },
        error: null,
      }),
      'item_stock_levels.select': { data: [], error: null },
    });
  }

  it('refuses a move into a charter they do not work in, before the item is changed', async () => {
    const stub = updateStub(ONLY_Y);
    const e = await outcome(svcFor(stub, 'staff').update('item-1', { warehouseId: 'wh-1', charterId: 'ch-x' }));
    expect(e.code).toBe('forbidden');
    expect(e.message).toBe(CHARTER_NOT_YOURS_COPY);
    expect(wrote(stub, 'update')).toBe(false);
  });

  it('refuses taking an item out of a charter they do not work in', async () => {
    const stub = updateStub(ONLY_Y, { ...RECORD, charter_id: 'ch-x' });
    const e = await outcome(svcFor(stub, 'staff').update('item-1', { warehouseId: 'wh-1', charterId: null }));
    expect(e.message).toBe(CHARTER_NOT_YOURS_COPY);
    expect(wrote(stub, 'update')).toBe(false);
  });

  it('lets them move an item between two charters they work in, and into or out of generic from their own', async () => {
    const both: Assignment[] = [
      { warehouse_id: 'wh-1', charter_id: 'ch-y' },
      { warehouse_id: 'wh-1', charter_id: 'ch-z' },
    ];
    for (const target of ['ch-z', null]) {
      const stub = updateStub(both);
      await svcFor(stub, 'staff').update('item-1', { warehouseId: 'wh-1', charterId: target });
      expect(wrote(stub, 'update')).toBe(true);
    }
    const generic = updateStub(ONLY_Y, { ...RECORD, charter_id: null });
    await svcFor(generic, 'staff').update('item-1', { warehouseId: 'wh-1', charterId: 'ch-y' });
    expect(wrote(generic, 'update')).toBe(true);
  });

  it('does not ask again about a placement the edit leaves as it is', async () => {
    const stub = updateStub(ONLY_Y);
    await svcFor(stub, 'staff').update('item-1', { name: 'Renamed', warehouseId: 'wh-1', charterId: 'ch-y' });
    expect(readAssignments(stub)).toBe(false);
    expect(wrote(stub, 'update')).toBe(true);
  });

  it('answers the retryable try-again when their assignments cannot be read, before the item is changed', async () => {
    const stub = buildStub('unreadable', {
      'inventory_items.select': { data: RECORD, error: null },
      'item_stock_levels.select': { data: [], error: null },
    });
    const e = await outcome(svcFor(stub, 'staff').update('item-1', { warehouseId: 'wh-1', charterId: 'ch-x' }));
    expect(e.message).toBe("Your warehouse access couldn't be checked just now.");
    expect((e as { accessUnreadable?: boolean }).accessUnreadable).toBe(true);
    expect(wrote(stub, 'update')).toBe(false);
  });

  it('asks nothing extra of a manager or an admin', async () => {
    for (const role of ['manager', 'admin'] as const) {
      const stub = updateStub([]);
      await svcFor(stub, role).update('item-1', { warehouseId: 'wh-1', charterId: 'ch-x' });
      expect(readAssignments(stub)).toBe(false);
      expect(wrote(stub, 'update')).toBe(true);
    }
  });
});
