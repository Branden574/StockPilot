import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('./audit', () => ({ audit: vi.fn() }));

const { mockAssertWarehouseAccess, MockForbiddenError } = vi.hoisted(() => {
  class MockForbiddenError extends Error {
    readonly accessUnreadable: boolean;
    constructor(message = 'Forbidden', opts: { accessUnreadable?: boolean } = {}) {
      super(message);
      this.accessUnreadable = opts.accessUnreadable === true;
    }
  }
  return { mockAssertWarehouseAccess: vi.fn(), MockForbiddenError };
});
vi.mock('@/lib/auth/warehouse', () => ({
  assertWarehouseAccess: mockAssertWarehouseAccess,
  ForbiddenError: MockForbiddenError,
}));

import { audit } from './audit';
import { ServiceError, type ServiceContext } from './context';
import { SerialsService } from './serials';

// Rule under test: adding, changing and removing a serial number is held to
// the same item read and warehouse write check the item's own edit applies.
// The item is read in the caller's organization; a serial of an item the
// member cannot reach answers "not found", the same as a serial that does not
// exist.

const ITEM_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const ITEM_WH = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const OTHER_WH = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
const SERIAL_ID = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';

const serialRow = {
  id: SERIAL_ID,
  item_id: ITEM_ID,
  warehouse_id: OTHER_WH,
  serial_number: 'SN-1',
  current_status: 'available',
  receipt_line_id: null,
};

function makeService(results: Parameters<typeof makeSupabaseStub>[0]) {
  const stub = makeSupabaseStub(results);
  const ctx = makeServiceContext(stub.client, { role: 'staff' }) as unknown as ServiceContext;
  return { svc: new SerialsService(ctx), stub };
}

function refuseWarehouses(...ids: string[]) {
  mockAssertWarehouseAccess.mockImplementation(async (id: string) => {
    if (ids.includes(id)) throw new MockForbiddenError('No access to this warehouse.');
  });
}

async function caught(p: Promise<unknown>): Promise<unknown> {
  return p.then(() => null).catch((e: unknown) => e);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAssertWarehouseAccess.mockReset();
  mockAssertWarehouseAccess.mockResolvedValue(undefined);
});

describe('serial saves ask the item checks', () => {
  it('add: refuses a member without write access to the item warehouse as not found, nothing written', async () => {
    refuseWarehouses(ITEM_WH);
    const { svc, stub } = makeService({
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: ITEM_WH }, error: null },
      'warehouses.select': { data: { id: ITEM_WH }, error: null },
    });
    const err = await caught(svc.add(ITEM_ID, ITEM_WH, ['SN-1']));
    expect(err).toBeInstanceOf(ServiceError);
    expect((err as ServiceError).code).toBe('not_found');
    expect((err as ServiceError).message).toBe('Item not found.');
    expect(stub.chains.has('serial_registry.insert')).toBe(false);
  });

  it('add: refuses a target warehouse the member cannot write to, nothing written', async () => {
    refuseWarehouses(OTHER_WH);
    const { svc, stub } = makeService({
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: ITEM_WH }, error: null },
      'warehouses.select': { data: { id: OTHER_WH }, error: null },
      'serial_registry.select': { data: [], error: null },
    });
    const err = await caught(svc.add(ITEM_ID, OTHER_WH, ['SN-1']));
    expect(err).toBeInstanceOf(MockForbiddenError);
    expect(stub.chains.has('serial_registry.insert')).toBe(false);
  });

  it('add: an item with no warehouse skips the item check but still checks the target warehouse', async () => {
    const { svc } = makeService({
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: null }, error: null },
      'warehouses.select': { data: { id: OTHER_WH }, error: null },
      'serial_registry.select': { data: [], error: null },
      'serial_registry.insert': { data: null, error: null },
    });
    await svc.add(ITEM_ID, OTHER_WH, ['SN-1']);
    expect(mockAssertWarehouseAccess).toHaveBeenCalledTimes(1);
    expect(mockAssertWarehouseAccess).toHaveBeenCalledWith(OTHER_WH, 'write', expect.anything());
  });

  it('change: reads the serial item first and answers serial not found when its warehouse is refused', async () => {
    refuseWarehouses(ITEM_WH);
    const { svc, stub } = makeService({
      'serial_registry.select': { data: serialRow, error: null },
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: ITEM_WH }, error: null },
    });
    const err = await caught(svc.updateSerial(SERIAL_ID, { status: 'damaged' }));
    expect((err as ServiceError).code).toBe('not_found');
    expect((err as ServiceError).message).toBe('Serial not found.');
    expect(stub.chains.has('serial_registry.update')).toBe(false);
    expect(audit).not.toHaveBeenCalled();
  });

  it('change: an item the member cannot read answers serial not found, nothing written', async () => {
    const { svc, stub } = makeService({
      'serial_registry.select': { data: serialRow, error: null },
      'inventory_items.select': { data: null, error: null },
    });
    const err = await caught(svc.updateSerial(SERIAL_ID, { status: 'damaged' }));
    expect((err as ServiceError).code).toBe('not_found');
    expect((err as ServiceError).message).toBe('Serial not found.');
    expect(stub.chains.has('serial_registry.update')).toBe(false);
  });

  it('remove: refuses a refused warehouse as serial not found, before the receipt rule, nothing deleted', async () => {
    refuseWarehouses(ITEM_WH);
    const { svc, stub } = makeService({
      'serial_registry.select': { data: { ...serialRow, receipt_line_id: 'line-1' }, error: null },
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: ITEM_WH }, error: null },
    });
    const err = await caught(svc.remove(SERIAL_ID));
    expect((err as ServiceError).code).toBe('not_found');
    expect((err as ServiceError).message).toBe('Serial not found.');
    expect(stub.chains.has('serial_registry.delete')).toBe(false);
    expect(audit).not.toHaveBeenCalled();
  });

  it('remove: an item the member cannot read answers serial not found', async () => {
    const { svc, stub } = makeService({
      'serial_registry.select': { data: serialRow, error: null },
      'inventory_items.select': { data: null, error: null },
    });
    const err = await caught(svc.remove(SERIAL_ID));
    expect((err as ServiceError).code).toBe('not_found');
    expect(stub.chains.has('serial_registry.delete')).toBe(false);
  });

  it('change and remove go through when the warehouse check passes (write op, own context)', async () => {
    const { svc } = makeService({
      'serial_registry.select': { data: serialRow, error: null },
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: ITEM_WH }, error: null },
      'serial_registry.update': {
        data: { id: SERIAL_ID, item_id: ITEM_ID, serial_number: 'SN-1', current_status: 'damaged' },
        error: null,
      },
      'serial_registry.delete': { data: { id: SERIAL_ID }, error: null },
    });
    await expect(svc.updateSerial(SERIAL_ID, { status: 'damaged' })).resolves.toMatchObject({ itemId: ITEM_ID });
    await expect(svc.remove(SERIAL_ID)).resolves.toEqual({ itemId: ITEM_ID });
    expect(mockAssertWarehouseAccess).toHaveBeenCalledWith(ITEM_WH, 'write', expect.anything(), undefined);
  });

  it('an unreadable access check is reported as try-again, not as not found', async () => {
    mockAssertWarehouseAccess.mockRejectedValue(new MockForbiddenError('x', { accessUnreadable: true }));
    const { svc } = makeService({
      'serial_registry.select': { data: serialRow, error: null },
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: ITEM_WH }, error: null },
    });
    const err = await caught(svc.updateSerial(SERIAL_ID, { status: 'damaged' }));
    expect((err as ServiceError).code).toBe('conflict');
  });

  it('change and remove: an item with no warehouse, serial registered where the member cannot write, answers serial not found, nothing written', async () => {
    refuseWarehouses(OTHER_WH);
    const { svc, stub } = makeService({
      'serial_registry.select': { data: { ...serialRow, receipt_line_id: 'line-1' }, error: null },
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: null }, error: null },
    });
    for (const run of [
      () => svc.updateSerial(SERIAL_ID, { status: 'damaged' }),
      () => svc.remove(SERIAL_ID),
    ]) {
      const err = await caught(run());
      expect((err as ServiceError).code).toBe('not_found');
      expect((err as ServiceError).message).toBe('Serial not found.');
    }
    expect(stub.chains.has('serial_registry.update')).toBe(false);
    expect(stub.chains.has('serial_registry.delete')).toBe(false);
    expect(audit).not.toHaveBeenCalled();
  });

  it('change and remove: the same item with write access to the serial warehouse works', async () => {
    const { svc } = makeService({
      'serial_registry.select': { data: serialRow, error: null },
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: null }, error: null },
      'serial_registry.update': {
        data: { id: SERIAL_ID, item_id: ITEM_ID, serial_number: 'SN-1', current_status: 'damaged' },
        error: null,
      },
      'serial_registry.delete': { data: { id: SERIAL_ID }, error: null },
    });
    await expect(svc.updateSerial(SERIAL_ID, { status: 'damaged' })).resolves.toMatchObject({ itemId: ITEM_ID });
    await expect(svc.remove(SERIAL_ID)).resolves.toEqual({ itemId: ITEM_ID });
    expect(mockAssertWarehouseAccess).toHaveBeenCalledWith(OTHER_WH, 'write', expect.anything(), undefined);
  });

  it('change: an unreadable own access on the serial warehouse answers try again', async () => {
    mockAssertWarehouseAccess.mockRejectedValue(new MockForbiddenError('x', { accessUnreadable: true }));
    const { svc } = makeService({
      'serial_registry.select': { data: serialRow, error: null },
      'inventory_items.select': { data: { id: ITEM_ID, warehouse_id: null }, error: null },
    });
    const err = await caught(svc.updateSerial(SERIAL_ID, { status: 'damaged' }));
    expect((err as ServiceError).code).toBe('conflict');
  });
});
