import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// CRATE-SEARCH-RACK. Under All types
// the Items list runs in server mode, and a search there shows
// /api/items/search's hits in place of the page's rows. The page draws ONE
// LINE PER RACK: it expands each record by its holding lines
// (expandPlacementRows over InventoryService.placementBreakdown), so the Rack
// cell reads the rack, the crate on its rack, "No rack" for a site, Staging,
// Unplaced, and a record on several racks forms an "N locations" header. A hit
// came as one row per record and skipped all of that: its Rack cell fell back
// to the stored rack label, and the crate book SP-CRATE-1 read "—" as a hit
// where its row on the page reads "Blue #7 on rack 30-A" . A hit of the list tables now carries its holding lines
// (the same placementBreakdown, one read for every hit) and the Items table
// expands it by the same helper, so it reads exactly as its row on the page.

const { routerMock, urlState } = vi.hoisted(() => ({
  routerMock: { replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() },
  urlState: { params: new URLSearchParams('') },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => routerMock,
  useSearchParams: () => urlState.params,
  usePathname: () => '/dashboard/inventory',
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode } & Record<string, unknown>) => {
    const { prefetch: _p, scroll: _s, replace: _r, ...anchor } = rest;
    return (
      <a
        href={typeof href === 'string' ? href : '#'}
        {...(anchor as React.AnchorHTMLAttributes<HTMLAnchorElement>)}
      >
        {children}
      </a>
    );
  },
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
vi.mock('@/components/ui/image-hover-preview', () => ({
  ImageHoverPreview: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  prewarmPreviewImages: vi.fn(),
}));
vi.mock('@/lib/cycle-counts/use-count-selection', () => ({
  useCountSelection: (selector: (s: { add: () => void }) => unknown) => selector({ add: vi.fn() }),
}));
vi.mock('@/components/inventory/display-group-dialogs', () => ({
  GroupSelectedDialog: () => <div data-testid="group-dialog" />,
  RemoveFromGroupDialog: () => <div data-testid="remove-dialog" />,
  RenameGroupDialog: () => <div data-testid="rename-dialog" />,
}));
vi.mock('@/components/inventory/bulk-actions', () => ({
  BulkActions: (p: { selectedIds?: string[] }) => (
    <div data-testid="bulk-actions" data-selected={p.selectedIds?.length ?? 0} />
  ),
}));

import { expandPlacementRows, type PlacementLine } from '@/lib/placements';

import { InventoryTable } from './inventory-table';

type Props = React.ComponentProps<typeof InventoryTable>;

const LOOKUPS = {
  categories: new Map<string, { name: string; color: string | null }>(),
  locations: new Map<string, { name: string }>(),
  charters: new Map<string, { name: string; code: string | null }>(),
};

/** A row as InventoryService.list() hands it to the list pages: the record
 *  and the placement figures list() derives from its holdings. */
function listRow(id: string, sku: string, name: string, over: Record<string, unknown> = {}) {
  return {
    id,
    sku,
    name,
    barcode: null,
    status: 'active' as const,
    quantity_on_hand: 10,
    reorder_point: 0,
    unit_cost: 2,
    retail_price: 5,
    category_id: null,
    charter_id: null,
    primary_location_id: null,
    warehouse_id: 'wh-1',
    item_type: 'product',
    custom_fields: null as Record<string, unknown> | null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-10-01T00:00:00Z',
    staged_quantity: 0,
    unplaced_quantity: 0,
    placed_quantity: 10,
    placed_racks: [] as string[],
    rackHoldingsCount: 0,
    placed_holdings: [] as Array<{ name: string; quantity: number; kind: string }>,
    elsewhere_quantity: 0,
    ...over,
  };
}
type ListRow = ReturnType<typeof listRow>;

const line = (
  locationId: string,
  label: string,
  kind: string,
  quantity: number,
): PlacementLine => ({
  locationId,
  label,
  kind,
  quantity,
});

/** One record per placement the Items page shows, with its holding lines. */
const CASES: Array<{ row: ListRow; lines: PlacementLine[] }> = [
  {
    // A rack.
    row: listRow('r-rack', 'SP-RACK-5', 'Rack Sample Five', {
      quantity_on_hand: 27,
      placed_quantity: 27,
      placed_racks: ['30-C'],
      rackHoldingsCount: 1,
      placed_holdings: [{ name: '30-C', quantity: 27, kind: 'rack' }],
    }),
    lines: [line('loc-30c', '30-C', 'rack', 27)],
  },
  {
    // A crate on a rack: the walk's book. A book keeps its rack in the
    // book_rack_* keys, which the Items layout's stored-label fallback never
    // reads, so the old hit read "—".
    row: listRow('r-crate', 'SP-CRATE-1', 'Sample Workbook', {
      item_type: 'book',
      custom_fields: { book_rack_number: '30', book_rack_letter: 'A' },
      placed_racks: ['Blue #7 on rack 30-A'],
      rackHoldingsCount: 1,
      placed_holdings: [{ name: 'Blue #7 on rack 30-A', quantity: 10, kind: 'crate' }],
    }),
    lines: [line('loc-blue-7', 'Blue #7 on rack 30-A', 'crate', 10)],
  },
  {
    // The warehouse's own site: placed stock, but not on a rack.
    row: listRow('r-site', 'SP-SITE', 'Site Polo', { quantity_on_hand: 5, placed_quantity: 5 }),
    lines: [line('loc-main', 'Main Building', 'site', 5)],
  },
  {
    // Staging.
    row: listRow('r-staging', 'SP-STG', 'Staged Lanyard', {
      quantity_on_hand: 3,
      staged_quantity: 3,
      placed_quantity: 0,
    }),
    lines: [line('loc-staging', 'Staging', 'staging', 3)],
  },
  {
    // Unplaced.
    row: listRow('r-unplaced', 'SP-UNP', 'Unplaced Mug', {
      quantity_on_hand: 2,
      unplaced_quantity: 2,
      placed_quantity: 0,
    }),
    lines: [line('loc-unplaced', 'Unplaced', 'unplaced', 2)],
  },
  {
    // Several holdings: a header over one line per rack.
    row: listRow('r-several', 'SP-RACK-4', 'Rack Sample Four', {
      quantity_on_hand: 46,
      placed_quantity: 46,
      placed_racks: ['30-B', '30-C'],
      rackHoldingsCount: 2,
      placed_holdings: [
        { name: '30-B', quantity: 20, kind: 'rack' },
        { name: '30-C', quantity: 26, kind: 'rack' },
      ],
    }),
    lines: [line('loc-30b', '30-B', 'rack', 20), line('loc-30c', '30-C', 'rack', 26)],
  },
  {
    // A staff member's record with stock in a warehouse they cannot see
    // (0371): its one visible rack, and the stock elsewhere counted.
    row: listRow('r-elsewhere', 'SP-ELS', 'Split Hoodie', {
      placed_quantity: 10,
      placed_racks: ['30-D'],
      rackHoldingsCount: 1,
      placed_holdings: [{ name: '30-D', quantity: 4, kind: 'rack' }],
      elsewhere_quantity: 6,
    }),
    lines: [line('loc-30d', '30-D', 'rack', 4)],
  },
  {
    // No holding at all, with a stale stored rack label the page never prints.
    row: listRow('r-none', 'SP-NONE', 'Retired Banner', {
      quantity_on_hand: 0,
      placed_quantity: 0,
      custom_fields: { rack_number: '29', rack_row: 'Z' },
    }),
    lines: [],
  },
];

/** The Items page's own rows: list() rows with their images and display
 *  groups, expanded one line per rack (inventory/page.tsx). */
function pageRows(cases = CASES) {
  return expandPlacementRows(
    cases.map((c) => ({
      ...c.row,
      image_url: null,
      image_thumb_url: null,
      image_lqip: null,
      display_group_id: null,
      display_group_name: null,
      display_group_version: null,
    })),
    new Map(cases.map((c) => [c.row.id, c.lines])),
  );
}

/** A hit exactly as /api/items/search answers the list tables (?groups=1):
 *  the route's row shape, list()'s placement figures and the holding lines. */
function routeHit({ row, lines }: { row: ListRow; lines: PlacementLine[] }) {
  return {
    id: row.id,
    sku: row.sku,
    barcode: row.barcode,
    name: row.name,
    quantity_on_hand: row.quantity_on_hand,
    reorder_point: row.reorder_point,
    unit_cost: row.unit_cost,
    retail_price: row.retail_price,
    status: row.status,
    awaiting_first_receipt: false,
    category_id: row.category_id,
    primary_location_id: row.primary_location_id,
    warehouse_id: row.warehouse_id,
    item_type: row.item_type,
    custom_fields: row.custom_fields,
    placed_holdings: row.placed_holdings,
    updated_at: row.updated_at,
    image_url: null,
    display_group_id: null,
    display_group_name: null,
    display_group_version: null,
    staged_quantity: row.staged_quantity,
    unplaced_quantity: row.unplaced_quantity,
    placed_quantity: row.placed_quantity,
    placed_racks: row.placed_racks,
    rackHoldingsCount: row.rackHoldingsCount,
    elsewhere_quantity: row.elsewhere_quantity,
    placement_lines: lines,
  };
}

/** A record on the page that matches none of the searches below. */
const UNRELATED = expandPlacementRows(
  [{ ...listRow('r-other', 'SP-OTHER', 'Stapler'), image_url: null }],
  new Map([['r-other', [line('loc-1a', '1-A', 'rack', 10)]]]),
);

const bodyRows = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('tbody tr')) as HTMLTableRowElement[];

/** The Rack column's cell of a body row, found by the header's own label. */
function rackCell(container: HTMLElement, tr: HTMLTableRowElement): HTMLTableCellElement {
  const labels = Array.from(container.querySelectorAll('thead th')).map((th) =>
    (th.textContent ?? '').trim(),
  );
  const at = labels.indexOf('Rack');
  expect(at).toBeGreaterThan(0);
  return tr.children[at] as HTMLTableCellElement;
}

/** Every body row: what it is (record, header or member), its key, and what
 *  its Rack cell reads. */
function rackReadings(container: HTMLElement) {
  return bodyRows(container).map((tr) => ({
    kind: tr.dataset.rowKind ?? '',
    key: tr.dataset.rowKey ?? tr.dataset.groupKey ?? '',
    rack: (rackCell(container, tr).textContent ?? '').trim(),
  }));
}

/** Opens every header by its chevron. */
async function expandAll(user: ReturnType<typeof userEvent.setup>) {
  for (;;) {
    const next = screen.queryAllByRole('button', { name: /^Expand / });
    if (next.length === 0) return;
    await user.click(next[0]!);
  }
}

function renderList(items: unknown[], over: Partial<Props> = {}) {
  return render(
    <InventoryTable
      items={items as Props['items']}
      lookups={LOOKUPS}
      total={500}
      initialQuery=""
      pageSize={30}
      rowLinkPrefix="/dashboard/inventory"
      basePath="/dashboard/inventory"
      {...over}
    />,
  );
}

/** Types a search and waits until the hits are the rows on screen. */
async function searchFor(
  user: ReturnType<typeof userEvent.setup>,
  words: string,
  firstHitName: string,
) {
  await user.type(screen.getByRole('textbox', { name: 'Search items' }), words);
  await screen.findAllByRole('link', { name: firstHitName });
  await vi.waitFor(() => expect(screen.queryByText(/searching…/)).not.toBeInTheDocument());
}

beforeEach(() => {
  vi.clearAllMocks();
  // Items under All types: server mode (no instant dataset), like the walk.
  urlState.params = new URLSearchParams('type=all');
  window.history.replaceState(null, '', '/dashboard/inventory?type=all');
  window.localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('CRATE-SEARCH-RACK: a search hit on Items reads as its row on the page', () => {
  it('for every placement the page shows: a rack, a crate on a rack, a site, Staging, Unplaced, several holdings, stock elsewhere, none', async () => {
    const user = userEvent.setup();

    // The page: the records' own rows, every header opened.
    const page = renderList(pageRows());
    await expandAll(user);
    const onPage = rackReadings(page.container);
    page.unmount();

    // The search: another page on screen, the same records as hits.
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ items: CASES.map(routeHit), total: CASES.length }),
    }));
    vi.stubGlobal('fetch', fetchMock);
    const search = renderList(UNRELATED);
    await searchFor(user, 'sample', 'Rack Sample Five');
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain('/api/items/search');
    await expandAll(user);
    const asHits = rackReadings(search.container);

    // Row for row, header for header, word for word.
    expect(asHits).toEqual(onPage);

    // And what those words are.
    const read = (key: string) => asHits.find((r) => r.key === key);
    expect(read('r-rack:loc-30c')).toEqual({ kind: 'record', key: 'r-rack:loc-30c', rack: '30-C' });
    expect(read('r-crate:loc-blue-7')?.rack).toBe('Blue #7 on rack 30-A');
    expect(read('r-site:loc-main')?.rack).toBe('No rack');
    expect(read('r-staging:loc-staging')?.rack).toBe('Staging');
    expect(read('r-unplaced:loc-unplaced')?.rack).toBe('Unplaced');
    expect(read('sku-group:SP-RACK-4')).toEqual({
      kind: 'header',
      key: 'sku-group:SP-RACK-4',
      rack: '2 locations',
    });
    expect(read('r-several:loc-30b')).toEqual({
      kind: 'member',
      key: 'r-several:loc-30b',
      rack: '30-B',
    });
    expect(read('r-several:loc-30c')?.rack).toBe('30-C');
    expect(read('sku-group:SP-ELS')?.rack).toBe('30-D+6 in other warehouses');
    expect(read('r-elsewhere:elsewhere')?.rack).toBe('In other warehouses');
    // Never the stale stored label "29-Z".
    expect(read('r-none')).toEqual({ kind: 'record', key: 'r-none', rack: '—' });
  });

  it('in the Grid too: the crate book card keeps "Blue #7 on rack 30-A" as a hit', async () => {
    const user = userEvent.setup();
    const crate = CASES.filter((c) => c.row.id === 'r-crate');
    const rackFact = (container: HTMLElement) => {
      const card = container.querySelector<HTMLElement>(
        '[data-card-kind="record"][data-row-key="r-crate:loc-blue-7"]',
      );
      expect(card).not.toBeNull();
      const term = within(card!).getByText('Rack', { selector: 'dt' });
      return (term.nextElementSibling?.textContent ?? '').trim();
    };

    const page = renderList(pageRows(crate), { initialView: 'grid' });
    expect(rackFact(page.container)).toBe('Blue #7 on rack 30-A');
    page.unmount();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ items: crate.map(routeHit), total: 1 }),
      })),
    );
    const search = renderList(UNRELATED, { initialView: 'grid' });
    await searchFor(user, 'SP-CRATE-1', 'Sample Workbook');
    expect(rackFact(search.container)).toBe('Blue #7 on rack 30-A');
  });

  it('Books and the Rentals items list keep one row per record, as their pages do', async () => {
    const user = userEvent.setup();
    const several = CASES.filter((c) => c.row.id === 'r-several');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ items: several.map(routeHit), total: 1 }),
      })),
    );

    for (const over of [
      { showBookFields: true, basePath: '/dashboard/books', rowLinkPrefix: '/dashboard/books' },
      {
        rentalsOnly: true,
        basePath: '/dashboard/rentals/items',
        rowLinkPrefix: '/dashboard/rentals/items',
      },
    ] satisfies Array<Partial<Props>>) {
      const view = renderList(
        [{ ...listRow('r-other', 'SP-OTHER', 'Stapler'), image_url: null }],
        over,
      );
      await searchFor(user, 'sample', 'Rack Sample Four');
      expect(bodyRows(view.container).map((tr) => [tr.dataset.rowKind, tr.dataset.rowKey])).toEqual(
        [['record', 'r-several']],
      );
      view.unmount();
    }
  });

  it('a hit that came without holding lines stays as it came', async () => {
    const user = userEvent.setup();
    const { placement_lines: _lines, ...bare } = routeHit(CASES[0]!);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: async () => ({ items: [bare], total: 1 }) })),
    );
    const view = renderList(UNRELATED);
    await searchFor(user, 'sample', 'Rack Sample Five');
    expect(rackReadings(view.container)).toEqual([{ kind: 'record', key: 'r-rack', rack: '30-C' }]);
  });

  it('says so above the hits when the stock in other warehouses could not be read, and only then', async () => {
    const user = userEvent.setup();
    for (const [flag, shown] of [
      [true, true],
      [false, false],
    ] as const) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({
          ok: true,
          json: async () => ({
            items: [routeHit(CASES[0]!)],
            total: 1,
            elsewhereUnavailable: flag,
          }),
        })),
      );
      const view = renderList(UNRELATED);
      await searchFor(user, 'sample', 'Rack Sample Five');
      expect(view.container.querySelector('[role="status"]') !== null).toBe(shown);
      view.unmount();
    }
  });
  it('counts items, not rack lines: six hits, one on three racks, read 6 and select all picks 6', async () => {
    const user = userEvent.setup();
    const threeRacks: (typeof CASES)[number] = {
      row: listRow('r-three', 'SP-RACK-3', 'Rack Sample Three', {
        quantity_on_hand: 30,
        placed_quantity: 30,
        placed_racks: ['40-A', '40-B', '40-C'],
        rackHoldingsCount: 3,
        placed_holdings: [
          { name: '40-A', quantity: 5, kind: 'rack' },
          { name: '40-B', quantity: 10, kind: 'rack' },
          { name: '40-C', quantity: 15, kind: 'rack' },
        ],
      }),
      lines: [
        line('loc-40a', '40-A', 'rack', 5),
        line('loc-40b', '40-B', 'rack', 10),
        line('loc-40c', '40-C', 'rack', 15),
      ],
    };
    const six = [...CASES.slice(0, 5), threeRacks];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ items: six.map(routeHit), total: six.length }),
      })),
    );
    const view = renderList(UNRELATED);
    await searchFor(user, 'sample', 'Rack Sample Five');
    await expandAll(user);

    // More lines than items on screen (the three-rack record is three lines).
    expect(bodyRows(view.container).length).toBeGreaterThan(6);
    expect(screen.getByText(/Showing 6 matching/)).toBeInTheDocument();

    // The three-rack record's header totals its lines once: 5 + 10 + 15.
    const header = view.container.querySelector('[data-group-key="sku-group:SP-RACK-3"]');
    expect(header?.textContent ?? '').toContain('30');
    expect(header?.textContent ?? '').not.toContain('90');

    await user.click(screen.getByRole('checkbox', { name: 'Select all rows on this page' }));
    expect(screen.getByTestId('bulk-actions').dataset.selected).toBe('6');
  });
});
