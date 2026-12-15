import { checkManualStockReason } from '@stockpilot/core';

import type { ServiceContext } from './context';

/**
 * STOCK OPERATIONS (F11-4, migration 0630): a quick stock adjustment that
 * carries an operation id is applied once, however many times it is sent.
 * The database half is public.adjust_stock_once (runs the unchanged
 * adjust_stock and records the id in the same transaction), the table
 * public.stock_operations and public.stock_operation_status (the caller's own
 * record). This file is the web's reading of what those functions answer and
 * the three refusals a keyed request can meet that an unkeyed one cannot.
 *
 * WHAT AN ANSWER CARRIES. A replay and a status answer carry the time the
 * operation was applied and nothing else: no stock number, no item field. The
 * caller reads the item again through today's gated read.
 *
 * THE THREE REFUSALS, each decided by the database's own answer:
 *   - The function is missing (a web built for 0630 on a database that does
 *     not have it yet: PostgREST PGRST202 or Postgres 42883). The request is
 *     refused before any write, and NEVER written unkeyed: a phone that sent an
 *     id believes the write is safe to send again, and an unkeyed write is not.
 *   - The same id came with another request (P0001 idempotency_conflict, no
 *     detail). Nothing was written.
 *   - The operation's lock (or the item's row) was busy past its 5 s
 *     lock_timeout (55P03). Nothing was written; the same id may be sent
 *     again.
 */

export const QUICK_ADJUST_OPERATION = 'quick_adjust';

/** A function the database does not have (Postgres, then PostgREST's schema cache). */
const MISSING_FUNCTION_CODES = new Set(['42883', 'PGRST202']);

/** The keyed function (or the status read) is not in the database yet: refuse before any write. */
export class StockOperationUnavailableError extends Error {
  constructor() {
    super('stock operations are not available in the database yet');
    this.name = 'StockOperationUnavailableError';
  }
}

/** The same operation id arrived with a different request. Nothing was written. */
export class StockOperationConflictError extends Error {
  constructor() {
    super('operation id already used for a different request');
    this.name = 'StockOperationConflictError';
  }
}

/** The operation's lock or the item's row was busy past the lock timeout. Nothing was written; send again. */
export class StockOperationBusyError extends Error {
  constructor() {
    super('stock operation busy');
    this.name = 'StockOperationBusyError';
  }
}

/** What adjust_stock_once answers for an id it has already applied (no stock number, no item). */
export interface StockOperationReplay {
  replayed: true;
  appliedAt: string | null;
}

export function isStockOperationReplay(value: unknown): value is StockOperationReplay {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { replayed?: unknown }).replayed === true
  );
}

type DbError = { code?: unknown; hint?: unknown; message?: unknown } | null | undefined;

/**
 * The error a keyed database call raised, as one of the three typed refusals,
 * or null for any other error (the caller maps it as it maps an unkeyed one).
 */
export function keyedCallFailure(error: DbError): Error | null {
  if (!error) return null;
  const code = String(error.code ?? '');
  if (MISSING_FUNCTION_CODES.has(code)) return new StockOperationUnavailableError();
  // The database names the refusal in the error's hint (adjust_stock_once raises it so).
  if (code === 'P0001' && error.hint === 'idempotency_conflict') {
    return new StockOperationConflictError();
  }
  if (code === '55P03') return new StockOperationBusyError();
  return null;
}

/** The first answer of adjust_stock_once, or the replay, from the database's JSON. */
export function readOnceAnswer(
  data: unknown,
): { replay: true; appliedAt: string | null } | { replay: false; appliedAt: string | null; item: unknown } {
  const a = (data ?? {}) as { replay?: unknown; applied_at?: unknown; item?: unknown };
  const appliedAt = typeof a.applied_at === 'string' ? a.applied_at : null;
  if (a.replay === true) return { replay: true, appliedAt };
  return { replay: false, appliedAt, item: a.item ?? null };
}

export type StockOperationStatus = { outcome: 'none' } | { outcome: 'applied'; appliedAt: string | null };

/**
 * The caller's own record of an operation id in the organization of the
 * request (stock_operation_status). Membership is the only gate, as the
 * database's own rule is: no permission, module or warehouse check, so a
 * member whose access was taken away after the first send still learns that
 * it applied, and nothing else. Throws StockOperationUnavailableError when the
 * function is missing; any other database error is thrown as an Error that
 * carries the code only.
 */
export async function readStockOperationStatus(
  ctx: Pick<ServiceContext, 'supabase' | 'organizationId'>,
  operationId: string,
): Promise<StockOperationStatus> {
  const { data, error } = await ctx.supabase.rpc('stock_operation_status', {
    p_organization_id: ctx.organizationId,
    p_operation_type: QUICK_ADJUST_OPERATION,
    p_operation_id: operationId,
  });
  if (error) {
    const missing = keyedCallFailure(error);
    if (missing instanceof StockOperationUnavailableError) throw missing;
    throw new Error(`stock_operation_status failed (${String((error as { code?: unknown }).code ?? 'no code')})`);
  }
  const a = (data ?? {}) as { outcome?: unknown; applied_at?: unknown };
  if (a.outcome === 'applied') {
    return { outcome: 'applied', appliedAt: typeof a.applied_at === 'string' ? a.applied_at : null };
  }
  return { outcome: 'none' };
}

/**
 * THE REQUEST VALUES A KEYED WRITE HASHES, composed WITHOUT the database.
 *
 * adjustStockByHand hands adjust_stock_once, as p_reason, the words
 * checkManualStockReason composes from the reason code and its details, and, as
 * p_notes, the body's notes unchanged (inventory.ts adjustStockByHand, the
 * `adjustStock({ ..., reason: check.reason, notes: input.notes })` call; and
 * adjustStock passes `input.reason ?? null` and `input.notes ?? null`). The
 * composition is a pure function of the request body: checkManualStockReason
 * reads constants (the reason list and its labels) and the text it is given;
 * no database read, no clock, no purchase order acknowledgement (that runs in
 * beforeWrite, after the lookup, and changes no request value) and no item
 * name. The early lookup passes exactly these values, so the hash it compares
 * is the hash the write would store. Null when the by-hand check refuses the
 * request (the write path then refuses it with its own message, before any
 * write, so there is nothing to compare).
 */
export function keyedRequestValues(input: {
  quantityChange: number;
  movementType: string;
  reasonCode: string;
  reasonText?: string;
  notes?: string;
}): { reason: string; notes: string | null } | null {
  const check = checkManualStockReason({
    quantityChange: input.quantityChange,
    reasonCode: input.reasonCode,
    reasonText: input.reasonText,
    movementType: input.movementType,
  });
  if (!check.ok) return null;
  return { reason: check.reason, notes: input.notes ?? null };
}

/**
 * The caller's own record of an operation id compared with the request
 * (stock_operation_replay_check): applied when the stored request equals this
 * one, none when no record exists. Reads no item and no permission, so a member
 * whose access was taken away after the first send still learns it applied.
 * Throws StockOperationConflictError (the id belongs to another request) and
 * StockOperationUnavailableError (the function is missing); anything else is an
 * Error that carries the code only.
 */
export async function checkStockOperationReplay(
  ctx: Pick<ServiceContext, 'supabase' | 'organizationId'>,
  operationId: string,
  request: { itemId: string; quantityChange: number; movementType: string; reason: string; notes: string | null },
): Promise<StockOperationStatus> {
  const { data, error } = await ctx.supabase.rpc('stock_operation_replay_check', {
    p_organization_id: ctx.organizationId,
    p_operation_id: operationId,
    p_item_id: request.itemId,
    p_quantity_change: request.quantityChange,
    p_movement_type: request.movementType,
    p_reason: request.reason,
    p_notes: request.notes,
  });
  if (error) {
    const known = keyedCallFailure(error);
    if (known) throw known;
    throw new Error(`stock_operation_replay_check failed (${String((error as { code?: unknown }).code ?? 'no code')})`);
  }
  const a = (data ?? {}) as { outcome?: unknown; applied_at?: unknown };
  if (a.outcome === 'applied') {
    return { outcome: 'applied', appliedAt: typeof a.applied_at === 'string' ? a.applied_at : null };
  }
  return { outcome: 'none' };
}
