import { describe, expect, it } from 'vitest';

import { makeServiceContext, makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

import { ReportsService } from './reports';

/**
 * Report aggregates that answer one row per item or bundle are read page by
 * page. PostgREST answers any request with at most 1000 rows and no error, so
 * one unpaged call dropped every row past the 1000th: items that moved were
 * classed D (dead) and listed as dead stock, and bundles were left out of the
 * totals. The stub serves rpc rows the way PostgREST does (ordered, windowed,
 * capped at 1000), so a read that forgets to page sees only the first 1000.
 */

const COUNT = 2500;

function itemRows() {
  return Array.from({ length: COUNT }, (_, i) => ({
    id: `item-${String(i).padStart(5, '0')}`,
    sku: `SKU-${i}`,
    name: `Item ${i}`,
    quantity_on_hand: 5,
    unit_cost: 2,
    created_at: '2025-01-01T00:00:00Z',
    organization_id: 'org-test',
    deleted_at: null,
    status: 'active',
    is_rental: false,
    is_bundle: false,
    warehouse: null,
    category: null,
  }));
}

function outRows() {
  return itemRows().map((r) => ({
    item_id: r.id,
    units_out: 3,
    last_out_at: '2026-01-05T00:00:00Z',
  }));
}

describe('ReportsService: aggregates past 1000 rows', () => {
  it('velocityClass counts every item that moved, not only the first 1000', async () => {
    const stub = makeSupabaseStub({
      'rpc:report_item_out_movements': servedLikePostgrest(outRows()),
      'inventory_items.select': servedLikePostgrest(itemRows()),
    });
    const report = await new ReportsService(makeServiceContext(stub.client)).velocityClass(90);
    expect(report.rows).toHaveLength(COUNT);
    expect(report.summary.D).toBe(0);
    expect(report.totalValueOut).toBe(COUNT * 3 * 2);
  });

  it('deadStock lists no item that moved, however far down the list it is', async () => {
    const stub = makeSupabaseStub({
      'rpc:report_item_out_movements': servedLikePostgrest(outRows()),
      'inventory_items.select': servedLikePostgrest(itemRows()),
    });
    const report = await new ReportsService(makeServiceContext(stub.client)).deadStock(90);
    expect(report.rows).toHaveLength(0);
    expect(report.itemCount).toBe(0);
  });

  it('bundleActivity totals every bundle and every component value', async () => {
    const bundles = Array.from({ length: COUNT }, (_, i) => ({
      bundle_id: `bundle-${String(i).padStart(5, '0')}`,
      bundle_name: `Kit ${i}`,
      bundle_sku: `K-${i}`,
      runs: 1,
      kits_out: 2,
      last_run_at: '2026-01-05T00:00:00Z',
      top_warehouse_name: null,
    }));
    const values = bundles.map((b) => ({ bundle_id: b.bundle_id, component_value_out: 4 }));
    const stub = makeSupabaseStub({
      'rpc:report_bundle_activity': servedLikePostgrest(bundles),
      'rpc:report_bundle_component_value': servedLikePostgrest(values),
    });
    const report = await new ReportsService(makeServiceContext(stub.client)).bundleActivity(90);
    expect(report.rows).toHaveLength(COUNT);
    expect(report.totalRuns).toBe(COUNT);
    expect(report.totalKits).toBe(COUNT * 2);
    expect(report.totalValueOut).toBe(COUNT * 4);
  });

  it('a refused page keeps its own refusal (403), never the pages before it standing in', async () => {
    const forbidden = { data: null, error: { message: 'x', code: '42501', hint: 'forbidden' } };
    const stub = makeSupabaseStub({
      'rpc:report_item_out_movements': forbidden,
      'inventory_items.select': servedLikePostgrest(itemRows()),
    });
    await expect(
      new ReportsService(makeServiceContext(stub.client)).velocityClass(90),
    ).rejects.toMatchObject({ code: expect.stringMatching(/forbidden|permission/) });
  });
});
