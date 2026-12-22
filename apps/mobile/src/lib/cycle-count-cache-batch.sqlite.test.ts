import { DatabaseSync } from 'node:sqlite';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { nodeExpoDb, type ExpoDbStandIn } from './__fixtures__/expo-sqlite-node';

/**
 * Docket F11 count-open: storing a fetched count's lines was two awaited native
 * calls per line (a select and an insert), one after the other. It is now one
 * read of the lines holding a pending local edit and multi-row statements in
 * chunks, in the same one transaction. The stored result must be the same, row
 * for row: this runs the old per-line code (copied here as the reference) and
 * the new on the same made-up inputs and compares the whole table, in row order.
 * Real SQLite and the real schema (db.ts). Made-up data only.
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

type Cache = typeof import('./cycle-count-cache');
type Line = Parameters<Cache['cacheCycleCount']>[1][number];

let cache: Cache;
let calls: string[] = [];
let raw: DatabaseSync;
let db: ExpoDbStandIn;

async function freshDb(): Promise<{ raw: DatabaseSync; db: ExpoDbStandIn }> {
  const r = new DatabaseSync(':memory:');
  const handle = nodeExpoDb(r, { beforeCall: (sql) => void calls.push(sql) });
  sqlite.open.mockReset().mockImplementation(async () => handle);
  vi.resetModules();
  cache = await import('./cycle-count-cache');
  await (await import('./db')).getDb();
  calls = [];
  return { raw: r, db: handle };
}

beforeEach(async () => {
  ({ raw, db } = await freshDb());
});

/** The per-line loop of cacheCycleCount before this change, verbatim. */
async function oldWriteLines(d: ExpoDbStandIn, countId: string, lines: Line[]): Promise<void> {
  for (const line of lines) {
    const existing = await d.getFirstAsync<{ local_dirty: number }>(
      'select local_dirty from cycle_count_lines where id = ?',
      [line.id],
    );
    if (existing && existing.local_dirty === 1) {
      await d.runAsync(
        `update cycle_count_lines
             set item_name = ?, item_sku = ?, item_barcode = ?,
                 item_variant_label = ?, expected = ?, updated_at = ?
           where id = ?`,
        [line.itemName, line.itemSku, line.itemBarcode, line.itemVariantLabel ?? null, line.expected, line.updatedAt, line.id],
      );
      continue;
    }
    await d.runAsync(
      `insert or replace into cycle_count_lines
           (id, count_id, item_id, item_name, item_sku, item_barcode,
            item_variant_label, expected, counted, updated_at, local_dirty,
            offline_captured_at)
         values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      [
        line.id,
        countId,
        line.itemId,
        line.itemName,
        line.itemSku,
        line.itemBarcode,
        line.itemVariantLabel ?? null,
        line.expected,
        line.counted,
        line.updatedAt,
        line.offlineCapturedAt ?? null,
      ],
    );
  }
}

function mk(i: number, over: Partial<Line> = {}): Line {
  return {
    id: `l${i}`,
    itemId: `item-${i}`,
    itemName: `Made-up item ${i}`,
    itemSku: `MU-${i}`,
    itemBarcode: i % 3 === 0 ? null : `99${i}`,
    itemVariantLabel: i % 4 === 0 ? `Size ${i % 7}` : undefined,
    expected: i % 11,
    counted: i % 5 === 0 ? null : i % 9,
    updatedAt: i % 2 === 0 ? `2026-12-0${(i % 9) + 1}T10:00:00.000Z` : null,
    offlineCapturedAt: i % 6 === 0 ? '2026-12-01T09:00:00.000Z' : undefined,
    ...over,
  };
}

/** Rows already on the phone before the fetch lands: clean, dirty, another count's. */
const SEED = `
  insert into cycle_count_lines (id, count_id, item_id, item_name, expected, counted, local_dirty, offline_captured_at)
  values
    ('l1', 'cc1', 'item-1', 'Old name 1', 1, 4, 1, 'keepme'),
    ('l2', 'cc1', 'item-2', 'Old name 2', 2, 5, 0, null),
    ('l7', 'cc1', 'item-7', 'Old name 7', 3, 9, 1, null),
    ('l9', 'cc-other', 'item-9', 'Other count', 1, 1, 0, null),
    ('l12', 'cc-other', 'item-12', 'Other count dirty', 1, 6, 1, null),
    ('gone', 'cc1', 'item-x', 'Not in the fetch', 1, 2, 0, null);
`;

function dump(r: DatabaseSync): unknown[] {
  return r.prepare('select rowid as rid, * from cycle_count_lines order by rowid').all();
}

async function bothWays(lines: Line[], seed = SEED) {
  const a = await freshDb();
  a.raw.exec(seed);
  await oldWriteLines(a.db, 'cc1', lines);
  const old = dump(a.raw);
  const b = await freshDb();
  b.raw.exec(seed);
  await b.db.withTransactionAsync(async () => {
    await cache.writeCountLines(b.db, 'cc1', lines);
  });
  return { old, now: dump(b.raw) };
}

describe('the batched write stores exactly what the per-line write stored', () => {
  it('a mix of new lines, clean lines to replace, dirty lines to keep, another count\'s rows', async () => {
    const lines = Array.from({ length: 40 }, (_, i) => mk(i + 1));
    const { old, now } = await bothWays(lines);
    expect(now).toEqual(old);
    expect(old.length).toBeGreaterThan(30); // the comparison is not of two empty tables
  });

  it('dirty lines keep counted, local_dirty and the capture time; clean ones take the server\'s', async () => {
    const lines = Array.from({ length: 15 }, (_, i) => mk(i + 1, { counted: 77, offlineCapturedAt: 'server-time' }));
    const { now } = await bothWays(lines);
    const byId = new Map((now as { id: string; counted: number; local_dirty: number; offline_captured_at: string | null; item_name: string; count_id: string }[]).map((r) => [r.id, r]));
    expect(byId.get('l1')).toMatchObject({ counted: 4, local_dirty: 1, offline_captured_at: 'keepme', item_name: 'Made-up item 1' });
    expect(byId.get('l7')).toMatchObject({ counted: 9, local_dirty: 1, offline_captured_at: null });
    // another count's dirty row with the same id is refreshed too, as before (the old select was by id alone)
    expect(byId.get('l12')).toMatchObject({ counted: 6, local_dirty: 1, count_id: 'cc-other', item_name: 'Made-up item 12' });
    expect(byId.get('l2')).toMatchObject({ counted: 77, local_dirty: 0, offline_captured_at: 'server-time' });
    expect(byId.get('gone')).toBeDefined(); // nothing is deleted
  });

  it('a repeated id inside one fetch: the last one wins, as one-at-a-time did', async () => {
    const lines = [mk(30), mk(31), mk(30, { itemName: 'second copy', counted: 3 }), mk(1, { itemName: 'dirty twice' }), mk(1, { itemName: 'dirty twice, last' })];
    const { old, now } = await bothWays(lines);
    expect(now).toEqual(old);
  });

  it('across chunk edges: exactly one chunk, one over, several chunks', async () => {
    for (const n of [0, 1, 49, 50, 51, 100, 101, 230]) {
      const lines = Array.from({ length: n }, (_, i) => mk(i + 1));
      const { old, now } = await bothWays(lines);
      expect(now, `n=${n}`).toEqual(old);
    }
  });

  it('every line dirty, and no existing rows at all', async () => {
    const allDirty = Array.from({ length: 60 }, (_, i) => `('d${i}', 'cc1', 'item-d${i}', 'x', 1, ${i}, 1, null)`).join(',');
    const seed = `insert into cycle_count_lines (id, count_id, item_id, item_name, expected, counted, local_dirty, offline_captured_at) values ${allDirty};`;
    const lines = Array.from({ length: 60 }, (_, i) => mk(i, { id: `d${i}` }));
    const r1 = await bothWays(lines, seed);
    expect(r1.now).toEqual(r1.old);
    const r2 = await bothWays(lines, '');
    expect(r2.now).toEqual(r2.old);
  });

  it('values that are null, zero, empty, quotes and accents come out the same', async () => {
    const lines = [
      mk(40, { itemName: "O'Brien \"Large\" crate — é", itemSku: '', itemBarcode: null, counted: 0, expected: 0, updatedAt: null }),
      mk(41, { counted: null, itemVariantLabel: null }),
      mk(2, { itemName: 'clean replaced' }),
    ];
    const { old, now } = await bothWays(lines);
    expect(now).toEqual(old);
  });
});

describe('the number of native calls', () => {
  const header = {
    id: 'cc1',
    organizationId: 'org-a',
    warehouseId: null,
    warehouseName: null,
    status: 'in_progress',
    startedAt: '2026-12-01T00:00:00.000Z',
  };

  it.each([1000, 5000])('cacheCycleCount with %i lines: a small constant plus n per chunk', async (n) => {
    raw.exec(SEED);
    const lines = Array.from({ length: n }, (_, i) => mk(i + 1));
    calls = [];
    const written = await cache.cacheCycleCount(header, lines, await cache.cacheWriteScope());
    expect(written).toBe(true);
    const total = calls.length;
    // Before: 2 per line (about 2,000 and 10,000). Now: about n/50 inserts + about 7 fixed.
    expect(total).toBeLessThanOrEqual(Math.ceil(n / 50) + 15);
    expect(raw.prepare('select count(*) as c from cycle_count_lines').get()).toEqual({ c: n + 1 }); // the n fetched lines and the one stored line the fetch did not list
  });

  it('the per-line version really did about two calls per line (the reference counts what the test claims)', async () => {
    raw.exec(SEED);
    const lines = Array.from({ length: 200 }, (_, i) => mk(i + 1));
    calls = [];
    await oldWriteLines(db, 'cc1', lines);
    expect(calls.length).toBe(400);
  });

  it('the calls do not grow with the lines beyond n/chunk', async () => {
    raw.exec(SEED);
    calls = [];
    await db.withTransactionAsync(async () => {
      await cache.writeCountLines(db, 'cc1', Array.from({ length: 1000 }, (_, i) => mk(i + 1)));
    });
    const small = calls.length;
    calls = [];
    await db.withTransactionAsync(async () => {
      await cache.writeCountLines(db, 'cc1', Array.from({ length: 5000 }, (_, i) => mk(i + 1)));
    });
    expect(small).toBeLessThanOrEqual(1000 / 50 + 5);
    expect(calls.length).toBeLessThanOrEqual(5000 / 50 + 5);
  });
});
