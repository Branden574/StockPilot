import { ADJUST_STOCK_KIND, describeQueuedAdjust } from './adjust-outbox';
import { type SendRecord, removedWorkspaceSentence } from './parked-access-words';
import { accountLiveSinceAnswer, requestAccountCheck } from './set-up-inputs';

/**
 * A QUEUED ROW OF A WORKSPACE THE ACCOUNT IS NO LONGER IN (docket B170 N7),
 * for both drains. The send decision has already refused to send it
 * (outbox-scope.ts 'workspace-removed') and the removal is confirmed (a
 * second answer, ten minutes on, in the same sign-in); this says what is
 * stored when it is parked, so the sentence in Settings > Unsent work is true
 * for that row:
 *
 *   - every send of it answered with a refusal: the server refused it;
 *   - any other send recorded, or a row that does not record enough to tell
 *     (parked-access-words.ts sendHistory): sent but not confirmed;
 *   - never sent, and the account is known to be live (the membership answer
 *     listed another workspace, or a session check that started after the
 *     answer renewed the session): it was not sent, as the account is no
 *     longer a member;
 *   - never sent, the answer listed no workspace at all, and nothing since
 *     shows the account live: that answer is also what a disabled account
 *     reads. Such an answer removes nothing until the account check has
 *     found the account live (set-up-inputs.ts membershipAnswerStands), so
 *     this is a guard only. The row is left exactly as it is (null) and the
 *     session check is asked for (set-up-inputs.ts requestAccountCheck, at
 *     most one per interval). A check that renews the session lets the next
 *     pass park it as above; one the server refuses ends the session (the
 *     phone signs out, the queue kept), and the eviction at the next sign-in
 *     parks it with the disabled sentence.
 *
 * A stock adjustment names the item and the change first, as every parked
 * adjustment does (adjust-outbox.ts).
 */
export function removedWorkspaceParkedMessage(
  row: { kind: string; payload: Record<string, unknown> } & SendRecord,
  /** The live account the send decision named (outbox-scope.ts). */
  userId: string,
): string | null {
  const sentence = removedWorkspaceSentence(row, accountLiveSinceAnswer(userId));
  if (sentence === null) {
    requestAccountCheck();
    return null;
  }
  return row.kind === ADJUST_STOCK_KIND
    ? `${describeQueuedAdjust(row.payload)}: ${sentence}`
    : sentence;
}
