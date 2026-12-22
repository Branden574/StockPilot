import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { contextUnavailableBody } from '@stockpilot/core';

import {
  ADJUST_LOST_ANSWER_CAP,
  lostAnswerCount,
  noteSnapshotForAdjustIds,
  OPERATION_RECORD_MAX_AGE_MS,
  requestFingerprint,
  resetAdjustOperationForTests,
  serverAcceptsAdjustIds,
} from './adjust-operation';
import {
  ADJUST_RETRY_CAP,
  adjustSendGate,
  queuedAdjustPayload,
  resetAdjustRetryMarksForTests,
  unconfirmedQueuedAdjustMessage,
} from './adjust-outbox';
import { OutboxSessionChangedError } from './outbox-scope';
import { drainQueue } from './sync';
import { unconfirmedStock } from './unconfirmed-stock';

/**
 * F11-5 (V1): the offline stock adjustment drain with an operation id,
 * EXECUTED through drainQueue (the harness of sync.drain.test.ts, trimmed).
 * One test per server answer, the unknown-outcome path, restart, the server not
 * announcing ids, two quick taps, and an id never reused for another request.
 */

const netMock = vi.hoisted(() => ({
  getNetworkStateAsync: vi.fn(async () => ({ isConnected: true, isInternetReachable: true })),
}));
vi.mock('expo-network', () => netMock);

const calls = vi.hoisted(() => ({ log: [] as string[] }));

const queueMock = vi.hoisted(() => ({
  listPending: vi.fn(),
  markSending: vi.fn(),
  markOk: vi.fn(),
  markFailed: vi.fn(),
  markRejected: vi.fn(),
  markHeld: vi.fn(),
}));
vi.mock('./queue', () => queueMock);

const live = vi.hoisted(() => ({ orgId: 'org-a' as string | null, userId: 'u1' as string | null, stepUpOwed: false }));
const scopeMock = vi.hoisted(() => ({ liveOutboxScope: vi.fn() }));
vi.mock('./session-scope', () => scopeMock);

const apiMock = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('./api', () => apiMock);

vi.mock('./account-disabled-state', () => ({ getAccountDisabled: vi.fn(() => false) }));
vi.mock('./db', () => ({
  getDb: vi.fn(),
  withDbTransaction: vi.fn(),
  currentCacheGeneration: vi.fn(() => 0),
  getMeta: vi.fn(async () => null),
  setMeta: vi.fn(async () => {}),
  setCacheOwner: vi.fn(async () => {}),
  markCacheUnconfirmed: vi.fn(async () => {}),
  markPhotosCleared: vi.fn(async () => {}),
}));
vi.mock('./enabled-modules', () => ({
  ENABLED_MODULES_META_KEY: 'enabled_modules',
  refreshEnabledModules: vi.fn(),
  rereadFailedEnabledModules: vi.fn(async () => undefined),
}));
vi.mock('./use-effective-permissions', () => ({
  EFFECTIVE_PERMISSIONS_META_KEY: 'effective_permissions',
  refreshEffectivePermissions: vi.fn(),
  rereadFailedEffectivePermissions: vi.fn(async () => undefined),
}));
vi.mock('./warehouse-scope', () => ({
  WAREHOUSE_SCOPE_META_KEY: 'warehouse_scope',
  refreshWarehouseScope: vi.fn(),
}));
vi.mock('./photo-cache-wipe', () => ({
  wipeWithPhotoCaches: async (wipe: () => Promise<void>) => {
    await wipe();
    return true;
  },
  clearPhotoCaches: async () => true,
}));

const KEY = '3f1b9c52-7a4e-4d1c-9b0e-5a6d2c8e1f40';
const KEY_2 = '8c2d1e63-4b5f-4a70-8c1d-9e3f6b7a2d51';
const NOTE = 'Queued offline on the phone at 2026-12-20T17:02:03.000Z (phone clock).';
const STATUS_PATH = `/api/v1/stock-operations/quick-adjust/${KEY}`;
const POST_PATH = '/api/v1/items/item-1/adjust';
const T0 = Date.UTC(2026, 11, 21, 12);

type Row = {
  id: number;
  kind: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  status?: string;
  createdAt?: number;
  organizationId?: string | null;
  userId?: string | null;
  attempts?: number;
  lastAttemptAt?: number | null;
  sendsOpen?: number | null;
  sendsRefused?: number | null;
};

const BODY = {
  quantityChange: -2,
  movementType: 'remove' as const,
  reasonCode: 'damaged',
  reasonText: 'wet',
  notes: NOTE,
};

function adjustPayload(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    itemId: 'item-1',
    quantityChange: -2,
    movementType: 'remove',
    reasonCode: 'damaged',
    reasonText: 'wet',
    notes: NOTE,
    itemLabel: 'Polo S (POLO-S)',
    ...over,
  };
}

/** A row as the item screen queued it, never sent. */
function fresh(over: Partial<Row> = {}): Row {
  return {
    id: 9,
    kind: 'adjust_stock',
    idempotencyKey: KEY,
    organizationId: 'org-a',
    userId: 'u1',
    status: 'pending',
    sendsOpen: 0,
    sendsRefused: 0,
    attempts: 0,
    createdAt: T0 - 60_000,
    payload: adjustPayload(),
    ...over,
  };
}

/** The same row after a keyed send whose outcome is unknown: left 'sending' with the id. */
function waiting(over: Partial<Row> = {}): Row {
  return fresh({
    status: 'sending',
    sendsOpen: 1,
    attempts: 1,
    lastAttemptAt: T0 - 60_000,
    payload: adjustPayload({
      operationId: KEY,
      operationRequest: requestFingerprint('item-1', BODY),
    }),
    ...over,
  });
}

function httpError(status: number, extra: Record<string, unknown> = {}, message = 'boom'): Error {
  return Object.assign(new Error(message), { status, ...extra });
}

function pending(rows: Row[]) {
  queueMock.listPending.mockResolvedValue(rows);
}

/** The server answers each path as given; a handed-off POST calls onSend first. */
function server(handlers: { post?: () => unknown; status?: () => unknown }) {
  apiMock.api.mockImplementation(async (p: string, opts?: { onSend?: () => void }) => {
    calls.log.push(`api:${p}`);
    if (p.startsWith('/api/v1/stock-operations/quick-adjust/')) {
      if (!handlers.status) throw new Error('status route was not expected');
      return handlers.status();
    }
    opts?.onSend?.();
    if (!handlers.post) throw new Error('post was not expected');
    return handlers.post();
  });
}

const postBody = (n = 0): Record<string, unknown> | undefined =>
  (
    apiMock.api.mock.calls.filter((c) => String(c[0]).startsWith('/api/v1/items/'))[n]?.[1] as
      | { body?: Record<string, unknown> }
      | undefined
  )?.body;
const posts = () => apiMock.api.mock.calls.filter((c) => String(c[0]).startsWith('/api/v1/items/'));
const statusReads = () =>
  apiMock.api.mock.calls.filter((c) => String(c[0]).startsWith('/api/v1/stock-operations/'));
const rejectedText = (id = 9) => String(queueMock.markRejected.mock.calls.find((c) => c[0] === id)?.[1] ?? '');

let now = T0;

beforeEach(() => {
  calls.log = [];
  live.orgId = 'org-a';
  live.userId = 'u1';
  live.stepUpOwed = false;
  scopeMock.liveOutboxScope.mockReset().mockImplementation(async () => ({ ...live }));
  for (const name of ['markSending', 'markOk', 'markFailed', 'markRejected', 'markHeld'] as const) {
    queueMock[name].mockReset().mockImplementation(async (id: number) => {
      calls.log.push(`${name}:${id}`);
    });
  }
  queueMock.listPending.mockReset();
  apiMock.api.mockReset();
  netMock.getNetworkStateAsync.mockResolvedValue({ isConnected: true, isInternetReachable: true });
  adjustSendGate.resetForTests();
  adjustSendGate.serverAnswered();
  resetAdjustRetryMarksForTests();
  resetAdjustOperationForTests();
  unconfirmedStock.resetForTests();
  now = T0;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const accept = () => noteSnapshotForAdjustIds({ acceptsAdjustOperationIds: true });

describe('the server does not announce ids: today’s request, byte for byte', () => {
  it.each([
    ['no snapshot answer yet this run', () => undefined],
    ['an answer without the field', () => noteSnapshotForAdjustIds({ serverTime: 'x' })],
    ['an answer that says false', () => noteSnapshotForAdjustIds({ acceptsAdjustOperationIds: false })],
  ])('%s: no id in the body, the row is not marked', async (_n, setup) => {
    setup();
    server({ post: () => ({ ok: true, quantityOnHand: 3 }) });
    pending([fresh()]);
    expect(await drainQueue()).toEqual({ ok: 1, failed: 0, rejected: 0 });
    expect(postBody()).toEqual(BODY);
    expect(postBody()).not.toHaveProperty('operationId');
    expect(queueMock.markSending).toHaveBeenCalledWith(9, { orgId: 'org-a', userId: 'u1' });
    expect(statusReads()).toHaveLength(0);
  });

  it('a lost answer still parks the row Not confirmed, never re-sent (today)', async () => {
    server({
      post: () => {
        throw new Error('Network request failed');
      },
    });
    pending([fresh()]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 0, rejected: 1 });
    expect(rejectedText()).toBe(unconfirmedQueuedAdjustMessage(adjustPayload()));
    expect(queueMock.markFailed).not.toHaveBeenCalled();
  });

  it('a row an older build may have sent (sends_open 1) is sent as today even when ids are accepted', async () => {
    accept();
    server({ post: () => ({ ok: true }) });
    pending([fresh({ sendsOpen: 1, status: 'failed' })]);
    await drainQueue();
    expect(postBody()).toEqual(BODY);
    expect(queueMock.markSending).toHaveBeenCalledWith(9, { orgId: 'org-a', userId: 'u1' });
  });
});

describe('the server announces ids: the first send', () => {
  beforeEach(accept);

  it('sends the row’s own key as operationId, and writes the id with the hand-off', async () => {
    server({ post: () => ({ ok: true, quantityOnHand: 1, operationId: KEY }) });
    pending([fresh()]);
    expect(await drainQueue()).toEqual({ ok: 1, failed: 0, rejected: 0 });
    expect(postBody()).toEqual({ ...BODY, operationId: KEY });
    expect(queueMock.markSending).toHaveBeenCalledWith(9, {
      orgId: 'org-a',
      userId: 'u1',
      mark: { keyed: { operationId: KEY, request: requestFingerprint('item-1', BODY) } },
    });
    expect(statusReads()).toHaveLength(0);
    expect(calls.log).toEqual(['markSending:9', `api:${POST_PATH}`, 'markOk:9']);
  });

  it('applied again (replayed: true): the row is done; no second post', async () => {
    server({ post: () => ({ ok: true, replayed: true, operationId: KEY, appliedAt: 't' }) });
    pending([fresh()]);
    expect(await drainQueue()).toEqual({ ok: 1, failed: 0, rejected: 0 });
    expect(posts()).toHaveLength(1);
    expect(serverAcceptsAdjustIds()).toBe(true);
  });

  it('a 2xx without the id echoed: written once, the row is done, and ids are no longer sent this run', async () => {
    server({ post: () => ({ ok: true, quantityOnHand: 1 }) });
    pending([fresh()]);
    expect(await drainQueue()).toEqual({ ok: 1, failed: 0, rejected: 0 });
    expect(serverAcceptsAdjustIds()).toBe(false);
    pending([fresh({ id: 10, idempotencyKey: KEY_2 })]);
    await drainQueue();
    expect(postBody(1)).toEqual(BODY);
  });

  it('409 idempotency_conflict: parked with its own sentence, nothing retried, nothing "not confirmed"', async () => {
    server({
      post: () => {
        throw httpError(409, { code: 'idempotency_conflict', details: { reason: 'idempotency_conflict' } });
      },
    });
    pending([fresh()]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 0, rejected: 1 });
    expect(rejectedText()).toBe(
      '\u22122 to Polo S (POLO-S): The server already holds a different change under the same reference, ' +
        'so this one was not sent again. Nothing was changed by it. ' +
        'Check the item’s history, and adjust again if the change is still needed.',
    );
    expect(queueMock.markFailed).not.toHaveBeenCalled();
  });

  it('503 busy: nothing written, the row stays queued and is sent again with the SAME id', async () => {
    server({
      post: () => {
        throw httpError(503, { code: 'busy', details: { reason: 'busy', retryable: true } });
      },
    });
    pending([fresh()]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 1, rejected: 0 });
    expect(queueMock.markFailed).toHaveBeenCalledTimes(1);
    expect(queueMock.markRejected).not.toHaveBeenCalled();
    // The next pass reads the row back as the queue holds it: 'failed', keyed.
    const stored = fresh({
      status: 'failed',
      sendsOpen: 1,
      attempts: 1,
      payload: adjustPayload({ operationId: KEY, operationRequest: requestFingerprint('item-1', BODY) }),
    });
    now += 10_000;
    server({ post: () => ({ ok: true, operationId: KEY }) });
    pending([stored]);
    expect(await drainQueue()).toEqual({ ok: 1, failed: 0, rejected: 0 });
    expect(postBody(1)).toEqual({ ...BODY, operationId: KEY });
    expect(statusReads()).toHaveLength(0);
  });

  it('the marked 503 (the database lacks the function): nothing written, the row stays queued with its id, never sent unkeyed', async () => {
    const marked = contextUnavailableBody();
    server({
      post: () => {
        throw httpError(503, { code: marked.error, details: marked.details });
      },
    });
    pending([fresh()]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 1, rejected: 0 });
    expect(postBody()).toEqual({ ...BODY, operationId: KEY });
    expect(queueMock.markFailed).toHaveBeenCalledTimes(1);
    expect(queueMock.markRejected).not.toHaveBeenCalled();
  });

  it.each([400, 422])('a %i refusal is terminal: Nothing was changed', async (status) => {
    server({
      post: () => {
        throw httpError(status, {}, 'Missing permission: stock:adjust');
      },
    });
    pending([fresh()]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 0, rejected: 1 });
    expect(rejectedText()).toBe(
      '\u22122 to Polo S (POLO-S): Missing permission: stock:adjust. Nothing was changed.',
    );
  });

  it.each([
    ['a network failure', () => new Error('Network request failed')],
    ['a timeout', () => new Error('The request timed out')],
    ['a 500', () => httpError(500)],
    ['a 502', () => httpError(502)],
  ])('%s after the hand-off: unknown outcome. Kept sending, NOT parked, gate closed, label raised', async (_n, make) => {
    const label = vi.spyOn(unconfirmedStock, 'recordUnconfirmed');
    server({
      post: () => {
        throw make();
      },
    });
    pending([fresh()]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 1, rejected: 0 });
    expect(queueMock.markFailed).not.toHaveBeenCalled();
    expect(queueMock.markRejected).not.toHaveBeenCalled();
    expect(queueMock.markOk).not.toHaveBeenCalled();
    expect(adjustSendGate.canSend()).toBe(false);
    expect(label).toHaveBeenCalledWith('item-1', expect.any(Number));
    expect(lostAnswerCount(KEY)).toBe(1);
  });
});

describe('two quick taps and one id per change', () => {
  it('two rows are sent with two different ids, as two adjustments', async () => {
    accept();
    server({ post: () => ({ ok: true }) });
    apiMock.api.mockImplementation(async (p: string, opts?: { onSend?: () => void; body?: { operationId?: string } }) => {
      calls.log.push(`api:${p}`);
      opts?.onSend?.();
      return { ok: true, operationId: opts?.body?.operationId };
    });
    pending([fresh(), fresh({ id: 10, idempotencyKey: KEY_2 })]);
    expect(await drainQueue()).toEqual({ ok: 2, failed: 0, rejected: 0 });
    expect(posts()).toHaveLength(2);
    expect(postBody(0)?.operationId).toBe(KEY);
    expect(postBody(1)?.operationId).toBe(KEY_2);
  });

  it('a keyed row whose request changed after its id was assigned is parked and never sent', async () => {
    accept();
    server({ post: () => ({ ok: true }) });
    pending([waiting({ payload: { ...waiting().payload, quantityChange: -5 } })]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 0, rejected: 1 });
    expect(apiMock.api).not.toHaveBeenCalled();
    expect(rejectedText()).toContain('no longer matches what was first sent');
  });
});

describe('the unknown outcome: ask the status route, then act', () => {
  beforeEach(accept);

  it('applied: the row is done, and there is NO second post', async () => {
    server({ status: () => ({ organizationId: 'org-a', outcome: 'applied', appliedAt: 't' }) });
    pending([waiting()]);
    expect(await drainQueue()).toEqual({ ok: 1, failed: 0, rejected: 0 });
    expect(posts()).toHaveLength(0);
    expect(queueMock.markSending).not.toHaveBeenCalled();
    expect(calls.log).toEqual([`api:${STATUS_PATH}`, 'markOk:9']);
  });

  it('the status read goes under the row’s own organization and account', async () => {
    live.orgId = 'org-b';
    server({ status: () => ({ organizationId: 'org-a', outcome: 'applied' }) });
    pending([waiting()]);
    await drainQueue();
    expect(apiMock.api).toHaveBeenCalledWith(STATUS_PATH, { orgId: 'org-a', asUserId: 'u1' });
  });

  it('an answer for another organization is not an answer', async () => {
    server({ status: () => ({ organizationId: 'org-z', outcome: 'applied' }) });
    pending([waiting()]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 1, rejected: 0 });
    expect(queueMock.markOk).not.toHaveBeenCalled();
    expect(posts()).toHaveLength(0);
  });

  it('none: posted again with the SAME id; the row is not re-marked as newly keyed', async () => {
    server({
      status: () => ({ organizationId: 'org-a', outcome: 'none' }),
      post: () => ({ ok: true, quantityOnHand: 1, operationId: KEY }),
    });
    pending([waiting()]);
    expect(await drainQueue()).toEqual({ ok: 1, failed: 0, rejected: 0 });
    expect(calls.log).toEqual([`api:${STATUS_PATH}`, 'markSending:9', `api:${POST_PATH}`, 'markOk:9']);
    expect(postBody()).toEqual({ ...BODY, operationId: KEY });
    expect(queueMock.markSending).toHaveBeenCalledWith(9, { orgId: 'org-a', userId: 'u1' });
  });

  it('none, then the server answers replayed (it committed after the status read): done', async () => {
    server({
      status: () => ({ organizationId: 'org-a', outcome: 'none' }),
      post: () => ({ ok: true, replayed: true, operationId: KEY }),
    });
    pending([waiting()]);
    expect(await drainQueue()).toEqual({ ok: 1, failed: 0, rejected: 0 });
  });

  it('none, then the post is lost again: still waiting, the same id, the count grows', async () => {
    server({
      status: () => ({ organizationId: 'org-a', outcome: 'none' }),
      post: () => {
        throw new Error('Network request failed');
      },
    });
    pending([waiting()]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 1, rejected: 0 });
    expect(queueMock.markFailed).not.toHaveBeenCalled();
    expect(queueMock.markRejected).not.toHaveBeenCalled();
    expect(lostAnswerCount(KEY)).toBe(1);
  });

  it.each([
    ['unavailable (503)', () => { throw httpError(503, { code: 'unavailable' }); }],
    ['a network failure', () => { throw new Error('Network request failed'); }],
    ['a 500', () => { throw httpError(500); }],
    ['an unreadable answer', () => ({ organizationId: 'org-a' })],
  ])('the status read is %s: keep the row, send nothing, try later', async (_n, answer) => {
    server({ status: answer });
    pending([waiting()]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 1, rejected: 0 });
    expect(posts()).toHaveLength(0);
    expect(queueMock.markSending).not.toHaveBeenCalled();
    expect(queueMock.markFailed).not.toHaveBeenCalled();
    expect(queueMock.markRejected).not.toHaveBeenCalled();
    expect(queueMock.markOk).not.toHaveBeenCalled();
    expect(lostAnswerCount(KEY)).toBe(1);
  });

  it('a status read that waits out its backoff is not asked again early', async () => {
    server({ status: () => { throw httpError(503); } });
    pending([waiting()]);
    await drainQueue();
    now += 500;
    await drainQueue();
    expect(statusReads()).toHaveLength(1);
    now += 5_000;
    await drainQueue();
    expect(statusReads()).toHaveLength(2);
  });

  it('a 429 on the status read is kept without counting toward the cap', async () => {
    server({ status: () => { throw httpError(429); } });
    pending([waiting()]);
    for (let i = 0; i < ADJUST_LOST_ANSWER_CAP + 3; i++) {
      now += 10 * 60_000;
      await drainQueue();
    }
    expect(queueMock.markRejected).not.toHaveBeenCalled();
    expect(lostAnswerCount(KEY)).toBe(0);
  });

  it('the cap: after ADJUST_LOST_ANSWER_CAP lost status reads the row is parked Not confirmed (a read that answered none is a post first)', async () => {
    server({ status: () => { throw httpError(503); } });
    pending([waiting()]);
    for (let i = 0; i < ADJUST_LOST_ANSWER_CAP - 1; i++) {
      now += 10 * 60_000;
      expect(await drainQueue()).toEqual({ ok: 0, failed: 1, rejected: 0 });
    }
    now += 10 * 60_000;
    expect(await drainQueue()).toEqual({ ok: 0, failed: 0, rejected: 1 });
    expect(rejectedText()).toBe(
      'Not confirmed: \u22122 to Polo S (POLO-S) was sent 12 times, but no answer came back, so it may or may ' +
        'not have been saved. Check the item’s on-hand quantity and history, and adjust again only if the change is missing.',
    );
  });

  it('the cap on lost posts: the status read is asked once more at the cap; none parks, applied deletes', async () => {
    let answer: 'none' | 'applied' = 'none';
    server({
      status: () => ({ organizationId: 'org-a', outcome: answer }),
      post: () => {
        throw new Error('Network request failed');
      },
    });
    pending([waiting()]);
    for (let i = 0; i < ADJUST_LOST_ANSWER_CAP; i++) {
      now += 10 * 60_000;
      adjustSendGate.serverAnswered();
      expect(await drainQueue()).toEqual({ ok: 0, failed: 1, rejected: 0 });
    }
    expect(posts()).toHaveLength(ADJUST_LOST_ANSWER_CAP);
    // At the cap: asked once, applied, so deleted, not parked.
    answer = 'applied';
    now += 10 * 60_000;
    adjustSendGate.serverAnswered();
    expect(await drainQueue()).toEqual({ ok: 1, failed: 0, rejected: 0 });
    expect(queueMock.markRejected).not.toHaveBeenCalled();
    expect(posts()).toHaveLength(ADJUST_LOST_ANSWER_CAP);
  });

  it('the cap on lost posts, the read says none: parked, and NOT posted a 13th time', async () => {
    server({
      status: () => ({ organizationId: 'org-a', outcome: 'none' }),
      post: () => {
        throw new Error('Network request failed');
      },
    });
    pending([waiting()]);
    for (let i = 0; i < ADJUST_LOST_ANSWER_CAP; i++) {
      now += 10 * 60_000;
      adjustSendGate.serverAnswered();
      await drainQueue();
    }
    now += 10 * 60_000;
    adjustSendGate.serverAnswered();
    expect(await drainQueue()).toEqual({ ok: 0, failed: 0, rejected: 1 });
    expect(posts()).toHaveLength(ADJUST_LOST_ANSWER_CAP);
    expect(rejectedText()).toContain('Not confirmed:');
    expect(rejectedText()).toContain('was sent 12 times');
  });

  it('the gate: after a lost answer nothing is asked or sent until the next pull answers', async () => {
    adjustSendGate.noAnswer();
    server({ status: () => ({ organizationId: 'org-a', outcome: 'applied' }) });
    pending([waiting()]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 0, rejected: 0 });
    expect(apiMock.api).not.toHaveBeenCalled();
  });

  it('a post answered 4xx after none is a refusal: Nothing was changed', async () => {
    server({
      status: () => ({ organizationId: 'org-a', outcome: 'none' }),
      post: () => {
        throw httpError(422, {}, 'That item is archived');
      },
    });
    pending([waiting()]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 0, rejected: 1 });
    expect(rejectedText()).toBe('\u22122 to Polo S (POLO-S): That item is archived. Nothing was changed.');
  });

  it('a post answered busy, 429 or the marked 503 leaves the row waiting (not failed: it may still have been applied)', async () => {
    for (const make of [
      () => httpError(503, { code: 'busy', details: { reason: 'busy' } }),
      () => httpError(429),
    ]) {
      queueMock.markFailed.mockClear();
      resetAdjustRetryMarksForTests();
      adjustSendGate.serverAnswered();
      server({
        status: () => ({ organizationId: 'org-a', outcome: 'none' }),
        post: () => {
          throw make();
        },
      });
      pending([waiting()]);
      now += 10 * 60_000;
      expect(await drainQueue()).toEqual({ ok: 0, failed: 1, rejected: 0 });
      expect(queueMock.markFailed).not.toHaveBeenCalled();
      expect(queueMock.markRejected).not.toHaveBeenCalled();
    }
  });

  it('refused before any write ADJUST_RETRY_CAP times on a row that may have been applied: parked Not confirmed, never "Nothing was changed"', async () => {
    server({
      status: () => ({ organizationId: 'org-a', outcome: 'none' }),
      post: () => {
        throw httpError(503, { code: 'busy', details: { reason: 'busy' } });
      },
    });
    pending([waiting()]);
    let last = { ok: 0, failed: 0, rejected: 0 };
    for (let i = 0; i < ADJUST_RETRY_CAP; i++) {
      now += 10 * 60_000;
      last = await drainQueue();
    }
    expect(last).toEqual({ ok: 0, failed: 0, rejected: 1 });
    expect(rejectedText()).toContain('Not confirmed:');
    expect(rejectedText()).not.toContain('Nothing was changed');
  });

  it('the account changed at the moment of sending: the waiting row is left exactly as it is', async () => {
    server({
      status: () => ({ organizationId: 'org-a', outcome: 'none' }),
      post: () => {
        throw new OutboxSessionChangedError();
      },
    });
    pending([waiting()]);
    await drainQueue();
    expect(queueMock.markHeld).not.toHaveBeenCalled();
    expect(queueMock.markFailed).not.toHaveBeenCalled();
    expect(queueMock.markRejected).not.toHaveBeenCalled();
  });
});

describe('restart with a stored attempt', () => {
  it('the server announces ids on the first pull: the stored attempt asks the status route first', async () => {
    // A new run: nothing learned yet.
    expect(serverAcceptsAdjustIds()).toBeNull();
    accept();
    server({ status: () => ({ organizationId: 'org-a', outcome: 'applied' }) });
    pending([waiting()]);
    expect(await drainQueue()).toEqual({ ok: 1, failed: 0, rejected: 0 });
    expect(posts()).toHaveLength(0);
  });

  it('the server does not announce ids: the stored attempt is parked Not confirmed and never sent', async () => {
    noteSnapshotForAdjustIds({});
    server({ post: () => ({ ok: true }) });
    pending([waiting()]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 0, rejected: 1 });
    expect(apiMock.api).not.toHaveBeenCalled();
    expect(rejectedText()).toBe(unconfirmedQueuedAdjustMessage(adjustPayload()));
  });

  it('the first pull gave no answer to the question (nothing learned): the stored attempt waits as it is, neither sent, asked about nor parked', async () => {
    expect(serverAcceptsAdjustIds()).toBeNull();
    server({ post: () => ({ ok: true }) });
    pending([waiting()]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 0, rejected: 0 });
    expect(apiMock.api).not.toHaveBeenCalled();
    expect(queueMock.markRejected).not.toHaveBeenCalled();
    expect(queueMock.markSending).not.toHaveBeenCalled();
  });

  it('a waiting row holds its scope: a later adjustment of the same account is not sent past it (they keep their order)', async () => {
    server({ post: () => ({ ok: true }) });
    pending([waiting(), fresh({ id: 10, idempotencyKey: KEY_2 })]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 0, rejected: 0 });
    expect(apiMock.api).not.toHaveBeenCalled();
  });

  it('no pull answered yet this run: the stored attempt is not sent and not asked about while the gate is closed', async () => {
    adjustSendGate.resetForTests();
    server({ post: () => ({ ok: true }) });
    pending([waiting()]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 0, rejected: 0 });
    expect(apiMock.api).not.toHaveBeenCalled();
  });

  it('queued more than 365 days ago and already sent: parked, never sent again', async () => {
    accept();
    server({ post: () => ({ ok: true }) });
    pending([waiting({ createdAt: T0 - OPERATION_RECORD_MAX_AGE_MS - 1 })]);
    expect(await drainQueue()).toEqual({ ok: 0, failed: 0, rejected: 1 });
    expect(apiMock.api).not.toHaveBeenCalled();
    expect(rejectedText()).toBe(
      'Not confirmed: \u22122 to Polo S (POLO-S) was queued more than a year ago and sent before, so it was not ' +
        'sent again and may or may not have been saved. Check the item’s on-hand quantity and history, and adjust ' +
        'again only if the change is missing.',
    );
  });
});

describe('a keyed row after the server stops announcing ids', () => {
  it('provably not written (failed): sent without the id, and the id is removed from the row', async () => {
    noteSnapshotForAdjustIds({});
    server({ post: () => ({ ok: true }) });
    const row = waiting({ status: 'failed' });
    pending([row]);
    expect(await drainQueue()).toEqual({ ok: 1, failed: 0, rejected: 0 });
    expect(postBody()).toEqual(BODY);
    expect(queueMock.markSending).toHaveBeenCalledWith(9, { orgId: 'org-a', userId: 'u1', mark: { strip: true } });
  });
});

describe('the wiring', () => {
  const src = (f: string) => readFileSync(path.join(__dirname, f), 'utf8');

  it('sync.ts learns the capability from the first page and the later pages of every snapshot', () => {
    const sync = src('sync.ts');
    expect(sync.match(/noteSnapshotForAdjustIds\(/g)?.length).toBe(2);
    expect(sync).toMatch(/snap = await api<SnapshotResponse>[\s\S]{0,400}noteSnapshotForAdjustIds\(snap\)/);
    expect(sync).toMatch(/page = await api<SnapshotResponse>[\s\S]{0,400}noteSnapshotForAdjustIds\(page\)/);
  });

  it('nothing but markSending writes an adjust payload (the request a row stands for never changes)', () => {
    for (const f of ['queue.ts', 'sync.ts', 'db.ts', 'adjust-outbox.ts', 'item-adjust.ts']) {
      const code = src(f)
        .split('\n')
        .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//'))
        .join('\n');
      const writes = code.match(/payload_json\s*=/g) ?? [];
      expect(writes.length, f).toBe(f === 'queue.ts' ? 2 : 0);
    }
  });

  it('queuedAdjustPayload does not carry an id: the key is the row’s own', () => {
    const p = queuedAdjustPayload({
      itemId: 'item-1',
      body: { quantityChange: 1, reasonCode: 'found' },
      queuedAt: 1,
    });
    expect(p).not.toHaveProperty('operationId');
  });
});
