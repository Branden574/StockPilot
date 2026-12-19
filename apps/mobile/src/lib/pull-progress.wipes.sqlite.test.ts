import { DatabaseSync } from 'node:sqlite';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { nodeExpoDb } from './__fixtures__/expo-sqlite-node';
import { FULL_PULL_OWED_META_KEY, PULL_PROGRESS_META_KEY } from './snapshot-paging';

/**
 * EVERY WIPE REMOVES THE RECORD OF A PAGED PULL (snapshot-paging.ts), run on
 * the REAL db.ts over a real SQLite (node:sqlite behind the expo-sqlite
 * stand-in).
 *
 * The record names where a pull of several pages stopped. A wipe that left it
 * would let the next pull continue the pages of a cache that is gone: its last
 * page would sweep and write the cursor over a cache that holds only the pages
 * after the wipe. The same for `full_pull_owed`, the next pull being a full
 * one: a wipe is followed by a full pull anyway, so it goes too.
 *
 * Paths, as db.ts has them: deleteOrgData (a workspace switch, the workspace
 * repair, Settings > Offline cache > Clear, a pull for another account: the
 * cache-owner reset), wipeForSignOut, wipeForEviction, markCacheUnconfirmed
 * (the cache-owner adopt), and ensureSchema's rebuild of the cache tables.
 */

const sqlite = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('expo-sqlite', () => ({ openDatabaseAsync: sqlite.open }));

type Db = typeof import('./db');
let raw: DatabaseSync;
let db: Db;

const value = (key: string) =>
  (raw.prepare('select value from meta where key = ?').get(key) as { value: string } | undefined)
    ?.value ?? null;

beforeEach(async () => {
  vi.resetModules();
  raw = new DatabaseSync(':memory:');
  sqlite.open.mockReset().mockImplementation(async () => nodeExpoDb(raw));
  db = await import('./db');
  await db.getDb();
  await db.setMeta(PULL_PROGRESS_META_KEY, '{"v":1}');
  await db.setMeta(FULL_PULL_OWED_META_KEY, '1');
  await db.setMeta('last_synced_at', '2026-12-15T10:00:00.000Z');
});

describe('the keys are the ones db.ts clears', () => {
  it('named as the wipes name them', () => {
    expect(PULL_PROGRESS_META_KEY).toBe('pull_progress');
    expect(FULL_PULL_OWED_META_KEY).toBe('full_pull_owed');
  });
});

describe.each([
  ['deleteOrgData (switch, repair, Clear, a cache-owner reset)', () => db.deleteOrgData()],
  ['wipeForSignOut', () => db.wipeForSignOut()],
  ['wipeForEviction', () => db.wipeForEviction('u-evicted')],
  ['markCacheUnconfirmed (the cache-owner adopt)', () => db.markCacheUnconfirmed()],
])('%s', (_name, wipe) => {
  it('removes the record and the owed full pull, with the cursor', async () => {
    expect(value(PULL_PROGRESS_META_KEY)).not.toBeNull();
    await wipe();
    expect(value(PULL_PROGRESS_META_KEY)).toBeNull();
    expect(value(FULL_PULL_OWED_META_KEY)).toBeNull();
    expect(value('last_synced_at')).toBeNull();
  });
});

describe('the rebuild of the cache tables (a schema version bump)', () => {
  it('removes the record with the rows it was filling', async () => {
    raw.prepare("insert or replace into meta (key, value) values ('schema_version', '1')").run();
    await db.ensureSchema(nodeExpoDb(raw));
    expect(value(PULL_PROGRESS_META_KEY)).toBeNull();
    expect(value(FULL_PULL_OWED_META_KEY)).toBeNull();
  });

  it('a start on the current version leaves it alone', async () => {
    await db.ensureSchema(nodeExpoDb(raw));
    expect(value(PULL_PROGRESS_META_KEY)).toBe('{"v":1}');
  });
});
