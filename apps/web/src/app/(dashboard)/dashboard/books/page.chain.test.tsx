import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { classicMarkup, glassOnlyElements } from '@/test/classic-parity';

/**
 * The Books page's server chain before rows: the two module checks run
 * together, the books gate still answers before any book is read, and the
 * table's reads start in the same Promise.all as the header (the racks RPC),
 * not after it. The service context (whose GoTrue factors read every later
 * read waits on) starts beside the gate, not after it: it reads no book. Same reasoning as the Items page (inventory/page.chain.test):
 * calls to Supabase stall 1-8 s on 3-5% of weekday calls (logs, 2026-09-22),
 * and a stall anywhere in a serial chain stalls the page.
 */

const events: string[] = [];

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = async () => {
  for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 0));
};

const h = vi.hoisted(() => ({
  role: 'manager' as string,
  booksEnabled: true,
  booksGate: null as null | Promise<void>,
  racksGate: null as null | Promise<string[]>,
  datasetGate: null as null | Promise<void>,
  savedViewsError: null as null | Error,
  /** Extra fields on the live list's answer (0371: elsewhere figures). */
  liveExtra: null as null | Record<string, unknown>,
  /** listPlanRows' answer (null: the view is over the cap, fixed pages). */
  planRows: null as null | { rows: unknown[]; total: number; valueOnHand: number },
  /** The request's cookies (the Table / Grid choice, redesign P3.2). */
  cookies: {} as Record<string, string>,
  /** The warehouse filter (the switcher's cookie), null for all warehouses. */
  filter: null as string | null,
  /** forcedWarehouseForPage's answer (B96). */
  pageWarehouse: { blocked: false, forced: null } as
    | { blocked: false; forced: string | null }
    | { blocked: true; reason: 'none' | 'unreadable'; message: string },
}));

const m = vi.hoisted(() => ({
  checkModuleAccess: vi.fn(),
  requireOrgContext: vi.fn(),
  withContext: vi.fn(),
  listDistinctRacks: vi.fn(),
  savedViewsList: vi.fn(),
  loadInventoryList: vi.fn(),
  loadInventoryDataset: vi.fn(),
  loadInventoryLookups: vi.fn(),
  loadInventoryTrendBuckets: vi.fn(),
  resolveInventoryListImages: vi.fn(),
  inventoryList: vi.fn(),
  listPlanRows: vi.fn(),
  forOrgAsMember: vi.fn(),
  byItemIds: vi.fn(),
  tableProps: vi.fn(),
  notEnabledProps: vi.fn(),
  toggleProps: vi.fn(),
  emptyStateProps: vi.fn(),
  getWarehousesForRequest: vi.fn(),
  charterLabels: vi.fn(),
}));

const keysetH = vi.hoisted(() => ({ try: (..._a: unknown[]): unknown => null }));

vi.mock('@/server/services/lib/keyset-page', async () => {
  const actual = await vi.importActual<typeof import('@/server/services/lib/keyset-page')>(
    '@/server/services/lib/keyset-page',
  );
  return { ...actual, tryKeysetFirstPage: (...a: unknown[]) => keysetH.try(...a) };
});

vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href }, children),
  };
});
vi.mock('@/lib/modules/module-gate', () => ({ checkModuleAccess: m.checkModuleAccess }));
vi.mock('@/components/dashboard/module-not-enabled', () => ({
  ModuleNotEnabled: (props: Record<string, unknown>) => {
    m.notEnabledProps(props);
    return null;
  },
}));
vi.mock('@/components/books/backfill-covers-button', () => ({ BackfillCoversButton: () => null }));
vi.mock('@/components/inventory/refresh-book-prices-button', () => ({
  RefreshBookPricesButton: () => null,
}));
vi.mock('@/components/ui/archive-view-toggle', () => ({
  ArchiveViewToggle: (props: Record<string, unknown>) => {
    m.toggleProps(props);
    return null;
  },
}));
vi.mock('@/components/inventory/rack-filter-dropdown', () => ({ RackFilterDropdown: () => null }));
vi.mock('@/components/ui/button', () => ({
  Button: ({ children }: { children: unknown }) => children,
}));
vi.mock('@/components/ui/empty-state', () => ({
  EmptyState: (props: Record<string, unknown>) => {
    m.emptyStateProps(props);
    return null;
  },
}));
vi.mock('@/components/perf/perf-useful', () => ({
  PerfUseful: ({ children }: { children: unknown }) => children,
}));
vi.mock('@/components/inventory/clear-warehouse-filter-button', () => ({
  ClearWarehouseFilterButton: () => null,
}));
vi.mock('@/components/books/books-inventory-table', () => ({
  BooksInventoryTable: (props: Record<string, unknown>) => {
    m.tableProps(props);
    return null;
  },
}));

vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock('@/lib/auth/session', () => ({ requireOrgContext: m.requireOrgContext }));
vi.mock('@/lib/auth/page-warehouse', () => ({
  forcedWarehouseForPage: vi.fn(async () => h.pageWarehouse),
}));
// The request's cookies: the Books list reads its Table / Grid choice there.
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      h.cookies[name] === undefined ? undefined : { name, value: h.cookies[name] },
    getAll: () => Object.entries(h.cookies).map(([name, value]) => ({ name, value })),
    set: () => {},
  }),
}));
vi.mock('@/server/services/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/context')>()),
  withContext: m.withContext,
}));
vi.mock('@/lib/nav-labels', () => ({ effectiveNavLabel: vi.fn(async () => 'Books') }));
vi.mock('@/lib/warehouse-filter', () => ({
  getActiveWarehouseFilter: vi.fn(async () => h.filter),
}));
vi.mock('@/lib/dashboard/request-cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/dashboard/request-cache')>()),
  getWarehousesForRequest: m.getWarehousesForRequest,
}));
// The count elsewhere's user-authed client (the warehouse hint's tests set it).
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

vi.mock('@/server/loaders/inventory-list', async () => {
  const core = await import('@stockpilot/core');
  return {
    ALL_WAREHOUSES_KEY: '__all__',
    // Same rule as the real gate (loaders/inventory-list.ts).
    canUseSharedInventoryCaches: (ctx: { role: string }) =>
      core.isManagerOrAbove(ctx.role as never) && core.can(ctx as never, 'items:read'),
    isDefaultInventoryView: (params: Record<string, unknown>) =>
      Object.values(params).every((v) => v === undefined),
    deriveInventoryTrends: () => new Map(),
    loadInventoryList: m.loadInventoryList,
    loadInventoryDataset: m.loadInventoryDataset,
    loadInventoryLookups: m.loadInventoryLookups,
    loadInventoryTrendBuckets: m.loadInventoryTrendBuckets,
    resolveInventoryListImages: m.resolveInventoryListImages,
  };
});

vi.mock('@/server/services/inventory', () => ({
  InventoryService: {
    forCurrentUser: vi.fn(async () => ({
      listDistinctRacks: m.listDistinctRacks,
      list: m.inventoryList,
      listPlanRows: m.listPlanRows,
      countExpected: vi.fn(async () => 0),
    })),
  },
}));
vi.mock('@/server/services/item-images', () => ({
  ItemImagesService: {
    forCurrentUser: vi.fn(async () => ({
      primaryImagesWithThumbsForItems: vi.fn(async () => new Map()),
    })),
  },
}));
vi.mock('@/server/services/movements', () => ({ getItemTrends: vi.fn(async () => new Map()) }));
vi.mock('@/server/services/saved-views', () => ({
  SavedViewsService: { forCurrentUser: vi.fn(async () => ({ list: m.savedViewsList })) },
}));
const lookupSvc = vi.hoisted(() => (method: string) => ({
  forCurrentUser: async () => ({ [method]: async () => [] }),
}));
vi.mock('@/server/services/categories', () => ({ CategoriesService: lookupSvc('list') }));
vi.mock('@/server/services/locations', () => ({ LocationsService: lookupSvc('list') }));
vi.mock('@/server/services/suppliers', () => ({
  SuppliersService: lookupSvc('listForLookups'),
}));
vi.mock('@/server/services/tags', () => ({ TagsService: lookupSvc('list') }));
vi.mock('@/server/services/charters', () => ({
  ChartersService: {
    forCurrentUser: async () => ({ list: async () => [], listLabels: m.charterLabels }),
  },
}));
vi.mock('@/server/services/lib/display-groups', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/lib/display-groups')>()),
  // As the real readers do, the client (a promise) is awaited inside a try.
  readDisplayGroupsForOrgAsMember: async (client: unknown, ...rest: unknown[]) => {
    await Promise.resolve(client).catch(() => {});
    return m.forOrgAsMember(client, ...rest);
  },
  readDisplayGroupsByItemIds: async (client: unknown, ...rest: unknown[]) => {
    await Promise.resolve(client).catch(() => {});
    return m.byItemIds(client, ...rest);
  },
}));

import { effectivePermissions, ELSEWHERE_UNAVAILABLE_NOTE } from '@stockpilot/core';

import { ClearWarehouseFilterButton } from '@/components/inventory/clear-warehouse-filter-button';
import { AccountStatusUnavailableError } from '@/lib/auth/account-status';
import { createClient } from '@/lib/supabase/server';

import BooksPage from './page';

const BOOK = {
  id: 'book-1',
  name: 'Dune',
  sku: 'BK-1',
  status: 'active',
  quantity_on_hand: 3,
  awaiting_first_receipt: false,
};
const LOOKUPS = {
  categories: [],
  locations: [],
  suppliers: [],
  tags: [],
  charters: [],
  unlistedCharters: [],
};

function logged<T>(name: string, fn: () => Promise<T>): Promise<T> {
  events.push(`${name}:start`);
  return fn().then(
    (v) => {
      events.push(`${name}:end`);
      return v;
    },
    (e: unknown) => {
      events.push(`${name}:error`);
      throw e;
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  events.length = 0;
  h.cookies = {};
  h.role = 'manager';
  h.booksEnabled = true;
  h.booksGate = null;
  h.racksGate = null;
  h.datasetGate = null;
  h.savedViewsError = null;
  h.liveExtra = null;
  h.filter = null;
  h.pageWarehouse = { blocked: false, forced: null };
  m.getWarehousesForRequest.mockImplementation(() =>
    logged('warehouses', async () => [
      { id: 'wh-1', name: 'North' },
      { id: 'wh-2', name: 'South' },
    ]),
  );

  m.checkModuleAccess.mockImplementation((id: string) =>
    logged(`module:${id}`, async () => {
      if (id === 'books' && h.booksGate) await h.booksGate;
      return { enabled: id === 'books' ? h.booksEnabled : true, canManage: true };
    }),
  );
  m.requireOrgContext.mockImplementation(() =>
    logged('ctx', async () => ({ organizationId: 'org-1', userId: 'u-1', role: h.role })),
  );
  m.withContext.mockImplementation(() =>
    logged('withContext', async () => ({ organizationId: 'org-1', userId: 'u-1', role: h.role })),
  );
  m.listDistinctRacks.mockImplementation(() =>
    logged('racks', async () => (h.racksGate ? h.racksGate : ['B-1'])),
  );
  m.savedViewsList.mockImplementation(() =>
    logged('savedViews', async () => {
      if (h.savedViewsError) throw h.savedViewsError;
      return [{ id: 'v1' }];
    }),
  );
  m.loadInventoryDataset.mockImplementation(() =>
    logged('dataset', async () => {
      if (h.datasetGate) await h.datasetGate;
      return { items: [BOOK], placement: {} };
    }),
  );
  m.loadInventoryList.mockImplementation(() => logged('list', async () => null));
  m.loadInventoryLookups.mockImplementation(async () => LOOKUPS);
  m.charterLabels.mockImplementation(async () => []);
  m.loadInventoryTrendBuckets.mockImplementation(async () => ({}));
  m.resolveInventoryListImages.mockImplementation((_org: string, items: unknown[]) =>
    logged('images', async () => items),
  );
  h.planRows = null;
  m.listPlanRows.mockImplementation(() => logged('planRows', async () => h.planRows));
  m.forOrgAsMember.mockResolvedValue(new Map());
  m.byItemIds.mockResolvedValue(new Map());
  m.inventoryList.mockImplementation(() =>
    logged('liveList', async () => ({
      items: [BOOK],
      total: 1,
      valueOnHand: 3,
      ...(h.liveExtra ?? {}),
    })),
  );
});

let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => {
  unhandled.push(reason);
};
beforeEach(() => {
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
});
afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
});

function callPage(params: Record<string, string> = {}) {
  return BooksPage({ searchParams: Promise.resolve(params) });
}

/**
 * B97 part 1: the table's charter lookup also names the archived and inactive
 * charters, so a book tagged to one is no longer called "Generic"; the
 * Charter filter keeps the active ones.
 */
describe('Books page: the Charter cell names archived charters (B97)', () => {
  const ACTIVE = { id: 'ch-1', name: 'North Campus', code: 'NC' };
  const ARCHIVED = { id: 'ch-9', name: 'Old Campus', code: 'OC', status: 'archived' as const };
  const charterLookup = () =>
    (m.tableProps.mock.calls[0]![0] as { lookups: { charters: Map<string, unknown> } }).lookups
      .charters;

  it('manager: from the cached lookups', async () => {
    m.loadInventoryLookups.mockImplementation(async () => ({
      ...LOOKUPS,
      charters: [ACTIVE],
      unlistedCharters: [ARCHIVED],
    }));
    render(await callPage());
    expect(charterLookup().get('ch-9')).toEqual({
      name: 'Old Campus',
      code: 'OC',
      status: 'archived',
    });
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ charters: [ACTIVE] });
  });

  it('manager, default view over the instant cap: from the cached list', async () => {
    // No instant dataset (over the cap), so the default view is served by the
    // cached list; only that payload names the archived charter.
    m.loadInventoryDataset.mockImplementation(async () => null);
    m.loadInventoryList.mockImplementation(async () => ({
      items: [BOOK],
      total: 1,
      valueOnHand: 3,
      ...LOOKUPS,
      charters: [ACTIVE],
      unlistedCharters: [ARCHIVED],
      trends: {},
      expectedCount: 0,
    }));
    render(await callPage());
    expect(m.loadInventoryList).toHaveBeenCalled();
    expect(m.inventoryList).not.toHaveBeenCalled();
    expect(m.tableProps.mock.calls[0]![0]).not.toHaveProperty('instant');
    expect(charterLookup().get('ch-9')).toEqual({
      name: 'Old Campus',
      code: 'OC',
      status: 'archived',
    });
    expect(charterLookup().get('ch-1')).toEqual({ name: 'North Campus', code: 'NC' });
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ charters: [ACTIVE] });
  });

  it("staff: from the member's own read of the archived and inactive charters", async () => {
    h.role = 'staff';
    m.charterLabels.mockImplementation(async () => [ARCHIVED]);
    render(await callPage());
    expect(m.charterLabels).toHaveBeenCalledWith({ exceptActive: true });
    expect(charterLookup().get('ch-9')).toMatchObject({ name: 'Old Campus', status: 'archived' });
  });
});

describe('Books page: server chain before rows', () => {
  it('the price_tracking check runs alongside the books gate, not after it', async () => {
    const books = deferred<void>();
    h.booksGate = books.promise;

    const page = callPage();
    await flush();
    expect(events).toContain('module:price_tracking:start');
    expect(events).not.toContain('module:books:end');

    books.resolve();
    render(await page);
    expect(m.tableProps).toHaveBeenCalledTimes(1);
  });

  it('the service context starts beside the books gate, before it answers', async () => {
    const books = deferred<void>();
    h.booksGate = books.promise;

    const page = callPage();
    await flush();
    // Started while the gate is still open: GoTrue's factors read no longer
    // waits for the gate's own round trip.
    expect(events).toContain('withContext:start');
    expect(events).not.toContain('module:books:end');

    books.resolve();
    render(await page);
    expect(m.tableProps).toHaveBeenCalledTimes(1);
  });

  it('a context that fails while the gate says no is observed, and the page is the not-enabled screen', async () => {
    h.booksEnabled = false;
    m.withContext.mockImplementation(() =>
      logged('withContext', async () => {
        throw new Error('context read failed');
      }),
    );

    render(await callPage());
    await flush();
    expect(m.notEnabledProps).toHaveBeenCalledWith(expect.objectContaining({ moduleId: 'books' }));
    expect(unhandled).toEqual([]);
  });

  it('nothing is read until the books gate answers, and nothing at all when it says no', async () => {
    const books = deferred<void>();
    h.booksGate = books.promise;
    h.booksEnabled = false;

    const page = callPage();
    await flush();
    expect(m.requireOrgContext).not.toHaveBeenCalled();
    expect(m.savedViewsList).not.toHaveBeenCalled();
    expect(m.loadInventoryDataset).not.toHaveBeenCalled();
    expect(m.listDistinctRacks).not.toHaveBeenCalled();

    books.resolve();
    render(await page);
    expect(m.notEnabledProps).toHaveBeenCalledWith(
      expect.objectContaining({ moduleId: 'books', canManage: true }),
    );
    expect(m.savedViewsList).not.toHaveBeenCalled();
    expect(m.loadInventoryDataset).not.toHaveBeenCalled();
    expect(m.inventoryList).not.toHaveBeenCalled();
    expect(m.listDistinctRacks).not.toHaveBeenCalled();
    expect(m.tableProps).not.toHaveBeenCalled();
  });

  it('manager: saved views and the dataset start while the racks read is still open', async () => {
    const racks = deferred<string[]>();
    h.racksGate = racks.promise;

    const page = callPage();
    await flush();
    expect(events).toContain('racks:start');
    expect(events).not.toContain('racks:end');
    expect(events).toEqual(expect.arrayContaining(['savedViews:start', 'dataset:start']));

    racks.resolve(['B-1']);
    render(await page);
    expect(events.indexOf('dataset:start')).toBeLessThan(events.indexOf('racks:end'));
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({
      savedViews: [{ id: 'v1' }],
      currentUserId: 'u-1',
    });
  });

  it('staff: the RLS-scoped list starts while the racks read is open; no shared cache is read', async () => {
    h.role = 'staff';
    const racks = deferred<string[]>();
    h.racksGate = racks.promise;

    const page = callPage();
    await flush();
    expect(events).not.toContain('racks:end');
    expect(events).toEqual(expect.arrayContaining(['savedViews:start', 'liveList:start']));

    racks.resolve([]);
    render(await page);
    expect(m.loadInventoryDataset).not.toHaveBeenCalled();
    expect(m.loadInventoryList).not.toHaveBeenCalled();
    expect(m.loadInventoryLookups).not.toHaveBeenCalled();
    expect(m.loadInventoryTrendBuckets).not.toHaveBeenCalled();
  });

  // STOCK IN OTHER WAREHOUSES (0371), as the page wires it.
  it('staff: the live list asks for the stock in other warehouses (withElsewhere)', async () => {
    h.role = 'staff';
    render(await callPage());
    expect(m.inventoryList).toHaveBeenCalledTimes(1);
    expect(m.inventoryList.mock.calls[0]![0]).toMatchObject({ withElsewhere: true });
  });

  it('staff: a failed elsewhere read is SAID above the table, never left as complete figures', async () => {
    h.role = 'staff';
    h.liveExtra = { elsewhereUnavailable: true };
    const { container } = render(await callPage());
    expect(m.tableProps).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      ELSEWHERE_UNAVAILABLE_NOTE,
    );
  });

  it('staff: nothing is added when the elsewhere read succeeded', async () => {
    h.role = 'staff';
    h.liveExtra = { elsewhereUnavailable: false };
    const { container } = render(await callPage());
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it('every early rejection is observed: racks and saved views both failing leave nothing unhandled', async () => {
    const racks = deferred<string[]>();
    const dataset = deferred<void>();
    h.racksGate = racks.promise;
    h.datasetGate = dataset.promise;
    h.savedViewsError = new Error('saved views down');

    const page = callPage();
    await flush();
    expect(events).toContain('savedViews:error');
    racks.reject(new Error('racks down'));
    // Re-pinned by fix/n152-inpage-failed-reads (2026-12-11; was: page.catch(() => {}) then rejects.toThrow('racks down') before dataset.resolve()): a failed racks or saved-views read is the page's own failed panel now (N152) and the page waits for both reads; the next/navigation and @/server/services/context mocks keep the real modules because the panel reads the router and readInPage tells a refusal by its class.

    dataset.resolve();
    const { container } = render(await page);
    expect(container.querySelector('[data-state-kind="failed"]')).not.toBeNull();
    await flush();
    expect(unhandled).toEqual([]);
  });

  it('a saved-views failure alone shows the failed panel in the page, and the table is not drawn', async () => {
    h.savedViewsError = new Error('saved views down');
    const { container, getByRole } = render(await callPage());
    await flush();
    expect(unhandled).toEqual([]);
    expect(getByRole('heading', { level: 1 }).textContent).toBe('Books');
    expect(container.querySelector('[data-state-kind="failed"]')?.textContent).toContain(
      "We couldn't load books",
    );
    expect(m.tableProps).not.toHaveBeenCalled();
  });

  it('a failed racks read shows the failed panel, not a crash', async () => {
    m.listDistinctRacks.mockImplementation(() => Promise.reject(new Error('racks down')));
    const { container } = render(await callPage());
    expect(container.querySelector('[data-state-kind="failed"]')).not.toBeNull();
  });

  it('a read that comes back fine shows the table and no failed panel', async () => {
    const { container } = render(await callPage());
    expect(container.querySelector('[data-state-kind="failed"]')).toBeNull();
    expect(m.tableProps).toHaveBeenCalledTimes(1);
  });

  it('the shell read that fails closed (#229) still reaches the full-page boundary', async () => {
    m.requireOrgContext.mockImplementation(() =>
      Promise.reject(new AccountStatusUnavailableError()),
    );
    await expect(callPage()).rejects.toBeInstanceOf(AccountStatusUnavailableError);
    await flush();
    expect(unhandled).toEqual([]);
  });
});

/**
 * The Archived view's "Auto-archived only" chip (?auto=1) narrows the list to
 * books the zero-stock job archived, and no active book is one (review
 * 2026-10-05). Active must not keep it, and a view it leaves empty is the
 * table's own "No items match your filters." row, as when the chip is switched
 * on in the app, never "No books yet" with an offer to add a first book.
 */
describe('Books page: the Auto-archived only parameter', () => {
  it('the Active toggle drops ?auto= (it only means something on Archived)', async () => {
    render(await callPage({ status: 'archived', auto: '1' }));
    expect(m.toggleProps).toHaveBeenCalledWith(
      expect.objectContaining({ paramName: 'status', archivedOnlyParams: ['auto'] }),
    );
  });

  it.each<Record<string, string>>([{ status: 'archived', auto: '1' }, { auto: '1' }])(
    '%o with no auto-archived book renders the table with nothing in it, not an empty state',
    async (params) => {
      render(await callPage(params));
      expect(m.tableProps).toHaveBeenCalledTimes(1);
      expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ total: 0 });
    },
  );
});

/**
 * Grouping walk 2026-10-20 (W4 no-match), as on the Items page: a Category
 * filter that leaves no book showed the table's "No items match your
 * filters." with its filters only in instant mode right after the tick; a
 * reload or a pasted address (the manager's instant branch) and staff and
 * viewers (the live path) got "No books yet" with an offer to add a first book
 * and no filter bar. A stock view or the Expected chip had page-level states
 * without the bar too. Every view a filter leaves empty is now the table;
 * "No books yet" is only for a list with nothing in it and no filter at all.
 */
describe('Books page: a filter that leaves nothing is the table, with its filters', () => {
  const FILTERED: Array<[string, Record<string, string>]> = [
    ['a Category', { cat: 'cat-empty' }],
    ['a Location', { loc: 'loc-empty' }],
    ['a Charter', { charter: 'generic' }],
    ['a rack', { rack: '9-Z' }],
    ['a search', { q: 'zzqqxx' }],
    ['Low + critical', { stock: 'low' }],
    ['Out of stock', { stock: 'out' }],
    ['the Expected chip', { expected: '1' }],
    ['a Category on the Archived view', { status: 'archived', cat: 'cat-empty' }],
    ['the shared view Grade 2 readers (a search and a sort)', { q: 'Grade 2', sort: 'name_asc' }],
  ];

  it.each(FILTERED)(
    'manager, reloaded or pasted (instant mode), %s: the table with nothing in it, never an empty state',
    async (_l, params) => {
      render(await callPage(params));
      expect(m.emptyStateProps).not.toHaveBeenCalled();
      expect(m.tableProps).toHaveBeenCalledTimes(1);
      const props = m.tableProps.mock.calls[0]![0] as Record<string, unknown>;
      expect(props).toHaveProperty('instant');
      expect(props).toMatchObject({ total: 0, initialQuery: params.q });
    },
  );

  describe.each(['staff', 'viewer'])('%s (server mode)', (role) => {
    it.each(FILTERED)(
      '%s: the table with nothing in it, never an empty state',
      async (_l, params) => {
        h.role = role;
        h.liveExtra = { items: [], total: 0, valueOnHand: 0 };
        render(await callPage(params));
        expect(m.emptyStateProps).not.toHaveBeenCalled();
        expect(m.tableProps).toHaveBeenCalledTimes(1);
        expect(m.tableProps.mock.calls[0]![0]).toMatchObject({
          total: 0,
          items: [],
          initialQuery: params.q,
        });
      },
    );
  });

  it.each<[string, Record<string, string>]>([
    ['no address', {}],
    ['a sort', { sort: 'name_asc' }],
    ['a page', { page: '2' }],
  ])(
    'staff, an empty list with %s: "No books yet" and its add action, as before',
    async (_l, params) => {
      h.role = 'staff';
      h.liveExtra = { items: [], total: 0, valueOnHand: 0 };
      render(await callPage(params));
      expect(m.tableProps).not.toHaveBeenCalled();
      expect(m.emptyStateProps).toHaveBeenCalledTimes(1);
      expect(m.emptyStateProps.mock.calls[0]![0]).toMatchObject({
        title: 'No books yet',
        cta: { label: 'Add your first book', href: '/dashboard/books/new' },
      });
    },
  );

  it('viewer, an empty list and no filter: "No books yet" without an add action, as before', async () => {
    h.role = 'viewer';
    h.liveExtra = { items: [], total: 0, valueOnHand: 0 };
    render(await callPage());
    expect(m.tableProps).not.toHaveBeenCalled();
    expect(m.emptyStateProps.mock.calls[0]![0]).toMatchObject({
      title: 'No books yet',
      description: 'No books have been added to this organization yet.',
      cta: undefined,
    });
  });

  it('manager, the Archived view with nothing archived and no filter: "No archived books", as before', async () => {
    render(await callPage({ status: 'archived' }));
    expect(m.tableProps).not.toHaveBeenCalled();
    expect(m.emptyStateProps.mock.calls[0]![0]).toMatchObject({
      title: 'No archived books',
      description: 'Nothing here yet. Books you archive will show up in this view.',
      cta: { label: 'Back to active books', href: '/dashboard/books' },
    });
  });
});

/**
 * Review of batch D (2026-10-20): the Books list and its instant dataset are
 * narrowed to the warehouse filter (the switcher's cookie, or a saved view's
 * warehouse), and when that alone left the view empty the page said "No books
 * yet" and offered to add a first book, with nothing naming the warehouse. As
 * on the Items page, it now says "Nothing here in North" and how many match in
 * the other warehouses, with "Search all warehouses", whenever the count can
 * answer the view (the search alone, if any, on Active or All). The count is
 * asked only then, of books, through the user's own client (RLS decides).
 */
describe('Books page: a warehouse filter that empties the view says so, as on the Items page', () => {
  const countReads = vi.fn();
  const countFilters = vi.fn();
  /** A user-authed client whose HEAD count answers `count`. */
  function countingClient(count: number) {
    // The query is the thenable, never the client (a thenable client would
    // be adopted by createClient's own promise).
    const q: Record<string, unknown> = {};
    for (const k of ['select', 'is', 'or']) q[k] = () => q;
    q.eq = (column: string, value: unknown) => {
      countFilters(column, value);
      return q;
    };
    q.then = (resolve: (v: unknown) => unknown) => resolve({ count, error: null });
    return {
      from: (table: string) => {
        countReads(table);
        return q;
      },
    };
  }

  const emptyDataset = () =>
    m.loadInventoryDataset.mockImplementation(() =>
      logged('dataset', async () => ({ items: [], placement: {} })),
    );

  beforeEach(() => {
    vi.mocked(createClient).mockReset();
    vi.mocked(createClient).mockResolvedValue(countingClient(3) as never);
    countReads.mockReset();
    countFilters.mockReset();
    h.filter = 'wh-1';
  });

  function expectHint(description: string) {
    expect(m.tableProps).not.toHaveBeenCalled();
    expect(m.emptyStateProps).toHaveBeenCalledTimes(1);
    const props = m.emptyStateProps.mock.calls[0]![0] as {
      title: string;
      description: string;
      action: { type: unknown; props: { label: string } };
      cta?: unknown;
    };
    expect(props).toMatchObject({ title: 'Nothing here in North', description });
    expect(props.action.type).toBe(ClearWarehouseFilterButton);
    expect(props.action.props).toEqual({ label: 'Search all warehouses' });
    // No "Add your first book" with it.
    expect(props.cta).toBeUndefined();
  }

  it('manager (instant mode), nothing in the warehouse: "Nothing here in North", with the way out', async () => {
    emptyDataset();
    render(await callPage());
    expect(m.loadInventoryDataset.mock.calls[0]!.slice(1)).toEqual(['wh-1', 'books']);
    expectHint('3 items match in your other warehouses. This view is filtered to North.');
    // Books, counted as the list counts them: active, received, not rentals.
    expect(countReads).toHaveBeenCalledWith('inventory_items');
    expect(countFilters.mock.calls).toEqual(
      expect.arrayContaining([
        ['organization_id', 'org-1'],
        ['status', 'active'],
        ['item_type', 'book'],
        ['is_rental', false],
        ['awaiting_first_receipt', false],
      ]),
    );
  });

  it('manager (instant mode), a search that matches only elsewhere: the same, on All too', async () => {
    render(await callPage({ q: 'lanyard', status: 'all' }));
    expectHint('3 items match in your other warehouses. This view is filtered to North.');
  });

  it.each(['staff', 'viewer'])(
    '%s (server mode), nothing in the warehouse: "Nothing here in North", one book elsewhere',
    async (role) => {
      h.role = role;
      h.liveExtra = { items: [], total: 0, valueOnHand: 0 };
      vi.mocked(createClient).mockResolvedValue(countingClient(1) as never);
      render(await callPage());
      expectHint('1 item matches in your other warehouses. This view is filtered to North.');
    },
  );

  it('staff, a search that matches only elsewhere: the same', async () => {
    h.role = 'staff';
    h.liveExtra = { items: [], total: 0, valueOnHand: 0 };
    render(await callPage({ q: 'lanyard' }));
    expectHint('3 items match in your other warehouses. This view is filtered to North.');
  });

  it('nothing elsewhere either: "No books yet" and its add action, as before', async () => {
    emptyDataset();
    vi.mocked(createClient).mockResolvedValue(countingClient(0) as never);
    render(await callPage());
    expect(countReads).toHaveBeenCalledTimes(1);
    expect(m.emptyStateProps.mock.calls[0]![0]).toMatchObject({
      title: 'No books yet',
      cta: { label: 'Add your first book', href: '/dashboard/books/new' },
    });
  });

  it.each<[string, Record<string, string>]>([
    ['a Category', { cat: 'cat-empty' }],
    ['a search and a stock view', { q: 'lanyard', stock: 'low' }],
    ['the Expected chip', { expected: '1' }],
    ['a rack', { rack: '9-Z' }],
  ])(
    '%s: the table and its filters, and no count (it would leave that filter out)',
    async (_l, params) => {
      emptyDataset();
      render(await callPage(params));
      expect(m.emptyStateProps).not.toHaveBeenCalled();
      expect(m.tableProps).toHaveBeenCalledTimes(1);
      expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ total: 0 });
      expect(countReads).not.toHaveBeenCalled();
      expect(m.getWarehousesForRequest).not.toHaveBeenCalled();
    },
  );

  it.each<[string, Record<string, string>, string]>([
    ['the Archived view', { status: 'archived' }, 'No archived books'],
    ['the Discontinued view', { status: 'discontinued' }, ''],
  ])(
    "staff, %s with nothing in the warehouse: no count (it counts active books), the view's own state",
    async (_l, params, title) => {
      h.role = 'staff';
      h.liveExtra = { items: [], total: 0, valueOnHand: 0 };
      render(await callPage(params));
      expect(countReads).not.toHaveBeenCalled();
      if (title) {
        expect(m.emptyStateProps.mock.calls[0]![0]).toMatchObject({ title });
      } else {
        expect(m.emptyStateProps).not.toHaveBeenCalled();
        expect(m.tableProps).toHaveBeenCalledTimes(1);
      }
    },
  );

  it('books in the warehouse: the table, and neither the count nor the names are read', async () => {
    render(await callPage());
    expect(m.tableProps).toHaveBeenCalledTimes(1);
    expect(countReads).not.toHaveBeenCalled();
    expect(m.getWarehousesForRequest).not.toHaveBeenCalled();
  });

  it('no warehouse filter: "No books yet" for an empty list, and no count', async () => {
    h.filter = null;
    emptyDataset();
    render(await callPage());
    expect(countReads).not.toHaveBeenCalled();
    expect(m.emptyStateProps.mock.calls[0]![0]).toMatchObject({ title: 'No books yet' });
  });

  it('a failed count is not "0 elsewhere": the ordinary empty state', async () => {
    emptyDataset();
    vi.mocked(createClient).mockRejectedValue(new Error('auth down'));
    render(await callPage());
    expect(m.emptyStateProps.mock.calls[0]![0]).toMatchObject({ title: 'No books yet' });
  });
});

// Phase 2 of the grouping brief: a staff member's or viewer's Books page is
// planned group-aware too, so a title on more than one rack (one SKU, a
// record per rack) or a display group is never split across their pages.
// Books build no size runs, so two titles that merely share a name are not
// pulled together.
describe('Books page: a staff page is planned group-aware', () => {
  const book = (id: string, minutes: number, over: Record<string, unknown> = {}) => ({
    id,
    sku: `BK-${id}`,
    name: `Book ${id}`,
    group_id: null,
    quantity_on_hand: 1,
    unit_cost: 1,
    reorder_point: 0,
    category_id: null,
    status: 'active',
    created_at: '2026-09-01T00:00:00Z',
    updated_at: new Date(Date.UTC(2026, 9, 1) - minutes * 60_000).toISOString(),
    ...over,
  });

  it('staff: a title on two racks is read on one page, with the planned totals, and the plan reaches the table', async () => {
    h.role = 'staff';
    const rows: unknown[] = [];
    for (let i = 1; i <= 50; i++) rows.push(book(`b${String(i).padStart(3, '0')}`, i * 2 + 1));
    rows.push(book('dune-a', 4, { sku: 'DUNE' }), book('dune-b', 90, { sku: 'DUNE' }));
    rows.push(book('tee-s', 6, { name: 'Tee - S' }), book('tee-m', 92, { name: 'Tee - M' }));
    h.planRows = { rows, total: rows.length, valueOnHand: 54 };
    m.inventoryList.mockImplementation((filters: { ids?: string[] }) =>
      logged('liveList', async () => ({
        items: (filters.ids ?? []).map((id) => ({ ...BOOK, id })),
        total: 1,
        valueOnHand: 0,
      })),
    );
    render(await callPage());
    const filters = m.inventoryList.mock.calls[0]![0] as {
      ids: string[];
      itemType: string;
      plannedTotals: unknown;
      withElsewhere: boolean;
    };
    expect(filters.ids).toEqual(expect.arrayContaining(['dune-a', 'dune-b']));
    // No size runs on Books: the second "Tee" is not pulled up.
    expect(filters.ids).not.toContain('tee-m');
    expect(filters).toMatchObject({
      itemType: 'book',
      plannedTotals: { total: 54, valueOnHand: 54 },
      withElsewhere: true,
    });
    const props = m.tableProps.mock.calls[0]![0] as {
      plannedPage: { page: number };
      total: number;
    };
    expect(props.plannedPage.page).toBe(1);
    expect(props.total).toBe(54);
  });

  it("over the cap, in an organization with more memberships than one request, the page reads its own records' groups", async () => {
    h.role = 'staff';
    h.planRows = null;
    m.forOrgAsMember.mockResolvedValue(null);
    m.byItemIds.mockResolvedValue(new Map([[BOOK.id, { id: 'grp-1', name: 'Pair', version: 2 }]]));
    render(await callPage());
    expect(m.byItemIds).toHaveBeenCalledTimes(1);
    expect(m.byItemIds.mock.calls[0]!.slice(1)).toEqual(['org-1', [BOOK.id]]);
    const props = m.tableProps.mock.calls[0]![0] as {
      items: Array<{ id: string; display_group_id: string | null }>;
    };
    expect(props.items.find((r) => r.id === BOOK.id)!.display_group_id).toBe('grp-1');
  });

  it("with the organization's memberships in hand, the page reads no more of them", async () => {
    h.role = 'staff';
    h.planRows = null;
    m.forOrgAsMember.mockResolvedValue(
      new Map([[BOOK.id, { id: 'grp-1', name: 'Pair', version: 2 }]]),
    );
    render(await callPage());
    expect(m.byItemIds).not.toHaveBeenCalled();
    const props = m.tableProps.mock.calls[0]![0] as {
      items: Array<{ id: string; display_group_id: string | null }>;
    };
    expect(props.items.find((r) => r.id === BOOK.id)!.display_group_id).toBe('grp-1');
  });

  it('staff over the cap keeps fixed pages, as before', async () => {
    h.role = 'staff';
    h.planRows = null;
    render(await callPage({ page: '2' }));
    expect(m.inventoryList.mock.calls[0]![0]).toMatchObject({ limit: 30, offset: 30 });
    expect(
      (m.tableProps.mock.calls[0]![0] as { plannedPage?: unknown }).plannedPage ?? null,
    ).toBeNull();
  });

  // B5 (2026-10-25): the "Show it" link after Group selected opens the list
  // with ?group=<id>, planned to the page that draws that group's header.
  it('?group=: the page that draws the group header is read and is the page on screen', async () => {
    const G = '0e5f2c1a-3b4d-4e6f-8a9b-0c1d2e3f4a5b';
    h.role = 'staff';
    const rows: unknown[] = [];
    for (let i = 1; i <= 90; i++) rows.push(book(`b${String(i).padStart(3, '0')}`, i * 2));
    h.planRows = { rows, total: rows.length, valueOnHand: 90 };
    m.forOrgAsMember.mockResolvedValue(
      new Map([
        ['b070', { id: G, name: 'Set', version: 1 }],
        ['b071', { id: G, name: 'Set', version: 1 }],
      ]),
    );
    m.inventoryList.mockImplementation((filters: { ids?: string[] }) =>
      logged('liveList', async () => ({
        items: (filters.ids ?? []).map((id) => ({ ...BOOK, id })),
        total: 1,
        valueOnHand: 0,
      })),
    );
    render(await callPage({ group: G }));
    const ids = (m.inventoryList.mock.calls[0]![0] as { ids: string[] }).ids;
    expect(ids).toEqual(expect.arrayContaining(['b070', 'b071']));
    const props = m.tableProps.mock.calls[0]![0] as {
      page: number;
      plannedPage: { page: number };
    };
    expect(props.plannedPage.page).toBe(3);
    expect(props.page).toBe(3);
  });
});

/**
 * B68: Export (the toolbar menu and the bulk bar's button) showed to every
 * member, while the export, its sample and export.csv answer only
 * items:export, which staff and viewers lack by default. The page passes the
 * member's EFFECTIVE permission (core can() over the request's set) at both of
 * its table calls, so a grant and a revoke both count.
 */
describe('Books page: Export only for a member who holds items:export', () => {
  /** Signs in as `role`, with a user-level override of items:export if given. */
  function signedInAs(role: 'manager' | 'staff', granted?: boolean) {
    h.role = role;
    const permissions = effectivePermissions(
      role,
      [],
      granted === undefined ? [] : [{ permission: 'items:export', granted }],
    );
    const ctx = { organizationId: 'org-1', userId: 'u-1', role, permissions };
    m.requireOrgContext.mockImplementation(() => logged('ctx', async () => ctx));
    m.withContext.mockImplementation(() => logged('withContext', async () => ctx));
  }
  /** Over the instant cap: the live list and the page's second table call. */
  function overTheCap() {
    m.loadInventoryDataset.mockImplementation(() => logged('dataset', async () => null));
  }

  it('a manager is offered it (instant mode)', async () => {
    signedInAs('manager');
    render(await callPage());
    expect(m.tableProps).toHaveBeenCalledTimes(1);
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canExport: true });
  });

  it('a manager is offered it (over the cap, the live list)', async () => {
    signedInAs('manager');
    overTheCap();
    render(await callPage());
    expect(m.inventoryList).toHaveBeenCalled();
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canExport: true });
  });

  it('staff are not: they do not hold it by default', async () => {
    signedInAs('staff');
    render(await callPage());
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canExport: false });
  });

  it('staff granted items:export are', async () => {
    signedInAs('staff', true);
    render(await callPage());
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canExport: true });
  });

  it('a manager whose items:export was revoked is not, at either table call', async () => {
    signedInAs('manager', false);
    render(await callPage());
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canExport: false });

    m.tableProps.mockClear();
    overTheCap();
    render(await callPage());
    expect(m.inventoryList).toHaveBeenCalled();
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canExport: false });
  });
});

/**
 * Redesign P3.2: the Books list keeps its own Table / Grid choice
 * (sp_view_books), read on the server for the first paint.
 */
describe('Books page: the Table / Grid choice comes from its cookie', () => {
  it.each<[string, Record<string, string>, 'table' | 'grid']>([
    ['no cookie: Table, the default', {}, 'table'],
    ['sp_view_books=grid', { sp_view_books: 'grid' }, 'grid'],
    ['sp_view_books=table', { sp_view_books: 'table' }, 'table'],
    ["only the Items list's cookie", { sp_view_items: 'grid' }, 'table'],
  ])('%s (instant mode)', async (_label, cookies, view) => {
    h.cookies = cookies;
    render(await BooksPage({ searchParams: Promise.resolve({}) }));
    expect(m.tableProps).toHaveBeenCalledTimes(1);
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ initialView: view });
  });

  it('staff on the live path get it too', async () => {
    h.cookies = { sp_view_books: 'grid' };
    h.role = 'staff';
    render(await BooksPage({ searchParams: Promise.resolve({}) }));
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ initialView: 'grid' });
  });

  it('the Archived view points at Restore on the selection (CONFLICTS D5), never at a status field', async () => {
    const { container } = render(
      await BooksPage({ searchParams: Promise.resolve({ status: 'archived' }) }),
    );
    expect(container.textContent).toContain(
      'Books you archived. Select one and choose Restore to make it active again.',
    );
    expect(container.textContent).not.toContain('setting status to Active');
  });
});

/**
 * B42: the bulk bar's Cycle count had no gate, so staff were sent to Start a
 * count, which the server refuses below a manager with cycle_counts:assign
 * and stock:adjust. The page asks the Cycle Counts module with its other
 * gates and passes core countStartAllowed at both of its table calls.
 */
describe('Books page: Cycle count in the bulk bar only for someone who can start a count', () => {
  it('a manager with Cycle Counts on is offered it (instant mode)', async () => {
    render(await callPage());
    expect(events).toContain('module:cycle_counts:start');
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canStartCount: true });
  });

  it('a manager with Cycle Counts on is offered it (over the cap, the live list)', async () => {
    m.loadInventoryDataset.mockImplementation(() => logged('dataset', async () => null));
    render(await callPage());
    expect(m.inventoryList).toHaveBeenCalled();
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canStartCount: true });
  });

  it('staff (stock:adjust, no cycle_counts:assign) are not', async () => {
    h.role = 'staff';
    render(await callPage());
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canStartCount: false });
  });

  it('nor a manager whose organization turned Cycle Counts off', async () => {
    m.checkModuleAccess.mockImplementation((id: string) =>
      logged(`module:${id}`, async () => ({ enabled: id !== 'cycle_counts', canManage: true })),
    );
    render(await callPage());
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canStartCount: false });
  });
});

/**
 * B11 part 4, the bulk bar: the edit actions answer only items:update, and
 * Create draft POs only purchase_orders:manage and purchase_orders:read with
 * the Purchase orders module on. The page says so to the table.
 */
describe('Books page: the bulk bar edit actions and Create draft POs follow the member', () => {
  it('a manager gets both (the instant table)', async () => {
    render(await callPage());
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({
      canEditItems: true,
      canDraftPos: true,
    });
  });

  it('a manager gets both (over the cap, the live list)', async () => {
    m.loadInventoryDataset.mockImplementation(() => logged('dataset', async () => null));
    render(await callPage());
    expect(m.inventoryList).toHaveBeenCalled();
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({
      canEditItems: true,
      canDraftPos: true,
    });
  });

  it('staff (items:update, no purchase_orders:manage) get the edit actions only', async () => {
    h.role = 'staff';
    render(await callPage());
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({
      canEditItems: true,
      canDraftPos: false,
    });
  });

  it('a viewer gets neither', async () => {
    h.role = 'viewer';
    render(await callPage());
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({
      canEditItems: false,
      canDraftPos: false,
    });
  });

  it('a manager whose organization turned Purchase orders off gets no Create draft POs', async () => {
    m.checkModuleAccess.mockImplementation((id: string) =>
      logged(`module:${id}`, async () => ({ enabled: id !== 'purchase_orders', canManage: true })),
    );
    render(await callPage());
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({
      canEditItems: true,
      canDraftPos: false,
    });
  });
});

/**
 * CLASSIC PARITY (Liquid Glass stage 3, items lane; IMPLEMENTATION-PLAN.md
 * 4.6 and 4.7 item 3). The page's own markup (its frame, header and notices;
 * the table is mocked here and has its own parity file in
 * components/inventory/items.classic-parity.test.tsx), every inert hook
 * stripped, must stay the file written before the stage 3 hooks went in.
 */
describe('Books page: classic parity of its own markup', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("the off rollout renders no glass-only element and today's markup", async () => {
    const { container } = render(await callPage());
    expect(glassOnlyElements(container)).toEqual([]);
    await expect(classicMarkup(container)).toMatchFileSnapshot('./__parity__/books-page.html');
  });

  it("the default rollout's markup, inert hooks stripped, is the same", async () => {
    vi.stubEnv('NEXT_PUBLIC_LIQUID_GLASS', 'default');
    const { container } = render(await callPage());
    await expect(classicMarkup(container)).toMatchFileSnapshot('./__parity__/books-page.html');
  });
});

/**
 * The table receives only the columns it reads, and a manager's full dataset
 * travels packed (lib/inventory/client-row.ts), its covers resolved with the
 * thumb and placeholder kept and the master left to hover. A page that hands
 * the table whole loader rows, or the dataset unpacked, fails here.
 */
describe('Books page: the table receives reduced rows and a packed dataset', () => {
  const WIDE_BOOK = {
    ...BOOK,
    description: 'A long description the list never shows',
    supplier_id: 'sup-1',
    created_by: 'u-9',
    custom_fields: {
      author: 'Someone',
      description: 'A catalogue description',
      book_rack_number: '38',
      book_rack_row: 'A',
    },
  };
  const UNREAD = ['description', 'supplier_id', 'created_by'];

  function expectReduced(rows: Array<Record<string, unknown>>) {
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      for (const k of UNREAD) expect(r).not.toHaveProperty(k);
      expect(r.custom_fields).toEqual({ book_rack_number: '38', book_rack_row: 'A' });
    }
  }

  it('manager: the dataset is packed, the page rows are reduced, and covers keep thumb and placeholder', async () => {
    m.loadInventoryDataset.mockImplementation(async () => ({ items: [WIDE_BOOK], placement: {} }));
    render(await callPage());
    const props = m.tableProps.mock.calls[0]![0] as {
      items: Array<Record<string, unknown>>;
      instant: { items: { packed?: string; fields?: string[]; values?: unknown[][] } };
    };
    expect(props.instant.items.packed).toBe('inventory-rows-v1');
    expect(props.instant.items.values).toHaveLength(1);
    for (const k of UNREAD) expect(props.instant.items.fields).not.toContain(k);
    expectReduced(props.items);
    expect(m.resolveInventoryListImages).toHaveBeenCalledWith('org-1', [WIDE_BOOK], {
      payloadDiet: true,
      keepLqip: true,
    });
  });

  it('staff, live path: the page rows are reduced', async () => {
    h.role = 'staff';
    m.inventoryList.mockImplementation(async () => ({
      items: [WIDE_BOOK],
      total: 1,
      valueOnHand: 3,
    }));
    render(await callPage());
    expectReduced(
      (m.tableProps.mock.calls[0]![0] as { items: Array<Record<string, unknown>> }).items,
    );
  });

  it('manager over the instant cap, default view: the cached page rows are reduced', async () => {
    m.loadInventoryDataset.mockImplementation(async () => null);
    m.loadInventoryList.mockImplementation(async () => ({
      items: [WIDE_BOOK],
      total: 1,
      valueOnHand: 3,
      ...LOOKUPS,
      trends: {},
      expectedCount: 0,
    }));
    render(await callPage());
    expectReduced(
      (m.tableProps.mock.calls[0]![0] as { items: Array<Record<string, unknown>> }).items,
    );
  });
});

/**
 * The page asks what its sidebar entry asks (items:read) before it starts a
 * read: a member without it is sent to the dashboard, and no rack, saved view
 * or book is read for them.
 */
describe('Books page: only for a member who holds items:read', () => {
  function signedInAs(role: 'manager' | 'staff' | 'viewer', granted?: boolean) {
    h.role = role;
    const permissions = effectivePermissions(
      role,
      [],
      granted === undefined ? [] : [{ permission: 'items:read', granted }],
    );
    const ctx = { organizationId: 'org-1', userId: 'u-1', role, permissions };
    m.requireOrgContext.mockImplementation(() => logged('ctx', async () => ctx));
    m.withContext.mockImplementation(() => logged('withContext', async () => ctx));
  }

  it.each(['manager', 'staff', 'viewer'] as const)(
    'a %s without it is sent to the dashboard, and nothing is read',
    async (role) => {
      signedInAs(role, false);
      const views: Array<Record<string, string>> = [
        {},
        { q: 'chrome' },
        { status: 'archived' },
        { page: '2' },
      ];
      for (const params of views) {
        const err = (await callPage(params).then(
          () => null,
          (e: unknown) => e,
        )) as { digest?: string } | null;
        expect(err?.digest).toMatch(/^NEXT_REDIRECT;[^;]*;\/dashboard;/);
      }
      await flush();
      expect(m.listDistinctRacks).not.toHaveBeenCalled();
      expect(m.savedViewsList).not.toHaveBeenCalled();
      expect(m.loadInventoryList).not.toHaveBeenCalled();
      expect(m.loadInventoryDataset).not.toHaveBeenCalled();
      expect(m.loadInventoryLookups).not.toHaveBeenCalled();
      expect(m.inventoryList).not.toHaveBeenCalled();
      expect(m.listPlanRows).not.toHaveBeenCalled();
      expect(m.tableProps).not.toHaveBeenCalled();
      expect(unhandled).toEqual([]);
    },
  );

  it.each(['manager', 'staff', 'viewer'] as const)(
    'a %s with the defaults of their role gets the list',
    async (role) => {
      signedInAs(role);
      render(await callPage());
      expect(m.tableProps).toHaveBeenCalled();
    },
  );

  it('the racks read still starts beside the table, not after the question', async () => {
    signedInAs('manager');
    const racks = deferred<string[]>();
    h.racksGate = racks.promise;
    const page = callPage();
    await flush();
    expect(events).toContain('racks:start');
    expect(events).not.toContain('racks:end');
    expect(events).toEqual(expect.arrayContaining(['savedViews:start', 'dataset:start']));
    racks.resolve(['1-A']);
    render(await page);
  });
});

/**
 * B96: a staff member with no warehouse could not add a book, yet Books
 * offered + New book and Add your first book, whose page then only said so
 * (the Items page already hid its buttons). A failed access read keeps them.
 */
describe('Books page: no add buttons for staff with no warehouse', () => {
  const NONE = {
    blocked: true as const,
    reason: 'none' as const,
    message:
      'You have no assigned warehouses. An admin can adjust warehouse access from the Team page.',
  };

  it('staff with no warehouse: no + New book, no Bulk ISBN import, and the table cannot create', async () => {
    h.role = 'staff';
    h.pageWarehouse = NONE;
    const { container } = render(await callPage());
    expect(container.querySelector('a[href="/dashboard/books/new"]')).toBeNull();
    expect(container.querySelector('a[href="/dashboard/books/import"]')).toBeNull();
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canCreate: false });
  });

  it('staff with no warehouse and an empty list: "No books yet" without the add action', async () => {
    h.role = 'staff';
    h.liveExtra = { items: [], total: 0, valueOnHand: 0 };
    h.pageWarehouse = NONE;
    render(await callPage());
    const props = m.emptyStateProps.mock.calls[0]![0] as { title: string; cta?: unknown };
    expect(props.title).toBe('No books yet');
    expect(props.cta).toBeUndefined();
  });

  it('staff with a warehouse keep every add button', async () => {
    h.role = 'staff';
    const { container } = render(await callPage());
    expect(container.querySelector('a[href="/dashboard/books/new"]')).not.toBeNull();
    expect(container.querySelector('a[href="/dashboard/books/import"]')).not.toBeNull();
  });

  it('a failed access read keeps the buttons (the page behind them says so)', async () => {
    h.role = 'staff';
    h.pageWarehouse = {
      blocked: true,
      reason: 'unreadable',
      message: "We couldn't check your warehouse access. Try again in a moment.",
    };
    const { container } = render(await callPage());
    expect(container.querySelector('a[href="/dashboard/books/new"]')).not.toBeNull();
  });
});

describe('Books page: a view past the web cap and the paged read', () => {
  afterEach(() => {
    keysetH.try = () => null;
  });

  it('with the paged read answering nothing: today fixed slices, no pager props', async () => {
    const spy = vi.fn(() => null);
    keysetH.try = spy;
    h.role = 'staff';
    render(await callPage({ q: 'zzqqxx' }));
    expect(spy).toHaveBeenCalledTimes(1);
    const props = m.tableProps.mock.calls[0]![0] as Record<string, unknown>;
    expect(props.pagedRead ?? null).toBeNull();
  });

  it('with a paged answer: the table gets the pager info', async () => {
    keysetH.try = vi.fn(async () => ({
      mode: 'plain',
      ceiling: 10000,
      total: 12000,
      next: 'c1',
      rows: [{ ...BOOK, id: 'bk-9' }],
      trends: {},
      elsewhereUnavailable: false,
    }));
    h.role = 'staff';
    render(await callPage({ q: 'zzqqxx' }));
    const props = m.tableProps.mock.calls[0]![0] as Record<string, unknown>;
    expect(props.pagedRead).toMatchObject({ mode: 'plain', total: 12000 });
  });

  it('a plan that FAILED to read (not a list over the cap) keeps fixed slices and never asks the paged read', async () => {
    const spy = vi.fn(async () => null);
    keysetH.try = spy;
    h.role = 'staff';
    h.listTotal = 3000;
    m.listPlanRows.mockImplementation(() => Promise.reject(new Error('scan failed')));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(await callPage({ q: 'zzqqxx' }));
    expect(spy).not.toHaveBeenCalled();
  });

  it('a sort the paged read does not offer keeps fixed slices', async () => {
    const spy = vi.fn(async () => null);
    keysetH.try = spy;
    h.role = 'staff';
    render(await callPage({ q: 'zzqqxx', sort: 'created_desc' }));
    expect(spy).not.toHaveBeenCalled();
  });
});
