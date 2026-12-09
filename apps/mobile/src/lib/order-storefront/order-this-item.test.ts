import { describe, expect, it } from 'vitest';

import {
  ORDER_SUPPLIES_COPY,
  ORDER_THIS_ITEM_COPY,
  orderThisItemHref,
  orderThisItemNotOrderableCopy,
  orderThisItemPlan,
  parseAddItemParam,
} from './order-this-item';

describe('Order this item and the Home card', () => {
  it('names the entries', () => {
    expect(ORDER_THIS_ITEM_COPY).toBe('Order this item');
    expect(ORDER_SUPPLIES_COPY).toBe('Order supplies');
  });

  it('opens the storefront with the item named, and reads only a plain id back', () => {
    expect(orderThisItemHref('9f1c2b3a-0000-4000-8000-000000000001')).toBe(
      '/order/new?addItem=9f1c2b3a-0000-4000-8000-000000000001',
    );
    expect(parseAddItemParam('9f1c2b3a-0000-4000-8000-000000000001')).toBe('9f1c2b3a-0000-4000-8000-000000000001');
    expect(parseAddItemParam(['a-b', 'c'])).toBe('a-b');
    expect(parseAddItemParam('')).toBeNull();
    expect(parseAddItemParam(undefined)).toBeNull();
    expect(parseAddItemParam('../../x')).toBeNull();
  });

  it('adds one when the item is orderable now, otherwise says so and adds nothing', () => {
    const orderable = (id: string) => id === 'a';
    expect(orderThisItemPlan('a', orderable)).toEqual({ add: true, note: null });
    expect(orderThisItemPlan('b', orderable)).toEqual({ add: false, note: orderThisItemNotOrderableCopy() });
    expect(orderThisItemNotOrderableCopy()).toBe('That item cannot be ordered here.');
  });
});
