import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The portal's "Your orders" read: a read that failed is reported as failed
 * (the page then says it could not load the list) and is never the same as a
 * customer with no orders. It is filtered to the customer's own organization
 * and customer, as before, and the failure is reported once with a fixed
 * message that carries nothing from the database.
 */

const calls = vi.hoisted(() => ({
  filters: [] as Array<[string, unknown]>,
  result: { data: [] as unknown[] | null, error: null as unknown },
  throwOnCall: false,
}));
const reportError = vi.hoisted(() => vi.fn(async (_e: unknown, _o?: unknown) => {}));

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({
    from: () => {
      const q: Record<string, unknown> = {};
      q.select = () => q;
      q.order = () => q;
      q.limit = () => q;
      q.eq = (col: string, val: unknown) => {
        calls.filters.push([col, val]);
        return q;
      };
      q.then = (resolve: (v: unknown) => void, reject: (e: unknown) => void) => {
        if (calls.throwOnCall) return reject(new Error('connection refused at db.example.test'));
        return resolve(calls.result);
      };
      return q;
    },
  }),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({}) }));
vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('@/server/services/integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));
vi.mock('@/server/services/returns-requester', () => ({
  trackingRowsForOrders: vi.fn(async () => []),
}));
vi.mock('@/server/services/returns', () => ({
  pendingReturnQuantitiesByLine: vi.fn(async () => new Map<string, number>()),
}));

import { portalOrders, type PortalContext } from './portal';

const ctx = {
  organizationId: '00000000-0000-4000-8000-000000000001',
  customerId: '44444444-4444-4444-8444-444444444444',
} as unknown as PortalContext;

beforeEach(() => {
  calls.filters = [];
  calls.result = { data: [], error: null };
  calls.throwOnCall = false;
  reportError.mockClear();
});

describe('portalOrders', () => {
  it('a customer with no orders is an empty list that did not fail', async () => {
    expect(await portalOrders(ctx)).toEqual({ orders: [], failed: false });
    expect(reportError).not.toHaveBeenCalled();
    expect(calls.filters).toEqual([
      ['organization_id', ctx.organizationId],
      ['customer_id', ctx.customerId],
    ]);
  });

  it('reads the orders it finds', async () => {
    calls.result = {
      data: [{ id: 'o-1', status: 'submitted', created_at: '2026-01-02T00:00:00Z', lines: [] }],
      error: null,
    };
    const read = await portalOrders(ctx);
    expect(read.failed).toBe(false);
    expect(read.orders.map((o) => o.id)).toEqual(['o-1']);
  });

  it('a read that returned an error is a failed read, reported once with a fixed message', async () => {
    calls.result = { data: null, error: { message: 'relation "x" at 10.0.0.1 failed' } };
    expect(await portalOrders(ctx)).toEqual({ orders: [], failed: true });
    expect(reportError).toHaveBeenCalledTimes(1);
    const [err, opts] = reportError.mock.calls[0]!;
    expect((err as Error).message).toBe('portal orders could not be read');
    expect(opts).toMatchObject({ tag: 'portal.orders.read' });
  });

  it('a read that threw is a failed read too, without the raw error text', async () => {
    calls.throwOnCall = true;
    expect(await portalOrders(ctx)).toEqual({ orders: [], failed: true });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect((reportError.mock.calls[0]![0] as Error).message).toBe(
      'portal orders could not be read',
    );
  });
});
