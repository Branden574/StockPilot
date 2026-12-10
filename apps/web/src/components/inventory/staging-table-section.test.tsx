import { cleanup, render, screen } from '@testing-library/react';
import type * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  parseStagingItemFilter,
  STAGING_FILTER_ELSEWHERE_NOTE,
  STAGING_FILTER_UNPLACED_NOTE,
  type StagingFilterParse,
} from '@stockpilot/core';

// The Staging page's data path (F2-3): ?item / ?order -> the worklist read for
// those items (the cookie ignored), the order's number read BESIDE it, and the
// chip. Services are mocked; what each is asked is the assertion.

const calls = vi.hoisted(() => ({
  worklist: [] as unknown[],
  orderLink: [] as string[],
  cookieReads: 0,
  order: { state: 'ok', id: '', orderNumber: 'SO-000123' } as Record<string, unknown>,
  rows: [{ itemId: 'x', warehouseId: 'wh-home' }] as unknown[],
  tableProps: null as Record<string, unknown> | null,
  orderFactoryFails: false,
  placedCalls: [] as string[][],
  placed: [] as Array<{ itemId: string; locationId: string; quantity: number }>,
  locations: [] as unknown[],
  orgRowError: null as unknown,
}));

// The org's zone for the rows' movement history (L7).
vi.mock('@/lib/dashboard/request-cache', () => ({
  getOrgRowForRequest: async () => {
    if (calls.orgRowError) throw calls.orgRowError;
    return { timezone: 'UTC' };
  },
}));

vi.mock('@/server/services/inventory', () => ({
  InventoryService: {
    forCurrentUser: async () => ({
      stagedWorklist: async (opts: unknown) => {
        calls.worklist.push(opts);
        return calls.rows;
      },
      placedHoldingsForItems: async (ids: string[]) => {
        calls.placedCalls.push(ids);
        return calls.placed;
      },
    }),
  },
}));
vi.mock('@/server/services/locations', () => ({
  LocationsService: { forCurrentUser: async () => ({ list: async () => calls.locations }) },
}));
vi.mock('@/server/services/warehouses', () => ({
  WarehousesService: { forCurrentUser: async () => ({ listNames: async () => [] }) },
}));
vi.mock('@/server/services/order-requests', () => ({
  OrderRequestsService: {
    forCurrentUser: async () => {
      if (calls.orderFactoryFails) throw new Error('no context');
      return {
        orderLinkLabel: async (id: string) => {
          calls.orderLink.push(id);
          return calls.order;
        },
      };
    },
  },
}));
vi.mock('@/lib/warehouse-filter', () => ({
  getActiveWarehouseFilter: async () => {
    calls.cookieReads += 1;
    return 'wh-cookie';
  },
}));
vi.mock('@/components/inventory/staging-table', () => ({
  StagingTable: (props: Record<string, unknown>) => {
    calls.tableProps = props;
    return <div data-testid="staging-table" />;
  },
}));

// next/link as a recorder: what each link was asked to PREFETCH is the
// assertion (perf finding 11b). IntentLink warms on intent through
// next/navigation.
const linkProps = vi.hoisted(() => [] as { href: string; prefetch: unknown }[]);
vi.mock('next/link', () => ({
  default: ({
    href,
    prefetch,
    children,
    ...rest
  }: { href: string; prefetch?: unknown; children?: React.ReactNode } & Record<string, unknown>) => {
    linkProps.push({ href: String(href), prefetch });
    return (
      <a href={String(href)} {...rest}>
        {children}
      </a>
    );
  },
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard/inventory/staging',
  useRouter: () => ({ prefetch: vi.fn(), push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));

import { StagingTableSection } from './staging-table-section';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const ORDER = '0f0f0f0f-0000-4000-8000-000000000001';

async function renderSection(filter: StagingFilterParse, itemType?: 'book' | 'non-book') {
  render(
    await StagingTableSection({
      itemType,
      filter,
      canPlace: true,
      canMintDestination: true,
      organizationId: 'org-1',
    }),
  );
}

beforeEach(() => {
  calls.worklist = [];
  calls.orderLink = [];
  calls.cookieReads = 0;
  calls.order = { state: 'ok', id: ORDER, orderNumber: 'SO-000123', warehouseId: 'wh-home' };
  calls.rows = [{ itemId: 'x', warehouseId: 'wh-home' }];
  calls.tableProps = null;
  calls.orderFactoryFails = false;
  calls.placedCalls = [];
  calls.placed = [];
  calls.locations = [];
  calls.orgRowError = null;
});

describe('Staging page data path: ?item and ?order (F2-3)', () => {
  it('seeds the worklist from ?item, ignores the warehouse cookie, and shows the chip', async () => {
    await renderSection(parseStagingItemFilter({ item: [A, B], order: ORDER }));
    expect(calls.worklist).toEqual([{ itemType: undefined, itemIds: [A, B] }]);
    expect(calls.cookieReads).toBe(0);
    expect(calls.orderLink).toEqual([ORDER]);
    expect(screen.getByTestId('staging-item-filter-headline')).toHaveTextContent('Showing items from SO-000123');
    expect(screen.getByTestId('staging-item-filter-show-all')).toHaveAttribute('href', '/dashboard/inventory/staging');
    expect(screen.getByTestId('staging-item-filter-back')).toHaveAttribute('href', `/dashboard/orders/${ORDER}`);
    expect(screen.getByTestId('staging-item-filter-back')).toHaveTextContent('Back to the order');
    expect(screen.getByTestId('staging-item-filter-note')).toHaveTextContent(STAGING_FILTER_UNPLACED_NOTE);
    expect(screen.getByTestId('staging-item-filter')).toHaveTextContent(
      /Showing items from SO-000123\s*·\s*Show all\s*·\s*Back to the order/,
    );
  });

  // Perf finding 11b: default <Link>s here prefetched the order page and the
  // whole Staging list on every filtered view; they warm on intent instead.
  it('"Show all" and "Back to the order" never prefetch on sight', async () => {
    linkProps.length = 0;
    await renderSection(parseStagingItemFilter({ item: [A, B], order: ORDER }));
    expect(linkProps).toEqual([
      { href: '/dashboard/inventory/staging', prefetch: false },
      { href: `/dashboard/orders/${ORDER}`, prefetch: false },
    ]);
  });

  it("reads the order page's link, one comma list (?item=a,b), the same as a repeated ?item", async () => {
    await renderSection(parseStagingItemFilter({ item: `${A},${B}`, order: ORDER }));
    expect(calls.worklist).toEqual([{ itemType: undefined, itemIds: [A, B] }]);
  });

  it('without ?item: the whole worklist in the active warehouse, as before, no chip, no order read', async () => {
    await renderSection(parseStagingItemFilter({ order: ORDER }), 'book');
    expect(calls.worklist).toEqual([{ itemType: 'book', warehouseId: 'wh-cookie' }]);
    expect(calls.cookieReads).toBe(1);
    expect(calls.orderLink).toEqual([]);
    expect(screen.queryByTestId('staging-item-filter')).toBeNull();
    expect(calls.tableProps).toMatchObject({ activeItemType: 'book', canPlace: true });
  });

  it('keeps the type tab in "Show all"', async () => {
    await renderSection(parseStagingItemFilter({ item: A }), 'non-book');
    expect(screen.getByTestId('staging-item-filter-show-all')).toHaveAttribute(
      'href',
      '/dashboard/inventory/staging?type=non-book',
    );
    // No order named: no link back, and the headline counts the items.
    expect(screen.queryByTestId('staging-item-filter-back')).toBeNull();
    expect(screen.getByTestId('staging-item-filter-headline')).toHaveTextContent('Showing only 1 item');
  });

  it('an order that is not there has no link back; a failed read keeps it without a number', async () => {
    calls.order = { state: 'not_found' };
    await renderSection(parseStagingItemFilter({ item: A, order: ORDER }));
    expect(screen.queryByTestId('staging-item-filter-back')).toBeNull();
    expect(screen.getByTestId('staging-item-filter-headline')).toHaveTextContent('Showing only 1 item');
  });

  it('a failed order read (even the service failing to start) never fails the page', async () => {
    calls.orderFactoryFails = true;
    await renderSection(parseStagingItemFilter({ item: A, order: ORDER }));
    expect(screen.getByTestId('staging-item-filter-headline')).toHaveTextContent('Showing items from an order');
    expect(screen.getByTestId('staging-item-filter-back')).toHaveAttribute('href', `/dashboard/orders/${ORDER}`);
    expect(screen.getByTestId('staging-table')).toBeInTheDocument();
  });

  it('an unusable ?item shows every item and says why (never a silently different list)', async () => {
    await renderSection(parseStagingItemFilter({ item: 'nope', order: ORDER }));
    expect(calls.worklist).toEqual([{ itemType: undefined, warehouseId: 'wh-cookie' }]);
    expect(calls.orderLink).toEqual([]);
    expect(screen.getByTestId('staging-item-filter-invalid')).toHaveTextContent(
      "This link's item list couldn't be read, so every item is shown.",
    );
    expect(screen.queryByTestId('staging-item-filter')).toBeNull();
  });

  it('a filtered list with nothing in it says what is listed, not what is in stock, ONCE (the table keeps its own empty state to itself)', async () => {
    calls.rows = [];
    await renderSection(parseStagingItemFilter({ item: A, order: ORDER }));
    expect(screen.getByTestId('staging-item-filter-empty')).toHaveTextContent(
      'No Staging or Unplaced stock is listed for these items.',
    );
    expect(calls.tableProps).toMatchObject({ rows: [], hideEmptyState: true });
  });

  it('unfiltered, an empty worklist keeps the table\'s own empty state', async () => {
    calls.rows = [];
    await renderSection(parseStagingItemFilter({}));
    expect(calls.tableProps).toMatchObject({ rows: [], hideEmptyState: false });
  });

  // Readiness counts Staging at the order's warehouse and at locations with no
  // warehouse (0377); another warehouse's Staging never unblocks its pick.
  it("lists only the order's warehouse and warehouse-less locations, and says other warehouses were left out", async () => {
    calls.rows = [
      { itemId: A, warehouseId: 'wh-home', sourceKind: 'staging' },
      { itemId: A, warehouseId: 'wh-other', sourceKind: 'staging' },
      { itemId: B, warehouseId: null, sourceKind: 'staging' },
    ];
    await renderSection(parseStagingItemFilter({ item: [A, B], order: ORDER }));
    expect((calls.tableProps!.rows as { warehouseId: string | null }[]).map((r) => r.warehouseId)).toEqual([
      'wh-home',
      null,
    ]);
    expect(screen.getByTestId('staging-item-filter-elsewhere')).toHaveTextContent(STAGING_FILTER_ELSEWHERE_NOTE);
  });

  it('nothing left out: no note; every row elsewhere: the empty sentence and the note, one empty message', async () => {
    await renderSection(parseStagingItemFilter({ item: A, order: ORDER }));
    expect(screen.queryByTestId('staging-item-filter-elsewhere')).toBeNull();
    cleanup();
    calls.rows = [{ itemId: A, warehouseId: 'wh-other', sourceKind: 'staging' }];
    await renderSection(parseStagingItemFilter({ item: A, order: ORDER }));
    expect(calls.tableProps).toMatchObject({ rows: [], hideEmptyState: true });
    expect(screen.getByTestId('staging-item-filter-empty')).toBeInTheDocument();
    expect(screen.getByTestId('staging-item-filter-elsewhere')).toBeInTheDocument();
  });

  it("the order's warehouse unknown (its read failed, or no order named): nothing is narrowed", async () => {
    calls.rows = [
      { itemId: A, warehouseId: 'wh-home', sourceKind: 'staging' },
      { itemId: A, warehouseId: 'wh-other', sourceKind: 'staging' },
    ];
    calls.order = { state: 'failed' };
    await renderSection(parseStagingItemFilter({ item: A, order: ORDER }));
    expect(calls.tableProps!.rows).toHaveLength(2);
    expect(screen.queryByTestId('staging-item-filter-elsewhere')).toBeNull();
    cleanup();
    await renderSection(parseStagingItemFilter({ item: A }));
    expect(calls.tableProps!.rows).toHaveLength(2);
  });
});

// The put-away dialog's rack-to-crate switch needs where each item is already
// placed: ONE batched read for the whole list, and only holdings in places the
// member is offered (crates and racks; N101 sends racks too so a rack tile can
// say "9 here").
describe('Staging page: placed holdings for the put-away dialog', () => {
  const CRATE = { id: 'c-1', name: 'Blue #42', kind: 'crate', warehouse_id: 'wh-home', rack_number: '22', rack_row: 'B', crate_color: 'blue', crate_number: '42' };
  const RACK = { id: 'r-1', name: '22-B', kind: 'rack', warehouse_id: 'wh-home', rack_number: '22', rack_row: 'B' };

  it('reads once for every item of the unfiltered list, and passes only holdings in offered places (crates and racks)', async () => {
    calls.rows = [
      { itemId: 'i-1', warehouseId: 'wh-home' },
      { itemId: 'i-1', warehouseId: 'wh-home' },
      { itemId: 'i-2', warehouseId: 'wh-home' },
    ];
    calls.locations = [CRATE, RACK];
    calls.placed = [
      { itemId: 'i-1', locationId: 'c-1', quantity: 5 },
      { itemId: 'i-1', locationId: 'r-1', quantity: 9 },
      { itemId: 'i-2', locationId: 'hidden-crate', quantity: 3 },
    ];
    await renderSection({ state: 'none' } as StagingFilterParse);
    expect(calls.placedCalls).toHaveLength(1);
    expect(calls.placedCalls[0]).toEqual(['i-1', 'i-2']);
    expect(calls.tableProps!.placedHoldingsByItem).toEqual({
      'i-1': [
        { locationId: 'c-1', quantity: 5 },
        { locationId: 'r-1', quantity: 9 },
      ],
    });
  });

  it('with an order filter the read uses the filter ids, still once', async () => {
    calls.locations = [CRATE];
    calls.placed = [{ itemId: A, locationId: 'c-1', quantity: 2 }];
    calls.rows = [{ itemId: A, warehouseId: 'wh-home' }];
    await renderSection(parseStagingItemFilter({ item: [A, B], order: ORDER }));
    expect(calls.placedCalls).toEqual([[A, B]]);
    expect(calls.tableProps!.placedHoldingsByItem).toEqual({
      [A]: [{ locationId: 'c-1', quantity: 2 }],
    });
  });
});

// The zone read's catch answers the default zone for a read that FAILED. A
// redirect or a not-found thrown inside it is Next's own signal, not a
// failure: it goes on to the framework (as the item page's zone read does),
// and is never reported as a failed zone read.
describe('Staging page: the organization zone read', () => {
  it("passes Next's redirect signal on instead of answering the default zone", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    calls.orgRowError = Object.assign(new Error('NEXT_REDIRECT'), {
      digest: 'NEXT_REDIRECT;replace;/login;307;',
    });
    await expect(renderSection({ state: 'none' } as StagingFilterParse)).rejects.toThrow(
      'NEXT_REDIRECT',
    );
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('a read that failed still shows the page', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    calls.orgRowError = new Error('read failed');
    await renderSection({ state: 'none' } as StagingFilterParse);
    expect(calls.worklist).toHaveLength(1);
    warn.mockRestore();
  });
});

// L121: a cancelled pick restocks to Staging, and a warehouse whose stock sits
// on its Site (no racks) could not put it back from any screen. Place now
// offers the warehouse's Site(s). A Site is kind NULL with a site-ish type (core
// isSiteLocation); a NULL-kind row typed shelf/bin is a legacy placement and the
// system buckets are never destinations.
describe('Staging Place destinations: the warehouse Site (L121)', () => {
  const loc = (over: Record<string, unknown>) => ({
    warehouse_id: 'wh-home',
    rack_number: null,
    rack_row: null,
    crate_color: null,
    crate_number: null,
    ...over,
  });

  it("offers the warehouse's racks and crates first, then its Sites; never Staging, Unplaced or a legacy shelf", async () => {
    // Sites come LAST (slice 3 review, F3): the owner's 2026-09-24 direction is
    // that stock with no rack lands in Unplaced and ACE's Warehouse A Site stays a
    // label, so the Site must not be the first of 87 put-away options.
    calls.locations = [
      loc({ id: 'r-1a', name: '1-A', kind: 'rack', type: 'shelf', rack_number: '1', rack_row: 'A' }),
      loc({ id: 'site-mdc', name: 'Main Distribution Center', kind: null, type: 'warehouse' }),
      loc({ id: 'c-blue4', name: 'Blue #4', kind: 'crate', type: 'bin', crate_color: 'blue', crate_number: '4' }),
      loc({ id: 'site-room', name: 'Back Room', kind: null, type: 'room' }),
      loc({ id: 'stg', name: 'Staging', kind: 'staging', type: 'warehouse' }),
      loc({ id: 'unp', name: 'Unplaced', kind: 'unplaced', type: 'warehouse' }),
      loc({ id: 'shelf-old', name: 'Shelf 3', kind: null, type: 'shelf', warehouse_id: null }),
      loc({ id: 'site-annex', name: 'Annex', kind: null, type: 'warehouse', warehouse_id: 'wh-other' }),
    ];
    await renderSection(parseStagingItemFilter({}));
    const map = calls.tableProps!.destinationsMap as Record<string, Array<Record<string, unknown>>>;
    expect(map['wh-home']!.map((d) => d.id)).toEqual(['r-1a', 'c-blue4', 'site-mdc', 'site-room']);
    expect(map['wh-other']!.map((d) => d.id)).toEqual(['site-annex']);
    // The legacy shelf has no warehouse and is no Site: nothing is offered for it.
    expect(map['__none__']).toBeUndefined();
    // The row's own type travels, so the dialogs can say "(site)".
    expect(map['wh-home']![2]).toMatchObject({ id: 'site-mdc', name: 'Main Distribution Center', kind: '', type: 'warehouse' });
    expect(map['wh-home']![0]).toMatchObject({ id: 'r-1a', kind: 'rack', type: 'shelf', rackNumber: '1', rackRow: 'A' });
  });
});
