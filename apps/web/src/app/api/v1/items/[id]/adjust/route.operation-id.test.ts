import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isRefusedBeforeAnyWrite } from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { revalidateInventoryList } from '@/server/loaders/inventory-list';
import { assertPermission } from '@/server/services/context';
import { InventoryService } from '@/server/services/inventory';
import {
  StockOperationBusyError,
  StockOperationConflictError,
  StockOperationUnavailableError,
} from '@/server/services/stock-operations';

import { POST } from './route';

/**
 * F11-4 (migration 0630): POST /api/v1/items/[id]/adjust with an operationId.
 *
 *   - an id without a reason code is a 400 and nothing runs;
 *   - without an id the service is called exactly as before (one argument) and
 *     the caller's record of an id is never read;
 *   - with an id the record is read FIRST (before the permission gate), an
 *     applied id answers { ok, replayed, operationId, appliedAt } with NO
 *     quantity and runs no gate, no service and no cache expiry;
 *   - a first run answers as today plus the echoed operationId;
 *   - the same id with another request is a 409 idempotency_conflict;
 *   - the function missing is the marked 503 (refused before any write), from
 *     the lookup and from the write, and the unkeyed function is never called;
 *   - a busy lock is a 503 busy with Retry-After.
 */
vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetAt: Date.now() + 60_000 })),
}));
vi.mock('@/server/loaders/inventory-list', () => ({ revalidateInventoryList: vi.fn() }));
vi.mock('@/server/services/context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/services/context')>();
  return { ...actual, assertPermission: vi.fn() };
});

const ITEM_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const OP = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const BODY = { quantityChange: 3, reasonCode: 'correction' };

const rpc = vi.fn();
function buildCtx() {
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'staff' as const,
    permissions: undefined,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<never>(),
    supabase: { rpc } as never,
  };
}
const none = { data: { outcome: 'none' }, error: null };
const applied = { data: { outcome: 'applied', applied_at: '2026-12-15T10:00:00Z' }, error: null };

async function post(body: unknown) {
  const res = await POST(
    new NextRequest(`http://localhost/api/v1/items/${ITEM_ID}/adjust`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: ITEM_ID }) },
  );
  return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockReset();
  vi.mocked(withApiContext).mockResolvedValue(buildCtx() as never);
});
afterEach(() => vi.restoreAllMocks());

describe('the body', () => {
  it('refuses an operation id without a reason code (400), running nothing', async () => {
    const byHand = vi.spyOn(InventoryService.prototype, 'adjustStockByHand');
    const legacy = vi.spyOn(InventoryService.prototype, 'adjustStock');
    const { status, body } = await post({ quantityChange: 1, operationId: OP });
    expect(status).toBe(400);
    expect(body).toEqual({ error: 'validation_error', message: 'An operation id needs a reason code.' });
    expect(rpc).not.toHaveBeenCalled();
    expect(byHand).not.toHaveBeenCalled();
    expect(legacy).not.toHaveBeenCalled();
  });
  it('refuses an operation id that is not a uuid (400)', async () => {
    const { status } = await post({ ...BODY, operationId: 'not-a-uuid' });
    expect(status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('without an operation id', () => {
  it('calls the service with its one argument and never reads a record', async () => {
    const byHand = vi
      .spyOn(InventoryService.prototype, 'adjustStockByHand')
      .mockResolvedValue({ quantity_on_hand: 9 } as never);
    const { status, body } = await post(BODY);
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, quantityOnHand: 9 });
    expect(byHand.mock.calls[0]).toHaveLength(1);
    expect(rpc).not.toHaveBeenCalled();
    expect(revalidateInventoryList).toHaveBeenCalledTimes(1);
  });
});

describe('with an operation id', () => {
  it('reads the caller’s record first, then writes with the id and echoes it (a first run)', async () => {
    rpc.mockResolvedValue(none);
    const byHand = vi
      .spyOn(InventoryService.prototype, 'adjustStockByHand')
      .mockResolvedValue({ quantity_on_hand: 9 } as never);
    const { status, body } = await post({ ...BODY, operationId: OP });
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, quantityOnHand: 9, operationId: OP });
    expect(rpc).toHaveBeenCalledWith('stock_operation_status', {
      p_organization_id: 'org-1',
      p_operation_type: 'quick_adjust',
      p_operation_id: OP,
    });
    expect(byHand.mock.calls[0]![1]).toEqual({ operationId: OP });
    expect(revalidateInventoryList).toHaveBeenCalledTimes(1);
  });

  it('an id applied before: ok, replayed, the time, NO quantity, and no gate, no service, no cache expiry', async () => {
    rpc.mockResolvedValue(applied);
    const byHand = vi.spyOn(InventoryService.prototype, 'adjustStockByHand');
    const { status, body } = await post({ ...BODY, operationId: OP });
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, replayed: true, operationId: OP, appliedAt: '2026-12-15T10:00:00Z' });
    expect(body).not.toHaveProperty('quantityOnHand');
    expect(assertPermission).not.toHaveBeenCalled();
    expect(byHand).not.toHaveBeenCalled();
    expect(revalidateInventoryList).not.toHaveBeenCalled();
  });

  it('an id the database finds applied only at the write (a race): the same replay answer, no cache expiry', async () => {
    rpc.mockResolvedValue(none);
    vi.spyOn(InventoryService.prototype, 'adjustStockByHand').mockResolvedValue({
      replayed: true,
      appliedAt: '2026-12-15T10:00:01Z',
    } as never);
    const { status, body } = await post({ ...BODY, operationId: OP });
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true, replayed: true, operationId: OP, appliedAt: '2026-12-15T10:00:01Z' });
    expect(revalidateInventoryList).not.toHaveBeenCalled();
  });

  it('the same id with another request: 409 idempotency_conflict', async () => {
    rpc.mockResolvedValue(none);
    vi.spyOn(InventoryService.prototype, 'adjustStockByHand').mockRejectedValue(new StockOperationConflictError());
    const { status, body } = await post({ ...BODY, operationId: OP });
    expect(status).toBe(409);
    expect(body.error).toBe('idempotency_conflict');
    expect(body.details).toEqual({ reason: 'idempotency_conflict' });
    expect(revalidateInventoryList).not.toHaveBeenCalled();
  });

  it('a busy lock: 503 busy with Retry-After, retryable', async () => {
    rpc.mockResolvedValue(none);
    vi.spyOn(InventoryService.prototype, 'adjustStockByHand').mockRejectedValue(new StockOperationBusyError());
    const { status, body, headers } = await post({ ...BODY, operationId: OP });
    expect(status).toBe(503);
    expect(body.error).toBe('busy');
    expect(headers.get('retry-after')).toBe('5');
    expect(isRefusedBeforeAnyWrite(asApiError({ status, body }))).toBe(false);
  });
});

const asApiError = (r: { status: number; body: Record<string, unknown> }) =>
  Object.assign(new Error('x'), { status: r.status, code: r.body.error, details: r.body.details });

describe('the database has no adjust_stock_once yet', () => {
  it('the write finds it missing: the marked 503 (refused before any write, retryable), and no cache expiry', async () => {
    // The service's own proof that adjust_stock is never called in its place is
    // inventory.adjust-operation-id.test.ts; here the route's answer.
    rpc.mockResolvedValue(none);
    vi.spyOn(InventoryService.prototype, 'adjustStockByHand').mockRejectedValue(new StockOperationUnavailableError());
    const r = await post({ ...BODY, operationId: OP });
    expect(r.status).toBe(503);
    expect(isRefusedBeforeAnyWrite(asApiError(r))).toBe(true);
    expect(r.headers.get('retry-after')).toBe('5');
    expect(revalidateInventoryList).not.toHaveBeenCalled();
  });

  it('the lookup finds it missing: the marked 503 before any gate or write', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '42883', message: 'no function' } });
    const byHand = vi.spyOn(InventoryService.prototype, 'adjustStockByHand');
    const legacy = vi.spyOn(InventoryService.prototype, 'adjustStock');
    const r = await post({ ...BODY, operationId: OP });
    expect(r.status).toBe(503);
    expect(isRefusedBeforeAnyWrite(asApiError(r))).toBe(true);
    expect(byHand).not.toHaveBeenCalled();
    expect(legacy).not.toHaveBeenCalled();
    expect(assertPermission).not.toHaveBeenCalled();
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(['stock_operation_status']);
  });

  it('a lookup that fails for another reason is a 500, never a replay and never a write', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'XX000', message: 'boom' } });
    const byHand = vi.spyOn(InventoryService.prototype, 'adjustStockByHand');
    const r = await post({ ...BODY, operationId: OP });
    expect(r.status).toBe(500);
    expect(byHand).not.toHaveBeenCalled();
  });
});
