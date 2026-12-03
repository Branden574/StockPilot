/**
 * DRAFT WORDS (docket B170, rows R11 and N7): every sentence this build adds,
 * in this one file, for the owner to approve before release. No imports, so
 * any module can take them (drain-failure.ts, queue.ts, the screens).
 *
 * What a queued change says in Settings > Unsent work when it was parked
 * because the account can no longer send it, and what the holding screen
 * says while the workspace it showed is no longer the account's. Each
 * sentence is chosen by what the row RECORDS about its sends (sendHistory
 * below), so it is true (removedWorkspaceSentence, and the eviction's per-row
 * choice in queue.ts rejectAllPending):
 *
 *   - "was not sent" only for a change this phone never sent;
 *   - "the server refused this change. Nothing was changed." only when every
 *     send of it was answered with a refusal (a 4xx answer, recorded on the
 *     row as it came);
 *   - any other change that went out (no answer, a timeout, a 5xx, a send cut
 *     off, or a row that does not record enough to tell) was sent but not
 *     confirmed, and says so: it may have been applied;
 *   - "no longer a member" only once the account is known to be live (the
 *     membership answer still listed another workspace, or an account check
 *     that started after that answer found the account live): a disabled
 *     account reads no workspace at all, and its changes are parked with the
 *     disabled sentence by the account eviction instead.
 */

/** A change parked because the membership answer no longer lists its workspace, never sent. */
export const PARKED_NOT_A_MEMBER =
  'You are no longer a member of this workspace, so this change was not sent.';

/** A change parked by the account eviction (the account is disabled), never sent. */
export const PARKED_ACCOUNT_DISABLED = 'This account is disabled, so this change was not sent.';

/** A change every send of which was answered with a refusal, parked for either reason. */
export const PARKED_SERVER_REFUSED = 'The server refused this change. Nothing was changed.';

/**
 * A change that went out and was not answered with a refusal (no answer, a
 * timeout, a 5xx, a send cut off), or whose row does not record enough to
 * tell: it may have been applied. Parked for either reason.
 */
export const PARKED_SENT_NOT_CONFIRMED =
  'This change was sent but not confirmed. Check the item before entering it again.';

/** The holding screen's heading while the workspace it showed is no longer the account's. */
export const REMOVED_HOLD_TITLE = 'This workspace is no longer available';

/**
 * The holding screen's body in that state. It never names the workspace, and
 * promises no action the screen may not offer (Switch workspace is shown only
 * when another workspace is listed).
 */
export const REMOVED_HOLD_BODY = 'Your account is no longer listed as a member of this workspace.';

/**
 * What a queued row records about its sends. queue.ts and
 * cycle-count-cache.ts keep the two counters on every row this build queues
 * (pending_actions.sends_open and sends_refused, db.ts): a send adds one to
 * sends_open as it goes out; a refusal answer (drain-failure.ts
 * answeredWithRefusal) moves it to sends_refused; a send held back before it
 * left the device (markHeld) takes it off again. Any other end (no answer, a
 * timeout, a 5xx, the app killed mid-send) leaves it open. A row queued
 * before the counters existed reads NULL for both.
 */
export interface SendRecord {
  attempts?: number | null;
  lastAttemptAt?: number | null;
  /** Sends that went out and were not answered with a refusal; NULL: not recorded. */
  sendsOpen?: number | null;
  /** Sends answered with a refusal; NULL: not recorded. */
  sendsRefused?: number | null;
  /**
   * The row's status. 'sending' is the in-flight mark: this build counts its
   * own send open in the same statement that sets it (queue.ts markSending,
   * cycle-count-cache.ts outboxMarkSending), so a row marked in flight with
   * no send open was marked by an older build, which keeps no counters.
   */
  status?: string | null;
}

export type SendHistory = 'never-sent' | 'refused' | 'not-confirmed';

/**
 * What can truly be said of a row's sends. "Refused" needs every send to
 * have been answered with a refusal: one that went out with no such answer
 * may have been applied, whatever came after it. A row that does not record
 * its sends (queued before the counters, or by an older build) is "not
 * confirmed" once anything shows a send (an attempt, or a send time).
 *
 * AFTER A ROLLBACK. Counters at 0 and 0 with an attempt above zero: an older
 * build (one that keeps no counters) sent the row after this build queued
 * it, and that send may have been applied, so it is "not confirmed" too.
 * This build never leaves that shape for a row it did not send: a send held
 * back before it left the device takes its attempt off again (queue.ts
 * markHeld), and the count engine counts an attempt only with an answer.
 * The count engine's send cut off before any answer leaves no attempt at
 * all, so an older build's count still on its way, or cut off, shows only as
 * the in-flight mark ('sending') with no send open: "not confirmed" as well
 * (the startup reclaim, db.ts initDb, keeps that mark as an open send when
 * it puts the row back in the queue). queue.ts PARKED_SENTENCE_SQL is the
 * same rule in SQL.
 */
export function sendHistory(row: SendRecord): SendHistory {
  const { sendsOpen, sendsRefused } = row;
  const inFlight = row.status === 'sending';
  if (typeof sendsOpen === 'number' && typeof sendsRefused === 'number') {
    if (sendsOpen !== 0 || inFlight) return 'not-confirmed';
    if (sendsRefused > 0) return 'refused';
    return (row.attempts ?? 0) > 0 ? 'not-confirmed' : 'never-sent';
  }
  return (row.attempts ?? 0) > 0 || row.lastAttemptAt != null || inFlight
    ? 'not-confirmed'
    : 'never-sent';
}

/**
 * The sentence for a queued change of a workspace the account is no longer
 * in, or null while the true one cannot be told yet: a change never sent,
 * with no workspace listed and the account not yet known to be live (it may
 * be a disabled account, whose sentence differs).
 */
export function removedWorkspaceSentence(row: SendRecord, accountLive: boolean): string | null {
  const history = sendHistory(row);
  if (history === 'refused') return PARKED_SERVER_REFUSED;
  if (history === 'not-confirmed') return PARKED_SENT_NOT_CONFIRMED;
  return accountLive ? PARKED_NOT_A_MEMBER : null;
}
