import { describe, expect, it } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import { orgDayOf } from '@/lib/reports/org-day';

import { ReportsService } from './reports';
import { ServiceError } from './context';

/**
 * itemCostHistory builds a per-supplier, chronological unit_cost series from
 * two of our OWN tables — purchase_order_items (committed) and receipt_lines
 * (paid) — org-scoped via the ctx client. These tests mock supabase and
 * assert the merge/sort/aggregation logic and the org-scoping filters.
 */
describe('ReportsService.itemCostHistory', () => {
  const ITEM = '11111111-2222-4333-8444-555555555555';

  it('asks for PO lines and receipt lines together, not one after the other', async () => {
    // A lazy PostgREST-like builder: a read starts when awaited (.then), and
    // answers only when the test says so.
    const started: string[] = [];
    const answer: Record<string, (v: { data: unknown[]; error: null }) => void> = {};
    const client = {
      from(table: string) {
        const builder: Record<string, unknown> = new Proxy(
          {},
          {
            get(_t, prop: string) {
              if (prop === 'then') {
                return (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) => {
                  started.push(table);
                  return new Promise((resolve) => {
                    answer[table] = resolve;
                  }).then(onFulfilled, onRejected);
                };
              }
              return () => builder;
            },
          },
        );
        return builder;
      },
    };
    const svc = new ReportsService(makeServiceContext(client as never));
    const history = svc.itemCostHistory(ITEM);
    await new Promise((r) => setTimeout(r, 0));
    // Both reads are out before either has answered.
    expect(started).toEqual(['purchase_order_items', 'receipt_lines']);
    answer.purchase_order_items!({ data: [], error: null });
    answer.receipt_lines!({ data: [], error: null });
    const result = await history;
    expect(result.pointCount).toBe(0);
  });

  it('merges PO + receipt unit costs into chronological per-supplier series', async () => {
    const stub = makeSupabaseStub({
      'purchase_order_items.select': {
        data: [
          {
            unit_cost: 10,
            purchase_order_id: 'po-1',
            po: {
              id: 'po-1',
              supplier_id: 'sup-a',
              ordered_at: '2026-01-01T00:00:00Z',
              created_at: '2025-12-30T00:00:00Z',
              supplier: { name: 'Acme' },
            },
          },
          {
            unit_cost: 12,
            purchase_order_id: 'po-2',
            po: {
              id: 'po-2',
              supplier_id: 'sup-a',
              ordered_at: '2026-03-01T00:00:00Z',
              created_at: '2026-02-28T00:00:00Z',
              supplier: { name: 'Acme' },
            },
          },
        ],
        error: null,
      },
      'receipt_lines.select': {
        data: [
          {
            unit_cost: 11,
            item_id: ITEM,
            receipt: {
              id: 'rc-1',
              organization_id: 'org-test',
              status: 'posted',
              received_at: '2026-02-01T00:00:00Z',
              po: { supplier_id: 'sup-a', supplier: { name: 'Acme' } },
            },
          },
        ],
        error: null,
      },
    });
    const svc = new ReportsService(makeServiceContext(stub.client));

    const result = await svc.itemCostHistory(ITEM);

    expect(result.itemId).toBe(ITEM);
    expect(result.series).toHaveLength(1);
    const acme = result.series[0]!;
    expect(acme.supplierId).toBe('sup-a');
    expect(acme.supplierName).toBe('Acme');
    // PO(2026-01, 10) → receipt(2026-02, 11) → PO(2026-03, 12), chronological.
    expect(acme.points.map((p) => p.unitCost)).toEqual([10, 11, 12]);
    expect(acme.points.map((p) => p.date)).toEqual([
      '2026-01-01T00:00:00Z',
      '2026-02-01T00:00:00Z',
      '2026-03-01T00:00:00Z',
    ]);
    expect(acme.points.map((p) => p.source)).toEqual([
      'purchase_order',
      'receipt',
      'purchase_order',
    ]);
    // Aggregates across all 3 observations.
    expect(result.pointCount).toBe(3);
    expect(result.lastUnitCost).toBe(12); // newest date
    expect(result.avgUnitCost).toBe((10 + 11 + 12) / 3);
  });

  it('org-scopes both queries — PO by organization_id, receipt_lines via parent receipt', async () => {
    const stub = makeSupabaseStub({
      'purchase_order_items.select': { data: [], error: null },
      'receipt_lines.select': { data: [], error: null },
    });
    const svc = new ReportsService(
      makeServiceContext(stub.client, { organizationId: 'org-9' }),
    );

    await svc.itemCostHistory(ITEM);

    // PO lines: organization_id + item_id eq filters.
    const poArgs = stub.chainArgs.get('purchase_order_items.select') ?? [];
    const poChain = stub.chains.get('purchase_order_items.select') ?? [];
    const poEq = new Map(
      poChain
        .map((m, i) => ({ m, a: poArgs[i] }))
        .filter((c) => c.m === 'eq')
        .map((c) => [c.a![0] as string, c.a![1]]),
    );
    expect(poEq.get('organization_id')).toBe('org-9');
    expect(poEq.get('item_id')).toBe(ITEM);

    // Receipt lines: scoped via the embedded receipt's org + posted status,
    // and filtered to this item.
    const rcArgs = stub.chainArgs.get('receipt_lines.select') ?? [];
    const rcChain = stub.chains.get('receipt_lines.select') ?? [];
    const rcEq = new Map(
      rcChain
        .map((m, i) => ({ m, a: rcArgs[i] }))
        .filter((c) => c.m === 'eq')
        .map((c) => [c.a![0] as string, c.a![1]]),
    );
    expect(rcEq.get('item_id')).toBe(ITEM);
    expect(rcEq.get('receipt.organization_id')).toBe('org-9');
    expect(rcEq.get('receipt.status')).toBe('posted');
  });

  it('separates suppliers and orders series by most-recent observation', async () => {
    const stub = makeSupabaseStub({
      'purchase_order_items.select': {
        data: [
          {
            unit_cost: 5,
            purchase_order_id: 'po-a',
            po: {
              id: 'po-a',
              supplier_id: 'sup-old',
              ordered_at: '2025-01-01T00:00:00Z',
              created_at: '2025-01-01T00:00:00Z',
              supplier: { name: 'Old Co' },
            },
          },
          {
            unit_cost: 7,
            purchase_order_id: 'po-b',
            po: {
              id: 'po-b',
              supplier_id: 'sup-new',
              ordered_at: '2026-05-01T00:00:00Z',
              created_at: '2026-05-01T00:00:00Z',
              supplier: { name: 'New Co' },
            },
          },
        ],
        error: null,
      },
      'receipt_lines.select': { data: [], error: null },
    });
    const svc = new ReportsService(makeServiceContext(stub.client));

    const result = await svc.itemCostHistory(ITEM);

    expect(result.series.map((s) => s.supplierId)).toEqual(['sup-new', 'sup-old']);
    expect(result.series.map((s) => s.supplierName)).toEqual(['New Co', 'Old Co']);
  });

  it('falls back to created_at when a PO has no ordered_at, and buckets null supplier', async () => {
    const stub = makeSupabaseStub({
      'purchase_order_items.select': {
        data: [
          {
            unit_cost: 9,
            purchase_order_id: 'po-x',
            po: {
              id: 'po-x',
              supplier_id: null,
              ordered_at: null,
              created_at: '2026-04-15T00:00:00Z',
              supplier: null,
            },
          },
        ],
        error: null,
      },
      'receipt_lines.select': { data: [], error: null },
    });
    const svc = new ReportsService(makeServiceContext(stub.client));

    const result = await svc.itemCostHistory(ITEM);

    expect(result.series).toHaveLength(1);
    expect(result.series[0]!.supplierId).toBe('__none');
    expect(result.series[0]!.supplierName).toBe('No supplier');
    expect(result.series[0]!.points[0]!.date).toBe('2026-04-15T00:00:00Z');
  });

  it('flattens PostgREST array embeds and skips receipt rows the join filtered out', async () => {
    const stub = makeSupabaseStub({
      'purchase_order_items.select': {
        data: [
          {
            unit_cost: 8,
            purchase_order_id: 'po-1',
            // PostgREST sometimes returns embeds as single-element arrays.
            po: [
              {
                id: 'po-1',
                supplier_id: 'sup-a',
                ordered_at: '2026-01-01T00:00:00Z',
                created_at: '2026-01-01T00:00:00Z',
                supplier: [{ name: 'Acme' }],
              },
            ],
          },
        ],
        error: null,
      },
      'receipt_lines.select': {
        data: [
          // receipt === null means the embedded-join org/status filter
          // excluded this row — must be skipped, not crash.
          { unit_cost: 999, item_id: ITEM, receipt: null },
        ],
        error: null,
      },
    });
    const svc = new ReportsService(makeServiceContext(stub.client));

    const result = await svc.itemCostHistory(ITEM);

    expect(result.pointCount).toBe(1);
    expect(result.series[0]!.supplierName).toBe('Acme');
    expect(result.series[0]!.points[0]!.unitCost).toBe(8);
  });

  it('returns empty series + null aggregates when there is no cost history', async () => {
    const stub = makeSupabaseStub({
      'purchase_order_items.select': { data: [], error: null },
      'receipt_lines.select': { data: [], error: null },
    });
    const svc = new ReportsService(makeServiceContext(stub.client));

    const result = await svc.itemCostHistory(ITEM);

    expect(result.series).toEqual([]);
    expect(result.lastUnitCost).toBeNull();
    expect(result.avgUnitCost).toBeNull();
    expect(result.pointCount).toBe(0);
  });

  it('throws ServiceError when the PO query errors', async () => {
    const stub = makeSupabaseStub({
      'purchase_order_items.select': { data: null, error: { message: 'boom' } },
      'receipt_lines.select': { data: [], error: null },
    });
    const svc = new ReportsService(makeServiceContext(stub.client));

    await expect(svc.itemCostHistory(ITEM)).rejects.toBeInstanceOf(ServiceError);
  });

  // ── Date-range extension ──────────────────────────────────────────────────

  it('calling with no opts returns all points (backward-compatible)', async () => {
    const stub = makeSupabaseStub({
      'purchase_order_items.select': {
        data: [
          {
            unit_cost: 10,
            purchase_order_id: 'po-1',
            po: {
              id: 'po-1',
              supplier_id: 'sup-a',
              ordered_at: '2026-01-01T00:00:00Z',
              created_at: '2025-12-30T00:00:00Z',
              supplier: { name: 'Acme' },
            },
          },
        ],
        error: null,
      },
      'receipt_lines.select': { data: [], error: null },
    });
    const svc = new ReportsService(makeServiceContext(stub.client));

    // No opts passed — should return all 1 point.
    const result = await svc.itemCostHistory(ITEM);
    expect(result.pointCount).toBe(1);
    // Also verify no gte/lte were injected on the PO chain.
    const poChain = stub.chains.get('purchase_order_items.select') ?? [];
    const methods = poChain.filter((m) => m === 'gte' || m === 'lte');
    expect(methods).toHaveLength(0);
  });

  it('opts.since drops points before the since calendar day (PO + receipt)', async () => {
    const stub = makeSupabaseStub({
      'purchase_order_items.select': {
        data: [
          {
            unit_cost: 10,
            purchase_order_id: 'po-old',
            po: {
              id: 'po-old',
              supplier_id: 'sup-a',
              ordered_at: '2026-01-01T00:00:00Z',
              created_at: '2026-01-01T00:00:00Z',
              supplier: { name: 'Acme' },
            },
          },
          {
            unit_cost: 12,
            purchase_order_id: 'po-new',
            po: {
              id: 'po-new',
              supplier_id: 'sup-a',
              ordered_at: '2026-05-01T00:00:00Z',
              created_at: '2026-05-01T00:00:00Z',
              supplier: { name: 'Acme' },
            },
          },
        ],
        error: null,
      },
      'receipt_lines.select': {
        data: [
          {
            unit_cost: 11,
            item_id: ITEM,
            receipt: {
              id: 'rc-1',
              organization_id: 'org-test',
              status: 'posted',
              received_at: '2026-02-01T00:00:00Z',
              po: { supplier_id: 'sup-a', supplier: { name: 'Acme' } },
            },
          },
        ],
        error: null,
      },
    });
    const svc = new ReportsService(makeServiceContext(stub.client));

    const result = await svc.itemCostHistory(ITEM, { since: '2026-03-01' });

    // Jan PO (10) + Feb receipt (11) are before the window; only May PO (12)
    // survives, and the aggregates reflect just the windowed point.
    expect(result.pointCount).toBe(1);
    expect(result.series[0]!.points.map((p) => p.unitCost)).toEqual([12]);
    expect(result.lastUnitCost).toBe(12);
    expect(result.avgUnitCost).toBe(12);
  });

  it('opts.until keeps points on the until day (inclusive) and drops later ones', async () => {
    const stub = makeSupabaseStub({
      'purchase_order_items.select': {
        data: [
          {
            unit_cost: 10,
            purchase_order_id: 'po-a',
            po: {
              id: 'po-a',
              supplier_id: 'sup-a',
              ordered_at: '2026-02-01T00:00:00Z',
              created_at: '2026-02-01T00:00:00Z',
              supplier: { name: 'Acme' },
            },
          },
          {
            // On the until day but later in the day — must be INCLUDED.
            unit_cost: 14,
            purchase_order_id: 'po-b',
            po: {
              id: 'po-b',
              supplier_id: 'sup-a',
              ordered_at: '2026-06-30T18:30:00Z',
              created_at: '2026-06-30T18:30:00Z',
              supplier: { name: 'Acme' },
            },
          },
          {
            unit_cost: 99,
            purchase_order_id: 'po-c',
            po: {
              id: 'po-c',
              supplier_id: 'sup-a',
              ordered_at: '2026-07-15T00:00:00Z',
              created_at: '2026-07-15T00:00:00Z',
              supplier: { name: 'Acme' },
            },
          },
        ],
        error: null,
      },
      'receipt_lines.select': { data: [], error: null },
    });
    const svc = new ReportsService(makeServiceContext(stub.client));

    const result = await svc.itemCostHistory(ITEM, { until: '2026-06-30' });

    // Feb + the same-day 2026-06-30 point survive; July is dropped.
    expect(result.pointCount).toBe(2);
    expect(result.series[0]!.points.map((p) => p.unitCost)).toEqual([10, 14]);
  });

  it('since+until windows both sources and recomputes stats over the window', async () => {
    const stub = makeSupabaseStub({
      'purchase_order_items.select': {
        data: [
          {
            unit_cost: 100, // before window
            purchase_order_id: 'po-1',
            po: {
              id: 'po-1',
              supplier_id: 'sup-a',
              ordered_at: '2025-12-01T00:00:00Z',
              created_at: '2025-12-01T00:00:00Z',
              supplier: { name: 'Acme' },
            },
          },
          {
            unit_cost: 10, // in window
            purchase_order_id: 'po-2',
            po: {
              id: 'po-2',
              supplier_id: 'sup-a',
              ordered_at: '2026-02-01T00:00:00Z',
              created_at: '2026-02-01T00:00:00Z',
              supplier: { name: 'Acme' },
            },
          },
          {
            unit_cost: 200, // after window
            purchase_order_id: 'po-3',
            po: {
              id: 'po-3',
              supplier_id: 'sup-a',
              ordered_at: '2026-09-01T00:00:00Z',
              created_at: '2026-09-01T00:00:00Z',
              supplier: { name: 'Acme' },
            },
          },
        ],
        error: null,
      },
      'receipt_lines.select': {
        data: [
          {
            unit_cost: 12, // in window
            item_id: ITEM,
            receipt: {
              id: 'rc-1',
              organization_id: 'org-test',
              status: 'posted',
              received_at: '2026-04-01T00:00:00Z',
              po: { supplier_id: 'sup-a', supplier: { name: 'Acme' } },
            },
          },
        ],
        error: null,
      },
    });
    const svc = new ReportsService(makeServiceContext(stub.client));

    const result = await svc.itemCostHistory(ITEM, {
      since: '2026-01-01',
      until: '2026-06-30',
    });

    // Only the Feb PO (10) + Apr receipt (12) are in-window.
    expect(result.pointCount).toBe(2);
    expect(result.series[0]!.points.map((p) => p.unitCost)).toEqual([10, 12]);
    expect(result.lastUnitCost).toBe(12);
    expect(result.avgUnitCost).toBe((10 + 12) / 2);
  });

  // N90: the since/until days are calendar days in the ORGANIZATION'S zone,
  // the same zone the report rows print in (N88), not the UTC day.
  describe('window days are the organization zone days (N90)', () => {
    function poStub(timezone: string | null, orderedAt: string[]) {
      return makeSupabaseStub({
        'organizations.select': { data: timezone === null ? null : { timezone }, error: null },
        'inventory_items.select': { data: { id: ITEM }, error: null },
        'purchase_order_items.select': {
          data: orderedAt.map((at, i) => ({
            unit_cost: i + 1,
            purchase_order_id: `po-${i}`,
            po: {
              id: `po-${i}`,
              supplier_id: 'sup-a',
              ordered_at: at,
              created_at: at,
              supplier: { name: 'Acme' },
            },
          })),
          error: null,
        },
        'receipt_lines.select': { data: [], error: null },
      });
    }
    const costs = (r: Awaited<ReturnType<ReportsService['itemCostHistory']>>) =>
      r.series.flatMap((s) => s.points.map((p) => p.unitCost));

    it('keeps an 8 pm Eastern receipt on its Eastern day when until is that day', async () => {
      // 2026-12-10T01:00Z is 8 pm on Dec 9 in New York (EST, UTC-5).
      const stub = poStub('America/New_York', ['2026-12-10T01:00:00Z']);
      const svc = new ReportsService(makeServiceContext(stub.client));
      const result = await svc.itemCostHistory(ITEM, { until: '2026-12-09' });
      expect(costs(result)).toEqual([1]);
    });

    it('drops it from a since day that is after its Eastern day', async () => {
      const stub = poStub('America/New_York', ['2026-12-10T01:00:00Z']);
      const svc = new ReportsService(makeServiceContext(stub.client));
      const result = await svc.itemCostHistory(ITEM, { since: '2026-12-10' });
      expect(costs(result)).toEqual([]);
    });

    it('a 9 pm Pacific row belongs to its Pacific day for both bounds', async () => {
      const stub = poStub('America/Los_Angeles', ['2026-12-10T05:00:00Z']); // Dec 9, 9 pm PST
      const svc = new ReportsService(makeServiceContext(stub.client));
      const r = await svc.itemCostHistory(ITEM, { since: '2026-12-09', until: '2026-12-09' });
      expect(costs(r)).toEqual([1]);
    });

    it('UTC organizations still cut on the UTC day', async () => {
      const stub = poStub('UTC', ['2026-12-10T01:00:00Z']);
      const svc = new ReportsService(makeServiceContext(stub.client));
      expect(costs(await svc.itemCostHistory(ITEM, { until: '2026-12-09' }))).toEqual([]);
      expect(costs(await svc.itemCostHistory(ITEM, { until: '2026-12-10' }))).toEqual([1]);
    });

    it('is DST-safe: the days either side of the spring-forward night', async () => {
      // New York springs forward 2026-03-08 at 2 am (UTC-5 to UTC-4).
      const stub = poStub('America/New_York', [
        '2026-03-08T04:59:00Z', // Mar 7, 11:59 pm EST
        '2026-03-08T05:00:00Z', // Mar 8, 12:00 am EST
        '2026-03-09T03:59:00Z', // Mar 8, 11:59 pm EDT
        '2026-03-09T04:00:00Z', // Mar 9, 12:00 am EDT
      ]);
      const svc = new ReportsService(makeServiceContext(stub.client));
      const r = await svc.itemCostHistory(ITEM, { since: '2026-03-08', until: '2026-03-08' });
      expect(costs(r)).toEqual([2, 3]);
    });

    it('is DST-safe at the fall-back night too', async () => {
      // New York falls back 2026-11-01 at 2 am (UTC-4 to UTC-5): a 25-hour day.
      const stub = poStub('America/New_York', [
        '2026-11-01T03:59:00Z', // Oct 31, 11:59 pm EDT
        '2026-11-01T04:00:00Z', // Nov 1, 12:00 am EDT
        '2026-11-02T04:59:00Z', // Nov 1, 11:59 pm EST
        '2026-11-02T05:00:00Z', // Nov 2, 12:00 am EST
      ]);
      const svc = new ReportsService(makeServiceContext(stub.client));
      const r = await svc.itemCostHistory(ITEM, { since: '2026-11-01', until: '2026-11-01' });
      expect(costs(r)).toEqual([2, 3]);
    });

    it('an unreadable or unknown zone falls back exactly as the report rows do (Pacific)', async () => {
      for (const tz of [null, 'Not/AZone']) {
        const stub = poStub(tz, ['2026-12-10T05:00:00Z']); // Dec 9, 9 pm Pacific
        const svc = new ReportsService(makeServiceContext(stub.client));
        expect(costs(await svc.itemCostHistory(ITEM, { until: '2026-12-09' }))).toEqual([1]);
      }
    });

    it('a date-only value is that calendar day in every zone', async () => {
      const stub = poStub('America/New_York', ['2026-12-09']);
      const svc = new ReportsService(makeServiceContext(stub.client));
      const r = await svc.itemCostHistory(ITEM, { since: '2026-12-09', until: '2026-12-09' });
      expect(costs(r)).toEqual([1]);
    });

    it('reads the zone only when a bound is given', async () => {
      const stub = poStub('America/New_York', ['2026-12-10T01:00:00Z']);
      const svc = new ReportsService(makeServiceContext(stub.client));
      await svc.itemCostHistory(ITEM);
      expect(stub.fromCalls).not.toContain('organizations');
    });


    it('the report read always carries the zone, and the range and the printed day agree (N90)', async () => {
      const stub = poStub('America/New_York', ['2026-12-10T01:00:00Z']);
      const svc = new ReportsService(makeServiceContext(stub.client));
      const r = await svc.itemCostHistoryReport('11111111-2222-4333-8444-555555555555', { until: '2026-12-09' });
      expect(r.timeZone).toBe('America/New_York');
      expect(costs(r)).toEqual([1]);
      expect(orgDayOf(r.series[0]!.points[0]!.date, r.timeZone)).toBe('2026-12-09');
    });

    it('the report read with no bound still reads the zone; the plain read does not', async () => {
      const stub = poStub('Australia/Sydney', ['2026-12-10T01:00:00Z']);
      const svc = new ReportsService(makeServiceContext(stub.client));
      const r = await svc.itemCostHistoryReport('11111111-2222-4333-8444-555555555555');
      expect(r.timeZone).toBe('Australia/Sydney');
      expect(orgDayOf(r.series[0]!.points[0]!.date, r.timeZone)).toBe('2026-12-10');
      expect((await svc.itemCostHistory(ITEM)).timeZone).toBeUndefined();
    });
  });
});
