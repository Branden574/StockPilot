import { describe, expect, it } from 'vitest';

import { contextUnavailableBody } from '@stockpilot/core';

import {
  ADJUST_RETRY_CAP,
  adjustDrainVerdict,
  adjustRateLimitedNoted,
  adjustRetriesExhausted,
  forgetAdjustRetryMarks,
  isRateLimitedAnswer,
  noteAdjustRateLimited,
  noteRefusedBeforeWrite,
  resetAdjustRetryMarksForTests,
  gaveUpQueuedAdjustMessage,
  createAdjustSendGate,
  describeQueuedAdjust,
  describeQueuedChanges,
  discardedInFlightAdjustMessage,
  formatQueuedNet,
  isUnconfirmedAdjustRow,
  offlineAdjustNote,
  orphanedQueuedAdjustMessage,
  parseQueuedAdjust,
  QueuedAdjustInvalidError,
  queuedAdjustPayload,
  queuedAdjustRefusalReason,
  refusedQueuedAdjustMessage,
  UNCONFIRMED_ADJUST_PREFIX,
  unconfirmedQueuedAdjustMessage,
  wasAnswered,
} from './adjust-outbox';
import { UNCONFIRMED_SETTLE_MS } from './unconfirmed-stock';

/** Shaped like api()'s ApiError: the verdict reads `status` and `code` only. */
function httpError(status: number, code?: string, message = 'boom') {
  return Object.assign(new Error(message), { name: 'ApiError', status, code });
}

const QUEUED_AT = Date.UTC(2026, 8, 25, 17, 2, 3);
const PAYLOAD = queuedAdjustPayload({
  itemId: 'item-1',
  body: { quantityChange: -1, movementType: 'remove', reason: 'Mobile detail' },
  itemLabel: '  Polo S (POLO-S)  ',
  queuedAt: QUEUED_AT,
});

describe('the queued row carries the online body, plus what the operator needs', () => {
  it('stores the item, the exact body fields, the offline note and the label', () => {
    expect(PAYLOAD).toEqual({
      itemId: 'item-1',
      quantityChange: -1,
      movementType: 'remove',
      reason: 'Mobile detail',
      notes: 'Queued offline on the phone at 2026-09-25T17:02:03.000Z (phone clock).',
      itemLabel: 'Polo S (POLO-S)',
    });
    expect(offlineAdjustNote(QUEUED_AT)).toBe(PAYLOAD.notes);
  });

  it('omits an empty label rather than storing a blank one', () => {
    const p = queuedAdjustPayload({
      itemId: 'item-1',
      body: { quantityChange: 2, movementType: 'add', reason: 'Mobile detail' },
      itemLabel: '   ',
      queuedAt: QUEUED_AT,
    });
    expect(p).not.toHaveProperty('itemLabel');
  });

  it('reads back to exactly the route body: no item id, no label, no idempotency key', () => {
    const parsed = parseQueuedAdjust(PAYLOAD);
    expect(parsed.itemId).toBe('item-1');
    expect(parsed.itemLabel).toBe('Polo S (POLO-S)');
    expect(parsed.body).toEqual({
      quantityChange: -1,
      movementType: 'remove',
      reason: 'Mobile detail',
      notes: PAYLOAD.notes,
    });
  });

  // 2026-12: a row queued by a build that asks for a reason carries the code
  // and the details, so the server checks them (and applies the open purchase
  // order warning) when the row is sent. The row above, with no code, is one
  // an older build queued: it reads back without one and is sent as before.
  it('carries the chosen reason code and details, and reads them back', () => {
    const p = queuedAdjustPayload({
      itemId: 'item-1',
      body: {
        quantityChange: 3,
        movementType: 'add',
        reason: 'Found during a count: On the top shelf',
        reasonCode: 'found_in_count',
        reasonText: 'On the top shelf',
      },
      itemLabel: 'Polo S (POLO-S)',
      queuedAt: QUEUED_AT,
    });
    expect(p).toMatchObject({ reasonCode: 'found_in_count', reasonText: 'On the top shelf' });
    expect(p).not.toHaveProperty('acknowledgedPurchaseOrderIds');
    expect(parseQueuedAdjust(p).body).toEqual({
      quantityChange: 3,
      movementType: 'add',
      reason: 'Found during a count: On the top shelf',
      notes: p.notes,
      reasonCode: 'found_in_count',
      reasonText: 'On the top shelf',
    });
  });

  // "Add by hand anyway" made offline: the row keeps the orders the person
  // was shown, and the server compares them with what is open when it is sent.
  it('carries the acknowledged orders and reads them back; a bare yes is never carried', () => {
    const ids = ['aaaaaaaa-0000-4000-8000-000000001001', 'aaaaaaaa-0000-4000-8000-000000001002'];
    const p = queuedAdjustPayload({
      itemId: 'item-1',
      body: {
        quantityChange: 6,
        movementType: 'add',
        reasonCode: 'delivery_without_po',
        acknowledgedPurchaseOrderIds: ids,
      },
      queuedAt: QUEUED_AT,
    });
    expect(p.acknowledgedPurchaseOrderIds).toEqual(ids);
    expect(parseQueuedAdjust(p).body.acknowledgedPurchaseOrderIds).toEqual(ids);

    const bare = parseQueuedAdjust({
      ...p,
      acknowledgedPurchaseOrderIds: undefined,
      acknowledgeOpenPo: true,
    });
    expect(bare.body).not.toHaveProperty('acknowledgedPurchaseOrderIds');
    expect(bare.body).not.toHaveProperty('acknowledgeOpenPo');
  });

  it.each([
    ['not a list', 'po'],
    ['an empty list', []],
    ['a list with a non-string', ['aaaaaaaa-0000-4000-8000-000000001001', 7]],
    ['more ids than one warning names', Array.from({ length: 6 }, () => 'aaaaaaaa-0000-4000-8000-000000001001')],
  ])('drops a stored acknowledgement that is %s (never acknowledges more)', (_label, raw) => {
    const parsed = parseQueuedAdjust({
      itemId: 'item-1',
      quantityChange: 2,
      reasonCode: 'found_in_count',
      acknowledgedPurchaseOrderIds: raw,
    });
    expect(parsed.body).not.toHaveProperty('acknowledgedPurchaseOrderIds');
  });

  it.each([
    [{ quantityChange: 1 }, 'no item'],
    [{ itemId: '  ', quantityChange: 1 }, 'no item'],
    [{ itemId: 'item-1', quantityChange: 0 }, 'no quantity'],
    [{ itemId: 'item-1', quantityChange: '1' }, 'no quantity'],
    [{ itemId: 'item-1', quantityChange: Number.NaN }, 'no quantity'],
    [{ itemId: 'item-1' }, 'no quantity'],
  ])('refuses an unusable payload %j (%s)', (payload, detail) => {
    expect(() => parseQueuedAdjust(payload as Record<string, unknown>)).toThrow(
      QueuedAdjustInvalidError,
    );
    expect(() => parseQueuedAdjust(payload as Record<string, unknown>)).toThrow(detail);
  });

  it('drops a movement kind the route would refuse, so the server derives it from the sign', () => {
    const parsed = parseQueuedAdjust({ itemId: 'i', quantityChange: -2, movementType: 'receive_po' });
    expect(parsed.body).toEqual({ quantityChange: -2 });
  });
});

describe('adjustDrainVerdict — AT MOST ONCE', () => {
  const live = { accountDisabled: false, handedOff: true, setUp: 'clear' as const };

  it('a request never handed to fetch is retried, whatever the error', () => {
    expect(adjustDrainVerdict(new Error('Network request failed'), { ...live, handedOff: false })).toBe(
      'failed',
    );
    expect(adjustDrainVerdict(null, { ...live, handedOff: false })).toBe('failed');
  });

  it('a malformed row is rejected before anything is sent', () => {
    expect(
      adjustDrainVerdict(new QueuedAdjustInvalidError('no item'), { ...live, handedOff: false }),
    ).toBe('rejected');
  });

  it.each([400, 403, 409, 422])('a definitive %i refusal is rejected (nothing was written)', (s) => {
    expect(adjustDrainVerdict(httpError(s, 'forbidden'), live)).toBe('rejected');
  });

  it('a 403 that is not final is kept for set-up, never "Not confirmed": the route refused before writing', () => {
    const setUp = Object.assign(httpError(403, 'forbidden'), { details: { reason: 'mfa_required' } });
    for (const answer of ['clear', 'owed', 'unknown'] as const) {
      expect(adjustDrainVerdict(setUp, { ...live, setUp: answer })).toBe('held-for-set-up');
    }
    for (const answer of ['owed', 'unknown'] as const) {
      expect(adjustDrainVerdict(httpError(403, 'forbidden'), { ...live, setUp: answer })).toBe(
        'held-for-set-up',
      );
    }
    // Before the hand-off nothing left the phone: an ordinary retry.
    expect(adjustDrainVerdict(setUp, { ...live, handedOff: false })).toBe('failed');
  });

  it("a 404 carrying our code (the item is gone) is rejected; a framework 404 is retried", () => {
    expect(adjustDrainVerdict(httpError(404, 'not_found'), live)).toBe('rejected');
    expect(adjustDrainVerdict(httpError(404), live)).toBe('failed');
  });

  it('a 401 is retried on a live account and rejected on a disabled one', () => {
    expect(adjustDrainVerdict(httpError(401, 'unauthenticated'), live)).toBe('failed');
    expect(
      adjustDrainVerdict(httpError(401, 'unauthenticated'), { ...live, accountDisabled: true }),
    ).toBe('rejected');
  });

  it('a 429 is retried: the rate limit answers before the route writes', () => {
    expect(adjustDrainVerdict(httpError(429, 'rate_limited'), live)).toBe('failed');
  });

  it.each([500, 502, 503, 504, 408])(
    'a %i after the hand-off is UNCONFIRMED: it may have committed, so it is never re-sent',
    (s) => {
      expect(adjustDrainVerdict(httpError(s), live)).toBe('unconfirmed');
    },
  );

  it('a network error or timeout after the hand-off is UNCONFIRMED', () => {
    expect(adjustDrainVerdict(new Error('Network request failed'), live)).toBe('unconfirmed');
    expect(
      adjustDrainVerdict(new Error('Request timed out. Check your connection and try again.'), live),
    ).toBe('unconfirmed');
    expect(adjustDrainVerdict(null, live)).toBe('unconfirmed');
  });
});

// Docket S26. The server's API context gate answers a 503 marked as
// written-nothing when it refused the request before any work, because the
// caller's access could not be checked. A queued adjustment that meets it is
// provably not written, so it stays queued and is sent again, where a bare
// 5xx is parked as not confirmed.
describe('adjustDrainVerdict: a refusal marked as before any write', () => {
  const live = { accountDisabled: false, handedOff: true, setUp: 'clear' as const };
  const body = contextUnavailableBody();
  const marker = (o: { status?: number; code?: unknown; details?: unknown } = {}) =>
    Object.assign(new Error(body.message), {
      name: 'ApiError',
      status: 503,
      code: body.error,
      details: { ...body.details },
      ...o,
    });

  it("is 'refused-before-write', on a live account and on a disabled one", () => {
    expect(adjustDrainVerdict(marker(), live)).toBe('refused-before-write');
    // The disabled flag decides a 401 only; a disabled account's rows are
    // rejected in bulk by the eviction (drain-failure.ts), never here.
    expect(adjustDrainVerdict(marker(), { ...live, accountDisabled: true })).toBe(
      'refused-before-write',
    );
  });

  it("before the hand-off it is still 'failed', and a malformed row is still rejected", () => {
    expect(adjustDrainVerdict(marker(), { ...live, handedOff: false })).toBe('failed');
    expect(adjustDrainVerdict(new QueuedAdjustInvalidError('no item'), live)).toBe('rejected');
  });

  it.each([
    ['500', { status: 500 }],
    ['502', { status: 502 }],
    ['504', { status: 504 }],
    ['no details (unreadable warehouse access, account delete)', { details: undefined }],
    ['nothingWritten missing', { details: { reason: 'context_unavailable', retryable: true } }],
    [
      'retryable false',
      { details: { reason: 'context_unavailable', retryable: false, nothingWritten: true } },
    ],
    [
      'another reason',
      { details: { reason: 'warehouse_access', retryable: true, nothingWritten: true } },
    ],
    ['another code', { code: 'busy' }],
  ])('a near miss (%s) is unconfirmed, as any 5xx', (_label, o) => {
    expect(adjustDrainVerdict(marker(o), live)).toBe('unconfirmed');
  });
});

// B96 site 2. The adjust service answers a failed read of the caller's own
// warehouse access as a 409 conflict with details reason 'failed' and retryable
// true, thrown before the adjust_stock RPC. A queued adjustment that meets it
// is provably not written, so it stays queued and is sent again.
describe('adjustDrainVerdict: the access could not be read (409, retryable)', () => {
  const live = { accountDisabled: false, handedOff: true, setUp: 'clear' as const };
  const unreadable = (o: { status?: number; code?: unknown; details?: unknown } = {}) =>
    Object.assign(new Error('Your warehouse access could not be checked.'), {
      name: 'ApiError',
      status: 409,
      code: 'conflict',
      details: { reason: 'failed', retryable: true },
      ...o,
    });

  it("is 'refused-before-write' (stays queued), as the marked 503", () => {
    expect(adjustDrainVerdict(unreadable(), live)).toBe('refused-before-write');
    expect(adjustDrainVerdict(unreadable(), { ...live, handedOff: false })).toBe('failed');
  });

  it.each([
    ['a 409 with no details', { details: undefined }],
    ['the open purchase order 409', { details: { reason: 'open_purchase_order', retryable: true } }],
    ['reason failed without retryable', { details: { reason: 'failed' } }],
    ['a 500 with the same details', { status: 500 }],
    ['a 403', { status: 403, code: 'forbidden' }],
  ])('a near miss (%s) is not retried', (_label, o) => {
    expect(adjustDrainVerdict(unreadable(o), live)).not.toBe('refused-before-write');
  });
});

describe('what the operator is told', () => {
  it('an unconfirmed send names the change and the item, and says it may have been saved', () => {
    const m = unconfirmedQueuedAdjustMessage(PAYLOAD);
    expect(m.startsWith(UNCONFIRMED_ADJUST_PREFIX)).toBe(true);
    expect(m).toContain('−1 to Polo S (POLO-S)');
    expect(m).toMatch(/may or may not have been saved/);
    expect(m).toMatch(/not sent again/);
  });

  it('a send cut short by the app closing says so, with the same prefix', () => {
    const m = orphanedQueuedAdjustMessage(PAYLOAD);
    expect(m.startsWith(UNCONFIRMED_ADJUST_PREFIX)).toBe(true);
    expect(m).toMatch(/when the app closed/);
  });

  it('a refusal quotes the server and says nothing was changed', () => {
    expect(refusedQueuedAdjustMessage(PAYLOAD, 'Insufficient stock for this adjustment')).toBe(
      '−1 to Polo S (POLO-S): Insufficient stock for this adjustment. Nothing was changed.',
    );
    expect(refusedQueuedAdjustMessage({}, '')).toBe(
      'A change to an item: The server refused it. Nothing was changed.',
    );
  });

  it('describes a payload without a label or a readable quantity without throwing', () => {
    expect(describeQueuedAdjust({ quantityChange: 5 })).toBe('+5 to an item');
    expect(describeQueuedAdjust({ quantityChange: 'x' })).toBe('A change to an item');
  });

  it('only an adjust_stock row with the prefix counts as not confirmed', () => {
    const m = unconfirmedQueuedAdjustMessage(PAYLOAD);
    expect(isUnconfirmedAdjustRow({ kind: 'adjust_stock', lastError: m })).toBe(true);
    expect(isUnconfirmedAdjustRow({ kind: 'distribute_bundle', lastError: m })).toBe(false);
    expect(
      isUnconfirmedAdjustRow({
        kind: 'adjust_stock',
        lastError: refusedQueuedAdjustMessage(PAYLOAD, 'Forbidden'),
      }),
    ).toBe(false);
    expect(isUnconfirmedAdjustRow({ kind: 'adjust_stock', lastError: null })).toBe(false);
  });

  it('formats the queued net for the item screen', () => {
    expect(formatQueuedNet(3)).toBe('+3');
    expect(formatQueuedNet(-2)).toBe('−2');
    expect(formatQueuedNet(0)).toBe('0');
  });
});

describe('the words for queued changes (the ON HAND note and the Adjust sheet)', () => {
  it('one change is its signed amount', () => {
    expect(describeQueuedChanges({ count: 1, net: 1 })).toBe('+1');
    expect(describeQueuedChanges({ count: 1, net: -5 })).toBe('−5');
  });

  it('two or more say how many, so changes that net to 0 never read as nothing queued', () => {
    expect(describeQueuedChanges({ count: 2, net: 0 })).toBe('2 changes, net 0');
    expect(describeQueuedChanges({ count: 3, net: 4 })).toBe('3 changes, net +4');
  });
});

describe('a parked "Not confirmed" record', () => {
  it('says to wait out the window in which a saved change can still appear', () => {
    const secs = `${UNCONFIRMED_SETTLE_MS / 1000} seconds`;
    expect(unconfirmedQueuedAdjustMessage(PAYLOAD)).toContain(`within ${secs} of being sent`);
    expect(orphanedQueuedAdjustMessage(PAYLOAD)).toContain(`within ${secs} of being sent`);
  });

  it('one discarded at sign-out while on the wire is a not-confirmed record, never "nothing changed"', () => {
    const m = discardedInFlightAdjustMessage(PAYLOAD);
    expect(m.startsWith(UNCONFIRMED_ADJUST_PREFIX)).toBe(true);
    expect(m).toContain('−1 to Polo S (POLO-S)');
    expect(m).toMatch(/discarded at sign-out/);
    expect(m).toMatch(/may or may not have been saved/);
    expect(m).not.toMatch(/Nothing was changed/);
    expect(isUnconfirmedAdjustRow({ kind: 'adjust_stock', lastError: m })).toBe(true);
  });
});

describe('queuedAdjustRefusalReason', () => {
  it("never records the route's bare 401 code word", () => {
    expect(queuedAdjustRefusalReason(httpError(401, 'unauthenticated'), 'unauthenticated')).toBe(
      'This account was disabled when it was sent',
    );
    expect(
      refusedQueuedAdjustMessage(
        PAYLOAD,
        queuedAdjustRefusalReason(httpError(401, 'unauthenticated'), 'unauthenticated'),
      ),
    ).toBe('−1 to Polo S (POLO-S): This account was disabled when it was sent. Nothing was changed.');
  });

  it("keeps every other refusal's server sentence", () => {
    expect(queuedAdjustRefusalReason(httpError(403), 'Missing permission: stock:adjust')).toBe(
      'Missing permission: stock:adjust',
    );
  });
});

describe('the send gate', () => {
  it('is closed at app start, opens on any answer, and closes on a lost one', () => {
    const gate = createAdjustSendGate();
    expect(gate.canSend()).toBe(false);
    gate.serverAnswered();
    expect(gate.canSend()).toBe(true);
    gate.noAnswer();
    expect(gate.canSend()).toBe(false);
    gate.serverAnswered();
    gate.resetForTests();
    expect(gate.canSend()).toBe(false);
  });

  it('an HTTP status is an answer; a network error or a timeout is not', () => {
    expect(wasAnswered(httpError(500))).toBe(true);
    expect(wasAnswered(httpError(401))).toBe(true);
    expect(wasAnswered(new TypeError('Network request failed'))).toBe(false);
    expect(wasAnswered(new Error('Request timed out.'))).toBe(false);
    expect(wasAnswered(null)).toBe(false);
  });
});

describe('the retry cap (N28)', () => {
  const payload = { itemId: 'i1', quantityChange: 1, itemLabel: 'Polo S (POLO-S)' };

  it('gives up from the cap-th send on, and not before', () => {
    expect(ADJUST_RETRY_CAP).toBe(50);
    expect(adjustRetriesExhausted(ADJUST_RETRY_CAP - 1)).toBe(false);
    expect(adjustRetriesExhausted(ADJUST_RETRY_CAP)).toBe(true);
    expect(adjustRetriesExhausted(ADJUST_RETRY_CAP + 30)).toBe(true);
  });

  it('counts refused-before-write answers per row, and forgets them', () => {
    resetAdjustRetryMarksForTests();
    expect(noteRefusedBeforeWrite('a')).toBe(1);
    expect(noteRefusedBeforeWrite('a')).toBe(2);
    expect(noteRefusedBeforeWrite('b')).toBe(1);
    forgetAdjustRetryMarks('a');
    expect(noteRefusedBeforeWrite('a')).toBe(1);
  });

  it('notes a 429 apart from the count, and reads only a 429 as one', () => {
    resetAdjustRetryMarksForTests();
    noteAdjustRateLimited('a');
    expect(adjustRateLimitedNoted('a')).toBe(true);
    forgetAdjustRetryMarks('a');
    expect(adjustRateLimitedNoted('a')).toBe(false);
    expect(isRateLimitedAnswer(httpError(429))).toBe(true);
    expect(isRateLimitedAnswer(httpError(503))).toBe(false);
    expect(isRateLimitedAnswer(null)).toBe(false);
  });

  it('a row with no count of sends is never judged exhausted', () => {
    expect(adjustRetriesExhausted(0)).toBe(false);
    expect(adjustRetriesExhausted(Number.NaN)).toBe(false);
  });

  it('says what happened and what to do, and that nothing changed', () => {
    expect(gaveUpQueuedAdjustMessage(payload)).toBe(
      '+1 to Polo S (POLO-S): It could not be sent after 50 tries. Nothing was changed. ' +
        'Adjust again if the change is still needed.',
    );
  });

  it('is not an unconfirmed row: nothing may have been saved', () => {
    expect(
      isUnconfirmedAdjustRow({
        kind: 'adjust_stock',
        lastError: gaveUpQueuedAdjustMessage(payload),
      }),
    ).toBe(false);
  });
});
