import { describe, expect, it, vi } from 'vitest';

import {
  checkStockOperationReplay,
  isStockOperationReplay,
  keyedCallFailure,
  readOnceAnswer,
  readStockOperationStatus,
  StockOperationBusyError,
  StockOperationConflictError,
  StockOperationUnavailableError,
} from './stock-operations';

/** The web's reading of adjust_stock_once and stock_operation_status (F11-4, 0630). */
describe('keyedCallFailure', () => {
  it.each(['PGRST202', '42883'])('%s is the function missing', (code) => {
    expect(keyedCallFailure({ code, message: 'x' })).toBeInstanceOf(StockOperationUnavailableError);
  });
  it('P0001 idempotency_conflict is the conflict', () => {
    expect(keyedCallFailure({ code: 'P0001', message: 'idempotency_conflict', hint: 'idempotency_conflict' })).toBeInstanceOf(StockOperationConflictError);
  });
  it('a different P0001 (insufficient_stock) is not the conflict', () => {
    expect(keyedCallFailure({ code: 'P0001', message: 'insufficient_stock' })).toBeNull();
  });
  it('55P03 is busy', () => {
    expect(keyedCallFailure({ code: '55P03', message: 'x' })).toBeInstanceOf(StockOperationBusyError);
  });
  it('anything else, and no error, is not one of the three', () => {
    expect(keyedCallFailure({ code: '42501', message: 'forbidden' })).toBeNull();
    expect(keyedCallFailure(null)).toBeNull();
    expect(keyedCallFailure(undefined)).toBeNull();
  });
});

describe('readOnceAnswer and isStockOperationReplay', () => {
  it('reads a replay (the time only) and a first run (the item)', () => {
    expect(readOnceAnswer({ replay: true, applied_at: 't' })).toEqual({ replay: true, appliedAt: 't' });
    expect(readOnceAnswer({ replay: false, applied_at: 't', item: { quantity_on_hand: 3 } })).toEqual({
      replay: false,
      appliedAt: 't',
      item: { quantity_on_hand: 3 },
    });
  });
  it('anything but replay true is a first run', () => {
    expect(readOnceAnswer({ replay: 'true' })).toMatchObject({ replay: false });
    expect(readOnceAnswer(null)).toMatchObject({ replay: false });
  });
  it('the replay marker is exactly replayed: true', () => {
    expect(isStockOperationReplay({ replayed: true, appliedAt: null })).toBe(true);
    expect(isStockOperationReplay({ replayed: 'true' })).toBe(false);
    expect(isStockOperationReplay({ quantity_on_hand: 3 })).toBe(false);
    expect(isStockOperationReplay(null)).toBe(false);
  });
});

describe('readStockOperationStatus', () => {
  const run = (answer: unknown) => {
    const rpc = vi.fn().mockResolvedValue(answer);
    return { rpc, read: () => readStockOperationStatus({ supabase: { rpc } as never, organizationId: 'org-1' }, 'op-1') };
  };
  it('reads applied with the time, and none', async () => {
    expect(await run({ data: { outcome: 'applied', applied_at: 't', item_id: 'leak' }, error: null }).read()).toEqual({
      outcome: 'applied',
      appliedAt: 't',
    });
    expect(await run({ data: { outcome: 'none' }, error: null }).read()).toEqual({ outcome: 'none' });
    expect(await run({ data: null, error: null }).read()).toEqual({ outcome: 'none' });
  });
  it('a missing function is typed; another error carries the code only', async () => {
    await expect(run({ data: null, error: { code: 'PGRST202', message: 'm' } }).read()).rejects.toBeInstanceOf(
      StockOperationUnavailableError,
    );
    await expect(run({ data: null, error: { code: 'XX000', message: 'table text' } }).read()).rejects.toThrow(
      'stock_operation_status failed (XX000)',
    );
  });
});

describe('checkStockOperationReplay', () => {
  const REQ = { itemId: 'i-1', quantityChange: 2, movementType: 'add', reason: 'Correction', notes: null };
  const run = (answer: unknown) => {
    const rpc = vi.fn().mockResolvedValue(answer);
    return { rpc, check: () => checkStockOperationReplay({ supabase: { rpc } as never, organizationId: 'org-1' }, 'op-1', REQ) };
  };
  it('sends the organization, the id and the request values; reads applied with the time only, and none', async () => {
    const r = run({ data: { outcome: 'applied', applied_at: 't', item_id: 'leak' }, error: null });
    expect(await r.check()).toEqual({ outcome: 'applied', appliedAt: 't' });
    expect(r.rpc).toHaveBeenCalledWith('stock_operation_replay_check', {
      p_organization_id: 'org-1',
      p_operation_id: 'op-1',
      p_item_id: 'i-1',
      p_quantity_change: 2,
      p_movement_type: 'add',
      p_reason: 'Correction',
      p_notes: null,
    });
    expect(await run({ data: { outcome: 'none' }, error: null }).check()).toEqual({ outcome: 'none' });
  });
  it('the conflict (by its hint) and the missing function are typed; another error carries the code only', async () => {
    await expect(
      run({ data: null, error: { code: 'P0001', message: 'x', hint: 'idempotency_conflict' } }).check(),
    ).rejects.toBeInstanceOf(StockOperationConflictError);
    await expect(run({ data: null, error: { code: '42883', message: 'm' } }).check()).rejects.toBeInstanceOf(
      StockOperationUnavailableError,
    );
    await expect(run({ data: null, error: { code: 'XX000', message: 'table text' } }).check()).rejects.toThrow(
      'stock_operation_replay_check failed (XX000)',
    );
  });
});
