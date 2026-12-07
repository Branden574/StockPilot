import { DatabaseSync } from 'node:sqlite';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { nodeExpoDb } from './__fixtures__/expo-sqlite-node';

/**
 * A COUNT OF A WORKSPACE THE ACCOUNT IS NO LONGER IN keeps its line's unsaved
 * marker while it is held (review of docket B170, rule 1d), EXECUTED end to
 * end: the real schema, the real outbox reads and writes
 * (cycle-count-cache.ts), the real membership answers (set-up-inputs.ts) and
 * the real drain loop. Only the network, api() and the device session are
 * faked.
 *
 * While the removal is not confirmed the row is held: not sent, not parked,
 * and its line stays `local_dirty = 1`, so a pull never writes over the
 * counted value (cacheCycleCount keeps a dirty line's count). Only a second
 * answer, ten minutes on in the same sign-in, parks it: outboxReject clears
 * the marker as it parks the row, and the count is kept on the parked row,
 * shown in Settings > Unsent work. An answer that lists the workspace again
 * sends it, and the marker clears as for any count the server took.
 */

const sqlite = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('expo-sqlite', () => ({ openDatabaseAsync: sqlite.open }));
vi.mock('react-native', () => ({
  AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
}));
vi.mock('expo-network', () => ({
  getNetworkStateAsync: vi.fn(async () => ({ isConnected: true, isInternetReachable: true })),
  addNetworkStateListener: vi.fn(() => ({ remove: vi.fn() })),
}));
vi.mock('./account-disabled-state', () => ({ getAccountDisabled: () => false }));
const sent = vi.hoisted(() => ({ bodies: [] as Record<string, unknown>[] }));
vi.mock('./api', () => ({
  api: vi.fn(async (_path: string, opts: { body: unknown }) => {
    sent.bodies.push(
      (typeof opts.body === 'function' ? (opts.body as () => unknown)() : opts.body) as Record<
        string,
        unknown
      >,
    );
  }),
}));
vi.mock('./supabase', () => ({
  readDeviceAuthSession: async () => ({ present: true, userId: 'u1' }),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => 'org-a' },
}));

let raw: DatabaseSync;
let clock = 0;
let inputs: typeof import('./set-up-inputs');

/** A membership answer for u1 that lists `orgIds` (made-up workspaces). */
function answer(orgIds: string[]): void {
  inputs.recordMembershipInputs(
    'u1',
    orgIds.map((organizationId) => ({
      organizationId,
      role: 'staff',
      organization: { name: organizationId, mfa_policy: 'optional' },
    })),
    inputs.beginSetUpRead(),
  );
}

const line = () =>
  raw.prepare("select counted, local_dirty from cycle_count_lines where id = 'L1'").get();
const row = () => raw.prepare('select status, last_error from pending_actions where id = 1').get();

beforeEach(async () => {
  sent.bodies = [];
  raw = new DatabaseSync(':memory:');
  const handle = nodeExpoDb(raw);
  sqlite.open.mockReset().mockImplementation(async () => handle);
  vi.resetModules();
  await (await import('./db')).getDb();
  clock = 1_000_000;
  (await import('./monotonic-clock')).setMonotonicClockForTests(() => clock);
  inputs = await import('./set-up-inputs');
  // The member counted 7 on a line whose server count is 10, offline.
  raw
    .prepare(
      `insert into cycle_count_lines (id, count_id, item_id, expected, counted, local_dirty)
       values ('L1', 'cc1', 'i1', 10, 7, 1)`,
    )
    .run();
  raw
    .prepare(
      `insert into pending_actions
         (id, kind, idempotency_key, payload_json, created_at, status, attempts,
          organization_id, user_id)
       values (1, 'record_count', 'k1', ?, 1, 'pending', 0, 'org-a', 'u1')`,
    )
    .run(JSON.stringify({ cycleCountId: 'cc1', lineId: 'L1', countedQuantity: 7 }));
  // u1 was in org-a and org-b.
  answer(['org-a', 'org-b']);
});

describe('a held count keeps its line marked unsaved; only a confirmed removal parks it', () => {
  it('one answer without org-a: held, the line still unsaved; a second ten minutes on parks it and clears the marker', async () => {
    const { cycleCountSync } = await import('./cycle-count-sync');
    answer(['org-b']);
    await cycleCountSync.forceSync();
    expect(sent.bodies).toEqual([]);
    expect(row()).toEqual({ status: 'pending', last_error: null });
    expect(line()).toEqual({ counted: 7, local_dirty: 1 });

    // Under ten minutes on: still held.
    clock += inputs.REMOVAL_CONFIRM_AFTER_MS - 1;
    answer(['org-b']);
    await cycleCountSync.forceSync();
    expect(row()).toMatchObject({ status: 'pending' });
    expect(line()).toEqual({ counted: 7, local_dirty: 1 });

    clock += 1;
    answer(['org-b']);
    await cycleCountSync.forceSync();
    expect(sent.bodies).toEqual([]);
    const parked = row() as { status: string; last_error: string };
    expect(parked.status).toBe('rejected');
    expect(parked.last_error).toMatch(/no longer a member/i);
    // Parked: the marker is cleared with it, and the counted value is on the
    // parked row, not on the line.
    expect(line()).toEqual({ counted: 7, local_dirty: 0 });
    const payload = raw.prepare('select payload_json from pending_actions where id = 1').get() as {
      payload_json: string;
    };
    expect(JSON.parse(payload.payload_json)).toMatchObject({ countedQuantity: 7 });
  });

  it('listed again before the second answer: sent, and the marker clears as for any count the server took', async () => {
    const { cycleCountSync } = await import('./cycle-count-sync');
    answer(['org-b']);
    await cycleCountSync.forceSync();
    expect(line()).toEqual({ counted: 7, local_dirty: 1 });
    clock += 5 * 60_000;
    answer(['org-a', 'org-b']);
    await cycleCountSync.forceSync();
    expect(sent.bodies.map((b) => b.countedQuantity)).toEqual([7]);
    expect(raw.prepare('select count(*) as n from pending_actions').get()).toEqual({ n: 0 });
    expect(line()).toEqual({ counted: 7, local_dirty: 0 });
  });
});
