import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The router is a recorder: router.replace() and router.push() navigate
 * nowhere. history.replaceState / pushState move what useSearchParams reads,
 * as Next's App Router does for a shallow update.
 */

const { routerMock, nav } = vi.hoisted(() => {
  const routerMock = { replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() };
  let instance = new URLSearchParams('');
  const listeners = new Set<() => void>();
  const nav = {
    get: () => instance,
    set(next: string) {
      if (next === instance.toString()) return;
      instance = new URLSearchParams(next);
      for (const l of listeners) l();
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
  return { routerMock, nav };
});

vi.mock('next/navigation', async () => {
  const React = await import('react');
  return {
    useRouter: () => routerMock,
    useSearchParams: () => React.useSyncExternalStore(nav.subscribe, nav.get, nav.get),
    usePathname: () => window.location.pathname,
  };
});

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
  setActiveWarehouseAction: vi.fn(async () => ({ ok: true })),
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

import { InventoryTable, type InstantDatasetItem } from './inventory-table';

/* ---- fixtures ------------------------------------------------------------- */

function row(over: Partial<InstantDatasetItem> & { id: string; name: string }): InstantDatasetItem {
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

const APPAREL = 'cat-apparel';
const SCIENCE = 'cat-science';
const ITEMS = [
  row({ id: 'beaker', name: 'Beaker Set 250 mL', category_id: SCIENCE }),
  row({ id: 'burner', name: 'Bunsen Burner', category_id: SCIENCE }),
  row({ id: 'stapler', name: 'Stapler', category_id: 'cat-office' }),
];
const BOOKS = [
  row({ id: 'dune', name: 'Dune', item_type: 'book' }),
  row({ id: 'atlas', name: 'World Atlas', item_type: 'book' }),
];
const RENTALS = [row({ id: 'tent', name: 'Canopy Tent', sku: 'RNT-TENT-01' })];

const LOOKUPS = {
  categories: new Map([
    [SCIENCE, { name: 'Science', color: null }],
    ['cat-office', { name: 'Office', color: null }],
    [APPAREL, { name: 'Apparel', color: null }],
  ]),
  locations: new Map<string, { name: string }>(),
  charters: new Map<string, { name: string; code: string | null }>(),
};

type List = 'items' | 'books' | 'rentals';
const BASE: Record<List, string> = {
  items: '/dashboard/inventory',
  books: '/dashboard/books',
  rentals: '/dashboard/rentals/items',
};

function tableFor(
  list: List,
  mode: 'instant' | 'server',
  {
    items,
    initialQuery = '',
    initialView,
    emptyNote,
  }: {
    items: InstantDatasetItem[];
    initialQuery?: string;
    initialView?: 'table' | 'grid';
    emptyNote?: string | null;
  },
) {
  const dataset = list === 'books' ? BOOKS : ITEMS;
  return (
    <InventoryTable
      items={items}
      lookups={LOOKUPS}
      total={items.length}
      initialQuery={initialQuery}
      pageSize={30}
      basePath={BASE[list]}
      rowLinkPrefix={BASE[list]}
      showBookFields={list === 'books'}
      rentalsOnly={list === 'rentals'}
      categories={[
        { id: SCIENCE, name: 'Science' },
        { id: 'cat-office', name: 'Office' },
        { id: APPAREL, name: 'Apparel' },
      ]}
      activeWarehouseId={null}
      currentUserId="u-manager"
      initialView={initialView}
      emptyNote={emptyNote}
      instant={
        mode === 'instant' && list !== 'rentals' ? { items: dataset, view: list } : undefined
      }
    />
  );
}

/* ---- the address ------------------------------------------------------------ */

const realReplaceState = History.prototype.replaceState;
/** Every address the TABLE wrote with replaceState / pushState (shallow). */
let tableWrites: string[] = [];

function setAddress(path: string) {
  realReplaceState.call(window.history, null, '', path);
  nav.set(new URL(path, window.location.origin).search.slice(1));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Lets the table's debounced work (the 150 ms search sync and fetch, the 300 ms filter commit) run. */
const settle = () =>
  act(async () => {
    await sleep(450);
  });

const searchBox = () => screen.getByRole('textbox', { name: 'Search items' });

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  tableWrites = [];
  for (const k of ['replaceState', 'pushState'] as const) {
    const real = History.prototype[k];
    vi.spyOn(window.history, k).mockImplementation(function (
      this: History,
      data: unknown,
      unused: string,
      url?: string | URL | null,
    ) {
      real.call(window.history, data, unused, url);
      if (url != null) {
        const u = new URL(String(url), window.location.origin);
        tableWrites.push(u.pathname + u.search);
        nav.set(u.search.slice(1));
      }
    });
  }
  // The server-mode search box asks /api/items/search: nothing matches "zz".
  fetchSpy = vi.fn(async (input: string | URL) => {
    const u = new URL(String(input), window.location.origin);
    const needle = (u.searchParams.get('q') ?? '').toLowerCase();
    const pool =
      u.searchParams.get('rentalsOnly') === '1'
        ? RENTALS
        : u.searchParams.get('type') === 'book'
          ? BOOKS
          : ITEMS;
    const items = pool.filter((r) => r.name.toLowerCase().includes(needle));
    return { ok: true, json: async () => ({ items, total: items.length }) } as Response;
  });
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});


/* ---- Back to a list whose address carries a search -------------------------- */

/**
 * BROWSER BACK FROM A SEARCH HIT KEEPS THE SEARCH. The box writes the address
 * with history.replaceState, so the history entry keeps the router's copy of
 * the list WITHOUT a search. Back restores that copy: the table mounts new with
 * `initialQuery` empty while the address still says ?q=. That is a remount, not
 * a person emptying the box, so the box must take the address's search and
 * nothing may remove it from the address.
 */
describe('Back to a list whose address carries a search (remount with an empty initialQuery)', () => {
  const REMOVED = (calls: unknown[][]) =>
    calls.filter(([url]) => !String(url).includes('q=')).map(([url]) => String(url));

  it.each(['instant', 'server'] as const)(
    'Items, %s mode: the box shows the search, the rows are its hits, and the address keeps it',
    async (mode) => {
      setAddress(`${BASE.items}?q=Beaker`);
      render(tableFor('items', mode, { items: ITEMS, initialQuery: '' }));
      await settle();
      expect(searchBox()).toHaveValue('Beaker');
      expect(routerMock.replace).not.toHaveBeenCalled();
      expect(window.location.search).toBe('?q=Beaker');
      expect(screen.getByText('Beaker Set 250 mL')).toBeInTheDocument();
      expect(screen.queryByText('Stapler')).not.toBeInTheDocument();
      if (mode === 'server') {
        expect(fetchSpy).toHaveBeenCalled();
        expect(String(fetchSpy.mock.calls[0]![0])).toContain('q=Beaker');
      }
    },
  );

  it.each<[List, string]>([
    ['books', 'Dune'],
    ['rentals', 'Canopy'],
  ])('%s (server mode): the search survives the same remount', async (list, needle) => {
    setAddress(`${BASE[list]}?q=${needle}`);
    render(tableFor(list, 'server', { items: [], initialQuery: '' }));
    await settle();
    expect(searchBox()).toHaveValue(needle);
    expect(REMOVED(routerMock.replace.mock.calls)).toEqual([]);
    expect(window.location.search).toBe(`?q=${needle}`);
  });

  it('keeps the other filters in the address and asks the search for them (server mode)', async () => {
    setAddress(`${BASE.items}?q=Beaker&cat=${SCIENCE}&page=2`);
    render(tableFor('items', 'server', { items: ITEMS, initialQuery: '' }));
    await settle();
    expect(searchBox()).toHaveValue('Beaker');
    expect(routerMock.replace).not.toHaveBeenCalled();
    expect(String(fetchSpy.mock.calls[0]![0])).toContain(`cat=${SCIENCE}`);
  });

  it('clearing the box after that remount still removes ?q= (server mode)', async () => {
    setAddress(`${BASE.items}?q=Beaker`);
    render(tableFor('items', 'server', { items: ITEMS, initialQuery: '' }));
    await settle();
    const user = userEvent.setup();
    await user.clear(searchBox());
    await settle();
    expect(searchBox()).toHaveValue('');
    expect(routerMock.replace).toHaveBeenCalledWith(BASE.items, { scroll: false });
  });

  it('clearing the box after that remount still removes ?q= (instant mode)', async () => {
    setAddress(`${BASE.items}?q=Beaker`);
    render(tableFor('items', 'instant', { items: ITEMS, initialQuery: '' }));
    await settle();
    const user = userEvent.setup();
    await user.clear(searchBox());
    await settle();
    expect(window.location.search).toBe('');
    expect(screen.getByText('Stapler')).toBeInTheDocument();
  });

  it.each(['instant', 'server'] as const)(
    'a link that arrives with ?q= and a matching initialQuery still works (%s mode)',
    async (mode) => {
      setAddress(`${BASE.items}?q=Beaker`);
      render(tableFor('items', mode, { items: ITEMS, initialQuery: 'Beaker' }));
      await settle();
      expect(searchBox()).toHaveValue('Beaker');
      expect(routerMock.replace).not.toHaveBeenCalled();
      expect(window.location.search).toBe('?q=Beaker');
    },
  );

  it('a bare list with no search in the address mounts with an empty box and navigates nowhere', async () => {
    setAddress(BASE.items);
    render(tableFor('items', 'server', { items: ITEMS, initialQuery: '' }));
    await settle();
    expect(searchBox()).toHaveValue('');
    expect(routerMock.replace).not.toHaveBeenCalled();
  });
});
