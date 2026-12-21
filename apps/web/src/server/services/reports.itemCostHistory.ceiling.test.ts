import { describe, expect, it } from 'vitest';

import { makeServiceContext, makeSupabaseStub, type MockCall } from '@/test/supabase-mock';

import { ITEM_COST_HISTORY_LINE_CEILING, ReportsService } from './reports';

/**
 * The item cost history reads the purchase order lines and the receipt lines
 * of one item, each up to a stated ceiling. Past a ceiling the report says how
 * many of how many lines it counted. Before, each read stopped at 10,000 lines
 * with no word.
 */

const ITEM = '11111111-2222-4333-8444-555555555555';

type Row = Record<string, unknown>;

/** `count` made-up purchase order lines; line i costs i+1. */
function poLines(count: number): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `pol-${String(i).padStart(6, '0')}`,
    unit_cost: i + 1,
    purchase_order_id: `po-${i}`,
    po: {
      id: `po-${i}`,
      supplier_id: 'sup-a',
      ordered_at: '2026-06-01T00:00:00.000Z',
      created_at: '2026-06-01T00:00:00.000Z',
      supplier: { name: 'Acme' },
    },
  }));
}

function receiptLines(count: number): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `rl-${String(i).padStart(6, '0')}`,
    unit_cost: i + 1,
    item_id: ITEM,
    receipt: {
      id: `rc-${i}`,
      organization_id: 'org-test',
      status: 'posted',
      received_at: '2026-06-02T00:00:00.000Z',
      po: { supplier_id: 'sup-a', supplier: { name: 'Acme' } },
    },
  }));
}

/** Serves one table's rows by `.range`, in id order, and answers a head request with the count. */
function serve(rows: Row[], hooks: { failCount?: boolean; calls?: MockCall[] } = {}) {
  return (call: MockCall) => {
    hooks.calls?.push(call);
    const select = call.args[call.methods.indexOf('select')] as unknown[] | undefined;
    if ((select?.[1] as { head?: boolean } | undefined)?.head) {
      if (hooks.failCount) return { data: null, error: { message: 'count failed' }, count: null };
      return { data: null, error: null, count: rows.length };
    }
    const range = call.args[call.methods.indexOf('range')] as [number, number];
    return { data: rows.slice(range[0], Math.min(range[1], range[0] + 999) + 1), error: null };
  };
}

function run(
  po: Row[],
  rc: Row[],
  opts: { ceiling?: number; failCount?: boolean; poCalls?: MockCall[]; rcCalls?: MockCall[] } = {},
) {
  const stub = makeSupabaseStub({
    'purchase_order_items.select': serve(po, { failCount: opts.failCount, calls: opts.poCalls }),
    'receipt_lines.select': serve(rc, { failCount: opts.failCount, calls: opts.rcCalls }),
    'organizations.select': { data: [{ timezone: 'UTC' }], error: null },
    'inventory_items.select': { data: { id: ITEM }, error: null },
  });
  const svc = new ReportsService(makeServiceContext(stub.client));
  return svc.itemCostHistoryReport(ITEM, opts.ceiling === undefined ? undefined : { ceiling: opts.ceiling });
}

function sumTo(n: number): number {
  return (n * (n + 1)) / 2;
}

describe('itemCostHistory: every line up to a stated ceiling', () => {
  it('states its ceiling', () => {
    expect(ITEM_COST_HISTORY_LINE_CEILING).toBe(10_000);
  });

  it('counts every line of both sources when neither reaches the ceiling', async () => {
    const h = await run(poLines(2500), receiptLines(1500), { ceiling: 3000 });
    expect(h.pointCount).toBe(4000);
    expect(h.readCut).toBeNull();
  });

  it('is not cut at exactly the ceiling', async () => {
    const h = await run(poLines(2500), receiptLines(10), { ceiling: 2500 });
    expect(h.pointCount).toBe(2510);
    expect(h.readCut).toBeNull();
  });

  it('is not cut at exactly the ceiling on receipt lines either', async () => {
    const h = await run(poLines(10), receiptLines(2500), { ceiling: 2500 });
    expect(h.pointCount).toBe(2510);
    expect(h.readCut).toBeNull();
  });

  it('is cut one purchase order line past the ceiling, and says how many of how many', async () => {
    const h = await run(poLines(2501), receiptLines(10), { ceiling: 2500 });
    expect(h.pointCount).toBe(2510);
    expect(h.readCut).toEqual({ orderLines: { counted: 2500, total: 2501 }, receiptLines: null });
    // Lines in id order: the first 2,500 cost 1..2500, and the ten receipts cost 1..10.
    expect(h.avgUnitCost).toBeCloseTo((sumTo(2500) + sumTo(10)) / 2510, 6);
  });

  it('is cut on receipt lines alone, and on both', async () => {
    const one = await run(poLines(10), receiptLines(2600), { ceiling: 2500 });
    expect(one.readCut).toEqual({ orderLines: null, receiptLines: { counted: 2500, total: 2600 } });
    const both = await run(poLines(2700), receiptLines(2600), { ceiling: 2500 });
    expect(both.readCut).toEqual({
      orderLines: { counted: 2500, total: 2700 },
      receiptLines: { counted: 2500, total: 2600 },
    });
    expect(both.pointCount).toBe(5000);
  });

  it('says there are more when the exact count cannot be read', async () => {
    const h = await run(poLines(2600), receiptLines(10), { ceiling: 2500, failCount: true });
    expect(h.readCut).toEqual({ orderLines: { counted: 2500, total: null }, receiptLines: null });
  });

  it('reads the exact count only when a source was cut, with the filters of its own read', async () => {
    const poCalls: MockCall[] = [];
    const rcCalls: MockCall[] = [];
    await run(poLines(10), receiptLines(10), { poCalls, rcCalls });
    const isHead = (c: MockCall) =>
      (c.args[c.methods.indexOf('select')]?.[1] as { head?: boolean } | undefined)?.head === true;
    expect(poCalls.filter(isHead)).toHaveLength(0);
    expect(rcCalls.filter(isHead)).toHaveLength(0);

    const cutPo: MockCall[] = [];
    const cutRc: MockCall[] = [];
    await run(poLines(2600), receiptLines(2600), { ceiling: 2500, poCalls: cutPo, rcCalls: cutRc });
    const poHead = cutPo.find(isHead)!;
    const rcHead = cutRc.find(isHead)!;
    expect(poHead.methods).toEqual(expect.arrayContaining(['eq']));
    expect(poHead.args.filter((_a, i) => poHead.methods[i] === 'eq').map((a) => a.join('='))).toEqual([
      'organization_id=org-test',
      `item_id=${ITEM}`,
    ]);
    expect(rcHead.args.filter((_a, i) => rcHead.methods[i] === 'eq').map((a) => a.join('='))).toEqual([
      `item_id=${ITEM}`,
      'receipt.organization_id=org-test',
      'receipt.status=posted',
    ]);
  });
});
