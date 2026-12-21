import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard/reports/item-cost-history',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/reports/report-page-gate', () => ({ reportPageGate: vi.fn(async () => null) }));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({ organizationId: 'org-1', userId: 'u-1', role: 'manager' })),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => {
    const chain = {
      from: () => chain,
      select: () => chain,
      eq: () => chain,
      is: () => chain,
      order: () => chain,
      limit: async () => ({ data: [{ id: 'item-1', sku: 'PPR-1', name: 'Copy Paper' }], error: null }),
    };
    return chain;
  }),
}));
vi.mock('@/components/reports/item-cost-history-search', () => ({
  ItemCostHistorySearch: () => <div />,
}));
vi.mock('@/components/reports/pdf-download-dropdown', () => ({
  PdfDownloadDropdown: () => <span />,
}));
vi.mock('@/components/dashboard/charts/cost-trend-island', () => ({
  CostTrendIsland: () => <div />,
}));
const itemCostHistoryReport = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/reports', () => ({
  ReportsService: { forCurrentUser: vi.fn(async () => ({ itemCostHistoryReport })) },
}));

import ItemCostHistoryPage from './page';

const COST = {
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
};

async function show() {
  render(await ItemCostHistoryPage({ searchParams: Promise.resolve({ itemId: 'item-1' }) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('Item cost history page: a read that was cut says so', () => {
  it('shows no notice when every line was counted', async () => {
    itemCostHistoryReport.mockResolvedValue({ ...COST, readCut: null });
    await show();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says how many of how many lines were counted when a source was cut', async () => {
    itemCostHistoryReport.mockResolvedValue({
      ...COST,
      readCut: { orderLines: { counted: 10000, total: 12345 }, receiptLines: null },
    });
    await show();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Only 10,000 of 12,345 purchase order lines for this item are counted. The observations, last cost and average cost do not cover every line, and choosing dates does not bring the rest in.',
    );
  });
});
