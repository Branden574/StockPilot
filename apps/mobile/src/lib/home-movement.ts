/**
 * The words Home's Recent movements print for a movement: its type as a verb
 * and its reason. Kept out of the screen so a test can walk every type the
 * ledger allows.
 *
 * A type with no verb here falls back to the words the item history uses
 * (core movementTitle: "Bundle distribution"), never the raw code; a reason
 * that is a code a writer put there (bundle_distribution, no_stock) prints
 * nothing, as the item history and the web Movements page already do.
 */
import {
  isInternalMovementReason,
  movementReasonTeaser,
  movementTitle,
} from '@stockpilot/core';

const MOVEMENT_VERB: Record<string, string> = {
  add: 'Added',
  remove: 'Removed',
  adjust: 'Adjusted',
  transfer: 'Transferred',
  receive_po: 'Received',
  return: 'Returned',
  damage: 'Damaged',
  loss: 'Lost',
  correction: 'Corrected',
  initial: 'Initialized',
};

export function homeMovementVerb(movementType: string): string {
  return MOVEMENT_VERB[movementType] ?? movementTitle(movementType);
}

export function homeMovementReason(
  reason: string | null | undefined,
  labelById?: ReadonlyMap<string, string> | null,
): string | null {
  if (isInternalMovementReason(reason)) return null;
  return movementReasonTeaser(reason ?? null, labelById);
}
