import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The phone's sync for an open purchase order of more than 1,000 lines.
 *
 * The snapshot embeds each order's lines, and the data API cuts an embedded
 * list at 1,000 rows (max_rows): an order of 1,001 or more lines reached the
 * phone with 1,000, and the phone replaces its stored lines with the
 * snapshot's, so the rest could not be received from the phone. An order whose
 * embedded list is full is read again in full, page by page; a failed page is
 * the po_lines 500 (the phone keeps what it had). The fix is in this web
 * route, so no phone release is needed.
 */

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/auth/warehouse', () => ({ getWarehouseAccess: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetAt: Date.now() + 60_000 })),
}));

import { withApiContext } from '@/lib/auth/api-context';
import { makeSupabaseStub, type MockCall } from '@/test/supabase-mock';

import { GET } from './route';
import { isHeadRequest, servedWithCounts } from './reread-test-helpers';

const PO_ID = '11111111-1111-4111-8111-111111111111';
const line = (i: number) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  organization_id: 'org-1',
  purchase_order_id: PO_ID,
  item_id: `item-${i}`,
  quantity_ordered: 2,
  quantity_received: 0,
  unit_cost: 1.5,
});

type Answer = (call: MockCall) => { data: unknown; error: { message: string } | null };

function setUp(lineCount: number, wrap?: (served: Answer) => Answer) {
  const all = Array.from({ length: lineCount }, (_, i) => line(i + 1));
  const served = servedWithCounts(all) as Answer;
  const lineReads: MockCall[] = [];
  const stub = makeSupabaseStub({
    'warehouses.select': { data: [], error: null },
    'cycle_counts.select': { data: [], error: null },
    // What the data API does to the embedded list: the first 1,000 only.
    'purchase_orders.select': {
      data: [
        {
          id: PO_ID,
          po_number: 'PO-1',
          status: 'ordered',
          expected_at: null,
          destination: null,
          items: all.slice(0, 1000),
        },
      ],
      error: null,
    },
    'purchase_order_items.select': (call) => {
      if (!isHeadRequest(call)) lineReads.push(call);
      return (wrap ? wrap(served) : served)(call);
    },
  });
  vi.mocked(withApiContext).mockResolvedValue({
    organizationId: 'org-1',
    userId: 'u1',
    role: 'manager',
    supabase: stub.client,
    enabledModules: new Set(['purchase_orders']),
    permissions: new Set<string>(['purchase_orders:read']),
  } as never);
  return { lineReads };
}

type Body = { openPOs: Array<{ id: string; lines: Array<{ id: string }> }> };
const get = () => GET(new NextRequest('https://test.local/api/v1/mobile/snapshot'));

beforeEach(() => vi.clearAllMocks());

describe('mobile snapshot: open purchase orders ship every line', () => {
  for (const n of [1, 999]) {
    it(`an order of ${n} lines costs no extra read`, async () => {
      const { lineReads } = setUp(n);
      const res = await get();
      expect(res.status).toBe(200);
      expect(lineReads).toHaveLength(0);
      expect(((await res.json()) as Body).openPOs[0]!.lines).toHaveLength(Math.min(n, 1000));
    });
  }

  for (const n of [1000, 1001, 1203, 2001]) {
    it(`an order of ${n} lines ships all ${n}, each once`, async () => {
      setUp(n);
      const res = await get();
      expect(res.status).toBe(200);
      const lines = ((await res.json()) as Body).openPOs[0]!.lines;
      expect(lines).toHaveLength(n);
      expect(new Set(lines.map((l) => l.id)).size).toBe(n);
    });
  }

  it('a failed page is the po_lines 500, never a short order', async () => {
    setUp(2001, (served) => (call) =>
      call.methods.includes('gt')
        ? { data: null, error: { message: 'canceling statement due to statement timeout' } }
        : served(call),
    );
    const res = await get();
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: 'internal_error', query: 'po_lines' });
  });
});
