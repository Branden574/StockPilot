import { render, screen } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The item page waits on THREE levels of reads, not ten.
 *
 * Production logs (2026-09-22, Movements/Activity renders of this page) showed
 * a serial chain: request context, item row, warehouse access, holdings, a
 * fan-out, the activity feed's actor lookup, the updated-by profile, then two
 * module_enabled RPCs. 3-5% of calls from Vercel stall 1-8 s at Supabase's
 * gateway, and renders that met one took 6.6 s and 3.6 s against 0.53-0.65 s.
 *
 * This file records WHEN each read starts, against an item row that has not
 * answered yet, and pins:
 *   1. every read that needs only the item id is already running before the
 *      row answers;
 *   2. the reads that need a field off the row (category, supplier, signed
 *      photo URLs) start only after it answers, and start together with the
 *      rest rather than after them; the updated-by profile comes WITH the row;
 *   2b. a Movements or Activity tab (a query-only navigation that re-renders
 *      this whole page) makes none of the reads only the Overview panel shows,
 *      so none of them can slow or fail the tab;
 *   3. a not-found (which is also what a forbidden warehouse becomes, inside
 *      InventoryService.get) is still notFound(), nothing read early is used,
 *      no dependent read is made, and no early read can surface as an
 *      unhandled rejection. Any other error still propagates as itself.
 */

vi.mock('next/dynamic', () => ({ default: () => () => null }));

vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('notFound');
  }),
}));

vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href }, children),
  };
});

// A marker, so a test can tell the feed rendered from the could-not-load state.
// It also keeps the props each panel was rendered with (the feed's zone, L7).
const panelProps: Array<Record<string, unknown>> = [];
vi.mock('@/components/inventory/item-activity-panel', async () => {
  const React = await import('react');
  return {
    ItemActivityPanel: (props: Record<string, unknown>) => {
      panelProps.push(props);
      return React.createElement('div', { 'data-testid': 'activity-panel' });
    },
  };
});
// The org row (request-cached; normally already in hand from the request
// context). Recorded as a read so a test can see WHEN it starts, and on which
// tabs. The feed's dates print in its zone (L7, slice 3 review F2).
const orgRow = { answer: async (): Promise<unknown> => ({ timezone: 'Asia/Tokyo' }) };
vi.mock('@/lib/dashboard/request-cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/dashboard/request-cache')>()),
  getOrgRowForRequest: vi.fn(async () => {
    started.push('orgRow');
    return orgRow.answer();
  }),
}));
const reportError = vi.fn();
vi.mock('@/lib/error-reporter', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/error-reporter')>()),
  reportError: (...args: unknown[]) => reportError(...args),
}));
vi.mock('@/components/inventory/placements-breakdown', () => ({ PlacementsBreakdown: () => null }));
vi.mock('@/components/inventory/barcode-display', () => ({ BarcodeDisplay: () => null }));
vi.mock('@/components/inventory/duplicate-item-dialog', () => ({
  DuplicateItemDialog: () => null,
}));
// Ungroup's host (0399) is mounted for every editor since fix round 1 (P1: it
// must outlive the refresh after a split); a client island like the others.
vi.mock('@/components/inventory/make-own-item-button', () => ({ MakeOwnItemButton: () => null }));
// Group selected (0400): the group line's client island (it needs a router).
vi.mock('@/components/inventory/group-membership-control', () => ({
  GroupMembershipControl: () => null,
}));
vi.mock('@/components/dashboard/charts/cost-trend-island', () => ({ CostTrendIsland: () => null }));
vi.mock('@/components/inventory/item-detail-tabs', () => ({ ItemDetailTabs: () => null }));
vi.mock('@/components/inventory/item-serials-panel', () => ({ ItemSerialsPanel: () => null }));
vi.mock('@/components/inventory/public-visibility-control', () => ({
  PublicVisibilityControl: () => null,
}));
vi.mock('@/components/inventory/market-price-panel', () => ({ MarketPricePanel: () => null }));
vi.mock('@/components/inventory/stock-status-badge', () => ({ StockStatusBadge: () => null }));
vi.mock('@/components/inventory/stock-adjust-dialog', () => ({ StockAdjustDialog: () => null }));
// Keeps the props the Transfer dialog was rendered with (review 1070, 4).
const transferProps: Array<Record<string, unknown>> = [];
vi.mock('@/components/inventory/stock-transfer-dialog', () => ({
  StockTransferDialog: (props: Record<string, unknown>) => {
    transferProps.push(props);
    return null;
  },
}));
vi.mock('@/components/onboarding/page-tour', () => ({ PageTour: () => null }));
vi.mock('@/components/maintenance/report-problem-button', () => ({
  ReportProblemButton: () => null,
}));

/** Every read, in the order it STARTED. */
const started: string[] = [];
const rec =
  <T,>(label: string, impl: (...args: unknown[]) => Promise<T>) =>
  (...args: unknown[]) => {
    started.push(label);
    return impl(...args);
  };

/**
 * ctx.supabase, lazy like postgrest-js: a read starts when `.then` is called.
 * Answers by table; the category / supplier / updated-by reads go through here.
 */
const tableAnswers: Record<string, unknown> = {};
const supabaseClient = {
  from(table: string) {
    const builder: Record<string, unknown> = new Proxy(
      {},
      {
        get(_t, prop: string) {
          if (prop === 'then') {
            return (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) => {
              started.push(`table:${table}`);
              return Promise.resolve({ data: tableAnswers[table] ?? null, error: null }).then(
                onFulfilled,
                onRejected,
              );
            };
          }
          return () => builder;
        },
      },
    );
    return builder;
  },
};

const checkModuleAccess = vi.fn();
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: (...args: unknown[]) => checkModuleAccess(...args),
}));

vi.mock('@/server/services/context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/services/context')>();
  return {
    ServiceError: class ServiceError extends Error {
      constructor(
        public code: string,
        message: string,
        public details?: unknown,
      ) {
        super(message);
        this.name = 'ServiceError';
      }
    },
    isModuleEnabled: actual.isModuleEnabled,
    withContext: vi.fn(async () => ({
      organizationId: 'org-1',
      userId: 'u1',
      role: 'manager' as const,
      permissions: new Set<string>(control.permissions),
      mfaRequired: false,
      mfaSatisfied: true,
      enabledModules: new Set<string>(),
      supabase: supabaseClient,
    })),
  };
});

// Per-test controls: the item row, and any early read that should fail.
const control: {
  get: () => Promise<unknown>;
  reserved: () => Promise<Map<string, number>>;
  locations: () => Promise<unknown[]>;
  activity: () => Promise<unknown[]>;
  permissions: string[];
  warehouseNames: () => Promise<Array<{ id: string; name: string }>>;
} = {
  permissions: ['items:update'],
  warehouseNames: async () => [],
  get: async () => ({}),
  reserved: async () => new Map(),
  locations: async () => [],
  activity: async () => [],
};

/** Arguments `InventoryService.get` was called with, per call. */
const getCalls: unknown[][] = [];

const signedUrls = vi.fn(async (paths: unknown) => {
  started.push('signedUrls');
  return new Map((paths as string[]).map((p) => [p, `https://signed/${p}`]));
});

vi.mock('@/server/services/inventory', () => ({
  InventoryService: {
    forCurrentUser: vi.fn(async () => ({
      get: rec('get', (...args: unknown[]) => {
        getCalls.push(args);
        return control.get();
      }),
      placements: rec('placements', async () => []),
      reservedQuantityByItemIds: rec('reserved', () => control.reserved()),
    })),
  },
}));

vi.mock('@/server/services/activity', () => ({
  ActivityService: {
    forCurrentUser: vi.fn(async () => ({ forItem: rec('activity', () => control.activity()) })),
  },
  auditLimitFor: (limit: number) => Math.max(1, Math.ceil(limit / 2)),
}));

vi.mock('@/server/services/item-images', () => ({
  ItemImagesService: {
    forCurrentUser: vi.fn(async () => ({
      list: rec('images', async () => [
        { id: 'img-1', storage_path: 'org-1/item-1/a.jpg', is_primary: true },
      ]),
      signedUrls,
    })),
  },
}));

vi.mock('@/server/services/locations', () => ({
  LocationsService: {
    forCurrentUser: vi.fn(async () => ({ list: rec('locations', () => control.locations()) })),
  },
}));

vi.mock('@/server/services/price-tracking', () => ({
  PriceTrackingService: {
    forCurrentUser: vi.fn(async () => ({ getLatestObservation: vi.fn(async () => null) })),
  },
}));

vi.mock('@/server/services/reports', () => ({
  ReportsService: {
    forCurrentUser: vi.fn(async () => ({
      itemCostHistory: rec('costHistory', async () => ({
        pointCount: 0,
        lastUnitCost: null,
        avgUnitCost: null,
        series: [],
      })),
    })),
  },
}));

vi.mock('@/server/services/custom-fields', () => ({
  CustomFieldsService: {
    forCurrentUser: vi.fn(async () => ({ listDefinitions: rec('customFields', async () => []) })),
  },
}));

vi.mock('@/server/services/serials', () => ({
  SerialsService: class SerialsService {
    async list() {
      started.push('serials');
      return { rows: [], total: 0 };
    }
  },
}));

vi.mock('@/server/services/warehouses', () => ({
  WarehousesService: class WarehousesService {
    async listNames() {
      started.push('warehouseNames');
      return control.warehouseNames();
    }
  },
}));

/**
 * The verification card's read (F1-3). `started` records it, so a test can
 * tell whether the PAGE made it (it must not) or the card did (once React
 * renders the card, inside its own Suspense boundary).
 */
const verificationItem = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/verification', () => ({
  VerificationService: class VerificationService {
    item(...args: unknown[]) {
      started.push('verification');
      return verificationItem(...args);
    }
  },
}));

import { ServiceError } from '@/server/services/context';

import { ItemDetail } from './item-detail';
import { ItemVerificationCard, ItemVerificationCardSkeleton } from './item-verification-card';

const ITEM_ID = '11111111-1111-1111-1111-111111111111';

function itemRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ITEM_ID,
    name: 'Wall-mounted HVAC unit',
    sku: 'HVAC-WALL-204',
    barcode: null,
    model_number: null,
    item_type: 'product',
    category_id: 'cat-1',
    supplier_id: 'sup-1',
    primary_location_id: null,
    quantity_on_hand: 10,
    reorder_point: 2,
    reorder_quantity: 5,
    retail_price: 100,
    unit_cost: 40,
    unit_of_measure: 'each',
    status: 'active',
    description: null,
    bin_location: null,
    custom_fields: {},
    tracking_type: 'none',
    public_visibility: 'internal_only',
    public_display_name: null,
    awaiting_first_receipt: false,
    staged_quantity: 0,
    unplaced_quantity: 0,
    updated_by: 'u-editor',
    updated_at: '2026-09-20T12:00:00.000Z',
    // What InventoryService.get(id, { withUpdater: true }) embeds.
    updater: { full_name: 'Dana Editor', email: 'dana@example.com' },
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

/** Reads only the Overview panel shows. A Movements or Activity render makes none of them. */
const OVERVIEW_ONLY_READS = ['reserved', 'images', 'costHistory', 'customFields', 'serials'];
/** The reads that need nothing but the item id, on a Movements or Activity tab.
 *  The org row carries the zone the feed's dates print in (L7). */
const TAB_ID_ONLY_READS = ['placements', 'activity', 'locations', 'orgRow'];
/** The reads that need nothing but the item id, on Overview. */
const OVERVIEW_ID_ONLY_READS = ['placements', 'locations', ...OVERVIEW_ONLY_READS];
/** The reads that need a field off the item row (Overview only). */
const ROW_KEYED_READS = ['table:categories', 'table:suppliers', 'signedUrls'];

let unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => {
  unhandled.push(reason);
};

beforeEach(() => {
  vi.clearAllMocks();
  started.length = 0;
  getCalls.length = 0;
  panelProps.length = 0;
  transferProps.length = 0;
  control.permissions = ['items:update'];
  control.warehouseNames = async () => [];
  orgRow.answer = async () => ({ timezone: 'Asia/Tokyo' });
  unhandled = [];
  process.on('unhandledRejection', onUnhandled);
  control.get = async () => itemRow();
  control.reserved = async () => new Map();
  control.locations = async () => [];
  control.activity = async () => [];
  for (const k of Object.keys(tableAnswers)) delete tableAnswers[k];
  tableAnswers.categories = { id: 'cat-1', name: 'HVAC', color: null, public_visibility: 'public' };
  tableAnswers.suppliers = { id: 'sup-1', name: 'Acme Supply' };
  verificationItem.mockImplementation(async () => VERIFICATION);
});

afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
});

describe('ItemDetail: reads start by what they need, not one after another', () => {
  it('a tab: every read it needs is running before the row answers, and no Overview-only read ever starts', async () => {
    const row = deferred<unknown>();
    control.get = () => row.promise;

    const rendering = ItemDetail({
      id: ITEM_ID,
      backHref: '/dashboard/inventory',
      backLabel: 'Back',
      tab: 'movements',
    });
    await flush();

    expect(started).toContain('get');
    for (const read of TAB_ID_ONLY_READS) expect(started).toContain(read);

    row.resolve(itemRow());
    render(await rendering);

    for (const read of [...OVERVIEW_ONLY_READS, ...ROW_KEYED_READS]) {
      expect(started).not.toContain(read);
    }
    // The footer's editor came with the row: no read of its own. So does the
    // stock in other warehouses (0371): one get(), asked with the row.
    expect(getCalls).toEqual([[ITEM_ID, { withUpdater: true, withElsewhere: true }]]);
    expect(started).not.toContain('table:user_profiles');
    expect(screen.getByText(/Last updated by Dana Editor/)).toBeTruthy();
    // One module answer source, and it is not a round trip.
    expect(checkModuleAccess).not.toHaveBeenCalled();
  });

  it('Overview: every id-only read is running before the row answers; no row-keyed read is', async () => {
    const row = deferred<unknown>();
    control.get = () => row.promise;

    const rendering = ItemDetail({
      id: ITEM_ID,
      backHref: '/dashboard/inventory',
      backLabel: 'Back',
    });
    await flush();

    expect(started).toContain('get');
    for (const read of OVERVIEW_ID_ONLY_READS) expect(started).toContain(read);
    for (const read of ROW_KEYED_READS) expect(started).not.toContain(read);

    row.resolve(itemRow());
    render(await rendering);

    for (const read of ROW_KEYED_READS) expect(started).toContain(read);
    expect(started).not.toContain('table:user_profiles');
    expect(screen.getByText(/Last updated by Dana Editor/)).toBeTruthy();
  });

  it('a tab cannot be failed by a read only Overview shows, because it never makes one', async () => {
    control.reserved = async () => {
      throw new Error('reservations read failed');
    };
    render(
      await ItemDetail({
        id: ITEM_ID,
        backHref: '/dashboard/inventory',
        backLabel: 'Back',
        tab: 'activity',
      }),
    );
    expect(screen.getByText(/Last updated by Dana Editor/)).toBeTruthy();
    await flush();
    expect(unhandled).toEqual([]);
  });

  it('an editor profile the caller may not see (embed null) leaves the footer without a name', async () => {
    control.get = async () => itemRow({ updater: null });
    render(
      await ItemDetail({
        id: ITEM_ID,
        backHref: '/dashboard/inventory',
        backLabel: 'Back',
        tab: 'movements',
      }),
    );
    expect(screen.queryByText(/Last updated by/)).toBeNull();
  });

  it('the Overview tab renders what the row-keyed reads returned (category, supplier, editor)', async () => {
    render(await ItemDetail({ id: ITEM_ID, backHref: '/dashboard/inventory', backLabel: 'Back' }));
    expect(screen.getByText('HVAC')).toBeTruthy();
    expect(screen.getByText('Acme Supply')).toBeTruthy();
    expect(screen.getByText(/Last updated by Dana Editor/)).toBeTruthy();
    // The Overview tab never pays for the activity feed, nor for its zone.
    expect(started).not.toContain('activity');
    expect(started).not.toContain('orgRow');
  });

  it('the row-keyed reads start as soon as the row answers, while slower id-only reads are still in flight', async () => {
    // The location list is the slow one this time. The row-keyed reads used
    // to start only after EVERYTHING had arrived; they must not wait for it.
    const slowLocations = deferred<unknown[]>();
    control.locations = () => slowLocations.promise;

    const rendering = ItemDetail({
      id: ITEM_ID,
      backHref: '/dashboard/inventory',
      backLabel: 'Back',
    });
    await flush();
    await flush();

    for (const read of ROW_KEYED_READS) expect(started).toContain(read);

    slowLocations.resolve([]);
    render(await rendering);
    expect(screen.getByText(/Last updated by Dana Editor/)).toBeTruthy();
  });

  it('not_found (which a forbidden warehouse also becomes) is still notFound(): no row-keyed read, no signed URL, no unhandled rejection from the early reads', async () => {
    control.get = async () => {
      throw new ServiceError('not_found', 'Item not found');
    };
    // An early read that fails in the window before notFound() throws.
    control.reserved = async () => {
      throw new Error('reservations read failed');
    };

    await expect(
      ItemDetail({
        id: ITEM_ID,
        backHref: '/dashboard/inventory',
        backLabel: 'Back',
        tab: 'activity',
      }),
    ).rejects.toThrow('notFound');
    await flush();
    await flush();

    for (const read of ROW_KEYED_READS) expect(started).not.toContain(read);
    expect(signedUrls).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
  });

  it('a failed read of the member\'s own warehouse access says so (B96 site 1), not "Page not found"', async () => {
    control.get = async () => {
      throw new ServiceError('conflict', 'try again', { reason: 'failed', retryable: true });
    };
    control.reserved = async () => {
      throw new Error('reservations read failed');
    };

    render(
      await ItemDetail({
        id: ITEM_ID,
        backHref: '/dashboard/inventory',
        backLabel: 'Back to items',
      }),
    );
    await flush();

    expect(screen.getByTestId('warehouse-blocked')).toHaveTextContent(
      "We couldn't check your warehouse access. Try again in a moment.",
    );
    expect(screen.getByRole('link', { name: '← Back to items' })).toHaveAttribute(
      'href',
      '/dashboard/inventory',
    );
    for (const read of ROW_KEYED_READS) expect(started).not.toContain(read);
    expect(unhandled).toEqual([]);
  });

  it('any other error from the item read propagates as itself (not notFound), with the same guarantee', async () => {
    const boom = new ServiceError('internal_error', 'relation exploded');
    control.get = async () => {
      throw boom;
    };
    control.locations = async () => {
      throw new Error('locations read failed');
    };

    await expect(
      ItemDetail({ id: ITEM_ID, backHref: '/dashboard/inventory', backLabel: 'Back' }),
    ).rejects.toBe(boom);
    await flush();
    await flush();

    for (const read of ROW_KEYED_READS) expect(started).not.toContain(read);
    expect(unhandled).toEqual([]);
  });

  it('on Overview, an early read that fails AFTER the row is found still fails the page, as it always did', async () => {
    control.reserved = async () => {
      throw new Error('reservations read failed');
    };
    await expect(
      ItemDetail({ id: ITEM_ID, backHref: '/dashboard/inventory', backLabel: 'Back' }),
    ).rejects.toThrow('reservations read failed');
    await flush();
    expect(unhandled).toEqual([]);
  });
});

/**
 * The activity feed is the one early read whose failure is the TAB's, not the
 * page's. ActivityService.forItem now throws on a failed read (it used to
 * return [] for it, which the tabs showed as "no history"); the page must turn
 * that into a could-not-load state with a retry, and keep everything else.
 */
describe('ItemDetail: a failed activity feed is a could-not-load state on its tab', () => {
  const failFeed = () => {
    control.activity = async () => {
      throw new ServiceError('internal_error', 'upstream timeout');
    };
  };

  it('Movements tab: says it could not load, offers a retry to the same tab, and the page still renders', async () => {
    failFeed();
    render(
      await ItemDetail({
        id: ITEM_ID,
        backHref: '/dashboard/inventory',
        backLabel: 'Back',
        tab: 'movements',
      }),
    );

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/Could not load this item.s stock movements/);
    expect(screen.getByRole('link', { name: 'Try again' }).getAttribute('href')).toBe(
      '?tab=movements',
    );
    expect(screen.queryByTestId('activity-panel')).toBeNull();
    // The rest of the page is there.
    expect(screen.getByText(/Last updated by Dana Editor/)).toBeTruthy();
    expect(reportError).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'internal_error' }),
      expect.objectContaining({ tag: 'item-detail.activity' }),
    );
    await flush();
    expect(unhandled).toEqual([]);
  });

  it('Activity tab: the same, and the retry keeps the validated return target', async () => {
    failFeed();
    render(
      await ItemDetail({
        id: ITEM_ID,
        backHref: '/dashboard/inventory?q=hvac',
        backLabel: 'Back',
        tab: 'activity',
        returnParam: '/dashboard/inventory?q=hvac',
      }),
    );

    expect(screen.getByRole('alert').textContent).toMatch(/Could not load this item.s activity/);
    const retry = new URLSearchParams(
      (screen.getByRole('link', { name: 'Try again' }).getAttribute('href') ?? '').slice(1),
    );
    expect(retry.get('tab')).toBe('activity');
    expect(retry.get('return')).toBe('/dashboard/inventory?q=hvac');
    expect(screen.queryByTestId('activity-panel')).toBeNull();
  });

  it("a redirect or not-found thrown by the feed read is the framework's, not a could-not-load state", async () => {
    // e.g. the service context redirecting to MFA, or a not-found, while the
    // feed was being read: those must reach Next as themselves.
    const redirect = Object.assign(new Error('NEXT_REDIRECT'), {
      digest: 'NEXT_REDIRECT;replace;/signin/mfa;307;',
    });
    control.activity = async () => {
      throw redirect;
    };
    await expect(
      ItemDetail({
        id: ITEM_ID,
        backHref: '/dashboard/inventory',
        backLabel: 'Back',
        tab: 'movements',
      }),
    ).rejects.toBe(redirect);
    expect(reportError).not.toHaveBeenCalled();
    await flush();
    expect(unhandled).toEqual([]);
  });

  it('a feed that loads renders the panel, with no could-not-load state', async () => {
    render(
      await ItemDetail({
        id: ITEM_ID,
        backHref: '/dashboard/inventory',
        backLabel: 'Back',
        tab: 'activity',
      }),
    );
    expect(screen.getByTestId('activity-panel')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the Overview tab is untouched: it never reads the feed, so a broken feed cannot affect it', async () => {
    failFeed();
    render(await ItemDetail({ id: ITEM_ID, backHref: '/dashboard/inventory', backLabel: 'Back' }));
    expect(started).not.toContain('activity');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('HVAC')).toBeTruthy();
    expect(reportError).not.toHaveBeenCalled();
  });
});

// ── The verification card is OFF the critical path (F1-3) ──────────────────

const VERIFICATION = {
  itemId: ITEM_ID,
  summary: {
    itemId: ITEM_ID,
    item: {
      status: 'active',
      isRental: false,
      isBundle: false,
      deleted: false,
      countable: true,
      quantityOnHand: 10,
    },
    lastCount: {
      cycleCountId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      countNumber: 31,
      completedAt: '2026-09-12T16:00:00Z',
      countedAt: '2026-09-12T15:02:00Z',
      capturedAt: null,
      baselineAt: '2026-09-12T15:02:00Z',
      expectedQuantity: 10,
      expectedAtStart: 10,
      countedQuantity: 10,
      countedLocationId: null,
      countedLocation: null,
      aiAssisted: false,
      countedBy: null,
      postedBy: null,
    },
    movementsSince: 0,
    outsideLedgerSince: 0,
    openCount: null,
  },
  openIssues: [],
  openIssuesTruncated: false,
  checkedAt: null,
  canCount: false,
  countUnavailableReason: 'not_permitted',
  timeZone: 'America/Chicago',
};

type Node = unknown;
type El = { type: unknown; props: Record<string, unknown> & { children?: Node } };
const isEl = (n: Node): n is El =>
  typeof n === 'object' && n !== null && 'type' in n && 'props' in n;

/** Every element in a server component's returned tree (without rendering
 *  it), each with its ancestors, nearest last. */
function elements(node: Node, ancestors: El[] = [], out: Array<{ el: El; ancestors: El[] }> = []) {
  if (Array.isArray(node)) {
    for (const child of node) elements(child, ancestors, out);
  } else if (isEl(node)) {
    out.push({ el: node, ancestors });
    elements(node.props.children, [...ancestors, node], out);
  }
  return out;
}

describe('ItemDetail: the verification card is off the critical path (F1-3)', () => {
  it('the page returns while item_verification_summaries has not answered, and never makes that read itself', async () => {
    const never = new Promise<never>(() => {});
    verificationItem.mockImplementation(() => never);
    const tree = await Promise.race([
      ItemDetail({ id: ITEM_ID, backHref: '/dashboard/inventory', backLabel: 'Back' }),
      new Promise<'waited'>((r) => setTimeout(() => r('waited'), 1_000)),
    ]);
    expect(tree).not.toBe('waited');
    expect(started).not.toContain('verification');
  });

  it('the card sits inside its own Suspense boundary, with the card skeleton as the fallback', async () => {
    const tree = await ItemDetail({
      id: ITEM_ID,
      backHref: '/dashboard/inventory',
      backLabel: 'Back',
    });
    const all = elements(tree);
    const cards = all.filter((e) => e.el.type === ItemVerificationCard);
    expect(cards).toHaveLength(1);
    const card = cards[0]!;
    expect(card.el.props.itemId).toBe(ITEM_ID);
    // The Movements tab of this same page.
    expect(card.el.props.movementsHref).toBe('?tab=movements');
    // Its nearest boundary is a Suspense of its own, holding nothing else.
    const boundary = [...card.ancestors].reverse().find((a) => a.type === Suspense);
    expect(boundary).toBeDefined();
    expect(isEl(boundary!.props.fallback)).toBe(true);
    expect((boundary!.props.fallback as El).type).toBe(ItemVerificationCardSkeleton);
    expect(boundary!.props.children).toBe(card.el);
  });

  it('rendered: the page shows in full while the card is still loading, with the skeleton in its place', async () => {
    verificationItem.mockImplementation(() => new Promise<never>(() => {}));
    render(await ItemDetail({ id: ITEM_ID, backHref: '/dashboard/inventory', backLabel: 'Back' }));
    expect(screen.getByText(/Last updated by Dana Editor/)).toBeTruthy();
    expect(screen.getByText('HVAC')).toBeTruthy();
    expect(screen.getByTestId('item-verification-card-loading')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a failed verification read cannot fail the page; the card itself says "Couldn\'t load verification"', async () => {
    verificationItem.mockImplementation(async () => {
      throw new ServiceError('internal_error', 'rpc exploded');
    });
    const tree = await ItemDetail({
      id: ITEM_ID,
      backHref: '/dashboard/inventory',
      backLabel: 'Back',
    });
    // The page resolved without the read; the card element it placed makes
    // the read when React renders it, and answers with the unavailable state.
    const card = elements(tree).find((e) => e.el.type === ItemVerificationCard)!;
    render(
      await ItemVerificationCard(
        card.el.props as unknown as Parameters<typeof ItemVerificationCard>[0],
      ),
    );
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain("Couldn't load verification");
    expect(screen.queryByText('No physical count on record.')).toBeNull();
    expect(reportError).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'internal_error' }),
      expect.objectContaining({ tag: 'inventory.item_verification' }),
    );
    await flush();
    expect(unhandled).toEqual([]);
  });

  it('the card element the page placed renders the summary when the read answers', async () => {
    const tree = await ItemDetail({
      id: ITEM_ID,
      backHref: '/dashboard/inventory',
      backLabel: 'Back',
    });
    const card = elements(tree).find((e) => e.el.type === ItemVerificationCard)!;
    render(
      await ItemVerificationCard(
        card.el.props as unknown as Parameters<typeof ItemVerificationCard>[0],
      ),
    );
    expect(screen.getByTestId('verification-headline')).toHaveTextContent(
      'Last physical count: Sep 12, 2026 · CC-000031',
    );
    expect(verificationItem).toHaveBeenCalledWith(ITEM_ID);
  });

  it('a Movements or Activity render has no card and makes no verification read', async () => {
    for (const tab of ['movements', 'activity']) {
      started.length = 0;
      const tree = await ItemDetail({
        id: ITEM_ID,
        backHref: '/dashboard/inventory',
        backLabel: 'Back',
        tab,
      });
      expect(elements(tree).some((e) => e.el.type === ItemVerificationCard)).toBe(false);
      render(tree);
      await flush();
      expect(started).not.toContain('verification');
    }
  });

  it('the movements link keeps the validated return target', async () => {
    const tree = await ItemDetail({
      id: ITEM_ID,
      backHref: '/dashboard/inventory?q=hvac',
      backLabel: 'Back',
      returnParam: '/dashboard/inventory?q=hvac',
    });
    const card = elements(tree).find((e) => e.el.type === ItemVerificationCard)!;
    const qs = new URLSearchParams(String(card.el.props.movementsHref).slice(1));
    expect(qs.get('tab')).toBe('movements');
    expect(qs.get('return')).toBe('/dashboard/inventory?q=hvac');
  });
});

// L7 (owner decision Q1), slice 3 review F2: the Movements and Activity tabs
// print every row's date in the ORGANIZATION's zone, like the Movements page.
// The zone comes off the request-cached org row, read beside the feed (never
// after it), and a failed read never fails the tab.
describe('ItemDetail: the feed prints in the organization zone (L7)', () => {
  for (const tab of ['movements', 'activity'] as const) {
    it(`the ${tab} tab hands the panel the org's zone`, async () => {
      render(
        await ItemDetail({ id: ITEM_ID, backHref: '/dashboard/inventory', backLabel: 'Back', tab }),
      );
      expect(screen.getByTestId('activity-panel')).toBeTruthy();
      expect(panelProps.at(-1)).toMatchObject({ timeZone: 'Asia/Tokyo' });
    });
  }

  it("a failed zone read still renders the feed, in core's documented default zone, and is reported", async () => {
    orgRow.answer = async () => {
      throw new Error('org row read failed');
    };
    render(
      await ItemDetail({
        id: ITEM_ID,
        backHref: '/dashboard/inventory',
        backLabel: 'Back',
        tab: 'movements',
      }),
    );
    expect(screen.getByTestId('activity-panel')).toBeTruthy();
    expect(panelProps.at(-1)).toMatchObject({ timeZone: 'America/Los_Angeles' });
    await flush();
    expect(unhandled).toEqual([]);
    expect(reportError).toHaveBeenCalledWith(expect.any(Error), {
      tag: 'item_detail.feed.org_timezone_failed',
      level: 'warning',
      organizationId: expect.any(String),
    });
  });

  it('a redirect from the zone read is not swallowed into the default zone', async () => {
    orgRow.answer = async () => {
      throw Object.assign(new Error('NEXT_REDIRECT'), {
        digest: 'NEXT_REDIRECT;replace;/login;307;',
      });
    };
    await expect(
      ItemDetail({
        id: ITEM_ID,
        backHref: '/dashboard/inventory',
        backLabel: 'Back',
        tab: 'movements',
      }),
    ).rejects.toThrow('NEXT_REDIRECT');
    await flush();
    expect(unhandled).toEqual([]);
    expect(reportError).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ tag: 'item_detail.feed.org_timezone_failed' }),
    );
  });

  it('an unknown stored zone prints in the default zone too', async () => {
    orgRow.answer = async () => ({ timezone: 'Mars/Olympus' });
    render(
      await ItemDetail({
        id: ITEM_ID,
        backHref: '/dashboard/inventory',
        backLabel: 'Back',
        tab: 'activity',
      }),
    );
    expect(panelProps.at(-1)).toMatchObject({ timeZone: 'America/Los_Angeles' });
  });
});

describe('ItemDetail: warehouse names for the Transfer stock grid (review 1070, 4 and 5)', () => {
  const place = (id: string, warehouse_id: string | null, kind: string | null = 'rack') => ({
    id,
    name: id,
    kind,
    warehouse_id,
    type: 'rack',
  });
  const TWO_WAREHOUSES = [place('a', 'wh-1'), place('b', 'wh-2')];
  const props = { id: ITEM_ID, backHref: '/dashboard/inventory', backLabel: 'Back' };

  it('hands the dialog the names, keyed by warehouse id, when the places span two warehouses', async () => {
    control.permissions = ['items:update', 'stock:transfer'];
    control.locations = async () => TWO_WAREHOUSES;
    control.warehouseNames = async () => [
      { id: 'wh-1', name: 'Main' },
      { id: 'wh-2', name: 'Big' },
    ];
    render(await ItemDetail(props));
    expect(transferProps.length).toBeGreaterThan(0);
    expect(transferProps.at(-1)!.warehouseNames).toEqual({ 'wh-1': 'Main', 'wh-2': 'Big' });
    expect(started.filter((r) => r === 'warehouseNames')).toHaveLength(1);
  });

  it('makes no names read for a member without stock:transfer', async () => {
    control.locations = async () => TWO_WAREHOUSES;
    render(await ItemDetail(props));
    expect(started).not.toContain('warehouseNames');
    expect(transferProps).toHaveLength(0);
  });

  it('makes no names read when the places are in one warehouse, even with a warehouse-less Site', async () => {
    control.permissions = ['items:update', 'stock:transfer'];
    control.locations = async () => [
      place('a', 'wh-1'),
      place('b', 'wh-1'),
      place('s', null, null),
      place('stg', 'wh-2', 'staging'),
    ];
    render(await ItemDetail(props));
    expect(started).not.toContain('warehouseNames');
    expect(transferProps.at(-1)!.warehouseNames).toEqual({});
  });

  it('a failed names read still renders the page and the dialog', async () => {
    control.permissions = ['items:update', 'stock:transfer'];
    control.locations = async () => TWO_WAREHOUSES;
    control.warehouseNames = async () => {
      throw new Error('names failed');
    };
    render(await ItemDetail(props));
    expect(screen.getByText(/Last updated by Dana Editor/)).toBeTruthy();
    expect(transferProps.at(-1)!.warehouseNames).toEqual({});
    await flush();
    expect(unhandled).toEqual([]);
  });

  it('a serial item the member can edit and transfer reads the names once, shared', async () => {
    control.permissions = ['items:update', 'stock:transfer'];
    control.locations = async () => TWO_WAREHOUSES;
    control.get = async () => itemRow({ tracking_type: 'serial' });
    render(await ItemDetail(props));
    expect(started.filter((r) => r === 'warehouseNames')).toHaveLength(1);
  });
});
