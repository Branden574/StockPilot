import { beforeEach, describe, expect, it, vi } from 'vitest';

import { callArgs, makeSupabaseStub, type MockCall, type SupabaseStub } from '@/test/supabase-mock';

// unstable_cache/revalidateTag: the actions under test import the
// inventory-list loader (cache invalidation helper), whose module graph
// builds unstable_cache wrappers at import time.
vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: vi.fn((fn: unknown) => fn),
}));

// ---------------------------------------------------------------------------
// Hoisted mocks — must be declared before any imports that trigger the mocked
// modules (vi.hoisted runs before module evaluation).
//
// placeStockAction resolves `withContext()` once, then constructs
// `new InventoryService(ctx)` / `new LocationsService(ctx)` and uses
// `ctx.supabase` directly for the org-verification lookups. So we mock:
//  - withContext() → returns a ServiceContext-shaped object whose supabase is
//    a configurable stub (controls the locations/warehouses verification rows).
//  - the InventoryService / LocationsService classes → spy constructors whose
//    instances expose transferStock / stampPlacementBin / findOrCreatePlacementDestination
//    spies — the SAME methods the action actually calls (dedup-safe rack
//    lookup + the post-transfer bin_location label stamp).
// ---------------------------------------------------------------------------

const {
  mockTransferStock,
  mockStampPlacementBin,
  mockAssertBookCrate,
  mockSyncBookCrate,
  mockFindOrCreateRackOrCrate,
  mockFindRackOrCrate,
  ctxRef,
} = vi.hoisted(() => ({
  mockTransferStock: vi.fn(async () => undefined),
  mockStampPlacementBin: vi.fn(async () => undefined),
  // The book-crate confirmation gate + post-move summary reconciliation. Both
  // default to "nothing to do" so the pre-existing rack cases below are
  // unaffected; the dedicated crate suite drives their real behaviour.
  mockAssertBookCrate: vi.fn(async () => new Map()),
  mockSyncBookCrate: vi.fn(async () => ({
    syncedItemIds: [] as string[],
    failedItemIds: [] as string[],
    skippedItemIds: [] as string[],
    staleItemIds: [] as string[],
    unplacedItemIds: [] as string[],
    rackPreservedItemIds: [] as string[],
    cratePreservedItemIds: [] as string[],
  })),
  mockFindOrCreateRackOrCrate: vi.fn(async () => ({ id: 'new-loc-99' })),
  mockFindRackOrCrate: vi.fn(async () => null as { id: string } | null),
  ctxRef: { ctx: null as unknown },
}));

vi.mock('@/server/services/context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/services/context')>();
  return {
    ...actual,
    withContext: vi.fn(async () => ctxRef.ctx),
  };
});

vi.mock('@/server/services/inventory', () => ({
  InventoryService: class {
    transferStock = mockTransferStock;
    stampPlacementBin = mockStampPlacementBin;
    assertBookCratePlacementAllowed = mockAssertBookCrate;
    syncBookCratePlacement = mockSyncBookCrate;
  },
}));

vi.mock('@/server/services/locations', () => ({
  LocationsService: class {
    findOrCreatePlacementDestination = mockFindOrCreateRackOrCrate;
    // The READ half, now that the gate runs BEFORE the row is minted. Defaults
    // to "nothing to reuse", so these suites still exercise the create path and
    // `findOrCreatePlacementDestination` is still what actually mints.
    findRackOrCrate = mockFindRackOrCrate;
  },
}));

import { ServiceError } from '@/server/services/context';
import { placeStockAction } from './inventory';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const ITEM_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const FROM_LOC = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const EXISTING_LOC = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const WAREHOUSE_ID = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
const ORG_ID = 'org-test';

/**
 * Install a fresh org context whose supabase stub answers the destination
 * verification lookups. `locationRow`/`warehouseRow` default to a valid
 * same-org row; pass `null` to simulate a cross-tenant / missing row.
 */
function installContext(opts: {
  locationRow?: Record<string, unknown> | null;
  warehouseRow?: Record<string, unknown> | null;
} = {}): SupabaseStub {
  const locationRow =
    'locationRow' in opts
      ? opts.locationRow
      : { id: EXISTING_LOC, warehouse_id: WAREHOUSE_ID, kind: 'rack' };
  const warehouseRow = 'warehouseRow' in opts ? opts.warehouseRow : { id: WAREHOUSE_ID };
  const stub = makeSupabaseStub({
    'locations.select': { data: locationRow ?? null, error: null },
    'warehouses.select': { data: warehouseRow ?? null, error: null },
  });
  ctxRef.ctx = {
    organizationId: ORG_ID,
    userId: 'user-test',
    role: 'admin',
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set(),
    supabase: stub.client,
  };
  return stub;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockTransferStock.mockResolvedValue(undefined);
  mockStampPlacementBin.mockResolvedValue(undefined);
  mockAssertBookCrate.mockResolvedValue(new Map());
  mockSyncBookCrate.mockResolvedValue({
    syncedItemIds: [],
    failedItemIds: [],
    skippedItemIds: [],
    staleItemIds: [],
    unplacedItemIds: [],
    rackPreservedItemIds: [],
    cratePreservedItemIds: [],
  });
  mockFindOrCreateRackOrCrate.mockResolvedValue({ id: 'new-loc-99' });
  installContext();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('placeStockAction', () => {
  it('1. places to an existing (same-org) location via transfer_stock', async () => {
    const result = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      quantity: 5,
      notes: 'test note',
      destination: { existingLocationId: EXISTING_LOC },
    });

    // No location was created
    expect(mockFindOrCreateRackOrCrate).not.toHaveBeenCalled();

    // transfer_stock was called with the existing location id and correct quantity
    expect(mockTransferStock).toHaveBeenCalledOnce();
    expect(mockTransferStock).toHaveBeenCalledWith({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      toLocationId: EXISTING_LOC,
      quantity: 5,
      notes: 'test note',
    });

    // Action returns ok with the toLocationId
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.toLocationId).toBe(EXISTING_LOC);

    // The placement label is re-stamped after the physical move, using the
    // destination's kind/rack fields (none of which the stub location row
    // sets here, so it's a bare rack with no number/row/name).
    expect(mockStampPlacementBin).toHaveBeenCalledWith([ITEM_ID], {
      kind: 'rack',
      rackNumber: null,
      rackRow: null,
      name: null,
      crateColor: null,
      crateNumber: null,
    });
  });

  it('2. creates a rack (via the dedup-safe findOrCreatePlacementDestination lookup) then transfers to the new location id', async () => {
    const newLocId = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';

    const callOrder: string[] = [];
    // Returns a full `locations` ROW, because that is what the real
    // findOrCreatePlacementDestination returns (select('*')) and what the action now
    // derives the placement label from.
    mockFindOrCreateRackOrCrate.mockImplementation(async () => {
      callOrder.push('create');
      return {
        id: newLocId,
        kind: 'rack',
        name: 'R-42-B',
        rack_number: 'R-42',
        rack_row: 'B',
        crate_color: null,
        crate_number: null,
      };
    });
    mockTransferStock.mockImplementation(async () => {
      callOrder.push('transfer');
    });

    const result = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      quantity: 3,
      destination: {
        newRack: {
          warehouseId: WAREHOUSE_ID,
          rackNumber: 'R-42',
          rackRow: 'B',
        },
      },
    });

    // findOrCreatePlacementDestination (the dedup-safe lookup — Unit A) was called
    // with kind='rack' (no crateColor)
    expect(mockFindOrCreateRackOrCrate).toHaveBeenCalledOnce();
    const createArg = (mockFindOrCreateRackOrCrate.mock.calls[0] as unknown as [Record<string, unknown>])[0];
    expect(createArg.kind).toBe('rack');
    expect(createArg.type).toBe('shelf');
    expect(createArg.warehouseId).toBe(WAREHOUSE_ID);
    expect(createArg.rackNumber).toBe('R-42');
    expect(createArg.rackRow).toBe('B');
    // Derived name: rackNumber-rackRow
    expect(createArg.name).toBe('R-42-B');

    // Transfer was called AFTER create, using the newly created id
    expect(mockTransferStock).toHaveBeenCalledOnce();
    expect(mockTransferStock).toHaveBeenCalledWith({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      toLocationId: newLocId,
      quantity: 3,
      notes: undefined,
    });

    // create happened before transfer
    expect(callOrder).toEqual(['create', 'transfer']);

    // The label stamp comes from the RESOLVED location row, not from what the
    // user typed. findOrCreatePlacementDestination may return a PRE-EXISTING row (a
    // case-insensitive name match), and that row's columns are the truth about
    // that rack/crate — see test 8 for the divergent case.
    expect(mockStampPlacementBin).toHaveBeenCalledWith([ITEM_ID], {
      kind: 'rack',
      rackNumber: 'R-42',
      rackRow: 'B',
      name: 'R-42-B',
      crateColor: null,
      crateNumber: null,
    });

    // Action returns ok with the new location id
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.data.toLocationId).toBe(newLocId);
  });

  it('3. rejects non-positive quantity without calling transfer or create', async () => {
    const zeroResult = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      quantity: 0,
      destination: { existingLocationId: EXISTING_LOC },
    });

    expect(zeroResult.ok).toBe(false);
    if (!zeroResult.ok) expect(zeroResult.error.code).toBe('validation_error');

    const negResult = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      quantity: -1,
      destination: { existingLocationId: EXISTING_LOC },
    });

    expect(negResult.ok).toBe(false);
    if (!negResult.ok) expect(negResult.error.code).toBe('validation_error');

    // No transfer or location creation was attempted
    expect(mockTransferStock).not.toHaveBeenCalled();
    expect(mockFindOrCreateRackOrCrate).not.toHaveBeenCalled();
  });

  it('4. maps an insufficient_stock RPC error to a friendly message (not raw internal_error)', async () => {
    // transfer_stock raises P0001 `insufficient_stock`; the service wraps it as
    // ServiceError('internal_error', '...insufficient_stock...').
    mockTransferStock.mockRejectedValueOnce(
      new ServiceError('internal_error', 'insufficient_stock: cannot move 100 of 5'),
    );

    const result = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      quantity: 100,
      destination: { existingLocationId: EXISTING_LOC },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('validation_error');
      expect(result.error.message).toBe("Can't place more than is available.");
    }
  });

  it('5. (FIX A) rejects an existingLocationId NOT in the caller org — no transfer', async () => {
    // Org-scoped lookup returns no row (forged/cross-tenant location id).
    installContext({ locationRow: null });

    const result = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      quantity: 5,
      destination: { existingLocationId: EXISTING_LOC },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('validation_error');
      expect(result.error.message).toMatch(/not found in your organization/i);
    }
    // The cross-tenant write never reaches transfer_stock.
    expect(mockTransferStock).not.toHaveBeenCalled();
    expect(mockFindOrCreateRackOrCrate).not.toHaveBeenCalled();
  });

  it('6. (FIX A) rejects placing INTO a staging/unplaced bucket', async () => {
    installContext({ locationRow: { id: EXISTING_LOC, warehouse_id: WAREHOUSE_ID, kind: 'staging' } });

    const result = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      quantity: 5,
      destination: { existingLocationId: EXISTING_LOC },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/rack or crate/i);
    expect(mockTransferStock).not.toHaveBeenCalled();
  });

  it('7. (FIX A) rejects a newRack under a warehouse NOT in the caller org — no create/transfer', async () => {
    installContext({ warehouseRow: null });

    const result = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      quantity: 3,
      destination: {
        newRack: { warehouseId: WAREHOUSE_ID, rackNumber: 'R-42' },
      },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/warehouse not found in your organization/i);
    expect(mockFindOrCreateRackOrCrate).not.toHaveBeenCalled();
    expect(mockTransferStock).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// B38: stock in the organization-level Staging bucket (0194, a location with
// no warehouse) is placed through THIS action, unchanged. The action never
// reads the source's warehouse: the destination is verified in the caller's
// org (and, for a new rack or crate, its warehouse), and transfer_stock rules
// on the move (0365: below manager, a source with no warehouse is writable and
// the destination's warehouse must be the caller's). These pin that the page's
// new warehouse choice adds no new write path.
// ---------------------------------------------------------------------------

describe('placeStockAction: out of the organization-level bucket (B38)', () => {
  const ORG_STAGING = 'ffffffff-ffff-ffff-ffff-ffffffffffff';

  it('moves the units from the organization bucket into the rack picked in the chosen warehouse', async () => {
    const result = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: ORG_STAGING,
      quantity: 6,
      destination: { existingLocationId: EXISTING_LOC },
    });

    expect(result.ok).toBe(true);
    expect(mockTransferStock).toHaveBeenCalledOnce();
    expect(mockTransferStock).toHaveBeenCalledWith({
      itemId: ITEM_ID,
      fromLocationId: ORG_STAGING,
      toLocationId: EXISTING_LOC,
      quantity: 6,
      notes: undefined,
    });
    // A put-away like any other: the rack label follows the stock.
    expect(mockStampPlacementBin).toHaveBeenCalledOnce();
  });

  it('a new rack for it is resolved and created in the warehouse the person chose', async () => {
    const result = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: ORG_STAGING,
      quantity: 6,
      destination: { newRack: { warehouseId: WAREHOUSE_ID, rackNumber: '14', rackRow: 'D' } },
    });

    expect(result.ok).toBe(true);
    expect(mockFindRackOrCrate).toHaveBeenCalledOnce();
    expect(mockFindOrCreateRackOrCrate).toHaveBeenCalledOnce();
    expect(
      (mockFindOrCreateRackOrCrate.mock.calls[0] as unknown as [Record<string, unknown>])[0],
    ).toMatchObject({
      kind: 'rack',
      warehouseId: WAREHOUSE_ID,
      name: '14-D',
    });
    expect(mockTransferStock).toHaveBeenCalledWith(
      expect.objectContaining({ fromLocationId: ORG_STAGING, toLocationId: 'new-loc-99' }),
    );
  });

  // The warehouse is read under the caller's own access (warehouses_select:
  // a manager, or someone assigned to it), so no row is also what a staff
  // member gets for a warehouse they are not assigned to. On the web that is
  // where their new rack in another warehouse stops, before the mint's check.
  it("a chosen warehouse the caller cannot read (another organization's, or for staff one they are not assigned to) is refused before anything is resolved or moved", async () => {
    installContext({ warehouseRow: null });
    const result = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: ORG_STAGING,
      quantity: 6,
      destination: { newRack: { warehouseId: WAREHOUSE_ID, rackNumber: '14' } },
    });

    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.error.message).toMatch(/warehouse not found in your organization/i);
    expect(mockFindRackOrCrate).not.toHaveBeenCalled();
    expect(mockFindOrCreateRackOrCrate).not.toHaveBeenCalled();
    expect(mockTransferStock).not.toHaveBeenCalled();
  });

  it("the mint's warehouse refusal reaches the person as a sentence, and nothing moves", async () => {
    mockFindOrCreateRackOrCrate.mockRejectedValueOnce(
      new ServiceError('forbidden', 'You can only move stock between warehouses you work in.'),
    );
    const result = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: ORG_STAGING,
      quantity: 6,
      destination: { newRack: { warehouseId: WAREHOUSE_ID, rackNumber: '14' } },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('forbidden');
      expect(result.error.message).toBe('You can only move stock between warehouses you work in.');
    }
    expect(mockTransferStock).not.toHaveBeenCalled();
  });
});

// L121 — PUT STAGED STOCK BACK ON A SITE.
//
// A cancelled pick restocks to Staging; a warehouse whose stock sits on its
// Site (no racks) could not put it back. Place now offers the Site, and the
// stock moves through the same transfer_stock path. What must NOT happen is the
// label stamp: stampPlacementBin would write the Site's NAME ("Main
// Distribution Center", "Warehouse A") over bin_location, the rack label every pick
// slip prints, and a Site name in the rack column is the "items went under rack
// Warehouse A" confusion of 2026-09-24. A Site is kind NULL with a site-ish type; a
// NULL-kind row typed shelf/bin is a legacy PLACEMENT and keeps its stamp, so
// the destination read must carry `type`. The answer below hands back only the
// columns the query SELECTED, as PostgREST does, so a read that forgets `type`
// fails here instead of quietly treating every NULL-kind row as a Site.
// ---------------------------------------------------------------------------

function installProjectingContext(row: Record<string, unknown>): SupabaseStub {
  const stub = makeSupabaseStub({
    'locations.select': (call: MockCall) => {
      const columns = String(callArgs(call, 'select')?.[0] ?? '')
        .split(',')
        .map((c) => c.trim());
      return {
        data: Object.fromEntries(Object.entries(row).filter(([key]) => columns.includes(key))),
        error: null,
      };
    },
    'warehouses.select': { data: { id: WAREHOUSE_ID }, error: null },
  });
  ctxRef.ctx = {
    organizationId: ORG_ID,
    userId: 'user-test',
    role: 'admin',
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set(),
    supabase: stub.client,
  };
  return stub;
}

const SITE_ROW = {
  id: EXISTING_LOC,
  warehouse_id: WAREHOUSE_ID,
  kind: null,
  type: 'warehouse',
  name: 'Main Distribution Center',
  rack_number: null,
  rack_row: null,
  crate_color: null,
  crate_number: null,
};

describe('placeStockAction onto a Site (L121)', () => {
  it('moves the staged stock onto the Site and keeps the rack label: no stamp', async () => {
    installProjectingContext(SITE_ROW);
    const result = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      quantity: 1,
      destination: { existingLocationId: EXISTING_LOC },
    });
    expect(result.ok).toBe(true);
    expect(mockTransferStock).toHaveBeenCalledWith({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      toLocationId: EXISTING_LOC,
      quantity: 1,
      notes: undefined,
    });
    expect(mockStampPlacementBin).not.toHaveBeenCalled();
    // A book's crate summary still follows the holdings, as on every move.
    expect(mockSyncBookCrate).toHaveBeenCalledOnce();
  });

  it('a room is a Site too', async () => {
    installProjectingContext({ ...SITE_ROW, type: 'room', name: 'Back Room' });
    const result = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      quantity: 1,
      destination: { existingLocationId: EXISTING_LOC },
    });
    expect(result.ok).toBe(true);
    expect(mockStampPlacementBin).not.toHaveBeenCalled();
  });

  it('a NULL-kind legacy SHELF is a placement, decided by its type: still stamped', async () => {
    installProjectingContext({ ...SITE_ROW, type: 'shelf', name: 'Shelf 3' });
    const result = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      quantity: 1,
      destination: { existingLocationId: EXISTING_LOC },
    });
    expect(result.ok).toBe(true);
    expect(mockStampPlacementBin).toHaveBeenCalledWith(
      [ITEM_ID],
      expect.objectContaining({ kind: null, name: 'Shelf 3' }),
    );
  });

  it('a rack is stamped exactly as before', async () => {
    installProjectingContext({ ...SITE_ROW, kind: 'rack', type: 'shelf', name: '1-A', rack_number: '1', rack_row: 'A' });
    const result = await placeStockAction({
      itemId: ITEM_ID,
      fromLocationId: FROM_LOC,
      quantity: 1,
      destination: { existingLocationId: EXISTING_LOC },
    });
    expect(result.ok).toBe(true);
    expect(mockStampPlacementBin).toHaveBeenCalledWith(
      [ITEM_ID],
      expect.objectContaining({ kind: 'rack', rackNumber: '1', rackRow: 'A', name: '1-A' }),
    );
  });
});
