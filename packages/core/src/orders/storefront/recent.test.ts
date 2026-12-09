import { describe, expect, it } from 'vitest';

import {
  ORDER_AGAIN_TITLE_COPY,
  RECENT_ITEMS_LIMIT,
  orderAgainAddedCopy,
  orderAgainLeftOutCopy,
  orderAgainPlan,
  recentItemsFrom,
  type RecentOrder,
} from './recent';

const order = (id: string, createdAt: string, lines: Array<[string, number]>): RecentOrder => ({
  id,
  orderNumber: 7,
  createdAt,
  lines: lines.map(([itemId, quantity]) => ({ itemId, quantity })),
});

describe('recentItemsFrom', () => {
  it('lists each item once, newest order first', () => {
    const orders = [
      order('a', '2026-01-01T10:00:00Z', [['x', 1], ['y', 2]]),
      order('b', '2026-01-03T10:00:00Z', [['y', 5], ['z', 1]]),
    ];
    expect(recentItemsFrom(orders).map((r) => r.itemId)).toEqual(['y', 'z', 'x']);
  });

  it('keeps the quantity of the most recent order that had the item', () => {
    const orders = [
      order('a', '2026-01-01T10:00:00Z', [['y', 2]]),
      order('b', '2026-01-03T10:00:00Z', [['y', 5]]),
    ];
    expect(recentItemsFrom(orders)).toEqual([{ itemId: 'y', quantity: 5, lastOrderedAt: '2026-01-03T10:00:00Z' }]);
  });

  it('stops at 20 distinct items', () => {
    const many = order('a', '2026-01-01T10:00:00Z', Array.from({ length: 30 }, (_, i) => [`i${i}`, 1] as [string, number]));
    expect(RECENT_ITEMS_LIMIT).toBe(20);
    expect(recentItemsFrom([many])).toHaveLength(20);
  });

  it('skips lines with no usable quantity', () => {
    const o = order('a', '2026-01-01T10:00:00Z', [['x', 0], ['y', Number.NaN], ['z', 2]]);
    expect(recentItemsFrom([o]).map((r) => r.itemId)).toEqual(['z']);
  });
});

describe('orderAgainPlan', () => {
  const o = order('a', '2026-01-01T10:00:00Z', [['x', 3], ['gone', 2], ['y', 1], ['gone2', 4]]);
  const orderable = (id: string) => !id.startsWith('gone');

  it('keeps the old quantities and counts the lines left out', () => {
    expect(orderAgainPlan(o, orderable)).toEqual({
      add: [
        { itemId: 'x', quantity: 3 },
        { itemId: 'y', quantity: 1 },
      ],
      leftOut: 2,
    });
  });

  it('counts a line the server refused (in the catalog, marked not orderable) as left out', () => {
    const inCatalog = new Set(['x', 'refused', 'y']);
    const refused = new Set(['refused']);
    const plan = orderAgainPlan(
      order('a', '2026-01-01T10:00:00Z', [['x', 1], ['refused', 2], ['y', 3]]),
      (id) => inCatalog.has(id) && !refused.has(id),
    );
    expect(plan.add.map((l) => l.itemId)).toEqual(['x', 'y']);
    expect(plan.leftOut).toBe(1);
  });

  it('adds a repeated item once, summing its quantity', () => {
    const dup = order('a', '2026-01-01T10:00:00Z', [['x', 1], ['x', 2]]);
    expect(orderAgainPlan(dup, () => true).add).toEqual([{ itemId: 'x', quantity: 3 }]);
  });
});

describe('order again words', () => {
  it('says how many were left out, in the singular and plural', () => {
    expect(orderAgainLeftOutCopy(1)).toBe('1 item from that order is not available to order now, so it was left out of your cart.');
    expect(orderAgainLeftOutCopy(3)).toBe('3 items from that order are not available to order now, so they were left out of your cart.');
  });
  it('says what was added', () => {
    expect(orderAgainAddedCopy('SO-000007', 1)).toBe('Added 1 item from SO-000007 to your cart.');
    expect(orderAgainAddedCopy('SO-000007', 4)).toBe('Added 4 items from SO-000007 to your cart.');
  });
  it('has the title', () => {
    expect(ORDER_AGAIN_TITLE_COPY).toBe('Order again');
  });
});
