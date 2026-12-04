import { DatabaseSync } from 'node:sqlite';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { nodeExpoDb } from './__fixtures__/expo-sqlite-node';
import { REPLACED_BY_LATER_COUNT, outboxSendDecision } from './outbox-scope';

/**
 * Outbox ownership in SQL (S4a), run against the REAL schema: db.ts opens a
 * node:sqlite database through the expo-sqlite stand-in and runs its own
 * ensureSchema, then queue.ts and cycle-count-cache.ts run their real
 * statements, and session-scope.ts reads the owner as it does in the app.
 * Only the STORED session and the saved workspace are faked, and
 * supabase.auth.getSession() is wired to answer what auth-js answers offline
 * once the access token has expired ("no session", with the session still
 * stored), so code that asked it instead of the stored session fails here.
 *
 * What is proven here:
 *   - both writers stamp the organization and the account;
 *   - every pending / badge / "Sync first" counter and the Unsent work lists
 *     see only the live account's rows (and legacy ones), never another's;
 *   - a legacy row is stamped at its first send, an owned row never re-stamped;
 *   - another account's held row is never deleted automatically, and only a
 *     held row can be discarded from Unsent work;
 *   - this code never writes a NULL owner, and a disabled account's eviction
 *     parks only that account's work (and legacy rows), never another's;
 *   - a new row is queued only under the workspace its own account saved:
 *     while the saved workspace is another account's, or an older build's
 *     with no owner, both writers refuse and write nothing (docket B10);
 *   - a row with no workspace of its own is held, as pending, until its
 *     account's own workspace is saved, and then sent under it (docket B10,
 *     integrator decision 3);
 *   - an emptied count box's clear (B4a) follows every one of these rules
 *     as a count does.
 */

const sqlite = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('expo-sqlite', () => ({ openDatabaseAsync: sqlite.open }));

/**
 * The device right now: the saved workspace and the account that saved it
 * (u1's own, as this build saves it, unless a test says otherwise; ownerId
 * null = saved by an older build, which recorded no owner), and the account
 * whose session is STORED (userId null = none stored; `unreadable` = stored,
 * owner unreadable).
 */
const live = vi.hoisted(() => ({
  orgId: 'org-a' as string | null,
  ownerId: 'u1' as string | null,
  userId: 'u1' as string | null,
  unreadable: false,
}));
vi.mock('./supabase', async () => {
  const { AuthRetryableFetchError } = await import('@supabase/supabase-js');
  return {
    // What auth-js answers for an expired token it cannot refresh offline.
    supabase: {
      auth: {
        getSession: async () => ({
          data: { session: null },
          error: new AuthRetryableFetchError('Network request failed', 0),
        }),
      },
    },
    readDeviceAuthSession: async () =>
      live.unreadable
        ? { present: true, userId: null }
        : { present: live.userId !== null, userId: live.userId },
  };
});
vi.mock('@react-native-async-storage/async-storage', async () => {
  const { storedWorkspaceItem } = await import('./__fixtures__/saved-workspace');
  return { default: { getItem: async (key: string) => storedWorkspaceItem(key, live) } };
});

type Queue = typeof import('./queue');
type Cache = typeof import('./cycle-count-cache');
type Scope = typeof import('./session-scope');

let raw: DatabaseSync;
let queue: Queue;
let cache: Cache;
/** The same module instance queue.ts and cycle-count-cache.ts read. */
let scope: Scope;

beforeEach(async () => {
  live.orgId = 'org-a';
  live.ownerId = 'u1';
  live.userId = 'u1';
  live.unreadable = false;
  raw = new DatabaseSync(':memory:');
  const handle = nodeExpoDb(raw);
  sqlite.open.mockReset().mockImplementation(async () => handle);
  vi.resetModules(); // a fresh getDb memo per test
  queue = await import('./queue');
  cache = await import('./cycle-count-cache');
  scope = await import('./session-scope');
  await (await import('./db')).getDb(); // the real ensureSchema
});

/** A queued row as a given account (or an older binary: user null) left it. */
function seed(row: {
  id: number;
  user: string | null;
  org?: string | null;
  status?: string;
  kind?: string;
  lineId?: string;
  countId?: string;
}) {
  raw
    .prepare(
      `insert into pending_actions
         (id, kind, idempotency_key, payload_json, created_at, status, organization_id, user_id)
       values (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      row.id,
      row.kind ?? 'record_count',
      `k${row.id}`,
      JSON.stringify({
        cycleCountId: row.countId ?? 'cc1',
        lineId: row.lineId ?? `l${row.id}`,
        countedQuantity: 3,
      }),
      row.id,
      row.status ?? 'pending',
      row.org === undefined ? 'org-a' : row.org,
      row.user,
    );
}

function cacheLine(lineId: string, dirty = 0) {
  raw
    .prepare(
      `insert into cycle_count_lines (id, count_id, item_id, expected, counted, local_dirty)
       values (?, 'cc1', 'i1', 10, null, ?)`,
    )
    .run(lineId, dirty);
}

/** A line holding a count already synced from the server. */
function countedLine(lineId: string, counted = 5) {
  raw
    .prepare(
      `insert into cycle_count_lines (id, count_id, item_id, expected, counted, local_dirty)
       values (?, 'cc1', 'i1', 10, ?, 0)`,
    )
    .run(lineId, counted);
}

const owners = () =>
  raw
    .prepare(
      'select id, status, organization_id, user_id, last_error from pending_actions order by id',
    )
    .all();

describe('both writers stamp the organization and the account', () => {
  it('enqueue() persists organization_id and user_id', async () => {
    const { id } = await queue.enqueue('distribute_bundle', { bundleId: 'b1', quantity: 1 });
    expect(
      raw.prepare('select organization_id, user_id from pending_actions where id = ?').get(id),
    ).toEqual({
      organization_id: 'org-a',
      user_id: 'u1',
    });
  });

  it('updateLocalLine() persists organization_id and user_id on the record_count row', async () => {
    cacheLine('l1');
    const res = await cache.updateLocalLine('l1', 7);
    expect(
      raw
        .prepare('select kind, organization_id, user_id from pending_actions where id = ?')
        .get(res?.outboxId ?? -1),
    ).toEqual({
      kind: 'record_count',
      organization_id: 'org-a',
      user_id: 'u1',
    });
  });
});

describe("counters see the live account's rows only (the critic's correction 4)", () => {
  beforeEach(() => {
    seed({ id: 1, user: 'u1', countId: 'cc1' }); // mine
    seed({ id: 2, user: null, org: null, countId: 'cc1' }); // legacy: adoptable, counted as mine
    seed({ id: 3, user: 'u2', countId: 'cc1' }); // another account's, held
    seed({ id: 4, user: 'u2', countId: 'cc1', status: 'failed' }); // another's, held
  });

  it("pendingCountFor ignores another account's held rows, so the Sync-first gate cannot block this person forever", async () => {
    expect(await cache.pendingCountFor('cc1')).toBe(2);
  });

  it('totalPendingCount (the sync badge) and pendingCount ignore them too', async () => {
    expect(await cache.totalPendingCount()).toBe(2);
    expect(await queue.pendingCount()).toBe(2);
  });

  it('the held rows are exactly the other account’s, listed and counted for Unsent work', async () => {
    expect(await queue.countHeld()).toBe(2);
    expect((await queue.listHeld()).map((r) => [r.id, r.userId])).toEqual([
      [4, 'u2'],
      [3, 'u2'],
    ]);
  });

  it('signed in as u2 the picture inverts; signed out only legacy rows count, and nothing is offered as "another account\'s"', async () => {
    live.userId = 'u2';
    expect(await cache.pendingCountFor('cc1')).toBe(3);
    expect(await queue.countHeld()).toBe(1);
    live.userId = null;
    expect(await cache.totalPendingCount()).toBe(1);
    // With no account, another's work cannot be told from the person's own.
    expect(await queue.countHeld()).toBe(0);
    expect(await queue.listHeld()).toEqual([]);
  });
});

describe("the holding screen's tally: this account's rows sent under one workspace", () => {
  beforeEach(() => {
    seed({ id: 1, user: 'u1', org: 'org-a' }); // mine, the held workspace
    seed({ id: 2, user: 'u1', org: 'org-a', status: 'failed' }); // mine, waiting to retry
    seed({ id: 3, user: 'u1', org: 'org-b' }); // mine, another workspace
    seed({ id: 4, user: null, org: null }); // legacy, no workspace of its own
    seed({ id: 5, user: 'u2', org: 'org-a' }); // another account's
    seed({ id: 6, user: 'u1', org: 'org-a', status: 'rejected' }); // a record, not waiting
  });

  it('counts the held workspace only, and rows with none of their own when it is the saved one', async () => {
    expect(await cache.pendingCountInWorkspace('org-a')).toBe(3);
    expect(await cache.pendingCountInWorkspace('org-b')).toBe(1);
    // The badge's tally is every workspace's.
    expect(await cache.totalPendingCount()).toBe(4);
  });

  it('rows with no workspace of their own are sent under the saved workspace, so only it counts them', async () => {
    live.orgId = 'org-b';
    expect(await cache.pendingCountInWorkspace('org-a')).toBe(2);
    expect(await cache.pendingCountInWorkspace('org-b')).toBe(2);
  });
});

describe('Unsent work: rejected rows are per account', () => {
  it('countRejected / listRejected / clearRejected touch only the live account’s record (and legacy rows)', async () => {
    seed({ id: 1, user: 'u1', status: 'rejected' });
    seed({ id: 2, user: null, org: null, status: 'rejected' });
    seed({ id: 3, user: 'u2', status: 'rejected' });

    expect(await queue.countRejected()).toBe(2);
    expect((await queue.listRejected()).map((r) => r.id).sort()).toEqual([1, 2]);
    expect(await queue.clearRejected()).toBe(2);
    // Another account's record is theirs to clear.
    expect(raw.prepare('select id from pending_actions').all()).toEqual([{ id: 3 }]);
  });
});

describe('a legacy row is stamped at its FIRST send, an owned row never re-stamped', () => {
  it('markSending adopts a legacy row and leaves an owned one alone', async () => {
    seed({ id: 1, user: null, org: null, kind: 'receive_po_line' });
    seed({ id: 2, user: 'u1', org: 'org-a', kind: 'receive_po_line' });

    await queue.markSending(1, { orgId: 'org-live', userId: 'u1' });
    await queue.markSending(2, { orgId: 'org-other', userId: 'u1' });
    await cache.outboxMarkSending(2, { orgId: 'org-other', userId: 'u1' });

    expect(owners()).toEqual([
      { id: 1, status: 'sending', organization_id: 'org-live', user_id: 'u1', last_error: null },
      { id: 2, status: 'sending', organization_id: 'org-a', user_id: 'u1', last_error: null },
    ]);
  });

  it('markHeld puts a row back only from sending', async () => {
    seed({ id: 1, user: 'u1', status: 'sending' });
    seed({ id: 2, user: 'u1', status: 'failed' });
    await queue.markHeld(1);
    await queue.markHeld(2);
    expect((owners() as { status: string }[]).map((r) => r.status)).toEqual(['pending', 'failed']);
  });
});

describe("another account's held row is never deleted automatically", () => {
  it('a newer count of the same line supersedes it as a REJECTED record (not deleted, never sent); my own older edit is replaced', async () => {
    cacheLine('l1');
    seed({ id: 1, user: 'u2', lineId: 'l1' }); // another counter's earlier count of this line
    seed({ id: 2, user: 'u1', lineId: 'l1' }); // my own earlier edit
    seed({ id: 3, user: 'u2', lineId: 'l9' }); // another line: untouched

    const res = await cache.updateLocalLine('l1', 8);

    const rows = owners() as {
      id: number;
      status: string;
      user_id: string;
      last_error: string | null;
    }[];
    expect(rows.find((r) => r.id === 1)).toMatchObject({
      status: 'rejected',
      user_id: 'u2',
      last_error: REPLACED_BY_LATER_COUNT,
    });
    expect(rows.find((r) => r.id === 2)).toBeUndefined();
    expect(rows.find((r) => r.id === 3)).toMatchObject({ status: 'pending', user_id: 'u2' });
    expect(rows.find((r) => r.id === res?.outboxId)).toMatchObject({
      status: 'pending',
      user_id: 'u1',
    });
    // The parked row is its owner's record, not this person's.
    expect(await queue.countRejected()).toBe(0);
    live.userId = 'u2';
    expect(await queue.countRejected()).toBe(1);
  });

  it('discardHeldAction removes a held row (clearing its line flag) and refuses the live account’s own work', async () => {
    cacheLine('l5', 1);
    seed({ id: 1, user: 'u2', lineId: 'l5' });
    seed({ id: 2, user: 'u1', lineId: 'l6' });

    expect(await cache.discardHeldAction(2)).toBe(false);
    expect(await cache.discardHeldAction(1)).toBe(true);

    expect(raw.prepare('select id from pending_actions').all()).toEqual([{ id: 2 }]);
    expect(raw.prepare("select local_dirty from cycle_count_lines where id = 'l5'").get()).toEqual({
      local_dirty: 0,
    });
  });
});

describe('sign-out keeps queued work, held for its account (S4b, owner decision D5)', () => {
  beforeEach(() => {
    raw.exec(
      `insert into items (id, sku, name, last_synced_at) values ('i1', 'SKU-1', 'Chair', 1);`,
    );
    seed({ id: 1, user: 'u1' }); // mine, pending
    seed({ id: 2, user: 'u1', status: 'failed' }); // mine, failed
    seed({ id: 3, user: null, org: null }); // legacy
    seed({ id: 4, user: 'u2' }); // another account's, held
    seed({ id: 5, user: 'u1', status: 'rejected' }); // my record
  });

  it('wipeForSignOut clears the cache and deletes NO outbox row', async () => {
    const { wipeForSignOut } = await import('./db');
    await wipeForSignOut();
    expect(raw.prepare('select count(*) as n from items').get()).toEqual({ n: 0 });
    expect(
      (raw.prepare('select id from pending_actions order by id').all() as { id: number }[]).map(
        (r) => r.id,
      ),
    ).toEqual([1, 2, 3, 4, 5]);
  });

  it('holding stamps only legacy rows with the leaving account; nobody else’s row is touched', async () => {
    expect(await queue.adoptLegacyRows({ userId: 'u1', orgId: 'org-a' })).toBe(1);
    expect((owners() as { id: number; user_id: string }[]).map((r) => [r.id, r.user_id])).toEqual([
      [1, 'u1'],
      [2, 'u1'],
      [3, 'u1'],
      [4, 'u2'],
      [5, 'u1'],
    ]);
    // The next account to sign in holds them instead of adopting them.
    live.userId = 'u3';
    expect(await cache.totalPendingCount()).toBe(0);
    expect(await queue.countHeld()).toBe(4);
  });

  it('"Sign out and discard" deletes this account’s unsynced rows only: never another account’s, never a rejected record', async () => {
    expect(await queue.discardUnsyncedFor('u1')).toBe(3); // 1, 2 and the legacy 3
    expect(
      (raw.prepare('select id from pending_actions order by id').all() as { id: number }[]).map(
        (r) => r.id,
      ),
    ).toEqual([4, 5]);
  });

  it('only the eviction of a disabled account drops unsent rows: ITS rows (and legacy), sparing rejected ones and every other account\'s', async () => {
    const { wipeForEviction } = await import('./db');
    await wipeForEviction('u1');
    expect(
      (raw.prepare('select id from pending_actions order by id').all() as { id: number }[]).map(
        (r) => r.id,
      ),
    ).toEqual([4, 5]);
  });
});

describe("a disabled account's eviction parks ITS work only (D4: another account's held work is never touched)", () => {
  beforeEach(() => {
    seed({ id: 1, user: 'u1' }); // the disabled account's, pending
    seed({ id: 2, user: 'u1', status: 'failed' });
    seed({ id: 3, user: null, org: null }); // legacy
    seed({ id: 4, user: 'u2' }); // held for another account
    seed({ id: 5, user: 'u2', status: 'failed' }); // held for another account
  });
  const statuses = () =>
    (owners() as { id: number; status: string }[]).map((r) => [r.id, r.status]);

  it('rejectAllPending rejects the evicted account\'s rows and legacy ones; the other account\'s stay pending/failed', async () => {
    expect(await queue.rejectAllPending('Account disabled', 'u1')).toBe(3);
    expect(statuses()).toEqual([
      [1, 'rejected'],
      [2, 'rejected'],
      [3, 'rejected'],
      [4, 'pending'],
      [5, 'failed'],
    ]);
    // The parked legacy row is the evicted account's record from now on.
    expect(raw.prepare('select user_id from pending_actions where id = 3').get()).toEqual({
      user_id: 'u1',
    });
    // u2's work still sends when u2 signs in here again.
    live.userId = 'u2';
    expect(await cache.totalPendingCount()).toBe(2);
    expect(await queue.countRejected()).toBe(0);
  });

  it('the parked words are true per row: a row sent before is never "not sent", nor "refused" unless it records so (B170 N7)', async () => {
    const { ACCOUNT_DISABLED_REJECTION } = await import('./drain-failure');
    const { PARKED_ACCOUNT_DISABLED, PARKED_SENT_NOT_CONFIRMED } =
      await import('./parked-access-words');
    // Row 2 was sent twice by a build that did not record the answers.
    raw.prepare('update pending_actions set attempts = 2 where id = 2').run();
    await queue.rejectAllPending(ACCOUNT_DISABLED_REJECTION, 'u1');
    const lastError = (id: number) =>
      (
        raw.prepare('select last_error from pending_actions where id = ?').get(id) as {
          last_error: string;
        }
      ).last_error;
    expect(lastError(1)).toBe(PARKED_ACCOUNT_DISABLED);
    expect(lastError(2)).toBe(PARKED_SENT_NOT_CONFIRMED);
    expect(lastError(3)).toBe(PARKED_ACCOUNT_DISABLED);
    for (const id of [1, 2, 3]) expect(lastError(id)).not.toMatch(/never sent/i);
    // Another account's rows are not touched.
    expect(raw.prepare('select last_error from pending_actions where id = 4').get()).toEqual({
      last_error: null,
    });
  });

  it('the fallback wipe (rejection failed) deletes the evicted account\'s unsent rows only', async () => {
    const { wipeForEviction } = await import('./db');
    await wipeForEviction('u1');
    expect(statuses()).toEqual([
      [4, 'pending'],
      [5, 'failed'],
    ]);
  });

  it('an account that cannot be named falls back to the whole device (a replay after re-enable is worse)', async () => {
    expect(await queue.rejectAllPending('Account disabled', null)).toBe(5);
    const { wipeForEviction } = await import('./db');
    seed({ id: 6, user: 'u2' });
    await wipeForEviction(null);
    expect(statuses().map(([id]) => id)).toEqual([1, 2, 3, 4, 5]);
  });
});

/**
 * WHAT A ROW RECORDS ABOUT ITS SENDS (docket B170 N7), through the real
 * statements of both engines: "The server refused this change. Nothing was
 * changed." only when every send was answered with a refusal; any send that
 * went out without one, or a row that cannot tell, is "sent but not
 * confirmed". The eviction's SQL and the drains' rule (sendHistory) agree on
 * every row.
 */
describe('the parked words follow what each send was answered', () => {
  const sends = () =>
    raw.prepare('select id, sends_open, sends_refused from pending_actions order by id').all() as {
      id: number;
      sends_open: number | null;
      sends_refused: number | null;
    }[];
  const lastError = (id: number) =>
    (
      raw.prepare('select last_error from pending_actions where id = ?').get(id) as {
        last_error: string;
      }
    ).last_error;
  const engine1 = async () =>
    (await queue.enqueue('distribute_bundle', { bundleId: 'b1', quantity: 1 })).id;
  const send = (id: number) => queue.markSending(id, { orgId: 'org-a', userId: 'u1' });

  it('both writers record from the first send: a new row starts at 0, 0; a row queued before reads NULL', async () => {
    const id = await engine1();
    cacheLine('l1');
    const count = await cache.updateLocalLine('l1', 7);
    seed({ id: 50, user: 'u1' });
    expect(sends()).toEqual([
      { id, sends_open: 0, sends_refused: 0 },
      { id: count?.outboxId, sends_open: 0, sends_refused: 0 },
      { id: 50, sends_open: null, sends_refused: null },
    ]);
  });

  it('engine 1: each answer is recorded, and the eviction words each row by it', async () => {
    const { ACCOUNT_DISABLED_REJECTION } = await import('./drain-failure');
    const { PARKED_ACCOUNT_DISABLED, PARKED_SENT_NOT_CONFIRMED, PARKED_SERVER_REFUSED } =
      await import('./parked-access-words');
    const neverSent = await engine1();
    const refused = await engine1(); // a 403, then a 429: both refusals
    await send(refused);
    await queue.markFailed(refused, 'forbidden', true);
    await send(refused);
    await queue.markFailed(refused, 'too many', true);
    const network = await engine1(); // no answer
    await send(network);
    await queue.markFailed(network, 'Network request failed');
    const serverError = await engine1(); // a 503
    await send(serverError);
    await queue.markFailed(serverError, 'unavailable', false);
    const refusedThenLost = await engine1();
    await send(refusedThenLost);
    await queue.markFailed(refusedThenLost, 'forbidden', true);
    await send(refusedThenLost);
    await queue.markFailed(refusedThenLost, 'Request timed out.');
    const lostThenRefused = await engine1();
    await send(lostThenRefused);
    await queue.markFailed(lostThenRefused, 'Request timed out.');
    await send(lostThenRefused);
    await queue.markFailed(lostThenRefused, 'forbidden', true);
    const inFlight = await engine1(); // the eviction lands mid-send
    await send(inFlight);
    const heldOnly = await engine1(); // the account changed before it left the device
    await send(heldOnly);
    await queue.markHeld(heldOnly, true); // as the queue's drain does (sync.ts)
    const heldThenRefused = await engine1();
    await send(heldThenRefused);
    await queue.markHeld(heldThenRefused, true);
    await send(heldThenRefused);
    await queue.markFailed(heldThenRefused, 'forbidden', true);
    // Queued by this build, then sent by an older one after a rollback: that
    // build bumps the attempt and keeps no counters.
    const rolledBack = await engine1();
    raw
      .prepare(
        'update pending_actions set attempts = attempts + 1, last_attempt_at = 9 where id = ?',
      )
      .run(rolledBack);

    expect(sends().map((r) => [r.id, r.sends_open, r.sends_refused])).toEqual([
      [neverSent, 0, 0],
      [refused, 0, 2],
      [network, 1, 0],
      [serverError, 1, 0],
      [refusedThenLost, 1, 1],
      [lostThenRefused, 1, 1],
      [inFlight, 1, 0],
      [heldOnly, 0, 0],
      [heldThenRefused, 0, 1],
      [rolledBack, 0, 0],
    ]);
    // The attempt the held send counted is taken off with it.
    const attempts = (id: number) =>
      (
        raw.prepare('select attempts from pending_actions where id = ?').get(id) as {
          attempts: number;
        }
      ).attempts;
    expect([attempts(heldOnly), attempts(heldThenRefused), attempts(rolledBack)]).toEqual([
      0, 1, 1,
    ]);

    await queue.rejectAllPending(ACCOUNT_DISABLED_REJECTION, 'u1');
    expect(lastError(neverSent)).toBe(PARKED_ACCOUNT_DISABLED);
    expect(lastError(refused)).toBe(PARKED_SERVER_REFUSED);
    expect(lastError(network)).toBe(PARKED_SENT_NOT_CONFIRMED);
    expect(lastError(serverError)).toBe(PARKED_SENT_NOT_CONFIRMED);
    expect(lastError(refusedThenLost)).toBe(PARKED_SENT_NOT_CONFIRMED);
    expect(lastError(lostThenRefused)).toBe(PARKED_SENT_NOT_CONFIRMED);
    expect(lastError(inFlight)).toBe(PARKED_SENT_NOT_CONFIRMED);
    expect(lastError(heldOnly)).toBe(PARKED_ACCOUNT_DISABLED);
    expect(lastError(heldThenRefused)).toBe(PARKED_SERVER_REFUSED);
    expect(lastError(rolledBack)).toBe(PARKED_SENT_NOT_CONFIRMED);
  });

  it("the count engine's held send counted no attempt, and none is taken off", async () => {
    cacheLine('l9');
    const id = (await cache.updateLocalLine('l9', 3))?.outboxId ?? -1;
    await cache.outboxMarkSending(id, { orgId: 'org-a', userId: 'u1' });
    await cache.outboxBumpFailure(id, 'Network request failed');
    await cache.outboxMarkSending(id, { orgId: 'org-a', userId: 'u1' });
    await queue.markHeld(id); // as cycle-count-sync.ts does
    expect(
      raw.prepare('select attempts, sends_open from pending_actions where id = ?').get(id),
    ).toEqual({ attempts: 1, sends_open: 1 });
  });

  it('engine 2: a count refused is recorded so; one with no answer, or cut off, is left open', async () => {
    const { PARKED_SENT_NOT_CONFIRMED, PARKED_SERVER_REFUSED } =
      await import('./parked-access-words');
    const owner = { orgId: 'org-a', userId: 'u1' };
    const ids: number[] = [];
    for (const line of ['l1', 'l2', 'l3']) {
      cacheLine(line);
      ids.push((await cache.updateLocalLine(line, 4))?.outboxId ?? -1);
    }
    const [refused, lost, cutOff] = ids;
    await cache.outboxMarkSending(refused, owner);
    await cache.outboxBumpFailure(refused, 'forbidden', true);
    await cache.outboxMarkSending(lost, owner);
    await cache.outboxBumpFailure(lost, 'Network request failed');
    // The app died mid-send; the next launch puts it back to pending.
    await cache.outboxMarkSending(cutOff, owner);
    raw.prepare("update pending_actions set status = 'pending' where id = ?").run(cutOff);

    expect(sends().map((r) => [r.id, r.sends_open, r.sends_refused])).toEqual([
      [refused, 0, 1],
      [lost, 1, 0],
      [cutOff, 1, 0],
    ]);
    await queue.rejectAllPending('not sent', 'u1');
    expect(lastError(refused)).toBe(PARKED_SERVER_REFUSED);
    expect(lastError(lost)).toBe(PARKED_SENT_NOT_CONFIRMED);
    expect(lastError(cutOff)).toBe(PARKED_SENT_NOT_CONFIRMED);
  });

  it('a row queued before the counters can never read "refused": NULL stays NULL through every send', async () => {
    const { PARKED_SENT_NOT_CONFIRMED } = await import('./parked-access-words');
    seed({ id: 60, user: 'u1', kind: 'receive_po_line' });
    await send(60);
    await queue.markFailed(60, 'forbidden', true);
    expect(sends()).toEqual([{ id: 60, sends_open: null, sends_refused: null }]);
    await queue.rejectAllPending('not sent', 'u1');
    expect(lastError(60)).toBe(PARKED_SENT_NOT_CONFIRMED);
  });

  /**
   * After a rollback (point 6 of the second review): a count this build
   * queued (counters 0 and 0) that an older build then marked in flight. That
   * build keeps no counters, and its count engine counts no attempt until an
   * answer, so the in-flight mark is all that shows the send, which may have
   * been applied.
   */
  const olderBuildMarksInFlight = (id: number) =>
    raw
      .prepare("update pending_actions set status = 'sending', last_attempt_at = 9 where id = ?")
      .run(id);

  it('a count at 0 and 0 with no attempt, marked in flight by an older build: sent but not confirmed', async () => {
    const { PARKED_SENT_NOT_CONFIRMED, sendHistory } = await import('./parked-access-words');
    cacheLine('l7');
    const id = (await cache.updateLocalLine('l7', 2))?.outboxId ?? -1;
    olderBuildMarksInFlight(id);
    const row = raw
      .prepare('select attempts, sends_open, sends_refused, status from pending_actions where id = ?')
      .get(id) as { attempts: number; sends_open: number; sends_refused: number; status: string };
    expect(row).toEqual({ attempts: 0, sends_open: 0, sends_refused: 0, status: 'sending' });
    expect(
      sendHistory({
        attempts: row.attempts,
        sendsOpen: row.sends_open,
        sendsRefused: row.sends_refused,
        status: row.status,
      }),
    ).toBe('not-confirmed');
    await queue.rejectAllPending('not sent', 'u1');
    expect(lastError(id)).toBe(PARKED_SENT_NOT_CONFIRMED);
  });

  it('the startup reclaim keeps that mark as an open send; this build own sends and older rows are left as counted', async () => {
    const { PARKED_SENT_NOT_CONFIRMED, removedWorkspaceSentence } =
      await import('./parked-access-words');
    const owner = { orgId: 'org-a', userId: 'u1' };
    cacheLine('l8');
    const older = (await cache.updateLocalLine('l8', 2))?.outboxId ?? -1;
    olderBuildMarksInFlight(older);
    cacheLine('l9');
    const own = (await cache.updateLocalLine('l9', 5))?.outboxId ?? -1;
    await cache.outboxMarkSending(own, owner); // this build, cut off mid-send
    seed({ id: 70, user: 'u1', status: 'sending' }); // queued before the counters
    const neverSent = await engine1();

    await (await import('./db')).initDb();

    expect(
      raw
        .prepare('select id, status, sends_open, sends_refused from pending_actions order by id')
        .all(),
    ).toEqual([
      { id: older, status: 'pending', sends_open: 1, sends_refused: 0 },
      { id: own, status: 'pending', sends_open: 1, sends_refused: 0 },
      { id: 70, status: 'pending', sends_open: null, sends_refused: null },
      { id: neverSent, status: 'pending', sends_open: 0, sends_refused: 0 },
    ]);
    // The drains' words for it, as for the eviction's.
    const queued = await cache.outboxQueued();
    const olderRow = queued.find((r) => r.id === older)!;
    expect(removedWorkspaceSentence(olderRow, true)).toBe(PARKED_SENT_NOT_CONFIRMED);
    await queue.rejectAllPending('not sent', 'u1');
    expect(lastError(older)).toBe(PARKED_SENT_NOT_CONFIRMED);
    expect(lastError(neverSent)).toBe('not sent');
  });

  it("the eviction's SQL and the drains' rule choose the same sentence for every row", async () => {
    const { PARKED_NOT_A_MEMBER, removedWorkspaceSentence } = await import('./parked-access-words');
    const cases: [number | null, number | null, number, number | null][] = [];
    for (const open of [null, 0, 1, 2])
      for (const refusedSends of [null, 0, 1])
        for (const attempts of [0, 2])
          for (const lastAttemptAt of [null, 7])
            cases.push([open, refusedSends, attempts, lastAttemptAt]);
    cases.forEach(([open, refusedSends, attempts, lastAttemptAt], i) => {
      seed({ id: 100 + i, user: 'u1', kind: 'receive_po_line' });
      raw
        .prepare(
          `update pending_actions
              set sends_open = ?, sends_refused = ?, attempts = ?, last_attempt_at = ?
            where id = ?`,
        )
        .run(open, refusedSends, attempts, lastAttemptAt, 100 + i);
    });
    const before = await queue.listPending();
    expect(before).toHaveLength(cases.length);
    await queue.rejectAllPending('NEVER', 'u1');
    for (const row of before) {
      // The drains' sentence for a row never sent waits on the account; with
      // it known live, it is the "not a member" one where the eviction's is its own.
      const drains = removedWorkspaceSentence(row, true);
      expect([row.id, lastError(row.id)]).toEqual([
        row.id,
        drains === PARKED_NOT_A_MEMBER ? 'NEVER' : drains,
      ]);
    }
  });
});

describe('offline past token expiry (getSession() says "no session", the session is still stored)', () => {
  // The S4 review's scenario: u1 counts online, walks into a dead zone, and
  // keeps counting for more than an hour. The fake getSession() above answers
  // exactly what auth-js answers then; the owner must come from the stored
  // session regardless.
  it('saves stamp u1, u1\'s rows stay u1\'s, and another account\'s held count is parked, not deleted', async () => {
    cacheLine('l1');
    cacheLine('l2');
    seed({ id: 1, user: 'u2', lineId: 'l1' }); // another account's held count of l1
    await cache.updateLocalLine('l2', 5);
    await cache.updateLocalLine('l1', 9);

    const rows = owners() as { id: number; status: string; user_id: string | null }[];
    expect(rows.map((r) => r.user_id)).not.toContain(null);
    expect(rows.find((r) => r.id === 1)).toMatchObject({ status: 'rejected', user_id: 'u2' });
    expect(rows.filter((r) => r.status === 'pending').map((r) => r.user_id)).toEqual(['u1', 'u1']);

    // The badge, the Sync-first gate and Unsent work all see them as u1's own.
    expect(await cache.totalPendingCount()).toBe(2);
    expect(await cache.pendingCountFor('cc1')).toBe(2);
    expect(await queue.countHeld()).toBe(0);
    const own = rows.find((r) => r.status === 'pending')!;
    expect(await cache.discardHeldAction(own.id)).toBe(false);
  });
});

describe('this code never writes a NULL-owner row', () => {
  it('a count saved just after an involuntary sign-out is stamped with the account that typed it', async () => {
    cacheLine('l1');
    expect(await cache.totalPendingCount()).toBe(0); // the screen read its counters as u1
    live.userId = null; // revoked: auth-js removed the stored session
    const res = await cache.updateLocalLine('l1', 4);
    expect(
      raw.prepare('select user_id from pending_actions where id = ?').get(res?.outboxId ?? -1),
    ).toEqual({ user_id: 'u1' });
    // ...so the next account holds it instead of adopting it.
    live.userId = 'u3';
    expect(await cache.totalPendingCount()).toBe(0);
    expect(await queue.countHeld()).toBe(1);
  });

  it('while the stored entry is unreadable, a save is stamped with the account last seen', async () => {
    const { id } = await queue.enqueue('distribute_bundle', { bundleId: 'b1', quantity: 1 });
    live.unreadable = true;
    const second = await queue.enqueue('distribute_bundle', { bundleId: 'b2', quantity: 1 });
    expect(
      (raw.prepare('select id, user_id from pending_actions order by id').all() as unknown[]),
    ).toEqual([
      { id, user_id: 'u1' },
      { id: second.id, user_id: 'u1' },
    ]);
  });

  it('with no account at all this run, both writers refuse and write nothing', async () => {
    live.userId = null;
    cacheLine('l1');
    await expect(cache.updateLocalLine('l1', 2)).rejects.toMatchObject({
      name: 'OutboxOwnerUnknownError',
    });
    await expect(
      queue.enqueue('distribute_bundle', { bundleId: 'b1', quantity: 1 }),
    ).rejects.toMatchObject({ name: 'OutboxOwnerUnknownError' });
    expect(raw.prepare('select count(*) as n from pending_actions').get()).toEqual({ n: 0 });
    expect(raw.prepare("select counted, local_dirty from cycle_count_lines where id = 'l1'").get()).toEqual({
      counted: null,
      local_dirty: 0,
    });
  });

  it('Unsent work offers nothing for Discard while the owner is unreadable', async () => {
    seed({ id: 1, user: 'u1' });
    seed({ id: 2, user: 'u2' });
    live.unreadable = true;
    expect(await queue.listHeld()).toEqual([]);
    expect(await queue.countHeld()).toBe(0);
    expect(await cache.discardHeldAction(1)).toBe(false);
    expect(await cache.discardHeldAction(2)).toBe(false);
    expect(raw.prepare('select count(*) as n from pending_actions').get()).toEqual({ n: 2 });
  });
});

/**
 * docket B10 (integrator decision 2). The saved workspace records the account
 * that saved it, and a new row is stamped with the workspace ITS account
 * saved. In the moment after a different account signs in (before its
 * workspace load saves its own choice, or longer when that load fails
 * offline) the saved workspace is the previous account's. A row queued then
 * was stamped with no workspace, and a row with none is sent under whichever
 * workspace is saved when it is sent: after a switch, the wrong one (the S4a
 * defect). Both writers now refuse it with a sentence to try again.
 */
describe("a new row is queued only under its own account's saved workspace", () => {
  const SENTENCE = 'Your workspace is still loading. Try again in a moment.';
  const rows = () =>
    raw.prepare('select kind, organization_id, user_id from pending_actions order by id').all();

  it("another account's saved workspace: both writers refuse with the sentence and write nothing", async () => {
    live.ownerId = 'u0';
    cacheLine('l1');

    await expect(cache.updateLocalLine('l1', 2)).rejects.toMatchObject({
      name: 'OutboxWorkspaceLoadingError',
      message: SENTENCE,
    });
    await expect(
      queue.enqueue('distribute_bundle', { bundleId: 'b1', quantity: 1 }),
    ).rejects.toMatchObject({ name: 'OutboxWorkspaceLoadingError', message: SENTENCE });

    expect(raw.prepare('select count(*) as n from pending_actions').get()).toEqual({ n: 0 });
    expect(
      raw.prepare("select counted, local_dirty from cycle_count_lines where id = 'l1'").get(),
    ).toEqual({ counted: null, local_dirty: 0 });
  });

  it('just after the session ended, the account last seen is refused in the same way', async () => {
    live.ownerId = 'u0';
    expect(await cache.totalPendingCount()).toBe(0); // the screen read its counters as u1
    live.userId = null; // revoked: auth-js removed the stored session
    cacheLine('l1');
    await expect(cache.updateLocalLine('l1', 4)).rejects.toMatchObject({
      name: 'OutboxWorkspaceLoadingError',
    });
    expect(raw.prepare('select count(*) as n from pending_actions').get()).toEqual({ n: 0 });
  });

  it("the account's own saved workspace: both writers stamp it", async () => {
    live.ownerId = 'u1';
    cacheLine('l1');
    await cache.updateLocalLine('l1', 2);
    await queue.enqueue('distribute_bundle', { bundleId: 'b1', quantity: 1 });
    expect(rows()).toEqual([
      { kind: 'record_count', organization_id: 'org-a', user_id: 'u1' },
      { kind: 'distribute_bundle', organization_id: 'org-a', user_id: 'u1' },
    ]);
  });

  it('nothing saved (a fresh install before its first workspace load): stamped with no workspace, as before', async () => {
    live.orgId = null;
    live.ownerId = 'u0'; // an owner key with no workspace beside it names nothing
    cacheLine('l1');
    await cache.updateLocalLine('l1', 2);
    await queue.enqueue('distribute_bundle', { bundleId: 'b1', quantity: 1 });
    expect(rows()).toEqual([
      { kind: 'record_count', organization_id: null, user_id: 'u1' },
      { kind: 'distribute_bundle', organization_id: null, user_id: 'u1' },
    ]);
  });

  // Integrator decision 3: an older build's record (no owner) was trusted by
  // every account, so a row stamped with it could carry another account's
  // choice. Both writers refuse it now, retryably: the next workspace load
  // records this account as its owner (use-workspace.owner.test.ts).
  it('a workspace saved by an older build (no owner): both writers refuse with the sentence and write nothing', async () => {
    live.ownerId = null;
    cacheLine('l1');

    await expect(cache.updateLocalLine('l1', 2)).rejects.toMatchObject({
      name: 'OutboxWorkspaceLoadingError',
      message: SENTENCE,
    });
    await expect(
      queue.enqueue('distribute_bundle', { bundleId: 'b1', quantity: 1 }),
    ).rejects.toMatchObject({ name: 'OutboxWorkspaceLoadingError', message: SENTENCE });

    expect(rows()).toEqual([]);
    expect(
      raw.prepare("select counted, local_dirty from cycle_count_lines where id = 'l1'").get(),
    ).toEqual({ counted: null, local_dirty: 0 });

    // The load records the owner; the same save then works.
    live.ownerId = 'u1';
    await queue.enqueue('distribute_bundle', { bundleId: 'b1', quantity: 1 });
    expect(rows()).toEqual([
      { kind: 'distribute_bundle', organization_id: 'org-a', user_id: 'u1' },
    ]);
  });

  /**
   * The drains' own two calls, with the real modules (outbox-scope.test.ts
   * pins that both drains make exactly these): the send decision on the live
   * scope, then markSending with its organization and account.
   */
  async function firstSend(id: number) {
    const row = (await queue.listPending()).find((r) => r.id === id)!;
    const decision = outboxSendDecision(row, await scope.liveOutboxScope());
    if (decision.send) {
      await queue.markSending(id, { orgId: decision.orgId, userId: decision.userId });
    }
    return decision;
  }

  it("a legacy row is still adopted at its first send, under the account's own saved workspace", async () => {
    live.ownerId = 'u1';
    seed({ id: 1, user: null, org: null, kind: 'receive_po_line' });

    expect(await firstSend(1)).toEqual({ send: true, orgId: 'org-a', userId: 'u1', adopt: true });
    expect(owners()).toEqual([
      { id: 1, status: 'sending', organization_id: 'org-a', user_id: 'u1', last_error: null },
    ]);
  });

  /**
   * Integrator decision 3 (the HIGH finding): such a row used to be adopted
   * and sent at once with no workspace (`orgId: null`), so api() sent no
   * X-Organization-Id and the server applied it in the account's default
   * organization. While the account's own workspace is unknown it is now
   * HELD: untouched, still pending and counted as this account's, and sent
   * under that workspace, stamped with it, once the workspace load saves it.
   */
  it.each([
    ["another account's workspace is saved", { orgId: 'org-b', ownerId: 'u0' }],
    ['nothing is saved', { orgId: null, ownerId: null }],
    ["an older build's workspace (no owner) is saved", { orgId: 'org-b', ownerId: null }],
  ] as const)(
    'while %s, a legacy row is held, then sent under the account’s own once saved',
    async (_while, savedNow) => {
      live.orgId = savedNow.orgId;
      live.ownerId = savedNow.ownerId;
      seed({ id: 1, user: null, org: null, kind: 'receive_po_line' });

      expect(await firstSend(1)).toEqual({ send: false, reason: 'workspace-loading' });
      expect(owners()).toEqual([
        { id: 1, status: 'pending', organization_id: null, user_id: null, last_error: null },
      ]);
      // Still this account's work waiting to go: the badge, Sync first and the
      // sign-out prompt count it, and Unsent work does not offer it as held.
      expect(await queue.pendingCount()).toBe(1);
      expect(await cache.totalPendingCount()).toBe(1);
      expect(await queue.countHeld()).toBe(0);

      // This account's workspace load saves its choice.
      live.orgId = 'org-own';
      live.ownerId = 'u1';
      expect(await firstSend(1)).toEqual({
        send: true,
        orgId: 'org-own',
        userId: 'u1',
        adopt: true,
      });
      expect(owners()).toEqual([
        { id: 1, status: 'sending', organization_id: 'org-own', user_id: 'u1', last_error: null },
      ]);
    },
  );

  it("this account's own row queued while nothing was saved is held the same way, then sent under its own", async () => {
    live.orgId = null;
    cacheLine('l1');
    const res = await cache.updateLocalLine('l1', 4); // stamped with no workspace, as on main
    const { id } = await queue.enqueue('distribute_bundle', { bundleId: 'b1', quantity: 1 });
    expect(rows()).toEqual([
      { kind: 'record_count', organization_id: null, user_id: 'u1' },
      { kind: 'distribute_bundle', organization_id: null, user_id: 'u1' },
    ]);

    expect(await firstSend(id)).toEqual({ send: false, reason: 'workspace-loading' });
    const count = (await cache.outboxQueued()).find((r) => r.id === res?.outboxId)!;
    expect(outboxSendDecision(count, await scope.liveOutboxScope())).toEqual({
      send: false,
      reason: 'workspace-loading',
    });

    live.orgId = 'org-own';
    expect(await firstSend(id)).toEqual({
      send: true,
      orgId: 'org-own',
      userId: 'u1',
      adopt: true,
    });
    expect(outboxSendDecision(count, await scope.liveOutboxScope())).toMatchObject({
      send: true,
      orgId: 'org-own',
      userId: 'u1',
    });
  });

  it("a row queued under the account's own workspace keeps it when another account's is saved later", async () => {
    live.ownerId = 'u1';
    const { id } = await queue.enqueue('distribute_bundle', { bundleId: 'b1', quantity: 1 });
    live.orgId = 'org-b';
    live.ownerId = 'u0';
    expect(await firstSend(id)).toEqual({ send: true, orgId: 'org-a', userId: 'u1', adopt: false });
  });

  /**
   * An emptied count box's clear (B4a, main #382) is queued by the same
   * writer as a count (queueLineEdit), so it follows the same owner rules:
   * refused while the saved workspace is another account's or an older
   * build's, stamped with the account's own, and, queued while nothing was
   * saved, held until the account's own workspace is saved, then sent under
   * it (never with no workspace).
   */
  describe("an emptied box's clear follows the same rules as a count", () => {
    const line = (id: string) =>
      raw.prepare('select counted, local_dirty from cycle_count_lines where id = ?').get(id);

    it.each([
      ["another account's", 'u0'],
      ["an older build's (no owner)", null],
    ] as const)(
      'while %s workspace is saved, the clear is refused and the line keeps its count',
      async (_whose, ownerId) => {
        live.ownerId = ownerId;
        countedLine('l1');

        await expect(cache.clearLocalLine('l1')).rejects.toMatchObject({
          name: 'OutboxWorkspaceLoadingError',
          message: SENTENCE,
        });

        expect(rows()).toEqual([]);
        expect(line('l1')).toEqual({ counted: 5, local_dirty: 0 });
      },
    );

    it("under the account's own saved workspace, the clear is stamped with it", async () => {
      countedLine('l1');
      await cache.clearLocalLine('l1');
      expect(rows()).toEqual([{ kind: 'record_count', organization_id: 'org-a', user_id: 'u1' }]);
      expect(line('l1')).toEqual({ counted: null, local_dirty: 1 });
    });

    it("queued while nothing was saved, the clear is held, then sent under the account's own once saved", async () => {
      live.orgId = null;
      countedLine('l1');
      const res = await cache.clearLocalLine('l1');
      expect(rows()).toEqual([{ kind: 'record_count', organization_id: null, user_id: 'u1' }]);

      const clear = (await cache.outboxQueued()).find((r) => r.id === res?.outboxId)!;
      expect(clear.payload).toEqual({ cycleCountId: 'cc1', lineId: 'l1', clear: true });
      expect(outboxSendDecision(clear, await scope.liveOutboxScope())).toEqual({
        send: false,
        reason: 'workspace-loading',
      });
      // Still this account's work waiting to go: Post waits for it.
      expect(await cache.pendingCountFor('cc1')).toBe(1);

      live.orgId = 'org-own'; // this account's workspace load saved its choice
      const decision = outboxSendDecision(clear, await scope.liveOutboxScope());
      expect(decision).toEqual({ send: true, orgId: 'org-own', userId: 'u1', adopt: true });
      // The count drain's markSending stamps it with that workspace.
      await cache.outboxMarkSending(clear.id, { orgId: 'org-own', userId: 'u1' });
      expect(owners()).toEqual([
        {
          id: clear.id,
          status: 'sending',
          organization_id: 'org-own',
          user_id: 'u1',
          last_error: null,
        },
      ]);
    });
  });
});

/**
 * The AI shelf scan records each line on the server first, then copies the
 * count to the phone (docket B10 review). It used to copy it with
 * updateLocalLine, the offline edit path, and delete the queued row straight
 * after (SP-036). While the saved workspace was another account's,
 * updateLocalLine refused, and the scan said a count the server had saved
 * "couldn't save". mirrorRecordedCount queues nothing, so it needs no
 * workspace, and it supersedes the line's older queued counts exactly as
 * updateLocalLine does: sent after the scan, an older count would overwrite
 * the newer one on the server (the record is an absolute set).
 */
describe("the AI shelf scan's copy of a count the server recorded (mirrorRecordedCount)", () => {
  const line = (id: string) =>
    raw.prepare('select counted, local_dirty from cycle_count_lines where id = ?').get(id);
  const queued = () =>
    raw.prepare('select id, status, user_id, last_error from pending_actions order by id').all();

  it('writes the count on the line and queues nothing: the server has it', async () => {
    cacheLine('l1');
    await cache.mirrorRecordedCount('l1', 6, 'u1');
    expect(line('l1')).toEqual({ counted: 6, local_dirty: 0 });
    expect(queued()).toEqual([]);
  });

  it("needs no workspace: while the saved workspace is another account's it still copies the count, where updateLocalLine refuses", async () => {
    live.ownerId = 'u0';
    cacheLine('l1');
    await expect(cache.updateLocalLine('l1', 6)).rejects.toMatchObject({
      name: 'OutboxWorkspaceLoadingError',
    });
    await cache.mirrorRecordedCount('l1', 6, 'u1');
    expect(line('l1')).toEqual({ counted: 6, local_dirty: 0 });
    expect(queued()).toEqual([]);
  });

  it("supersedes the line's earlier queued counts as updateLocalLine does: this account's and legacy ones deleted, another account's kept as a record", async () => {
    cacheLine('l1', 1);
    cacheLine('l2', 1);
    seed({ id: 1, user: 'u1', lineId: 'l1' }); // this account's older count
    seed({ id: 2, user: 'u1', lineId: 'l1', status: 'failed' }); // in backoff
    seed({ id: 3, user: null, org: null, lineId: 'l1' }); // an older build's
    seed({ id: 4, user: 'u2', lineId: 'l1' }); // another account's, held
    seed({ id: 5, user: 'u1', lineId: 'l2' }); // another line
    await cache.mirrorRecordedCount('l1', 6, 'u1');
    expect(queued()).toEqual([
      { id: 4, status: 'rejected', user_id: 'u2', last_error: REPLACED_BY_LATER_COUNT },
      { id: 5, status: 'pending', user_id: 'u1', last_error: null },
    ]);
    expect(line('l1')).toEqual({ counted: 6, local_dirty: 0 });
    expect(line('l2')).toEqual({ counted: null, local_dirty: 1 });
  });

  // Merged with B4a: an emptied box's queued clear is an earlier edit of the
  // line too. Sent after the scan, it would uncount the line the server has
  // just counted.
  it("supersedes the line's queued clear as well: this account's deleted, another account's kept as a record", async () => {
    countedLine('l1', 3);
    await cache.clearLocalLine('l1'); // this account's emptied box, queued
    seed({ id: 50, user: 'u2', lineId: 'l1' }); // another account's held edit
    raw
      .prepare('update pending_actions set payload_json = ? where id = 50')
      .run(JSON.stringify({ cycleCountId: 'cc1', lineId: 'l1', clear: true }));
    await cache.mirrorRecordedCount('l1', 6, 'u1');
    expect(queued()).toEqual([
      { id: 50, status: 'rejected', user_id: 'u2', last_error: REPLACED_BY_LATER_COUNT },
    ]);
    expect(line('l1')).toEqual({ counted: 6, local_dirty: 0 });
  });

  it('a row for the line already on its way is left alone, and the line stays unsynced until it settles', async () => {
    cacheLine('l1', 1);
    seed({ id: 1, user: 'u1', lineId: 'l1', status: 'sending' });
    await cache.mirrorRecordedCount('l1', 6, 'u1');
    expect(queued()).toEqual([{ id: 1, status: 'sending', user_id: 'u1', last_error: null }]);
    expect(line('l1')).toEqual({ counted: 6, local_dirty: 1 });
  });

  it('a line this phone does not hold: nothing is written and nothing superseded, as updateLocalLine', async () => {
    seed({ id: 1, user: 'u1', lineId: 'l9' });
    await cache.mirrorRecordedCount('l9', 6, 'u1');
    expect(queued()).toEqual([{ id: 1, status: 'pending', user_id: 'u1', last_error: null }]);
  });
});

describe("an unrelated transaction's ROLLBACK cannot undo an outbox write (plain writes are queued)", () => {
  /**
   * Reproduced before the fix: enqueue() returned an id (the screen said
   * "Queued"), then a snapshot pull that was mid-transaction failed and rolled
   * back, and the row was gone. The single expo-sqlite connection ran the
   * plain insert INSIDE the pull's open transaction.
   */
  async function failingPullAround(write: () => Promise<unknown>) {
    const db = await import('./db');
    const conn = await db.getDb();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const pull = db.withDbTransaction(conn, async () => {
      await conn.runAsync(
        `insert into items (id, sku, name, last_synced_at) values ('p1', 'P', 'Pulled', 1)`,
      );
      await gate; // the pull is between BEGIN and COMMIT, waiting on the network
      throw new Error('pull failed');
    });
    const written = write();
    // Give an UNqueued write every chance to execute inside the open pull.
    await new Promise((r) => setTimeout(r, 30));
    release();
    await expect(pull).rejects.toThrow('pull failed');
    return written;
  }

  it('enqueue() survives: the queued row is still there after the pull rolls back', async () => {
    const res = (await failingPullAround(() =>
      queue.enqueue('receive_po_line', { poId: 'po1', lineId: 'l1', quantity: 2 }),
    )) as { id: number };
    expect(raw.prepare('select id from pending_actions').all()).toEqual([{ id: res.id }]);
    // The pull's own write was rolled back, as it should be.
    expect(raw.prepare('select count(*) as n from items').get()).toEqual({ n: 0 });
  });

  it('markRejected survives: a terminal verdict is not reverted to a replayable row', async () => {
    seed({ id: 1, user: 'u1', kind: 'receive_po_line' });
    await failingPullAround(() => queue.markRejected(1, 'refused'));
    expect(raw.prepare('select status from pending_actions where id = 1').get()).toEqual({
      status: 'rejected',
    });
  });

  it('markOk survives: a sent row is not resurrected to be sent again', async () => {
    seed({ id: 1, user: 'u1', kind: 'receive_po_line', status: 'sending' });
    await failingPullAround(() => queue.markOk(1));
    expect(raw.prepare('select count(*) as n from pending_actions').get()).toEqual({ n: 0 });
  });
});
