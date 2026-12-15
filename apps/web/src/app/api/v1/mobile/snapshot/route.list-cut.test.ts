import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withApiContext } from '@/lib/auth/api-context';
import { getWarehouseAccess } from '@/lib/auth/warehouse';

import { GET } from './route';

/**
 * The snapshot carries at most 200 open purchase orders and 50 in-progress
 * counts. It now also says whether each list was cut (openPOsCut,
 * openCycleCountsCut), so a phone can tell. Exactly the limit: false. One
 * more: true. The rows sent are the first rows of the read, in its order, and
 * never the extra one.
 */

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/auth/warehouse', () => ({ getWarehouseAccess: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetAt: Date.now() + 60_000 })),
}));

const rows = { purchase_orders: 0, cycle_counts: 0 };
const limits: Record<string, unknown[]> = {};

function makeClient() {
  return {
    from(table: string) {
      let n = 0;
      const proxy: Record<string, unknown> = new Proxy(
        {},
        {
          get(_t, prop: string) {
            if (prop === 'then') {
              return (resolve: (v: unknown) => unknown) => {
                const count =
                  table === 'purchase_orders'
                    ? rows.purchase_orders
                    : table === 'cycle_counts'
                      ? rows.cycle_counts
                      : 0;
                const data = Array.from({ length: count }, (_, i) =>
                  table === 'purchase_orders'
                    ? { id: `po-${i}`, po_number: `PO-${i}`, status: 'ordered', items: [] }
                    : { id: `cc-${i}`, status: 'in_progress', lines: [] },
                );
                return Promise.resolve(resolve({ data, error: null }));
              };
            }
            return (...args: unknown[]) => {
              if (prop === 'limit') (limits[table] ??= []).push(args[0]);
              n++;
              return proxy;
            };
          },
        },
      );
      return proxy as never;
    },
  };
}

async function pull() {
  vi.mocked(withApiContext).mockResolvedValue({
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'owner',
    permissions: new Set(['items:read', 'cycle_counts:read', 'purchase_orders:read']),
    enabledModules: new Set(['inventory', 'cycle_counts', 'purchase_orders']),
    supabase: makeClient(),
  } as never);
  const res = await GET(new NextRequest('http://localhost/api/v1/mobile/snapshot'));
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown> & {
    openPOs: Array<{ id: string }>;
    openCycleCounts: Array<{ id: string }>;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const k of Object.keys(limits)) delete limits[k];
  vi.mocked(getWarehouseAccess).mockResolvedValue({
    readableIds: [],
    writableIds: [],
    hasAllAccess: true,
    primaryWarehouseId: null,
  } as never);
});

describe('open purchase orders (200 sent)', () => {
  it('200 open: all sent, not cut', async () => {
    rows.purchase_orders = 200;
    const body = await pull();
    expect(body.openPOs).toHaveLength(200);
    expect(body.openPOsCut).toBe(false);
  });

  it('201 open: the first 200 sent, cut', async () => {
    rows.purchase_orders = 201;
    const body = await pull();
    expect(body.openPOs).toHaveLength(200);
    expect(body.openPOs[0]!.id).toBe('po-0');
    expect(body.openPOs[199]!.id).toBe('po-199');
    expect(body.openPOsCut).toBe(true);
  });
});

describe('in-progress cycle counts (50 sent)', () => {
  it('50 in progress: all sent, not cut', async () => {
    rows.cycle_counts = 50;
    const body = await pull();
    expect(body.openCycleCounts).toHaveLength(50);
    expect(body.openCycleCountsCut).toBe(false);
  });

  it('51 in progress: the first 50 sent, cut', async () => {
    rows.cycle_counts = 51;
    const body = await pull();
    expect(body.openCycleCounts).toHaveLength(50);
    expect(body.openCycleCounts[49]!.id).toBe('cc-49');
    expect(body.openCycleCountsCut).toBe(true);
  });
});

describe('the lists are not cut when nothing is read', () => {
  it('no rows: both flags false', async () => {
    rows.purchase_orders = 0;
    rows.cycle_counts = 0;
    const body = await pull();
    expect(body.openPOsCut).toBe(false);
    expect(body.openCycleCountsCut).toBe(false);
  });
});
