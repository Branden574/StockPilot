import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The portal's "Your orders" count (docket "Lists that stop short"): how many
 * orders this customer has in all, so the list that shows the 50 most recent
 * can say so. It counts with the same two filters the list reads with (the
 * customer's own organization and the customer), so it never counts, or
 * reveals the size of, anyone else's orders. A count that cannot be read is
 * null, never a number.
 */

const calls = vi.hoisted(() => ({
  filters: [] as Array<[string, unknown]>,
  select: null as unknown[] | null,
  result: { count: 120 as number | null, error: null as unknown },
  throwOnCall: false,
}));

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      q.select = (...args: unknown[]) => {
        calls.select = [table, ...args];
        return q;
      };
      q.eq = (col: string, val: unknown) => {
        calls.filters.push([col, val]);
        return q;
      };
      q.then = (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
        if (calls.throwOnCall) return reject(new Error('offline'));
        return resolve(calls.result);
      };
      return q;
    },
  }),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({}) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/server/services/integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));
vi.mock('@/server/services/returns', () => ({
  pendingReturnQuantitiesByLine: vi.fn(async () => new Map<string, number>()),
}));

import { portalOrderCount, type PortalContext } from './portal';

const ctx = {
  organizationId: '00000000-0000-4000-8000-000000000001',
  customerId: '44444444-4444-4444-8444-444444444444',
} as unknown as PortalContext;

beforeEach(() => {
  calls.filters = [];
  calls.select = null;
  calls.result = { count: 120, error: null };
  calls.throwOnCall = false;
});

describe('portalOrderCount', () => {
  it("counts this customer's orders in their own organization, and nothing else", async () => {
    expect(await portalOrderCount(ctx)).toBe(120);
    expect(calls.select?.[0]).toBe('order_requests');
    expect(calls.select?.[2]).toEqual({ count: 'exact', head: true });
    expect(calls.filters).toEqual([
      ['organization_id', ctx.organizationId],
      ['customer_id', ctx.customerId],
    ]);
  });

  it('is null when the count could not be read, so no number is claimed', async () => {
    calls.result = { count: null, error: { code: '57014' } };
    expect(await portalOrderCount(ctx)).toBeNull();
  });

  it('is null when the call itself fails', async () => {
    calls.throwOnCall = true;
    expect(await portalOrderCount(ctx)).toBeNull();
  });
});
