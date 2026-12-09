import { beforeEach, describe, expect, it, vi } from 'vitest';

const { createClientMock } = vi.hoisted(() => ({ createClientMock: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/supabase/server', () => ({ createClient: createClientMock }));

import { loadRecentOrders } from './orders-recent';

interface Call {
  table: string;
  select: string;
  eq: Array<[string, unknown]>;
  in: Array<[string, unknown[]]>;
}

/** A client whose reads resolve with `answer(call)`; records every call. */
function fakeClient(answer: (c: Call) => { data: unknown[] | null; error: { message: string } | null }) {
  const calls: Call[] = [];
  const client = {
    from(table: string) {
      return {
        select(select: string) {
          const call: Call = { table, select, eq: [], in: [] };
          const chain: Record<string, unknown> = {
            eq(c: string, v: unknown) {
              call.eq.push([c, v]);
              return chain;
            },
            in(c: string, v: unknown[]) {
              call.in.push([c, v]);
              return chain;
            },
            order: () => chain,
            limit: () => {
              calls.push(call);
              return Promise.resolve(answer(call));
            },
          };
          return chain;
        },
      };
    },
  };
  return { client, calls };
}

const SCOPE = { organizationId: 'org-1', userId: 'user-1', warehouseId: 'wh-1' };

const ok = (data: unknown[]) => ({ data, error: null });

function answerAll(c: Call) {
  if (c.table === 'order_submissions') return ok([{ order_request_id: 'o-placed' }]);
  if (c.table === 'order_request_lines') {
    return ok([
      { order_request_id: 'o-mine', item_id: 'x', quantity_requested: 2 },
      { order_request_id: 'o-placed', item_id: 'y', quantity_requested: '4.0000' },
    ]);
  }
  return c.in.length > 0
    ? ok([{ id: 'o-placed', order_number: 2, created_at: '2026-02-02T00:00:00Z', warehouse_id: 'wh-1' }])
    : ok([
        { id: 'o-mine', order_number: 1, created_at: '2026-02-01T00:00:00Z', warehouse_id: 'wh-1' },
        { id: 'o-elsewhere', order_number: 3, created_at: '2026-02-03T00:00:00Z', warehouse_id: 'wh-2' },
      ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('loadRecentOrders', () => {
  it("reads only the visitor's own records with the visitor's own client", async () => {
    const { client, calls } = fakeClient(answerAll);
    createClientMock.mockResolvedValue(client);
    await loadRecentOrders(SCOPE);
    const sub = calls.find((c) => c.table === 'order_submissions')!;
    expect(sub.eq).toEqual(
      expect.arrayContaining([
        ['organization_id', 'org-1'],
        ['user_id', 'user-1'],
        ['outcome', 'placed'],
      ]),
    );
    const mine = calls.find((c) => c.table === 'order_requests' && c.in.length === 0)!;
    expect(mine.eq).toEqual(expect.arrayContaining([['requester_user_id', 'user-1'], ['organization_id', 'org-1']]));
  });

  it('joins orders placed by and for the person in this warehouse, newest first, with their lines', async () => {
    const { client } = fakeClient(answerAll);
    createClientMock.mockResolvedValue(client);
    const orders = await loadRecentOrders(SCOPE);
    expect(orders.map((o) => o.id)).toEqual(['o-placed', 'o-mine']);
    expect(orders[0]).toEqual({
      id: 'o-placed',
      orderNumber: 2,
      createdAt: '2026-02-02T00:00:00Z',
      lines: [{ itemId: 'y', quantity: 4 }],
    });
  });

  it('never rejects: a failed read is an empty answer, logged with a short label only', async () => {
    const { client } = fakeClient(() => ({ data: null, error: { message: 'secret detail' } }));
    createClientMock.mockResolvedValue(client);
    await expect(loadRecentOrders(SCOPE)).resolves.toEqual([]);
    expect(JSON.stringify((console.warn as unknown as { mock: { calls: unknown[] } }).mock.calls)).not.toContain('secret detail');
  });
});
