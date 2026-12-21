import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createAdminClientMock, reportError } = vi.hoisted(() => ({
  reportError: vi.fn(async (..._args: unknown[]) => {}),
  createAdminClientMock: vi.fn(),
}));

vi.mock('next/cache', () => ({
  revalidateTag: vi.fn(),
  unstable_cache: vi.fn((fn: unknown) => fn),
}));
vi.mock('@/server/services/context', () => ({
  withContext: vi.fn(),
  assertPermission: vi.fn(),
  ServiceError: class ServiceError extends Error {},
}));
vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: createAdminClientMock }));
vi.mock('@/server/services/item-images', () => ({
  ItemImagesService: class {
    signedUrls() {
      return new Map();
    }
  },
}));
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(),
  assertWarehouseAccess: vi.fn(),
  forcedWarehouseId: vi.fn(async () => null),
  ForbiddenError: class ForbiddenError extends Error {},
}));

import { makeSupabaseStub, servedLikePostgrest, type MockCall } from '@/test/supabase-mock';

import { deriveInventoryTrends, loadInventoryTrendBuckets } from './inventory-list';

type Row = { item_id: string; day_index: number; quantity_change: number; move_count: number };

/** Two bucket rows for each of `items` items, ids that sort in the order made. */
function trendRows(items: number): Row[] {
  const out: Row[] = [];
  for (let i = 0; i < items; i++) {
    const id = `item-${String(i).padStart(6, '0')}`;
    out.push({ item_id: id, day_index: 11, quantity_change: 3, move_count: 2 });
    out.push({ item_id: id, day_index: 13, quantity_change: -1, move_count: 1 });
  }
  return out;
}

function admin(
  rows: Row[],
  hooks: { failFrom?: number; ranges?: number[]; methods?: string[][] } = {},
) {
  // The database holds the rows in no particular order; only an ORDER BY sorts them.
  const served = servedLikePostgrest([...rows].reverse());
  const stub = makeSupabaseStub({
    'rpc:inventory_trend_buckets': (call: MockCall) => {
      const at = call.args[call.methods.indexOf('range')] as number[] | undefined;
      if (at) hooks.ranges?.push(at[0] as number);
      if (at) hooks.methods?.push(call.methods);
      if (hooks.failFrom !== undefined && at?.[0] === hooks.failFrom) {
        return { data: null, error: { message: 'page boom' } };
      }
      return served(call);
    },
  });
  createAdminClientMock.mockReturnValue(stub.client);
  return stub;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('loadInventoryTrendBuckets: every bucket, not the first 1,000', () => {
  it('gives items past the first 1,000 rows their real trend (7,331 rows existed in the lab)', async () => {
    const rows = trendRows(3666); // 7,332 rows
    admin(rows);
    const buckets = await loadInventoryTrendBuckets('org-1');
    expect(Object.keys(buckets)).toHaveLength(3666);
    const last = 'item-003665';
    const trend = deriveInventoryTrends([{ id: last, quantityOnHand: 10 }], buckets).get(last)!;
    // Day 13 moved -1 and day 11 moved +3: walking back from 10 on hand.
    expect(trend.qtySeries[13]).toBe(10);
    expect(trend.qtySeries[12]).toBe(11);
    expect(trend.qtySeries[11]).toBe(11);
    expect(trend.qtySeries[10]).toBe(8);
    expect(trend.moveSeries[11]).toBe(2);
  });

  it('asks for the same organization and window on every page, in one stable order', async () => {
    const ranges: number[] = [];
    const methods: string[][] = [];
    const stub = admin(trendRows(1250), { ranges, methods }); // 2,500 rows
    await loadInventoryTrendBuckets('org-7');
    expect(ranges).toEqual([0, 1000, 2000]);
    for (const m of methods) expect(m).toEqual(['rpc', 'order', 'order', 'range']);
    expect(stub.rpcCalls).toHaveLength(3);
    for (const call of stub.rpcCalls) {
      expect(call).toEqual({
        name: 'inventory_trend_buckets',
        args: { p_organization_id: 'org-7', p_days: 14 },
      });
    }
  });

  it('fails, so nothing is cached, when a later page fails', async () => {
    admin(trendRows(1250), { failFrom: 1000 });
    await expect(loadInventoryTrendBuckets('org-1')).rejects.toThrow(
      'inventory-list trend-buckets rpc failed: page boom',
    );
  });

  it('fails and is reported when the read reaches its ceiling, never answering part of the list', async () => {
    admin(trendRows(25_001)); // 50,002 rows, past the 50,000 ceiling
    await expect(loadInventoryTrendBuckets('org-1')).rejects.toThrow(/ceiling/);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0]?.[1]).toMatchObject({
      tag: 'inventory_trend_buckets.ceiling',
      level: 'warning',
      organizationId: 'org-1',
    });
  });
});
