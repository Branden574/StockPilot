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
