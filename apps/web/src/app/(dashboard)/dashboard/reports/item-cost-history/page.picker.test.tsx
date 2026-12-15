import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Item cost history with more items than the page loads (docket F11 piece 1):
 * a link that names any item the member may read opens it, a malformed id and
 * an id the member cannot read still say not found, and the picker is told how
 * many items there are.
 */

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard/reports/item-cost-history',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/reports/report-page-gate', () => ({ reportPageGate: vi.fn(async () => null) }));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({ organizationId: 'org-1', userId: 'u-1', role: 'manager' })),
}));
const reads = vi.hoisted(() => ({
  list: { data: [] as unknown[], error: null as unknown, count: 0 as number | null },
  one: { data: null as unknown, error: null as unknown },
  eqCalls: [] as Array<[string, unknown]>,
  isCalls: [] as Array<[string, unknown]>,
  oneReads: 0,
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => {
    const chain: Record<string, unknown> = {};
    chain.from = () => chain;
    chain.select = () => chain;
    chain.eq = (col: string, val: unknown) => {
      reads.eqCalls.push([col, val]);
      return chain;
    };
    chain.is = (col: string, val: unknown) => {
      reads.isCalls.push([col, val]);
      return chain;
    };
    chain.order = () => chain;
    chain.limit = async () => reads.list;
    chain.maybeSingle = async () => {
      reads.oneReads += 1;
      return reads.one;
    };
    return chain;
  }),
}));
const picker = vi.hoisted(() => ({ props: [] as Array<Record<string, unknown>> }));
vi.mock('@/components/reports/item-cost-history-search', () => ({
  ItemCostHistorySearch: (props: Record<string, unknown>) => {
    picker.props.push(props);
    return <div data-testid="picker" />;
  },
}));
vi.mock('@/components/reports/pdf-download-dropdown', () => ({ PdfDownloadDropdown: () => null }));
vi.mock('@/components/dashboard/charts/cost-trend-island', () => ({ CostTrendIsland: () => null }));
const itemCostHistoryReport = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/reports', () => ({
  ReportsService: { forCurrentUser: vi.fn(async () => ({ itemCostHistoryReport })) },
}));

import ItemCostHistoryPage from './page';

const LOADED = Array.from({ length: 1000 }, (_, i) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  sku: `SKU-${i}`,
  name: `Sample item ${i}`,
}));
const PAST_ID = '99999999-9999-4999-8999-999999999999';

async function renderPage(params: Record<string, string>) {
  render(await ItemCostHistoryPage({ searchParams: Promise.resolve(params) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  picker.props.length = 0;
  reads.eqCalls.length = 0;
  reads.isCalls.length = 0;
  reads.oneReads = 0;
  reads.list = { data: LOADED, error: null, count: 1200 };
  reads.one = { data: { id: PAST_ID, sku: 'SKU-PAST', name: 'Sample past item' }, error: null };
  itemCostHistoryReport.mockResolvedValue({
    lastUnitCost: 1,
    avgUnitCost: 1,
    pointCount: 0,
    series: [],
  });
});

describe('Item cost history, an item past the loaded rows', () => {
  it('opens a linked item the loaded rows do not hold, read as the member with the same filters', async () => {
    await renderPage({ itemId: PAST_ID });
    expect(screen.queryByText(/Item not found/)).toBeNull();
    expect(itemCostHistoryReport).toHaveBeenCalledWith(PAST_ID, { since: undefined, until: undefined });
    expect(screen.getByText('Sample past item')).toBeInTheDocument();
    expect(reads.oneReads).toBe(1);
    expect(reads.eqCalls).toContainEqual(['id', PAST_ID]);
    expect(reads.eqCalls).toContainEqual(['organization_id', 'org-1']);
    // The list read and the one-item read both leave deleted items out.
    expect(reads.isCalls.filter(([c, v]) => c === 'deleted_at' && v === null)).toHaveLength(2);
  });

  it('says not found for an item the member cannot read (no row comes back)', async () => {
    reads.one = { data: null, error: null };
    await renderPage({ itemId: PAST_ID });
    expect(screen.getByText(/Item not found or does not belong to your organisation/)).toBeInTheDocument();
    expect(itemCostHistoryReport).not.toHaveBeenCalled();
  });

  it('never sends a malformed id to the database', async () => {
    await renderPage({ itemId: "x' or '1'='1" });
    expect(reads.oneReads).toBe(0);
    expect(screen.getByText(/Item not found/)).toBeInTheDocument();
    expect(itemCostHistoryReport).not.toHaveBeenCalled();
  });

  it('does not read the one item again when the loaded rows hold it', async () => {
    await renderPage({ itemId: LOADED[5]!.id });
    expect(reads.oneReads).toBe(0);
    expect(itemCostHistoryReport).toHaveBeenCalled();
  });

  it('a failed read of the one item says the items could not load, never not found', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    reads.one = { data: null, error: { message: 'timeout' } };
    await renderPage({ itemId: PAST_ID });
    expect(screen.getByRole('alert')).toHaveTextContent("Couldn't load your items");
    expect(screen.queryByText(/Item not found/)).toBeNull();
  });

  it('tells the picker how many items there are, so it can say the loaded rows are the first of more', async () => {
    await renderPage({});
    expect(picker.props.at(-1)).toMatchObject({ itemsTotal: 1200, selectedItem: null });
    expect((picker.props.at(-1)!.items as unknown[]).length).toBe(1000);
  });
});
