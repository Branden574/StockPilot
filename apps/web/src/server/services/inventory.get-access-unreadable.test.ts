import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY } from '@stockpilot/core';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

// B96 site 1: a failed read of the caller's own warehouse access, met while an
// item is read, is not "Item not found". It says the access could not be
// checked and to try again (the same retryable conflict that adjusting stock,
// orders and placement answer).

vi.mock('./context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./context')>();
  return { ...actual, assertPermission: vi.fn(), assertPlanLimit: vi.fn() };
});
vi.mock('@/lib/auth/warehouse', () => {
  class ForbiddenError extends Error {
    accessUnreadable: boolean;
    constructor(message: string, opts: { accessUnreadable?: boolean } = {}) {
      super(message);
      this.accessUnreadable = opts.accessUnreadable === true;
    }
  }
  return {
    getWarehouseAccess: vi.fn(async () => ({
      readableIds: ['wh-main'],
      writableIds: ['wh-main'],
      hasAllAccess: false,
      primaryWarehouseId: 'wh-main',
    })),
    assertWarehouseAccess: vi.fn(async () => undefined),
    forcedWarehouseId: vi.fn(async () => 'wh-main'),
    ForbiddenError,
  };
});
vi.mock('./audit', () => ({
  audit: vi.fn(async () => undefined),
  auditMany: vi.fn(async (payloads: readonly unknown[]) => ({ written: payloads.length, lost: 0 })),
}));

import { ForbiddenError, assertWarehouseAccess } from '@/lib/auth/warehouse';
import { ServiceError } from './context';
import { InventoryService } from './inventory';

const ITEM = '11111111-1111-1111-1111-111111111111';

function svc() {
  const stub = makeSupabaseStub({
    'inventory_items.select': { data: { id: ITEM, warehouse_id: 'wh-main', quantity_on_hand: 3 }, error: null },
    'item_stock_levels.select': { data: [], error: null },
  });
  return new InventoryService(makeServiceContext(stub.client, { role: 'staff' }) as never);
}

describe('InventoryService.get: warehouse access that could not be read', () => {
  beforeEach(() => vi.mocked(assertWarehouseAccess).mockReset());

  it('answers the retryable conflict, not "Item not found"', async () => {
    vi.mocked(assertWarehouseAccess).mockRejectedValue(
      new ForbiddenError('access read failed', { accessUnreadable: true }),
    );
    const p = svc().get(ITEM);
    await expect(p).rejects.toBeInstanceOf(ServiceError);
    await expect(p).rejects.toMatchObject({
      code: 'conflict',
      message: ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY,
      details: { reason: 'failed', retryable: true },
    });
  });

  it('a real refusal still reads as not found', async () => {
    vi.mocked(assertWarehouseAccess).mockRejectedValue(new ForbiddenError('Outside your warehouses.'));
    await expect(svc().get(ITEM)).rejects.toMatchObject({ code: 'not_found', message: 'Item not found' });
  });
});
