import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The phone's sync for an open cycle count of more than 1,000 lines.
 *
 * The snapshot embeds each count's lines, and the data API cuts an embedded
 * list at 1,000 rows (max_rows): a count of 1,001 or more lines reached the
 * phone with 1,000, and the phone removes the clean stored lines the snapshot
 * does not carry, so the rest could not be found, scanned or counted from the
 * phone. A count whose embedded list is full is read again in full, page by
 * page; a failed page is the cycle_count_lines 500 (the phone keeps what it
 * had). The fix is in this web route, so no phone release is needed.
 */

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/auth/warehouse', () => ({ getWarehouseAccess: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetAt: Date.now() + 60_000 })),
}));
// The lines are read as the caller, never past the caller's row rules.
const adminClient = vi.hoisted(() => vi.fn(() => {
  throw new Error('the snapshot must not read with the service role');
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: adminClient }));

import { getWarehouseAccess } from '@/lib/auth/warehouse';
import { withApiContext } from '@/lib/auth/api-context';
import { makeSupabaseStub, type MockCall } from '@/test/supabase-mock';

import { GET } from './route';
import { isHeadRequest, servedWithCounts } from './reread-test-helpers';

const CC_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_CC_ID = '33333333-3333-4333-8333-333333333333';
const line = (i: number, countId = CC_ID) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  cycle_count_id: countId,
  item_id: `item-${i}`,
  expected_quantity: 5,
  counted_quantity: i % 2 === 0 ? 4 : null,
});
const embeddedShape = (l: ReturnType<typeof line>) => ({
  id: l.id,
  item_id: l.item_id,
  expected_quantity: l.expected_quantity,
  counted_quantity: l.counted_quantity,
});

type Answer = (call: MockCall) => { data: unknown; error: { message: string } | null };
const header = (id: string, n: number) => ({
  id,
  count_number: n,
  status: 'in_progress',
  warehouse_id: 'wh1',
  started_at: '2026-12-01T00:00:00Z',
  assigned_to: null,
  notes: null,
});

function setUp(
  lineCount: number,
  opts: { wrap?: (served: Answer) => Answer; role?: string; second?: number } = {},
) {
  const all = Array.from({ length: lineCount }, (_, i) => line(i + 1));
  // A different count's lines, in the same table: never part of this answer.
  const decoys = Array.from({ length: 1500 }, (_, i) => line(900_000 + i, OTHER_CC_ID));
  const secondLines = Array.from({ length: opts.second ?? 0 }, (_, i) => line(500_000 + i, 'second-count'));
  const served = servedWithCounts([...decoys, ...all, ...secondLines]) as Answer;
  const lineReads: MockCall[] = [];
  const counts = [
    { ...header(CC_ID, 7), lines: all.slice(0, 1000).map(embeddedShape) },
    ...(opts.second !== undefined
      ? [{ ...header('second-count', 8), lines: secondLines.slice(0, 1000).map(embeddedShape) }]
      : []),
  ];
  const stub = makeSupabaseStub({
    'warehouses.select': { data: [], error: null },
    'purchase_orders.select': { data: [], error: null },
    // What the data API does to the embedded list: the first 1,000 only.
    'cycle_counts.select': { data: counts, error: null },
    'cycle_count_lines.select': (call) => {
      if (!isHeadRequest(call)) lineReads.push(call);
      return (opts.wrap ? opts.wrap(served) : served)(call);
    },
  });
  vi.mocked(getWarehouseAccess).mockResolvedValue({
    readableIds: ['wh1'],
    writableIds: ['wh1'],
    hasAllAccess: false,
    primaryWarehouseId: 'wh1',
  } as never);
  vi.mocked(withApiContext).mockResolvedValue({
    organizationId: 'org-1',
    userId: 'u1',
    role: opts.role ?? 'manager',
    supabase: stub.client,
    enabledModules: new Set(['cycle_counts']),
    permissions: new Set<string>(['cycle_counts:read']),
  } as never);
  return { lineReads, stub };
}

type Body = { openCycleCounts: Array<{ id: string; lines: Array<{ id: string; itemId: string; counted: number | null }> }> };
const get = () => GET(new NextRequest('https://test.local/api/v1/mobile/snapshot'));

beforeEach(() => vi.clearAllMocks());

describe('mobile snapshot: open cycle counts ship every line', () => {
  for (const n of [0, 1, 999]) {
    it(`a count of ${n} lines costs no extra read`, async () => {
      const { lineReads } = setUp(n);
      const res = await get();
      expect(res.status).toBe(200);
      expect(lineReads).toHaveLength(0);
      expect(((await res.json()) as Body).openCycleCounts[0]!.lines).toHaveLength(n);
    });
  }

  for (const n of [1000, 1001, 1203, 2001]) {
    it(`a count of ${n} lines ships all ${n}, each once`, async () => {
      setUp(n);
      const res = await get();
      expect(res.status).toBe(200);
      const lines = ((await res.json()) as Body).openCycleCounts[0]!.lines;
      expect(lines).toHaveLength(n);
      expect(new Set(lines.map((l) => l.id)).size).toBe(n);
      // Counted numbers ride along unchanged.
      expect(lines.find((l) => l.itemId === 'item-1000')!.counted).toBe(4);
      expect(lines.find((l) => l.itemId === 'item-1')!.counted).toBeNull();
    });
  }

  it('reads page by page on the line id, 1,000 a page, and stops at a short page', async () => {
    const { lineReads } = setUp(2001);
    await get();
    // 2,001 lines: pages of 1,000, 1,000 and 1 (the last is short).
    expect(lineReads).toHaveLength(3);
    for (const r of lineReads) {
      expect(r.args[r.methods.indexOf('order')]).toEqual(['id', { ascending: true }]);
      expect(r.args[r.methods.indexOf('limit')]).toEqual([1000]);
    }
    expect(lineReads[0]!.methods).not.toContain('gt');
    expect(lineReads[1]!.methods).toContain('gt');
    expect(lineReads[2]!.methods).toContain('gt');
  });

  it('a failed page is the cycle_count_lines 500, never a short count', async () => {
    setUp(2001, {
      wrap: (served) => (call) =>
        call.methods.includes('gt')
          ? { data: null, error: { message: 'canceling statement due to statement timeout' } }
          : served(call),
    });
    const res = await get();
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ error: 'internal_error', query: 'cycle_count_lines' });
  });

  it('an answer that is not a list is a failed read, never an empty count', async () => {
    setUp(1001, { wrap: () => () => ({ data: null, error: null }) });
    const res = await get();
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ query: 'cycle_count_lines' });
  });
});

describe('mobile snapshot: the count line re-read keeps the scope of the embedded read', () => {
  it('asks only for the lines of the count the embedded read answered, and returns none of another count', async () => {
    const { lineReads } = setUp(1001);
    const res = await get();
    const lines = ((await res.json()) as Body).openCycleCounts[0]!.lines;
    expect(lines).toHaveLength(1001);
    for (const r of lineReads) {
      expect(r.table).toBe('cycle_count_lines');
      const eqs = r.methods.flatMap((m, i) => (m === 'eq' ? [r.args[i]] : []));
      expect(eqs).toEqual([['cycle_count_id', CC_ID]]);
    }
    // The decoy count's lines (900000+) sit in the same table and never arrive.
    expect(lines.every((l) => l.itemId.startsWith('item-') && Number(l.itemId.slice(5)) <= 1001)).toBe(true);
  });

  it('reads only the counts it sends, each only when its own embedded list is full', async () => {
    const { lineReads } = setUp(10, { second: 1500 });
    const res = await get();
    const body = (await res.json()) as Body;
    expect(body.openCycleCounts.map((c) => c.lines.length)).toEqual([10, 1500]);
    expect(lineReads.length).toBe(2);
    for (const r of lineReads) {
      const eqs = r.methods.flatMap((m, i) => (m === 'eq' ? [r.args[i]] : []));
      expect(eqs).toEqual([['cycle_count_id', 'second-count']]);
    }
  });

  it('a member limited to some warehouses is read as the member, never with the service role', async () => {
    setUp(1203, { role: 'staff' });
    const res = await get();
    expect(res.status).toBe(200);
    expect(((await res.json()) as Body).openCycleCounts[0]!.lines).toHaveLength(1203);
    expect(adminClient).not.toHaveBeenCalled();
  });

  it('a caller who may not read counts sends no count read and no line read', async () => {
    const { lineReads, stub } = setUp(1203);
    vi.mocked(withApiContext).mockResolvedValue({
      organizationId: 'org-1',
      userId: 'u1',
      role: 'manager',
      supabase: stub.client,
      enabledModules: new Set(['cycle_counts']),
      permissions: new Set<string>(),
    } as never);
    const res = await get();
    expect(res.status).toBe(200);
    expect(((await res.json()) as Body).openCycleCounts).toEqual([]);
    expect(lineReads).toHaveLength(0);
  });
});
