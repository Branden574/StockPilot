import { beforeEach, describe, expect, it, vi } from 'vitest';

import { COUNT_START_MANAGER_ONLY_COPY, DEFAULT_MODULE_IDS, type ModuleId } from '@stockpilot/core';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(),
  assertWarehouseAccess: vi.fn(),
  forcedWarehouseId: vi.fn(async () => null),
  ForbiddenError: class ForbiddenError extends Error {
    readonly code = 'forbidden' as const;
  },
  VIEW_ONLY_WRITE_REFUSED: 'view only',
}));

import { assertWarehouseAccess } from '@/lib/auth/warehouse';

import { ServiceError } from './context';
import { CycleCountsService } from './cycle-counts';

const WH = '0f140000-0000-4000-8000-0000000000a1';

const PAGE = {
  total: 3,
  books: 1,
  items: 2,
  offset: 0,
  pageSize: 25,
  maxOffset: 100000,
  rows: [
    { id: 'i-1', name: 'Algebra Workbook', sku: 'BK-ALG', itemType: 'book', quantityOnHand: 4, location: 'A-01' },
    { id: 'i-2', name: 'Clipboard', sku: 'CLP-1', itemType: 'product', quantityOnHand: 0, location: null },
    { id: 'i-3', name: 'Safety Vest, Medium', sku: 'VST-M', itemType: 'product', quantityOnHand: 9, location: 'A-01' },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(assertWarehouseAccess).mockResolvedValue(undefined as never);
});

describe('CycleCountsService.previewFilter', () => {
  it('reads one page through cycle_count_filter_preview', async () => {
    const stub = makeSupabaseStub({ 'rpc:cycle_count_filter_preview': { data: PAGE, error: null } });
    const svc = new CycleCountsService(makeServiceContext(stub.client, { role: 'manager' }));

    const out = await svc.previewFilter({ warehouseId: WH, types: 'both', below: 10, offset: 25 });

    expect(stub.rpcCalls).toEqual([
      {
        name: 'cycle_count_filter_preview',
        args: { p_org: 'org-test', p_warehouse_id: WH, p_types: 'both', p_below: 10, p_offset: 25, p_limit: 25 },
      },
    ]);
    expect(out).toEqual(PAGE);
    expect(assertWarehouseAccess).toHaveBeenCalledWith(WH, 'write', expect.anything());
  });

  it('sends a null threshold for any quantity', async () => {
    const stub = makeSupabaseStub({ 'rpc:cycle_count_filter_preview': { data: PAGE, error: null } });
    const svc = new CycleCountsService(makeServiceContext(stub.client, { role: 'manager' }));
    await svc.previewFilter({ warehouseId: WH, types: 'books', below: null, offset: 0 });
    expect(stub.rpcCalls[0]?.args).toMatchObject({ p_below: null, p_offset: 0 });
  });

  it('holds the same floors as a start (staff are refused before any database call)', async () => {
    const stub = makeSupabaseStub({});
    const svc = new CycleCountsService(makeServiceContext(stub.client, { role: 'staff' }));
    await expect(svc.previewFilter({ warehouseId: WH, types: 'both', below: 10, offset: 0 })).rejects.toMatchObject({
      code: 'forbidden',
      message: COUNT_START_MANAGER_ONLY_COPY,
    });
    expect(stub.rpcCalls).toEqual([]);
  });

  it('asks for the step-up when one is owed', async () => {
    const stub = makeSupabaseStub({});
    const svc = new CycleCountsService(
      makeServiceContext(stub.client, { role: 'manager', mfaRequired: true, mfaSatisfied: false }),
    );
    const e = await svc.previewFilter({ warehouseId: WH, types: 'both', below: 10, offset: 0 }).catch((x) => x);
    expect(e).toBeInstanceOf(ServiceError);
    expect((e as ServiceError).code).toBe('forbidden');
    expect(stub.rpcCalls).toEqual([]);
  });

  it('refuses books with the Books module off', async () => {
    const stub = makeSupabaseStub({});
    const mods = new Set<ModuleId>(DEFAULT_MODULE_IDS.filter((m) => m !== 'books'));
    const svc = new CycleCountsService(makeServiceContext(stub.client, { role: 'manager', enabledModules: mods }));
    await expect(svc.previewFilter({ warehouseId: WH, types: 'books', below: 10, offset: 0 })).rejects.toMatchObject({
      message: 'Books are turned off for your organization, so only items can be counted.',
    });
    // Items alone are fine.
    const ok = makeSupabaseStub({ 'rpc:cycle_count_filter_preview': { data: PAGE, error: null } });
    const svc2 = new CycleCountsService(makeServiceContext(ok.client, { role: 'manager', enabledModules: mods }));
    await expect(svc2.previewFilter({ warehouseId: WH, types: 'items', below: 10, offset: 0 })).resolves.toEqual(PAGE);
  });

  it('maps the database refusals to the same sentences as a start', async () => {
    const stub = makeSupabaseStub({
      'rpc:cycle_count_filter_preview': {
        data: null,
        error: { code: '22023', message: 'invalid_warehouse', hint: 'invalid_warehouse' },
      },
    });
    const svc = new CycleCountsService(makeServiceContext(stub.client, { role: 'manager' }));
    await expect(svc.previewFilter({ warehouseId: WH, types: 'both', below: 10, offset: 0 })).rejects.toMatchObject({
      code: 'forbidden',
      message: 'You cannot count that warehouse.',
    });
  });

  it.each(['57014', '55P03'])('a preview that runs out of time (%s) is retryable and never says a count is starting', async (code) => {
    const stub = makeSupabaseStub({
      'rpc:cycle_count_filter_preview': {
        data: null,
        error: { code, message: 'canceling statement due to statement timeout' },
      },
    });
    const svc = new CycleCountsService(makeServiceContext(stub.client, { role: 'manager' }));
    const e = (await svc
      .previewFilter({ warehouseId: WH, types: 'both', below: 10, offset: 0 })
      .catch((x) => x)) as ServiceError;
    expect(e).toBeInstanceOf(ServiceError);
    expect(e.code).toBe('internal_error');
    expect(e.details).toEqual({ retryable: true, reason: 'preview_busy' });
    expect(e.message).not.toMatch(/starting/);
  });
});
