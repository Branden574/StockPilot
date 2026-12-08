import { act, render } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * BROWSER BACK KEEPS THE GRID CHOICE. The choice is stored in a cookie per
 * list; the server page reads it into `initialView`. Back restores the
 * router's earlier copy of the page, whose `initialView` is the value from
 * before the choice was made, so the table mounts with the old view while the
 * cookie holds the current one. The cookie wins after mount; the first render
 * still follows `initialView` so it matches the server's markup.
 */

const { routerMock } = vi.hoisted(() => ({
  routerMock: { replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => routerMock,
  useSearchParams: () => new URLSearchParams(''),
  usePathname: () => '/dashboard/inventory',
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch: _p,
    scroll: _s,
    replace: _r,
    ...rest
  }: { href: string; children: React.ReactNode } & Record<string, unknown>) => (
    <a
      href={typeof href === 'string' ? href : '#'}
      {...(rest as React.AnchorHTMLAttributes<HTMLAnchorElement>)}
    >
      {children}
    </a>
  ),
}));
vi.mock('next/image', () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: (props: { src: string; alt?: string }) => <img src={props.src} alt={props.alt ?? ''} />,
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), message: vi.fn() } }));
vi.mock('@/server/actions/saved-views', () => ({
  createSavedViewAction: vi.fn(),
  deleteSavedViewAction: vi.fn(),
  setActiveWarehouseAction: vi.fn(),
  toggleSavedViewShareAction: vi.fn(),
}));
vi.mock('@/lib/download-export', () => ({ downloadInventoryExport: vi.fn() }));
vi.mock('@/components/inventory/bulk-actions', () => ({ BulkActions: () => null }));
vi.mock('@/components/ui/image-hover-preview', () => ({
  ImageHoverPreview: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  prewarmPreviewImages: vi.fn(),
}));
vi.mock('@/lib/cycle-counts/use-count-selection', () => ({
  useCountSelection: (selector: (s: { add: () => void }) => unknown) => selector({ add: vi.fn() }),
}));

import { InventoryTable } from './inventory-table';
import { INVENTORY_VIEW_COOKIES } from './inventory-grid';

const LOOKUPS = {
  categories: new Map<string, { name: string; color: string | null }>(),
  locations: new Map<string, { name: string }>(),
  charters: new Map<string, { name: string; code: string | null }>(),
};

const ITEMS = [
  {
    id: 'a',
    name: 'Beaker Set',
    sku: 'SKU-A',
    status: 'active' as const,
    quantity_on_hand: 10,
    reorder_point: 0,
    unit_cost: 2,
    retail_price: 5,
    category_id: null,
    charter_id: null,
    primary_location_id: null,
    barcode: null,
    model_number: null,
    custom_fields: null,
    item_type: 'product',
    display_group_id: null,
    display_group_name: null,
    display_group_version: null,
    created_at: '2026-01-01T00:00:00+00:00',
    updated_at: '2026-01-02T00:00:00+00:00',
  },
];

const BASES = {
  items: { basePath: '/dashboard/inventory', cookie: INVENTORY_VIEW_COOKIES.items },
  books: {
    basePath: '/dashboard/books',
    cookie: INVENTORY_VIEW_COOKIES.books,
    showBookFields: true,
  },
  rentals: {
    basePath: '/dashboard/rentals/items',
    cookie: INVENTORY_VIEW_COOKIES.rentalItems,
    rentalsOnly: true,
  },
} as const;

function mount(list: keyof typeof BASES, initialView?: 'table' | 'grid') {
  const { cookie: _c, ...props } = BASES[list];
  return render(
    <InventoryTable
      items={ITEMS as never}
      lookups={LOOKUPS}
      total={1}
      initialQuery=""
      pageSize={30}
      rowLinkPrefix={props.basePath}
      initialView={initialView}
      {...props}
    />,
  );
}
const isGrid = (c: HTMLElement) => c.querySelector('table') === null;
const clearCookies = () => {
  for (const name of Object.values(INVENTORY_VIEW_COOKIES)) {
    document.cookie = `${name}=; path=/; max-age=0`;
  }
};

beforeEach(clearCookies);
afterEach(clearCookies);

describe('the Table / Grid choice after Back', () => {
  it.each(['items', 'books', 'rentals'] as const)(
    '%s: a restored page that starts as Table shows Grid when the cookie says grid',
    async (list) => {
      document.cookie = `${BASES[list].cookie}=grid; path=/`;
      let utils!: ReturnType<typeof mount>;
      await act(async () => {
        utils = mount(list, 'table');
      });
      expect(isGrid(utils.container)).toBe(true);
    },
  );

  it('a restored page that starts as Grid shows Table when the cookie says table', async () => {
    document.cookie = `${BASES.items.cookie}=table; path=/`;
    let utils!: ReturnType<typeof mount>;
    await act(async () => {
      utils = mount('items', 'grid');
    });
    expect(isGrid(utils.container)).toBe(false);
  });

  it('the first render still follows initialView (no hydration mismatch)', () => {
    document.cookie = `${BASES.items.cookie}=grid; path=/`;
    // renderToString never runs effects: it is the server's and hydration's first pass.
    const { renderToString } = require('react-dom/server') as typeof import('react-dom/server');
    const html = renderToString(
      <InventoryTable
        items={ITEMS as never}
        lookups={LOOKUPS}
        total={1}
        initialQuery=""
        pageSize={30}
        initialView="table"
      />,
    );
    expect(html).toContain('<table');
  });

  it('with no cookie the server value stands', async () => {
    let utils!: ReturnType<typeof mount>;
    await act(async () => {
      utils = mount('items', 'grid');
    });
    expect(isGrid(utils.container)).toBe(true);
  });

  it("another list's cookie does not change this list", async () => {
    document.cookie = `${BASES.books.cookie}=grid; path=/`;
    let utils!: ReturnType<typeof mount>;
    await act(async () => {
      utils = mount('items', 'table');
    });
    expect(isGrid(utils.container)).toBe(false);
  });
});
