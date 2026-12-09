import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * F8-1: what the Post confirm shows. Each counted line with a difference, and
 * where its adjustment lands: the rack the line was counted at when that is a
 * live rack, otherwise Staging (the database's fallback: an unknown, archived
 * or Staging location routes the old way, 0342). Made-up data only.
 */

const reportError = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({
    readableIds: ['wh-a'],
    writableIds: ['wh-a'],
    hasAllAccess: true,
    primaryWarehouseId: 'wh-a',
  })),
  assertWarehouseAccess: vi.fn(),
  forcedWarehouseId: vi.fn(async () => null),
  ForbiddenError: class ForbiddenError extends Error {
    readonly code = 'forbidden' as const;
  },
}));

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import { CycleCountsService } from './cycle-counts';

beforeEach(() => reportError.mockClear());

const header = { id: 'cc-1', status: 'in_progress', warehouse_id: 'wh-a', assigned_to: null, scope: 'warehouse' };

const row = (n: number, counted: number, expected: number, total = 3) => ({
  id: `l${n}`,
  cycle_count_id: 'cc-1',
  item_id: `i${n}`,
  warehouse_id: 'wh-a',
  expected_quantity: expected,
  counted_quantity: counted,
  item_name: `Item ${n}`,
  item_sku: `SKU-${n}`,
  full_count: total,
});

describe('CycleCountsService.postPreview', () => {
  it('asks for the variance lines only, and says where each lands', async () => {
    const stub = makeSupabaseStub({
      'cycle_counts.select': { data: header, error: null },
      'rpc:cycle_count_lines_page': {
        data: [row(1, 8, 5), row(2, 2, 5), row(3, 7, 5)],
        error: null,
      },
      'cycle_count_lines.select': {
        data: [
          { id: 'l1', counted_location_id: 'loc-rack' },
          { id: 'l2', counted_location_id: 'loc-archived' },
          { id: 'l3', counted_location_id: null },
        ],
        error: null,
      },
      'locations.select': {
        data: [
          { id: 'loc-rack', name: 'Rack A-12', kind: 'rack', deleted_at: null },
          { id: 'loc-archived', name: 'Rack Z-1', kind: 'rack', deleted_at: '2026-11-01T00:00:00Z' },
        ],
        error: null,
      },
    });
    const svc = new CycleCountsService(makeServiceContext(stub.client));
    const p = await svc.postPreview('cc-1');

    const call = stub.rpcCalls.find((c) => c.name === 'cycle_count_lines_page');
    expect(call?.args).toMatchObject({ p_cycle_count_id: 'cc-1', p_filter: 'variance', p_offset: 0 });
    expect(p.total).toBe(3);
    expect(p.lines).toEqual([
      { lineId: 'l1', name: 'Item 1', sku: 'SKU-1', delta: 3, lands: { type: 'rack', name: 'Rack A-12' } },
      { lineId: 'l2', name: 'Item 2', sku: 'SKU-2', delta: -3, lands: { type: 'staging' } },
      { lineId: 'l3', name: 'Item 3', sku: 'SKU-3', delta: 2, lands: { type: 'staging' } },
    ]);
  });

  it('a Staging location lands in Staging, and a location the reader cannot read says nothing', async () => {
    const stub = makeSupabaseStub({
      'cycle_counts.select': { data: header, error: null },
      'rpc:cycle_count_lines_page': { data: [row(1, 8, 5, 2), row(2, 9, 5, 2)], error: null },
      'cycle_count_lines.select': {
        data: [
          { id: 'l1', counted_location_id: 'loc-stg' },
          { id: 'l2', counted_location_id: 'loc-hidden' },
        ],
        error: null,
      },
      'locations.select': {
        data: [{ id: 'loc-stg', name: 'Staging', kind: 'staging', deleted_at: null }],
        error: null,
      },
    });
    const svc = new CycleCountsService(makeServiceContext(stub.client));
    const p = await svc.postPreview('cc-1');
    expect(p.lines.map((l) => l.lands)).toEqual([{ type: 'staging' }, null]);
  });

  it('a refused place read still lists the lines, with no place', async () => {
    const stub = makeSupabaseStub({
      'cycle_counts.select': { data: header, error: null },
      'rpc:cycle_count_lines_page': { data: [row(1, 8, 5, 1)], error: null },
      'cycle_count_lines.select': { data: null, error: { message: 'denied', code: '42501' } },
    });
    const svc = new CycleCountsService(makeServiceContext(stub.client));
    const p = await svc.postPreview('cc-1');
    expect(p.lines).toHaveLength(1);
    expect(p.lines[0]?.lands).toBeNull();
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tag: 'cycle_counts.post_preview.place_read' }),
    );
  });

  it('a count the reader does not read answers not found, before any line is read', async () => {
    const stub = makeSupabaseStub({ 'cycle_counts.select': { data: null, error: null } });
    const svc = new CycleCountsService(makeServiceContext(stub.client));
    await expect(svc.postPreview('cc-1')).rejects.toMatchObject({ code: 'not_found' });
    expect(stub.rpcCalls.find((c) => c.name === 'cycle_count_lines_page')).toBeUndefined();
  });
});
