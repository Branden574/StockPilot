import { beforeEach, describe, expect, it } from 'vitest';

import {
  ADJUST_LOST_ANSWER_CAP,
  adjustLostAnswersExhausted,
  changedQueuedAdjustMessage,
  conflictQueuedAdjustMessage,
  forgetLostAnswers,
  keyedAdjustVerdict,
  lostAnswerCount,
  lostAnswerDue,
  lostAnswersQueuedAdjustMessage,
  noteLostAnswer,
  noteServerIgnoredAdjustId,
  noteSnapshotForAdjustIds,
  OPERATION_RECORD_MAX_AGE_MS,
  planAdjustSend,
  readPostAnswer,
  readStatusAnswer,
  readStatusFailure,
  requestFingerprint,
  resetAdjustOperationForTests,
  serverAcceptsAdjustIds,
  tooOldQueuedAdjustMessage,
  type AdjustSendRow,
} from './adjust-operation';
import { queuedAdjustPayload, UNCONFIRMED_ADJUST_PREFIX } from './adjust-outbox';

/**
 * F11-5 (V1): the decision functions of the keyed offline adjustment, executed.
 * The drain wiring is in sync.drain.adjust-operation.test.ts; the SQL in
 * adjust-operation.sqlite.test.ts.
 */

const KEY = '3f1b9c52-7a4e-4d1c-9b0e-5a6d2c8e1f40';
const OTHER_KEY = '8c2d1e63-4b5f-4a70-8c1d-9e3f6b7a2d51';
const NOW = Date.UTC(2026, 11, 21);

function payload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...queuedAdjustPayload({
      itemId: 'item-1',
      body: { quantityChange: -2, movementType: 'remove', reasonCode: 'damaged', reasonText: 'wet' },
      itemLabel: 'Polo S (POLO-S)',
      queuedAt: Date.UTC(2026, 11, 20),
    }),
    ...over,
  };
}

function row(over: Partial<AdjustSendRow> = {}): AdjustSendRow {
  return {
    status: 'pending',
    createdAt: NOW - 60_000,
    idempotencyKey: KEY,
    sendsOpen: 0,
    payload: payload(),
    ...over,
  };
}

/** A row the phone already keyed: the id and the request as first sent. */
function keyedRow(over: Partial<AdjustSendRow> = {}): AdjustSendRow {
  const p = payload();
  const request = requestFingerprint('item-1', {
    quantityChange: -2,
    movementType: 'remove',
    reasonCode: 'damaged',
    reasonText: 'wet',
    notes: p.notes as string,
  });
  return row({
    status: 'sending',
    sendsOpen: 1,
    payload: { ...p, operationId: KEY, operationRequest: request },
    ...over,
  });
}

beforeEach(() => {
  resetAdjustOperationForTests();
});

describe('what the server accepts is learned from the snapshot answer of this run', () => {
  it('nothing is known at app start', () => {
    expect(serverAcceptsAdjustIds()).toBeNull();
  });
  it('true only when the answer says true', () => {
    noteSnapshotForAdjustIds({ acceptsAdjustOperationIds: true });
    expect(serverAcceptsAdjustIds()).toBe(true);
  });
  it.each([{}, { acceptsAdjustOperationIds: false }, { acceptsAdjustOperationIds: 'true' }, null])(
    'an answer without a true (%j) is a server that does not accept ids',
    (snap) => {
      noteSnapshotForAdjustIds({ acceptsAdjustOperationIds: true });
      noteSnapshotForAdjustIds(snap);
      expect(serverAcceptsAdjustIds()).toBe(false);
    },
  );
  it('a keyed answer with no echo makes it false again', () => {
    noteSnapshotForAdjustIds({ acceptsAdjustOperationIds: true });
    noteServerIgnoredAdjustId();
    expect(serverAcceptsAdjustIds()).toBe(false);
  });
});

describe('planAdjustSend: a row never handed off', () => {
  it('is keyed with its own key when the server accepts ids', () => {
    const plan = planAdjustSend(row(), { accepts: true, now: NOW });
    expect(plan).toEqual({
      kind: 'keyed',
      operationId: KEY,
      first: true,
      request: expect.any(String),
    });
  });

  it.each([false, null])('is today’s request, no id, when the server did not announce ids (%s)', (accepts) => {
    expect(planAdjustSend(row(), { accepts, now: NOW })).toEqual({ kind: 'unkeyed', strip: false });
  });

  it('is today’s request without a reason code (an older build queued it; the server refuses an id without one)', () => {
    const p = payload();
    delete p.reasonCode;
    delete p.reasonText;
    expect(planAdjustSend(row({ payload: p }), { accepts: true, now: NOW })).toEqual({
      kind: 'unkeyed',
      strip: false,
    });
  });

  it('is today’s request when its key is not a uuid', () => {
    expect(planAdjustSend(row({ idempotencyKey: 'k9' }), { accepts: true, now: NOW })).toEqual({
      kind: 'unkeyed',
      strip: false,
    });
  });

  it.each([1, 2, null, undefined])(
    'is today’s request when a send may already have left (sends_open = %s): an id would make a second send a first one',
    (sendsOpen) => {
      expect(planAdjustSend(row({ sendsOpen }), { accepts: true, now: NOW })).toEqual({
        kind: 'unkeyed',
        strip: false,
      });
    },
  );

  it('is today’s request for a row an older build left sending', () => {
    expect(planAdjustSend(row({ status: 'sending', sendsOpen: 0 }), { accepts: true, now: NOW })).toEqual({
      kind: 'unkeyed',
      strip: false,
    });
  });

  it('an unusable row is left to the send, which rejects it before any hand-off', () => {
    expect(planAdjustSend(row({ payload: { itemId: '' } }), { accepts: true, now: NOW })).toEqual({
      kind: 'unkeyed',
      strip: false,
    });
  });

  it('a row queued by an old build and refused every time before (sends_open 0) may be keyed', () => {
    expect(planAdjustSend(row({ status: 'failed', sendsOpen: 0 }), { accepts: true, now: NOW }).kind).toBe(
      'keyed',
    );
  });
});

describe('planAdjustSend: two quick taps, and an id is never another request’s', () => {
  it('two rows have two ids and two plans', () => {
    const a = planAdjustSend(row({ idempotencyKey: KEY }), { accepts: true, now: NOW });
    const b = planAdjustSend(row({ idempotencyKey: OTHER_KEY }), { accepts: true, now: NOW });
    expect(a.kind).toBe('keyed');
    expect(b.kind).toBe('keyed');
    expect((a as { operationId: string }).operationId).toBe(KEY);
    expect((b as { operationId: string }).operationId).toBe(OTHER_KEY);
    expect((a as { operationId: string }).operationId).not.toBe((b as { operationId: string }).operationId);
  });

  it('the fingerprint tells one request from another', () => {
    const base = { quantityChange: -2, movementType: 'remove' as const, reasonCode: 'damaged', notes: 'n' };
    const f = (b: object) => requestFingerprint('item-1', { ...base, ...b });
    expect(f({})).toBe(f({}));
    expect(f({ quantityChange: -3 })).not.toBe(f({}));
    expect(f({ movementType: 'adjust' })).not.toBe(f({}));
    expect(f({ reasonCode: 'lost' })).not.toBe(f({}));
    expect(f({ reasonText: 'x' })).not.toBe(f({}));
    expect(f({ notes: 'other' })).not.toBe(f({}));
    expect(requestFingerprint('item-2', base)).not.toBe(f({}));
  });

  it('a keyed row whose request changed after the id was assigned is parked, never sent under the same id', () => {
    const r = keyedRow({ status: 'failed' });
    const edited = { ...r.payload, quantityChange: -5 };
    expect(planAdjustSend({ ...r, payload: edited }, { accepts: true, now: NOW })).toEqual({
      kind: 'park',
      why: 'changed',
    });
  });

  it('a row whose stored id is not a uuid is parked', () => {
    const r = keyedRow();
    expect(
      planAdjustSend({ ...r, payload: { ...r.payload, operationId: 'nope' } }, { accepts: true, now: NOW }),
    ).toEqual({ kind: 'park', why: 'changed' });
  });
});

describe('planAdjustSend: a keyed row after a send', () => {
  it('outcome unknown (sending) and the server accepts ids: ask the status route first, with the SAME id', () => {
    expect(planAdjustSend(keyedRow(), { accepts: true, now: NOW })).toEqual({
      kind: 'status-first',
      operationId: KEY,
    });
  });

  it('outcome unknown and the server does not announce ids: parked, never sent again', () => {
    expect(planAdjustSend(keyedRow(), { accepts: false, now: NOW })).toEqual({
      kind: 'park',
      why: 'not-honoured',
    });
  });

  it('outcome unknown and no snapshot answer of this run yet: the row waits as it is (not parked, not sent)', () => {
    expect(planAdjustSend(keyedRow(), { accepts: null, now: NOW })).toEqual({ kind: 'wait' });
  });

  it('outcome unknown and queued more than 365 days ago: parked instead of sent again', () => {
    const old = keyedRow({ createdAt: NOW - OPERATION_RECORD_MAX_AGE_MS - 1 });
    expect(planAdjustSend(old, { accepts: true, now: NOW })).toEqual({ kind: 'park', why: 'too-old' });
  });

  it('outcome unknown and queued exactly 365 days ago: still asked about', () => {
    const edge = keyedRow({ createdAt: NOW - OPERATION_RECORD_MAX_AGE_MS });
    expect(planAdjustSend(edge, { accepts: true, now: NOW }).kind).toBe('status-first');
  });

  it('a keyed row provably not written (failed, not sending) is sent again with the same id and no status read', () => {
    expect(planAdjustSend(keyedRow({ status: 'failed' }), { accepts: true, now: NOW })).toEqual({
      kind: 'keyed',
      operationId: KEY,
      first: false,
      request: expect.any(String),
    });
  });

  it('a keyed row provably not written, and the server no longer announces ids: today’s rules, and the id is removed', () => {
    expect(planAdjustSend(keyedRow({ status: 'failed' }), { accepts: false, now: NOW })).toEqual({
      kind: 'unkeyed',
      strip: true,
    });
  });

  it('a keyed row provably not written, and no snapshot answer of this run yet: it waits', () => {
    expect(planAdjustSend(keyedRow({ status: 'failed' }), { accepts: null, now: NOW })).toEqual({
      kind: 'wait',
    });
  });

  it('a row queued more than a year ago that was never sent is a first request, not parked', () => {
    const old = row({ createdAt: NOW - 2 * OPERATION_RECORD_MAX_AGE_MS });
    expect(planAdjustSend(old, { accepts: true, now: NOW }).kind).toBe('keyed');
  });
});

describe('keyedAdjustVerdict: every server answer of a keyed send', () => {
  const opts = { accountDisabled: false, handedOff: true, setUp: 'clear' as const };
  const err = (status: number, extra: Record<string, unknown> = {}) =>
    Object.assign(new Error('x'), { status, ...extra });

  it('409 idempotency_conflict (in details) is a conflict, not a refusal', () => {
    expect(
      keyedAdjustVerdict(err(409, { code: 'idempotency_conflict', details: { reason: 'idempotency_conflict' } }), opts),
    ).toBe('conflict');
  });
  it('409 idempotency_conflict (code only) is a conflict', () => {
    expect(keyedAdjustVerdict(err(409, { code: 'idempotency_conflict' }), opts)).toBe('conflict');
  });
  it('any other 409 is a refusal, as today', () => {
    expect(keyedAdjustVerdict(err(409, { code: 'open_purchase_orders' }), opts)).toBe('rejected');
  });
  it('503 busy is nothing written, sent again next pass', () => {
    expect(keyedAdjustVerdict(err(503, { code: 'busy', details: { reason: 'busy', retryable: true } }), opts)).toBe(
      'refused-before-write',
    );
  });
  it('a 503 that is not marked and not busy is an unknown outcome', () => {
    expect(keyedAdjustVerdict(err(503), opts)).toBe('unknown');
  });
  it.each([500, 502, 504])('a %i is an unknown outcome (kept, asked about, sent again)', (s) => {
    expect(keyedAdjustVerdict(err(s), opts)).toBe('unknown');
  });
  it('a network error or a timeout (no status) after the hand-off is an unknown outcome', () => {
    expect(keyedAdjustVerdict(new Error('Network request failed'), opts)).toBe('unknown');
  });
  it('a failure before the hand-off is provably not written', () => {
    expect(keyedAdjustVerdict(new Error('no session'), { ...opts, handedOff: false })).toBe('failed');
  });
  it.each([400, 422])('a %i is a refusal', (s) => {
    expect(keyedAdjustVerdict(err(s), opts)).toBe('rejected');
  });
  it('a 429 and a 401 on a live account are provably not written', () => {
    expect(keyedAdjustVerdict(err(429), opts)).toBe('failed');
    expect(keyedAdjustVerdict(err(401), opts)).toBe('failed');
  });
  it('busy is only read on a 503 and a conflict only on a 409', () => {
    expect(keyedAdjustVerdict(err(500, { details: { reason: 'busy' } }), opts)).toBe('unknown');
    expect(keyedAdjustVerdict(err(503, { details: { reason: 'idempotency_conflict' } }), opts)).toBe('unknown');
  });
});

describe('readPostAnswer: the 2xx answer of a keyed send', () => {
  it('applied now: the id echoed', () => {
    expect(readPostAnswer({ ok: true, quantityOnHand: 3, operationId: KEY }, KEY)).toBe('applied');
  });
  it('applied before: replayed true, and no stock number to trust', () => {
    expect(readPostAnswer({ ok: true, replayed: true, operationId: KEY, appliedAt: 'x' }, KEY)).toBe('replayed');
  });
  it('no echo: the server did not honour the id', () => {
    expect(readPostAnswer({ ok: true, quantityOnHand: 3 }, KEY)).toBe('not-honoured');
    expect(readPostAnswer({ ok: true, operationId: OTHER_KEY }, KEY)).toBe('not-honoured');
    expect(readPostAnswer(null, KEY)).toBe('not-honoured');
  });
});

describe('the status route’s answer', () => {
  it('applied and none, for the organization asked', () => {
    expect(readStatusAnswer({ organizationId: 'o', outcome: 'applied', appliedAt: 't' }, 'o')).toBe('applied');
    expect(readStatusAnswer({ organizationId: 'o', outcome: 'none' }, 'o')).toBe('none');
  });
  it('an answer for another organization, or any other shape, is unknown', () => {
    expect(readStatusAnswer({ organizationId: 'p', outcome: 'applied' }, 'o')).toBe('unavailable');
    expect(readStatusAnswer({ outcome: 'none' }, 'o')).toBe('unavailable');
    expect(readStatusAnswer({ organizationId: 'o', outcome: 'maybe' }, 'o')).toBe('unavailable');
    expect(readStatusAnswer(undefined, 'o')).toBe('unavailable');
  });
  it('a read that threw is unknown; a 429 is told apart so it is not counted', () => {
    expect(readStatusFailure(Object.assign(new Error('x'), { status: 503 }))).toBe('unavailable');
    expect(readStatusFailure(new Error('timeout'))).toBe('unavailable');
    expect(readStatusFailure(Object.assign(new Error('x'), { status: 429 }))).toBe('unavailable-rate-limited');
  });
});

describe('lost answers: counted per row, with a backoff, capped', () => {
  it('counts in a row and forgets', () => {
    expect(noteLostAnswer('r', NOW)).toBe(1);
    expect(noteLostAnswer('r', NOW)).toBe(2);
    expect(lostAnswerCount('r')).toBe(2);
    forgetLostAnswers('r');
    expect(lostAnswerCount('r')).toBe(0);
  });
  it('the cap is reached at ADJUST_LOST_ANSWER_CAP, not before', () => {
    expect(adjustLostAnswersExhausted(ADJUST_LOST_ANSWER_CAP - 1)).toBe(false);
    expect(adjustLostAnswersExhausted(ADJUST_LOST_ANSWER_CAP)).toBe(true);
    expect(adjustLostAnswersExhausted(NaN)).toBe(false);
  });
  it('a row with no lost answer is due; a lost one waits 2^n seconds, at most five minutes', () => {
    expect(lostAnswerDue('fresh', NOW)).toBe(true);
    noteLostAnswer('r', NOW);
    expect(lostAnswerDue('r', NOW + 1_999)).toBe(false);
    expect(lostAnswerDue('r', NOW + 2_000)).toBe(true);
    for (let i = 0; i < 20; i++) noteLostAnswer('r', NOW);
    expect(lostAnswerDue('r', NOW + 299_999)).toBe(false);
    expect(lostAnswerDue('r', NOW + 300_000)).toBe(true);
  });
  it('a phone clock set back leaves the row due, never held longer', () => {
    noteLostAnswer('r', NOW);
    expect(lostAnswerDue('r', NOW - 5_000)).toBe(true);
  });
});

describe('what a person reads in Unsent work', () => {
  const p = payload();
  it('a conflict says nothing was changed by it and what to do', () => {
    expect(conflictQueuedAdjustMessage(p)).toBe(
      '\u22122 to Polo S (POLO-S): The server already holds a different change under the same reference, ' +
        'so this one was not sent again. Nothing was changed by it. ' +
        'Check the item’s history, and adjust again if the change is still needed.',
    );
  });
  it('lost answers, too old and changed are listed apart as Not confirmed (they may have been applied)', () => {
    for (const m of [
      lostAnswersQueuedAdjustMessage(p),
      tooOldQueuedAdjustMessage(p),
      changedQueuedAdjustMessage(p),
    ]) {
      expect(m.startsWith(UNCONFIRMED_ADJUST_PREFIX)).toBe(true);
      expect(m).toContain('may or may not have been saved');
      expect(m).toContain('adjust again only if the change is missing');
    }
    expect(lostAnswersQueuedAdjustMessage(p)).toBe(
      'Not confirmed: \u22122 to Polo S (POLO-S) was sent 12 times, but no answer came back, so it may or may ' +
        'not have been saved. Check the item’s on-hand quantity and history, and adjust again only if the change is missing.',
    );
    expect(tooOldQueuedAdjustMessage(p)).toBe(
      'Not confirmed: \u22122 to Polo S (POLO-S) was queued more than a year ago and sent before, so it was not ' +
        'sent again and may or may not have been saved. Check the item’s on-hand quantity and history, and adjust ' +
        'again only if the change is missing.',
    );
    expect(changedQueuedAdjustMessage(p)).toBe(
      'Not confirmed: \u22122 to Polo S (POLO-S) no longer matches what was first sent, so it was not sent again ' +
        'and may or may not have been saved. Check the item’s on-hand quantity and history, and adjust again only ' +
        'if the change is missing.',
    );
  });
});
