import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

/**
 * QUICK ADJUST OPERATION IDS (F11-4, migration 0630): InventoryService with an
 * operation id.
 *
 *   - without an id the call is today's: adjust_stock, never adjust_stock_once;
 *   - with an id the one write is adjust_stock_once (seven arguments of the
 *     unkeyed call and the id), a first run does the work after the write and
 *     its audit row says it was keyed;
 *   - a replay (the database says the id was applied before) does NONE of the
 *     work after a write: no cache expiry, no audit row, no stock.low webhook,
 *     and returns no stock number;
 *   - the function missing (PGRST202, 42883) is refused as
 *     StockOperationUnavailableError and the unkeyed adjust_stock is NEVER
 *     called;
 *   - the same id with another request, and a busy lock, are typed refusals;
 *     any other database error maps as an unkeyed one does.
 */
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({ hasAllAccess: true, readableIds: ['wh-a'], writableIds: ['wh-a'] })),
  forcedWarehouseId: vi.fn(async () => null),
  assertWarehouseAccess: vi.fn(async () => undefined),
  ForbiddenError: class extends Error {},
}));
vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('./integration-events', () => ({ dispatchEvent: vi.fn(async () => undefined) }));
vi.mock('./lib/inventory-list-cache', () => ({ invalidateInventoryListAfterWrite: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));

import { audit } from './audit';
import { ServiceError } from './context';
import { dispatchEvent } from './integration-events';
import { InventoryService } from './inventory';
import { invalidateInventoryListAfterWrite } from './lib/inventory-list-cache';
import {
  isStockOperationReplay,
  keyedRequestValues,
  StockOperationBusyError,
  StockOperationConflictError,
  StockOperationUnavailableError,
} from './stock-operations';

const ITEM_ID = '11111111-1111-4111-8111-111111111111';
const OP = '22222222-2222-4222-8222-222222222222';
const ITEM = {
  id: ITEM_ID,
  organization_id: 'org-test',
  warehouse_id: 'wh-a',
  status: 'active',
  quantity_on_hand: 4,
  reorder_point: 10,
  name: 'Sample marker set',
  sku: 'MRK-1',
};
const INPUT = { itemId: ITEM_ID, quantityChange: -2, movementType: 'remove' as const, reasonCode: 'damaged_or_lost' };

function stub(onceAnswer: unknown, onceError: { code?: string; message: string; hint?: string } | null = null, unkeyed = true) {
  return makeSupabaseStub({
    'inventory_items.select': { data: ITEM, error: null },
    'item_stock_levels.select': { data: [], error: null },
    'locations.select.maybeSingle': { data: { id: 'loc-unplaced' }, error: null },
    'rpc:adjust_stock': unkeyed
      ? { data: { quantity_on_hand: 2, reorder_point: 10 }, error: null }
      : { data: null, error: { message: 'the unkeyed function must not be called' } },
    'rpc:adjust_stock_once': { data: onceError ? null : onceAnswer, error: onceError },
  });
}

const names = (s: ReturnType<typeof stub>) => s.rpcCalls.map((c) => c.name);

beforeEach(() => vi.clearAllMocks());

describe('without an operation id', () => {
  it('calls adjust_stock only, with the arguments it always had, and the audit row is not marked keyed', async () => {
    const s = stub(null);
    const svc = new InventoryService(makeServiceContext(s.client));
    await svc.adjustStockByHand(INPUT);
    expect(names(s)).toEqual(['adjust_stock']);
    expect(Object.keys(s.rpcCalls[0]!.args as object).sort()).toEqual(
      ['p_item_id', 'p_location_id', 'p_movement_type', 'p_notes', 'p_quantity_change', 'p_reason', 'p_mode'].sort(),
    );
    const extra = (vi.mocked(audit).mock.calls[0]![0] as { extra: Record<string, unknown> }).extra;
    expect(extra).not.toHaveProperty('operation_keyed');
  });
});

describe('with an operation id: the first run', () => {
  const first = { replay: false, applied_at: '2026-12-15T10:00:00Z', item: { quantity_on_hand: 2, reorder_point: 3 } };

  it('calls adjust_stock_once (never adjust_stock) with the id and the same seven arguments', async () => {
    const s = stub(first);
    const svc = new InventoryService(makeServiceContext(s.client));
    const row = await svc.adjustStockByHand(INPUT, { operationId: OP });
    expect(names(s)).toEqual(['adjust_stock_once']);
    expect(s.rpcCalls[0]!.args).toMatchObject({
      p_operation_id: OP,
      p_item_id: ITEM_ID,
      p_quantity_change: -2,
      p_movement_type: 'remove',
      p_mode: 'any',
    });
    expect(row).toEqual({ quantity_on_hand: 2, reorder_point: 3 });
    expect(isStockOperationReplay(row)).toBe(false);
  });

  it('does the work after the write: cache expiry, an audit row marked keyed, and the low-stock webhook', async () => {
    const s = stub(first);
    await new InventoryService(makeServiceContext(s.client)).adjustStockByHand(INPUT, { operationId: OP });
    expect(invalidateInventoryListAfterWrite).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledTimes(1);
    const extra = (vi.mocked(audit).mock.calls[0]![0] as { extra: Record<string, unknown> }).extra;
    expect(extra).toMatchObject({ operation_keyed: true, manual_entry: { reason_code: 'damaged_or_lost' } });
    // 4 to 2 across a reorder point of 3: the crossing alert goes out once.
    expect(dispatchEvent).toHaveBeenCalledTimes(1);
  });
});

describe('with an operation id: a replay', () => {
  const replay = { replay: true, applied_at: '2026-12-15T10:00:00Z' };

  it('returns the time only and runs none of the work after a write', async () => {
    const s = stub(replay);
    const out = await new InventoryService(makeServiceContext(s.client)).adjustStockByHand(INPUT, { operationId: OP });
    expect(isStockOperationReplay(out)).toBe(true);
    expect(out).toEqual({ replayed: true, appliedAt: '2026-12-15T10:00:00Z' });
    expect(JSON.stringify(out)).not.toMatch(/quantity/);
    expect(names(s)).toEqual(['adjust_stock_once']);
    expect(invalidateInventoryListAfterWrite).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
    expect(dispatchEvent).not.toHaveBeenCalled();
  });
});

describe('with an operation id: refusals', () => {
  it.each(['PGRST202', '42883'])('the function missing (%s): StockOperationUnavailableError, and adjust_stock is NEVER called', async (code) => {
    const s = stub(null, { code, message: 'Could not find the function' }, false);
    const err = await new InventoryService(makeServiceContext(s.client))
      .adjustStockByHand(INPUT, { operationId: OP })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StockOperationUnavailableError);
    expect(names(s)).toEqual(['adjust_stock_once']);
    expect(audit).not.toHaveBeenCalled();
    expect(invalidateInventoryListAfterWrite).not.toHaveBeenCalled();
  });

  it('the same id with another request: StockOperationConflictError, nothing after the write runs', async () => {
    const s = stub(null, { code: 'P0001', message: 'idempotency_conflict', hint: 'idempotency_conflict' });
    const err = await new InventoryService(makeServiceContext(s.client))
      .adjustStockByHand(INPUT, { operationId: OP })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StockOperationConflictError);
    expect(audit).not.toHaveBeenCalled();
  });

  it('a busy lock (55P03): StockOperationBusyError', async () => {
    const s = stub(null, { code: '55P03', message: 'canceling statement due to lock timeout' });
    const err = await new InventoryService(makeServiceContext(s.client))
      .adjustStockByHand(INPUT, { operationId: OP })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StockOperationBusyError);
  });

  it('any other error maps as an unkeyed call maps it', async () => {
    const insufficient = stub(null, { code: 'P0001', message: 'insufficient_stock' });
    await expect(
      new InventoryService(makeServiceContext(insufficient.client)).adjustStockByHand(INPUT, { operationId: OP }),
    ).rejects.toMatchObject({ code: 'validation_error', message: 'Insufficient stock for this adjustment' });
    const forbidden = stub(null, { code: '42501', message: 'forbidden' });
    await expect(
      new InventoryService(makeServiceContext(forbidden.client)).adjustStockByHand(INPUT, { operationId: OP }),
    ).rejects.toBeInstanceOf(ServiceError);
  });
});

describe('the early lookup and the write hash the same request values (F11-4, review round 1)', () => {
  const first = { replay: false, applied_at: '2026-12-15T10:00:00Z', item: { quantity_on_hand: 2, reorder_point: 3 } };
  const bodies = [
    { itemId: ITEM_ID, quantityChange: -2, movementType: 'remove' as const, reasonCode: 'damaged_or_lost' },
    { itemId: ITEM_ID, quantityChange: -2, movementType: 'remove' as const, reasonCode: 'damaged_or_lost', reasonText: '  two cracked  ', notes: 'n' },
    { itemId: ITEM_ID, quantityChange: 5, movementType: 'add' as const, reasonCode: 'other', reasonText: 'counted twice' },
    { itemId: ITEM_ID, quantityChange: 5, movementType: 'add' as const, reasonCode: 'correction', notes: '' },
  ];
  for (const b of bodies) {
    it(`keyedRequestValues gives exactly the p_reason and p_notes adjust_stock_once receives (${b.reasonCode}${b.reasonText ? ' + words' : ''}${b.notes !== undefined ? ' + notes' : ''})`, async () => {
      const s = stub(first);
      await new InventoryService(makeServiceContext(s.client)).adjustStockByHand(b, { operationId: OP });
      const sent = s.rpcCalls[0]!.args as { p_reason: unknown; p_notes: unknown; p_quantity_change: unknown; p_movement_type: unknown };
      const early = keyedRequestValues({
        quantityChange: b.quantityChange,
        movementType: b.movementType,
        reasonCode: b.reasonCode,
        reasonText: (b as { reasonText?: string }).reasonText,
        notes: (b as { notes?: string }).notes,
      });
      expect(early).not.toBeNull();
      expect(sent.p_reason).toBe(early!.reason);
      expect(sent.p_notes).toBe(early!.notes);
      expect(sent.p_quantity_change).toBe(b.quantityChange);
      expect(sent.p_movement_type).toBe(b.movementType);
    });
  }
  it('is a pure function of the body: the same answer twice, no database, a refused request is null', () => {
    const b = { quantityChange: 3, movementType: 'add', reasonCode: 'correction', notes: 'x' };
    expect(keyedRequestValues(b)).toEqual(keyedRequestValues({ ...b }));
    expect(keyedRequestValues({ ...b, reasonCode: 'nonsense' })).toBeNull();
    expect(keyedRequestValues({ ...b, movementType: 'remove' })).toBeNull();
  });
});
