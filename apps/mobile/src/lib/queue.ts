import {
  countUnconfirmedAdjustSql,
  discardedInFlightAdjustMessage,
  inFlightAdjustForUserSql,
  KEYED_WAITING_SQL,
  PARK_ORPHANED_ADJUST_SQL,
  pendingAdjustForItemSql,
  UNCONFIRMED_ADJUST_PREFIX,
} from './adjust-outbox';
import { getDb, queuedWrite } from './db';
import { HELD_FOR_OTHER_SQL, OWNED_BY_USER_SQL } from './outbox-scope';
import { PARKED_SENT_NOT_CONFIRMED, PARKED_SERVER_REFUSED } from './parked-access-words';
import { shownLastError } from './parked-set-up-words';
import { REJECTED_KEEP_MAX, rejectedPruneCutoff } from './rejected-work';
import { liveOutboxScope, outboxWriteScope } from './session-scope';

/**
 * Pending-actions queue. Every offline-capable write goes through
 * `enqueue()` → SQLite. The sync worker (sync.ts) drains the queue
 * when network is available, hitting the matching server endpoint
 * with the action's idempotency key so retries are safe.
 *
 * Idempotency keys are UUIDs generated locally so the server can
 * dedupe replays from a network-flaky client.
 *
 * EXCEPT `adjust_stock`: its route (POST /api/v1/items/<id>/adjust) takes no
 * key and cannot recognise a replay, so its rows are sent AT MOST ONCE and a
 * send with no provable outcome is parked, not retried (adjust-outbox.ts),
 * unless it was sent with an operation id the server honours (adjust-operation.ts).
 */

export type PendingActionKind =
  | 'adjust_stock'
  | 'receive_po_line'
  | 'record_count'
  | 'create_book'
  | 'distribute_bundle'
  | 'upload_image'
  // RETIRED 2026-08-24 with the mobile size-count screens. NOTHING ENQUEUES
  // THIS ANY MORE — the kind survives so rows already sitting in an
  // operator's outbox still drain to the server. Deleting it would make those
  // rows fail forever (drainQueue marks an unknown kind 'failed' and re-reads
  // it every tick), silently stranding counts somebody already took.
  | 'size_count_event';

export interface PendingActionRow {
  id: number;
  kind: PendingActionKind;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  createdAt: number;
  attempts: number;
  lastAttemptAt: number | null;
  lastError: string | null;
  status: 'pending' | 'sending' | 'ok' | 'failed' | 'rejected';
  /** The organization the row was queued in; NULL on a legacy row. */
  organizationId: string | null;
  /** The account that queued it; NULL on a legacy row (outbox-scope.ts). */
  userId: string | null;
  /** Sends that went out with no refusal answer; NULL when not recorded (parked-access-words.ts SendRecord). */
  sendsOpen?: number | null;
  /** Sends answered with a refusal; NULL when not recorded. */
  sendsRefused?: number | null;
}

/** A pending_actions row as SQLite returns it. */
interface PendingActionDbRow {
  id: number;
  kind: string;
  idempotency_key: string;
  payload_json: string;
  created_at: number;
  attempts: number;
  last_attempt_at: number | null;
  last_error: string | null;
  status: string;
  organization_id?: string | null;
  user_id?: string | null;
  sends_open?: number | null;
  sends_refused?: number | null;
}

function uuid(): string {
  // Lightweight v4 UUID. Doesn't need crypto-grade randomness — these
  // keys identify request replays, not secrets.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** A fresh outbox idempotency key, exported for callers that must mint keys
 *  BEFORE enqueueing — a commit that retries after a partial failure needs
 *  the same key on the retry, or the server's (session, key) dedupe cannot
 *  recognise the replay and the ledger double-counts. */
export function newIdempotencyKey(): string {
  return uuid();
}

export async function enqueue(
  kind: PendingActionKind,
  payload: Record<string, unknown>,
  opts?: {
    /** Caller-stable key (see newIdempotencyKey). Omitted = fresh key, the
     *  behaviour every existing call site keeps. */
    idempotencyKey?: string;
  },
): Promise<{ id: number; idempotencyKey: string }> {
  const idempotencyKey = opts?.idempotencyKey ?? uuid();
  // Stamped with the workspace and account it is queued under, so the drains
  // send it under that organization and only while that account is signed in
  // (outbox-scope.ts). Read before the insert, never at send time. Never a
  // NULL owner: with no account to name, this throws instead of queueing.
  const scope = await outboxWriteScope();
  // Its own queued transaction (db.ts queuedWrite): a plain insert landing
  // inside a snapshot pull's open transaction was undone by that pull's
  // ROLLBACK, after the screen had already said "Queued".
  const result = await queuedWrite((db) =>
    db.runAsync(
      `insert into pending_actions
         (kind, idempotency_key, payload_json, created_at, organization_id, user_id,
          sends_open, sends_refused)
       values (?, ?, ?, ?, ?, ?, 0, 0)`,
      [kind, idempotencyKey, JSON.stringify(payload), Date.now(), scope.orgId, scope.userId],
    ),
  );
  return { id: result.lastInsertRowId as number, idempotencyKey };
}

/**
 * Every sendable row on the DEVICE, every account's. The drain decides per row,
 * immediately before each send, whether the live account may send it
 * (outboxSendDecision): filtering here would be a check made once per drain.
 */
export async function listPending(): Promise<PendingActionRow[]> {
  const db = await getDb();
  const rows =
    await db.getAllAsync<PendingActionDbRow>(`select * from pending_actions where status in ('pending','failed') or ${KEYED_WAITING_SQL}
      order by created_at asc`);
  return rows.map(rowFromDb);
}

export async function listAll(limit = 100): Promise<PendingActionRow[]> {
  const db = await getDb();
  const rows = await db.getAllAsync<PendingActionDbRow>(
    `select * from pending_actions order by created_at desc limit ?`,
    [limit],
  );
  return rows.map(rowFromDb);
}

/** The live account's sendable rows (legacy rows included); never another's. */
export async function pendingCount(): Promise<number> {
  const db = await getDb();
  const { userId } = await liveOutboxScope();
  const row = await db.getFirstAsync<{ n: number }>(
    `select count(*) as n from pending_actions
      where (status in ('pending','failed') or ${KEYED_WAITING_SQL})
        and ${OWNED_BY_USER_SQL}`,
    [userId],
  );
  return row?.n ?? 0;
}

/**
 * The row is going on the wire now. `owner` is the send's scope
 * (outboxSendDecision): a legacy row missing its organization or user is
 * stamped with it here, in the same statement, so a row is only ever sent
 * under the first account that sent it. coalesce() never overwrites an owner
 * already stored. The send is counted open until it is answered with a
 * refusal or held back (parked-access-words.ts SendRecord; NULL, on a row
 * that does not record its sends, stays NULL).
 */
export async function markSending(
  id: number,
  owner?: {
    orgId: string | null;
    userId: string;
    /**
     * An adjust_stock row's operation id (adjust-operation.ts), written in this
     * same statement so the id and the hand-off are one write: `keyed` assigns
     * it (with the request it stands for); `strip` removes one the send will
     * not use, so a row sent without it is never read later as keyed.
     */
    mark?: { keyed: { operationId: string; request: string } } | { strip: true };
  },
): Promise<void> {
  const mark = owner?.mark;
  const keyed = mark && 'keyed' in mark ? mark.keyed : null;
  const strip = mark !== undefined && 'strip' in mark;
  await queuedWrite((db) =>
    db.runAsync(
      `update pending_actions
        set status = 'sending',
            attempts = attempts + 1,
            last_attempt_at = ?,
            sends_open = sends_open + 1,
            organization_id = coalesce(organization_id, ?),
            user_id = coalesce(user_id, ?)
            ${
              keyed
                ? ", payload_json = json_set(payload_json, '$.operationId', ?, '$.operationRequest', ?)"
                : strip
                  ? ", payload_json = json_remove(payload_json, '$.operationId', '$.operationRequest')"
                  : ''
            }
      where id = ?`,
      [
        Date.now(),
        owner?.orgId ?? null,
        owner?.userId ?? null,
        ...(keyed ? [keyed.operationId, keyed.request] : []),
        id,
      ],
    ),
  );
}

export async function markOk(id: number): Promise<void> {
  // Settled-ok rows are deleted to keep the queue tight. If a paper
  // trail is needed later, swap to a soft-delete flag.
  await queuedWrite((db) => db.runAsync(`delete from pending_actions where id = ?`, [id]));
}

/**
 * The send failed and may be retried: back to 'failed', which the drain reads
 * again. ONLY a row still 'sending'. The drain marks a row sending before its
 * request and this after it, and in between the row can be taken out of the
 * queue for good: parked by "Sign out and discard" (a stock adjustment already
 * on the wire, discardUnsyncedFor) or rejected by an account eviction
 * (rejectAllPending). Re-arming it here would send, later, work the person
 * discarded or that a disabled account queued.
 *
 * `refused`: the server answered this send with a refusal
 * (drain-failure.ts answeredWithRefusal), so it changed nothing and is
 * recorded as such. Any other failure leaves the send open: it may have been
 * applied (parked-access-words.ts sendHistory).
 */
export async function markFailed(id: number, error: string, refused = false): Promise<void> {
  const answered = refused ? 1 : 0;
  await queuedWrite((db) =>
    db.runAsync(
      `update pending_actions
        set status = 'failed',
            last_error = ?,
            last_attempt_at = ?,
            sends_open = sends_open - ?,
            sends_refused = sends_refused + ?
      where id = ? and status = 'sending'`,
      [error.slice(0, 1000), Date.now(), answered, answered, id],
    ),
  );
}

/**
 * Terminal rejection. Used when the server will NEVER accept this write —
 * today, only when the account was disabled while the row was queued.
 *
 * The row is KEPT, not deleted: it is a local record of work the operator
 * believed they had completed, and both they and support need to be able to see
 * it. It is simply never sent again, because every drain selector reads only
 * 'pending' and 'failed'. That is what stops the write from landing the moment
 * the account is re-enabled — re-enabling must not resurrect a rejected queue.
 *
 * `attempts` is deliberately NOT bumped: the row is not being retried, and
 * leaving the counter alone keeps it a truthful record of how many times this
 * write was actually attempted.
 *
 * No SCHEMA_VERSION bump is involved. 'rejected' is a new VALUE in the existing
 * `status` text column (no CHECK constraint), so nothing migrates. A bump would
 * DROP pending_actions, destroying the very outbox this is protecting; a column,
 * if one were ever needed, would go through db.ts's addColumnIfMissing.
 */
export async function markRejected(id: number, error: string): Promise<void> {
  await queuedWrite((db) => markRejectedWithin(db, id, error));
}

/**
 * The same terminal write, as a plain statement for code ALREADY inside a
 * transaction (outboxReject): calling markRejected there would wait on its own
 * turn in the transaction queue forever.
 */
export async function markRejectedWithin(
  db: Awaited<ReturnType<typeof getDb>>,
  id: number,
  error: string,
): Promise<void> {
  await db.runAsync(
    `update pending_actions
        set status = 'rejected',
            last_error = ?,
            last_attempt_at = ?
      where id = ?`,
    [error.slice(0, 1000), Date.now(), id],
  );
}

/**
 * parked-access-words.ts sendHistory in SQL, choosing a parked row's
 * sentence per row in one statement (rejectAllPending). A row that records
 * its sends (sends_open and sends_refused both set): any send still open, or
 * the in-flight mark ('sending') with none open (an older build's send, after
 * a rollback), is not confirmed; else one refused send or more is refused;
 * else an attempt above zero (an older build sent it after a rollback) is not
 * confirmed; else never sent. A row that does not: any attempt, send time or
 * in-flight mark is not confirmed, else never sent. Parameters from parkedSentenceParams, in this
 * order.
 */
export const PARKED_SENTENCE_SQL = `case
  when sends_open is not null and sends_refused is not null then
    case when sends_open <> 0 or status = 'sending' then ? when sends_refused > 0 then ? when attempts > 0 then ? else ? end
  when attempts > 0 or last_attempt_at is not null or status = 'sending' then ?
  else ?
end`;

/** The parameters of PARKED_SENTENCE_SQL, with `neverSent` for a row never sent. */
export function parkedSentenceParams(neverSent: string): string[] {
  return [
    PARKED_SENT_NOT_CONFIRMED,
    PARKED_SERVER_REFUSED,
    PARKED_SENT_NOT_CONFIRMED,
    neverSent,
    PARKED_SENT_NOT_CONFIRMED,
    neverSent,
  ];
}

/**
 * Reject the DISABLED ACCOUNT'S outbox at once. Called from the account
 * eviction, where the account has been confirmed disabled out of band: nothing
 * it queued will ever be accepted, and the drain will not get another chance to
 * say so per row — eviction cancels the in-flight requests and drops the
 * session first.
 *
 * Only that account's rows, and legacy rows (NULL owner, which would otherwise
 * be adopted by whoever signs in next). Work held for OTHER accounts on a
 * shared phone is theirs, never sent under this one, and is left exactly as it
 * is (owner decision D4: never lost, never removed automatically). Device-wide
 * ONLY when the disabled account cannot be named at all (`evictedUserId`
 * null), where rejecting everything is the one way to be sure its work never
 * replays after a re-enable.
 *
 * Without this, eviction's `wipeForSignOut()` deleted every queued write with
 * no trace, so the operator was never told what became of the work they
 * believed they had saved.
 *
 * Unlike the per-row `outboxReject`, this does NOT clear
 * `cycle_count_lines.local_dirty`: the caller wipes that whole table
 * immediately afterwards, so there is no line left to strand.
 *
 * THE WORDS ARE TRUE PER ROW (docket B170 N7). `error` says the change was
 * not sent; it is stored only on a row that records no send. A row every
 * send of which was answered with a refusal says the server refused it; any
 * other row that went out says it was sent but not confirmed
 * (parked-access-words.ts sendHistory, here as PARKED_SENTENCE_SQL), never
 * "not sent".
 *
 * @returns how many rows were rejected (for logging / the hand-test).
 */
export async function rejectAllPending(
  error: string,
  evictedUserId: string | null,
): Promise<number> {
  const neverSent = error.slice(0, 1000);
  const result = await queuedWrite((db) =>
    evictedUserId
      ? // Legacy rows are stamped with the evicted account as they are parked:
        // the record, and its "account disabled" reason, are that account's,
        // not shown to whoever signs in next.
        db.runAsync(
          `update pending_actions
            set status = 'rejected',
                last_error = ${PARKED_SENTENCE_SQL},
                last_attempt_at = ?,
                user_id = coalesce(user_id, ?)
          where status in ('pending','sending','failed')
            and ${OWNED_BY_USER_SQL}`,
          [...parkedSentenceParams(neverSent), Date.now(), evictedUserId, evictedUserId],
        )
      : db.runAsync(
          `update pending_actions
            set status = 'rejected',
                last_error = ${PARKED_SENTENCE_SQL},
                last_attempt_at = ?
          where status in ('pending','sending','failed')`,
          [...parkedSentenceParams(neverSent), Date.now()],
        ),
  );
  return result.changes;
}

/**
 * How many rejected rows are on this device.
 *
 * Read by the sync badge (so "All synced" can stop being said over the top of
 * work that was never sent) and by the Settings row that opens the list.
 */
export async function countRejected(): Promise<number> {
  const db = await getDb();
  const { userId } = await liveOutboxScope();
  // Only the live account's record (and legacy rows): on a shared phone the
  // next person must not be shown, or badged with, somebody else's work.
  const row = await db.getFirstAsync<{ n: number }>(
    `select count(*) as n from pending_actions where status = 'rejected'
        and ${OWNED_BY_USER_SQL}`,
    [userId],
  );
  return row?.n ?? 0;
}

/**
 * RETENTION. Rejected rows are kept on purpose — they are the only record that
 * the operator's queued work existed at all, and `wipeForSignOut` spares them —
 * but keeping cannot mean keeping forever. On a shared warehouse device an
 * unpruned table carries one user's payloads past every later sign-in and grows
 * for the life of the install.
 *
 * Two bounds, because age alone is not enough: one eviction after a long
 * offline stint can park thousands of rows that all share a timestamp.
 *
 *   1. older than REJECTED_RETENTION_DAYS (measured from the rejection, falling
 *      back to when the work was queued);
 *   2. beyond the newest REJECTED_KEEP_MAX, whatever their age.
 *
 * The "newest" ordering needs tiebreakers. rejectAllPending stamps EVERY row
 * of a single eviction with the identical `last_attempt_at` (they were all
 * rejected in the same UPDATE), so a bulk rejection that parks more than
 * REJECTED_KEEP_MAX rows would otherwise hand SQLite a tie across all of them
 * for the "top N" cut — free to keep any undefined subset, and free to change
 * its answer between runs. created_at (set individually, at enqueue time) and
 * id (monotonic) both break the tie deterministically.
 *
 * Runs at cold launch (app/_layout.tsx). Returns how many rows it removed.
 */
export async function pruneRejected(now: number = Date.now()): Promise<number> {
  return queuedWrite(async (db) => {
    const aged = await db.runAsync(
      `delete from pending_actions
        where status = 'rejected'
          and coalesce(last_attempt_at, created_at) < ?`,
      [rejectedPruneCutoff(now)],
    );
    const excess = await db.runAsync(
      `delete from pending_actions
        where status = 'rejected'
          and id not in (
            select id from pending_actions
             where status = 'rejected'
             order by coalesce(last_attempt_at, created_at) desc, created_at desc, id desc
             limit ?
          )`,
      [REJECTED_KEEP_MAX],
    );
    return aged.changes + excess.changes;
  });
}

/**
 * Drop the rejected record on the user's own say-so — the "Clear this list"
 * action on the Unsent work screen. Deliberately explicit: nothing else in the
 * app deletes these rows, so the operator decides when they have finished with
 * them.
 */
export async function clearRejected(): Promise<number> {
  const { userId } = await liveOutboxScope();
  // The list the person is looking at: their own record, never another's.
  const result = await queuedWrite((db) =>
    db.runAsync(`delete from pending_actions where status = 'rejected' and ${OWNED_BY_USER_SQL}`, [
      userId,
    ]),
  );
  return result.changes;
}

/** Rejected rows, newest first — the local record for the user and support. */
export async function listRejected(limit = 100): Promise<PendingActionRow[]> {
  const db = await getDb();
  const { userId } = await liveOutboxScope();
  const rows = await db.getAllAsync<PendingActionDbRow>(
    `select * from pending_actions where status = 'rejected'
        and ${OWNED_BY_USER_SQL}
      order by created_at desc limit ?`,
    [userId, limit],
  );
  return rows.map(rowFromDb);
}

/**
 * How many rows are HELD for another account: queued on this device by
 * someone else and waiting, untouched, for them to sign in here again. Never
 * sent under the live account (outbox-scope.ts). Settings > Unsent work says
 * so in one line, with no list and no Discard (N70); only this count is read.
 */
export async function countHeld(): Promise<number> {
  const db = await getDb();
  const { userId } = await liveOutboxScope();
  // With no account readable, "another account's" cannot be told from the
  // person's own: count nothing.
  if (!userId) return 0;
  const row = await db.getFirstAsync<{ n: number }>(
    `select count(*) as n from pending_actions
      where (status in ('pending','failed') or ${KEYED_WAITING_SQL})
        and ${HELD_FOR_OTHER_SQL}`,
    [userId],
  );
  return row?.n ?? 0;
}

/**
 * The live account's stock adjustments for ONE item that are queued and not
 * sent yet (adjust-outbox.ts): how many, and their net change. The item screen
 * says so under ON HAND, since the number there cannot include them until the
 * drain has sent them. Legacy rows count as the live account's, as in every
 * other outbox counter.
 */
export async function pendingAdjustFor(itemId: string): Promise<{ count: number; net: number }> {
  const db = await getDb();
  const { userId } = await liveOutboxScope();
  const row = await db.getFirstAsync<{ n: number; net: number | null }>(
    pendingAdjustForItemSql(OWNED_BY_USER_SQL),
    [itemId, userId],
  );
  return { count: row?.n ?? 0, net: Number(row?.net ?? 0) || 0 };
}

/**
 * How many of the live account's rejected rows are stock adjustments that MAY
 * have been applied (adjust-outbox.ts, "Not confirmed"). Counted apart so the
 * Settings row does not call them "never sent".
 */
export async function countUnconfirmedAdjust(): Promise<number> {
  const db = await getDb();
  const { userId } = await liveOutboxScope();
  const row = await db.getFirstAsync<{ n: number }>(countUnconfirmedAdjustSql(OWNED_BY_USER_SQL), [
    UNCONFIRMED_ADJUST_PREFIX,
    UNCONFIRMED_ADJUST_PREFIX,
    userId,
  ]);
  return row?.n ?? 0;
}

/**
 * Put a row the drain had marked 'sending' back in the queue, untouched, when
 * api() found the account changed at the moment of sending
 * (OutboxSessionChangedError). Nothing was sent, so it is not a failure, and
 * the send counted open as it started is taken off again.
 *
 * `attemptCounted`: the drain counted an attempt as it marked the row
 * sending (markSending, the queue's drain; the count engine's
 * outboxMarkSending counts none), and it is taken off too, so a row held
 * back is never read as sent (parked-access-words.ts sendHistory reads
 * counters at 0 and 0 with an attempt as a send by an older build).
 */
export async function markHeld(id: number, attemptCounted = false): Promise<void> {
  const counted = attemptCounted ? 1 : 0;
  await queuedWrite((db) =>
    db.runAsync(
      `update pending_actions
          set status = 'pending',
              sends_open = sends_open - 1,
              attempts = max(attempts - ?, 0)
        where id = ? and status = 'sending'`,
      [counted, id],
    ),
  );
}

/**
 * Hand a row back to the drain. Only ever called from an explicit user action —
 * a rejected row must never be re-armed automatically, least of all by the
 * account being re-enabled.
 */
export async function retry(id: number): Promise<void> {
  await queuedWrite((db) =>
    db.runAsync(
      `update pending_actions set status = 'pending', last_error = null
     where id = ?`,
      [id],
    ),
  );
}

/**
 * SIGN-OUT, keep (owner decision D5): every row this account owns stays on
 * the device, HELD for it, and sends when it signs in here again. Its LEGACY
 * rows (NULL owner, queued by an older binary) were counted as its own in the
 * sign-out prompt, so they are stamped as its own now; left unstamped, the
 * next account to drain would adopt and send them. Rows other accounts own are
 * never touched. Rejected legacy rows are stamped too, so this account's
 * record is not shown to the next person.
 */
export async function adoptLegacyRows(owner: {
  userId: string;
  orgId: string | null;
}): Promise<number> {
  const result = await queuedWrite((db) =>
    db.runAsync(
      `update pending_actions
        set user_id = ?,
            organization_id = coalesce(organization_id, ?)
      where user_id is null`,
      [owner.userId, owner.orgId],
    ),
  );
  return result.changes;
}

/**
 * SIGN-OUT, discard: the person chose "Sign out and discard" after a drain
 * attempt, or deleted their account (its work can never be sent). Removes this
 * account's unsynced rows (and legacy ones), never another account's held work
 * and never a rejected record.
 *
 * EXCEPT a stock adjustment already on the wire ('sending'): the sign-out
 * waits for the drain for only 15 s (sign-out-flow.ts) and api() for 20 s, so
 * the prompt can come up while one is in flight, and the server can still
 * commit it after the row is gone. Its route cannot recognise a replay and it
 * is never re-sent (adjust-outbox.ts), so it is PARKED "Not confirmed", as a
 * row the app died on is at start: the drain's own answer then replaces the
 * record (markRejected), deletes it on success (markOk), or leaves it parked
 * (markFailed and markHeld touch only a row still 'sending').
 *
 * @returns how many rows were deleted.
 */
export async function discardUnsyncedFor(userId: string): Promise<number> {
  return queuedWrite(async (db) => {
    const inFlight = await db.getAllAsync<{ id: number; payload_json: string }>(
      inFlightAdjustForUserSql(OWNED_BY_USER_SQL),
      [userId],
    );
    const now = Date.now();
    for (const row of inFlight) {
      await db.runAsync(PARK_ORPHANED_ADJUST_SQL, [
        discardedInFlightAdjustMessage(safeParse(row.payload_json)),
        now,
        row.id,
      ]);
    }
    const result = await db.runAsync(
      `delete from pending_actions
      where status in ('pending','failed','sending')
        and ${OWNED_BY_USER_SQL}`,
      [userId],
    );
    return result.changes;
  });
}

function rowFromDb(r: PendingActionDbRow): PendingActionRow {
  const payload = safeParse(r.payload_json);
  return {
    id: r.id,
    kind: r.kind as PendingActionKind,
    idempotencyKey: r.idempotency_key,
    payload,
    createdAt: r.created_at,
    attempts: r.attempts,
    lastAttemptAt: r.last_attempt_at,
    // A row parked on the authenticator answer reads a plain sentence
    // (parked-set-up-words.ts); every other row its stored message.
    lastError: shownLastError({ status: r.status, kind: r.kind, payload, lastError: r.last_error }),
    status: r.status as PendingActionRow['status'],
    organizationId: r.organization_id ?? null,
    userId: r.user_id ?? null,
    sendsOpen: r.sends_open ?? null,
    sendsRefused: r.sends_refused ?? null,
  };
}

function safeParse(s: string): Record<string, unknown> {
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    return {};
  }
}
