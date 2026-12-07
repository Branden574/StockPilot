import { ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY, type ModuleId } from '@stockpilot/core';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withApiContext } from '@/lib/auth/api-context';
import { ForbiddenError } from '@/lib/auth/warehouse';
import { reportError } from '@/lib/error-reporter';
import { ServiceError } from '@/server/services/context';
import { BundlesService } from '@/server/services/bundles';
import { CycleCountsService } from '@/server/services/cycle-counts';
import { InventoryService } from '@/server/services/inventory';
import { OrderRequestsService } from '@/server/services/order-requests';
import { linkFamily, suggestFamilies, unlinkItems } from '@/server/services/product-group-linking';
import { RentalsService } from '@/server/services/rentals';

import { POST as distribute } from './v1/bundles/[id]/distribute/route';
import { POST as reassignCount } from './v1/cycle-counts/[id]/reassign/route';
import { POST as releaseCount } from './v1/cycle-counts/[id]/release/route';
import { GET as staging } from './v1/inventory/staging/route';
import { GET as itemHistory } from './v1/items/[id]/history/route';
import { POST as transfer } from './v1/items/[id]/transfer/route';
import { POST as createItem } from './v1/items/route';
import { POST as createSizedVariants } from './v1/items/sized-variants/route';
import {
  DELETE as removeLine,
  PATCH as updateLine,
  POST as addLines,
} from './v1/orders/[id]/lines/route';
import { POST as pickLine } from './v1/orders/[id]/pick-line/route';
import { POST as transition } from './v1/orders/[id]/transition/route';
import { DELETE as unlink, GET as suggest, POST as link } from './v1/product-groups/linking/route';
import { POST as createRental } from './v1/rentals/route';

/**
 * The phone's item, staging, order, count and kit routes that used to answer
 * their catch by hand, now through serviceErrorResponse (or, for the kit
 * outbox route, serviceErrorStatus with only details.reason, and its fault
 * through forbiddenOrInternalResponse):
 *
 *   - a refusal keeps its own status and words, and the details the service
 *     wrote (a plan limit is the 409 every other route answers);
 *   - a warehouse refusal is a 403 with its words, but when the caller's own
 *     access could not be read it is the retryable 503, never a final "no
 *     access";
 *   - a fault (internal_error, or anything else) is reported once under the
 *     route's tag and answered with the fixed sentence: none of the
 *     database's text, cause or hint, and none of an internal error's
 *     details.
 *
 * Each service method throws whatever the case names, so this proves the
 * routes' mapping only, not which answers their services can produce today.
 * Where the services stand (route comments say the same): the order and
 * placement services answer a failed access read as a retryable 409, and the
 * staging, linking, count and rental paths raise no warehouse refusal; the
 * 503 is reachable on item create and size runs, item history and kit
 * distribution. The real sources are tested in lib/auth/
 * warehouse.unreadable.test.ts (forcedWarehouseId) and
 * server/services/inventory.itemHistory.test.ts.
 */

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetAt: 0 })),
}));
vi.mock('@/server/loaders/inventory-list', () => ({ revalidateInventoryList: vi.fn() }));
vi.mock('@/server/services/lib/orders-catalog-expiry', () => ({
  expireOrdersCatalogAfterOrderWrite: vi.fn(),
}));
vi.mock('@/server/services/bundles', () => ({ BundlesService: vi.fn() }));
vi.mock('@/server/services/cycle-counts', () => ({ CycleCountsService: vi.fn() }));
vi.mock('@/server/services/inventory', () => ({ InventoryService: vi.fn() }));
vi.mock('@/server/services/order-requests', () => ({ OrderRequestsService: vi.fn() }));
vi.mock('@/server/services/product-groups', () => ({ ProductGroupsService: vi.fn() }));
vi.mock('@/server/services/product-group-linking', () => ({
  linkFamily: vi.fn(),
  suggestFamilies: vi.fn(),
  unlinkItems: vi.fn(),
}));
vi.mock('@/server/services/rentals', () => ({ RentalsService: vi.fn() }));

const ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const THIRD_ID = '33333333-3333-4333-8333-333333333333';
const FIXED_SENTENCE = 'Something went wrong. Please try again.';

let thrown: unknown;

/** A service whose every method throws `thrown`. */
function throwingService(): never {
  return new Proxy(
    {},
    {
      get: (_target, prop) =>
        prop === 'then'
          ? undefined
          : async () => {
              throw thrown;
            },
    },
  ) as never;
}

/** A Supabase client whose every query, once awaited, throws `thrown`. */
function throwingClient(): never {
  const chain: unknown = new Proxy(() => undefined, {
    get: (_target, prop) =>
      prop === 'then'
        ? (_resolve: unknown, reject: (e: unknown) => void) => reject(thrown)
        : () => chain,
    apply: () => chain,
  });
  return chain as never;
}

function ctx() {
  return {
    organizationId: 'org-1',
    userId: 'user-1',
    role: 'admin' as const,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(['sports', 'orders', 'bundles', 'rentals']),
    supabase: throwingClient(),
  };
}

function req(path: string, method = 'GET', body?: unknown): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method,
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
  });
}

const idParams = { params: Promise.resolve({ id: ID }) };

const ROUTES: Array<{ name: string; tag: string; call: () => Promise<Response> }> = [
  {
    name: 'GET /api/v1/inventory/staging',
    tag: 'api.v1.inventory.staging',
    call: () => staging(req('/api/v1/inventory/staging')),
  },
  {
    name: 'GET /api/v1/items/[id]/history',
    tag: 'api.v1.items.history',
    call: () => itemHistory(req(`/api/v1/items/${ID}/history`), idParams),
  },
  {
    name: 'POST /api/v1/items',
    tag: 'api.v1.items.create',
    call: () =>
      createItem(
        req('/api/v1/items', 'POST', {
          name: 'Sample item',
          unitCost: 10,
          retailPrice: 20,
          quantityOnHand: 0,
          reorderPoint: 0,
          reorderQuantity: 0,
        }),
      ),
  },
  {
    name: 'POST /api/v1/items/sized-variants',
    tag: 'api.v1.items.sized-variants.create',
    call: () =>
      createSizedVariants(
        req('/api/v1/items/sized-variants', 'POST', {
          baseName: 'Sample shoe',
          baseSku: null,
          baseBarcode: null,
          description: null,
          categoryId: ID,
          supplierId: null,
          warehouseId: OTHER_ID,
          charterId: null,
          primaryLocationId: null,
          binLocation: null,
          retailPrice: 0,
          unitCost: 0,
          reorderPoint: 0,
          reorderQuantity: 0,
          variants: [{ size: '9', quantity: 1 }],
        }),
      ),
  },
  {
    name: 'POST /api/v1/items/[id]/transfer',
    tag: 'api.v1.items.transfer',
    call: () =>
      transfer(
        req(`/api/v1/items/${ID}/transfer`, 'POST', {
          fromLocationId: OTHER_ID,
          toLocationId: THIRD_ID,
          quantity: 1,
        }),
        idParams,
      ),
  },
  {
    name: 'POST /api/v1/orders/[id]/lines',
    tag: 'api.v1.orders.add_lines',
    call: () =>
      addLines(
        req(`/api/v1/orders/${ID}/lines`, 'POST', { lines: [{ itemId: OTHER_ID, quantity: 1 }] }),
        idParams,
      ),
  },
  {
    name: 'PATCH /api/v1/orders/[id]/lines',
    tag: 'api.v1.orders.update_line',
    call: () =>
      updateLine(
        req(`/api/v1/orders/${ID}/lines`, 'PATCH', { lineId: OTHER_ID, quantity: 2 }),
        idParams,
      ),
  },
  {
    name: 'DELETE /api/v1/orders/[id]/lines',
    tag: 'api.v1.orders.remove_line',
    call: () =>
      removeLine(req(`/api/v1/orders/${ID}/lines?lineId=${OTHER_ID}`, 'DELETE'), idParams),
  },
  {
    name: 'POST /api/v1/orders/[id]/pick-line',
    tag: 'api.v1.orders.pick_line',
    call: () =>
      pickLine(
        req(`/api/v1/orders/${ID}/pick-line`, 'POST', { lineId: OTHER_ID, quantity: 1 }),
        idParams,
      ),
  },
  {
    name: 'POST /api/v1/orders/[id]/transition (approve)',
    tag: 'api.v1.orders.transition',
    call: () =>
      transition(req(`/api/v1/orders/${ID}/transition`, 'POST', { action: 'approve' }), idParams),
  },
  {
    name: 'GET /api/v1/product-groups/linking',
    tag: 'api.v1.product-groups.linking.suggest',
    call: () => suggest(req('/api/v1/product-groups/linking')),
  },
  {
    name: 'POST /api/v1/product-groups/linking',
    tag: 'api.v1.product-groups.linking.link',
    call: () =>
      link(
        req('/api/v1/product-groups/linking', 'POST', {
          groupId: THIRD_ID,
          members: [{ itemId: OTHER_ID, variantSize: '10' }],
          reason: 'Checked the rack',
        }),
      ),
  },
  {
    name: 'DELETE /api/v1/product-groups/linking',
    tag: 'api.v1.product-groups.linking.unlink',
    call: () =>
      unlink(
        req('/api/v1/product-groups/linking', 'DELETE', {
          itemIds: [OTHER_ID],
          reason: 'Not the same product.',
        }),
      ),
  },
  {
    name: 'POST /api/v1/cycle-counts/[id]/reassign',
    tag: 'api.v1.cycle_counts.reassign',
    call: () =>
      reassignCount(
        req(`/api/v1/cycle-counts/${ID}/reassign`, 'POST', {
          assignedTo: OTHER_ID,
          reason: 'Covering a shift.',
        }),
        idParams,
      ),
  },
  {
    name: 'POST /api/v1/cycle-counts/[id]/release',
    tag: 'api.v1.cycle_counts.release',
    call: () =>
      releaseCount(
        req(`/api/v1/cycle-counts/${ID}/release`, 'POST', { reason: 'Out sick.' }),
        idParams,
      ),
  },
  {
    name: 'POST /api/v1/bundles/[id]/distribute',
    tag: 'api.v1.bundles.distribute',
    call: () =>
      distribute(
        req(`/api/v1/bundles/${ID}/distribute`, 'POST', { quantity: 1, warehouseId: OTHER_ID }),
        idParams,
      ),
  },
];

type Case = {
  name: string;
  error: () => unknown;
  status: number;
  body: Record<string, unknown>;
  report: false | 'error' | 'warning';
};

const CASES: Case[] = [
  {
    name: 'a conflict',
    error: () => new ServiceError('conflict', 'Made-up conflict.'),
    status: 409,
    body: { error: 'conflict', message: 'Made-up conflict.' },
    report: false,
  },
  {
    name: 'a plan limit',
    error: () => new ServiceError('plan_limit_exceeded', 'Made-up plan limit.'),
    status: 409,
    body: { error: 'plan_limit_exceeded', message: 'Made-up plan limit.' },
    report: false,
  },
  {
    name: 'a refusal from the service, with its reason',
    error: () => new ServiceError('validation_error', 'Made-up refusal.', { reason: 'made_up' }),
    status: 400,
    body: {
      error: 'validation_error',
      message: 'Made-up refusal.',
      details: { reason: 'made_up' },
    },
    report: false,
  },
  {
    name: 'a permission refusal from the service',
    error: () => new ServiceError('forbidden', 'Made-up permission refusal.'),
    status: 403,
    body: { error: 'forbidden', message: 'Made-up permission refusal.' },
    report: false,
  },
  {
    name: 'a missing record',
    error: () => new ServiceError('not_found', 'Made-up record not found.'),
    status: 404,
    body: { error: 'not_found', message: 'Made-up record not found.' },
    report: false,
  },
  {
    name: 'a session the service would not accept',
    error: () => new ServiceError('unauthenticated', 'Made-up sign-in sentence.'),
    status: 401,
    body: { error: 'unauthenticated', message: 'Made-up sign-in sentence.' },
    report: false,
  },
  {
    name: 'a warehouse refusal',
    error: () => new ForbiddenError('Made-up warehouse refusal.'),
    status: 403,
    body: { error: 'forbidden', message: 'Made-up warehouse refusal.' },
    report: false,
  },
  {
    name: 'a warehouse check that could not read the caller’s access',
    error: () => new ForbiddenError('Made-up warehouse refusal.', { accessUnreadable: true }),
    status: 503,
    body: { error: 'check_failed', message: ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY },
    report: 'warning',
  },
  {
    name: 'an internal_error with the database’s text, cause and hint',
    error: () =>
      new ServiceError(
        'internal_error',
        'relation "made_up_table" does not exist (hint: made-up hint text; cause: made-up cause)',
        { row: 'made-up value', hint: 'made-up hint text' },
      ),
    status: 500,
    body: { error: 'internal_error', message: FIXED_SENTENCE },
    report: 'error',
  },
  {
    name: 'an unexpected throw',
    error: () => new TypeError('made-up fault at 10.0.0.1'),
    status: 500,
    body: { error: 'internal_error', message: FIXED_SENTENCE },
    report: 'error',
  },
];

const SERVICES = [
  BundlesService,
  CycleCountsService,
  InventoryService,
  OrderRequestsService,
  RentalsService,
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(withApiContext).mockImplementation(async () => ctx() as never);
  for (const service of SERVICES) {
    vi.mocked(service).mockImplementation(function () {
      return throwingService();
    });
  }
  for (const fn of [linkFamily, suggestFamilies, unlinkItems]) {
    vi.mocked(fn).mockImplementation(async () => {
      throw thrown;
    });
  }
});

function expectNoServerText(text: string) {
  expect(text).not.toContain('made_up_table');
  expect(text).not.toContain('made-up value');
  expect(text).not.toContain('made-up hint text');
  expect(text).not.toContain('made-up cause');
  expect(text).not.toContain('10.0.0.1');
}

describe.each(ROUTES)('$name answers through the shared mapping', ({ tag, call }) => {
  it.each(CASES)('$name', async ({ error, status, body, report }) => {
    thrown = error();
    const res = await call();
    expect(res.status).toBe(status);
    if (status === 503) expect(res.headers.get('Retry-After')).toBe('5');
    const text = await res.text();
    expect(JSON.parse(text)).toEqual(body);
    expectNoServerText(text);
    if (report === false) {
      expect(reportError).not.toHaveBeenCalled();
    } else {
      expect(reportError).toHaveBeenCalledTimes(1);
      expect(reportError).toHaveBeenCalledWith(
        thrown,
        expect.objectContaining(report === 'warning' ? { tag, level: 'warning' } : { tag }),
      );
    }
  });
});

describe('POST /api/v1/orders/[id]/transition (hold_stock) keeps its own fault sentence', () => {
  it('a fault the service has already reported: 500, the hold sentence, not reported again', async () => {
    thrown = new ServiceError('internal_error', 'relation "made_up_table" does not exist');
    const res = await transition(
      req(`/api/v1/orders/${ID}/transition`, 'POST', { action: 'hold_stock' }),
      idParams,
    );
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text).error).toBe('internal_error');
    expectNoServerText(text);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a warehouse check that could not read the caller’s access: the retryable 503', async () => {
    thrown = new ForbiddenError('Made-up warehouse refusal.', { accessUnreadable: true });
    const res = await transition(
      req(`/api/v1/orders/${ID}/transition`, 'POST', { action: 'hold_stock' }),
      idParams,
    );
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: 'check_failed',
      message: ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY,
    });
  });
});

describe('POST /api/v1/rentals answers a warehouse refusal through the shared arm', () => {
  const create = () =>
    createRental(
      req('/api/v1/rentals', 'POST', {
        warehouseId: ID,
        borrowerName: 'Sample Borrower',
        expectedReturnAt: '2030-01-01T00:00:00.000Z',
        lines: [{ itemId: OTHER_ID, quantity: 1 }],
      }),
    );

  it('a real refusal stays a 403 with its words, not reported', async () => {
    thrown = new ForbiddenError('Made-up warehouse refusal.');
    const res = await create();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'forbidden', message: 'Made-up warehouse refusal.' });
    expect(reportError).not.toHaveBeenCalled();
  });

  it('access that could not be read is the retryable 503, reported as a warning', async () => {
    thrown = new ForbiddenError('Made-up warehouse refusal.', { accessUnreadable: true });
    const res = await create();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: 'check_failed',
      message: ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY,
    });
    expect(reportError).toHaveBeenCalledWith(
      thrown,
      expect.objectContaining({ tag: 'api.v1.rentals.create', level: 'warning' }),
    );
  });
});
