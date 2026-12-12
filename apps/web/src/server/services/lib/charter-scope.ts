import 'server-only';

import {
  CHARTER_NOT_YOURS_COPY,
  canWorkInCharter,
  isManagerOrAbove,
  type CharterScopeAssignment,
} from '@stockpilot/core';

import { ForbiddenError, WAREHOUSE_ACCESS_NOT_CHECKED_MESSAGE } from '@/lib/auth/warehouse';

import { ServiceError, type ServiceContext } from '../context';

type CharterScopeCtx = Pick<ServiceContext, 'userId' | 'role' | 'supabase'>;

/** A (warehouse, charter) an item sits in, or is about to sit in. */
export interface ItemCharterPlacement {
  warehouseId: string | null;
  charterId: string | null;
}

/**
 * The person's own warehouse assignments (uwa_select_own), as
 * @stockpilot/core's charter rule reads them; null when the read failed.
 * Matched by warehouse id, as the database's scope helpers do
 * (rls_inv_read_*: they join through the warehouse).
 */
export async function readOwnCharterAssignments(
  ctx: CharterScopeCtx,
): Promise<CharterScopeAssignment[] | null> {
  const { data, error } = await ctx.supabase
    .from('user_warehouse_assignments')
    .select('warehouse_id, charter_id')
    .eq('user_id', ctx.userId);
  if (error) return null;
  return ((data ?? []) as Array<{ warehouse_id: string; charter_id: string | null }>).map((a) => ({
    warehouseId: a.warehouse_id,
    charterId: a.charter_id,
  }));
}

/** The refusal: a ServiceError the web shows and the phone shows as it is. */
export function charterNotYoursError(): ServiceError {
  return new ServiceError('forbidden', CHARTER_NOT_YOURS_COPY, { reason: 'charter_not_yours' });
}

/** Whether the charter rule applies to this caller at all: not to a manager or above. */
export function charterRuleApplies(ctx: Pick<ServiceContext, 'role'>): boolean {
  return !isManagerOrAbove(ctx.role);
}

/**
 * One check for every item create and edit: each placement that names a
 * charter must be one the person works in (@stockpilot/core canWorkInCharter).
 * Called before the first write, so a refusal leaves nothing behind and reads
 * as a sentence. Generic placements are the warehouse rules' question, and a
 * manager or above works in every charter, so neither reads anything. When
 * the person's own assignments cannot be read the save is refused, with the
 * existing "couldn't be checked" sentence: nothing is decided on a guess. It
 * is the retryable try-again answer (accessUnreadable) only for a caller that
 * says no write came before this call, as forcedWarehouseId does.
 */
export async function assertCanWorkInCharters(
  ctx: CharterScopeCtx,
  placements: readonly ItemCharterPlacement[],
  opts: { retryableWhenUnreadable?: boolean } = {},
): Promise<void> {
  if (!charterRuleApplies(ctx)) return;
  const chartered = placements.filter((p) => p.charterId !== null);
  if (chartered.length === 0) return;
  const assignments = await readOwnCharterAssignments(ctx);
  if (assignments === null) {
    throw new ForbiddenError(WAREHOUSE_ACCESS_NOT_CHECKED_MESSAGE, {
      accessUnreadable: opts.retryableWhenUnreadable === true,
    });
  }
  for (const p of chartered) {
    if (!canWorkInCharter({ role: ctx.role, assignments, warehouseId: p.warehouseId, charterId: p.charterId })) {
      throw charterNotYoursError();
    }
  }
}
