import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkManualStockReason, isRefusedBeforeAnyWrite } from '@stockpilot/core';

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
const composed = (b: { quantityChange: number; reasonCode: string; reasonText?: string; movementType?: string }) => {
  const c = checkManualStockReason({ ...b, movementType: b.movementType ?? (b.quantityChange > 0 ? 'add' : 'remove') });
  if (!c.ok) throw new Error('fixture');
  return c.reason;
};
const REASON_CORRECTION = composed(BODY);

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
    expect(rpc).toHaveBeenCalledWith('stock_operation_replay_check', {
      p_organization_id: 'org-1',
      p_operation_id: OP,
      p_item_id: ITEM_ID,
      p_quantity_change: 3,
      p_movement_type: 'add',
      p_reason: REASON_CORRECTION,
      p_notes: null,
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
    expect(rpc.mock.calls.map((c) => c[0])).toEqual(['stock_operation_replay_check']);
  });

  it('a lookup that fails for another reason is a 500, never a replay and never a write', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'XX000', message: 'boom' } });
    const byHand = vi.spyOn(InventoryService.prototype, 'adjustStockByHand');
    const r = await post({ ...BODY, operationId: OP });
    expect(r.status).toBe(500);
    expect(byHand).not.toHaveBeenCalled();
  });
});


const conflictAnswer = { data: null, error: { code: 'P0001', message: 'idempotency_conflict', hint: 'idempotency_conflict' } };

describe('the early lookup compares the request (F11-4, review round 1)', () => {
  it('asks with exactly the values the write passes: the item of the path, the quantity, the type from the sign, the composed reason words, the notes', async () => {
    rpc.mockResolvedValue(none);
    vi.spyOn(InventoryService.prototype, 'adjustStockByHand').mockResolvedValue({ quantity_on_hand: 1 } as never);
    await post({ quantityChange: -2, reasonCode: 'damaged_or_lost', reasonText: '  cracked  ', notes: 'n1', operationId: OP });
    expect(rpc).toHaveBeenCalledWith('stock_operation_replay_check', {
      p_organization_id: 'org-1',
      p_operation_id: OP,
      p_item_id: ITEM_ID,
      p_quantity_change: -2,
      p_movement_type: 'remove',
      p_reason: composed({ quantityChange: -2, reasonCode: 'damaged_or_lost', reasonText: 'cracked' }),
      p_notes: 'n1',
    });
  });

  it('the same id with another request is a 409 at the early lookup, before any gate, with nothing written (other quantity, reason code, reason text, notes, item)', async () => {
    const byHand = vi.spyOn(InventoryService.prototype, 'adjustStockByHand');
    const legacy = vi.spyOn(InventoryService.prototype, 'adjustStock');
    const variants: Array<Record<string, unknown>> = [
      { quantityChange: 4, reasonCode: 'correction' },
      { quantityChange: 3, reasonCode: 'found_in_count' },
      { quantityChange: 3, reasonCode: 'other', reasonText: 'a different reason' },
      { quantityChange: 3, reasonCode: 'correction', notes: 'other notes' },
    ];
    for (const v of variants) {
      rpc.mockReset();
      rpc.mockResolvedValue(conflictAnswer);
      const r = await post({ ...v, operationId: OP });
      expect(r.status).toBe(409);
      expect(r.body.error).toBe('idempotency_conflict');
      expect(r.body.details).toEqual({ reason: 'idempotency_conflict' });
      expect(rpc.mock.calls.map((c) => c[0])).toEqual(['stock_operation_replay_check']);
    }
    // another item: the path's item is the one asked about
    rpc.mockReset();
    rpc.mockResolvedValue(conflictAnswer);
    const other = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const res = await POST(
      new NextRequest(`http://localhost/api/v1/items/${other}/adjust`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...BODY, operationId: OP }),
      }),
      { params: Promise.resolve({ id: other }) },
    );
    expect(res.status).toBe(409);
    expect(rpc.mock.calls[0]![1]).toMatchObject({ p_item_id: other });
    expect(byHand).not.toHaveBeenCalled();
    expect(legacy).not.toHaveBeenCalled();
    expect(assertPermission).not.toHaveBeenCalled();
    expect(revalidateInventoryList).not.toHaveBeenCalled();
  });

  it('a member whose permission was removed after the first send: the same request is replayed and another is a 409, with no permission gate in front of either', async () => {
    vi.mocked(assertPermission).mockImplementation(() => {
      throw new Error('stock:adjust was removed');
    });
    rpc.mockResolvedValue(applied);
    const a = await post({ ...BODY, operationId: OP });
    expect(a.status).toBe(200);
    expect(a.body.replayed).toBe(true);
    rpc.mockReset();
    rpc.mockResolvedValue(conflictAnswer);
    const b = await post({ ...BODY, quantityChange: 9, operationId: OP });
    expect(b.status).toBe(409);
    expect(assertPermission).not.toHaveBeenCalled();
  });

  it('a request the by-hand check refuses is not compared: no lookup, the write path refuses it', async () => {
    const byHand = vi.spyOn(InventoryService.prototype, 'adjustStockByHand').mockRejectedValue(
      new (await import('@/server/services/context')).ServiceError('validation_error', 'no'),
    );
    const r = await post({ quantityChange: 3, reasonCode: 'not_a_reason', operationId: OP });
    expect(r.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
    expect(byHand).toHaveBeenCalledTimes(1);
  });
});
