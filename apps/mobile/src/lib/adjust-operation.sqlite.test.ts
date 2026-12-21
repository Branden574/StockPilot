import { DatabaseSync } from 'node:sqlite';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { nodeExpoDb } from './__fixtures__/expo-sqlite-node';
import { requestFingerprint } from './adjust-operation';
import { queuedAdjustPayload } from './adjust-outbox';

/**
 * F11-5 (V1): the SQL of the keyed offline adjustment, run against the REAL
 * schema (the harness of adjust-outbox.sqlite.test.ts): the id written with the
 * hand-off, a keyed row left 'sending' being read as waiting, app start leaving
 * it alone.
 */

const sqlite = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('expo-sqlite', () => ({ openDatabaseAsync: sqlite.open }));

const live = vi.hoisted(() => ({ orgId: 'org-a' as string | null, userId: 'u1' as string | null }));
vi.mock('./supabase', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null }, error: null }) } },
  readDeviceAuthSession: async () => ({ present: live.userId !== null, userId: live.userId }),
}));
vi.mock('@react-native-async-storage/async-storage', async () => {
  const { storedWorkspaceItem } = await import('./__fixtures__/saved-workspace');
  return {
    default: {
      getItem: async (key: string) =>
        storedWorkspaceItem(key, { orgId: live.orgId, ownerId: live.userId }),
    },
  };
});

type Queue = typeof import('./queue');
type Db = typeof import('./db');

let raw: DatabaseSync;
let queue: Queue;
let db: Db;

const KEY = '3f1b9c52-7a4e-4d1c-9b0e-5a6d2c8e1f40';
const REQUEST = requestFingerprint('item-1', { quantityChange: -1 });

beforeEach(async () => {
  live.orgId = 'org-a';
  live.userId = 'u1';
  raw = new DatabaseSync(':memory:');
  const handle = nodeExpoDb(raw);
  sqlite.open.mockReset().mockImplementation(async () => handle);
  vi.resetModules();
  queue = await import('./queue');
  db = await import('./db');
  await db.getDb();
});

function payload(itemId: string, q: number, extra: Record<string, unknown> = {}) {
  return {
    ...queuedAdjustPayload({
      itemId,
      body: { quantityChange: q, reasonCode: 'damaged' },
      itemLabel: `Item ${itemId}`,
      queuedAt: 1_000,
    }),
    ...extra,
  };
}

function seed(id: number, kind: string, p: Record<string, unknown>, status: string, user = 'u1') {
  raw
    .prepare(
      `insert into pending_actions
         (id, kind, idempotency_key, payload_json, created_at, status, organization_id, user_id, sends_open)
       values (?, ?, ?, ?, ?, ?, 'org-a', ?, 0)`,
    )
    .run(id, kind, `k${id}`, JSON.stringify(p), id, status, user);
}

const row = (id: number) =>
  raw.prepare('select status, payload_json, attempts, sends_open from pending_actions where id = ?').get(id) as {
    status: string;
    payload_json: string;
    attempts: number;
    sends_open: number;
  };

describe('markSending writes the id in the same statement that marks the hand-off', () => {
  it('a keyed first send: operationId and operationRequest are in the payload, status sending, counts as today', async () => {
    const { id } = await queue.enqueue('adjust_stock', payload('item-1', -1));
    await queue.markSending(id, {
      orgId: 'org-a',
      userId: 'u1',
      mark: { keyed: { operationId: KEY, request: REQUEST } },
    });
    const r = row(id);
    expect(r.status).toBe('sending');
    expect(r.attempts).toBe(1);
    expect(r.sends_open).toBe(1);
    const p = JSON.parse(r.payload_json) as Record<string, unknown>;
    expect(p.operationId).toBe(KEY);
    expect(p.operationRequest).toBe(REQUEST);
    // The rest of the request is untouched.
    expect(p.quantityChange).toBe(-1);
    expect(p.reasonCode).toBe('damaged');
    expect(p.itemId).toBe('item-1');
  });

  it('no mark: the payload is byte for byte what was queued', async () => {
    const { id } = await queue.enqueue('adjust_stock', payload('item-1', -1));
    const before = row(id).payload_json;
    await queue.markSending(id, { orgId: 'org-a', userId: 'u1' });
    expect(row(id).payload_json).toBe(before);
  });

  it('strip: a carried id is removed, so a row sent without it is never read as keyed', async () => {
    const { id } = await queue.enqueue(
      'adjust_stock',
      payload('item-1', -1, { operationId: KEY, operationRequest: REQUEST }),
    );
    await queue.markSending(id, { orgId: 'org-a', userId: 'u1', mark: { strip: true } });
    const p = JSON.parse(row(id).payload_json) as Record<string, unknown>;
    expect(p).not.toHaveProperty('operationId');
    expect(p).not.toHaveProperty('operationRequest');
    expect(p.quantityChange).toBe(-1);
  });

  it('two quick taps: two rows with two different keys', async () => {
    const a = await queue.enqueue('adjust_stock', payload('item-1', -1));
    const b = await queue.enqueue('adjust_stock', payload('item-1', -1));
    expect(a.idempotencyKey).not.toBe(b.idempotencyKey);
    expect(a.id).not.toBe(b.id);
  });
});

describe('a keyed adjustment left sending is waiting work', () => {
  beforeEach(() => {
    seed(1, 'adjust_stock', payload('item-1', -1, { operationId: KEY, operationRequest: REQUEST }), 'sending');
    seed(2, 'adjust_stock', payload('item-2', -1), 'sending'); // an older build's send
    seed(3, 'adjust_stock', payload('item-3', 1), 'pending');
    seed(4, 'adjust_stock', payload('item-4', 1, { operationId: KEY }), 'rejected');
    seed(5, 'adjust_stock', payload('item-5', 1, { operationId: KEY, operationRequest: REQUEST }), 'sending', 'u2');
  });

  it('the drain reads it (oldest first) and not the unkeyed sending row or the rejected one', async () => {
    expect((await queue.listPending()).map((r) => r.id)).toEqual([1, 3, 5]);
  });

  it('it counts as waiting for the live account (not another account’s), and as held for the other', async () => {
    expect(await queue.pendingCount()).toBe(2); // 1 and 3
    expect(await queue.countHeld()).toBe(1); // 5, held for u2
  });

  it('the item screen still counts it as queued for its item', async () => {
    expect(await queue.pendingAdjustFor('item-1')).toEqual({ count: 1, net: -1 });
  });
});

describe('app start', () => {
  it('a keyed row left sending is kept as it is; an unkeyed adjustment is parked; other kinds are re-queued', async () => {
    seed(1, 'adjust_stock', payload('item-1', -1, { operationId: KEY, operationRequest: REQUEST }), 'sending');
    seed(2, 'adjust_stock', payload('item-2', -1), 'sending');
    seed(3, 'receive_po_line', { poId: 'po1' }, 'sending');
    await db.initDb();
    const status = (id: number) => row(id).status;
    expect(status(1)).toBe('sending');
    expect(status(2)).toBe('rejected');
    expect(status(3)).toBe('pending');
    expect((await queue.listPending()).map((r) => r.id)).toEqual([1, 3]);
  });
});
