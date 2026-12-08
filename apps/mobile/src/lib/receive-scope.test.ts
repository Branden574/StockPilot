import { describe, expect, it } from 'vitest';

import { receiveRowsForScope } from './receive-scope';

/**
 * The Receive POs screen counts and lists the purchase orders its read
 * returns. For staff limited to certain warehouses that includes purchase
 * orders with no destination, which the web leaves out (its list and overdue
 * reads join the destination). The decision, on its own.
 */

const ROWS = [
  { id: 'po-a', destination_warehouse_id: 'wh-1' },
  { id: 'po-b', destination_warehouse_id: null },
  { id: 'po-c', destination_warehouse_id: 'wh-2' },
];

const SCOPED = { writableIds: ['wh-1'], readableIds: ['wh-1'], unreadable: false };

describe('receiveRowsForScope', () => {
  it('a scoped member loses purchase orders with no destination', () => {
    const out = receiveRowsForScope(ROWS, { role: 'staff', scope: SCOPED });
    expect(out.map((r) => r.id)).not.toContain('po-b');
  });

  it('a scoped member keeps purchase orders to their own warehouse', () => {
    const out = receiveRowsForScope(ROWS, { role: 'staff', scope: SCOPED });
    expect(out.map((r) => r.id)).toEqual(['po-a', 'po-c']);
  });

  it('a manager or above keeps every row', () => {
    for (const role of ['manager', 'admin', 'owner']) {
      expect(receiveRowsForScope(ROWS, { role, scope: null })).toEqual(ROWS);
    }
  });

  it('a scope that could not be read keeps every row', () => {
    const unreadable = { writableIds: [], readableIds: [], unreadable: true };
    expect(receiveRowsForScope(ROWS, { role: 'staff', scope: unreadable })).toEqual(ROWS);
    expect(receiveRowsForScope(ROWS, { role: 'staff', scope: null })).toEqual(ROWS);
  });

  it('a scope that covers every warehouse keeps every row', () => {
    const all = { writableIds: null, readableIds: null, unreadable: false };
    expect(receiveRowsForScope(ROWS, { role: 'staff', scope: all })).toEqual(ROWS);
  });
});
