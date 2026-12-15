import { fireEvent, render, screen } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The table of a list past the web cap (F11-6 step b). Scaffolding borrowed from inventory-table.intent.test.tsx.

const { routerMock, getSearchParams, markNavigationUseful, markNavigationIntent } = vi.hoisted(() => {
  const routerMock = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() };
  // Stable per search string — mirrors Next, where useSearchParams returns a
  // stable object per navigation (memo deps rely on it).
  const instance = new URLSearchParams('');
  const getSearchParams = () => instance;
  return {
    routerMock,
    getSearchParams,
    markNavigationUseful: vi.fn(),
    markNavigationIntent: vi.fn(),
  };
});

vi.mock('@/lib/perf/marks', () => ({ markNavigationUseful, markNavigationIntent }));

vi.mock('next/navigation', () => ({
  useRouter: () => routerMock,
  useSearchParams: () => getSearchParams(),
  usePathname: () => '/dashboard/inventory',
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    scroll: _scroll,
    replace: _replace,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
    prefetch?: boolean;
    scroll?: boolean;
    replace?: boolean;
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={typeof href === 'string' ? href : '#'} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('next/image', () => ({
  default: (props: Record<string, unknown>) => {
    const { src, alt } = props as { src: string; alt?: string };
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt={alt ?? ''} />;
  },
}));

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

vi.mock('@/server/actions/saved-views', () => ({
  createSavedViewAction: vi.fn(),
  deleteSavedViewAction: vi.fn(),
  setActiveWarehouseAction: vi.fn(),
  toggleSavedViewShareAction: vi.fn(),
}));

vi.mock('@/lib/download-export', () => ({ downloadInventoryExport: vi.fn() }));

vi.mock('@/components/inventory/bulk-actions', () => ({
  BulkActions: () => <div data-testid="bulk-actions" />,
}));

vi.mock('@/components/ui/image-hover-preview', () => ({
  ImageHoverPreview: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  prewarmPreviewImages: vi.fn(),
}));

vi.mock('@/lib/cycle-counts/use-count-selection', () => ({
  useCountSelection: (selector: (s: { add: () => void }) => unknown) => selector({ add: vi.fn() }),
}));

import { InventoryTable, type InstantDatasetItem } from './inventory-table';

function item(
  over: Partial<InstantDatasetItem> & { id: string; name: string },
): InstantDatasetItem {
  return {
    sku: `SKU-${over.id}`,
    status: 'active',
    quantity_on_hand: 10,
    reorder_point: 0,
    unit_cost: 2,
    category_id: null,
    charter_id: null,
    primary_location_id: null,
    barcode: null,
    model_number: null,
    custom_fields: null,
    created_at: '2026-01-01T00:00:00+00:00',
    updated_at: '2026-01-02T00:00:00+00:00',
    ...over,
  };
}

const EMPTY_LOOKUPS = {
  categories: new Map<string, { name: string; color: string | null }>(),
  locations: new Map<string, { name: string }>(),
  charters: new Map<string, { name: string; code: string | null }>(),
};


import type { PagedReadInfo } from '@/lib/inventory/keyset-read';

const INFO: PagedReadInfo = {
  view: 'items',
  sort: 'name_asc',
  viewKey: 'k1',
  mode: 'units',
  ceiling: 10000,
  total: 3100,
  next: 'cursor-1',
  filters: {},
};
const ROWS = [item({ id: 'a', name: 'Alpha Widget' }), item({ id: 'b', name: 'Beta Gadget' })];

describe('InventoryTable on a list past the web cap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/dashboard/inventory');
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows "Showing N of M" and Load more, and no numbered pager', () => {
    render(<InventoryTable items={ROWS} lookups={EMPTY_LOOKUPS} total={3100} pageSize={30} pagedRead={INFO} />);
    expect(screen.getByText('Showing 2 of 3,100')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy();
    expect(screen.queryByText(/Page \d+ of/)).toBeNull();
    expect(screen.queryByRole('button', { name: /next/i })).toBeNull();
  });

  it('Load more adds the next rows under the first, dropping an item already shown', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            mode: 'units',
            total: 3100,
            next: null,
            rows: [item({ id: 'b', name: 'Beta Gadget' }), item({ id: 'c', name: 'Gamma Gizmo' })],
            trends: {},
          }),
          { status: 200 },
        ),
      ),
    );
    render(<InventoryTable items={ROWS} lookups={EMPTY_LOOKUPS} total={3100} pageSize={30} pagedRead={INFO} />);
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByRole('link', { name: 'Gamma Gizmo' });
    expect(screen.getAllByRole('link', { name: 'Beta Gadget' })).toHaveLength(1);
    expect(screen.getByText('Showing 3 of 3,100')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('a list with no paged read keeps its numbered pager and has no Load more', () => {
    render(<InventoryTable items={ROWS} lookups={EMPTY_LOOKUPS} total={90} pageSize={30} />);
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(screen.queryByText(/Showing 2 of/)).toBeNull();
  });
});
