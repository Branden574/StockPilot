import { beforeEach, describe, expect, it, vi } from 'vitest';

// F11-3 (B47's note of 2026-11-01): the Orders > New delivery-site entry. One
// value per warehouse, about 260 bytes a site, so Next's 2 MB entry limit fell
// at about 8,000 sites, below the 10,000 sites a read may answer. Past the
// entry budget it is stored in pieces with the same tag and time to live.
//
// The cache is src/test/fake-data-cache.ts (Next's own rules), the database
// src/test/fake-postgrest.ts, the rows made up (src/test/cache-bounds-fixtures.ts).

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
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));

import * as nextCache from 'next/cache';

import { LOOKUP_ROW_CEILING } from '@/server/services/lib/lookup-ceiling';
import { CACHE_ENTRY_LIMIT_BYTES, cacheEntryBytes } from '@/server/services/lib/cache-entry-size';
import type { FakeDataCache } from '@/test/fake-data-cache';
import { madeUpSiteLinks, type MadeUpSiteLink } from '@/test/cache-bounds-fixtures';
import { createFakePostgrest } from '@/test/fake-postgrest';

import { loadChartersForWarehouse } from './orders-new-catalog';

const cache = (nextCache as unknown as { __cache: FakeDataCache }).__cache;
const WH = '00000000-0000-4000-8000-0000000000b1';
const TAG = 'orders-new-v2-charters';

function seedDatabase(links: MadeUpSiteLink[]) {
  const fake = createFakePostgrest({ warehouse_charters: links as never, warehouses: [] });
  adminRef.current = fake.client;
  return fake;
}

const linkReads = (fake: ReturnType<typeof createFakePostgrest>) =>
  fake.reads.filter((r) => r.table === 'warehouse_charters').length;

/** What the answer must be: the active sites of the first `cap` links by charter id, by name then id. */
function expectedSites(links: MadeUpSiteLink[], cap = Infinity) {
  return [...links]
    .sort((a, b) => (a.charter_id < b.charter_id ? -1 : 1))
    .slice(0, cap)
    .filter((l) => l.charter.status === 'active')
    .map((l) => ({
      id: l.charter.id,
      name: l.charter.name,
      code: l.charter.code,
      address: l.charter.address,
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

beforeEach(() => {
  cache.reset();
  reportError.mockClear();
});

describe('delivery sites entry: measured size', () => {
  it('about 260 bytes a site: the 2 MiB limit falls at about 8,000, the 1.5 MB line at about 5,800', async () => {
    const links = madeUpSiteLinks(2000, WH);
    seedDatabase(links);
    const sites = await loadChartersForWarehouse(WH);
    const perSite = cacheEntryBytes(sites) / sites.length;
    expect(perSite).toBeGreaterThan(230);
    expect(perSite).toBeLessThan(300);
    expect(CACHE_ENTRY_LIMIT_BYTES / perSite).toBeLessThan(9000);
    expect(CACHE_ENTRY_LIMIT_BYTES / perSite).toBeGreaterThan(7000);
    expect(LOOKUP_ROW_CEILING).toBe(10_000);
  });
});

describe('delivery sites entry past the 2 MB limit', () => {
  it('9,000 sites stay cached: the second visit reads nothing', async () => {
    const links = madeUpSiteLinks(9000, WH);
    const fake = seedDatabase(links);
    const first = await loadChartersForWarehouse(WH);
    expect(first).toHaveLength(9000);
    const reads = linkReads(fake);

    expect(await loadChartersForWarehouse(WH)).toEqual(first);
    expect(linkReads(fake)).toBe(reads);
    expect(cache.stats.refusedOversize).toBe(0);
  });

  it('answers the same sites, in the same order, as reading them whole would', async () => {
    const links = madeUpSiteLinks(9000, WH, 11, 7);
    seedDatabase(links);
    const got = await loadChartersForWarehouse(WH);
    expect(got).toEqual(expectedSites(links));
  });

  it('the ceiling of 10,000 sites stays cacheable', async () => {
    const links = madeUpSiteLinks(LOOKUP_ROW_CEILING - 1, WH);
    const fake = seedDatabase(links);
    const first = await loadChartersForWarehouse(WH);
    expect(first).toEqual(expectedSites(links));
    const reads = linkReads(fake);
    await loadChartersForWarehouse(WH);
    expect(linkReads(fake)).toBe(reads);
    expect(cache.stats.refusedOversize).toBe(0);
  });

  it('past the ceiling the answer is still the first 10,000 links by charter, reported once, and cached', async () => {
    const links = madeUpSiteLinks(LOOKUP_ROW_CEILING + 300, WH, 5, 9);
    const fake = seedDatabase(links);
    const first = await loadChartersForWarehouse(WH);
    expect(first).toEqual(expectedSites(links, LOOKUP_ROW_CEILING));
    expect(
      reportError.mock.calls.filter((c) => (c[1] as { tag?: string })?.tag === 'lookup_ceiling.orders_new.delivery_sites'),
    ).toHaveLength(1);
    const reads = linkReads(fake);
    expect(await loadChartersForWarehouse(WH)).toEqual(first);
    expect(linkReads(fake)).toBe(reads);
  });

  it('stores pieces under the limit with the whole entry\'s tag and 300 s time to live', async () => {
    seedDatabase(madeUpSiteLinks(9000, WH));
    await loadChartersForWarehouse(WH);
    expect(cache.store.size).toBeGreaterThan(2);
    for (const entry of cache.store.values()) {
      expect(entry.tags).toEqual([TAG]);
      expect(entry.expiresAt).toBe(300_000);
      expect(entry.body!.length).toBeLessThan(CACHE_ENTRY_LIMIT_BYTES * 0.9);
    }
  });

  it('one invalidation of the tag clears every piece', async () => {
    const fake = seedDatabase(madeUpSiteLinks(9000, WH));
    await loadChartersForWarehouse(WH);
    expect(cache.store.size).toBeGreaterThan(2);
    nextCache.revalidateTag(TAG, { expire: 0 });
    expect(cache.store.size).toBe(0);
    const before = linkReads(fake);
    await loadChartersForWarehouse(WH);
    expect(linkReads(fake)).toBeGreaterThan(before);
  });

  it('a piece that is missing is read again alone and the list is whole', async () => {
    const links = madeUpSiteLinks(9000, WH);
    const fake = seedDatabase(links);
    const first = await loadChartersForWarehouse(WH);
    const gone = [...cache.store.keys()].find((k) => k.includes('charters-piece'))!;
    expect(gone).toBeDefined();
    cache.store.delete(gone);
    const before = linkReads(fake);
    expect(await loadChartersForWarehouse(WH)).toEqual(first);
    expect(linkReads(fake) - before).toBeGreaterThan(0);
    expect(first).toHaveLength(9000);
  });

  it('a piece that fails fails the read: never a short list', async () => {
    const fake = seedDatabase(madeUpSiteLinks(9000, WH));
    await loadChartersForWarehouse(WH);
    const gone = [...cache.store.keys()].find((k) => k.includes('charters-piece'))!;
    cache.store.delete(gone);
    fake.failing.set('warehouse_charters', 'connection reset');
    await expect(loadChartersForWarehouse(WH)).rejects.toThrow();
  });

  it('two warehouses never share an entry', async () => {
    const WH2 = '00000000-0000-4000-8000-0000000000b2';
    const a = madeUpSiteLinks(9000, WH, 3);
    const b = madeUpSiteLinks(9000, WH2, 4);
    seedDatabase([...a, ...b]);
    const gotA = await loadChartersForWarehouse(WH);
    const gotB = await loadChartersForWarehouse(WH2);
    expect(gotA).toEqual(expectedSites(a));
    expect(gotB).toEqual(expectedSites(b));
  });

  it('a piece over the budget is read whole, uncached, with one report', async () => {
    // Every charter id starts with the same digit: all sites fall in one slice.
    const links = madeUpSiteLinks(9000, WH).map((l) => {
      const id = `5${l.charter_id.slice(1)}`;
      return { ...l, charter_id: id, charter: { ...l.charter, id } };
    });
    seedDatabase(links);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const got = await loadChartersForWarehouse(WH);
    expect(got).toEqual(expectedSites(links));
    expect(
      reportError.mock.calls.filter(
        (c) => (c[1] as { tag?: string })?.tag === 'cache_entry_split.orders_new_delivery_sites_piece',
      ),
    ).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(cache.stats.refusedOversize).toBe(0);
    warn.mockRestore();
  });

  it('below the old limit nothing changes: one entry, one read pass', async () => {
    const links = madeUpSiteLinks(3000, WH);
    const fake = seedDatabase(links);
    const first = await loadChartersForWarehouse(WH);
    expect(first).toEqual(expectedSites(links));
    expect(cache.store.size).toBe(1);
    const reads = linkReads(fake);
    await loadChartersForWarehouse(WH);
    expect(linkReads(fake)).toBe(reads);
  });
});
