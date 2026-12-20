import { beforeEach, describe, expect, it, vi } from 'vitest';

// F11-3: the Items list's whole-view entry past Next's 2 MB entry limit.
// Next stores no entry over 2 MB, so a view of about a thousand rows was read
// from the database again on every visit; past SPLIT_ENTRY_BUDGET_BYTES the
// entry is stored in pieces that carry the same tag and time to live.
//
// The cache here is the stand-in of src/test/fake-data-cache.ts, which keeps
// Next's own rules (the 2 MiB refusal, the tag, the time to live, a throw
// stores nothing). The database is src/test/fake-postgrest.ts over made-up
// rows from src/test/cache-bounds-fixtures.ts.

const { adminRef, reportError } = vi.hoisted(() => ({
  adminRef: { current: null as unknown },
  reportError: vi.fn(async (..._args: unknown[]) => {}),
}));

vi.mock('next/cache', async () => {
  const { createFakeDataCache } = await import('@/test/fake-data-cache');
  const cache = createFakeDataCache();
  return {
    unstable_cache: cache.unstable_cache,
    revalidateTag: cache.revalidateTag,
    refresh: vi.fn(),
    __cache: cache,
  };
});
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminRef.current }));
vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('@/server/services/context', () => ({
  withContext: vi.fn(),
  assertPermission: vi.fn(),
  ServiceError: class ServiceError extends Error {
    internalDetail?: string;
    constructor(_code: string, detail?: string) {
      super('internal_error');
      this.internalDetail = detail;
    }
  },
}));
vi.mock('@/server/services/item-images', () => ({ ItemImagesService: class {} }));

import * as nextCache from 'next/cache';

import { INSTANT_MODE_MAX_ROWS } from '@/lib/inventory/instant-mode';
import {
  CACHE_ENTRY_LIMIT_BYTES,
  cacheEntryBytes,
  resetCacheEntryReportsForTest,
} from '@/server/services/lib/cache-entry-size';
import type { FakeDataCache } from '@/test/fake-data-cache';
import { madeUpCatalog, madeUpDisplayGroups, type MadeUpCatalog } from '@/test/cache-bounds-fixtures';
import { createFakePostgrest } from '@/test/fake-postgrest';

import { inventoryListTag, loadInventoryDataset, readInventoryDataset } from './inventory-list';

const cache = (nextCache as unknown as { __cache: FakeDataCache }).__cache;

function tablesOf(
  cat: MadeUpCatalog,
  ids?: ReadonlySet<string>,
  groups?: ReturnType<typeof madeUpDisplayGroups>,
) {
  const keep = (itemId: unknown) => (ids ? ids.has(itemId as string) : true);
  return {
    inventory_items: cat.items.filter((r) => keep(r.id)),
    item_stock_levels: cat.levels.filter((r) => keep(r.item_id)),
    item_images: cat.images.filter((r) => keep(r.item_id)),
    item_display_group_members: groups?.members ?? [],
    item_display_groups: groups?.groups ?? [],
  };
}

function seedDatabase(tables: ReturnType<typeof tablesOf>) {
  const fake = createFakePostgrest(tables);
  adminRef.current = fake.client;
  return fake;
}

const itemReads = (fake: ReturnType<typeof createFakePostgrest>) =>
  fake.reads.filter((r) => r.table === 'inventory_items' && !r.head).length;

beforeEach(() => {
  cache.reset();
  reportError.mockClear();
  resetCacheEntryReportsForTest();
});

describe('Items list whole-view entry: measured size', () => {
  it('about 2 KB a row, so the old 2 MiB limit falls at about a thousand rows', async () => {
    const cat = madeUpCatalog(1000);
    seedDatabase(tablesOf(cat));
    const dataset = await loadInventoryDataset(cat.organizationId, 'all', 'items');
    const rows = dataset!.items.length;
    const perRow = cacheEntryBytes(dataset) / rows;
    expect(perRow).toBeGreaterThan(1800);
    expect(perRow).toBeLessThan(2300);
    expect(CACHE_ENTRY_LIMIT_BYTES / perRow).toBeLessThan(1200);
    expect(CACHE_ENTRY_LIMIT_BYTES / perRow).toBeGreaterThan(850);
  });
});

describe('Items list whole-view entry past the 2 MB limit', () => {
  it('stays cached: the second visit reads nothing from the database', async () => {
    const cat = madeUpCatalog(1500);
    const fake = seedDatabase(tablesOf(cat));

    const first = await loadInventoryDataset(cat.organizationId, 'all', 'items');
    expect(first!.items).toHaveLength(1500);
    const readsAfterFirst = fake.reads.length;

    const second = await loadInventoryDataset(cat.organizationId, 'all', 'items');
    expect(second).toEqual(first);
    expect(fake.reads.length).toBe(readsAfterFirst);
    expect(cache.stats.refusedOversize).toBe(0);
  });

  it('answers the same rows, in the same order, as reading it whole would', async () => {
    const cat = madeUpCatalog(1500);
    const bigFake = seedDatabase(tablesOf(cat));
    const split = await loadInventoryDataset(cat.organizationId, 'all', 'items');
    expect(itemReads(bigFake)).toBeGreaterThan(0);

    // The oracle: the same rows read through the whole-entry path alone, three
    // sub-views that each fit one entry, joined in id order.
    const sorted = [...cat.items].sort((a, b) => ((a.id as string) < (b.id as string) ? -1 : 1));
    const thirds = [0, 1, 2].map((k) => sorted.slice(k * 500, (k + 1) * 500).map((r) => r.id as string));
    const items: unknown[] = [];
    const placement: Record<string, unknown> = {};
    for (const ids of thirds) {
      cache.reset();
      seedDatabase(tablesOf(cat, new Set(ids)));
      const part = await loadInventoryDataset(cat.organizationId, 'all', 'items');
      expect(cache.stats.writes).toBe(1);
      items.push(...part!.items);
      Object.assign(placement, part!.placement);
    }
    expect(split!.items).toEqual(items);
    expect(split!.placement).toEqual(placement);
    expect(split!.items.map((r) => r.id)).toEqual(sorted.map((r) => r.id));
  });

  it('stores pieces that each fit under the limit, with the whole entry\'s tag and time to live', async () => {
    const cat = madeUpCatalog(1500);
    seedDatabase(tablesOf(cat));
    await loadInventoryDataset(cat.organizationId, 'all', 'items');

    expect(cache.store.size).toBeGreaterThan(2);
    for (const entry of cache.store.values()) {
      expect(entry.tags).toEqual([inventoryListTag(cat.organizationId)]);
      expect(entry.expiresAt).toBe(60_000);
      expect(entry.body!.length).toBeLessThan(CACHE_ENTRY_LIMIT_BYTES * 0.9);
    }
    cache.clock.now = 61_000;
    const fake = seedDatabase(tablesOf(cat));
    await loadInventoryDataset(cat.organizationId, 'all', 'items');
    expect(itemReads(fake)).toBeGreaterThan(0);
  });

  it('one invalidation of the organization\'s tag clears every piece', async () => {
    const cat = madeUpCatalog(1500);
    const fake = seedDatabase(tablesOf(cat));
    await loadInventoryDataset(cat.organizationId, 'all', 'items');
    expect(cache.store.size).toBeGreaterThan(2);

    nextCache.revalidateTag(inventoryListTag(cat.organizationId), { expire: 0 });
    expect(cache.store.size).toBe(0);

    const before = itemReads(fake);
    await loadInventoryDataset(cat.organizationId, 'all', 'items');
    expect(itemReads(fake)).toBeGreaterThan(before);
  });

  it('a piece that is missing is read again alone and the list is whole', async () => {
    const cat = madeUpCatalog(1500);
    const fake = seedDatabase(tablesOf(cat));
    const first = await loadInventoryDataset(cat.organizationId, 'all', 'items');
    const keys = [...cache.store.keys()];
    const gone = keys.find((k) => k.includes('inventory-dataset-piece-v1'))!;
    expect(gone).toBeDefined();
    cache.store.delete(gone);

    const before = itemReads(fake);
    const again = await loadInventoryDataset(cat.organizationId, 'all', 'items');
    expect(again).toEqual(first);
    expect(again!.items).toHaveLength(1500);
    // Only that piece's slice was read (one page of inventory_items).
    expect(itemReads(fake) - before).toBe(1);
  });

  it('a piece that fails fails the whole read: never a short list, nothing cached for it', async () => {
    const cat = madeUpCatalog(1500);
    const fake = seedDatabase(tablesOf(cat));
    await loadInventoryDataset(cat.organizationId, 'all', 'items');
    const gone = [...cache.store.keys()].find((k) => k.includes('inventory-dataset-piece-v1'))!;
    cache.store.delete(gone);
    const sizeBefore = cache.store.size;

    expect(gone).toBeDefined();
    fake.failing.set('item_stock_levels', 'connection reset');
    await expect(loadInventoryDataset(cat.organizationId, 'all', 'items')).rejects.toThrow();
    expect(cache.store.size).toBe(sizeBefore);
  });

  it('two organizations never share an entry', async () => {
    const a = madeUpCatalog(1500, 7);
    const b = madeUpCatalog(1500, 99);
    const tables = tablesOf(a);
    const tb = tablesOf(b);
    seedDatabase({
      inventory_items: [...tables.inventory_items, ...tb.inventory_items],
      item_stock_levels: [...tables.item_stock_levels, ...tb.item_stock_levels],
      item_images: [...tables.item_images, ...tb.item_images],
      item_display_group_members: [],
      item_display_groups: [],
    });

    const gotA = await loadInventoryDataset(a.organizationId, 'all', 'items');
    const gotB = await loadInventoryDataset(b.organizationId, 'all', 'items');
    expect(new Set(gotA!.items.map((r) => r.id))).toEqual(new Set(a.items.map((r) => r.id)));
    expect(new Set(gotB!.items.map((r) => r.id))).toEqual(new Set(b.items.map((r) => r.id)));

    // Invalidating A leaves every entry of B in place.
    const bKeys = [...cache.store.entries()]
      .filter(([, e]) => e.tags.includes(inventoryListTag(b.organizationId)))
      .map(([k]) => k);
    expect(bKeys.length).toBeGreaterThan(2);
    nextCache.revalidateTag(inventoryListTag(a.organizationId), { expire: 0 });
    for (const k of bKeys) expect(cache.store.has(k)).toBe(true);
    for (const e of cache.store.values()) expect(e.tags).toEqual([inventoryListTag(b.organizationId)]);
  });

  it('a view of 2,000 rows (the instant-mode threshold) and its headroom stays cached', async () => {
    const cat = madeUpCatalog(INSTANT_MODE_MAX_ROWS);
    const fake = seedDatabase(tablesOf(cat));
    const first = await loadInventoryDataset(cat.organizationId, 'all', 'items');
    expect(first!.items).toHaveLength(INSTANT_MODE_MAX_ROWS);
    const reads = fake.reads.length;
    await loadInventoryDataset(cat.organizationId, 'all', 'items');
    expect(fake.reads.length).toBe(reads);
    expect(cache.stats.refusedOversize).toBe(0);
  });

  it('a view past the threshold is still not cached and still answers null', async () => {
    const cat = madeUpCatalog(INSTANT_MODE_MAX_ROWS + 1);
    seedDatabase(tablesOf(cat));
    expect(await loadInventoryDataset(cat.organizationId, 'all', 'items')).toBeNull();
    expect(cache.store.size).toBe(0);
  });

  it('a slice that holds far more than its share is read whole, uncached, with one report', async () => {
    // Every id starts with the same digit: all rows fall in one slice.
    const cat = madeUpCatalog(1500, 7, { firstHexDigit: '3' });
    const fake = seedDatabase(tablesOf(cat));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const got = await loadInventoryDataset(cat.organizationId, 'all', 'items');
    expect(got!.items).toHaveLength(1500);
    expect(got!.items.map((r) => r.id)).toEqual(
      [...cat.items.map((r) => r.id as string)].sort(),
    );
    const reports = reportError.mock.calls.filter(
      (c) => (c[1] as { tag?: string })?.tag === 'cache_entry_split.items_list_dataset_piece',
    );
    expect(reports).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain('items_list_dataset');
    // Nothing over the limit was written.
    expect(cache.stats.refusedOversize).toBe(0);
    expect(fake.reads.length).toBeGreaterThan(0);
    warn.mockRestore();
  });

  it('a marker still cached while the view has grown past the cap: answers null, as the whole read does', async () => {
    const cat = madeUpCatalog(1500);
    seedDatabase(tablesOf(cat));
    expect(await loadInventoryDataset(cat.organizationId, 'all', 'items')).not.toBeNull();
    // Keep the marker (the whole entry) and drop the pieces; the view grows to 2,100 rows.
    for (const key of [...cache.store.keys()]) {
      if (key.includes('inventory-dataset-piece-v1')) cache.store.delete(key);
    }
    expect(cache.store.size).toBe(1);
    const grown = madeUpCatalog(INSTANT_MODE_MAX_ROWS + 100, 7);
    seedDatabase(tablesOf(grown));

    expect(await loadInventoryDataset(cat.organizationId, 'all', 'items')).toBeNull();
  });

  it('the joined pieces equal the whole read, row for row: ids on slice edges, groups across slices, several holdings and photos', async () => {
    const edgeIds = [
      '00000000-0000-0000-0000-000000000000',
      '0fffffff-ffff-4fff-bfff-ffffffffffff',
      '10000000-0000-0000-0000-000000000000',
      '40000000-0000-0000-0000-000000000000',
      '7fffffff-ffff-4fff-bfff-ffffffffffff',
      '80000000-0000-0000-0000-000000000000',
      '80000000-0000-0000-0000-000000000001',
      'c0000000-0000-0000-0000-000000000000',
      'f0000000-0000-0000-0000-000000000000',
      'ffffffff-ffff-ffff-ffff-ffffffffffff',
    ];
    const cat = madeUpCatalog(1500, 7, { fixedIds: edgeIds, extraImages: true });
    const groups = madeUpDisplayGroups(cat, 6);
    seedDatabase(tablesOf(cat, undefined, groups));

    // The whole read, directly (no cache, no pieces).
    const whole = await readInventoryDataset(cat.organizationId, 'all', 'items', null);
    // The same rows through the loader: marker, then the joined pieces.
    const joined = await loadInventoryDataset(cat.organizationId, 'all', 'items');

    expect([...cache.store.keys()].some((k) => k.includes('inventory-dataset-piece-v1'))).toBe(true);
    expect(joined!.items).toEqual(whole.items);
    expect(joined!.placement).toEqual(whole.placement);
    expect(new Set(Object.keys(joined!.placement))).toEqual(new Set(Object.keys(whole.placement)));

    // The fixture really exercises what the proof claims.
    const ids = whole.items.map((r) => r.id);
    for (const id of edgeIds) expect(ids).toContain(id);
    expect(ids).toEqual([...ids].sort());
    expect(whole.items.filter((r) => r.placed_holdings.length >= 2).length).toBeGreaterThan(100);
    const photoCount = new Map<string, number>();
    for (const im of cat.images) photoCount.set(im.item_id as string, (photoCount.get(im.item_id as string) ?? 0) + 1);
    expect([...photoCount.values()].some((n) => n >= 2)).toBe(true);
    const grouped = whole.items.filter((r) => r.display_group_id !== null);
    expect(grouped.length).toBeGreaterThan(20);
    expect(new Set(grouped.map((r) => r.id.slice(0, 1))).size).toBeGreaterThanOrEqual(8);
  });

  it('no size warning for the whole entry, split or not', async () => {
    const cat = madeUpCatalog(1500);
    seedDatabase(tablesOf(cat));
    await loadInventoryDataset(cat.organizationId, 'all', 'items');
    cache.reset();
    const mid = madeUpCatalog(880);
    seedDatabase(tablesOf(mid));
    await loadInventoryDataset(mid.organizationId, 'all', 'items');
    expect(cache.store.size).toBe(1);
    expect(
      reportError.mock.calls.filter((c) => String((c[1] as { tag?: string })?.tag).startsWith('cache_entry_size.')),
    ).toEqual([]);
  });

  it('the over-budget line is logged once an hour, not on every visit', async () => {
    const cat = madeUpCatalog(1500, 7, { firstHexDigit: '3' });
    seedDatabase(tablesOf(cat));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const realNow = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(realNow);
    await loadInventoryDataset(cat.organizationId, 'all', 'items');
    await loadInventoryDataset(cat.organizationId, 'all', 'items');
    await loadInventoryDataset(cat.organizationId, 'all', 'items');
    expect(warn).toHaveBeenCalledTimes(1);
    now.mockReturnValue(realNow + 61 * 60 * 1000);
    await loadInventoryDataset(cat.organizationId, 'all', 'items');
    expect(warn).toHaveBeenCalledTimes(2);
    now.mockRestore();
    warn.mockRestore();
  });

  it('below the old limit nothing changes: one entry, the same answer, one read pass', async () => {
    const cat = madeUpCatalog(600);
    const fake = seedDatabase(tablesOf(cat));
    const first = await loadInventoryDataset(cat.organizationId, 'all', 'items');
    expect(first!.items).toHaveLength(600);
    expect(cache.store.size).toBe(1);
    const reads = fake.reads.length;
    expect(await loadInventoryDataset(cat.organizationId, 'all', 'items')).toEqual(first);
    expect(fake.reads.length).toBe(reads);
  });
});
