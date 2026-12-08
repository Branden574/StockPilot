import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';
import { bulkCreateSizedVariantsSchema } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { ServiceError } from '@/server/services/context';
import { InventoryService } from '@/server/services/inventory';
import { openItemStockOrThrow, withSavedIds } from '@/server/services/opening-stock';
import { bulkCreateSizedVariantsAction } from '@/server/actions/inventory';

import { POST } from './route';

vi.mock('@/lib/auth/api-context', () => ({
  withApiContext: vi.fn(),
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(),
}));

vi.mock('@/server/services/inventory', () => ({
  InventoryService: vi.fn(),
}));

vi.mock('@/server/loaders/inventory-list', () => ({ revalidateInventoryList: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/server/services/lib/inventory-list-cache', () => ({ invalidateInventoryListAfterWrite: vi.fn() }));

// Same reason as the sibling items/route.test.ts: the action is 'use server'
// and pulls next/cache, which does not resolve in a route-handler test. It is
// referenced only to prove both surfaces are wired to the same exported action.
vi.mock('@/server/actions/inventory', () => ({
  bulkCreateSizedVariantsAction: vi.fn(),
}));

const CATEGORY_ID = '11111111-1111-1111-1111-111111111111';
const WAREHOUSE_ID = '22222222-2222-2222-2222-222222222222';

function buildCtx(overrides: Record<string, unknown> = {}) {
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'admin' as const,
    supabase: {} as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(),
    ...overrides,
  };
}

function buildRequest(body: unknown) {
  return new Request('https://test.local/api/v1/items/sized-variants', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as Parameters<typeof POST>[0];
}

const VALID_BODY = {
  baseName: 'Nike Pegasus 41',
  baseSku: null,
  baseBarcode: null,
  description: null,
  categoryId: CATEGORY_ID,
  supplierId: null,
  warehouseId: WAREHOUSE_ID,
  charterId: null,
  primaryLocationId: null,
  binLocation: null,
  retailPrice: 0,
  unitCost: 0,
  reorderPoint: 0,
  reorderQuantity: 0,
  variants: [
    { size: '9', quantity: 2 },
    { size: '10', quantity: 3 },
  ],
};


/**
 * The refusal the create paths throw when an item was saved but its opening
 * quantity was not recorded, made by the real helper (open_item_stock answers
 * as it does for a member without stock rights).
 */
async function openingRefusal(itemIds: string[], subject: string, pronoun: 'its' | 'their') {
  const ctx = {
    organizationId: 'org-1',
    userId: 'u-1',
    supabase: {
      rpc: async () => ({ data: null, error: { code: '42501', hint: 'stock:adjust', message: 'forbidden' } }),
    },
  } as unknown as Parameters<typeof openItemStockOrThrow>[0];
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await openItemStockOrThrow(
      ctx,
      itemIds.map((itemId) => ({ itemId, quantity: 2 })),
      { tag: '[test]', subject, pronoun, invalidateLabel: 'item.open_stock' },
    );
  } catch (e) {
    return e as ServiceError;
  } finally {
    quiet.mockRestore();
  }
  throw new Error('the helper did not refuse');
}

describe('POST /api/v1/items/sized-variants', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(checkRateLimit).mockResolvedValue({
      allowed: true,
      count: 1,
      resetAt: Date.now() + 60_000,
    });
  });

  it('returns 401 when there is no Bearer/auth context', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(null);
    const res = await POST(buildRequest(VALID_BODY));
    expect(res.status).toBe(401);
  });

  it('returns 429 when the per-user rate limit is exceeded', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    vi.mocked(checkRateLimit).mockResolvedValueOnce({
      allowed: false,
      count: 61,
      resetAt: Date.now() + 30_000,
    });
    const res = await POST(buildRequest(VALID_BODY));
    expect(res.status).toBe(429);
  });

  it('returns 400 with a field path on a schema failure', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const res = await POST(buildRequest({ ...VALID_BODY, variants: [] }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('validation_error');
    expect(body.path).toEqual(['variants']);
  });

  it('refuses more than 60 variants in one request — the cap mobile never had', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const variants = Array.from({ length: 61 }, (_, i) => ({
      size: String(i + 1),
      quantity: 1,
    }));
    const res = await POST(buildRequest({ ...VALID_BODY, variants }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('validation_error');
  });

  it('returns 201 with { created, ids } and delegates to bulkCreateSizedVariants', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const bulkCreateSizedVariants = vi.fn(async () => ({
      rows: [
        { id: 'v-1', name: 'Nike Pegasus 41 - 9', sku: 'SP-A-9' },
        { id: 'v-2', name: 'Nike Pegasus 41 - 10', sku: 'SP-A-10' },
      ],
      placementFailed: null,
    }));
    vi.mocked(InventoryService).mockImplementationOnce(function () {
      return { bulkCreateSizedVariants } as unknown as InstanceType<typeof InventoryService>;
    });

    const res = await POST(buildRequest(VALID_BODY));

    expect(res.status).toBe(201);
    // `placementFailed` is ABSENT, not null, when everything placed — the key
    // is omitted so a phone on the shipped build sees the identical body it
    // sees today.
    expect(await res.json()).toEqual({ created: 2, ids: ['v-1', 'v-2'] });
    expect(bulkCreateSizedVariants).toHaveBeenCalledTimes(1);
    expect(bulkCreateSizedVariants).toHaveBeenCalledWith(
      expect.objectContaining({
        baseName: 'Nike Pegasus 41',
        variants: [
          { size: '9', quantity: 2 },
          { size: '10', quantity: 3 },
        ],
      }),
      // No confirmNewRack key: the phone in the field (2026-10-24), see below.
      { retryableWhenAccessUnreadable: true, allowUnconfirmedNewRack: true },
    );
  });

  it('forwards placementFailed to the phone — still 201, because the variants WERE created', async () => {
    // The phone is where this warning matters most (the operator is standing
    // at the rack), and it can only render what the route hands back. A route
    // that quietly dropped the field would leave the service reporting into a
    // void — the same shape of defect as the service swallowing it.
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const bulkCreateSizedVariants = vi.fn(async () => ({
      rows: [{ id: 'v-1', name: 'n', sku: 's' }],
      placementFailed: { rackName: '28-A', count: 1 },
    }));
    vi.mocked(InventoryService).mockImplementationOnce(function () {
      return { bulkCreateSizedVariants } as unknown as InstanceType<typeof InventoryService>;
    });

    const res = await POST(buildRequest(VALID_BODY));

    // NOT an error status: a create that succeeded must never look like one,
    // or the client's error path fires and the operator re-enters the run.
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      created: 1,
      ids: ['v-1'],
      placementFailed: { rackName: '28-A', count: 1 },
    });
  });

  it('never lets a client choose variant identity — no variantKey reaches the service', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const seen: unknown[] = [];
    const bulkCreateSizedVariants = vi.fn(async (input: unknown) => {
      seen.push(input);
      return { rows: [{ id: 'v-1', name: 'n', sku: 's' }], placementFailed: null };
    });
    vi.mocked(InventoryService).mockImplementationOnce(function () {
      return { bulkCreateSizedVariants } as unknown as InstanceType<typeof InventoryService>;
    });

    await POST(
      buildRequest({
        ...VALID_BODY,
        variantKey: 'size:forged',
        variants: [{ size: '9', quantity: 1, variantKey: 'size:forged' }],
      }),
    );

    const arg = seen[0] as Record<string, unknown>;
    expect(arg).not.toHaveProperty('variantKey');
    expect(arg.variants).toEqual([{ size: '9', quantity: 1 }]);
  });

  it('returns 403 when the caller lacks items:create', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx({ role: 'viewer' }));
    const bulkCreateSizedVariants = vi.fn(async () => {
      throw new ServiceError('forbidden', 'Missing permission: items:create');
    });
    vi.mocked(InventoryService).mockImplementationOnce(function () {
      return { bulkCreateSizedVariants } as unknown as InstanceType<typeof InventoryService>;
    });

    const res = await POST(buildRequest(VALID_BODY));
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('forbidden');
  });

  it('surfaces the size-scale rejection code so the native form can map it', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const bulkCreateSizedVariants = vi.fn(async () => {
      throw new ServiceError(
        'validation_error',
        '"XL" is not a size in this category\'s size scale.',
        { code: 'SHOE_SIZE_REQUIRED' },
      );
    });
    vi.mocked(InventoryService).mockImplementationOnce(function () {
      return { bulkCreateSizedVariants } as unknown as InstanceType<typeof InventoryService>;
    });

    const res = await POST(buildRequest(VALID_BODY));
    expect(res.status).toBe(400);
    expect((await res.json()).details).toEqual({ code: 'SHOE_SIZE_REQUIRED' });
  });

  it('sizes saved with zero on hand answer 409 with the sentence, details.reason and every saved id (what the phone reads)', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const refusal = withSavedIds(
      await openingRefusal(['v-9', 'v-10'], 'These variants were', 'their'),
      ['v-9', 'v-10'],
    ) as ServiceError;
    const bulkCreateSizedVariants = vi.fn(async () => {
      throw refusal;
    });
    vi.mocked(InventoryService).mockImplementationOnce(function () {
      return { bulkCreateSizedVariants } as unknown as InstanceType<typeof InventoryService>;
    });

    const res = await POST(buildRequest(VALID_BODY));

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toBe('conflict');
    expect(body.message).toBe(refusal.message);
    expect(body.message).toContain('saved with zero on hand');
    expect(body.details).toEqual({
      reason: 'opening_stock_not_recorded',
      cause: 'no_stock_permission',
      outcome: 'zero',
      itemIds: ['v-9', 'v-10'],
      notOpened: 2,
      total: 2,
      savedIds: ['v-9', 'v-10'],
    });
    expect(body.created).toBeUndefined();
    expect(body.ids).toBeUndefined();
  });

  it('maps an unexpected thrown error to 500 and reports it', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const bulkCreateSizedVariants = vi.fn(async () => {
      throw new Error('boom');
    });
    vi.mocked(InventoryService).mockImplementationOnce(function () {
      return { bulkCreateSizedVariants } as unknown as InstanceType<typeof InventoryService>;
    });

    const res = await POST(buildRequest(VALID_BODY));
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('internal_error');
  });

  it('parses with the SAME schema the web server action uses', () => {
    const result = bulkCreateSizedVariantsSchema.safeParse(VALID_BODY);
    expect(result.success).toBe(true);
    expect(typeof bulkCreateSizedVariantsAction).toBe('function');
  });
});

// ═══ THE NEW-RACK ANSWER AND THE PHONE IN THE FIELD (2026-10-24) ═══
// The service now refuses a new rack the request does not confirm. The phone
// in the field (the current OTA) asks "Create new rack?" on its own screen and
// posts buildSizedVariantsInput's output with NO confirmNewRack key, so a body
// without the key keeps creating the rack as before; a body with the key gets
// the server's question.
describe('POST /api/v1/items/sized-variants — the new-rack answer', () => {
  /** A run typed onto rack 1-B, exactly as today's phone sends it. */
  const PHONE_TODAY = {
    ...VALID_BODY,
    binLocation: '1-B',
    rackNumber: '1',
    rackRow: 'B',
  };

  function stubBulk(impl: () => Promise<unknown>) {
    const bulkCreateSizedVariants = vi.fn(impl);
    vi.mocked(InventoryService).mockImplementationOnce(function () {
      return { bulkCreateSizedVariants } as unknown as InstanceType<typeof InventoryService>;
    });
    return bulkCreateSizedVariants;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(checkRateLimit).mockResolvedValue({
      allowed: true,
      count: 1,
      resetAt: Date.now() + 60_000,
    });
    vi.mocked(withApiContext).mockResolvedValue(buildCtx());
  });

  it("today's phone (no key): the run is created, and the rack as before", async () => {
    const bulk = stubBulk(async () => ({
      rows: [{ id: 'v-1', name: 'n', sku: 's' }],
      placementFailed: null,
    }));

    const res = await POST(buildRequest(PHONE_TODAY));

    expect(res.status).toBe(201);
    const [input, opts] = bulk.mock.calls[0] as unknown as [Record<string, unknown>, unknown];
    expect(input).not.toHaveProperty('confirmNewRack');
    expect(input.binLocation).toBe('1-B');
    expect(opts).toEqual({ retryableWhenAccessUnreadable: true, allowUnconfirmedNewRack: true });
  });

  it('a client that answers no gets the strict rule, and the refusal reaches it whole (409 + details)', async () => {
    const detail = {
      reason: 'NEW_RACK_REQUIRES_CONFIRMATION',
      label: '1-B',
      title: 'Create new rack 1-B?',
      message: '1-B does not exist yet. Continuing creates it and moves 5 units into it.',
      suggestions: [],
    };
    const bulk = stubBulk(async () => {
      throw new ServiceError('conflict', detail.message, detail);
    });

    const res = await POST(buildRequest({ ...PHONE_TODAY, confirmNewRack: false }));

    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'conflict',
      message: detail.message,
      details: detail,
    });
    const [input, opts] = bulk.mock.calls[0] as unknown as [Record<string, unknown>, unknown];
    expect(input.confirmNewRack).toBe(false);
    expect(opts).toEqual({ retryableWhenAccessUnreadable: true });
  });

  it('a yes is passed on, with no legacy allowance', async () => {
    const bulk = stubBulk(async () => ({
      rows: [{ id: 'v-1', name: 'n', sku: 's' }],
      placementFailed: null,
    }));

    const res = await POST(buildRequest({ ...PHONE_TODAY, confirmNewRack: true }));

    expect(res.status).toBe(201);
    const [input, opts] = bulk.mock.calls[0] as unknown as [Record<string, unknown>, unknown];
    expect(input.confirmNewRack).toBe(true);
    expect(opts).toEqual({ retryableWhenAccessUnreadable: true });
  });
});
