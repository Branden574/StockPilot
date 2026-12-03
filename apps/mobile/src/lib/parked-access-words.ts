/**
 * DRAFT WORDS (docket B170, rows R11 and N7): every sentence this build adds,
 * in this one file, for the owner to approve before release. No imports, so
 * any module can take them (drain-failure.ts, queue.ts, the screens).
 *
 * What a queued change says in Settings > Unsent work when it was parked
 * because the account can no longer send it, and what the holding screen
 * says while the workspace it showed is no longer the account's. Each
 * sentence is chosen by what the phone KNOWS, so it is true
 * (removedWorkspaceSentence, and the eviction's per-row choice in queue.ts
 * rejectAllPending):
 *
 *   - "was not sent" only for a change this phone never sent (no attempt
 *     recorded on the row);
 *   - a change that was sent and refused (one attempt or more) says so, and
 *     never "not sent";
 *   - "no longer a member" only once the account is known to be live (the
 *     membership answer still listed another workspace, or a session refresh
 *     that started after that answer renewed the session): a disabled
 *     account reads no workspace at all, and its changes are parked with the
 *     disabled sentence by the account eviction instead.
 */

/** A change parked because the membership answer no longer lists its workspace, never sent. */
export const PARKED_NOT_A_MEMBER =
  'You are no longer a member of this workspace, so this change was not sent.';

/** A change parked by the account eviction (the account is disabled), never sent. */
export const PARKED_ACCOUNT_DISABLED = 'This account is disabled, so this change was not sent.';

/** A change that was sent and refused, parked for either reason. */
export const PARKED_SERVER_REFUSED = 'The server refused this change. Nothing was changed.';

/** The holding screen's heading while the workspace it showed is no longer the account's. */
export const REMOVED_HOLD_TITLE = 'This workspace is no longer available';

/**
 * The holding screen's body in that state. It never names the workspace, and
 * promises no action the screen may not offer (Switch workspace is shown only
 * when another workspace is listed).
 */
export const REMOVED_HOLD_BODY = 'Your account is no longer listed as a member of this workspace.';

/**
 * The sentence for a queued change of a workspace the account is no longer
 * in, or null while the true one cannot be told yet: a change never sent,
 * with no workspace listed and the account not yet known to be live (it may
 * be a disabled account, whose sentence differs).
 */
export function removedWorkspaceSentence(
  attempts: number | null | undefined,
  accountLive: boolean,
): string | null {
  if ((attempts ?? 0) > 0) return PARKED_SERVER_REFUSED;
  return accountLive ? PARKED_NOT_A_MEMBER : null;
}
