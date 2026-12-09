import { describe, expect, it } from 'vitest';

import { IdBatchReadError } from '../id-batches';
import { fakePostgrest, filterValue, inValues, rowsServer, type RecordedCall } from '../__fixtures__/fake-postgrest';
import { readRecentOrders } from './recent';

const SCOPE = { orgId: 'org-1', userId: 'user-1', warehouseId: 'wh-1' };

/** A server with: user-1's own submissions, orders they requested, and lines. */
function server(over: { submissions?: unknown[]; mine?: unknown[]; byId?: unknown[]; lines?: unknown[] } = {}) {
  return rowsServer((call: RecordedCall) => {
    if (call.table === 'order_submissions') return over.submissions ?? [{ order_request_id: 'o-placed' }];
    if (call.table === 'order_request_lines') return over.lines ?? [];
    if (call.table === 'order_requests') {
      return inValues(call, 'id')
        ? (over.byId ?? [{ id: 'o-placed', order_number: 2, created_at: '2026-02-02T00:00:00Z', warehouse_id: 'wh-1' }])
        : (over.mine ?? [{ id: 'o-mine', order_number: 1, created_at: '2026-02-01T00:00:00Z', warehouse_id: 'wh-1' }]);
    }
    return [];
  });
}

describe('readRecentOrders', () => {
  it('reads only the person\'s own records, in the organization, placed ones only', async () => {
    const client = fakePostgrest(server());
    await readRecentOrders(client, SCOPE);
    const sub = client.calls.find((c) => c.table === 'order_submissions')!;
    expect(filterValue(sub, 'eq', 'organization_id')).toBe('org-1');
    expect(filterValue(sub, 'eq', 'user_id')).toBe('user-1');
    expect(filterValue(sub, 'eq', 'outcome')).toBe('placed');
    const mine = client.calls.find((c) => c.table === 'order_requests' && !inValues(c, 'id'))!;
    expect(filterValue(mine, 'eq', 'organization_id')).toBe('org-1');
    expect(filterValue(mine, 'eq', 'requester_user_id')).toBe('user-1');
  });

  it('joins orders placed by the person and orders placed for them, in this warehouse, with their lines', async () => {
    const client = fakePostgrest(
      server({
        mine: [
          { id: 'o-mine', order_number: 1, created_at: '2026-02-01T00:00:00Z', warehouse_id: 'wh-1' },
          { id: 'o-other-wh', order_number: 3, created_at: '2026-02-03T00:00:00Z', warehouse_id: 'wh-2' },
        ],
        lines: [
          { order_request_id: 'o-mine', item_id: 'x', quantity_requested: 2 },
          { order_request_id: 'o-placed', item_id: 'y', quantity_requested: '4.0000' },
        ],
      }),
    );
    const orders = await readRecentOrders(client, SCOPE);
    expect(orders.map((o) => o.id)).toEqual(['o-placed', 'o-mine']);
    expect(orders[0]).toMatchObject({ orderNumber: 2, lines: [{ itemId: 'y', quantity: 4 }] });
    expect(orders[1]?.lines).toEqual([{ itemId: 'x', quantity: 2 }]);
    const lineCall = client.calls.find((c) => c.table === 'order_request_lines')!;
    expect(inValues(lineCall, 'order_request_id')).toEqual(expect.arrayContaining(['o-placed', 'o-mine']));
    expect(inValues(lineCall, 'order_request_id')).not.toContain('o-other-wh');
  });

  it('marks the orders the person placed and carries the method of each (F6-3)', async () => {
    const client = fakePostgrest(
      server({
        mine: [{ id: 'o-mine', order_number: 1, created_at: '2026-02-01T00:00:00Z', warehouse_id: 'wh-1', fulfillment_type: 'delivery' }],
        byId: [{ id: 'o-placed', order_number: 2, created_at: '2026-02-02T00:00:00Z', warehouse_id: 'wh-1', fulfillment_type: 'pickup' }],
      }),
    );
    const orders = await readRecentOrders(client, SCOPE);
    expect(orders.find((o) => o.id === 'o-placed')).toMatchObject({ placedByMe: true, fulfillmentType: 'pickup' });
    expect(orders.find((o) => o.id === 'o-mine')).toMatchObject({ placedByMe: false, fulfillmentType: 'delivery' });
    for (const c of client.calls.filter((c) => c.table === 'order_requests')) {
      expect(JSON.stringify(c)).toContain('fulfillment_type');
    }
  });

  it('fails when a read fails, never answering "no orders"', async () => {
    const client = fakePostgrest((call) =>
      call.table === 'order_submissions'
        ? { data: null, error: { message: 'fetch failed' }, status: 0, statusText: '' }
        : { data: [], error: null, status: 200, statusText: 'OK' },
    );
    await expect(readRecentOrders(client, SCOPE)).rejects.toBeInstanceOf(IdBatchReadError);
  });
});
