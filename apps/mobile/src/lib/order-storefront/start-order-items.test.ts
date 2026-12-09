import { describe, expect, it } from 'vitest';

import {
  START_ORDER_COPY,
  parseAddItemsParam,
  startOrderHref,
  startOrderOffered,
  startOrderPlan,
  startOrderAddedCopy,
  startOrderLeftOutCopy,
} from './start-order-items';

describe('Start an order from the Items select bar (F6-7)', () => {
  it('uses the web bulk bar word', () => {
    expect(START_ORDER_COPY).toBe('Start an order');
  });

  it('is offered to a member whose Orders module is on and who may request orders', () => {
    const modules = new Set(['orders']);
    expect(startOrderOffered({ role: 'staff', permissions: undefined, enabledModules: modules })).toBe(true);
    expect(startOrderOffered({ role: 'staff', permissions: undefined, enabledModules: new Set() })).toBe(false);
    expect(startOrderOffered({ role: 'staff', permissions: new Set(['items:read']), enabledModules: modules })).toBe(false);
  });

  it('opens the storefront with the picked ids, and reads back only plain ids', () => {
    expect(startOrderHref(['a-1', 'b-2'])).toBe('/order/new?addItems=a-1%2Cb-2');
    expect(parseAddItemsParam('a-1,b-2,a-1')).toEqual(['a-1', 'b-2']);
    expect(parseAddItemsParam(['a-1'])).toEqual(['a-1']);
    expect(parseAddItemsParam('a-1,../x,,b')).toEqual(['a-1', 'b']);
    expect(parseAddItemsParam(undefined)).toEqual([]);
    expect(parseAddItemsParam('')).toEqual([]);
  });

  it('adds what is orderable here, and counts the rest as left out', () => {
    const ok = (id: string) => id !== 'x';
    expect(startOrderPlan(['a', 'x', 'b'], ok)).toEqual({ add: ['a', 'b'], leftOut: 1 });
    expect(startOrderPlan([], ok)).toEqual({ add: [], leftOut: 0 });
  });

  it('says how many were added', () => {
    expect(startOrderAddedCopy(1)).toBe('Added 1 item to your cart.');
    expect(startOrderAddedCopy(3)).toBe('Added 3 items to your cart.');
  });

  it('says what was left out in words that are true for a pick (not "from that order")', () => {
    expect(startOrderLeftOutCopy(1)).toBe('1 item you picked cannot be ordered here, so it was left out of your cart.');
    expect(startOrderLeftOutCopy(4)).toBe('4 items you picked cannot be ordered here, so they were left out of your cart.');
  });
});
