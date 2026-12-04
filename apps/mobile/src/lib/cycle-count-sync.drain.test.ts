import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { endAccountEpoch } from './account-epoch';
import { cycleCountSync } from './cycle-count-sync';
import { setMonotonicClockForTests } from './monotonic-clock';
import { OutboxSessionChangedError, REPLACED_BY_LATER_COUNT } from './outbox-scope';
import {
  PARKED_NOT_A_MEMBER,
  PARKED_SENT_NOT_CONFIRMED,
  PARKED_SERVER_REFUSED,
} from './parked-access-words';
import {
  beginSetUpRead,
  keptRefusalCountForTests,
  noteServerReadUser,
  recordMembershipInputs,
  REMOVAL_CONFIRM_AFTER_MS,
  resetSetUpInputsForTests,
} from './set-up-inputs';
import { requestSyncBadgeRecount, syncBadgeState } from './sync-badge';

/**
 * The cycle-count drain (engine 2), EXECUTED — the twin of sync.drain.test.ts.
 *
 * S4a: both drains send each row under the organization it was queued in, and
 * only while the live session is the account that queued it, checked before
 * EACH send. The same predicate (outbox-scope.ts outboxSendDecision) serves
 * both engines; this file proves engine 2 actually applies it.
 *
 * Only the engine's collaborators are faked (the SQLite cache, api(), the
 * network, the session); the engine's own loop runs as shipped.
 */

vi.mock('react-native', () => ({
  AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
}));

const netMock = vi.hoisted(() => ({
  getNetworkStateAsync: vi.fn(async () => ({ isConnected: true, isInternetReachable: true })),
  addNetworkStateListener: vi.fn(() => ({ remove: vi.fn() })),
}));
vi.mock('expo-network', () => netMock);

const calls = vi.hoisted(() => ({ log: [] as string[] }));

type Row = {
  id: number;
  kind: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  attempts: number;
  lastAttemptAt: number | null;
  status: string;
  organizationId: string | null;
  userId: string | null;
  /** What its sends were answered (cycle-count-cache outboxQueued). */
  sendsOpen?: number | null;
  sendsRefused?: number | null;
  /** Backoff elapsed (cycle-count-cache outboxQueued). */
  due: boolean;
};

const cacheMock = vi.hoisted(() => ({
  rows: [] as unknown[],
  outboxQueued: vi.fn(),
  outboxAck: vi.fn(),
  outboxBumpFailure: vi.fn(),
  outboxMarkSending: vi.fn(),
  outboxReject: vi.fn(),
  totalPendingCount: vi.fn(async () => 1),
}));
vi.mock('./cycle-count-cache', () => cacheMock);

const queueMock = vi.hoisted(() => ({
  countRejected: vi.fn(async () => 0),
  countUnconfirmedAdjust: vi.fn(async () => 0),
  markHeld: vi.fn(),
}));
vi.mock('./queue', () => queueMock);

const apiMock = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('./api', () => apiMock);

vi.mock('./account-disabled-state', () => ({ getAccountDisabled: () => false }));

const live = vi.hoisted(() => ({
  orgId: 'org-live' as string | null,
  userId: 'u1' as string | null,
  /** The session still owes its authenticator code (docket S43b). */
  stepUpOwed: false,
}));
vi.mock('./session-scope', () => ({ liveOutboxScope: vi.fn(async () => ({ ...live })) }));

function countRow(
  id: number,
  lineId: string,
  owner: { org: string | null; user: string | null },
): Row {
  return {
    id,
    kind: 'record_count',
    idempotencyKey: `k${id}`,
    payload: { cycleCountId: 'cc1', lineId, countedQuantity: 5 },
    attempts: 0,
    lastAttemptAt: null,
    status: 'pending',
    organizationId: owner.org,
    userId: owner.user,
    due: true,
  };
}

beforeEach(() => {
  calls.log = [];
  live.orgId = 'org-live';
  live.userId = 'u1';
  live.stepUpOwed = false;
  cacheMock.outboxQueued.mockReset().mockImplementation(async () => cacheMock.rows);
  for (const name of [
    'outboxAck',
    'outboxBumpFailure',
    'outboxMarkSending',
    'outboxReject',
  ] as const) {
    cacheMock[name].mockReset().mockImplementation(async (id: number) => {
      calls.log.push(`${name}:${id}`);
    });
  }
  queueMock.markHeld.mockReset().mockImplementation(async (id: number) => {
    calls.log.push(`markHeld:${id}`);
  });
  apiMock.api.mockReset().mockImplementation(async (path: string) => {
    calls.log.push(`api:${path}`);
  });
});

const recordPath = (lineId: string) => `/api/v1/cycle-counts/cc1/lines/${lineId}/record`;

describe('CycleCountSyncEngine drain — own org, own account, per row (S4a)', () => {
  it('a row queued in org A is sent with org A while org B is the active workspace', async () => {
    live.orgId = 'org-b';
    cacheMock.rows = [countRow(1, 'l1', { org: 'org-a', user: 'u1' })];

    await cycleCountSync.forceSync();

    expect(apiMock.api).toHaveBeenCalledWith(
      recordPath('l1'),
      expect.objectContaining({ orgId: 'org-a', asUserId: 'u1' }),
    );
    expect(calls.log).toEqual(['outboxMarkSending:1', `api:${recordPath('l1')}`, 'outboxAck:1']);
  });

  it("a row counted by U1 is HELD under U2's session: not sent, not failed, not rejected, not touched", async () => {
    live.userId = 'u2';
    cacheMock.rows = [countRow(1, 'l1', { org: 'org-a', user: 'u1' })];

    await cycleCountSync.forceSync();

    expect(apiMock.api).not.toHaveBeenCalled();
    expect(calls.log).toEqual([]);
  });

  it('a session change BETWEEN two rows of one drain stops the second row', async () => {
    apiMock.api.mockImplementation(async (path: string) => {
      calls.log.push(`api:${path}`);
      live.userId = 'u2'; // signed out / another account, mid-drain
    });
    cacheMock.rows = [
      countRow(1, 'l1', { org: 'org-a', user: 'u1' }),
      countRow(2, 'l2', { org: 'org-a', user: 'u1' }),
    ];

    await cycleCountSync.forceSync();

    expect(calls.log).toEqual(['outboxMarkSending:1', `api:${recordPath('l1')}`, 'outboxAck:1']);
    expect(apiMock.api).not.toHaveBeenCalledWith(recordPath('l2'), expect.anything());
  });

  it('a legacy row is sent under the live context and stamped with it at its first send', async () => {
    cacheMock.rows = [countRow(1, 'l1', { org: null, user: null })];

    await cycleCountSync.forceSync();

    expect(cacheMock.outboxMarkSending).toHaveBeenCalledWith(1, {
      orgId: 'org-live',
      userId: 'u1',
    });
    expect(apiMock.api).toHaveBeenCalledWith(
      recordPath('l1'),
      expect.objectContaining({ orgId: 'org-live', asUserId: 'u1' }),
    );
  });

  it('api() refusing because the account changed at the moment of sending puts the row back, unfailed', async () => {
    apiMock.api.mockImplementation(async (path: string) => {
      calls.log.push(`api:${path}`);
      throw new OutboxSessionChangedError();
    });
    cacheMock.rows = [countRow(1, 'l1', { org: 'org-a', user: 'u1' })];

    await cycleCountSync.forceSync();

    expect(calls.log).toEqual(['outboxMarkSending:1', `api:${recordPath('l1')}`, 'markHeld:1']);
  });

  // docket B10, integrator decision 3 (the twin of sync.drain.test.ts): a
  // count with no workspace of its own used to be sent with the live one even
  // when that was null, so api() sent no X-Organization-Id and the server
  // recorded it in the account's default organization.
  it("a count with no workspace of its own is HELD while the account's own is unknown, then sent under it once saved", async () => {
    live.orgId = null;
    cacheMock.rows = [
      countRow(1, 'l1', { org: null, user: null }), // an older build's
      countRow(2, 'l2', { org: null, user: 'u1' }), // queued before any workspace was saved
    ];

    await cycleCountSync.forceSync();

    expect(apiMock.api).not.toHaveBeenCalled();
    // Not marked sending, bumped or rejected: still pending for the next pass.
    expect(calls.log).toEqual([]);

    live.orgId = 'org-own'; // this account's workspace load saved its choice
    await cycleCountSync.forceSync();

    expect(cacheMock.outboxMarkSending).toHaveBeenCalledWith(1, { orgId: 'org-own', userId: 'u1' });
    expect(cacheMock.outboxMarkSending).toHaveBeenCalledWith(2, { orgId: 'org-own', userId: 'u1' });
    expect(apiMock.api).toHaveBeenCalledWith(
      recordPath('l1'),
      expect.objectContaining({ orgId: 'org-own', asUserId: 'u1' }),
    );
    expect(apiMock.api).toHaveBeenCalledWith(
      recordPath('l2'),
      expect.objectContaining({ orgId: 'org-own', asUserId: 'u1' }),
    );
  });

  it('a count with its own workspace is not held: it goes under that one while the live one is unknown', async () => {
    live.orgId = null;
    cacheMock.rows = [countRow(1, 'l1', { org: 'org-a', user: 'u1' })];

    await cycleCountSync.forceSync();

    expect(apiMock.api).toHaveBeenCalledWith(
      recordPath('l1'),
      expect.objectContaining({ orgId: 'org-a', asUserId: 'u1' }),
    );
  });

  it("a superseded row is acked when it is the live account's, parked (never deleted) when it is another's", async () => {
    // Two lines, each with an older row and a newer one (ids are monotonic).
    cacheMock.rows = [
      countRow(1, 'l1', { org: 'org-a', user: 'u1' }), // own, superseded by 3
      countRow(2, 'l2', { org: 'org-a', user: 'u9' }), // another account's, superseded by 4
      countRow(3, 'l1', { org: 'org-a', user: 'u1' }),
      countRow(4, 'l2', { org: 'org-a', user: 'u1' }),
    ];

    await cycleCountSync.forceSync();

    expect(cacheMock.outboxAck).toHaveBeenCalledWith(1);
    expect(cacheMock.outboxAck).not.toHaveBeenCalledWith(2);
    expect(cacheMock.outboxReject).toHaveBeenCalledWith(2, REPLACED_BY_LATER_COUNT);
  });
});

/**
 * docket S43b. While the session still owes its authenticator code the count
 * outbox is left exactly as it is: no count is sent, and no superseded row is
 * acked or parked. The first drain after the code does both.
 */
describe('a session that still owes its authenticator code: the count outbox waits', () => {
  it('a queued count is not sent, not failed, not rejected, not stamped', async () => {
    live.stepUpOwed = true;
    cacheMock.rows = [countRow(1, 'l1', { org: 'org-a', user: 'u1' })];

    await cycleCountSync.forceSync();

    expect(apiMock.api).not.toHaveBeenCalled();
    expect(calls.log).toEqual([]);
  });

  it('a legacy count is not adopted, and a superseded one is neither acked nor parked', async () => {
    live.stepUpOwed = true;
    cacheMock.rows = [
      countRow(1, 'l1', { org: 'org-a', user: 'u1' }),
      countRow(2, 'l1', { org: 'org-a', user: 'u1' }),
      countRow(3, 'l2', { org: 'org-a', user: 'u2' }),
      countRow(4, 'l2', { org: 'org-a', user: 'u1' }),
      countRow(5, 'l3', { org: null, user: null }),
    ];

    await cycleCountSync.forceSync();

    expect(apiMock.api).not.toHaveBeenCalled();
    expect(calls.log).toEqual([]);
  });

  it('once the code is entered, the same drain settles and sends them', async () => {
    live.stepUpOwed = true;
    cacheMock.rows = [
      countRow(1, 'l1', { org: 'org-a', user: 'u1' }),
      countRow(2, 'l1', { org: 'org-a', user: 'u1' }),
    ];
    await cycleCountSync.forceSync();
    expect(calls.log).toEqual([]);

    live.stepUpOwed = false;
    await cycleCountSync.forceSync();
    expect(calls.log).toEqual([
      'outboxAck:1',
      'outboxMarkSending:2',
      `api:${recordPath('l1')}`,
      'outboxAck:2',
    ]);
  });
});

describe('newest-wins sees rows still in retry backoff (S4 review, pre-existing)', () => {
  it('an older count in backoff is superseded by the correction behind it, never sent after it', async () => {
    // Row 1 (the 5) failed and is backing off; row 2 (the 7) was queued while
    // row 1 was in flight. Judged among due rows only, row 1 was invisible:
    // the 7 was sent and acked, then the 5 was sent on its own.
    cacheMock.rows = [
      { ...countRow(1, 'l1', { org: 'org-a', user: 'u1' }), status: 'failed', attempts: 3, due: false },
      countRow(2, 'l1', { org: 'org-a', user: 'u1' }),
    ];

    await cycleCountSync.forceSync();

    expect(calls.log).toEqual([
      'outboxAck:1', // superseded without being sent
      'outboxMarkSending:2',
      `api:${recordPath('l1')}`,
      'outboxAck:2',
    ]);
  });

  it('the newest row of a line is not sent before its own backoff has elapsed', async () => {
    cacheMock.rows = [
      countRow(1, 'l1', { org: 'org-a', user: 'u1' }), // older, due: superseded all the same
      { ...countRow(2, 'l1', { org: 'org-a', user: 'u1' }), status: 'failed', attempts: 2, due: false },
      countRow(3, 'l2', { org: 'org-a', user: 'u1' }),
    ];

    await cycleCountSync.forceSync();

    expect(calls.log).toEqual([
      'outboxAck:1',
      'outboxMarkSending:3',
      `api:${recordPath('l2')}`,
      'outboxAck:3',
    ]);
  });
});

describe('forceSync waits for a drain already running (the sign-out recount depends on it)', () => {
  it('does not resolve until the in-flight drain has finished', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    apiMock.api.mockImplementationOnce(async (path: string) => {
      calls.log.push(`api:${path}`);
      await gate;
    });
    cacheMock.rows = [countRow(1, 'l1', { org: 'org-a', user: 'u1' })];

    const first = cycleCountSync.forceSync();
    await vi.waitFor(() => expect(calls.log).toContain(`api:${recordPath('l1')}`));

    let secondDone = false;
    const second = cycleCountSync.forceSync().then(() => {
      secondDone = true;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(secondDone).toBe(false);

    release();
    await Promise.all([first, second]);
    expect(secondDone).toBe(true);
    expect(calls.log.indexOf('outboxAck:1')).toBeGreaterThan(-1);
  });
});

describe('the record body says when the count was taken (server 0369)', () => {
  // The engine passes a body FACTORY (clientSentAt is stamped as the request
  // leaves, after the bearer is resolved), which api() calls just before send.
  const sentBody = () => {
    const body = (apiMock.api.mock.calls[0]?.[1] as { body: unknown } | undefined)?.body;
    return (typeof body === 'function' ? (body as () => unknown)() : body) as
      | Record<string, unknown>
      | undefined;
  };

  it('hands api() a body factory, not a body stamped before the send', async () => {
    cacheMock.rows = [countRow(1, 'l1', { org: 'org-a', user: 'u1' })];
    await cycleCountSync.forceSync();
    const body = (apiMock.api.mock.calls[0]?.[1] as { body: unknown } | undefined)?.body;
    expect(typeof body).toBe('function');
  });

  it('a row stamped at enqueue sends its capturedAt and a fresh clientSentAt', async () => {
    const row = countRow(1, 'l1', { org: 'org-a', user: 'u1' });
    row.payload = { ...row.payload, capturedAt: '2026-09-24T14:20:00.000Z' };
    (row as Row & { createdAt: number }).createdAt = Date.parse('2026-09-24T14:20:00.000Z');
    cacheMock.rows = [row];

    const before = Date.now();
    await cycleCountSync.forceSync();

    const body = sentBody();
    expect(body?.capturedAt).toBe('2026-09-24T14:20:00.000Z');
    expect(Date.parse(String(body?.clientSentAt))).toBeGreaterThanOrEqual(before);
    expect(body?.countedQuantity).toBe(5);
  });

  it('a row queued before the field existed falls back to its created_at', async () => {
    const row = countRow(1, 'l1', { org: 'org-a', user: 'u1' });
    (row as Row & { createdAt: number }).createdAt = Date.parse('2026-09-24T09:15:00.000Z');
    cacheMock.rows = [row];

    await cycleCountSync.forceSync();

    const body = sentBody();
    expect(body?.capturedAt).toBe('2026-09-24T09:15:00.000Z');
    expect(typeof body?.clientSentAt).toBe('string');
  });
});

describe('the snapshot the header badge reads', () => {
  it('carries the not-confirmed adjustments apart from the rest of the rejected record', async () => {
    cacheMock.rows = [];
    queueMock.countRejected.mockResolvedValueOnce(3);
    queueMock.countUnconfirmedAdjust.mockResolvedValueOnce(1);

    await cycleCountSync.refreshPendingCount();

    expect(cycleCountSync.snapshot()).toMatchObject({ rejectedCount: 3, unconfirmedCount: 1 });
  });
});

/**
 * The badge's counts follow a sign-in and the other drain (sync-badge.ts):
 * sync.ts asks for a new count when a sync starts and ends, and the engine
 * answers while it runs. Before, the counts were read only on the engine's
 * own turns, so right after a sign-in the badge kept the signed-out count
 * (nothing) and said "All synced" over the account's queued changes.
 */
describe('the badge counts again when the other drain asks', () => {
  /** What the badge says from the engine's snapshot now. */
  const label = () => syncBadgeState(cycleCountSync.snapshot()).label;
  /** The live account's queued rows, as totalPendingCount counts them. */
  const queuedFor: Record<string, number> = {};
  /** Start the engine and let its first turn (and any turn still running) finish. */
  const startSettled = async () => {
    cycleCountSync.start();
    await cycleCountSync.forceSync();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  beforeEach(() => {
    cacheMock.rows = [];
    for (const key of Object.keys(queuedFor)) delete queuedFor[key];
    cacheMock.totalPendingCount.mockReset().mockImplementation(async () => {
      return live.userId ? (queuedFor[live.userId] ?? 0) : 0;
    });
  });

  afterEach(() => {
    cycleCountSync.stop();
    cacheMock.totalPendingCount.mockReset().mockImplementation(async () => 1);
  });

  it('after a sign-in with two changes queued for the account: "2 pending", not "All synced"', async () => {
    live.userId = null;
    queuedFor.u1 = 2;
    await startSettled();
    expect(label()).toBe('All synced');

    // u1 signs in; the sync useSync starts asks for a count first.
    live.userId = 'u1';
    requestSyncBadgeRecount();
    await vi.waitFor(() => expect(label()).toBe('2 pending'));
  });

  it('after the other drain sent the rows: "All synced" again', async () => {
    queuedFor.u1 = 1;
    await startSettled();
    expect(label()).toBe('1 pending');

    queuedFor.u1 = 0;
    requestSyncBadgeRecount();
    await vi.waitFor(() => expect(label()).toBe('All synced'));
  });

  it('a count that cannot be read keeps the last one and throws nothing out of the request', async () => {
    queuedFor.u1 = 3;
    await startSettled();
    expect(label()).toBe('3 pending');

    cacheMock.totalPendingCount.mockRejectedValueOnce(new Error('database is locked'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(() => requestSyncBadgeRecount()).not.toThrow();
      await vi.waitFor(() => expect(warn).toHaveBeenCalled());
      expect(label()).toBe('3 pending');
    } finally {
      warn.mockRestore();
    }
  });

  it('a burst of five requests costs at most two counts, and the label ends with the newest value', async () => {
    queuedFor.u1 = 1;
    await startSettled();
    cacheMock.totalPendingCount.mockClear();

    queuedFor.u1 = 2;
    requestSyncBadgeRecount(); // the first count starts, and reads 2
    queuedFor.u1 = 5; // a change queued while it runs
    for (let i = 0; i < 4; i += 1) requestSyncBadgeRecount();
    await vi.waitFor(() => expect(label()).toBe('5 pending'));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(cacheMock.totalPendingCount).toHaveBeenCalledTimes(2);
    expect(label()).toBe('5 pending');
  });

  it('when the signed-in account changes, the count of the account that left goes at once: Syncing… until the new one is read', async () => {
    queuedFor.u1 = 3;
    await startSettled();
    expect(label()).toBe('3 pending');

    live.userId = 'u2';
    queuedFor.u2 = 2;
    endAccountEpoch();
    expect(cycleCountSync.snapshot()).toMatchObject({
      status: 'syncing',
      pendingCount: 0,
      rejectedCount: 0,
      unconfirmedCount: 0,
      lastError: null,
      lastSyncAt: null,
    });
    expect(label()).toBe('Syncing…');
    await vi.waitFor(() => expect(label()).toBe('2 pending'));
  });

  it('after a sign-out the label never shows the account that left', async () => {
    queuedFor.u1 = 3;
    await startSettled();
    live.userId = null;
    endAccountEpoch();
    expect(label()).toBe('Syncing…');
    await vi.waitFor(() => expect(label()).toBe('All synced'));
  });

  it('a count read for the previous account that lands after the change is never shown', async () => {
    queuedFor.u1 = 3;
    await startSettled();
    const seen: string[] = [];
    const off = cycleCountSync.subscribe((snap) => seen.push(syncBadgeState(snap).label));
    try {
      let answerLate!: (n: number) => void;
      cacheMock.totalPendingCount.mockImplementationOnce(
        () =>
          new Promise<number>((resolve) => {
            answerLate = resolve;
          }),
      );
      requestSyncBadgeRecount(); // reads u1's count; its answer is held
      live.userId = 'u2';
      queuedFor.u2 = 1;
      endAccountEpoch();
      answerLate(7); // u1's count, after u2 signed in
      await vi.waitFor(() => expect(label()).toBe('1 pending'));
      expect(seen).not.toContain('7 pending');
    } finally {
      off();
    }
  });

  it('a stopped engine is not asked', async () => {
    await startSettled();
    cycleCountSync.stop();
    cacheMock.totalPendingCount.mockClear();
    requestSyncBadgeRecount();
    endAccountEpoch();
    await Promise.resolve();
    expect(cacheMock.totalPendingCount).not.toHaveBeenCalled();
  });
});

/**
 * A queued clear (B4a): what the count screen queues for an emptied box, so
 * the line is uncounted on the server as the web count screen leaves it. It
 * rides the count outbox as a record_count row with `clear: true` and no
 * count (cycle-count-clear.ts).
 */
describe('a queued clear of a line (B4a)', () => {
  const own = { org: 'org-a', user: 'u1' };
  const clearPath = (lineId: string) => `/api/v1/cycle-counts/cc1/lines/${lineId}/clear`;
  const clearRow = (id: number, lineId: string): Row => ({
    ...countRow(id, lineId, own),
    payload: { cycleCountId: 'cc1', lineId, clear: true },
  });

  it('is sent to the clear route with no body, under the org and account it was queued in, then acked', async () => {
    live.orgId = 'org-b';
    cacheMock.rows = [clearRow(1, 'l1')];

    await cycleCountSync.forceSync();

    expect(apiMock.api).toHaveBeenCalledTimes(1);
    const [path, opts] = apiMock.api.mock.calls[0] as [string, Record<string, unknown>];
    expect(path).toBe(clearPath('l1'));
    expect(opts).toMatchObject({ method: 'POST', orgId: 'org-a', asUserId: 'u1' });
    expect(opts.body).toBeUndefined();
    expect(calls.log).toEqual(['outboxMarkSending:1', `api:${clearPath('l1')}`, 'outboxAck:1']);
  });

  it('takes its turn with the line counts: the newest edit of each line is the one sent', async () => {
    cacheMock.rows = [
      countRow(1, 'l1', own), // a count of l1, then the box emptied
      clearRow(2, 'l1'),
      clearRow(3, 'l2'), // l2 emptied, then counted again
      countRow(4, 'l2', own),
    ];

    await cycleCountSync.forceSync();

    expect(calls.log).toEqual([
      'outboxAck:1',
      'outboxAck:3',
      'outboxMarkSending:2',
      `api:${clearPath('l1')}`,
      'outboxAck:2',
      'outboxMarkSending:4',
      `api:${recordPath('l2')}`,
      'outboxAck:4',
    ]);
  });

  it('a 404 with no code (the route not deployed yet) keeps it for another try; a refusal with a code parks it', async () => {
    cacheMock.rows = [clearRow(1, 'l1')];
    apiMock.api.mockImplementationOnce(async (path: string) => {
      calls.log.push(`api:${path}`);
      throw Object.assign(new Error('That is not available on this version of the app.'), {
        status: 404,
      });
    });
    await cycleCountSync.forceSync();
    expect(calls.log).toEqual([
      'outboxMarkSending:1',
      `api:${clearPath('l1')}`,
      'outboxBumpFailure:1',
    ]);

    calls.log = [];
    apiMock.api.mockImplementationOnce(async (path: string) => {
      calls.log.push(`api:${path}`);
      throw Object.assign(new Error('Line not found or no longer editable. Reload the count.'), {
        status: 404,
        code: 'not_found',
      });
    });
    await cycleCountSync.forceSync();
    expect(calls.log).toEqual(['outboxMarkSending:1', `api:${clearPath('l1')}`, 'outboxReject:1']);
  });

  /**
   * docket B10 merged with B4a: a clear travels as a count does, so it obeys
   * the same owner rules. A clear queued before any workspace was saved has
   * no workspace of its own: it is held while this account's own workspace
   * is unknown, never sent with no workspace header (on main it was, with
   * orgId null), and goes under that workspace once saved.
   */
  it("with no workspace of its own, is HELD while the account's own is unknown, then sent under it once saved", async () => {
    live.orgId = null;
    cacheMock.rows = [{ ...clearRow(1, 'l1'), organizationId: null }];

    await cycleCountSync.forceSync();

    expect(apiMock.api).not.toHaveBeenCalled();
    // Not marked sending, bumped or rejected: still pending for the next pass.
    expect(calls.log).toEqual([]);

    live.orgId = 'org-own'; // this account's workspace load saved its choice
    await cycleCountSync.forceSync();

    expect(cacheMock.outboxMarkSending).toHaveBeenCalledWith(1, { orgId: 'org-own', userId: 'u1' });
    expect(apiMock.api).toHaveBeenCalledTimes(1);
    expect(apiMock.api).toHaveBeenCalledWith(
      clearPath('l1'),
      expect.objectContaining({ method: 'POST', orgId: 'org-own', asUserId: 'u1' }),
    );
    expect(calls.log).toEqual(['outboxMarkSending:1', `api:${clearPath('l1')}`, 'outboxAck:1']);
  });

  it("another account's queued clear is HELD: never sent under this account, nor while nobody is signed in", async () => {
    cacheMock.rows = [{ ...clearRow(1, 'l1'), userId: 'u9' }];

    await cycleCountSync.forceSync();
    live.userId = null;
    await cycleCountSync.forceSync();

    expect(apiMock.api).not.toHaveBeenCalled();
    expect(calls.log).toEqual([]);
  });

  // An update rolled back while a clear waits on a phone: the older build
  // does not know `clear` and reads the row as a count. Its count rule, the
  // one below since the first offline count engine, finds no number and
  // keeps the row waiting; nothing reaches the server as a count of 0.
  it('a build that does not know clears keeps the row waiting, never sending it as a count of 0', async () => {
    // The row as that build reads it: the ids, and no count.
    cacheMock.rows = [{ ...countRow(1, 'l1', own), payload: { cycleCountId: 'cc1', lineId: 'l1' } }];

    await cycleCountSync.forceSync();

    expect(apiMock.api).not.toHaveBeenCalled();
    expect(calls.log).toEqual(['outboxMarkSending:1', 'outboxBumpFailure:1']);
  });
});

describe('Restart now pauses the count drain (B44)', () => {
  it('stops before the next row, and whenIdle waits for the drain running', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    apiMock.api.mockImplementationOnce(async (path: string) => {
      calls.log.push(`api:${path}`);
      await gate;
    });
    const owner = { org: 'org-a', user: 'u1' };
    cacheMock.rows = [countRow(1, 'l1', owner), countRow(2, 'l2', owner), countRow(3, 'l3', owner)];

    const drain = cycleCountSync.forceSync();
    await vi.waitFor(() => expect(calls.log).toContain(`api:${recordPath('l1')}`));
    const resume = cycleCountSync.pauseForRestart();
    try {
      let idle = false;
      const waiting = cycleCountSync.whenIdle().then(() => {
        idle = true;
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(idle).toBe(false);
      release();
      await Promise.all([drain, waiting]);
      expect(idle).toBe(true);
      // The first count went; the two behind it were never marked sending.
      expect(calls.log).toEqual(['outboxMarkSending:1', `api:${recordPath('l1')}`, 'outboxAck:1']);

      // Paused, a forced drain sends nothing.
      calls.log = [];
      await cycleCountSync.forceSync();
      expect(calls.log).toEqual([]);
    } finally {
      resume();
    }

    // Resumed (a restart that did not happen), the rest go.
    cacheMock.rows = [countRow(2, 'l2', owner), countRow(3, 'l3', owner)];
    await cycleCountSync.forceSync();
    expect(calls.log).toEqual([
      'outboxMarkSending:2',
      `api:${recordPath('l2')}`,
      'outboxAck:2',
      'outboxMarkSending:3',
      `api:${recordPath('l3')}`,
      'outboxAck:3',
    ]);
  });
});

/**
 * Authenticator set-up (set-up-inputs.ts, drain-failure.ts): a count the
 * server refuses while its workspace requires an authenticator the account
 * has not set up is kept for another try, never parked, and held while its
 * own workspace owes set-up: not sent, and not settled.
 */
describe('a queued count waits while an authenticator is being set up', () => {
  const refusal = () =>
    Object.assign(
      new Error('Multi-factor authentication required. Enroll in MFA before performing this action.'),
      { status: 403, code: 'forbidden', details: { reason: 'mfa_required' } },
    );

  beforeEach(() => resetSetUpInputsForTests());
  afterEach(() => resetSetUpInputsForTests());

  it('a refused count is kept for another try (backoff), never parked', async () => {
    apiMock.api.mockImplementation(async (path: string) => {
      calls.log.push(`api:${path}`);
      throw refusal();
    });
    cacheMock.rows = [countRow(1, 'l1', { org: 'org-a', user: 'u1' })];

    await cycleCountSync.forceSync();

    expect(calls.log).toEqual(['outboxMarkSending:1', `api:${recordPath('l1')}`, 'outboxBumpFailure:1']);
    expect(cacheMock.outboxReject).not.toHaveBeenCalled();
  });

  it('held while its own workspace owes set-up: not sent, and a superseded one is not settled', async () => {
    recordMembershipInputs(
      'u1',
      [{ organizationId: 'org-a', role: 'staff', organization: { name: 'A', mfa_policy: 'all_required' } }],
      beginSetUpRead(),
    );
    noteServerReadUser({ id: 'u1', factors: [] });
    live.orgId = 'org-b';
    cacheMock.rows = [
      countRow(1, 'l1', { org: 'org-a', user: 'u1' }),
      countRow(2, 'l1', { org: 'org-a', user: 'u1' }),
    ];

    await cycleCountSync.forceSync();
    expect(apiMock.api).not.toHaveBeenCalled();
    expect(calls.log).toEqual([]);

    // An authenticator is set up: the same drain settles and sends, once.
    noteServerReadUser({ id: 'u1', factors: [{ status: 'verified' }] });
    await cycleCountSync.forceSync();
    expect(calls.log).toEqual([
      'outboxAck:1',
      'outboxMarkSending:2',
      `api:${recordPath('l1')}`,
      'outboxAck:2',
    ]);
  });
});

describe('a count line refused with module_disabled, and the mark of a row that leaves', () => {
  beforeEach(() => resetSetUpInputsForTests());
  afterEach(() => resetSetUpInputsForTests());

  it('403 module_disabled with no details.reason is final at once: parked, no check', async () => {
    apiMock.api.mockImplementation(async (path: string) => {
      calls.log.push(`api:${path}`);
      throw Object.assign(new Error('Module not enabled for this organization: cycle_counts'), {
        status: 403,
        code: 'module_disabled',
      });
    });
    cacheMock.rows = [countRow(1, 'l1', { org: 'org-a', user: 'u1' })];
    await cycleCountSync.forceSync();
    expect(calls.log).toEqual(['outboxMarkSending:1', `api:${recordPath('l1')}`, 'outboxReject:1']);
    expect(keptRefusalCountForTests()).toBe(0);
  });

  it('a kept count that then lands, or is parked, takes its mark with it', async () => {
    let refuse = true;
    apiMock.api.mockImplementation(async (path: string) => {
      calls.log.push(`api:${path}`);
      if (refuse) {
        throw Object.assign(new Error('Missing permission: cycle_counts:count'), { status: 403, code: 'forbidden' });
      }
    });
    cacheMock.rows = [countRow(1, 'l1', { org: 'org-a', user: 'u1' })];
    await cycleCountSync.forceSync();
    expect(keptRefusalCountForTests()).toBe(1);
    refuse = false;
    await cycleCountSync.forceSync();
    expect(cacheMock.outboxAck).toHaveBeenCalledWith(1);
    expect(keptRefusalCountForTests()).toBe(0);

    // Kept, then superseded by a newer count of the line: settled, and its mark goes.
    refuse = true;
    cacheMock.rows = [countRow(2, 'l2', { org: 'org-a', user: 'u1' })];
    await cycleCountSync.forceSync();
    expect(keptRefusalCountForTests()).toBe(1);
    refuse = false;
    cacheMock.rows = [countRow(2, 'l2', { org: 'org-a', user: 'u1' }), countRow(3, 'l2', { org: 'org-a', user: 'u1' })];
    await cycleCountSync.forceSync();
    expect(cacheMock.outboxAck).toHaveBeenCalledWith(2);
    expect(keptRefusalCountForTests()).toBe(0);
  });
});

describe('another account’s superseded count is parked with the replaced sentence while this account owes set-up', () => {
  beforeEach(() => resetSetUpInputsForTests());
  afterEach(() => resetSetUpInputsForTests());

  it('parked with the replaced sentence; this account’s own superseded count is held', async () => {
    recordMembershipInputs(
      'u1',
      [{ organizationId: 'org-a', role: 'staff', organization: { name: 'A', mfa_policy: 'all_required' } }],
      beginSetUpRead(),
    );
    noteServerReadUser({ id: 'u1', factors: [] });
    cacheMock.rows = [
      countRow(1, 'l1', { org: 'org-a', user: 'u1' }), // own, superseded by 3
      countRow(2, 'l2', { org: 'org-a', user: 'u9' }), // another account's, superseded by 4
      countRow(3, 'l1', { org: 'org-a', user: 'u1' }),
      countRow(4, 'l2', { org: 'org-a', user: 'u1' }),
    ];

    await cycleCountSync.forceSync();

    expect(cacheMock.outboxReject).toHaveBeenCalledWith(2, REPLACED_BY_LATER_COUNT);
    expect(cacheMock.outboxAck).not.toHaveBeenCalled();
    expect(apiMock.api).not.toHaveBeenCalled();
    expect(calls.log).toEqual(['outboxReject:2']);
  });
});

/**
 * docket B170 (N7), the twin of sync.drain.test.ts: a count of a workspace a
 * membership answer no longer lists is never sent. It is held, its line left
 * flagged unsynced, until a second answer ten minutes on confirms the
 * removal; then it is parked (outboxReject) with true words. The line's flag
 * end to end: cycle-count-sync.removed-hold.sqlite.test.ts.
 */
describe('CycleCountSyncEngine drain — a count of a workspace the account is no longer in', () => {
  /** The monotonic clock (monotonic-clock.ts), in milliseconds. */
  let clock = 0;
  beforeEach(() => {
    resetSetUpInputsForTests();
    clock = 1_000_000;
    setMonotonicClockForTests(() => clock);
  });
  afterEach(() => {
    resetSetUpInputsForTests();
    setMonotonicClockForTests(null);
  });
  const answer = (orgIds: string[]) =>
    recordMembershipInputs(
      'u1',
      orgIds.map((organizationId) => ({
        organizationId,
        role: 'staff',
        organization: { name: organizationId, mfa_policy: 'optional' },
      })),
      beginSetUpRead(),
    );
  const rejectedWith = (id: number) =>
    cacheMock.outboxReject.mock.calls.find((c) => c[0] === id)?.[1] as string | undefined;

  it('removed, another workspace listed: held on one answer (nothing sent, nothing parked), parked with the true sentence on a second ten minutes on', async () => {
    answer(['org-a', 'org-b']);
    answer(['org-b']);
    const own = { org: 'org-a', user: 'u1' };
    // Both sends answered with a refusal.
    const refused = { ...countRow(2, 'l2', own), attempts: 2, sendsOpen: 0, sendsRefused: 2 };
    // One send with no refusal answer (no answer, a timeout, a 5xx).
    const unanswered = { ...countRow(3, 'l3', own), attempts: 1, sendsOpen: 1, sendsRefused: 0 };
    // Sent by a build that did not record the answers: it cannot tell.
    const notRecorded = { ...countRow(4, 'l4', own), attempts: 2 };
    cacheMock.rows = [countRow(1, 'l1', own), refused, unanswered, notRecorded];

    await cycleCountSync.forceSync();
    // Held: nothing sent, nothing parked, nothing marked (the lines stay unsaved).
    expect(apiMock.api).not.toHaveBeenCalled();
    expect(calls.log).toEqual([]);

    clock += REMOVAL_CONFIRM_AFTER_MS;
    answer(['org-b']);
    await cycleCountSync.forceSync();

    expect(apiMock.api).not.toHaveBeenCalled();
    expect(calls.log).toEqual([
      'outboxReject:1',
      'outboxReject:2',
      'outboxReject:3',
      'outboxReject:4',
    ]);
    expect(rejectedWith(1)).toBe(PARKED_NOT_A_MEMBER);
    expect(rejectedWith(2)).toBe(PARKED_SERVER_REFUSED);
    expect(rejectedWith(3)).toBe(PARKED_SENT_NOT_CONFIRMED);
    expect(rejectedWith(4)).toBe(PARKED_SENT_NOT_CONFIRMED);
  });

  it('listed again before the second answer: the held count is sent as usual', async () => {
    answer(['org-a', 'org-b']);
    answer(['org-b']);
    cacheMock.rows = [countRow(1, 'l1', { org: 'org-a', user: 'u1' })];
    await cycleCountSync.forceSync();
    expect(calls.log).toEqual([]);
    clock += 5 * 60_000;
    answer(['org-a', 'org-b']);
    await cycleCountSync.forceSync();
    expect(calls.log).toContain('outboxAck:1');
    expect(cacheMock.outboxReject).not.toHaveBeenCalled();
  });

  it('an answer with no workspace at all is could-not-check: the count is sent as before', async () => {
    answer([]);
    cacheMock.rows = [countRow(1, 'l1', { org: 'org-a', user: 'u1' })];

    await cycleCountSync.forceSync();

    expect(apiMock.api).toHaveBeenCalledTimes(1);
    expect(calls.log).toContain('outboxAck:1');
    expect(cacheMock.outboxReject).not.toHaveBeenCalled();
  });
});

/**
 * docket B170 (N7), the twin of sync.drain.test.ts: a failed count send
 * records whether the server answered it with a refusal (a 4xx), the one
 * answer after which "Nothing was changed" is true.
 */
describe('CycleCountSyncEngine drain — a failed send records whether it was answered with a refusal', () => {
  beforeEach(() => resetSetUpInputsForTests());
  afterEach(() => resetSetUpInputsForTests());

  it.each([
    ['a 403 kept for the authenticator check', 403, true],
    ['a 429', 429, true],
    ['a 503', 503, false],
    ['no answer', null, false],
  ])('%s', async (_name, status, refused) => {
    const error =
      status === null
        ? new TypeError('Network request failed')
        : Object.assign(new Error(`status ${status}`), { status });
    apiMock.api.mockImplementation(async () => {
      throw error;
    });
    cacheMock.rows = [countRow(1, 'l1', { org: 'org-a', user: 'u1' })];

    await cycleCountSync.forceSync();

    expect(cacheMock.outboxBumpFailure).toHaveBeenCalledWith(1, error.message, refused);
  });
});
