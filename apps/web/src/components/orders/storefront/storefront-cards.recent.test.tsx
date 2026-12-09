import { render, screen } from '@testing-library/react';
import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { CatalogItem } from '../v2/types';

import { FreqCarousel } from './storefront-cards';

// Recent items (F6-1/F6-6) is the same strip as Frequently ordered with its own
// words and no "ordered N times" tag. All data here is invented.

const item: CatalogItem = {
  id: 'pad',
  sku: 'PAD-01',
  name: 'Graph Paper Pad',
  warehouseId: 'wh',
  quantityOnHand: 10,
  reservedQuantity: 0,
  itemType: null,
  categoryId: 'cat',
  categoryName: 'Paper',
  charterId: null,
  charterName: null,
  charterCode: null,
  rackLabel: null,
  imageUrl: null,
  lqip: null,
  price: null,
  reorderPoint: 0,
};
const h = { onAdd: vi.fn(), onDec: vi.fn(), onSetQty: vi.fn(), onQuickView: vi.fn() };

describe('FreqCarousel words', () => {
  it('says Frequently ordered, with the rank tag, unless told otherwise', () => {
    render(<FreqCarousel entries={[{ item, count: 4 }]} qtyByItemId={new Map()} loading={false} {...h} />);
    expect(screen.getByRole('heading', { name: /Frequently ordered/ })).toBeInTheDocument();
    expect(document.querySelector('.sf-feat-rank')).not.toBeNull();
  });

  it('can say Recent items, with its own subtitle and no rank tag', () => {
    render(
      <FreqCarousel
        entries={[{ item, count: 0 }]}
        qtyByItemId={new Map()}
        loading={false}
        title="Recent items"
        subtitle="Items from your recent orders."
        showRank={false}
        {...h}
      />,
    );
    expect(screen.getByRole('heading', { name: /Recent items/ })).toBeInTheDocument();
    expect(screen.getByText('Items from your recent orders.')).toBeInTheDocument();
    expect(document.querySelector('.sf-feat-rank')).toBeNull();
    expect(screen.getByRole('region', { name: 'Recent items' })).toBeInTheDocument();
  });
});
