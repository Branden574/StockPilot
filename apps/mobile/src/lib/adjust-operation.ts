import { isUuid } from '@stockpilot/core';

import {
  adjustDrainVerdict,
  describeQueuedAdjust,
  parseQueuedAdjust,
  QueuedAdjustInvalidError,
  UNCONFIRMED_ADJUST_PREFIX,
  type AdjustDrainVerdict,
} from './adjust-outbox';

import type { SetUpAnswer } from './set-up-inputs';
import type { AdjustStockBody } from './stock-api';

/**
 * F11-5 (V1): THE OFFLINE STOCK ADJUSTMENT, SENT WITH AN OPERATION ID.
 *
 * The server half is live (apps/web items/[id]/adjust and
 * stock-operations/quick-adjust/[operationId]; contract in
 * stockpilot-work docket-2026-10-24/f11/opids/PHONE-CONTRACT.md). A request
 * that carries an `operationId` is applied once: a repeat of it answers
 * `replayed: true`, and the status route says whether an id was applied. So a
 * queued adjustment whose answer was lost no longer has to be parked "Not
 * confirmed" (adjust-outbox.ts): it asks the status route, then sends again
 * with the SAME id.
 *
 * Everything here is pure (no native modules) so vitest executes it; sync.ts
 * drainQueue calls it. V1 is the queued (offline) row only. The online tap
 * (item-adjust.ts) is unchanged.
 *
 * ═══ THE ID ═══
 * The row's own idempotency_key (queue.ts): a uuid written in the same insert
 * as the payload, so it exists before any send. It goes to the server only
 * when the server said, in a snapshot answer of THIS run, that it accepts ids
 * (acceptsAdjustOperationIds). Otherwise the request is today's, byte for byte.
 *
 * ═══ WHO MAY BE KEYED ═══
 * Only a row that has never been handed off without proof it was refused:
 * sends_open = 0 and not 'sending'. A row an older build may already have sent
 * stays under today's at-most-once rules (an id would make its next send a
 * first request on the server's books and could move the stock twice).
 * Only the by-hand path (a reason code) takes an id: the server refuses one
 * without it.
 *
 * ═══ THE MARK ═══
 * payload.operationId (and payload.operationRequest, the request as it was
 * when the id was assigned) are written in the statement that marks the row
 * 'sending' (queue.ts markSending), so the id and the hand-off are one write.
 * The request a row stands for never changes after that (nothing updates an
 * adjust payload); if it ever did, the row is parked, never sent under the
 * same id (operationRequest).
 *
 * ═══ UNKNOWN OUTCOME ═══
 * A keyed send with no answer that proves either way keeps the row 'sending'
 * (not 'failed'): an older bundle after a rollback parks a 'sending' adjust
 * row "Not confirmed" at start and never sends it unkeyed. This build reads
 * such a row as waiting (queue.ts listPending). Before it is sent again the
 * status route is asked: applied -> the row is deleted; none -> sent again
 * with the same id; no answer -> kept, with a backoff, up to
 * ADJUST_LOST_ANSWER_CAP in a row, then parked "Not confirmed".
 */

/** Lost answers in a row (a send, or a status read, with no answer) before the row is parked. */
export const ADJUST_LOST_ANSWER_CAP = 12;

/**
 * The server keeps a stock operation record 400 days (RULING R1). A keyed row
 * that may already have been sent and was queued more than this long ago, by
 * the phone's own clock, is parked instead of sent again: its id may be gone.
 */
export const OPERATION_RECORD_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;

const KEPT_MAX_BACKOFF_MS = 5 * 60 * 1000;

// ── What the server accepts, learned from its snapshot answer ───────────────

let serverAccepts: boolean | null = null;

/**
 * Called with every snapshot answer (first page and later pages). `true` only
 * when the answer says `acceptsAdjustOperationIds: true`; an answer without it
 * is a server that does not (read as a plain cast: a missing field is false).
 * Never called for a pull that got no answer, which leaves the last value.
 */
export function noteSnapshotForAdjustIds(snapshot: unknown): void {
  const v = (snapshot as { acceptsAdjustOperationIds?: unknown } | null | undefined)
    ?.acceptsAdjustOperationIds;
  serverAccepts = v === true;
}

/** true / false as the last snapshot answer of this run said; null before any. */
export function serverAcceptsAdjustIds(): boolean | null {
  return serverAccepts;
}

/** A keyed send was answered 2xx without the id echoed: this server does not honour ids. */
export function noteServerIgnoredAdjustId(): void {
  serverAccepts = false;
}

// ── The request, fingerprinted ──────────────────────────────────────────────

/**
 * The request a row stands for, as text. Stored with the id; compared before
 * every keyed send. The same id with another request would be a 409 on the
 * server and nothing is written, but the phone never gets that far.
 */
export function requestFingerprint(itemId: string, body: AdjustStockBody): string {
  return JSON.stringify([
    itemId,
    body.quantityChange,
    body.movementType ?? null,
    body.reason ?? null,
    body.reasonCode ?? null,
    body.reasonText ?? null,
    body.notes ?? null,
    body.acknowledgedPurchaseOrderIds ? [...body.acknowledgedPurchaseOrderIds] : null,
  ]);
}

// ── The plan for one send ───────────────────────────────────────────────────

export interface AdjustSendRow {
  /** 'sending' on a row whose outcome is unknown (see the header). */
  status?: string | null;
  createdAt: number;
  idempotencyKey: string;
  sendsOpen?: number | null;
  payload: Record<string, unknown>;
}

export type ParkWhy = 'not-honoured' | 'too-old' | 'changed';

export type AdjustSendPlan =
  /** Today's request and today's rules. `strip`: the row carries an id the send must not use. */
  | { kind: 'unkeyed'; strip: boolean }
  /** Send with the id. `first`: the id is assigned now (written with the hand-off). */
  | { kind: 'keyed'; operationId: string; first: boolean; request: string }
  /** Outcome unknown: ask the status route, then act on the answer. */
  | { kind: 'status-first'; operationId: string }
  /** Never sent (again): parked "Not confirmed". */
  | { kind: 'park'; why: ParkWhy }
  /** Not known yet whether this server honours ids: left exactly as it is for a later pass. */
  | { kind: 'wait' };

function storedId(payload: Record<string, unknown>): string | null {
  const v = payload.operationId;
  return typeof v === 'string' && isUuid(v) ? v : null;
}

/**
 * THE decision: how an `adjust_stock` row is sent now. See the header.
 * `accepts` is serverAcceptsAdjustIds().
 */
export function planAdjustSend(
  row: AdjustSendRow,
  ctx: { accepts: boolean | null; now: number },
): AdjustSendPlan {
  let itemId: string;
  let body: AdjustStockBody;
  try {
    ({ itemId, body } = parseQueuedAdjust(row.payload));
  } catch (e) {
    // An unusable row is rejected by the send itself, before any hand-off.
    if (e instanceof QueuedAdjustInvalidError) return { kind: 'unkeyed', strip: false };
    throw e;
  }

  const carried = row.payload.operationId;
  if (carried !== undefined) {
    const id = storedId(row.payload);
    // An id that is not a uuid, or a request that is not the one the id was
    // assigned to: never sent under it, never sent without it.
    if (id === null || row.payload.operationRequest !== requestFingerprint(itemId, body)) {
      return { kind: 'park', why: 'changed' };
    }
    if (row.status === 'sending') {
      // May have been applied. A server that does not announce ids cannot be
      // asked, and sending again without the id could apply it twice.
      if (ctx.accepts === false) return { kind: 'park', why: 'not-honoured' };
      if (ctx.accepts === null) return { kind: 'wait' };
      if (ctx.now - row.createdAt > OPERATION_RECORD_MAX_AGE_MS) return { kind: 'park', why: 'too-old' };
      return { kind: 'status-first', operationId: id };
    }
    // Provably not written so far (refused before any write, not handed off).
    if (ctx.accepts === true) {
      return { kind: 'keyed', operationId: id, first: false, request: row.payload.operationRequest as string };
    }
    // Not known yet this run: the row waits for a snapshot answer.
    if (ctx.accepts === null) return { kind: 'wait' };
    // The server no longer announces ids: today's rules, and the id goes.
    return { kind: 'unkeyed', strip: true };
  }

  const keyable =
    ctx.accepts === true &&
    typeof body.reasonCode === 'string' &&
    body.reasonCode !== '' &&
    isUuid(row.idempotencyKey) &&
    row.sendsOpen === 0 &&
    row.status !== 'sending';
  if (!keyable) return { kind: 'unkeyed', strip: false };
  return {
    kind: 'keyed',
    operationId: row.idempotencyKey,
    first: true,
    request: requestFingerprint(itemId, body),
  };
}

// ── The answers ─────────────────────────────────────────────────────────────

export type KeyedAdjustVerdict = AdjustDrainVerdict | 'conflict' | 'unknown';

function reasonOf(err: unknown): string | null {
  const e = err as { code?: unknown; details?: unknown } | null | undefined;
  const d = e?.details as { reason?: unknown } | null | undefined;
  if (typeof d?.reason === 'string') return d.reason;
  return typeof e?.code === 'string' ? e.code : null;
}

/**
 * What one failed KEYED send means (adjustDrainVerdict for the rest):
 *  - 409 idempotency_conflict: the id belongs to another request. Nothing written.
 *  - 503 busy: the id's lock was busy, nothing written: sent again next pass (same as refused-before-write).
 *  - what an unkeyed send parks as 'unconfirmed' is 'unknown' here: kept, asked about, sent again.
 */
export function keyedAdjustVerdict(
  err: unknown,
  opts: { accountDisabled: boolean; handedOff: boolean; setUp: SetUpAnswer },
): KeyedAdjustVerdict {
  if (!(err instanceof QueuedAdjustInvalidError) && opts.handedOff) {
    const status = (err as { status?: unknown } | null | undefined)?.status;
    const reason = reasonOf(err);
    if (status === 409 && reason === 'idempotency_conflict') return 'conflict';
    if (status === 503 && reason === 'busy') return 'refused-before-write';
  }
  const v = adjustDrainVerdict(err, opts);
  return v === 'unconfirmed' ? 'unknown' : v;
}

/** The verdict of a failed send: the keyed rules for a keyed send, today's for the rest. */
export function adjustVerdictFor(
  keyed: boolean,
  err: unknown,
  opts: { accountDisabled: boolean; handedOff: boolean; setUp: SetUpAnswer },
): KeyedAdjustVerdict {
  return keyed ? keyedAdjustVerdict(err, opts) : adjustDrainVerdict(err, opts);
}

export type PostAnswer = 'applied' | 'replayed' | 'not-honoured';

/** The 2xx answer of a keyed send. No echo of the id means the server did not honour it. */
export function readPostAnswer(res: unknown, operationId: string): PostAnswer {
  const r = res as { operationId?: unknown; replayed?: unknown } | null | undefined;
  if (r?.operationId !== operationId) return 'not-honoured';
  return r.replayed === true ? 'replayed' : 'applied';
}

export type StatusAnswer = 'applied' | 'none' | 'unavailable' | 'unavailable-rate-limited';

/** The status route's 200 answer for the organization the call was sent under. */
export function readStatusAnswer(res: unknown, organizationId: string): StatusAnswer {
  const r = res as { organizationId?: unknown; outcome?: unknown } | null | undefined;
  if (r?.organizationId !== organizationId) return 'unavailable';
  if (r.outcome === 'applied') return 'applied';
  if (r.outcome === 'none') return 'none';
  return 'unavailable';
}

/** A status read that threw: unknown, whatever the reason. A 429 is not counted. */
export function readStatusFailure(err: unknown): StatusAnswer {
  return (err as { status?: unknown } | null | undefined)?.status === 429
    ? 'unavailable-rate-limited'
    : 'unavailable';
}

// ── Lost answers (in memory, per row, for the run of the app) ───────────────

const lost = new Map<string, { n: number; at: number }>();

/** One more answer lost for this row; the count in a row so far. */
export function noteLostAnswer(rowKey: string, now: number): number {
  const n = (lost.get(rowKey)?.n ?? 0) + 1;
  lost.set(rowKey, { n, at: now });
  return n;
}

export function lostAnswerCount(rowKey: string): number {
  return lost.get(rowKey)?.n ?? 0;
}

export function adjustLostAnswersExhausted(n: number): boolean {
  return Number.isFinite(n) && n >= ADJUST_LOST_ANSWER_CAP;
}

/** Whether the row's backoff since its last lost answer has passed (2^n seconds, at most five minutes). */
export function lostAnswerDue(rowKey: string, now: number): boolean {
  const m = lost.get(rowKey);
  if (!m) return true;
  if (m.at > now) return true;
  return now - m.at >= Math.min(2 ** m.n * 1000, KEPT_MAX_BACKOFF_MS);
}

export function forgetLostAnswers(rowKey: string): void {
  lost.delete(rowKey);
}

/** Tests only. */
export function resetAdjustOperationForTests(): void {
  lost.clear();
  serverAccepts = null;
}

// ── What a person reads (Settings > Unsent work) ────────────────────────────

const CHECK_THEN_ADJUST =
  'Check the item’s on-hand quantity and history, and adjust again only if the change is missing.';

/** The id is bound to another change on the server (409). Nothing was written by this send. */
export function conflictQueuedAdjustMessage(payload: Record<string, unknown>): string {
  return (
    `${describeQueuedAdjust(payload)}: The server already holds a different change under the ` +
    'same reference, so this one was not sent again. Nothing was changed by it. ' +
    'Check the item’s history, and adjust again if the change is still needed.'
  );
}

/** Answers kept coming back lost: ${ADJUST_LOST_ANSWER_CAP} times, and the record could not be read either. */
export function lostAnswersQueuedAdjustMessage(payload: Record<string, unknown>): string {
  return (
    `${UNCONFIRMED_ADJUST_PREFIX}${describeQueuedAdjust(payload)} was sent ${ADJUST_LOST_ANSWER_CAP} ` +
    `times, but no answer came back, so it may or may not have been saved. ${CHECK_THEN_ADJUST}`
  );
}

/** Queued more than a year ago and already sent: the server's record of it may be gone. */
export function tooOldQueuedAdjustMessage(payload: Record<string, unknown>): string {
  return (
    `${UNCONFIRMED_ADJUST_PREFIX}${describeQueuedAdjust(payload)} was queued more than a year ago ` +
    'and sent before, so it was not sent again and may or may not have been saved. ' +
    CHECK_THEN_ADJUST
  );
}

/** The row's change no longer matches what was first sent under its reference. */
export function changedQueuedAdjustMessage(payload: Record<string, unknown>): string {
  return (
    `${UNCONFIRMED_ADJUST_PREFIX}${describeQueuedAdjust(payload)} no longer matches what was ` +
    `first sent, so it was not sent again and may or may not have been saved. ${CHECK_THEN_ADJUST}`
  );
}
