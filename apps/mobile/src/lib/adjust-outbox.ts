import {
  isAdjustAccessUnreadable,
  isRefusedBeforeAnyWrite,
  OPEN_PURCHASE_ORDER_WARNING_MAX,
} from '@stockpilot/core';

import { classifyDrainFailure, keptForSetUpCheck } from './drain-failure';
import { UNCONFIRMED_SETTLE_MS } from './unconfirmed-stock';

import type { SetUpAnswer } from './set-up-inputs';
import type { AdjustStockBody } from './stock-api';

/**
 * THE OFFLINE STOCK ADJUSTMENT — outbox kind `adjust_stock`.
 *
 * A -5/-1/+1/+5 or "Adjust with reason" tapped on the item screen with NO
 * connection is saved as one pending_actions row (queue.ts enqueue, which
 * stamps it with the workspace and account it was queued under, S4). The
 * drain (sync.ts) replays it to POST /api/v1/items/<id>/adjust, the route the
 * online tap uses, with the SAME body: the stock:adjust permission and the
 * MFA gate, the warehouse write scope, the archived-item refusal, the audit
 * row, the rack/Unplaced resolution for an add and draw mode 'any' for a
 * removal all apply exactly as they do online.
 *
 * ═══ AT MOST ONCE ═══
 *
 * The route takes no idempotency key. distribute_bundle can be replayed
 * blindly because its server recognises a replay (0347); this route cannot,
 * so a request whose ANSWER was lost after the server committed would move the
 * stock again if it were re-sent. Every outcome is therefore decided on what
 * the phone can prove about the attempt, never retried on hope:
 *
 *   • ok (2xx): written; the row is deleted.
 *   • REJECTED: the server evaluated it and refused (400, 409, 422, a 403
 *     judged not about the authenticator, a 404 carrying our JSON code, a 401 on
 *     a disabled account — the rule
 *     drain-failure.ts applies to every kind), or the row is malformed.
 *     Nothing was written. Parked in Settings > Unsent work with the item
 *     and the server's reason.
 *   • FAILED (retried next tick): provably not written. The request never
 *     left the phone (api() never handed it to fetch: no session, a session
 *     read that failed), or it was answered BEFORE the route could write: a
 *     401 on a live account (withApiContext refuses first), a 429 (the rate
 *     limit runs first, and an edge 429 never reaches the route) or a
 *     framework 404 with no JSON code (no such route on that server).
 *   • HELD FOR SET-UP (retried, see below): a 403 that is not final yet
 *     (drain-failure.ts: the authenticator answer, or any 403 before a check
 *     of the workspace's authenticator policy). The route refuses at its
 *     permission check, before it writes, so the row stays queued and this
 *     scope's later adjustments wait, as for REFUSED BEFORE ANY WRITE.
 *   • REFUSED BEFORE ANY WRITE (retried next pass, see below): the 503 the
 *     server marks as such because it could not check the caller's access
 *     (docket S26), recognised only by core's isRefusedBeforeAnyWrite, and the
 *     adjust service's own 409 for a failed read of the caller's warehouse
 *     access, recognised only by core's isAdjustAccessUnreadable (B96). Not
 *     written, so the row stays queued, as FAILED does.
 *   • UNCONFIRMED: handed to fetch, and then no answer that proves either
 *     way — a network error, api()'s timeout, any other 5xx (the route can
 *     answer 500 after the commit), anything else. It MAY have been saved. It
 *     is parked, never re-sent, with a message that says so and names the
 *     item, so the operator checks the on-hand before entering it again. A row
 *     found still 'sending' at app start (the app died mid-send) is parked
 *     the same way (db.ts initDb), where every other kind is re-queued.
 *
 * The cost is a human check on a lost answer, which is rare: the drain only
 * sends once the phone reports a connection. The alternative costs a silent
 * double count. Server-side dedupe (a key the RPC records with the movement)
 * would let this kind retry like the others; it needs a migration.
 *
 * EXCEPTION (F11-5, adjust-operation.ts): the route now takes an operation id
 * and applies a keyed request once. A row that is sent with its own key as that
 * id, because the server said in a snapshot answer that it honours ids, is not
 * parked on a lost answer: it stays queued, the status route is asked, and it
 * is sent again with the SAME id. Every row that is not keyed (an older build's
 * row, or any row while the server does not announce ids) follows the rules
 * above unchanged.
 *
 * ═══ ONE LOST ANSWER, NOT SIX ═══
 *
 * A lost answer is usually a lost CONNECTION, and every row sent after it on
 * the same dead link fails the same way after its own hand-off, so each one
 * would be parked "Not confirmed" although none reached the server. So a
 * queued adjustment is only handed off while the server has just answered
 * this phone (adjustSendGate below): the snapshot pull that opens every sync
 * pass is the probe, and a lost answer closes the gate until the next pull
 * gets an answer. The drain also re-reads the phone's network state before
 * each adjustment (sync.ts).
 *
 * ═══ REFUSED BEFORE ANY WRITE: THE ROW WAITS, AND SO DO ITS OWN LATER ONES ═══
 *
 * When the server cannot read the caller's account status or permission
 * overrides, it refuses the request before doing anything, and marks the
 * refusal (core isRefusedBeforeAnyWrite). Such a row stays queued (failed,
 * with the server's sentence as its last error), nothing is labelled "Not
 * confirmed", and the send gate stays open: the server did answer. For the
 * rest of that pass the drain hands off no later adjustment of the same
 * organization and account (sync.ts drainQueue), so they still land in the
 * order they were made: rows are read oldest first, and the refused one goes
 * first again on the next pass. Other organizations' adjustments, and every
 * other kind, go as before: the refusal is about one context (an owner, for
 * instance, is served while a member of staff is not). There is no backoff:
 * a held scope costs one request per pass, and the next pass after the fault
 * clears sends everything.
 *
 * FREE OF NATIVE MODULES on purpose: sync.ts, db.ts and queue.ts need
 * expo-sqlite, and the decisions worth pinning live here so vitest can execute
 * them. Pure functions, except the one send gate at the bottom (module state).
 */

export const ADJUST_STOCK_KIND = 'adjust_stock';

/** The row, as the drain reads it back. */
export interface QueuedAdjust {
  itemId: string;
  /** Exactly what POST /api/v1/items/<id>/adjust receives. */
  body: AdjustStockBody;
  /** What the item was called when queued: for the operator's record only,
   *  never sent. Null on a row that did not carry one. */
  itemLabel: string | null;
}

/** A row the drain can never send (no item, a zero or non-numeric change). */
export class QueuedAdjustInvalidError extends Error {
  constructor(detail: string) {
    super(`This queued stock adjustment is incomplete (${detail}) and cannot be sent.`);
    this.name = 'QueuedAdjustInvalidError';
  }
}

/**
 * The note the movement carries, so the item history says the change was
 * made offline and WHEN: the movement's own timestamp is the moment the phone
 * reconnected and sent it, which can be hours later.
 */
export function offlineAdjustNote(queuedAt: number): string {
  return `Queued offline on the phone at ${new Date(queuedAt).toISOString()} (phone clock).`;
}

/** The payload stored on the outbox row. */
export function queuedAdjustPayload(input: {
  itemId: string;
  body: AdjustStockBody;
  itemLabel?: string | null;
  queuedAt: number;
}): Record<string, unknown> {
  const label = (input.itemLabel ?? '').trim();
  return {
    itemId: input.itemId,
    quantityChange: input.body.quantityChange,
    ...(input.body.movementType ? { movementType: input.body.movementType } : {}),
    ...(input.body.reason ? { reason: input.body.reason } : {}),
    // The chosen reason (2026-12): the drain sends it, so the server checks it
    // and applies the open purchase order warning when the row is sent. A row
    // queued by an older build has none and is sent as it always was.
    ...(input.body.reasonCode ? { reasonCode: input.body.reasonCode } : {}),
    ...(input.body.reasonText ? { reasonText: input.body.reasonText } : {}),
    // "Add by hand anyway" made while offline: the orders the person was
    // shown. When the row is sent, an order not among them gets the warning
    // again, so the row is parked in Unsent work with that sentence.
    ...(input.body.acknowledgedPurchaseOrderIds?.length
      ? { acknowledgedPurchaseOrderIds: [...input.body.acknowledgedPurchaseOrderIds] }
      : {}),
    notes: offlineAdjustNote(input.queuedAt),
    ...(label ? { itemLabel: label.slice(0, 200) } : {}),
  };
}

const MOVEMENT_TYPES = new Set(['add', 'remove', 'adjust']);

/**
 * The acknowledged orders read back from a stored row: a list of ids no
 * longer than one warning names, or nothing. Anything else is dropped, which
 * can only mean "not acknowledged" (the server warns again), never more.
 */
function readAcknowledgedIds(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > OPEN_PURCHASE_ORDER_WARNING_MAX) {
    return undefined;
  }
  return raw.every((id) => typeof id === 'string') ? (raw as string[]) : undefined;
}

/** Reads a stored payload back. Throws QueuedAdjustInvalidError when it is unusable. */
export function parseQueuedAdjust(payload: Record<string, unknown>): QueuedAdjust {
  const itemId = typeof payload.itemId === 'string' ? payload.itemId.trim() : '';
  if (!itemId) throw new QueuedAdjustInvalidError('no item');
  const q = payload.quantityChange;
  if (typeof q !== 'number' || !Number.isFinite(q) || q === 0) {
    throw new QueuedAdjustInvalidError('no quantity');
  }
  const movementType =
    typeof payload.movementType === 'string' && MOVEMENT_TYPES.has(payload.movementType)
      ? (payload.movementType as AdjustStockBody['movementType'])
      : undefined;
  const reason = typeof payload.reason === 'string' ? payload.reason : undefined;
  const notes = typeof payload.notes === 'string' ? payload.notes : undefined;
  const reasonCode = typeof payload.reasonCode === 'string' ? payload.reasonCode : undefined;
  const reasonText = typeof payload.reasonText === 'string' ? payload.reasonText : undefined;
  const acknowledgedPurchaseOrderIds = readAcknowledgedIds(payload.acknowledgedPurchaseOrderIds);
  return {
    itemId,
    body: {
      quantityChange: q,
      ...(movementType ? { movementType } : {}),
      ...(reason !== undefined ? { reason } : {}),
      ...(notes !== undefined ? { notes } : {}),
      ...(reasonCode !== undefined ? { reasonCode } : {}),
      ...(reasonText !== undefined ? { reasonText } : {}),
      ...(acknowledgedPurchaseOrderIds ? { acknowledgedPurchaseOrderIds } : {}),
    },
    itemLabel: typeof payload.itemLabel === 'string' && payload.itemLabel ? payload.itemLabel : null,
  };
}

export type AdjustDrainVerdict =
  | 'rejected'
  | 'failed'
  | 'held-for-set-up'
  | 'refused-before-write'
  | 'unconfirmed';

/**
 * What one failed send of an `adjust_stock` row means. See the header for
 * each class. `handedOff` is whether api() handed the request to fetch
 * (its onSend hook): before that moment nothing can have reached the server.
 */
export function adjustDrainVerdict(
  err: unknown,
  opts: { accountDisabled: boolean; handedOff: boolean; setUp: SetUpAnswer },
): AdjustDrainVerdict {
  if (err instanceof QueuedAdjustInvalidError) return 'rejected';
  if (!opts.handedOff) return 'failed';
  // Whatever the account's state: a disabled account's rows are rejected in
  // bulk by the eviction, and this answer proves only that nothing was written.
  if (isRefusedBeforeAnyWrite(err)) return 'refused-before-write';
  // The adjust service's own "your access could not be read" answer, thrown
  // before the adjust_stock RPC (core isAdjustAccessUnreadable has the why). It
  // is read this way for this route only, and before the 409 below is judged
  // final.
  if (isAdjustAccessUnreadable(err)) return 'refused-before-write';
  if (
    classifyDrainFailure(err, { accountDisabled: opts.accountDisabled, setUp: opts.setUp }) ===
    'rejected'
  ) {
    return 'rejected';
  }
  // A 403 that was not final: refused at the permission check, before any
  // write, and kept for the authenticator check (drain-failure.ts).
  if (keptForSetUpCheck(err)) return 'held-for-set-up';
  const e = err as { status?: unknown } | null | undefined;
  const status = typeof e?.status === 'number' ? e.status : null;
  // Answered before the route could write (a 404 WITH our code was a verdict
  // about the item, and was rejected above).
  if (status === 401 || status === 429 || status === 404) return 'failed';
  return 'unconfirmed';
}

/**
 * ═══ THE RETRY CAP (N28, N56) ═══
 *
 * A row refused before any write by the server ('refused-before-write': its
 * own mark, or the adjust service's access-unreadable answer) is retried each
 * pass. After ADJUST_RETRY_CAP such answers IN A ROW it is parked instead,
 * with gaveUpQueuedAdjustMessage, so a fault that never clears cannot hold the
 * row (and its scope) forever. Only those answers count: the count is the
 * phone's own, per row, kept in memory for the run of the app (a restart
 * starts it again, which can only retry more), so a row that waited a long
 * time for the authenticator set-up, or was carried over with a high count of
 * sends, is never parked on its first later refusal. A row waiting for the
 * authenticator set-up ('held-for-set-up') is never counted.
 *
 * A 429 (the rate limit, or an edge block of this phone's network, which has
 * lasted hours) is not counted either: counting it parked every queued
 * adjustment together after about 50 minutes. A row answered 429 is instead
 * sent again only after a backoff (keptRowDue: 2^sends seconds, at most five
 * minutes) and holds its scope's later adjustments meanwhile, so they keep
 * order. It is never parked for it: nothing was written, and the next answer
 * that is not a 429 decides.
 */
export const ADJUST_RETRY_CAP = 50;

const refusedBeforeWrite = new Map<string, number>();
const rateLimited = new Set<string>();

/** One more refused-before-write answer for this row; the count so far. */
export function noteRefusedBeforeWrite(rowKey: string): number {
  const n = (refusedBeforeWrite.get(rowKey) ?? 0) + 1;
  refusedBeforeWrite.set(rowKey, n);
  return n;
}

/** Whether `refusals` such answers in a row have reached the cap. */
export function adjustRetriesExhausted(refusals: number): boolean {
  return Number.isFinite(refusals) && refusals >= ADJUST_RETRY_CAP;
}

/** The row's last send was answered 429: it waits out a backoff. */
export function noteAdjustRateLimited(rowKey: string): void {
  rateLimited.add(rowKey);
}

export function adjustRateLimitedNoted(rowKey: string): boolean {
  return rateLimited.has(rowKey);
}

/** Whether a caught error is the 429 answer. */
export function isRateLimitedAnswer(err: unknown): boolean {
  return (err as { status?: unknown } | null | undefined)?.status === 429;
}

/** The row was answered something other than a 429: its backoff ends. */
export function dropAdjustRateLimited(rowKey: string): void {
  rateLimited.delete(rowKey);
}

/** Any other outcome (sent, parked, a different answer): the row's marks go. */
export function forgetAdjustRetryMarks(rowKey: string): void {
  refusedBeforeWrite.delete(rowKey);
  rateLimited.delete(rowKey);
}

/** Tests only. */
export function resetAdjustRetryMarksForTests(): void {
  refusedBeforeWrite.clear();
  rateLimited.clear();
}

/** last_error for a row the phone stopped retrying: nothing was written. */
export function gaveUpQueuedAdjustMessage(payload: Record<string, unknown>): string {
  return (
    `${describeQueuedAdjust(payload)}: It could not be sent after ${ADJUST_RETRY_CAP} tries. ` +
    'Nothing was changed. Adjust again if the change is still needed.'
  );
}

/** "+1 to Polo S (POLO-S)", from a stored payload; never throws. */
export function describeQueuedAdjust(payload: Record<string, unknown>): string {
  const q = typeof payload.quantityChange === 'number' ? payload.quantityChange : NaN;
  const change = Number.isFinite(q) ? (q > 0 ? `+${q}` : `−${Math.abs(q)}`) : 'A change';
  const label =
    typeof payload.itemLabel === 'string' && payload.itemLabel.trim()
      ? payload.itemLabel.trim()
      : 'an item';
  return `${change} to ${label}`;
}

/**
 * Every unconfirmed row's last_error starts with this. Settings > Unsent work
 * lists those rows apart ("Not confirmed"), because unlike the rest of that
 * list they may have been applied.
 */
export const UNCONFIRMED_ADJUST_PREFIX = 'Not confirmed: ';

const SETTLE_SECONDS = Math.round(UNCONFIRMED_SETTLE_MS / 1000);

/**
 * The server keeps running after the phone stops waiting (the route's 30 s
 * maxDuration plus the database's own bound; unconfirmed-stock.ts), so a
 * check made the moment the row is parked can miss a write that is still
 * committing, and re-entering it then counts the stock twice.
 */
const CHECK_BEFORE_REENTERING =
  'It was not sent again, so it cannot be applied twice. If it was saved, it shows within ' +
  `${SETTLE_SECONDS} seconds of being sent. After that, check the item’s on-hand quantity ` +
  'and history, and adjust again only if the change is missing.';

/** last_error for a send whose answer never came back. */
export function unconfirmedQueuedAdjustMessage(payload: Record<string, unknown>): string {
  return (
    `${UNCONFIRMED_ADJUST_PREFIX}${describeQueuedAdjust(payload)} was sent, but no answer came ` +
    `back, so it may or may not have been saved. ${CHECK_BEFORE_REENTERING}`
  );
}

/** last_error for a row the app closed on while it was being sent. */
export function orphanedQueuedAdjustMessage(payload: Record<string, unknown>): string {
  return (
    `${UNCONFIRMED_ADJUST_PREFIX}${describeQueuedAdjust(payload)} was being sent when the app ` +
    `closed, so it may or may not have been saved. ${CHECK_BEFORE_REENTERING}`
  );
}

/**
 * last_error for a row that was being sent when the person chose "Sign out
 * and discard" (queue.ts discardUnsyncedFor). A request already handed to
 * fetch cannot be called back: the server may still commit it. Deleting the
 * row there left no record of a write that may land, so it is parked instead.
 */
export function discardedInFlightAdjustMessage(payload: Record<string, unknown>): string {
  return (
    `${UNCONFIRMED_ADJUST_PREFIX}${describeQueuedAdjust(payload)} was already being sent when ` +
    `unsent changes were discarded at sign-out, so it may or may not have been saved. ` +
    CHECK_BEFORE_REENTERING
  );
}

/**
 * The refusal reason to record, from the error the drain caught. api() falls
 * back to the body's `error` CODE when there is no `message`, and the route
 * answers a 401 with a bare { error: 'unauthenticated' }; a 401 is only a
 * refusal for this kind on an account the phone knows is disabled
 * (adjustDrainVerdict), so it is said in words, as item-adjust.ts does online.
 */
export function queuedAdjustRefusalReason(err: unknown, message: string): string {
  const e = err as { status?: unknown } | null | undefined;
  if (e?.status === 401) return 'This account was disabled when it was sent';
  return message;
}

/** last_error for a refusal: which change, and the server's sentence. */
export function refusedQueuedAdjustMessage(
  payload: Record<string, unknown>,
  serverMessage: string,
): string {
  const m = serverMessage.trim() || 'The server refused it.';
  const sentence = /[.!?]$/.test(m) ? m : `${m}.`;
  return `${describeQueuedAdjust(payload)}: ${sentence} Nothing was changed.`;
}

/** Whether a rejected outbox row is an adjustment that MAY have been applied. */
export function isUnconfirmedAdjustRow(row: { kind: string; lastError: string | null }): boolean {
  return (
    row.kind === ADJUST_STOCK_KIND &&
    typeof row.lastError === 'string' &&
    row.lastError.startsWith(UNCONFIRMED_ADJUST_PREFIX)
  );
}

/*
 * ── SQL ─────────────────────────────────────────────────────────────────────
 * Exported so adjust-outbox.sqlite.test.ts runs them against the real schema.
 */

/**
 * A keyed adjustment (adjust-operation.ts) left 'sending': its outcome is
 * unknown, and it waits to be asked about and sent again with the same id.
 * Read by the drain and the waiting count (queue.ts), and not parked or reset
 * at app start (db.ts). As pending_actions' columns.
 */
export const KEYED_WAITING_SQL = `(status = 'sending' and kind = 'adjust_stock'
        and json_extract(payload_json, '$.operationId') is not null)`;

/**
 * App start: this kind's rows orphaned mid-send (db.ts initDb parks them).
 * Not a keyed one (KEYED_WAITING_SQL): that is kept and asked about.
 */
export const ORPHANED_ADJUST_SELECT_SQL = `
  select id, payload_json from pending_actions
   where status = 'sending' and kind = 'adjust_stock'
     and json_extract(payload_json, '$.operationId') is null`;

/** Params: (last_error, now, id). */
export const PARK_ORPHANED_ADJUST_SQL = `
  update pending_actions
     set status = 'rejected', last_error = ?, last_attempt_at = ?
   where id = ? and status = 'sending'`;

/**
 * "Sign out and discard": the account's adjustments in flight right now
 * (queue.ts discardUnsyncedFor parks them with PARK_ORPHANED_ADJUST_SQL
 * instead of deleting them). Params: (user id). `owned` as below.
 */
export function inFlightAdjustForUserSql(owned: string): string {
  return `
  select id, payload_json from pending_actions
   where status = 'sending' and kind = 'adjust_stock'
     and ${owned}`;
}

/**
 * The live account's unsent adjustments for ONE item (legacy rows included,
 * as every outbox counter does). Params: (itemId, live user id or null).
 * `owned` is outbox-scope.ts OWNED_BY_USER_SQL, passed in to keep this module
 * free of that file's imports.
 */
export function pendingAdjustForItemSql(owned: string): string {
  return `
  select count(*) as n,
         coalesce(sum(cast(json_extract(payload_json, '$.quantityChange') as real)), 0) as net
    from pending_actions
   where kind = 'adjust_stock'
     and status in ('pending','failed','sending')
     and json_extract(payload_json, '$.itemId') = ?
     and ${owned}`;
}

/** Rejected rows that are unconfirmed adjustments. Params: (prefix, prefix, live user id). */
export function countUnconfirmedAdjustSql(owned: string): string {
  return `
  select count(*) as n from pending_actions
   where status = 'rejected'
     and kind = 'adjust_stock'
     and substr(last_error, 1, length(?)) = ?
     and ${owned}`;
}

/** "+3" / "−2" for the item screen's queued note. */
export function formatQueuedNet(net: number): string {
  if (!Number.isFinite(net) || net === 0) return '0';
  return net > 0 ? `+${net}` : `−${Math.abs(net)}`;
}

/**
 * What is queued for one item, for the ON HAND note and the Adjust sheet:
 * "+1" for one change, "2 changes, net 0" for more. Two or more can net to 0
 * ("+1" then "-1"), and a bare "0" reads as nothing queued.
 */
export function describeQueuedChanges(q: { count: number; net: number }): string {
  return q.count > 1 ? `${q.count} changes, net ${formatQueuedNet(q.net)}` : formatQueuedNet(q.net);
}

/*
 * ── THE SEND GATE ──────────────────────────────────────────────────────────
 */

/**
 * Whether a queued adjustment may be handed off now. See "ONE LOST ANSWER,
 * NOT SIX" in the header.
 *
 * Open only while the LAST thing the phone learned about the link is that the
 * server answered it: the snapshot pull at the start of each sync pass
 * reports every answer (any HTTP status; the round trip worked) and every
 * failure with no answer (sync.ts pullSnapshot). A lost adjustment answer
 * closes it for the rest of that pass and for every later pass whose pull
 * gets no answer. Closed at app start, until the first pull answers.
 *
 * Only this kind waits on it: every other kind carries an idempotency key and
 * is retried safely.
 */
export interface AdjustSendGate {
  /** The server answered a request (any HTTP status). */
  serverAnswered(): void;
  /** A request got no answer: a network error or a timeout. */
  noAnswer(): void;
  canSend(): boolean;
  /** Tests only: back to the app-start state (closed). */
  resetForTests(): void;
}

export function createAdjustSendGate(): AdjustSendGate {
  let answered = false;
  return {
    serverAnswered: () => {
      answered = true;
    },
    noAnswer: () => {
      answered = false;
    },
    canSend: () => answered,
    resetForTests: () => {
      answered = false;
    },
  };
}

/** The app's one gate: module state, as long as the JS runtime lives. */
export const adjustSendGate = createAdjustSendGate();

/** Whether a caught error carries an HTTP answer (api()'s ApiError status). */
export function wasAnswered(err: unknown): boolean {
  const e = err as { status?: unknown } | null | undefined;
  return typeof e?.status === 'number';
}
