import { fireEvent, render, screen } from '@testing-library/react';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { RecentOrder } from '@stockpilot/core';

import type { CatalogItem } from '../v2/types';

import { OrderAgainList, orderAgainEntries, toRecentEntries } from './recent-orders';

// Recent items and Order again on the New order page (F6-6). All data invented.

const mk = (id: string): CatalogItem => ({
  id,
  sku: `SKU-${id}`,
  name: `Item ${id}`,
  warehouseId: 'wh',
  quantityOnHand: 10,
  reservedQuantity: 0,
  itemType: null,
  categoryId: null,
  categoryName: null,
  charterId: null,
  charterName: null,
  charterCode: null,
  rackLabel: null,
  imageUrl: null,
  lqip: null,
  price: null,
  reorderPoint: 0,
});
const itemMap = new Map(['a', 'b', 'c'].map((id) => [id, mk(id)]));

const ORDERS: RecentOrder[] = [
  { id: 'o1', orderNumber: 11, createdAt: '2026-03-01T00:00:00Z', lines: [{ itemId: 'a', quantity: 2 }, { itemId: 'gone', quantity: 1 }] },
  { id: 'o2', orderNumber: 12, createdAt: '2026-03-02T00:00:00Z', lines: [{ itemId: 'b', quantity: 1 }, { itemId: 'a', quantity: 5 }] },
  { id: 'o3', orderNumber: 13, createdAt: '2026-03-03T00:00:00Z', lines: [{ itemId: 'gone', quantity: 1 }] },
];

describe('toRecentEntries', () => {
  it('lists the catalog\'s items, newest order first, once each', () => {
    expect(toRecentEntries(ORDERS, itemMap).map((e) => e.item.id)).toEqual(['b', 'a']);
  });
});

describe('orderAgainEntries', () => {
  it('offers the newest orders with something orderable now, at most three', () => {
    const rows = orderAgainEntries(ORDERS, itemMap);
    expect(rows.map((r) => r.order.id)).toEqual(['o2', 'o1']);
    expect(rows[0]).toMatchObject({ label: 'SO-000012', orderable: 2 });
  });
});

describe('OrderAgainList', () => {
  it('shows nothing when there is nothing to offer', () => {
    const { container } = render(<OrderAgainList orders={[]} itemMap={itemMap} onOrderAgain={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('presses Order again for that order', () => {
    const onOrderAgain = vi.fn();
    render(<OrderAgainList orders={ORDERS} itemMap={itemMap} onOrderAgain={onOrderAgain} />);
    expect(screen.getByRole('heading', { name: /Order again/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Order again, SO-000012' }));
    expect(onOrderAgain).toHaveBeenCalledWith('o2');
    expect(screen.getByText('2 items')).toBeInTheDocument();
  });
});
