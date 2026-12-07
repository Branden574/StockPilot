import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth/warehouse', () => ({ assertWarehouseAccess: vi.fn() }));
vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));

import {
  callArgs,
  countedLikePostgrest,
  makeServiceContext,
  makeSupabaseStub,
} from '@/test/supabase-mock';

import { BinsService } from './bins';
import { UomConversionsService } from './uom-conversions';

/**
 * Admin > Units of measure and Admin > Racks read their whole list in one
 * unranged read (B55). The Data API answers at most 1,000 rows to one read,
 * with no error and no marker, so a longer list stopped there and looked
 * complete. Each list now asks for 1,000 rows with an exact count, and says
 * it reached its limit only when the count is larger than what it read.
 */

const ORG = 'org-test';

const conversions = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    organization_id: ORG,
    item_id: 'item-1',
    from_uom: 'PK',
    to_uom: 'EA',
    numerator: 24,
    denominator: 1,
    rounding_rule: 'exact',
    created_at: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(),
    updated_at: '2026-01-01T00:00:00.000Z',
  }));

const bins = (n: number, status = 'active') =>
  Array.from({ length: n }, (_, i) => ({
    id: `10000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    organization_id: ORG,
    warehouse_id: 'wh-1',
    code: `R-${String(i + 1).padStart(5, '0')}`,
    name: `Rack ${i + 1}`,
    bin_type: 'storage',
    is_default: false,
    status,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  }));

describe('UomConversionsService.list', () => {
  const listOf = async (n: number) => {
    const stub = makeSupabaseStub({ 'uom_conversions.select': countedLikePostgrest(conversions(n)) });
    const res = await new UomConversionsService(makeServiceContext(stub.client) as never).list();
    return { res, stub };
  };

  it('reads a short list whole and says nothing about a limit', async () => {
    const { res } = await listOf(3);
    expect(res.conversions).toHaveLength(3);
    expect(res.reachedLimit).toBe(false);
  });

  it('a list of exactly 1,000 is whole: no limit reached', async () => {
    const { res } = await listOf(1000);
    expect(res.conversions).toHaveLength(1000);
    expect(res.reachedLimit).toBe(false);
  });

  it('a list of 1,001 shows the first 1,000, oldest first, and says it reached its limit', async () => {
    const { res, stub } = await listOf(1001);
    expect(res.conversions).toHaveLength(1000);
    expect(res.conversions[0]!.id).toBe(conversions(1)[0]!.id);
    expect(res.reachedLimit).toBe(true);
    const call = {
      methods: stub.chains.get('uom_conversions.select')!,
      args: stub.chainArgs.get('uom_conversions.select')!,
    };
    expect(callArgs(call as never, 'limit')).toEqual([1000]);
  });
});

describe('BinsService.list', () => {
  const listOf = async (rows: Array<Record<string, unknown>>) => {
    const stub = makeSupabaseStub({ 'bins.select': countedLikePostgrest(rows) });
    return new BinsService(makeServiceContext(stub.client) as never).list();
  };

  it('a list of exactly 1,000 is whole: no limit reached', async () => {
    const res = await listOf(bins(1000));
    expect(res.bins).toHaveLength(1000);
    expect(res.reachedLimit).toBe(false);
  });

  it('a list of 1,001 shows the first 1,000 and says it reached its limit', async () => {
    const res = await listOf(bins(1001));
    expect(res.bins).toHaveLength(1000);
    expect(res.reachedLimit).toBe(true);
  });

  it('archived rows do not count toward the limit', async () => {
    const res = await listOf([...bins(1000), ...bins(40, 'archived')]);
    expect(res.bins).toHaveLength(1000);
    expect(res.reachedLimit).toBe(false);
  });
});
