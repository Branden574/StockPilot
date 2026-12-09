import { describe, expect, it } from 'vitest';

import {
  ORDER_AGAIN_TITLE_COPY,
  RECENT_ITEMS_LIMIT,
  SAME_ORDER_GO_BACK_COPY,
  SAME_ORDER_PLACE_AGAIN_COPY,
  orderAgainAddedCopy,
  orderAgainLeftOutCopy,
  orderAgainPlan,
  lastOrderMethod,
  recentItemsFrom,
  sameOrderCheck,
  sameOrderCopy,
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

describe('the identical-order check and the method default (F6-3)', () => {
  const NOW = Date.parse('2026-03-10T18:00:00Z');
  const order = (over: Partial<RecentOrder>): RecentOrder => ({
    id: 'o1',
    orderNumber: 1,
    createdAt: '2026-03-10T16:00:00Z',
    placedByMe: true,
    lines: [
      { itemId: 'a', quantity: 2 },
      { itemId: 'b', quantity: 1 },
    ],
    ...over,
  });
  const cart = [
    { itemId: 'b', quantity: 1 },
    { itemId: 'a', quantity: 2 },
  ];

  it('finds the same lines and quantities placed by the person in the last 24 hours', () => {
    expect(sameOrderCheck({ cartLines: cart, orders: [order({})], now: NOW })).toEqual({
      orderId: 'o1',
      placedAt: Date.parse('2026-03-10T16:00:00Z'),
    });
  });

  it('is not an identical order when a quantity, a line, the age or the person differs', () => {
    const check = (o: RecentOrder, lines = cart) => sameOrderCheck({ cartLines: lines, orders: [o], now: NOW });
    expect(check(order({ lines: [{ itemId: 'a', quantity: 3 }, { itemId: 'b', quantity: 1 }] }))).toBeNull();
    expect(check(order({ lines: [{ itemId: 'a', quantity: 2 }] }))).toBeNull();
    expect(check(order({ createdAt: '2026-03-09T17:59:00Z' }))).toBeNull();
    expect(check(order({ placedByMe: false }))).toBeNull();
    expect(check(order({ placedByMe: undefined }))).toBeNull();
    expect(check(order({}), [])).toBeNull();
    expect(check(order({ createdAt: '2026-03-10T19:00:00Z' }))).toBeNull();
  });

  it('answers with the newest identical order', () => {
    const older = order({ id: 'old', createdAt: '2026-03-10T10:00:00Z' });
    expect(sameOrderCheck({ cartLines: cart, orders: [older, order({})], now: NOW })?.orderId).toBe('o1');
  });

  it('defaults the method to the last order in the warehouse, else Pickup', () => {
    expect(lastOrderMethod([])).toBe('pickup');
    expect(lastOrderMethod([order({ fulfillmentType: 'delivery' })])).toBe('delivery');
    expect(
      lastOrderMethod([
        order({ id: 'old', createdAt: '2026-03-01T00:00:00Z', fulfillmentType: 'delivery' }),
        order({ fulfillmentType: 'pickup' }),
      ]),
    ).toBe('pickup');
    expect(lastOrderMethod([order({ fulfillmentType: null })])).toBe('pickup');
  });

  it('words the question as the plan sets it', () => {
    expect(sameOrderCopy('3:42 PM')).toBe('You placed the same order at 3:42 PM. Place it again?');
    expect(SAME_ORDER_PLACE_AGAIN_COPY).toBe('Place again');
    expect(SAME_ORDER_GO_BACK_COPY).toBe('Go back');
  });
});
