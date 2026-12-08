import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub } from '@/test/supabase-mock';

/**
 * A destination that COULD NOT BE READ is not a destination that does not
 * exist.
 *
 * Place stock, Transfer stock and the bulk Place read the chosen rack or
 * crate before anything moves. Each read took `data` and ignored `error`, so
 * a read that failed (a timeout, a dropped connection) answered "Destination
 * location not found in your organization." for a rack the person could see
 * on the page, and nothing was reported. Now a failed read is reported once
 * and answers the try-again sentence every other failed read in these
 * services answers; a read that succeeds with no row still says not found.
 * Made-up ids.
 */

vi.mock('next/cache', () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: vi.fn((fn: unknown) => fn),
}));

const { reportError, mockTransferStock, mockFindOrCreate, ctxRef } = vi.hoisted(() => ({
  reportError: vi.fn(async () => {}),
  mockTransferStock: vi.fn(async () => undefined),
  mockFindOrCreate: vi.fn(async () => ({ id: 'new-loc' })),
  ctxRef: { ctx: null as unknown },
}));

vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('@/server/services/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/context')>()),
  withContext: vi.fn(async () => ctxRef.ctx),
}));
vi.mock('@/server/services/inventory', () => ({
  InventoryService: class {
    transferStock = mockTransferStock;
    stampPlacementBin = vi.fn(async () => undefined);
    assertBookCratePlacementAllowed = vi.fn(async () => new Map());
    syncBookCratePlacement = vi.fn(async () => ({
      syncedItemIds: [],
      failedItemIds: [],
      skippedItemIds: [],
      staleItemIds: [],
      unplacedItemIds: [],
      rackPreservedItemIds: [],
      cratePreservedItemIds: [],
    }));
  },
}));
vi.mock('@/server/services/locations', () => ({
  LocationsService: class {
    findOrCreatePlacementDestination = mockFindOrCreate;
    findRackOrCrate = vi.fn(async () => null);
  },
}));

import { bulkPlaceStockAction, placeStockAction, transferStockAction } from './inventory';

const ITEM = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ITEM_TWO = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const FROM = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const RACK = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ORG = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

/** PostgREST's answer for a read that timed out. Its text must never reach the page. */
const READ_FAILED = {
  code: '57014',
  message: 'canceling statement due to statement timeout on relation "locations"',
};

function context(locations: { data: unknown; error: { code: string; message: string } | null }) {
  const stub = makeSupabaseStub({ 'locations.select': locations });
  ctxRef.ctx = {
    organizationId: ORG,
    userId: 'user-made-up',
    role: 'admin',
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set(),
    supabase: stub.client,
  };
}

const ACTIONS = [
  [
    'Place stock',
    'actions.inventory.place_stock.destination_read',
    () =>
      placeStockAction({
        itemId: ITEM,
        fromLocationId: FROM,
        quantity: 2,
        destination: { existingLocationId: RACK },
      }),
  ],
  [
    'Transfer stock',
    'actions.inventory.transfer_stock.destination_read',
    () =>
      transferStockAction({
        itemId: ITEM,
        fromLocationId: FROM,
        quantity: 2,
        destination: { existingLocationId: RACK },
      }),
  ],
  [
    'Place stock (several items)',
    'actions.inventory.bulk_place_stock.destination_read',
    () =>
      bulkPlaceStockAction({
        placements: [
          { itemId: ITEM, fromLocationId: FROM, quantity: 1 },
          { itemId: ITEM_TWO, fromLocationId: FROM, quantity: 3 },
        ],
        destination: { existingLocationId: RACK },
      }),
  ],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe.each(ACTIONS)('%s: the destination read', (_name, tag, run) => {
  it('failed: says to try again, never "not found", reports it once and moves nothing', async () => {
    context({ data: null, error: READ_FAILED });
    const res = await run();
    expect(res).toEqual({
      ok: false,
      error: { code: 'internal_error', message: 'An internal error occurred. Please try again.' },
    });
    expect(JSON.stringify(res)).not.toMatch(/not found|statement timeout|relation/i);
    expect(reportError).toHaveBeenCalledTimes(1);
    const [reported, where] = reportError.mock.calls[0] as unknown as [
      Error,
      Record<string, unknown>,
    ];
    expect(reported).toBeInstanceOf(Error);
    // The code only: the read's own text can quote the request.
    expect(reported.message).toBe('destination location read failed: 57014');
    expect(where).toMatchObject({ tag, organizationId: ORG });
    expect(mockTransferStock).not.toHaveBeenCalled();
    expect(mockFindOrCreate).not.toHaveBeenCalled();
  });

  it('answered with no row: still "not found", and nothing is reported', async () => {
    context({ data: null, error: null });
    const res = await run();
    expect(res).toEqual({
      ok: false,
      error: {
        code: 'validation_error',
        message: 'Destination location not found in your organization.',
      },
    });
    expect(reportError).not.toHaveBeenCalled();
    expect(mockTransferStock).not.toHaveBeenCalled();
  });

  it('answered with the rack: goes on as before', async () => {
    context({ data: { id: RACK, warehouse_id: 'w-made-up', kind: 'rack' }, error: null });
    const res = await run();
    expect(res.ok).toBe(true);
    expect(reportError).not.toHaveBeenCalled();
    expect(mockTransferStock).toHaveBeenCalled();
  });
});
