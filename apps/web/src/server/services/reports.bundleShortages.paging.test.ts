import { describe, expect, it } from 'vitest';

import {
  makeServiceContext,
  makeSupabaseStub,
  servedLikePostgrest,
  type MockCall,
} from '@/test/supabase-mock';

import { ReportsService } from './reports';

/**
 * Bundle shortages reads every shortage event of the period, page by page in
 * one stable order (newest first, id breaking ties), up to a stated ceiling.
 * Past the ceiling the report says how many of how many it counted. Before,
 * the read stopped at 5,000 events and the totals were short with no word.
 */

type Row = Record<string, unknown>;

/** `count` made-up events spread over 40 items; event i says "short {i+1} units". */
function events(count: number, opts: { sameInstant?: boolean } = {}): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `ev-${String(i).padStart(6, '0')}`,
    item_id: `item-${String(i % 40).padStart(3, '0')}`,
    notes: `short ${i + 1} units during bundle distribution`,
    created_at: opts.sameInstant
      ? '2026-12-01T10:00:00.000Z'
      : new Date(Date.UTC(2026, 11, 1, 0, 0, 0) + i * 1000).toISOString(),
    organization_id: 'org-test',
    movement_type: 'bundle_shortage',
    item: { id: `item-${String(i % 40).padStart(3, '0')}`, name: `Item ${i % 40}`, sku: `SKU-${i % 40}` },
  }));
}

function sumTo(n: number): number {
  return (n * (n + 1)) / 2;
}

/** Serves the events like PostgREST, and answers the exact count for a head request. */
function answer(
  rows: Row[],
  hooks: {
    failFrom?: number;
    failCount?: boolean;
    pages?: number[];
    /** A new newest event is written after page 1 is served: later pages see it at the front. */
    newest?: Row;
    calls?: MockCall[];
  } = {},
) {
  const served = servedLikePostgrest(rows);
  const servedAfterWrite = hooks.newest ? servedLikePostgrest([hooks.newest, ...rows]) : served;
  return (call: MockCall) => {
    hooks.calls?.push(call);
    const select = call.args[call.methods.indexOf('select')] as unknown[] | undefined;
    const options = select?.[1] as { head?: boolean } | undefined;
    if (options?.head) {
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
  const stub = makeSupabaseStub({ 'stock_movements.select': answer(rows, hooks) });
  const svc = new ReportsService(makeServiceContext(stub.client));
  return { stub, result: svc.bundleShortages(90, ceiling === undefined ? undefined : { ceiling }) };
}

describe('bundleShortages: every event of the period', () => {
  it('counts all 7,442 events, not the first 5,000', async () => {
    const { result } = run(events(7442));
    const report = await result;
    expect(report.totalEvents).toBe(7442);
    expect(report.totalUnitsShort).toBe(sumTo(7442));
    expect(report.readCut).toBeNull();
  });

  it('reads in pages of 1,000 with no row twice and none skipped, even when every event has the same time', async () => {
    const pages: number[] = [];
    const { result } = run(events(3500, { sameInstant: true }), { pages });
    const report = await result;
    expect(pages).toEqual([0, 1000, 2000, 3000]);
    expect(report.totalEvents).toBe(3500);
    // Unique "short n units" per event: a repeated or skipped event changes the sum.
    expect(report.totalUnitsShort).toBe(sumTo(3500));
  });

  it('is not cut at exactly the ceiling', async () => {
    const report = await run(events(2500), {}, 2500).result;
    expect(report.totalEvents).toBe(2500);
    expect(report.readCut).toBeNull();
  });

  it('is cut one event past the ceiling, and says how many of how many', async () => {
    const report = await run(events(2501), {}, 2500).result;
    expect(report.totalEvents).toBe(2500);
    expect(report.readCut).toEqual({ counted: 2500, total: 2501 });
  });

  it('counts the most recent events when cut, with no repeat or gap across pages', async () => {
    const rows = events(4000);
    const report = await run(rows, {}, 2500).result;
    expect(report.readCut).toEqual({ counted: 2500, total: 4000 });
    // The newest 2,500 are events 1500..3999, which say "short 1501..4000 units".
    expect(report.totalUnitsShort).toBe(sumTo(4000) - sumTo(1500));
  });

  it('breaks ties by id when the cut falls inside events of the same instant', async () => {
    const rows = events(3000, { sameInstant: true });
    const report = await run(rows, {}, 1500).result;
    expect(report.totalEvents).toBe(1500);
    // Newest first with id descending: the highest 1,500 ids are events 1500..2999.
    expect(report.totalUnitsShort).toBe(sumTo(3000) - sumTo(1500));
  });

  it('reads the exact count only when it was cut', async () => {
    const heads: unknown[] = [];
    const rows = events(10);
    const stub = makeSupabaseStub({
      'stock_movements.select': (call: MockCall) => {
        const select = call.args[call.methods.indexOf('select')] as unknown[] | undefined;
        if ((select?.[1] as { head?: boolean } | undefined)?.head) heads.push(call);
        return answer(rows)(call);
      },
    });
    await new ReportsService(makeServiceContext(stub.client)).bundleShortages(90);
    expect(heads).toHaveLength(0);
  });

  it('says there are more when the exact count cannot be read', async () => {
    const report = await run(events(2600), { failCount: true }, 2500).result;
    expect(report.readCut).toEqual({ counted: 2500, total: null });
  });

  it('fails when a later page fails, never answering a partial total as the whole', async () => {
    const { result } = run(events(3500), { failFrom: 2000 });
    await expect(result).rejects.toMatchObject({ code: 'internal_error' });
  });

  it('counts no event twice when a newer event is written between two pages (it falls after the fixed upper edge)', async () => {
    const rows = events(2500);
    const newest = {
      ...events(1)[0],
      id: 'ev-999999',
      notes: 'short 100000 units during bundle distribution',
      created_at: new Date(Date.now() + 60_000).toISOString(),
    };
    const report = await run(rows, { newest }).result;
    expect(report.totalEvents).toBe(2500);
    expect(report.totalUnitsShort).toBe(sumTo(2500));
  });

  it('drops an event id it has already read, as a second guard, when a write inside the edge shifts the pages', async () => {
    const rows = events(2500);
    const newest = {
      ...events(1)[0],
      id: 'ev-999999',
      notes: 'short 100000 units during bundle distribution',
      created_at: new Date(Date.UTC(2026, 11, 2)).toISOString(),
    };
    const report = await run(rows, { newest }).result;
    // Page 2 starts with page 1's last event again; it is counted once.
    expect(report.totalEvents).toBe(2500);
    expect(report.totalUnitsShort).toBe(sumTo(2500));
  });

  it('keeps the cut right when repeated ids use up rows of the read', async () => {
    const rows = events(2600);
    const newest = {
      ...events(1)[0],
      id: 'ev-999999',
      notes: 'short 100000 units during bundle distribution',
      created_at: new Date(Date.UTC(2026, 11, 2)).toISOString(),
    };
    const report = await run(rows, { newest }, 2500).result;
    expect(report.readCut).toEqual({ counted: 2499, total: 2600 });
  });

  it('puts the same upper edge on every page and on the exact count', async () => {
    const calls: MockCall[] = [];
    await run(events(2600), { calls }, 2500).result;
    const edges = calls.map((c) => {
      const i = c.methods.indexOf('lte');
      return i < 0 ? null : (c.args[i] as unknown[]).join('|');
    });
    expect(edges.length).toBeGreaterThanOrEqual(4);
    expect(edges.every((e) => e !== null && e === edges[0])).toBe(true);
    expect(edges[0]).toMatch(/^created_at\|\d{4}-/);
  });
});
