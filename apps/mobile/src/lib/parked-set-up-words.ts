import { AUTHENTICATOR_SET_UP_OWED_COPY, WAREHOUSE_ACCESS_REFUSED_COPY } from '@stockpilot/core';

import {
  ADJUST_STOCK_KIND,
  describeQueuedAdjust,
  refusedQueuedAdjustMessage,
} from './adjust-outbox';

/**
 * WHAT UNSENT WORK SAYS FOR A ROW PARKED ON THE AUTHENTICATOR ANSWER.
 *
 * A row in Settings > Unsent work whose stored message is the server's
 * sentence for the authenticator answer (the organization requires an
 * authenticator the account had not set up) is not sent: most kinds are
 * relative (receive N more, move N, add or remove N), and sending one days
 * later would apply it on top of whatever the person entered since. That is
 * a decision for a person with the current facts. These words say so.
 *
 * Such a row stored only the server's sentence, no code, so this is the one
 * place a stored message is matched, EXACTLY, against the sentences the
 * server sends for that answer, and only to choose what is displayed. The
 * drains never decide anything by a message (drain-failure.ts).
 */

/** Shown in place of the server's sentence for such a row. */
export const PARKED_FOR_AUTHENTICATOR_COPY =
  'Not sent: your organization required an authenticator before this could be saved. If it is still needed, enter it again.';

/**
 * The server's sentences for the set-up answer: the one its services send
 * with details.reason 'mfa_required', and core's, which the API sends for
 * the same answer on reads.
 */
const SET_UP_REFUSAL_SENTENCES: readonly string[] = [
  'Multi-factor authentication required. Enroll in MFA before performing this action.',
  AUTHENTICATOR_SET_UP_OWED_COPY,
];

/**
 * The server's old warehouse refusal, which named the operation and the
 * warehouse's id ("User does not have write access to warehouse <id>."), with
 * the status prefix an older build stored in front of it. A row parked before
 * the server said WAREHOUSE_ACCESS_REFUSED_COPY still holds it; only what is
 * displayed changes, the stored text stays.
 */
const OLD_WAREHOUSE_REFUSAL =
  /^(?:API \d+:\s*)?User does not have (?:read|write) access to warehouse [\w-]+\.$/;

/** An adjustment's stored message is `<change>: <sentence> Nothing was changed.` (adjust-outbox.ts). */
const NOTHING_CHANGED_SUFFIX = ' Nothing was changed.';

/**
 * The lastError to show for a stored row: the plain sentence for a REJECTED
 * row whose stored message is exactly the set-up answer, or exactly the old
 * warehouse refusal (for an adjustment, exactly what the drain stored for it,
 * so the item and the change are still named); otherwise the stored message
 * unchanged.
 */
export function shownLastError(row: {
  status: string;
  kind: string;
  payload: Record<string, unknown>;
  lastError: string | null;
}): string | null {
  const stored = row.lastError;
  if (row.status !== 'rejected' || !stored) return stored;
  if (row.kind === ADJUST_STOCK_KIND) {
    const matched = SET_UP_REFUSAL_SENTENCES.some(
      (sentence) => refusedQueuedAdjustMessage(row.payload, sentence) === stored,
    );
    if (matched) return `${describeQueuedAdjust(row.payload)}. ${PARKED_FOR_AUTHENTICATOR_COPY}`;
    const lead = `${describeQueuedAdjust(row.payload)}: `;
    if (stored.startsWith(lead) && stored.endsWith(NOTHING_CHANGED_SUFFIX)) {
      const sentence = stored.slice(lead.length, stored.length - NOTHING_CHANGED_SUFFIX.length);
      if (OLD_WAREHOUSE_REFUSAL.test(sentence)) {
        return refusedQueuedAdjustMessage(row.payload, WAREHOUSE_ACCESS_REFUSED_COPY);
      }
    }
    return stored;
  }
  if (SET_UP_REFUSAL_SENTENCES.includes(stored)) return PARKED_FOR_AUTHENTICATOR_COPY;
  return OLD_WAREHOUSE_REFUSAL.test(stored) ? WAREHOUSE_ACCESS_REFUSED_COPY : stored;
}
