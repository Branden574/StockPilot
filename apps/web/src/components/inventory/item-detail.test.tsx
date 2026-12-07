import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * I1 (fix wave 2, security review sibling of C1's cross-org attach fix):
 * this HOST computes `canReportProblem` from `can(ctx, 'maintenance_requests
 * :submit')` and `maintenanceRequestsEnabled` from the permission AND
 * `isModuleEnabled(ctx, 'maintenance_requests')` (a module_enabled RPC through
 * `checkModuleAccess` until the 2026-09-22 item-page latency fix; see the
 * module-source block at the end of this file), then wires them into
 * `ReportProblemButton`'s `canSubmit` / `moduleEnabled` props.
 * `ReportProblemButton`'s OWN unit tests (report-problem-button.test.tsx)
 * only prove the component obeys whatever two booleans it is handed —
 * nothing proves this HOST derives or wires them correctly. A prop SWAP
 * (`moduleEnabled={canReportProblem} canSubmit={maintenanceRequestsEnabled}`)
 * would pass every existing test in this codebase.
 *
 * ItemDetail is the single shared component behind THREE wrapping pages
 * (dashboard/inventory/[id], dashboard/books/[id], dashboard/rentals/items/
 * [id] — see the component's own doc comment on canReportProblem), so
 * testing it directly here covers all three launch points in one file.
 *
 * These tests drive the real component through all four (module x
 * permission) combinations and assert the EXACT two booleans
 * `ReportProblemButton` received — a swap fails because module-enabled and
 * permission-granted are independently toggled, never in lockstep. Every
 * OTHER permission (items:update, stock:adjust, stock:transfer, ...) and
 * every OTHER module (price_tracking) is held OFF throughout, so no other
 * gated affordance on this huge component interferes with the one under
 * test here.
 */

// next/dynamic wraps ImageUploader at module scope (item-detail.tsx:17-21).
// Replaced with a component that always renders null — this file has no
// interest in the Photos card, and the real lazy-load machinery has no
// browser to hydrate in under jsdom/happy-dom.
vi.mock('next/dynamic', () => ({
  default: () => () => null,
}));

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

// Every OTHER child component item-detail.tsx renders — stubbed to null.
// This file only cares about ReportProblemButton's props; what the rest of
// this 900+ line component renders is out of scope here.
vi.mock('@/components/inventory/item-activity-panel', () => ({ ItemActivityPanel: () => null }));
vi.mock('@/components/inventory/placements-breakdown', () => ({ PlacementsBreakdown: () => null }));
vi.mock('@/components/inventory/barcode-display', () => ({ BarcodeDisplay: () => null }));
vi.mock('@/components/inventory/duplicate-item-dialog', () => ({ DuplicateItemDialog: () => null }));
vi.mock('@/components/dashboard/charts/cost-trend-island', () => ({ CostTrendIsland: () => null }));
vi.mock('@/components/inventory/item-detail-tabs', () => ({ ItemDetailTabs: () => null }));
vi.mock('@/components/inventory/item-serials-panel', () => ({ ItemSerialsPanel: () => null }));
vi.mock('@/components/inventory/public-visibility-control', () => ({ PublicVisibilityControl: () => null }));
const marketPricePanelProps = vi.fn();
vi.mock('@/components/inventory/market-price-panel', () => ({
  MarketPricePanel: (props: Record<string, unknown>) => {
    marketPricePanelProps(props);
    return null;
  },
}));
vi.mock('@/components/inventory/stock-status-badge', () => ({ StockStatusBadge: () => null }));
vi.mock('@/components/inventory/stock-adjust-dialog', () => ({ StockAdjustDialog: () => null }));
vi.mock('@/components/inventory/stock-transfer-dialog', () => ({ StockTransferDialog: () => null }));
vi.mock('@/components/onboarding/page-tour', () => ({ PageTour: () => null }));

// The ONE component under test in this file — a recording spy, never the
// real implementation (that component's own render/visibility logic is
// covered by report-problem-button.test.tsx).
const reportProblemButtonProps = vi.fn();
vi.mock('@/components/maintenance/report-problem-button', () => ({
  ReportProblemButton: (props: Record<string, unknown>) => {
    reportProblemButtonProps(props);
    return null;
  },
}));

// The member's own database client (ctx.supabase). Nothing reads it unless a
// test sets one: the Charter line's tests do.
const supabaseHolder = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
const ctxHolder = vi.hoisted(() => ({
  current: {
    role: 'staff' as 'owner' | 'admin' | 'manager' | 'staff' | 'viewer',
    permissions: new Set<string>(),
    // `ctx.enabledModules`: the organization's modules as withContext() resolved
    // them (the ACCESS rule: enabled rows, or the all-modules comp).
    enabledModules: new Set<string>(),
  },
}));
// The module answer used to be a module_enabled RPC per module, through this
// helper. It must not be consulted any more: the render already holds the
// answer in ctx. Kept as a spy so a regression back to it fails loudly.
const checkModuleAccessMock = vi.fn(async (..._args: unknown[]) => ({
  enabled: true,
  canManage: false,
}));

vi.mock('@/server/services/context', async (importOriginal) => {
  // The REAL `isModuleEnabled` (not a stand-in): these tests are about the
  // component handing it the right ctx and module id.
  const actual = await importOriginal<typeof import('@/server/services/context')>();
  return {
    ServiceError: class ServiceError extends Error {
      constructor(
        public code: string,
        message: string,
      ) {
        super(message);
        this.name = 'ServiceError';
      }
    },
    isModuleEnabled: actual.isModuleEnabled,
    // The real floors, for canStartCount (Count this item, F1-2).
    assertModuleEnabled: actual.assertModuleEnabled,
    assertPermission: actual.assertPermission,
    withContext: vi.fn(async () => ({
      organizationId: 'org-1',
      userId: 'u1',
      role: ctxHolder.current.role,
      permissions: ctxHolder.current.permissions,
      mfaRequired: false,
      mfaSatisfied: true,
      enabledModules: ctxHolder.current.enabledModules,
      supabase: supabaseHolder.current,
    })),
  };
});

vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: (...args: unknown[]) => checkModuleAccessMock(...args),
}));

const inventoryGet = vi.fn();
const inventoryPlacements = vi.fn(async () => []);
vi.mock('@/server/services/inventory', () => ({
  InventoryService: {
    forCurrentUser: vi.fn(async () => ({
      get: inventoryGet,
      placements: inventoryPlacements,
      // Reserved feeds the On hand / Reserved / Available line. Empty map =
      // nothing reserved, which is the shape these fixtures already assume
      // and which renders no availability line at all.
      reservedQuantityByItemIds: vi.fn(async () => new Map<string, number>()),
    })),
  },
}));

vi.mock('@/server/services/activity', () => ({
  ActivityService: { forCurrentUser: vi.fn(async () => ({ forItem: vi.fn(async () => []) })) },
  // Real formula (activity.ts:207-209) — trivial, but kept faithful rather
  // than an arbitrary stand-in since it feeds a real comparison
  // (auditsInitialExhausted) this component computes unconditionally.
  auditLimitFor: (limit: number) => Math.max(1, Math.ceil(limit / 2)),
}));

vi.mock('@/server/services/item-images', () => ({
  ItemImagesService: {
    forCurrentUser: vi.fn(async () => ({ list: vi.fn(async () => []), signedUrls: vi.fn(async () => new Map()) })),
  },
}));

vi.mock('@/server/services/locations', () => ({
  LocationsService: { forCurrentUser: vi.fn(async () => ({ list: vi.fn(async () => []) })) },
}));

const latestObservation = vi.fn(async (..._args: unknown[]) => ({ id: 'obs-1', price: 12.5 }));
vi.mock('@/server/services/price-tracking', () => ({
  PriceTrackingService: {
    forCurrentUser: vi.fn(async () => ({ getLatestObservation: latestObservation })),
  },
}));

vi.mock('@/server/services/reports', () => ({
  ReportsService: {
    forCurrentUser: vi.fn(async () => ({
      itemCostHistory: vi.fn(async () => ({ pointCount: 0, lastUnitCost: null, avgUnitCost: null, series: [] })),
    })),
  },
}));

vi.mock('@/server/services/custom-fields', () => ({
  CustomFieldsService: { forCurrentUser: vi.fn(async () => ({ listDefinitions: vi.fn(async () => []) })) },
}));

// Constructed via `new SerialsService(ctx)` (item-detail.tsx:127), not
// .forCurrentUser() — a REAL class (not `vi.fn().mockImplementation()`,
// which proved unreliable across `new` call sites once `vi.clearAllMocks()`
// ran between tests) so `new` semantics are never in question.
vi.mock('@/server/services/serials', () => ({
  SerialsService: class SerialsService {
    async list() {
      return { rows: [], total: 0 };
    }
  },
}));

// Constructed via `new WarehousesService(ctx)` only when showSerialsPanel &&
// canEditItem — both false throughout this file (tracking_type: 'none',
// serialsPage.total: 0, items:update never granted) — never actually
// invoked, but the module import must still resolve.
vi.mock('@/server/services/warehouses', () => ({
  WarehousesService: class WarehousesService {
    async listNames() {
      return [];
    }
  },
}));

// Ungroup (0399): the shared-SKU note and Make this its own item. The count
// of other records the viewer can see with this SKU is 0 unless a test sets it.
const skuSiblings = vi.hoisted(() => ({ count: 0 as number | null }));
vi.mock('@/server/services/item-grouping', () => ({
  ItemGroupingService: class {
    async countSkuSiblings() {
      return skuSiblings.count;
    }
  },
}));
// Group selected (0400): the record's display group (read as the viewer) and
// the group line's client island (it needs a router). No group unless a test
// sets one.
const displayGroupHolder = vi.hoisted(() => ({
  map: new Map<string, { id: string; name: string | null; version: number | null }>(),
}));
vi.mock('@/server/services/lib/display-groups', () => ({
  readDisplayGroupsByItemIds: async () => displayGroupHolder.map,
}));
vi.mock('@/components/inventory/group-membership-control', () => ({
  GroupMembershipControl: ({ groupName, canEdit }: { groupName: string | null; canEdit: boolean }) =>
    groupName ? (
      <span data-testid="group-line">
        In group {groupName}
        {canEdit ? ' (remove offered)' : ''}
      </span>
    ) : null,
}));
// The host keeps state the way the real one keeps its open dialog: the page
// re-renders after a split (the action refreshes it), and the host must
// survive that render, not unmount or remount, or its open dialog, with the
// split's result, is torn down (fix round 1, P1).
vi.mock('@/components/inventory/make-own-item-button', async () => {
  const React = await import('react');
  return {
    MakeOwnItemButton: ({ itemId, offer }: { itemId: string; offer: boolean }) => {
      const [opened, setOpened] = React.useState(false);
      return (
        <>
          {offer ? (
            <button type="button" onClick={() => setOpened(true)}>
              make-own:{itemId}
            </button>
          ) : null}
          <span data-testid="make-own-host">
            {opened ? 'dialog-open' : 'closed'}:{itemId}
          </span>
        </>
      );
    },
  };
});

import { ItemDetail } from './item-detail';

const ITEM_ID = '11111111-1111-1111-1111-111111111111';

/** Every field item-detail.tsx reads off `item` (see the file's own `item.`
 *  access sites) — a full, realistic row so no unrelated read throws. */
function itemFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: ITEM_ID,
    name: 'Wall-mounted HVAC unit',
    sku: 'HVAC-WALL-204',
    barcode: null,
    model_number: null,
    item_type: 'product',
    category_id: null,
    supplier_id: null,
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
    updated_by: null,
    updated_at: null,
    ...overrides,
  };
}

/** Grants NONE of the write permissions this component gates on except the
 *  ones each test explicitly sets — keeps every OTHER affordance
 *  (Edit/Duplicate/Adjust/Transfer/PublicVisibility) off so nothing but
 *  ReportProblemButton is exercised. */
function setPermissions(hasMaintenanceSubmit: boolean) {
  const perms = new Set<string>();
  if (hasMaintenanceSubmit) perms.add('maintenance_requests:submit');
  ctxHolder.current = { ...ctxHolder.current, role: 'staff', permissions: perms };
}

/** The organization's enabled modules, as withContext() would hand them over. */
function setModules(...ids: string[]) {
  ctxHolder.current = { ...ctxHolder.current, enabledModules: new Set(ids) };
}

async function renderItemDetail() {
  return render(
    await ItemDetail({ id: ITEM_ID, backHref: '/dashboard/inventory', backLabel: 'Back to inventory' }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  displayGroupHolder.map = new Map();
  supabaseHolder.current = {};
  inventoryGet.mockResolvedValue(itemFixture());
  inventoryPlacements.mockResolvedValue([]);
  setPermissions(true);
  // price_tracking OFF unless a test turns it on; maintenance_requests
  // controlled per test.
  setModules('maintenance_requests');
});

describe('ItemDetail host — ReportProblemButton gating (I1, fix wave 2)', () => {
  it('permission GRANTED + module ENABLED -> canSubmit=true, moduleEnabled=true, prefill.itemId=this item', async () => {
    setPermissions(true);
    setModules('maintenance_requests');
    await renderItemDetail();
    expect(reportProblemButtonProps).toHaveBeenCalledWith(
      expect.objectContaining({ canSubmit: true, moduleEnabled: true, prefill: { itemId: ITEM_ID } }),
    );
  });

  it('permission GRANTED + module DISABLED -> canSubmit=true, moduleEnabled=false (SWAP GUARD: a props swap here would report canSubmit=false, moduleEnabled=true — the opposite of this assertion)', async () => {
    setPermissions(true);
    setModules();
    await renderItemDetail();
    expect(reportProblemButtonProps).toHaveBeenCalledWith(
      expect.objectContaining({ canSubmit: true, moduleEnabled: false }),
    );
  });

  it('permission DENIED + module ENABLED -> canSubmit=false, moduleEnabled=false — permission first: an enabled module is not reported to a viewer who cannot submit (SWAP GUARD: a swap would report canSubmit=false, moduleEnabled=true here)', async () => {
    setPermissions(false);
    setModules('maintenance_requests');
    await renderItemDetail();
    expect(reportProblemButtonProps).toHaveBeenCalledWith(
      expect.objectContaining({ canSubmit: false, moduleEnabled: false }),
    );
  });

  it('permission DENIED + module DISABLED -> canSubmit=false, moduleEnabled=false', async () => {
    setPermissions(false);
    setModules();
    await renderItemDetail();
    expect(reportProblemButtonProps).toHaveBeenCalledWith(
      expect.objectContaining({ canSubmit: false, moduleEnabled: false }),
    );
  });

  it('moduleEnabled follows the maintenance_requests MODULE, not the permission and not another module', async () => {
    setPermissions(true);
    // Another optional module on, maintenance_requests off: must read false.
    setModules('price_tracking');
    await renderItemDetail();
    expect(reportProblemButtonProps).toHaveBeenCalledWith(
      expect.objectContaining({ canSubmit: true, moduleEnabled: false }),
    );
  });
});

/**
 * The module answers come from `ctx.enabledModules`, the set withContext()
 * already resolved for this request with the ACCESS rule (lib/modules/
 * effective-modules: an enabled organization_modules row, or the all-modules
 * comp). That is what module_enabled() answers since migration 0354 for a
 * member's own organization, and it is the set the sidebar renders from. What
 * changed is the cost: production logs (2026-09-22) showed the two
 * module_enabled RPCs as two more serial levels of this page.
 */
describe('ItemDetail host — module flags come from ctx.enabledModules (no module_enabled round trip)', () => {
  const ISBN = '9780306406157';

  it('never consults checkModuleAccess (the per-module RPC), whatever the permissions and modules', async () => {
    setPermissions(true);
    setModules('maintenance_requests', 'price_tracking');
    inventoryGet.mockResolvedValue(itemFixture({ barcode: ISBN, item_type: 'book' }));
    await renderItemDetail();
    expect(checkModuleAccessMock).not.toHaveBeenCalled();
  });

  it('price_tracking ON in ctx + an ISBN barcode -> the market price panel renders with the latest observation', async () => {
    setModules('price_tracking');
    inventoryGet.mockResolvedValue(itemFixture({ barcode: ISBN, item_type: 'book' }));
    await renderItemDetail();
    expect(latestObservation).toHaveBeenCalledWith(ITEM_ID);
    expect(marketPricePanelProps).toHaveBeenCalledWith(
      expect.objectContaining({ initial: { id: 'obs-1', price: 12.5 } }),
    );
  });

  it('price_tracking OFF in ctx -> no panel and no observation read, even for an ISBN', async () => {
    setModules('maintenance_requests');
    inventoryGet.mockResolvedValue(itemFixture({ barcode: ISBN, item_type: 'book' }));
    await renderItemDetail();
    expect(latestObservation).not.toHaveBeenCalled();
    expect(marketPricePanelProps).not.toHaveBeenCalled();
  });

  it('a core-only module set (what a failed modules read resolves to) turns both optional modules off', async () => {
    setPermissions(true);
    setModules();
    inventoryGet.mockResolvedValue(itemFixture({ barcode: ISBN, item_type: 'book' }));
    await renderItemDetail();
    expect(marketPricePanelProps).not.toHaveBeenCalled();
    expect(reportProblemButtonProps).toHaveBeenCalledWith(
      expect.objectContaining({ moduleEnabled: false }),
    );
  });
});

// ── F1-2: "Count this item" ─────────────────────────────────────────────────
//
// Shown to a manager who can start a count (canStartCount: the module,
// cycle_counts:assign, stock:adjust and the manager role: the floors the
// recount itself runs), on an item a count can include (active, not rental,
// not a kit). The button's own behaviour is tested in
// recount-selection.test.tsx; here, only whether this host renders it.

const countThisItem = vi.hoisted(() => ({ props: vi.fn() }));
vi.mock('@/components/exceptions/count-this-item-button', () => ({
  CountThisItemButton: (props: Record<string, unknown>) => {
    countThisItem.props(props);
    return null;
  },
}));

describe('ItemDetail host — Count this item (F1-2)', () => {
  function asMember(role: 'owner' | 'admin' | 'manager' | 'staff' | 'viewer', perms: string[], modules: string[]) {
    ctxHolder.current = { role, permissions: new Set(perms), enabledModules: new Set(modules) };
  }
  const BOTH = ['cycle_counts:assign', 'stock:adjust'];

  it('a manager who can start counts gets it on a countable item', async () => {
    asMember('manager', BOTH, ['cycle_counts']);
    await renderItemDetail();
    expect(countThisItem.props).toHaveBeenCalledWith({ itemId: ITEM_ID });
  });

  // Mutation caught: gating on stock:adjust alone (staff hold it).
  it('staff (even with both keys by override) do not', async () => {
    asMember('staff', BOTH, ['cycle_counts']);
    await renderItemDetail();
    expect(countThisItem.props).not.toHaveBeenCalled();
  });

  it('not without the cycle_counts module, or without cycle_counts:assign', async () => {
    asMember('manager', BOTH, []);
    await renderItemDetail();
    asMember('manager', ['stock:adjust'], ['cycle_counts']);
    await renderItemDetail();
    expect(countThisItem.props).not.toHaveBeenCalled();
  });

  it('not on rental equipment, a kit or an archived item', async () => {
    asMember('manager', BOTH, ['cycle_counts']);
    for (const o of [{ is_rental: true }, { is_bundle: true }, { status: 'archived' }]) {
      inventoryGet.mockResolvedValue(itemFixture(o));
      await renderItemDetail();
    }
    expect(countThisItem.props).not.toHaveBeenCalled();
  });
});

describe('ItemDetail: a SKU other records share (Ungroup, 0399)', () => {
  beforeEach(() => {
    skuSiblings.count = 0;
  });

  it('after a split leaves no other record on the SKU, the editor\'s host stays mounted (not offered), so its open result survives the refresh', async () => {
    skuSiblings.count = 1;
    ctxHolder.current = { ...ctxHolder.current, permissions: new Set(['items:update']) };
    const { rerender } = await renderItemDetail();
    fireEvent.click(screen.getByRole('button', { name: `make-own:${ITEM_ID}` }));
    expect(screen.getByTestId('make-own-host')).toHaveTextContent(`dialog-open:${ITEM_ID}`);
    // The page as the action's refresh renders it: the record's SKU is its own.
    skuSiblings.count = 0;
    rerender(
      await ItemDetail({ id: ITEM_ID, backHref: '/dashboard/inventory', backLabel: 'Back to inventory' }),
    );
    expect(screen.queryByText(/is also used by/)).toBeNull();
    expect(screen.queryByRole('button', { name: /make-own:/ })).toBeNull();
    // Same host, same state: the open dialog was not torn down or reset.
    expect(screen.getByTestId('make-own-host')).toHaveTextContent(`dialog-open:${ITEM_ID}`);
  });

  it('kits and family members never get the host, and a viewer who cannot edit never does', async () => {
    skuSiblings.count = 0;
    ctxHolder.current = { ...ctxHolder.current, permissions: new Set(['items:update']) };
    inventoryGet.mockResolvedValue(itemFixture({ is_bundle: true }));
    await renderItemDetail();
    expect(screen.queryByTestId('make-own-host')).toBeNull();
    inventoryGet.mockResolvedValue(itemFixture({ group_id: '99999999-9999-4999-8999-999999999999' }));
    await renderItemDetail();
    expect(screen.queryByTestId('make-own-host')).toBeNull();
    inventoryGet.mockResolvedValue(itemFixture());
    ctxHolder.current = { ...ctxHolder.current, permissions: new Set<string>() };
    await renderItemDetail();
    expect(screen.queryByTestId('make-own-host')).toBeNull();
  });

  it('says how many other records the viewer can see share the SKU, and offers Make this its own item to an editor', async () => {
    skuSiblings.count = 1;
    ctxHolder.current = { ...ctxHolder.current, permissions: new Set(['items:update']) };
    await renderItemDetail();
    expect(
      screen.getByText(
        // Fix round 2, R2-3: every field the edit fans out, the edit form's phrase.
        'SKU HVAC-WALL-204 is also used by 1 other record you can see. Editing the name, SKU, cost, price, description, category, barcode, reorder levels, item type, size and other variant details, or product family changes all of them.',
      ),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: `make-own:${ITEM_ID}` })).toBeTruthy();
  });

  it('Group selected: names the record\'s group, and offers Remove from group to an editor only', async () => {
    displayGroupHolder.map = new Map([[ITEM_ID, { id: 'g1', name: 'Polo XXXL', version: 2 }]]);
    ctxHolder.current = { ...ctxHolder.current, permissions: new Set(['items:update']) };
    await renderItemDetail();
    expect(screen.getByTestId('group-line')).toHaveTextContent('In group Polo XXXL (remove offered)');
    cleanup();
    ctxHolder.current = { ...ctxHolder.current, permissions: new Set<string>() };
    await renderItemDetail();
    expect(screen.getByTestId('group-line')).toHaveTextContent('In group Polo XXXL');
    expect(screen.getByTestId('group-line')).not.toHaveTextContent('remove offered');
    displayGroupHolder.map = new Map();
    cleanup();
    await renderItemDetail();
    expect(screen.queryByTestId('group-line')).toBeNull();
  });

  it('a viewer who cannot edit items reads the note but gets no button', async () => {
    skuSiblings.count = 2;
    ctxHolder.current = { ...ctxHolder.current, permissions: new Set<string>() };
    await renderItemDetail();
    expect(screen.getByText(/is also used by 2 other records you can see/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /make-own:/ })).toBeNull();
  });

  it('a kit or a product-family member says why it keeps its SKU instead of offering the button', async () => {
    skuSiblings.count = 1;
    ctxHolder.current = { ...ctxHolder.current, permissions: new Set(['items:update']) };
    inventoryGet.mockResolvedValue(itemFixture({ is_bundle: true }));
    await renderItemDetail();
    expect(screen.getByText("Kits keep their SKU and can't be ungrouped.")).toBeTruthy();
    expect(screen.queryByRole('button', { name: /make-own:/ })).toBeNull();
  });

  it('no note when no other record the viewer can see shares the SKU, or when the count could not be read', async () => {
    skuSiblings.count = 0;
    await renderItemDetail();
    expect(screen.queryByText(/is also used by/)).toBeNull();
    skuSiblings.count = null;
    await renderItemDetail();
    expect(screen.queryByText(/is also used by/)).toBeNull();
  });
});

/**
 * THE ITEM'S CHARTER (B52). A read-only line in Details names the charter the
 * record belongs to, so a charter change can be seen on the item page. The
 * name is read as the member (their own client, their own organization), so
 * the line shows only a charter the member can read; anything else shows no
 * line. An item with no charter has no line and reads nothing for it.
 */
describe("ItemDetail: the item's charter (B52)", () => {
  const CHARTER_ID = '22222222-2222-2222-2222-222222222222';

  /** A stand-in for the member's client: answers the one charters read. */
  function charterClient(answer: () => Promise<{ data: unknown; error: unknown }>) {
    const calls: Array<{ table: string; select: string; filters: Array<[string, unknown]> }> = [];
    supabaseHolder.current = {
      from(table: string) {
        const call = { table, select: '', filters: [] as Array<[string, unknown]> };
        calls.push(call);
        const query = {
          select(columns: string) {
            call.select = columns;
            return query;
          },
          eq(column: string, value: unknown) {
            call.filters.push([column, value]);
            return query;
          },
          maybeSingle: () => answer(),
        };
        return query;
      },
    };
    return calls;
  }

  /** The Details rows as [label, value] pairs. */
  const rows = () =>
    [...document.querySelectorAll('[data-slot="key-value-row"]')].map((row) => [
      row.querySelector('dt')?.textContent ?? '',
      row.querySelector('dd')?.textContent ?? '',
    ]);
  const labels = () => rows().map(([label]) => label);

  it('names the charter, read as the member inside their organization', async () => {
    const calls = charterClient(async () => ({
      data: { id: CHARTER_ID, name: 'North Campus', status: 'active' },
      error: null,
    }));
    inventoryGet.mockResolvedValue(itemFixture({ charter_id: CHARTER_ID }));
    await renderItemDetail();
    expect(rows()).toContainEqual(['Charter', 'North Campus']);
    expect(calls).toEqual([
      {
        table: 'charters',
        select: 'id, name, status',
        filters: [
          ['organization_id', 'org-1'],
          ['id', CHARTER_ID],
        ],
      },
    ]);
  });

  it('is read-only: the line holds no link, button or field', async () => {
    charterClient(async () => ({
      data: { id: CHARTER_ID, name: 'North Campus', status: 'active' },
      error: null,
    }));
    inventoryGet.mockResolvedValue(itemFixture({ charter_id: CHARTER_ID }));
    await renderItemDetail();
    const row = [...document.querySelectorAll('[data-slot="key-value-row"]')].find(
      (r) => r.querySelector('dt')?.textContent === 'Charter',
    );
    expect(row).toBeTruthy();
    expect(row!.querySelector('a, button, input, select, textarea')).toBeNull();
  });

  it('marks a charter that is no longer active, as the lists do', async () => {
    charterClient(async () => ({
      data: { id: CHARTER_ID, name: 'North Campus', status: 'archived' },
      error: null,
    }));
    inventoryGet.mockResolvedValue(itemFixture({ charter_id: CHARTER_ID }));
    await renderItemDetail();
    expect(rows()).toContainEqual(['Charter', 'North Campus (archived)']);
  });

  it('an item with no charter has no line and reads nothing for it', async () => {
    const calls = charterClient(async () => ({ data: null, error: null }));
    inventoryGet.mockResolvedValue(itemFixture({ charter_id: null }));
    await renderItemDetail();
    expect(labels()).toContain('Category');
    expect(labels()).not.toContain('Charter');
    expect(calls).toEqual([]);
  });

  it('a charter the member cannot read shows no line', async () => {
    charterClient(async () => ({ data: null, error: null }));
    inventoryGet.mockResolvedValue(itemFixture({ charter_id: CHARTER_ID }));
    await renderItemDetail();
    expect(labels()).toContain('Category');
    expect(labels()).not.toContain('Charter');
  });

  it('a failed charter read shows no line and never fails the page', async () => {
    inventoryGet.mockResolvedValue(itemFixture({ charter_id: CHARTER_ID }));
    charterClient(async () => ({ data: null, error: { message: 'made-up failure' } }));
    await renderItemDetail();
    expect(labels()).toContain('Category');
    expect(labels()).not.toContain('Charter');

    cleanup();
    charterClient(async () => {
      throw new Error('made-up failure');
    });
    await renderItemDetail();
    expect(labels()).toContain('Category');
    expect(labels()).not.toContain('Charter');
  });

  it('the Movements tab, which shows no Details, reads no charter', async () => {
    const calls = charterClient(async () => ({
      data: { id: CHARTER_ID, name: 'North Campus', status: 'active' },
      error: null,
    }));
    inventoryGet.mockResolvedValue(itemFixture({ charter_id: CHARTER_ID }));
    render(
      await ItemDetail({
        id: ITEM_ID,
        backHref: '/dashboard/inventory',
        backLabel: 'Back to inventory',
        tab: 'movements',
      }),
    );
    expect(calls).toEqual([]);
    expect(labels()).not.toContain('Charter');
  });
});
