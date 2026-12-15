import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { classicMarkup, glassOnlyElements } from '@/test/classic-parity';

/**
 * The Items page starts its table's reads in the SAME Promise.all as the
 * header, not after it.
 *
 * The table used to be a child Server Component, which React only renders
 * once the page function has returned, i.e. after the racks RPC: every row
 * read queued behind one more Supabase round trip on each Dashboard ->
 * Inventory click, while calls to Supabase stall 1-8 s on 3-5% of weekday
 * calls (logs, 2026-09-22). These tests hold the header's racks read open and
 * check that the table's reads have already started; they also pin what must
 * NOT move: shared-cache reads wait for the org context and the role gate,
 * the instant dataset stays an unawaited promise created after the rows, and
 * every early promise's rejection is observed.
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
  ctxGate: null as null | Promise<void>,
  racksGate: null as null | Promise<string[]>,
  datasetGate: null as null | Promise<unknown>,
  listGate: null as null | Promise<void>,
  filter: null as string | null,
  savedViewsError: null as null | Error,
  listTotal: 2,
  /** Overrides the staff/viewer access answer (null: the default one). */
  access: null as null | Record<string, unknown>,
  /** Makes the request-cached warehouse NAME read report a failure. */
  namesFailed: false,
  /** Extra fields on the live list's answer (0371: elsewhere figures). */
  liveExtra: null as null | Record<string, unknown>,
  /** The live path's placementBreakdown answer. */
  placementMap: null as null | Map<string, unknown[]>,
  /** listPlanRows' answer (null: the view is over the cap, fixed pages). */
  planRows: null as null | { rows: unknown[]; total: number; valueOnHand: number },
  /** The request's cookies (the Table / Grid choice, redesign P3.2). */
  cookies: {} as Record<string, string>,
  /** forcedWarehouseForPage's answer (B96). */
  pageWarehouse: { blocked: false, forced: null } as
    | { blocked: false; forced: string | null }
    | { blocked: true; reason: 'none' | 'unreadable'; message: string },
}));

const m = vi.hoisted(() => ({
  requireOrgContext: vi.fn(),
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
  getWarehouseAccess: vi.fn(),
  getWarehousesForRequest: vi.fn(),
  loadCountingUnitsForOrg: vi.fn(),
  tableProps: vi.fn(),
  emptyStateProps: vi.fn(),
  noticeProps: vi.fn(),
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

vi.mock('@/components/ui/archive-view-toggle', () => ({ ArchiveViewToggle: () => null }));
vi.mock('@/components/inventory/rack-filter-dropdown', () => ({ RackFilterDropdown: () => null }));
vi.mock('@/components/ui/button', () => ({
  Button: ({ children }: { children: unknown }) => children,
}));
vi.mock('@/components/dashboard/scoped-warehouse-notice', () => ({
  ScopedWarehouseNotice: (props: Record<string, unknown>) => {
    m.noticeProps(props);
    return null;
  },
}));
vi.mock('@/components/inventory/clear-warehouse-filter-button', () => ({
  ClearWarehouseFilterButton: () => null,
}));
vi.mock('@/components/onboarding/page-tour', () => ({ PageTour: () => null }));
vi.mock('@/components/onboarding/tour-sample-item', () => ({ TourSampleItem: () => null }));
vi.mock('@/components/perf/perf-useful', () => ({
  PerfUseful: ({ children }: { children: unknown }) => children,
}));
vi.mock('@/components/ui/empty-state', () => ({
  EmptyState: (props: Record<string, unknown>) => {
    m.emptyStateProps(props);
    return null;
  },
}));
vi.mock('@/components/inventory/inventory-table', () => ({
  InventoryTable: (props: Record<string, unknown>) => {
    m.tableProps(props);
    return null;
  },
}));

vi.mock('next/navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('next/navigation')>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock('@/lib/auth/session', () => ({ requireOrgContext: m.requireOrgContext }));
// The request's cookies: the Items list reads its Table / Grid choice there.
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) =>
      h.cookies[name] === undefined ? undefined : { name, value: h.cookies[name] },
    getAll: () => Object.entries(h.cookies).map(([name, value]) => ({ name, value })),
    set: () => {},
  }),
}));
vi.mock('@/lib/nav-labels', () => ({ effectiveNavLabel: vi.fn(async () => 'Inventory') }));
vi.mock('@/lib/warehouse-filter', () => ({
  getActiveWarehouseFilter: vi.fn(async () => h.filter),
}));
vi.mock('@/lib/auth/warehouse', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/warehouse')>()),
  getWarehouseAccess: m.getWarehouseAccess,
}));
vi.mock('@/lib/auth/page-warehouse', () => ({
  forcedWarehouseForPage: vi.fn(async () => h.pageWarehouse),
}));
vi.mock('@/lib/dashboard/request-cache', () => ({
  getWarehousesForRequest: m.getWarehousesForRequest,
  // The same cached read with its outcome kept; answered from the list mock
  // so every assertion on that mock still holds.
  readWarehousesForRequest: async (organizationId: string) =>
    h.namesFailed
      ? { rows: [], failed: true }
      : { rows: await m.getWarehousesForRequest(organizationId), failed: false },
  getModulesForRequest: vi.fn(async () => new Set(['orders'])),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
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

vi.mock('@/server/loaders/inventory-list', async () => {
  const core = await import('@stockpilot/core');
  return {
    ALL_WAREHOUSES_KEY: '__all__',
    // Same rule as the real gate (loaders/inventory-list.ts).
    canUseSharedInventoryCaches: (ctx: { role: string }) =>
      core.isManagerOrAbove(ctx.role as never) && core.can(ctx as never, 'items:read'),
    // The tests use {} (the default view) and { sort } (a deep link).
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
      placementBreakdown: vi.fn(async () => h.placementMap ?? new Map()),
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
  SavedViewsService: {
    forCurrentUser: vi.fn(async () => ({ list: m.savedViewsList })),
  },
}));
vi.mock('@/server/services/size-run-display', () => ({
  loadCountingUnits: vi.fn(async () => ({})),
  loadCountingUnitsForOrg: m.loadCountingUnitsForOrg,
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

import { effectivePermissions, ELSEWHERE_UNAVAILABLE_NOTE } from '@stockpilot/core';

import { AccountStatusUnavailableError } from '@/lib/auth/account-status';
import { getModulesForRequest } from '@/lib/dashboard/request-cache';
import { createClient } from '@/lib/supabase/server';

import InventoryPage from './page';

const ROW = {
  id: 'item-1',
  name: 'Chromebook',
  sku: 'CB-1',
  status: 'active',
  quantity_on_hand: 5,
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
  h.pageWarehouse = { blocked: false, forced: null };
  h.role = 'manager';
  h.ctxGate = null;
  h.racksGate = null;
  h.datasetGate = null;
  h.listGate = null;
  h.filter = null;
  h.savedViewsError = null;
  h.listTotal = 2;
  h.access = null;
  h.namesFailed = false;
  h.liveExtra = null;
  h.placementMap = null;

  m.requireOrgContext.mockImplementation(() =>
    logged('ctx', async () => {
      if (h.ctxGate) await h.ctxGate;
      return { organizationId: 'org-1', userId: 'u-1', role: h.role };
    }),
  );
  m.listDistinctRacks.mockImplementation(() =>
    logged('racks', async () => (h.racksGate ? h.racksGate : ['1-A'])),
  );
  m.savedViewsList.mockImplementation(() =>
    logged('savedViews', async () => {
      if (h.savedViewsError) throw h.savedViewsError;
      return [{ id: 'v1' }];
    }),
  );
  m.loadInventoryList.mockImplementation(() =>
    logged('list', async () => {
      if (h.listGate) await h.listGate;
      return {
        items: h.listTotal ? [ROW] : [],
        total: h.listTotal,
        valueOnHand: 10,
        ...LOOKUPS,
        trends: {},
        placement: {},
        expectedCount: 0,
      };
    }),
  );
  m.resolveInventoryListImages.mockImplementation((_org: string, items: unknown[]) =>
    logged('images', async () => items),
  );
  m.loadInventoryDataset.mockImplementation(() =>
    logged('dataset', async () => (h.datasetGate ? h.datasetGate : null)),
  );
  m.loadInventoryLookups.mockImplementation(async () => LOOKUPS);
  m.charterLabels.mockImplementation(async () => []);
  m.loadInventoryTrendBuckets.mockImplementation(async () => ({}));
  m.inventoryList.mockImplementation(() =>
    logged('liveList', async () => ({
      items: h.listTotal ? [ROW] : [],
      total: h.listTotal,
      valueOnHand: 10,
      ...(h.liveExtra ?? {}),
    })),
  );
  h.planRows = null;
  m.listPlanRows.mockImplementation(() => logged('planRows', async () => h.planRows));
  m.forOrgAsMember.mockResolvedValue(new Map());
  m.byItemIds.mockResolvedValue(new Map());
  m.getWarehouseAccess.mockImplementation(() =>
    logged(
      'access',
      async () =>
        h.access ?? {
          hasAllAccess: ['owner', 'admin', 'manager'].includes(h.role),
          readableIds: ['wh-1'],
          writableIds: ['wh-1'],
          primaryWarehouseId: 'wh-1',
        },
    ),
  );
  m.getWarehousesForRequest.mockImplementation(() =>
    logged('warehouses', async () => [{ id: 'wh-1', name: 'North' }]),
  );
  m.loadCountingUnitsForOrg.mockImplementation(() => logged('units', async () => ({})));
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
  return InventoryPage({ searchParams: Promise.resolve(params) });
}

/**
 * B97 part 1: the table's charter lookup also names the archived and inactive
 * charters (marked with their status), so a record tagged to one is no longer
 * called "Generic"; the Charter filter (`charters`) keeps the active ones.
 */
describe('Items page: the Charter cell names archived charters (B97)', () => {
  const ACTIVE = { id: 'ch-1', name: 'North Campus', code: 'NC' };
  const ARCHIVED = { id: 'ch-9', name: 'Old Campus', code: 'OC', status: 'archived' as const };
  const charterLookup = () =>
    (m.tableProps.mock.calls[0]![0] as { lookups: { charters: Map<string, unknown> } }).lookups
      .charters;

  it('manager, default view: from the cached lookups', async () => {
    const withCharters = { ...LOOKUPS, charters: [ACTIVE], unlistedCharters: [ARCHIVED] };
    m.loadInventoryList.mockImplementation(async () => ({
      items: [ROW],
      total: 1,
      valueOnHand: 10,
      ...withCharters,
      trends: {},
      placement: {},
      expectedCount: 0,
    }));
    render(await callPage());
    expect(charterLookup().get('ch-9')).toEqual({
      name: 'Old Campus',
      code: 'OC',
      status: 'archived',
    });
    expect(charterLookup().get('ch-1')).toEqual({ name: 'North Campus', code: 'NC' });
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ charters: [ACTIVE] });
  });

  it('a deep link (the awaited instant table): from the cached lookups', async () => {
    m.loadInventoryLookups.mockImplementation(async () => ({
      ...LOOKUPS,
      charters: [ACTIVE],
      unlistedCharters: [ARCHIVED],
    }));
    h.datasetGate = Promise.resolve({ items: [ROW], placement: {} });
    render(await callPage({ sort: 'name_asc' }));
    expect(m.tableProps.mock.calls[0]![0]).toHaveProperty('instant');
    expect(charterLookup().get('ch-9')).toMatchObject({ status: 'archived' });
    // The Charter filter keeps offering active charters only.
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ charters: [ACTIVE] });
  });

  it("staff, live path: from the member's own read of the archived and inactive charters", async () => {
    h.role = 'staff';
    m.charterLabels.mockImplementation(async () => [ARCHIVED]);
    render(await callPage());
    expect(m.charterLabels).toHaveBeenCalledWith({ exceptActive: true });
    expect(charterLookup().get('ch-9')).toMatchObject({ name: 'Old Campus', status: 'archived' });
  });

  it('staff, live path: a failed label read names none, and the page still renders', async () => {
    h.role = 'staff';
    m.charterLabels.mockImplementation(async () => {
      throw new Error('statement timeout');
    });
    render(await callPage());
    expect(m.tableProps).toHaveBeenCalledTimes(1);
    expect(charterLookup().has('ch-9')).toBe(false);
  });
});

describe('Items page: the table starts with the header, not after it', () => {
  it('manager, default view: saved views, the cached list and image signing start while the racks read is still open', async () => {
    const racks = deferred<string[]>();
    h.racksGate = racks.promise;

    const page = callPage();
    await flush();

    expect(events).toContain('racks:start');
    expect(events).not.toContain('racks:end');
    expect(events).toEqual(
      expect.arrayContaining(['savedViews:start', 'list:start', 'list:end', 'images:start']),
    );

    racks.resolve(['1-A']);
    render(await page);
    expect(events.indexOf('list:start')).toBeLessThan(events.indexOf('racks:end'));
    // The org's counting units (the server-mode render's last read) overlap
    // the rows instead of following them.
    expect(events.indexOf('units:start')).toBeLessThan(events.indexOf('list:end'));
    expect(m.tableProps).toHaveBeenCalledTimes(1);
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({
      savedViews: [{ id: 'v1' }],
      total: 2,
      currentUserId: 'u-1',
      canStartOrder: true,
    });
  });

  it('staff, live path: the RLS-scoped list starts while the racks read is open; no shared cache is read', async () => {
    h.role = 'staff';
    const racks = deferred<string[]>();
    h.racksGate = racks.promise;

    const page = callPage();
    await flush();

    expect(events).not.toContain('racks:end');
    expect(events).toEqual(expect.arrayContaining(['savedViews:start', 'liveList:start']));

    racks.resolve([]);
    render(await page);
    expect(m.loadInventoryList).not.toHaveBeenCalled();
    expect(m.loadInventoryDataset).not.toHaveBeenCalled();
    expect(m.loadInventoryLookups).not.toHaveBeenCalled();
    expect(m.loadInventoryTrendBuckets).not.toHaveBeenCalled();
    expect(m.tableProps).toHaveBeenCalledTimes(1);
  });

  // ═══ STOCK IN OTHER WAREHOUSES (0371), as the page wires it ═══
  // Each of these fails if the page stops doing its part: the list must ask
  // for the hidden stock, the table must get the "In other warehouses" row,
  // and a failed read must be said above the table.
  it('staff: the live list asks for the stock in other warehouses (withElsewhere)', async () => {
    h.role = 'staff';
    render(await callPage());
    expect(m.inventoryList).toHaveBeenCalledTimes(1);
    expect(m.inventoryList.mock.calls[0]![0]).toMatchObject({ withElsewhere: true });
  });

  it('staff: the table gets an "In other warehouses" row, and the rows add up to on hand', async () => {
    h.role = 'staff';
    h.liveExtra = { items: [{ ...ROW, elsewhere_quantity: 3 }] };
    h.placementMap = new Map([
      ['item-1', [{ locationId: 'loc-1a', label: '1-A', kind: 'rack', quantity: 2 }]],
    ]);
    render(await callPage());
    const rows = m.tableProps.mock.calls[0]![0].items as Array<{
      rowKey: string;
      line_quantity: number;
      placement_label: string | null;
      placement_kind?: string;
    }>;
    expect(
      rows.map((r) => [r.rowKey, r.line_quantity, r.placement_label, r.placement_kind]),
    ).toEqual([
      ['item-1:loc-1a', 2, '1-A', 'rack'],
      ['item-1:elsewhere', 3, 'In other warehouses', 'elsewhere'],
    ]);
    expect(rows.reduce((sum, r) => sum + r.line_quantity, 0)).toBe(ROW.quantity_on_hand);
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

  it('the scoped-warehouse line carries the placement sentence on the Items page', async () => {
    h.role = 'staff';
    render(await callPage());
    expect(m.noticeProps).toHaveBeenCalledWith(expect.objectContaining({ placementNote: true }));
  });

  it('shared-cache reads wait for the org context (and its role gate)', async () => {
    const ctx = deferred<void>();
    h.ctxGate = ctx.promise;

    const page = callPage();
    await flush();
    expect(m.loadInventoryList).not.toHaveBeenCalled();
    expect(m.loadInventoryDataset).not.toHaveBeenCalled();

    ctx.resolve();
    render(await page);
    expect(events.indexOf('list:start')).toBeGreaterThan(events.indexOf('ctx:end'));
  });

  it('manager: the section awaits no warehouse read (no cookie filter)', async () => {
    render(await callPage());
    expect(m.getWarehouseAccess).not.toHaveBeenCalled();
    expect(m.getWarehousesForRequest).not.toHaveBeenCalled();
  });

  it('manager with a warehouse filter: the loader is keyed by it and the table is told', async () => {
    h.filter = 'wh-1';
    render(await callPage());
    expect(m.loadInventoryList).toHaveBeenCalledWith('org-1', 'wh-1', 'items');
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ activeWarehouseId: 'wh-1' });
  });

  it('staff: the scoped-warehouse note still reaches the empty state', async () => {
    h.role = 'staff';
    h.listTotal = 0;
    render(await callPage());
    expect(m.getWarehouseAccess).toHaveBeenCalled();
    expect(m.emptyStateProps).toHaveBeenCalledTimes(1);
    expect(m.emptyStateProps.mock.calls[0]![0].description).toContain("You're viewing North only.");
  });

  describe('staff empty state: a lookup that FAILED is never "no assigned warehouses"', () => {
    const emptyState = () =>
      m.emptyStateProps.mock.calls[0]![0] as { title: string; description: string };

    it('unreadable access: says it could not load, and a reload retries', async () => {
      h.role = 'staff';
      h.listTotal = 0;
      h.access = {
        readableIds: [],
        writableIds: [],
        hasAllAccess: false,
        primaryWarehouseId: null,
        unreadable: true,
      };
      render(await callPage());
      expect(m.emptyStateProps).toHaveBeenCalledTimes(1);
      expect(emptyState().title).toBe("Couldn't load your warehouse access");
      expect(emptyState().description).toBe(
        "Your items can't be listed without it. Refresh the page to try again.",
      );
      expect(emptyState().description).not.toContain('no assigned warehouses');
    });

    it('a lookup that succeeded and found none still says "no assigned warehouses"', async () => {
      h.role = 'staff';
      h.listTotal = 0;
      h.access = {
        readableIds: [],
        writableIds: [],
        hasAllAccess: false,
        primaryWarehouseId: null,
      };
      render(await callPage());
      expect(emptyState().title).toBe('No items yet');
      expect(emptyState().description).toContain('You have no assigned warehouses.');
    });

    // N18: a viewer (or staffer) set to "all warehouses" whose assignment rows
    // are missing reads no items, because item reads go by the rows (0280). The
    // empty list used to say only that nothing had been added; it now also says
    // the person has no assigned warehouses. Who reads what is unchanged.
    it.each(['viewer', 'staff'])(
      'a %s on all warehouses with no assignment rows is told about their warehouse access',
      async (role) => {
        h.role = role;
        h.listTotal = 0;
        h.access = {
          readableIds: [],
          writableIds: [],
          hasAllAccess: true,
          primaryWarehouseId: null,
        };
        render(await callPage());
        expect(emptyState().title).toBe('No items yet');
        // The line stands alone: the false "No items have been added" and the
        // offer to add a first item are not shown to this member.
        expect(emptyState().description).toBe(
          'You have no assigned warehouses. An admin can adjust warehouse access from the Team page.',
        );
        expect(emptyState().description).not.toContain('No items have been added');
        expect(emptyState().description).not.toContain('Add your first item');
        expect((m.emptyStateProps.mock.calls[0]![0] as { cta?: unknown }).cta).toBeUndefined();
      },
    );

    it('a staffer with no flag and no rows is told the same, alone, with no add button', async () => {
      h.role = 'staff';
      h.listTotal = 0;
      h.access = { readableIds: [], writableIds: [], hasAllAccess: false, primaryWarehouseId: null };
      render(await callPage());
      expect(emptyState().description).toBe(
        'You have no assigned warehouses. An admin can adjust warehouse access from the Team page.',
      );
      expect((m.emptyStateProps.mock.calls[0]![0] as { cta?: unknown }).cta).toBeUndefined();
    });

    it('a staffer who has a warehouse and an empty list still gets the add button', async () => {
      h.role = 'staff';
      h.listTotal = 0;
      render(await callPage());
      expect((m.emptyStateProps.mock.calls[0]![0] as { cta?: unknown }).cta).toBeDefined();
    });

    it('a viewer on all warehouses WITH assignment rows gets no warehouse sentence', async () => {
      h.role = 'viewer';
      h.listTotal = 0;
      h.access = {
        readableIds: ['wh-1'],
        writableIds: [],
        hasAllAccess: true,
        primaryWarehouseId: 'wh-1',
      };
      render(await callPage());
      expect(emptyState().description).not.toContain('no assigned warehouses');
    });

    it('a failed NAME read, for a staffer who has a warehouse, names none and claims none', async () => {
      h.role = 'staff';
      h.listTotal = 0;
      h.namesFailed = true;
      render(await callPage());
      expect(emptyState().description).toContain(
        "You're viewing only the warehouses assigned to you.",
      );
      expect(emptyState().description).not.toContain('no assigned warehouses');
    });
  });

  it('first rows first: the page resolves while the instant dataset is still loading, and the dataset starts after the rows', async () => {
    h.datasetGate = new Promise(() => {}); // never settles
    render(await callPage());

    const props = m.tableProps.mock.calls[0]![0] as { instantPromise?: unknown };
    expect(props.instantPromise).toBeInstanceOf(Promise);
    expect(events.indexOf('dataset:start')).toBeGreaterThan(events.indexOf('list:end'));
    expect(events.indexOf('dataset:start')).toBeGreaterThan(events.indexOf('images:end'));
    expect(events).not.toContain('dataset:end');
  });

  it('default view: the planned page-1 numbers reach the table together with the streamed dataset', async () => {
    const firstPage = {
      pageCount: 2,
      pageItemCount: 1,
      distinctSkus: 2,
      placementRows: 2,
      skuItemRowCounts: [],
    };
    m.loadInventoryList.mockImplementation(async () => ({
      items: [ROW],
      total: 2,
      valueOnHand: 10,
      ...LOOKUPS,
      trends: {},
      placement: {},
      expectedCount: 0,
      firstPage,
    }));
    h.datasetGate = new Promise(() => {}); // never settles
    render(await callPage());
    const props = m.tableProps.mock.calls[0]![0] as {
      firstPage?: unknown;
      instantPromise?: unknown;
    };
    expect(props.instantPromise).toBeInstanceOf(Promise);
    expect(props.firstPage).toEqual(firstPage);
  });

  it('staff and deep links get no planned page (server mode, or the awaited dataset)', async () => {
    h.role = 'staff';
    render(await callPage());
    expect((m.tableProps.mock.calls[0]![0] as { firstPage?: unknown }).firstPage).toBeUndefined();

    m.tableProps.mockClear();
    h.role = 'manager';
    h.datasetGate = Promise.resolve({ items: [ROW], placement: {} });
    render(await callPage({ sort: 'name_asc' }));
    const props = m.tableProps.mock.calls[0]![0] as { firstPage?: unknown; instant?: unknown };
    expect(props).toHaveProperty('instant');
    expect(props.firstPage).toBeUndefined();
  });

  it('a deep link takes the awaited instant branch and starts no org-wide counting-units read', async () => {
    h.datasetGate = Promise.resolve({ items: [ROW], placement: {} });
    // A sort deep link: not the default view, and it filters nothing out.
    render(await callPage({ sort: 'name_asc' }));
    expect(m.loadCountingUnitsForOrg).not.toHaveBeenCalled();
    expect(m.tableProps.mock.calls[0]![0]).toHaveProperty('instant');
  });

  it('every early rejection is observed: racks and saved views both failing leave nothing unhandled', async () => {
    const racks = deferred<string[]>();
    const list = deferred<void>();
    h.racksGate = racks.promise;
    h.listGate = list.promise;
    h.savedViewsError = new Error('saved views down');

    const page = callPage();
    // Saved views have failed and nothing awaits them yet: the section is
    // still waiting on the rows. Macrotasks pass here, so an unobserved
    // rejection would be reported.
    await flush();
    expect(events).toContain('savedViews:error');
    racks.reject(new Error('racks down'));
    // Re-pinned by fix/n152-inpage-failed-reads (2026-12-11; was: page.catch(() => {}) then rejects.toThrow('racks down') before list.resolve(), and the next test was 'a saved-views failure alone still fails the page, as before' with rejects.toThrow('saved views down')): a failed racks or saved-views read is the page's own failed panel now (N152) and the page waits for both reads, so main's two lines below describe the old order; the next/navigation and @/lib/auth/warehouse mocks keep the real modules because the panel reads the router and readInPage tells a refusal by its class.

    // The section finishes after the page has already failed, and throws on
    // its saved views: Promise.all observed it from the start.
    list.resolve();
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
    expect(getByRole('heading', { level: 1 }).textContent).toBe('Inventory');
    const panel = container.querySelector('[data-state-kind="failed"]');
    expect(panel?.textContent).toContain("We couldn't load items");
    expect(m.tableProps).not.toHaveBeenCalled();
  });

  it('a failed live list read (staff) shows the failed panel under the page title', async () => {
    h.role = 'staff';
    m.inventoryList.mockImplementation(() => Promise.reject(new Error('relation unreadable')));
    const { container, getByRole } = render(await callPage());
    expect(getByRole('heading', { level: 1 }).textContent).toBe('Inventory');
    expect(container.querySelector('[data-state-kind="failed"]')).not.toBeNull();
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

  it('the instant dataset failing keeps the server path (no failed panel)', async () => {
    m.loadInventoryDataset.mockImplementation(() => Promise.reject(new Error('dataset down')));
    const { container } = render(await callPage({ sort: 'name_asc' }));
    expect(container.querySelector('[data-state-kind="failed"]')).toBeNull();
    expect(m.tableProps).toHaveBeenCalledTimes(1);
    expect(m.tableProps.mock.calls[0]![0]).not.toHaveProperty('instant');
  });
});

/**
 * The Archived view's "Auto-archived only" chip (?auto=1) narrows the list to
 * items the zero-stock job archived (review 2026-10-05). A view it leaves empty
 * is the table's own "No items match your filters." row, with the chip still
 * there to switch off, as when it is switched on in the app; it used to be
 * "No items yet" with an offer to add a first item. The live path (staff) gets
 * the same answer as the cached one (page.first-paint.test.tsx probes that).
 */
describe('Items page: a zero Auto-archived only view', () => {
  it.each<Record<string, string>>([{ status: 'archived', auto: '1' }, { auto: '1' }])(
    'staff, %o: the table with nothing in it, not an empty state',
    async (params) => {
      h.role = 'staff';
      h.listTotal = 0;
      render(await callPage(params));
      expect(m.emptyStateProps).not.toHaveBeenCalled();
      expect(m.tableProps).toHaveBeenCalledTimes(1);
      expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ total: 0 });
    },
  );
});

/**
 * Grouping walk 2026-10-20 (W4 no-match): a Category filter that leaves no
 * item showed the table's "No items match your filters." with its filters only
 * in instant mode right after the tick. A reload or a pasted address (the
 * manager's awaited instant branch) and staff and viewers (the live path) got
 * "No items yet" with an offer to add a first item and no filter bar, so the
 * filter could be neither seen nor undone; a search, a stock view or the
 * Expected chip had page-level states without the bar too. Every view a filter
 * leaves empty is now the table, whose no-match state keeps the bar; "No items
 * yet" is only for a list with nothing in it and no filter at all.
 */
describe('Items page: a filter that leaves nothing is the table, with its filters', () => {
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
    ['the Discontinued view', { status: 'discontinued' }],
    ["a saved view's search and sort", { q: 'Grade 2', sort: 'name_asc' }],
  ];

  describe.each(['staff', 'viewer'])('%s (server mode)', (role) => {
    it.each(FILTERED)(
      '%s: the table with nothing in it, never an empty state',
      async (_l, params) => {
        h.role = role;
        h.listTotal = 0;
        render(await callPage(params));
        expect(m.emptyStateProps).not.toHaveBeenCalled();
        expect(m.tableProps).toHaveBeenCalledTimes(1);
        expect(m.tableProps.mock.calls[0]![0]).toMatchObject({
          total: 0,
          items: [],
          // The search box holds the search (the table's own initial value).
          initialQuery: params.q,
        });
      },
    );
  });

  // Integrator decision 1 (2026-10-20): the table now says what this page said
  // for a search, a stock view or the Expected chip on its own, and the page
  // hands it the warehouse-scope sentence it added to those messages.
  it.each<[string, Record<string, string>]>([
    ['a search', { q: 'zzqqxx' }],
    ['Low + critical', { stock: 'low' }],
    ['the Expected chip', { expected: '1' }],
  ])(
    "staff, %s that leaves nothing: the table gets the page's warehouse-scope sentence",
    async (_l, params) => {
      h.role = 'staff';
      h.listTotal = 0;
      render(await callPage(params));
      expect(m.emptyStateProps).not.toHaveBeenCalled();
      expect(m.tableProps.mock.calls[0]![0]).toMatchObject({
        emptyNote:
          "You're viewing North only. An admin can adjust warehouse access from the Team page.",
      });
    },
  );

  // Review of batch D (2026-10-20): an Asset, Consumable or Book type (?type=,
  // kept by a saved view) is a narrowing; the table names it as a chip.
  it.each(['asset', 'consumable', 'book'])(
    'staff, ?type=%s with nothing of that type: the table, never "No items yet"',
    async (type) => {
      h.role = 'staff';
      h.listTotal = 0;
      render(await callPage({ type }));
      expect(m.emptyStateProps).not.toHaveBeenCalled();
      expect(m.tableProps).toHaveBeenCalledTimes(1);
      expect(m.inventoryList).toHaveBeenCalledWith(expect.objectContaining({ itemType: type }));
    },
  );

  it.each(['product', 'all'])(
    'staff, ?type=%s and an empty list: "No items yet", as before',
    async (type) => {
      h.role = 'staff';
      h.listTotal = 0;
      render(await callPage({ type }));
      expect(m.tableProps).not.toHaveBeenCalled();
      expect(m.emptyStateProps.mock.calls[0]![0]).toMatchObject({ title: 'No items yet' });
    },
  );

  it('manager: no warehouse-scope sentence (all access), in either branch', async () => {
    render(await callPage({ q: 'zzqqxx' }));
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ emptyNote: null });
    m.tableProps.mockClear();
    h.datasetGate = Promise.resolve({ items: [ROW], placement: {} });
    render(await callPage({ q: 'zzqqxx' }));
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ emptyNote: null });
  });

  it.each(FILTERED)(
    'manager, reloaded or pasted (the awaited instant branch), %s: the table, never an empty state',
    async (_l, params) => {
      h.datasetGate = Promise.resolve({ items: [ROW], placement: {} });
      render(await callPage(params));
      expect(m.emptyStateProps).not.toHaveBeenCalled();
      expect(m.tableProps).toHaveBeenCalledTimes(1);
      const props = m.tableProps.mock.calls[0]![0] as Record<string, unknown>;
      expect(props).toHaveProperty('instant');
      expect(props).toMatchObject({ total: 0, initialQuery: params.q });
    },
  );

  it.each<[string, Record<string, string>]>([
    ['no address', {}],
    ['a sort', { sort: 'name_asc' }],
    ['a page', { page: '2' }],
    ['the Active view', { status: 'active' }],
    ['an all-whitespace search', { q: '   ' }],
  ])(
    'staff, an empty list with %s: "No items yet" and its add action, as before',
    async (_l, params) => {
      h.role = 'staff';
      h.listTotal = 0;
      render(await callPage(params));
      expect(m.tableProps).not.toHaveBeenCalled();
      expect(m.emptyStateProps).toHaveBeenCalledTimes(1);
      expect(m.emptyStateProps.mock.calls[0]![0]).toMatchObject({
        title: 'No items yet',
        cta: { label: 'Add your first item', href: '/dashboard/inventory/new' },
      });
    },
  );

  it('viewer, an empty list and no filter: "No items yet" without an add action, as before', async () => {
    h.role = 'viewer';
    h.listTotal = 0;
    render(await callPage());
    expect(m.tableProps).not.toHaveBeenCalled();
    const props = m.emptyStateProps.mock.calls[0]![0] as {
      title: string;
      description: string;
      cta?: unknown;
    };
    expect(props.title).toBe('No items yet');
    expect(props.description).toContain('No items have been added to this organization yet.');
    expect(props.cta).toBeUndefined();
  });

  it('manager, a deep link to an empty list with only a sort: "No items yet", as before', async () => {
    h.datasetGate = Promise.resolve({ items: [], placement: {} });
    render(await callPage({ sort: 'name_asc' }));
    expect(m.tableProps).not.toHaveBeenCalled();
    expect(m.emptyStateProps.mock.calls[0]![0]).toMatchObject({ title: 'No items yet' });
  });

  it.each(['manager', 'staff'])(
    '%s, the Archived view with nothing archived and no filter: "No archived items", as before',
    async (role) => {
      h.role = role;
      h.listTotal = 0;
      h.datasetGate = Promise.resolve({ items: [ROW], placement: {} });
      render(await callPage({ status: 'archived' }));
      expect(m.tableProps).not.toHaveBeenCalled();
      expect(m.emptyStateProps.mock.calls[0]![0]).toMatchObject({
        title: 'No archived items',
        cta: { label: 'Back to active items', href: '/dashboard/inventory' },
      });
    },
  );

  describe('with a warehouse filter: "Nothing here in North" only when the search is the one filter', () => {
    /** A user-authed client whose HEAD count answers `count` (the count elsewhere). */
    const countReads = vi.fn();
    function countingClient(count: number) {
      // The query is the thenable, never the client (a thenable client would
      // be adopted by createClient's own promise).
      const q: Record<string, unknown> = {};
      for (const k of ['select', 'eq', 'is', 'or']) q[k] = () => q;
      q.then = (resolve: (v: unknown) => unknown) => resolve({ count, error: null });
      return {
        from: (table: string) => {
          countReads(table);
          return q;
        },
      };
    }

    afterEach(() => {
      vi.mocked(createClient).mockReset();
      countReads.mockReset();
    });

    it('a search that matches only in other warehouses still says so, with the way out', async () => {
      vi.mocked(createClient).mockResolvedValue(countingClient(3) as never);
      h.filter = 'wh-1';
      h.datasetGate = Promise.resolve({ items: [ROW], placement: {} });
      render(await callPage({ q: 'lanyard' }));
      expect(m.tableProps).not.toHaveBeenCalled();
      expect(m.emptyStateProps.mock.calls[0]![0]).toMatchObject({
        title: 'Nothing here in North',
        description: '3 items match in your other warehouses. This view is filtered to North.',
      });
    });

    it.each<[string, Record<string, string>]>([
      ['a Category', { cat: 'cat-empty' }],
      ['a search and a stock view', { q: 'lanyard', stock: 'low' }],
      ['the Expected chip', { expected: '1' }],
    ])(
      '%s: the table and its filters (the count elsewhere would leave that filter out)',
      async (_l, params) => {
        vi.mocked(createClient).mockResolvedValue(countingClient(3) as never);
        h.filter = 'wh-1';
        h.datasetGate = Promise.resolve({ items: [ROW], placement: {} });
        render(await callPage(params));
        expect(m.emptyStateProps).not.toHaveBeenCalled();
        expect(m.tableProps).toHaveBeenCalledTimes(1);
        expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ total: 0 });
        // Review of batch D (2026-10-20): and no round trip for a count the
        // page would throw away.
        expect(countReads).not.toHaveBeenCalled();
      },
    );

    it.each(['manager', 'staff'])(
      '%s: the count elsewhere is asked only when the hint can answer (the search alone, Active or All)',
      async (role) => {
        vi.mocked(createClient).mockResolvedValue(countingClient(3) as never);
        h.role = role;
        h.listTotal = 0;
        h.filter = 'wh-1';
        h.datasetGate = Promise.resolve({ items: [ROW], placement: {} });
        render(await callPage({ q: 'lanyard', status: 'all' }));
        expect(countReads).toHaveBeenCalledWith('inventory_items');
        expect(m.emptyStateProps.mock.calls[0]![0]).toMatchObject({
          title: 'Nothing here in North',
        });
      },
    );

    it.each<[string, Record<string, string>, string]>([
      ['the Archived view', { status: 'archived' }, 'No archived items'],
      ['a search on the Archived view', { status: 'archived', q: 'lanyard' }, ''],
      ['the Discontinued view', { status: 'discontinued' }, ''],
      ['an Asset type', { type: 'asset' }, ''],
    ])(
      "staff, %s with a warehouse filter: no count (it counts active products), the view's own state",
      async (_l, params, title) => {
        vi.mocked(createClient).mockResolvedValue(countingClient(3) as never);
        h.role = 'staff';
        h.listTotal = 0;
        h.filter = 'wh-1';
        render(await callPage(params));
        expect(countReads).not.toHaveBeenCalled();
        if (title) {
          // It used to say "Nothing here in North: 3 items match in your other
          // warehouses" for the active ones elsewhere.
          expect(m.emptyStateProps.mock.calls[0]![0]).toMatchObject({ title });
        } else {
          expect(m.emptyStateProps).not.toHaveBeenCalled();
          expect(m.tableProps).toHaveBeenCalledTimes(1);
        }
      },
    );
  });
});

// Phase 2 of the grouping brief (owner 2026-10-11, go to start 2026-10-12):
// a staff member's or viewer's page is planned group-aware over the whole
// filtered view (listPlanRows + planGroupAwarePage), so a size run is never
// split across their pages (the reported XS alone on page 2). The page reads
// exactly the planned page in full, in at most 100 ids per read, with the
// planned totals, and hands the table the plan; over the cap it keeps the
// fixed pages it always had.
describe('Items page: a staff page is planned group-aware', () => {
  const plain = (n: number) => ({
    id: `r${String(n).padStart(3, '0')}`,
    sku: `SKU-${n}`,
    name: `Item ${n}`,
    group_id: null,
    quantity_on_hand: 1,
    unit_cost: 1,
    reorder_point: 0,
    category_id: null,
    status: 'active',
    created_at: '2026-09-01T00:00:00Z',
    updated_at: new Date(Date.UTC(2026, 9, 1) - n * 120_000).toISOString(),
  });
  const tee = (size: string, minutes: number) => ({
    ...plain(0),
    id: `tee-${size}`,
    sku: `TEE-${size}`,
    name: `Limits Tee - ${size}`,
    updated_at: new Date(Date.UTC(2026, 9, 1) - minutes * 60_000).toISOString(),
  });
  const rowsFor = (filters: { ids?: string[] }) =>
    logged('liveList', async () => ({
      items: (filters.ids ?? []).map((id) => ({ ...ROW, id })),
      total: 1,
      valueOnHand: 0,
    }));

  it('staff: the reported XS is on page 1 with its sizes; the page reads exactly that page, with the planned totals', async () => {
    h.role = 'staff';
    const rows: unknown[] = [];
    for (let i = 1; i <= 60; i++) rows.push(plain(i));
    ['L', 'M', 'S', 'XL', 'XXL', 'XXXL', 'XXXXL'].forEach((s, i) => rows.push(tee(s, 12 + i * 2)));
    rows.push(tee('XS', 106));
    h.planRows = { rows, total: rows.length, valueOnHand: 68 };
    m.inventoryList.mockImplementation(rowsFor);
    render(await callPage());
    expect(m.inventoryList).toHaveBeenCalledTimes(1);
    const filters = m.inventoryList.mock.calls[0]![0] as {
      ids: string[];
      limit: number;
      offset: number;
      plannedTotals: unknown;
      withElsewhere: boolean;
    };
    expect(filters.ids).toEqual(expect.arrayContaining(['tee-XS', 'tee-L', 'tee-XXXXL']));
    expect(filters).toMatchObject({
      limit: filters.ids.length,
      offset: 0,
      plannedTotals: { total: 68, valueOnHand: 68 },
      withElsewhere: true,
    });
    const props = m.tableProps.mock.calls[0]![0] as {
      plannedPage: { page: number; pageIds: string[] };
      total: number;
      items: Array<{ id: string }>;
    };
    expect(props.plannedPage.page).toBe(1);
    expect(props.plannedPage.pageIds).toContain('tee-XS');
    expect(props.total).toBe(68);
    // The rows reach the table in the planned order.
    expect([...new Set(props.items.map((r) => r.id))]).toEqual(props.plannedPage.pageIds);
  });

  // B5 (2026-10-25): after Group selected, the new group's header can be on
  // another page than the one the records were picked on. The done message's
  // "Show it" link opens the list with ?group=<id>; the page is planned to
  // the one that draws that header, by the rule instant mode turns with.
  describe('?group= opens the page that draws the group header', () => {
    const G = '0e5f2c1a-3b4d-4e6f-8a9b-0c1d2e3f4a5b';
    function ninety() {
      const rows: unknown[] = [];
      for (let i = 1; i <= 90; i++) rows.push(plain(i));
      h.planRows = { rows, total: rows.length, valueOnHand: 90 };
      m.inventoryList.mockImplementation(rowsFor);
      // r070 and r071 sort on page 3 of three.
      m.forOrgAsMember.mockResolvedValue(
        new Map([
          ['r070', { id: G, name: 'Pair', version: 1 }],
          ['r071', { id: G, name: 'Pair', version: 1 }],
        ]),
      );
    }
    const tableProps = () =>
      m.tableProps.mock.calls[0]![0] as {
        page: number;
        plannedPage: { page: number; pageIds: string[] };
      };

    it('staff: the group page is read and handed to the table as the page on screen', async () => {
      h.role = 'staff';
      ninety();
      render(await callPage({ group: G }));
      const ids = (m.inventoryList.mock.calls[0]![0] as { ids: string[] }).ids;
      expect(ids).toEqual(expect.arrayContaining(['r070', 'r071']));
      expect(tableProps().plannedPage.page).toBe(3);
      // The pager, the footer and the address the table writes say page 3.
      expect(tableProps().page).toBe(3);
    });

    it('wins over ?page= (the link drops it; a hand-made URL may not)', async () => {
      h.role = 'staff';
      ninety();
      render(await callPage({ group: G, page: '1' }));
      expect(tableProps().page).toBe(3);
    });

    it.each([
      ['a group no record of this view is in', '9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a'],
      ['anything that is not a group id', 'r070'],
    ])('%s: the requested page, as before', async (_label, group) => {
      h.role = 'staff';
      ninety();
      render(await callPage({ group, page: '2' }));
      expect(tableProps().plannedPage.page).toBe(2);
      expect(tableProps().page).toBe(2);
    });
  });

  it('staff over the cap keeps fixed pages, as before', async () => {
    h.role = 'staff';
    h.planRows = null;
    render(await callPage({ page: '2' }));
    expect(m.inventoryList.mock.calls[0]![0]).toMatchObject({ limit: 30, offset: 30 });
    expect(m.inventoryList.mock.calls[0]![0]).not.toHaveProperty('plannedTotals');
    expect(
      (m.tableProps.mock.calls[0]![0] as { plannedPage?: unknown }).plannedPage ?? null,
    ).toBeNull();
  });

  it('a planned page that runs long to keep a group whole is read in at most 100 ids per read', async () => {
    h.role = 'staff';
    const rows: unknown[] = [];
    for (let i = 1; i <= 150; i++) rows.push({ ...plain(i), sku: 'BIG-FAMILY' });
    h.planRows = { rows, total: rows.length, valueOnHand: 150 };
    m.inventoryList.mockImplementation(rowsFor);
    render(await callPage());
    const reads = m.inventoryList.mock.calls.map((c) => (c[0] as { ids: string[] }).ids.length);
    expect(reads).toEqual([100, 50]);
    const props = m.tableProps.mock.calls[0]![0] as { items: Array<{ id: string }> };
    expect(new Set(props.items.map((r) => r.id)).size).toBe(150);
  });

  it("over the cap, in an organization with more memberships than one request, the page reads its own records' groups", async () => {
    h.role = 'staff';
    h.planRows = null;
    m.forOrgAsMember.mockResolvedValue(null);
    m.byItemIds.mockResolvedValue(new Map([[ROW.id, { id: 'grp-1', name: 'Pair', version: 2 }]]));
    render(await callPage());
    expect(m.byItemIds).toHaveBeenCalledTimes(1);
    expect(m.byItemIds.mock.calls[0]!.slice(1)).toEqual(['org-1', [ROW.id]]);
    const props = m.tableProps.mock.calls[0]![0] as {
      items: Array<{ id: string; display_group_id: string | null }>;
    };
    expect(props.items.find((r) => r.id === ROW.id)!.display_group_id).toBe('grp-1');
  });

  it("with the organization's memberships in hand, the page reads no more of them", async () => {
    h.role = 'staff';
    h.planRows = null;
    m.forOrgAsMember.mockResolvedValue(
      new Map([[ROW.id, { id: 'grp-1', name: 'Pair', version: 2 }]]),
    );
    render(await callPage());
    expect(m.byItemIds).not.toHaveBeenCalled();
    const props = m.tableProps.mock.calls[0]![0] as {
      items: Array<{ id: string; display_group_id: string | null }>;
    };
    expect(props.items.find((r) => r.id === ROW.id)!.display_group_id).toBe('grp-1');
  });

  it('an empty view reads no rows and shows the empty state', async () => {
    h.role = 'staff';
    h.planRows = { rows: [], total: 0, valueOnHand: 0 };
    render(await callPage());
    expect(m.inventoryList).not.toHaveBeenCalled();
    expect(m.tableProps).not.toHaveBeenCalled();
    expect(m.emptyStateProps).toHaveBeenCalled();
  });
});

/**
 * Redesign P3.2: the Table / Grid choice is a per-list cookie (sp_view_items)
 * the page reads on the server and hands the table as its initial view, so a
 * Grid viewer's first paint is already the grid (no table-then-grid swap, no
 * second wave of images) and nothing is read from the database for it. It is
 * not a URL parameter: the default view still takes the cached first paint.
 */
describe('Items page: the Table / Grid choice comes from its cookie', () => {
  it.each<[string, Record<string, string>, 'table' | 'grid']>([
    ['no cookie: Table, the default', {}, 'table'],
    ['sp_view_items=grid', { sp_view_items: 'grid' }, 'grid'],
    ['sp_view_items=table', { sp_view_items: 'table' }, 'table'],
    ['an unknown value', { sp_view_items: 'cards' }, 'table'],
    ["only the Books list's cookie", { sp_view_books: 'grid' }, 'table'],
  ])('%s', async (_label, cookies, view) => {
    h.cookies = cookies;
    render(await callPage());
    expect(m.tableProps).toHaveBeenCalledTimes(1);
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ initialView: view });
  });

  it('the choice keeps the cached default view (it is not a URL parameter)', async () => {
    h.cookies = { sp_view_items: 'grid' };
    render(await callPage());
    expect(m.loadInventoryList).toHaveBeenCalledTimes(1);
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ initialView: 'grid' });
    expect(m.tableProps.mock.calls[0]![0].instantPromise).toBeInstanceOf(Promise);
  });

  it('staff on the live path, and a deep link, get it too', async () => {
    h.cookies = { sp_view_items: 'grid' };
    h.role = 'staff';
    render(await callPage());
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ initialView: 'grid' });
    h.role = 'manager';
    render(await callPage({ sort: 'name_asc' }));
    expect(m.tableProps.mock.calls[1]![0]).toMatchObject({ initialView: 'grid' });
  });
});

/**
 * B68: Export (the toolbar menu and the bulk bar's button) showed to every
 * member, while the export, its sample and export.csv answer only
 * items:export, which staff and viewers lack by default. The page passes the
 * member's EFFECTIVE permission (core can() over the request's set) at both of
 * its table calls, so a grant and a revoke both count.
 */
describe('Items page: Export only for a member who holds items:export', () => {
  /** Signs in as `role`, with a user-level override of items:export if given. */
  function signedInAs(role: 'manager' | 'staff', granted?: boolean) {
    h.role = role;
    const permissions = effectivePermissions(
      role,
      [],
      granted === undefined ? [] : [{ permission: 'items:export', granted }],
    );
    m.requireOrgContext.mockImplementation(() =>
      logged('ctx', async () => ({ organizationId: 'org-1', userId: 'u-1', role, permissions })),
    );
  }

  it('a manager is offered it (the default view)', async () => {
    signedInAs('manager');
    render(await callPage());
    expect(m.tableProps).toHaveBeenCalledTimes(1);
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canExport: true });
  });

  it('a manager is offered it (a deep link, the instant table)', async () => {
    signedInAs('manager');
    h.datasetGate = Promise.resolve({ items: [ROW], placement: {} });
    render(await callPage({ sort: 'name_asc' }));
    expect(m.tableProps.mock.calls[0]![0]).toHaveProperty('instant');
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
    h.datasetGate = Promise.resolve({ items: [ROW], placement: {} });
    render(await callPage({ sort: 'name_asc' }));
    expect(m.tableProps.mock.calls[0]![0]).toHaveProperty('instant');
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canExport: false });
  });
});

/**
 * CONFLICTS D5 (fixed in redesign P3.2): the Archived view told people to
 * restore an item by editing it and setting its status to Active, but the
 * item form has no status field. The way back is Restore on the selection.
 */
describe('Items page: the Archived view says how to restore', () => {
  it('points at Restore on the selection, never at a status field', async () => {
    const { container } = render(await callPage({ status: 'archived' }));
    expect(container.textContent).toContain(
      'Items you archived. Select one and choose Restore to make it active again.',
    );
    expect(container.textContent).not.toContain('setting status to Active');
  });
});

/**
 * B42: the bulk bar's Cycle count had no gate, so staff (and anyone else who
 * could select rows) were sent to Start a count, which the server refuses
 * below a manager with cycle_counts:assign and stock:adjust. The page decides
 * with core countStartAllowed and the request-cached module set (no
 * withContext on the Items page's first paint), at both of its table calls.
 */
describe('Items page: Cycle count in the bulk bar only for someone who can start a count', () => {
  beforeEach(() => {
    vi.mocked(getModulesForRequest).mockImplementation(
      async () => new Set(['orders', 'cycle_counts']) as never,
    );
  });
  afterEach(() => {
    vi.mocked(getModulesForRequest).mockImplementation(async () => new Set(['orders']) as never);
  });

  it('a manager with Cycle Counts on is offered it (the default view)', async () => {
    render(await callPage());
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canStartCount: true });
  });

  it('a manager with Cycle Counts on is offered it (a deep link, the instant table)', async () => {
    h.datasetGate = Promise.resolve({ items: [ROW], placement: {} });
    render(await callPage({ sort: 'name_asc' }));
    expect(m.tableProps.mock.calls[0]![0]).toHaveProperty('instant');
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canStartCount: true });
  });

  it('staff (stock:adjust, no cycle_counts:assign) are not', async () => {
    h.role = 'staff';
    render(await callPage());
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canStartCount: false });
  });

  it('nor a manager whose organization turned Cycle Counts off', async () => {
    vi.mocked(getModulesForRequest).mockImplementation(async () => new Set(['orders']) as never);
    render(await callPage());
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canStartCount: false });
  });
});

/**
 * B11 part 4, the bulk bar: Set category, Set supplier, the tag actions, Set
 * location, Set rack, Archive and Restore answer only items:update, and
 * Create draft POs only purchase_orders:manage and purchase_orders:read with
 * the Purchase orders module on. The page says so to the table, at both of
 * its table calls, from the request-cached module set.
 */
describe('Items page: the bulk bar edit actions and Create draft POs follow the member', () => {
  beforeEach(() => {
    vi.mocked(getModulesForRequest).mockImplementation(
      async () => new Set(['orders', 'purchase_orders']) as never,
    );
  });
  afterEach(() => {
    vi.mocked(getModulesForRequest).mockImplementation(async () => new Set(['orders']) as never);
  });

  it('a manager gets both (the default view)', async () => {
    render(await callPage());
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({
      canEditItems: true,
      canDraftPos: true,
    });
  });

  it('a manager gets both (a deep link, the instant table)', async () => {
    h.datasetGate = Promise.resolve({ items: [ROW], placement: {} });
    render(await callPage({ sort: 'name_asc' }));
    expect(m.tableProps.mock.calls[0]![0]).toHaveProperty('instant');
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
    vi.mocked(getModulesForRequest).mockImplementation(async () => new Set(['orders']) as never);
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
describe('Items page: classic parity of its own markup', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("the off rollout renders no glass-only element and today's markup", async () => {
    const { container } = render(await callPage());
    expect(glassOnlyElements(container)).toEqual([]);
    await expect(classicMarkup(container)).toMatchFileSnapshot('./__parity__/items-page.html');
  });

  it("the default rollout's markup, inert hooks stripped, is the same", async () => {
    vi.stubEnv('NEXT_PUBLIC_LIQUID_GLASS', 'default');
    const { container } = render(await callPage());
    await expect(classicMarkup(container)).toMatchFileSnapshot('./__parity__/items-page.html');
  });
});

/**
 * The table receives only the columns it reads, and a manager's full dataset
 * travels packed (lib/inventory/client-row.ts). A page that hands the table
 * whole loader rows, or the dataset unpacked, fails here.
 */
describe('Items page: the table receives reduced rows and a packed dataset', () => {
  const WIDE_ROW = {
    ...ROW,
    description: 'A long description the list never shows',
    supplier_id: 'sup-1',
    created_by: 'u-9',
    custom_fields: { author: 'Someone', rack_number: '12', rack_row: 'B' },
  };
  const UNREAD = ['description', 'supplier_id', 'created_by'];

  function expectReduced(rows: Array<Record<string, unknown>>) {
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      for (const k of UNREAD) expect(r).not.toHaveProperty(k);
      expect(r.custom_fields).toEqual({ rack_number: '12', rack_row: 'B' });
    }
  }

  function expectPacked(items: unknown) {
    const packed = items as { packed?: string; fields?: string[]; values?: unknown[][] };
    expect(packed.packed).toBe('inventory-rows-v1');
    expect(packed.values).toHaveLength(1);
    for (const k of UNREAD) expect(packed.fields).not.toContain(k);
  }

  it('manager, default view: the page rows are reduced and the streamed dataset is packed', async () => {
    m.loadInventoryList.mockImplementation(async () => ({
      items: [WIDE_ROW],
      total: 1,
      valueOnHand: 10,
      ...LOOKUPS,
      trends: {},
      placement: {},
      expectedCount: 0,
    }));
    h.datasetGate = Promise.resolve({ items: [WIDE_ROW], placement: {} });
    render(await callPage());
    const props = m.tableProps.mock.calls[0]![0] as {
      items: Array<Record<string, unknown>>;
      instantPromise: Promise<{ items: unknown } | null>;
    };
    expectReduced(props.items);
    const payload = await props.instantPromise;
    expectPacked(payload!.items);
  });

  it('manager, a deep link: the awaited dataset is packed and the page rows are reduced', async () => {
    h.datasetGate = Promise.resolve({ items: [WIDE_ROW], placement: {} });
    render(await callPage({ sort: 'name_asc' }));
    const props = m.tableProps.mock.calls[0]![0] as {
      items: Array<Record<string, unknown>>;
      instant: { items: unknown };
    };
    expectPacked(props.instant.items);
    expectReduced(props.items);
  });

  it('staff, live path: the page rows are reduced', async () => {
    h.role = 'staff';
    m.inventoryList.mockImplementation(async () => ({
      items: [WIDE_ROW],
      total: 1,
      valueOnHand: 10,
    }));
    render(await callPage());
    const props = m.tableProps.mock.calls[0]![0] as { items: Array<Record<string, unknown>> };
    expectReduced(props.items);
  });
});

/**
 * B96: a staff member with no warehouse could not add an item, yet Items
 * offered + New item, Import CSV and Add your first item, whose pages then
 * failed. They are not offered now. A failed access read keeps them: the
 * pages behind them say the access could not be checked.
 */
describe('Items page: no add buttons for staff with no warehouse', () => {
  const NONE = {
    blocked: true as const,
    reason: 'none' as const,
    message:
      'You have no assigned warehouses. An admin can adjust warehouse access from the Team page.',
  };

  it('staff with no warehouse: no + New item and no Import CSV', async () => {
    h.role = 'staff';
    h.pageWarehouse = NONE;
    const { container } = render(await callPage());
    expect(container.querySelector('a[href="/dashboard/inventory/new"]')).toBeNull();
    expect(container.querySelector('a[href="/dashboard/inventory/import"]')).toBeNull();
    // The table's own + New item under the rows.
    expect(m.tableProps.mock.calls[0]![0]).toMatchObject({ canCreate: false });
  });

  it('staff with no warehouse and an empty list: "No items yet" without Add your first item', async () => {
    h.role = 'staff';
    h.listTotal = 0;
    h.pageWarehouse = NONE;
    render(await callPage());
    const props = m.emptyStateProps.mock.calls[0]![0] as { title: string; cta?: unknown };
    expect(props.title).toBe('No items yet');
    expect(props.cta).toBeUndefined();
  });

  it('staff with a warehouse keep every add button', async () => {
    h.role = 'staff';
    const { container } = render(await callPage());
    expect(container.querySelector('a[href="/dashboard/inventory/new"]')).not.toBeNull();
    expect(container.querySelector('a[href="/dashboard/inventory/import"]')).not.toBeNull();
  });

  it('a failed access read keeps the buttons (the pages behind them say so)', async () => {
    h.role = 'staff';
    h.pageWarehouse = {
      blocked: true,
      reason: 'unreadable',
      message: "We couldn't check your warehouse access. Try again in a moment.",
    };
    const { container } = render(await callPage());
    expect(container.querySelector('a[href="/dashboard/inventory/new"]')).not.toBeNull();
  });
});

/**
 * The page asks what its sidebar entry asks (items:read) before it starts a
 * read: a member without it is sent to the dashboard, and no rack, saved view
 * or item is read for them.
 */
describe('Items page: only for a member who holds items:read', () => {
  function signedInAs(role: 'manager' | 'staff' | 'viewer', granted?: boolean) {
    h.role = role;
    const permissions = effectivePermissions(
      role,
      [],
      granted === undefined ? [] : [{ permission: 'items:read', granted }],
    );
    const ctx = { organizationId: 'org-1', userId: 'u-1', role, permissions };
    m.requireOrgContext.mockImplementation(() => logged('ctx', async () => ctx));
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
    expect(events).toEqual(expect.arrayContaining(['savedViews:start', 'list:start']));
    racks.resolve(['1-A']);
    render(await page);
  });
});

describe('Items page: a view past the web cap and the paged read', () => {
  const answer = (over: Record<string, unknown> = {}) => ({
    mode: 'units',
    ceiling: 10000,
    total: 2500,
    next: 'cursor-1',
    rows: [{ ...ROW, id: 'it-9' }],
    trends: {},
    elsewhereUnavailable: false,
    ...over,
  });
  afterEach(() => {
    keysetH.try = () => null;
  });

  it('the paged read is not tried while the view fits the cap', async () => {
    const spy = vi.fn(() => null);
    keysetH.try = spy;
    h.planRows = { rows: [], total: 0, valueOnHand: 0 };
    h.listTotal = 1;
    render(await callPage({ q: 'zzqqxx' }));
    expect(spy).not.toHaveBeenCalled();
  });

  it('past the cap with the paged read answering nothing: today fixed slices, no pager props', async () => {
    const spy = vi.fn(() => null);
    keysetH.try = spy;
    h.listTotal = 3000;
    render(await callPage({ q: 'zzqqxx' }));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(m.inventoryList).toHaveBeenCalledWith(
      expect.objectContaining({ limit: expect.any(Number), offset: 0 }),
    );
    const props = m.tableProps.mock.calls[0]![0] as Record<string, unknown>;
    expect(props.pagedRead ?? null).toBeNull();
  });

  it('past the cap with a paged answer: the table gets the rows and the pager info, no fixed slice read of rows', async () => {
    keysetH.try = vi.fn(async () => answer());
    h.listTotal = 3000;
    render(await callPage({ q: 'zzqqxx' }));
    const props = m.tableProps.mock.calls[0]![0] as Record<string, unknown>;
    expect(props.pagedRead).toMatchObject({ mode: 'units', total: 2500, next: 'cursor-1' });
    expect(m.inventoryList).toHaveBeenCalledWith(expect.objectContaining({ limit: 1, offset: 0 }));
  });

  it('a plan that FAILED to read (not a list over the cap) keeps fixed slices and never asks the paged read', async () => {
    const spy = vi.fn(async () => null);
    keysetH.try = spy;
    h.listTotal = 3000;
    m.listPlanRows.mockImplementation(() => Promise.reject(new Error('scan failed')));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(await callPage({ q: 'zzqqxx' }));
    expect(spy).not.toHaveBeenCalled();
  });

  it('a sort the paged read does not offer keeps fixed slices', async () => {
    const spy = vi.fn(async () => answer());
    keysetH.try = spy;
    h.listTotal = 3000;
    render(await callPage({ q: 'zzqqxx', sort: 'created_desc' }));
    expect(spy).not.toHaveBeenCalled();
  });
});
