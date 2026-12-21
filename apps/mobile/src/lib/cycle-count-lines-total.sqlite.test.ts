import { DatabaseSync } from 'node:sqlite';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { nodeExpoDb } from './__fixtures__/expo-sqlite-node';

/**
 * C16: the count's exact line total, stored by the pull (cycle_counts.lines_total),
 * is read back with the count the scan screen and the count screen read from the
 * phone (getCycleCount). Real schema, as the other sqlite tests.
 */

const sqlite = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('expo-sqlite', () => ({ openDatabaseAsync: sqlite.open }));
vi.mock('./supabase', () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null }, error: null }) } },
  readDeviceAuthSession: async () => ({ present: true, userId: 'u1' }),
}));
vi.mock('@react-native-async-storage/async-storage', async () => {
  const { storedWorkspaceItem } = await import('./__fixtures__/saved-workspace');
  return {
    default: { getItem: async (key: string) => storedWorkspaceItem(key, { orgId: 'org-a', ownerId: 'u1' }) },
  };
});

let raw: DatabaseSync;
let cache: typeof import('./cycle-count-cache');

beforeEach(async () => {
  raw = new DatabaseSync(':memory:');
  const handle = nodeExpoDb(raw);
  sqlite.open.mockReset().mockImplementation(async () => handle);
  vi.resetModules();
  cache = await import('./cycle-count-cache');
  const db = await import('./db');
  await db.getDb();
});

function seed(id: string, total: number | null) {
  raw
    .prepare(
      `insert into cycle_counts (id, organization_id, status, last_synced_at, cached_at, lines_total)
       values (?, 'org-a', 'in_progress', 1, 1, ?)`,
    )
    .run(id, total);
}

describe('getCycleCount reads the stored total', () => {
  it('a cut count says how many lines it has', async () => {
    seed('cc-cut', 6200);
    expect((await cache.getCycleCount('cc-cut'))?.header.linesTotal).toBe(6200);
  });
  it('a whole count has none', async () => {
    seed('cc-whole', null);
    expect((await cache.getCycleCount('cc-whole'))?.header.linesTotal).toBeNull();
  });
});
