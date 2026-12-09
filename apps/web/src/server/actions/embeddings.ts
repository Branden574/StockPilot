'use server';

import { isAdminRole } from '@stockpilot/core';
import { err, ok, type ActionResult } from '@stockpilot/core';

import { embedItemsBatch } from '@/lib/ai/embeddings';
import { withContext } from '@/server/services/context';
import { actionErrorResult } from '@/server/lib/action-error-result';
import { contextOrPageRefusal } from '@/server/lib/page-organization-refusal';

/**
 * Embeds the oldest un-embedded items in the org. Admin-only. Returns
 * counts so a UI loop can drive a progress bar — call repeatedly
 * until `remaining` is 0.
 */
export async function backfillItemEmbeddingsAction(
  input: { limit?: number } = {},
): Promise<ActionResult<{ embedded: number; failed: number; remaining: number }>> {
  // A page drawn for another organization: answered with its own sentence.
  const held = await contextOrPageRefusal(withContext);
  if (held.refused !== null) return held.refused;
  const ctx = held.ctx;
  if (ctx.mfaRequired && !ctx.mfaSatisfied) {
    return err(
      'forbidden',
      'Multi-factor authentication required. Enroll in MFA before performing this action.',
    );
  }
  if (!isAdminRole(ctx.role)) {
    return err('forbidden', 'Admin role required to run the embedding backfill.');
  }
  try {
    const result = await embedItemsBatch(ctx, { limit: input.limit });
    // The counts only: the batch's first error (for the hourly sweep's
    // summary) can carry the database's own words, never sent to a browser.
    return ok({ embedded: result.embedded, failed: result.failed, remaining: result.remaining });
  } catch (e) {
    return actionErrorResult(e, 'actions.embeddings.backfill_item_embeddings');
  }
}

/**
 * Returns the count of inventory items still missing an embedding so a
 * UI can show "Y items to backfill" before the user starts the loop.
 */
export async function getMissingEmbeddingsCountAction(): Promise<
  ActionResult<{ remaining: number; total: number }>
> {
  // A page drawn for another organization: answered with its own sentence.
  const held = await contextOrPageRefusal(withContext);
  if (held.refused !== null) return held.refused;
  const ctx = held.ctx;
  if (!isAdminRole(ctx.role)) {
    return err('forbidden', 'Admin role required.');
  }
  const [remainingRes, totalRes] = await Promise.all([
    ctx.supabase
      .from('inventory_items')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', ctx.organizationId)
      .is('deleted_at', null)
      .is('embedding', null),
    ctx.supabase
      .from('inventory_items')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', ctx.organizationId)
      .is('deleted_at', null),
  ]);
  return ok({
    remaining: remainingRes.count ?? 0,
    total: totalRes.count ?? 0,
  });
}
