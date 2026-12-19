import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The phone's sync reads full orders and counts again, but not without limit.
 *
 * The snapshot is one function response and the platform refuses one over
 * 4.5 MB, so a 50,000-line count read in full would fail the sync of every
 * phone of the organization. Lines read again are limited per parent
 * (5,000) and per snapshot (10,000, spent in the order parents are sent:
 * orders, then counts). A parent that is not read in full keeps its first
 * 1,000 lines and says so (linesCut, lineCount); a count of its lines is
 * asked first (head request); a failed count fails the snapshot.
 */

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/auth/warehouse', () => ({ getWarehouseAccess: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetAt: Date.now() + 60_000 })),
}));

import { withApiContext } from '@/lib/auth/api-context';
import { makeSupabaseStub, type MockCall } from '@/test/supabase-mock';

import { MAX_REREAD_LINES_PER_PARENT, MAX_REREAD_LINES_PER_SNAPSHOT } from './line-reread';
import { isHeadRequest, servedWithCounts } from './reread-test-helpers';
import { GET } from './route';

const uid = (kind: number, parent: number, i: number) =>
  `${kind}0000000-0000-4000-80${String(parent).padStart(2, '0')}-${String(i).padStart(12, '0')}`;

type Failing = { head?: 'po' | 'cc'; headNoNumber?: 'po' | 'cc'; page?: 'po' | 'cc' };

function setUp(opts: { pos?: number[]; counts?: number[]; failing?: Failing }) {
  const poRows: Array<Record<string, unknown>> = [];
  const ccRows: Array<Record<string, unknown>> = [];
  const pos = (opts.pos ?? []).map((n, p) => {
    const id = `po-${p}`;
    const lines = Array.from({ length: n }, (_, i) => ({
      id: uid(1, p, i + 1),
      organization_id: 'org-1',
      purchase_order_id: id,
      item_id: `item-${i}`,
      quantity_ordered: 2,
      quantity_received: 0,
      unit_cost: 1.5,
    }));
    poRows.push(...lines);
    return {
      id,
      po_number: `PO-${p}`,
      status: 'ordered',
      expected_at: null,
      destination: null,
      items: lines.slice(0, 1000),
    };
  });
  const counts = (opts.counts ?? []).map((n, c) => {
    const id = `cc-${c}`;
    const lines = Array.from({ length: n }, (_, i) => ({
      id: uid(2, c, i + 1),
      cycle_count_id: id,
      item_id: `item-${i}`,
      expected_quantity: 5,
      counted_quantity: null,
    }));
    ccRows.push(...lines);
    return {
      id,
      count_number: c + 1,
      status: 'in_progress',
      warehouse_id: 'wh1',
      started_at: '2026-12-01T00:00:00Z',
      assigned_to: null,
      notes: null,
      lines: lines.slice(0, 1000).map((l) => ({
        id: l.id,
        item_id: l.item_id,
        expected_quantity: l.expected_quantity,
        counted_quantity: l.counted_quantity,
      })),
    };
  });
  const reads = { poHead: [] as MockCall[], poPage: [] as MockCall[], ccHead: [] as MockCall[], ccPage: [] as MockCall[] };
  const answer = (rows: Array<Record<string, unknown>>, kind: 'po' | 'cc') => {
    const served = servedWithCounts(rows);
    return (call: MockCall) => {
      const head = isHeadRequest(call);
      (reads as Record<string, MockCall[]>)[`${kind}${head ? 'Head' : 'Page'}`]!.push(call);
      const fail = head ? opts.failing?.head === kind : opts.failing?.page === kind;
      if (head && opts.failing?.headNoNumber === kind) return { data: null, error: null };
      if (fail) return { data: null, error: { message: 'canceling statement due to statement timeout' } };
      return served(call);
    };
  };
  const stub = makeSupabaseStub({
    'warehouses.select': { data: [], error: null },
    'purchase_orders.select': { data: pos, error: null },
    'cycle_counts.select': { data: counts, error: null },
    'purchase_order_items.select': answer(poRows, 'po'),
    'cycle_count_lines.select': answer(ccRows, 'cc'),
  });
  vi.mocked(withApiContext).mockResolvedValue({
    organizationId: 'org-1',
    userId: 'u1',
    role: 'manager',
    supabase: stub.client,
    enabledModules: new Set(['purchase_orders', 'cycle_counts']),
    permissions: new Set<string>(['purchase_orders:read', 'cycle_counts:read']),
  } as never);
  return reads;
}

type Parent = { id: string; lines: unknown[]; linesCut?: boolean; lineCount?: number };
type Body = { openPOs: Parent[]; openCycleCounts: Parent[] };
const get = async () => {
  const res = await GET(new NextRequest('https://test.local/api/v1/mobile/snapshot'));
  return { res, body: res.status === 200 ? ((await res.json()) as Body) : null };
};
const CEIL = MAX_REREAD_LINES_PER_PARENT;

beforeEach(() => vi.clearAllMocks());

describe('the limits themselves', () => {
  it('are 5,000 lines a parent and 10,000 a snapshot', () => {
    expect(MAX_REREAD_LINES_PER_PARENT).toBe(5_000);
    expect(MAX_REREAD_LINES_PER_SNAPSHOT).toBe(10_000);
  });
});

describe.each([
  { kind: 'count', key: 'counts', read: 'cc' },
  { kind: 'order', key: 'pos', read: 'po' },
] as const)('a $kind within the limits is whole, one past them is marked', ({ key, read }) => {
  const field = (b: Body) => (key === 'counts' ? b.openCycleCounts : b.openPOs);
  const heads = (r: ReturnType<typeof setUp>) => (read === 'cc' ? r.ccHead : r.poHead);
  const pages = (r: ReturnType<typeof setUp>) => (read === 'cc' ? r.ccPage : r.poPage);

  it('999 lines: no count, no page, no marks', async () => {
    const r = setUp({ [key]: [999] });
    const { body } = await get();
    expect(heads(r)).toHaveLength(0);
    expect(pages(r)).toHaveLength(0);
    expect(field(body!)[0]!.lines).toHaveLength(999);
    expect(field(body!)[0]).not.toHaveProperty('linesCut');
    expect(field(body!)[0]).not.toHaveProperty('lineCount');
  });

  it('exactly 1,000 lines: counted, nothing read again, not marked', async () => {
    const r = setUp({ [key]: [1000] });
    const { body } = await get();
    expect(heads(r)).toHaveLength(1);
    expect(pages(r)).toHaveLength(0);
    expect(field(body!)[0]!.lines).toHaveLength(1000);
    expect(field(body!)[0]).not.toHaveProperty('linesCut');
  });

  it('1,001 lines, under the ceiling: whole and not marked', async () => {
    const r = setUp({ [key]: [1001] });
    const { body } = await get();
    expect(heads(r)).toHaveLength(1);
    expect(field(body!)[0]!.lines).toHaveLength(1001);
    expect(field(body!)[0]).not.toHaveProperty('linesCut');
  });

  it('exactly the ceiling: whole', async () => {
    setUp({ [key]: [CEIL] });
    const { body } = await get();
    expect(field(body!)[0]!.lines).toHaveLength(CEIL);
    expect(field(body!)[0]).not.toHaveProperty('linesCut');
  });

  it('one line past the ceiling: keeps its first 1,000, is marked with the exact count, and only the count is asked for', async () => {
    const r = setUp({ [key]: [CEIL + 1] });
    const { res, body } = await get();
    expect(res.status).toBe(200);
    const parent = field(body!)[0]!;
    expect(parent.lines).toHaveLength(1000);
    expect(parent.linesCut).toBe(true);
    expect(parent.lineCount).toBe(CEIL + 1);
    expect(heads(r)).toHaveLength(1);
    expect(pages(r)).toHaveLength(0);
  });

  it('a count that fails is the named query 500, never a silent skip', async () => {
    setUp({ [key]: [2001], failing: { head: read } });
    const { res } = await get();
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ query: read === 'cc' ? 'cycle_count_lines' : 'po_lines' });
  });

  it('a count that answers no number is the named query 500', async () => {
    setUp({ [key]: [2001], failing: { headNoNumber: read } });
    const { res } = await get();
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ query: read === 'cc' ? 'cycle_count_lines' : 'po_lines' });
  });

  it('the budget: three parents of 4,000 lines, the third is marked, the first two whole', async () => {
    const r = setUp({ [key]: [4000, 4000, 4000] });
    const { body } = await get();
    const parents = field(body!);
    expect(parents.map((p) => p.lines.length)).toEqual([4000, 4000, 1000]);
    expect(parents[0]).not.toHaveProperty('linesCut');
    expect(parents[1]).not.toHaveProperty('linesCut');
    expect(parents[2]!.linesCut).toBe(true);
    expect(parents[2]!.lineCount).toBe(4000);
    // The third parent was counted and never paged.
    expect(heads(r)).toHaveLength(3);
    const asked = pages(r).flatMap((c) => c.methods.flatMap((m, i) => (m === 'eq' && String(c.args[i]?.[0]).endsWith('_id') && c.args[i]?.[0] !== 'organization_id' ? [String(c.args[i]?.[1])] : [])));
    const prefix = key === 'counts' ? 'cc' : 'po';
    expect(new Set(asked)).toEqual(new Set([`${prefix}-0`, `${prefix}-1`]));
  });

  it('a later parent that still fits what is left is read in full', async () => {
    setUp({ [key]: [4000, 4000, 4000, 1500] });
    const { body } = await get();
    expect(field(body!).map((p) => p.lines.length)).toEqual([4000, 4000, 1000, 1500]);
    expect(field(body!)[2]!.linesCut).toBe(true);
    expect(field(body!)[3]).not.toHaveProperty('linesCut');
  });

  it('the budget is spent in the order the parents are sent, and spends exactly the count', async () => {
    // 5,000 + 5,000 = the whole budget; a third parent of 1,001 lines is marked.
    setUp({ [key]: [CEIL, CEIL, 1001] });
    const { body } = await get();
    expect(field(body!).map((p) => p.lines.length)).toEqual([CEIL, CEIL, 1000]);
    expect(field(body!)[2]!.linesCut).toBe(true);
    expect(field(body!)[2]!.lineCount).toBe(1001);
  });
});

describe('the count and the pages repeat the scope of the embedded read', () => {
  const eqs = (c: MockCall) => c.methods.flatMap((m, i) => (m === 'eq' ? [c.args[i] as [string, unknown]] : []));

  it('an order: its id and the organization, on the count and on every page', async () => {
    const r = setUp({ pos: [2001] });
    await get();
    expect(r.poHead).toHaveLength(1);
    for (const c of [...r.poHead, ...r.poPage]) {
      expect(eqs(c)).toEqual([
        ['purchase_order_id', 'po-0'],
        ['organization_id', 'org-1'],
      ]);
    }
  });

  it('a count: its id, on the count and on every page', async () => {
    const r = setUp({ counts: [2001] });
    await get();
    expect(r.ccHead).toHaveLength(1);
    for (const c of [...r.ccHead, ...r.ccPage]) expect(eqs(c)).toEqual([['cycle_count_id', 'cc-0']]);
  });
});

describe('one budget for the orders and the counts of an answer', () => {
  it('orders are read first; a count that no longer fits is marked', async () => {
    setUp({ pos: [4000, 4000], counts: [3000, 1500] });
    const { body } = await get();
    expect(body!.openPOs.map((p) => p.lines.length)).toEqual([4000, 4000]);
    expect(body!.openCycleCounts.map((c) => c.lines.length)).toEqual([1000, 1500]);
    expect(body!.openCycleCounts[0]!.linesCut).toBe(true);
    expect(body!.openCycleCounts[0]!.lineCount).toBe(3000);
    expect(body!.openCycleCounts[1]).not.toHaveProperty('linesCut');
  });

  it('an order past the ceiling does not spend the budget', async () => {
    setUp({ pos: [CEIL + 1], counts: [CEIL, CEIL] });
    const { body } = await get();
    expect(body!.openPOs[0]!.linesCut).toBe(true);
    expect(body!.openCycleCounts.map((c) => c.lines.length)).toEqual([CEIL, CEIL]);
  });

  it('a failed page is still the named query 500', async () => {
    setUp({ counts: [2001], failing: { page: 'cc' } });
    const { res } = await get();
    expect(res.status).toBe(500);
    expect(await res.json()).toMatchObject({ query: 'cycle_count_lines' });
  });
});
