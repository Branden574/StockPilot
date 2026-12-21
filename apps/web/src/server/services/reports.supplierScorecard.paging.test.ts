import { describe, expect, it } from 'vitest';

import {
  makeServiceContext,
  makeSupabaseStub,
  servedLikePostgrest,
  type MockCall,
} from '@/test/supabase-mock';

import { ReportsService, SUPPLIER_SCORECARD_PO_CEILING } from './reports';

/**
 * The supplier scorecard reads every purchase order of the period, page by
 * page in one stable order (newest first, id breaking ties), up to a stated
 * ceiling. Past the ceiling it says how many of how many it counted. Before,
 * it stopped at 50,000 purchase orders, in id order, with no word.
 */

type Row = Record<string, unknown>;

const DAY = 24 * 60 * 60 * 1000;

/** `count` made-up purchase orders; order i is created i seconds after the start and totals i+1. */
function orders(count: number, opts: { sameInstant?: boolean } = {}): Row[] {
  const start = Date.now() - 30 * DAY;
  return Array.from({ length: count }, (_, i) => ({
    id: `po-${String(i).padStart(6, '0')}`,
    organization_id: 'org-test',
    supplier_id: `sup-${i % 3}`,
    status: 'ordered',
    ordered_at: null,
    expected_at: null,
    received_at: null,
    total: i + 1,
    created_at: new Date(opts.sameInstant ? start : start + i * 1000).toISOString(),
    supplier: { name: `Supplier ${i % 3}` },
  }));
}

function sumTo(n: number): number {
  return (n * (n + 1)) / 2;
}

function answer(
  rows: Row[],
  hooks: {
    failCount?: boolean;
    failFrom?: number;
    pages?: number[];
    calls?: MockCall[];
    /** A new newest order is written after page 1 is served: later pages see it at the front. */
    newest?: Row;
  } = {},
) {
  const served = servedLikePostgrest(rows);
  const servedAfterWrite = hooks.newest ? servedLikePostgrest([hooks.newest, ...rows]) : served;
  return (call: MockCall) => {
    hooks.calls?.push(call);
    const select = call.args[call.methods.indexOf('select')] as unknown[] | undefined;
    if ((select?.[1] as { head?: boolean } | undefined)?.head) {
      if (hooks.failCount) return { data: null, error: { message: 'count failed' }, count: null };
      return { data: null, error: null, count: rows.length };
    }
    const range = call.args[call.methods.indexOf('range')] as number[] | undefined;
    hooks.pages?.push(range?.[0] ?? -1);
    if (hooks.failFrom !== undefined && range?.[0] === hooks.failFrom) {
      return { data: null, error: { message: 'page failed' } };
    }
    return (range?.[0] ?? 0) > 0 ? servedAfterWrite(call) : served(call);
  };
}

function run(rows: Row[], hooks = {}, ceiling?: number) {
  const stub = makeSupabaseStub({
    'purchase_orders.select': answer(rows, hooks),
    'purchase_order_items.select': { data: [], error: null },
    'organizations.select': { data: [{ timezone: 'UTC' }], error: null },
  });
  const svc = new ReportsService(makeServiceContext(stub.client));
  return svc.supplierScorecard(90, ceiling === undefined ? undefined : { ceiling });
}

describe('supplierScorecard: every purchase order of the period', () => {
  it('states its ceiling', () => {
    expect(SUPPLIER_SCORECARD_PO_CEILING).toBe(50_000);
  });

  it('counts every purchase order, past one page, with none twice or skipped', async () => {
    const pages: number[] = [];
    const report = await run(orders(3500, { sameInstant: true }), { pages });
    expect(pages).toEqual([0, 1000, 2000, 3000]);
    expect(report.totalPos).toBe(3500);
    // Each order totals i+1: a repeated or skipped order changes the sum.
    expect(report.totalSpend).toBe(sumTo(3500));
    expect(report.readCut).toBeNull();
  });

  it('is not cut at exactly the ceiling', async () => {
    const report = await run(orders(2500), {}, 2500);
    expect(report.totalPos).toBe(2500);
    expect(report.readCut).toBeNull();
  });

  it('is cut one purchase order past the ceiling, and says how many of how many', async () => {
    const report = await run(orders(2501), {}, 2500);
    expect(report.totalPos).toBe(2500);
    expect(report.readCut).toEqual({ counted: 2500, total: 2501 });
  });

  it('counts the most recent purchase orders when cut', async () => {
    const report = await run(orders(4000), {}, 2500);
    expect(report.readCut).toEqual({ counted: 2500, total: 4000 });
    // The newest 2,500 are orders 1500..3999, which total 1501..4000.
    expect(report.totalSpend).toBe(sumTo(4000) - sumTo(1500));
  });

  it('breaks ties by id when the cut falls inside orders of the same instant', async () => {
    const report = await run(orders(3000, { sameInstant: true }), {}, 1500);
    expect(report.totalPos).toBe(1500);
    expect(report.totalSpend).toBe(sumTo(3000) - sumTo(1500));
  });

  it('reads the exact count only when it was cut', async () => {
    const calls: MockCall[] = [];
    await run(orders(10), { calls });
    const heads = calls.filter(
      (c) => (c.args[c.methods.indexOf('select')]?.[1] as { head?: boolean } | undefined)?.head,
    );
    expect(heads).toHaveLength(0);
  });

  it('counts the period with the filters of its own read', async () => {
    const calls: MockCall[] = [];
    await run(orders(2600), { calls }, 2500);
    const head = calls.find(
      (c) => (c.args[c.methods.indexOf('select')]?.[1] as { head?: boolean } | undefined)?.head,
    )!;
    expect(head.methods.filter((m) => m !== 'select')).toEqual(['eq', 'not', 'gte', 'lte']);
    expect(head.args[head.methods.indexOf('eq')]).toEqual(['organization_id', 'org-test']);
  });

  it('says there are more when the exact count cannot be read', async () => {
    const report = await run(orders(2600), { failCount: true }, 2500);
    expect(report.readCut).toEqual({ counted: 2500, total: null });
  });

  it('fails when a later page fails, never answering a partial scorecard as the whole', async () => {
    await expect(run(orders(3500), { failFrom: 2000 })).rejects.toMatchObject({
      code: 'internal_error',
    });
  });

  it('counts no order twice when a newer order is written between two pages (it falls after the fixed upper edge)', async () => {
    const newest = { ...orders(1)[0], id: 'po-999999', total: 100000, created_at: new Date(Date.now() + 60_000).toISOString() };
    const report = await run(orders(2500), { newest });
    expect(report.totalPos).toBe(2500);
    expect(report.totalSpend).toBe(sumTo(2500));
  });

  it('drops an order id it has already read, as a second guard, when a write inside the edge shifts the pages', async () => {
    const newest = { ...orders(1)[0], id: 'po-999999', total: 100000, created_at: new Date(Date.now() - DAY).toISOString() };
    const report = await run(orders(2500), { newest });
    // Page 2 starts with page 1's last order again; it is counted once. The written order is
    // newer than every row, so it was in page 1's view only if it existed then: it did not.
    expect(report.totalPos).toBe(2500);
    expect(report.totalSpend).toBe(sumTo(2500));
  });

  it('keeps the cut right when repeated ids use up rows of the read', async () => {
    const newest = { ...orders(1)[0], id: 'po-999999', total: 100000, created_at: new Date(Date.now() - DAY).toISOString() };
    const report = await run(orders(2600), { newest }, 2500);
    expect(report.readCut).toEqual({ counted: 2499, total: 2600 });
  });

  it('puts the same upper edge on every page and on the exact count', async () => {
    const calls: MockCall[] = [];
    await run(orders(2600), { calls }, 2500);
    const edges = calls.map((c) => {
      const i = c.methods.indexOf('lte');
      return i < 0 ? null : (c.args[i] as unknown[]).join('|');
    });
    expect(edges.length).toBeGreaterThanOrEqual(4);
    expect(edges.every((e) => e !== null && e === edges[0])).toBe(true);
    expect(edges[0]).toMatch(/^created_at\|\d{4}-/);
  });
});
