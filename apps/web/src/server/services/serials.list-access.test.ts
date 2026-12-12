import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('./audit', () => ({ audit: vi.fn() }));

const { mockAssertWarehouseAccess, mockGetWarehouseAccess, MockForbiddenError } = vi.hoisted(() => {
  class MockForbiddenError extends Error {
    readonly accessUnreadable: boolean;
    constructor(message = 'Forbidden', opts: { accessUnreadable?: boolean } = {}) {
      super(message);
      this.accessUnreadable = opts.accessUnreadable === true;
    }
  }
  return {
    mockAssertWarehouseAccess: vi.fn(),
    mockGetWarehouseAccess: vi.fn(),
    MockForbiddenError,
  };
});
vi.mock('@/lib/auth/warehouse', () => ({
  assertWarehouseAccess: mockAssertWarehouseAccess,
  getWarehouseAccess: mockGetWarehouseAccess,
  ForbiddenError: MockForbiddenError,
}));

import { ServiceError, type ServiceContext } from './context';
import { SerialsService } from './serials';

// Rule under test: listing an item's serial numbers is held to the item being
// readable by the member, as the item page is, and shows only serials
// registered at warehouses the member may read.

const ITEM_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const ITEM_WH = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

const row = {
  id: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
  serial_number: 'SN-1',
  current_status: 'available',
  warehouse_id: ITEM_WH,
  receipt_line_id: null,
  created_at: '2026-01-01T00:00:00Z',
};

function makeService(results: Parameters<typeof makeSupabaseStub>[0]) {
  const stub = makeSupabaseStub({
    'warehouses.select': { data: [{ id: ITEM_WH, name: 'Main' }], error: null },
    ...results,
  });
  const ctx = makeServiceContext(stub.client, { role: 'staff' }) as unknown as ServiceContext;
  return { svc: new SerialsService(ctx), stub };
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  return p.then(() => null).catch((e: unknown) => e);
}

beforeEach(() => {
  mockAssertWarehouseAccess.mockReset();
  mockAssertWarehouseAccess.mockResolvedValue(undefined);
  mockGetWarehouseAccess.mockReset();
  mockGetWarehouseAccess.mockResolvedValue({
    readableIds: [ITEM_WH],
    writableIds: [ITEM_WH],
    hasAllAccess: false,
    primaryWarehouseId: ITEM_WH,
  });
});

describe('listing serial numbers asks the item checks', () => {
  it('a member who cannot read the item warehouse gets not found and no serial rows are read', async () => {
    mockAssertWarehouseAccess.mockRejectedValue(new MockForbiddenError('refused'));
    const { svc, stub } = makeService({
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: ITEM_WH }, error: null },
      'serial_registry.select': { data: [row], error: null, count: 1 },
    });
    const err = await caught(svc.list(ITEM_ID));
    expect(err).toBeInstanceOf(ServiceError);
    expect((err as ServiceError).code).toBe('not_found');
    expect((err as ServiceError).message).toBe('Item not found.');
    expect(stub.fromCalls).not.toContain('serial_registry');
    expect(mockAssertWarehouseAccess).toHaveBeenCalledWith(ITEM_WH, 'read', expect.anything(), expect.anything());
  });

  it('an item the member cannot open gets not found and no serial rows are read', async () => {
    const { svc, stub } = makeService({
      'inventory_items.select': { data: null, error: null },
    });
    const err = await caught(svc.list(ITEM_ID));
    expect((err as ServiceError).code).toBe('not_found');
    expect(stub.fromCalls).not.toContain('serial_registry');
  });

  it('a member who can read the item warehouse lists as before', async () => {
    const { svc } = makeService({
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: ITEM_WH }, error: null },
      'serial_registry.select': { data: [row], error: null, count: 1 },
    });
    const page = await svc.list(ITEM_ID);
    expect(page.total).toBe(1);
    expect(page.rows[0]).toMatchObject({ serialNumber: 'SN-1', warehouseName: 'Main' });
  });

  it('an item with no warehouse lists as before', async () => {
    const { svc } = makeService({
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: null }, error: null },
      'serial_registry.select': { data: [row], error: null, count: 1 },
    });
    const page = await svc.list(ITEM_ID);
    expect(page.rows).toHaveLength(1);
    expect(mockAssertWarehouseAccess).not.toHaveBeenCalled();
  });

  it('an unreadable own access answers try again and no serial rows are read', async () => {
    mockAssertWarehouseAccess.mockRejectedValue(
      new MockForbiddenError('x', { accessUnreadable: true }),
    );
    const { svc, stub } = makeService({
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: ITEM_WH }, error: null },
    });
    const err = await caught(svc.list(ITEM_ID));
    expect((err as ServiceError).code).toBe('conflict');
    expect(stub.fromCalls).not.toContain('serial_registry');
  });

  it('a member without all-warehouse access lists only serials at warehouses they may read', async () => {
    const { svc, stub } = makeService({
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: null }, error: null },
      'serial_registry.select': { data: [row], error: null, count: 1 },
    });
    await svc.list(ITEM_ID);
    expect(stub.chainArgs.get('serial_registry.select')).toContainEqual(['warehouse_id', [ITEM_WH]]);
  });

  it('a member who may read every warehouse is not filtered by warehouse', async () => {
    mockGetWarehouseAccess.mockResolvedValue({
      readableIds: [ITEM_WH],
      writableIds: [ITEM_WH],
      hasAllAccess: true,
      primaryWarehouseId: ITEM_WH,
    });
    const { svc, stub } = makeService({
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: null }, error: null },
      'serial_registry.select': { data: [row], error: null, count: 1 },
    });
    await svc.list(ITEM_ID);
    expect(stub.chains.get('serial_registry.select')).not.toContain('in');
  });

  it('a member with no readable warehouse lists nothing without reading serial rows', async () => {
    mockGetWarehouseAccess.mockResolvedValue({
      readableIds: [],
      writableIds: [],
      hasAllAccess: false,
      primaryWarehouseId: null,
    });
    const { svc, stub } = makeService({
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: null }, error: null },
    });
    const page = await svc.list(ITEM_ID);
    expect(page).toMatchObject({ rows: [], total: 0 });
    expect(stub.fromCalls).not.toContain('serial_registry');
  });
});
