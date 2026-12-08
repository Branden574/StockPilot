import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY, type ModuleId } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { assertWarehouseAccess, ForbiddenError } from '@/lib/auth/warehouse';
import { reportError } from '@/lib/error-reporter';
import { HAND_OUT_EVENT_CHOICE_REQUIRED } from '@/lib/bundles/hand-out-event-words';
import { BundlesService } from '@/server/services/bundles';
import { ServiceError } from '@/server/services/context';
import { makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

import { POST } from './route';

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/server/services/bundles', () => ({ BundlesService: vi.fn() }));
vi.mock('@/server/loaders/inventory-list', () => ({ revalidateInventoryList: vi.fn() }));
// The real service's warehouse gate, for the refusal cases below. The real
// ForbiddenError, which the route tells apart from other failures.
vi.mock('@/lib/auth/warehouse', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/warehouse')>()),
  assertWarehouseAccess: vi.fn(async () => undefined),
}));

const BUNDLE = '2f0b8f7e-1111-4222-8333-444455556666';
const WH = '3a1c9e8d-1111-4222-8333-444455556666';
const KEY = '7f1d3c2a-0000-4000-8000-000000000001';

/**
 * The kit, in this context's organization ('org-1'): the real service reads it
 * there before anything else (S39), so the cases below that run it reach the
 * warehouse check and the function.
 */
const KIT_IN_ORG = {
  'bundles.select': servedLikePostgrest([{ id: BUNDLE, organization_id: 'org-1' }]),
};

function buildCtx() {
  const stub = makeSupabaseStub({});
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'manager' as const,
    supabase: stub.client as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(['bundles']),
  };
}

function request(body: unknown) {
  return new Request(`https://test.local/api/v1/bundles/${BUNDLE}/distribute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as Parameters<typeof POST>[0];
}
const params = { params: Promise.resolve({ id: BUNDLE }) };

describe('POST /api/v1/bundles/[id]/distribute — idempotency key (0347)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('threads idempotencyKey through to the service', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const distribute = vi.fn(async () => ({ distributionId: 'dist-1' }));
    vi.mocked(BundlesService).mockImplementationOnce(function () {
      return { distribute } as unknown as InstanceType<typeof BundlesService>;
    });
    const res = await POST(request({ quantity: 2, warehouseId: WH, idempotencyKey: KEY }), params);
    expect(res.status).toBe(200);
    expect(distribute).toHaveBeenCalledWith(
      BUNDLE,
      expect.objectContaining({ quantity: 2, warehouseId: WH, idempotencyKey: KEY }),
    );
  });

  it('passes null when the body has no key (web-compatible)', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const distribute = vi.fn(async () => ({ distributionId: 'dist-1' }));
    vi.mocked(BundlesService).mockImplementationOnce(function () {
      return { distribute } as unknown as InstanceType<typeof BundlesService>;
    });
    await POST(request({ quantity: 1, warehouseId: WH }), params);
    expect(distribute).toHaveBeenCalledWith(BUNDLE, expect.objectContaining({ idempotencyKey: null }));
  });

  it('rejects a non-UUID key with 400 before touching the service', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const res = await POST(request({ quantity: 1, warehouseId: WH, idempotencyKey: 'nope' }), params);
    expect(res.status).toBe(400);
    expect(BundlesService).not.toHaveBeenCalled();
  });

  it('surfaces a service conflict as 409', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const distribute = vi.fn(async () => {
      throw new ServiceError('conflict', 'already submitted with different details');
    });
    vi.mocked(BundlesService).mockImplementationOnce(function () {
      return { distribute } as unknown as InstanceType<typeof BundlesService>;
    });
    const res = await POST(request({ quantity: 1, warehouseId: WH, idempotencyKey: KEY }), params);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'conflict' });
  });

  // S16: this branch used to answer the error's own text, and reported nothing.
  // Still a 500, which the phone's outbox sends again.
  it('an unexpected error answers the fixed sentence, never its own text, and is reported', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const err = new Error(
      'duplicate key value violates unique constraint "bundle_distributions_pkey"',
    );
    const distribute = vi.fn(async () => {
      throw err;
    });
    vi.mocked(BundlesService).mockImplementationOnce(function () {
      return { distribute } as unknown as InstanceType<typeof BundlesService>;
    });
    const res = await POST(request({ quantity: 1, warehouseId: WH, idempotencyKey: KEY }), params);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: 'internal_error',
      message: 'Something went wrong. Please try again.',
    });
    expect(text).not.toContain('bundle_distributions');
    expect(reportError).toHaveBeenCalledWith(err, {
      tag: 'api.v1.bundles.distribute',
      organizationId: 'org-1',
    });
  });
});

// 0365: distribute_bundle raises component_not_visible (P0001). The phone
// reads a 5xx as a network failure and queues the distribution for retry, so
// the refusal must arrive as a 400 with the sentence. The REAL service maps
// the RPC error here; only the database answer is stubbed.
describe('POST /api/v1/bundles/[id]/distribute — 0365 refusals are 400s', () => {
  beforeEach(() => vi.clearAllMocks());

  it('component_not_visible from the RPC answers 400 with the sentence, not 500', async () => {
    const actual = await vi.importActual<typeof import('@/server/services/bundles')>(
      '@/server/services/bundles',
    );
    const stub = makeSupabaseStub({
      ...KIT_IN_ORG,
      'rpc:distribute_bundle': {
        data: null,
        error: { message: 'component_not_visible', code: 'P0001' },
      },
    });
    vi.mocked(withApiContext).mockResolvedValueOnce({
      ...buildCtx(),
      supabase: stub.client as never,
    });
    vi.mocked(BundlesService).mockImplementationOnce(function (
      ctx: ConstructorParameters<typeof BundlesService>[0],
    ) {
      return new actual.BundlesService(ctx);
    });

    const res = await POST(request({ quantity: 1, warehouseId: WH, idempotencyKey: KEY }), params);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'validation_error',
      message: actual.BUNDLE_COMPONENT_NOT_VISIBLE,
    });
    expect(stub.rpcCalls.map((c) => c.name)).toEqual(['distribute_bundle']);
  });
});

// The real service's warehouse gate (assertWarehouseAccess) refuses with a
// ForbiddenError, not a ServiceError. As a 500 it was reported as an error on
// every send, and the phone queued it ("saved locally and will sync") and
// sent it again every minute: a 5xx "may have committed" (app/bundles/[id].tsx),
// and the outbox re-sends a failed row on each drain (S16 review).
describe('POST /api/v1/bundles/[id]/distribute — warehouse refusals', () => {
  beforeEach(() => vi.clearAllMocks());

  async function realService(refusal: Error) {
    const actual = await vi.importActual<typeof import('@/server/services/bundles')>(
      '@/server/services/bundles',
    );
    const stub = makeSupabaseStub({
      ...KIT_IN_ORG,
      'rpc:distribute_bundle': { data: [{ distribution_id: 'dist-1' }], error: null },
    });
    // A caller whose role may hand out kits, so the warehouse check is reached
    // (a caller below manager is refused before it: bundles.hand-out-role.test.ts).
    vi.mocked(withApiContext).mockResolvedValueOnce({
      ...buildCtx(),
      supabase: stub.client as never,
    });
    vi.mocked(BundlesService).mockImplementationOnce(function (
      ctx: ConstructorParameters<typeof BundlesService>[0],
    ) {
      return new actual.BundlesService(ctx);
    });
    vi.mocked(assertWarehouseAccess).mockRejectedValueOnce(refusal);
    return stub;
  }

  it('a warehouse the caller may not write to is a 403 with its words, not reported', async () => {
    const stub = await realService(
      new ForbiddenError("You don't have access to this warehouse. Ask an admin to add you to it on the Team page."),
    );
    const res = await POST(request({ quantity: 1, warehouseId: WH, idempotencyKey: KEY }), params);
    // A 4xx: the phone shows it and does not queue it; queued offline, the
    // outbox parks it as a final refusal (drain-failure.ts).
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: 'forbidden',
      message: "You don't have access to this warehouse. Ask an admin to add you to it on the Team page.",
    });
    expect(reportError).not.toHaveBeenCalled();
    expect(assertWarehouseAccess).toHaveBeenCalledWith(WH, 'write', expect.anything());
    expect(stub.rpcCalls).toEqual([]);
  });

  it('an access check that could not be read is a 503 the phone sends again, reported as a warning', async () => {
    const refusal = new ForbiddenError("You don't have access to this warehouse. Ask an admin to add you to it on the Team page.", {
      accessUnreadable: true,
    });
    const stub = await realService(refusal);
    const res = await POST(request({ quantity: 1, warehouseId: WH, idempotencyKey: KEY }), params);
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
    expect(await res.json()).toEqual({
      error: 'check_failed',
      message: ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY,
    });
    expect(reportError).toHaveBeenCalledWith(refusal, {
      tag: 'api.v1.bundles.distribute',
      organizationId: 'org-1',
      level: 'warning',
    });
    expect(stub.rpcCalls).toEqual([]);
  });
});

describe('POST /api/v1/bundles/[id]/distribute: the event choice (B162)', () => {
  beforeEach(() => vi.clearAllMocks());

  function served() {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    const distribute = vi.fn(async () => ({ distributionId: 'dist-1' }));
    vi.mocked(BundlesService).mockImplementationOnce(function () {
      return { distribute } as unknown as InstanceType<typeof BundlesService>;
    });
    return distribute;
  }

  it('a build without the field does not ask for the check: answered as before', async () => {
    const distribute = served();
    const res = await POST(request({ quantity: 1, warehouseId: WH, idempotencyKey: KEY }), params);
    expect(res.status).toBe(200);
    const input = (distribute.mock.calls[0] as unknown as [string, Record<string, unknown>])[1];
    expect(input).not.toHaveProperty('eventChoiceRequired');
    expect(input).not.toHaveProperty('notForAnEvent');
    expect(input.scheduleEventId).toBeNull();
  });

  it.each([true, false])('a build that sends notForAnEvent %s asks for the check', async (value) => {
    const distribute = served();
    const res = await POST(request({ quantity: 1, warehouseId: WH, notForAnEvent: value }), params);
    expect(res.status).toBe(200);
    expect(distribute).toHaveBeenCalledWith(
      BUNDLE,
      expect.objectContaining({ notForAnEvent: value, eventChoiceRequired: true }),
    );
  });

  it('the refusal is a 400 with its sentence, which the phone shows and does not send again', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx());
    vi.mocked(BundlesService).mockImplementationOnce(function () {
      return {
        distribute: vi.fn(async () => {
          throw new ServiceError('validation_error', HAND_OUT_EVENT_CHOICE_REQUIRED);
        }),
      } as unknown as InstanceType<typeof BundlesService>;
    });
    const res = await POST(request({ quantity: 1, warehouseId: WH, notForAnEvent: false }), params);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      error: 'validation_error',
      message: HAND_OUT_EVENT_CHOICE_REQUIRED,
    });
  });
});
