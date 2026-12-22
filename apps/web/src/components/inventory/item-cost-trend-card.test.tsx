import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/components/dashboard/charts/cost-trend-island', () => ({
  CostTrendIsland: () => <div data-testid="island" />,
}));

import { ItemCostTrendCard } from './item-cost-trend-card';
import type { ItemCostHistory } from '@/server/services/reports';

const BASE: ItemCostHistory = {
  itemId: 'item-1',
  lastUnitCost: 3.7,
  avgUnitCost: 3.83,
  pointCount: 1,
  series: [
    {
      supplierId: 's1',
      supplierName: 'Fernwood Paper Works',
      points: [{ date: '2026-08-01T00:00:00Z', unitCost: 3.7, source: 'receipt' }],
    },
  ],
  readCut: null,
};

const CUT_ORDERS =
  'Only 10,000 of 12,345 purchase order lines for this item are counted. The observations, last cost and average cost do not cover every line.';

describe('Item page cost trend card: a read that was cut says so', () => {
  it('shows no notice when every line was counted', () => {
    render(<ItemCostTrendCard costHistory={BASE} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('Last paid')).toBeInTheDocument();
    expect(screen.getByText('Average')).toBeInTheDocument();
  });

  it('says how many of how many purchase order lines were counted, without the date-picker clause', () => {
    render(
      <ItemCostTrendCard
        costHistory={{ ...BASE, readCut: { orderLines: { counted: 10000, total: 12345 }, receiptLines: null } }}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent(CUT_ORDERS);
    expect(screen.getByRole('status').textContent).not.toMatch(/choosing dates/);
  });

  it('names the receipt lines, not the order lines, when only receipts were cut', () => {
    render(
      <ItemCostTrendCard
        costHistory={{ ...BASE, readCut: { orderLines: null, receiptLines: { counted: 10000, total: null } } }}
      />,
    );
    const text = screen.getByRole('status').textContent ?? '';
    expect(text).toContain('Only 10,000 receipt lines for this item are counted, and there are more.');
    expect(text).not.toContain('purchase order lines');
  });

  it('names both sources when both were cut', () => {
    render(
      <ItemCostTrendCard
        costHistory={{
          ...BASE,
          readCut: {
            orderLines: { counted: 10000, total: 12345 },
            receiptLines: { counted: 10000, total: 20001 },
          },
        }}
      />,
    );
    const text = screen.getByRole('status').textContent ?? '';
    expect(text).toContain('Only 10,000 of 12,345 purchase order lines');
    expect(text).toContain('Only 10,000 of 20,001 receipt lines');
  });
});
