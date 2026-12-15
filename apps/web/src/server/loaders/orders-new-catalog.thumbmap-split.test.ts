import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// F11-2: the Orders > New photo map (and the Rentals > New page that shares it).
// One value per warehouse, about 528 bytes a photographed item, so Next's 2 MiB
// entry limit fell at about 3,970 items and past it every visit re-read every
// image row and re-signed every photo. Past the entry budget the map is stored
// in pieces (by the first digits of the ITEM id) with the same tag and time to
// live; every cached value carries the time it was signed, and an address is
// never handed out with less than one day of its signature left.
//
// The cache is src/test/fake-data-cache.ts (Next's own rules), the database
// src/test/fake-postgrest.ts, the storage and the rows src/test/photo-map-fixtures.ts.

const { adminRef, reportError } = vi.hoisted(() => ({
  adminRef: { current: null as unknown },
  reportError: vi.fn(async (..._args: unknown[]) => {}),
}));

vi.mock('server-only', () => ({}));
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

import {
  CACHE_ENTRY_LIMIT_BYTES,
  cacheEntryBytes,
  resetCacheEntryReportsForTest,
} from '@/server/services/lib/cache-entry-size';
import {
  SPLIT_ENTRY_BUDGET_BYTES,
  isSplitMarker,
  uuidSlice,
  type SplitCount,
} from '@/server/services/lib/split-cache';
import type { FakeDataCache } from '@/test/fake-data-cache';
import { createFakePostgrest } from '@/test/fake-postgrest';
import {
  createFakeStorage,
  EDGE_ITEM_IDS,
  madeUpPhotoRows,
  pathInSlice,
  signedAddress,
  type ImageRowFixture,
} from '@/test/photo-map-fixtures';

import {
  loadCatalogThumbMapCached,
  prewarmOrdersNewCatalog,
  type CatalogItemMedia,
} from './orders-new-catalog';

const cache = (nextCache as unknown as { __cache: FakeDataCache }).__cache;
const ORG = '00000000-0000-4000-8000-00000000000a';
const ORG2 = '00000000-0000-4000-8000-0000000000fa';
const WH = '00000000-0000-4000-8000-0000000000b1';
const WH2 = '00000000-0000-4000-8000-0000000000b2';
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-12-14T12:00:00.000Z');
const SIGN_LIFETIME_SEC = 30 * 24 * 60 * 60;

let storage: ReturnType<typeof createFakeStorage>;
let fake: ReturnType<typeof createFakePostgrest>;

function seed(rows: ImageRowFixture[]) {
  fake = createFakePostgrest({ item_images: rows as never });
  adminRef.current = { from: fake.client.from, storage: storage.storage };
}
const imageReads = () => fake.reads.filter((r) => r.table === 'item_images').length;
const setNow = (ms: number) => vi.setSystemTime(ms);

/** The number of pieces the first read stored, and the key of one of them. */
const pieceCount = () => pieceKeys().length;
const piece = (i: number) => pieceKey(ORG, WH, pieceCount(), i)!;
const inPiece = (i: number, n: number) => (path: string) => pathInSlice(path, uuidSlice(n as SplitCount, i));

/** What the answer must be, worked out from the rows alone: the first photo of each item by primary, sort order, id. */
function expectedMedia(rows: ImageRowFixture[], at: number): Record<string, CatalogItemMedia> {
  const first = new Map<string, ImageRowFixture>();
  const ordered = [...rows].sort(
    (a, b) =>
      Number(b.is_primary) - Number(a.is_primary) ||
      (a.sort_order as number) - (b.sort_order as number) ||
      ((a.id as string) < (b.id as string) ? -1 : 1),
  );
  for (const r of ordered) if (!first.has(r.item_id as string)) first.set(r.item_id as string, r);
  const out: Record<string, CatalogItemMedia> = {};
  for (const [id, r] of first) {
    const path = (r.storage_path ?? r.thumb_path) as string | null;
    if (path) out[id] = { url: signedAddress(path, at), lqip: null };
    else if (r.lqip) out[id] = { url: null, lqip: r.lqip as string };
  }
  return out;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  setNow(T0);
  cache.reset();
  reportError.mockClear();
  resetCacheEntryReportsForTest();
  storage = createFakeStorage(() => Date.now());
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const entries = () => cache.keysWith('thumbmap');
const pieceKeys = () => cache.keysWith('thumbmap-piece');
/** The cache key of piece `index` of `count` for this organization and warehouse. */
const pieceKey = (org: string, wh: string, count: number, index: number) =>
  pieceKeys().find((k) => k.endsWith(`-${JSON.stringify([org, wh, count, index])}`));

describe('measured size of the map entry, before and after', () => {
  it('3,000 photographed items stay one whole entry; 10,000 are a marker and pieces, none over the budget', async () => {
    const small = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 3000 });
    seed(small.rows);
    const media = await loadCatalogThumbMapCached(ORG, WH);
    expect(Object.keys(media)).toHaveLength(3000);
    const wholeBytes = cacheEntryBytes(media);
    // About 528 bytes an item (the deep dive's measure), over the old 1.5 MB line and under the budget.
    expect(wholeBytes / 3000).toBeGreaterThan(500);
    expect(wholeBytes / 3000).toBeLessThan(560);
    expect(wholeBytes).toBeLessThan(SPLIT_ENTRY_BUDGET_BYTES);
    expect(pieceKeys()).toHaveLength(0);
    expect(cache.stats.refusedOversize).toBe(0);

    cache.reset();
    const big = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 10_000 });
    seed(big.rows);
    const bigMedia = await loadCatalogThumbMapCached(ORG, WH);
    expect(Object.keys(bigMedia)).toHaveLength(10_000);
    expect(cacheEntryBytes(bigMedia)).toBeGreaterThan(CACHE_ENTRY_LIMIT_BYTES);
    expect(pieceKeys()).toHaveLength(8);
    const marker = [...cache.store.entries()].find(([k]) => !k.includes('piece'))![1];
    expect(isSplitMarker(JSON.parse(marker.body!))).toBe(true);
    for (const key of pieceKeys()) {
      const body = cache.store.get(key)!.body!;
      expect(cacheEntryBytes(JSON.parse(body))).toBeLessThan(CACHE_ENTRY_LIMIT_BYTES);
    }
    expect(cache.stats.refusedOversize).toBe(0);
  });
});

describe('the pieces and the whole read give the same map', () => {
  it('4,000 items with ids on the slice edges, several photos and blur-only items: deep equal, primary pick identical', async () => {
    const made = madeUpPhotoRows({
      organizationId: ORG,
      warehouseId: WH,
      count: 4000,
      fixedIds: EDGE_ITEM_IDS,
      several: true,
      lqipOnly: true,
    });
    seed(made.rows);
    const got = await loadCatalogThumbMapCached(ORG, WH);
    expect(pieceKeys().length).toBeGreaterThan(0);
    expect(got).toEqual(expectedMedia(made.rows, T0));
    // The edge ids are in the answer, each from its own slice.
    for (const id of EDGE_ITEM_IDS) expect(got[id]?.url).toContain(`/${id}/m1.jpg`);
    // The primary photo wins although its row id sorts last.
    const several = made.rows.find((r) => String(r.id).startsWith('aa-'))!;
    expect(got[several.item_id as string]!.url).toContain('/m1.jpg');
  });

  it('every photo is signed once, in calls of at most 1,000 paths', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    await loadCatalogThumbMapCached(ORG, WH);
    // The whole map is built once to be measured, then each piece signs its own: no call is over 1,000.
    expect(Math.max(...storage.calls.map((c) => c.length))).toBeLessThanOrEqual(1000);
    expect(storage.lifetimes.every((l) => l === SIGN_LIFETIME_SEC)).toBe(true);
  });
});

describe('each piece holds only its own slice of item ids', () => {
  it('every key of piece i has an id inside slice i, and the pieces together are every photographed item once', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000, fixedIds: EDGE_ITEM_IDS });
    seed(made.rows);
    await loadCatalogThumbMapCached(ORG, WH);
    const n = pieceCount();
    const seen: string[] = [];
    for (let i = 0; i < n; i += 1) {
      const slice = uuidSlice(n as SplitCount, i);
      const ids = Object.keys(JSON.parse(cache.store.get(piece(i))!.body!).media);
      for (const id of ids) expect(pathInSlice(`/items/${id}/`, slice)).toBe(true);
      seen.push(...ids);
    }
    expect(seen.sort()).toEqual([...made.photographed].sort());
  });
});

describe('a visit after the first', () => {
  it('reads nothing: no image rows, no storage, nothing refused for size', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    const first = await loadCatalogThumbMapCached(ORG, WH);
    const reads = imageReads();
    const signs = storage.calls.length;
    expect(await loadCatalogThumbMapCached(ORG, WH)).toEqual(first);
    expect(imageReads()).toBe(reads);
    expect(storage.calls.length).toBe(signs);
    expect(cache.stats.refusedOversize).toBe(0);
  });

  it('below the budget, one entry and no pieces, as before', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 500 });
    seed(made.rows);
    await loadCatalogThumbMapCached(ORG, WH);
    expect(entries()).toHaveLength(1);
  });
});

// Re-pinned by fix/photo-edits-refresh-the-order-photo-maps: the maps' wrappers are made per call so each entry also carries the organization's photo-map tag; callbacks, keys, lifetimes and values are unchanged.
describe('same tag and time to live on every piece; one warehouse never reads another', () => {
  it('whole entry and pieces carry the tag orders-new-thumbmap and four hours', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 }).rows);
    await loadCatalogThumbMapCached(ORG, WH);
    expect(pieceKeys().length).toBeGreaterThan(0);
    for (const key of entries()) {
      const e = cache.store.get(key)!;
      expect(e.tags).toEqual(['orders-new-thumbmap', `orders-photo-map:${ORG}`]);
      expect(e.expiresAt - cache.clock.now).toBe(4 * 60 * 60 * 1000);
    }
    // The tag clears marker and pieces together.
    cache.revalidateTag('orders-new-thumbmap');
    expect(entries()).toHaveLength(0);
  });

  it('two organizations and two warehouses: each reads its own pieces', async () => {
    const a = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000, seed: 1 });
    const b = madeUpPhotoRows({ organizationId: ORG2, warehouseId: WH, count: 4000, seed: 2 });
    const c = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH2, count: 4000, seed: 3 });
    seed([...a.rows, ...b.rows, ...c.rows]);
    const ma = await loadCatalogThumbMapCached(ORG, WH);
    const mb = await loadCatalogThumbMapCached(ORG2, WH);
    const mc = await loadCatalogThumbMapCached(ORG, WH2);
    expect(Object.keys(ma).sort()).toEqual([...a.photographed].sort());
    expect(Object.keys(mb).sort()).toEqual([...b.photographed].sort());
    expect(Object.keys(mc).sort()).toEqual([...c.photographed].sort());
    // Three separate sets of entries (a marker and eight pieces each at 4,000 items).
    expect(new Set(entries()).size).toBe(entries().length);
    expect(entries().length).toBeGreaterThanOrEqual(3 * 3);
    // Reading A again after B and C cached reads nothing and still answers A's items.
    const reads = imageReads();
    expect(Object.keys(await loadCatalogThumbMapCached(ORG, WH)).sort()).toEqual([...a.photographed].sort());
    expect(imageReads()).toBe(reads);
  });

  it('the piece reads filter the organization and the warehouse as the whole read does', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 }).rows);
    await loadCatalogThumbMapCached(ORG, WH);
    for (const read of fake.reads.filter((r) => r.table === 'item_images')) {
      expect(read.filters).toContainEqual(['eq', 'organization_id', ORG]);
      expect(read.filters).toContainEqual(['eq', 'item.warehouse_id', WH]);
    }
  });
});

describe('all or nothing', () => {
  async function bigWarehouse() {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    return made;
  }

  it('a failed image-row read in a piece fails the whole read, and the next visit retries it', async () => {
    const made = await bigWarehouse();
    await loadCatalogThumbMapCached(ORG, WH);
    // Evict one piece, then make the database fail: the missing piece cannot be rebuilt.
    const victim = piece(1);
    cache.store.delete(victim);
    fake.failing.set('item_images', 'connection reset');
    await expect(loadCatalogThumbMapCached(ORG, WH)).rejects.toThrow(/image rows read failed/);
    expect(cache.store.has(victim)).toBe(false);
    fake.failing.delete('item_images');
    expect(Object.keys(await loadCatalogThumbMapCached(ORG, WH)).sort()).toEqual([...made.photographed].sort());
  });

  it('a whole failed sign call in one piece fails the whole read; nothing is stored for it', async () => {
    const made = await bigWarehouse();
    // The whole map is built and measured first (calls 0-3 at 4,000 items), then the pieces.
    await loadCatalogThumbMapCached(ORG, WH);
    const victim = piece(1);
    cache.store.delete(victim);
    storage.failCalls.set(storage.calls.length, 'storage unavailable');
    await expect(loadCatalogThumbMapCached(ORG, WH)).rejects.toThrow(/sign failed/);
    expect(cache.store.has(victim)).toBe(false);
    storage.failCalls.clear();
    expect(Object.keys(await loadCatalogThumbMapCached(ORG, WH)).sort()).toEqual([...made.photographed].sort());
  });

  it('a piece whose sign failures pass 10 % fails the whole read; 10 % or fewer leave those items with their blur', async () => {
    const made = await bigWarehouse();
    await loadCatalogThumbMapCached(ORG, WH);
    const n = pieceCount();
    const victim = piece(1);
    cache.store.delete(victim);
    // Every photo of the first digit that piece covers fails its own sign: far over 10 %.
    storage.setFailWhen(inPiece(1, n));
    await expect(loadCatalogThumbMapCached(ORG, WH)).rejects.toThrow(/failure ratio too high/);
    expect(cache.store.has(victim)).toBe(false);
    // Exactly 10 % failing is let through (the rule is "more than").
    storage.setFailWhen(null);
    cache.store.delete(victim);
    const slice1 = uuidSlice(n as SplitCount, 1);
    const wanted = made.photographed.filter((id) => pathInSlice(`/items/${id}/`, slice1));
    const failing = new Set(wanted.slice(0, Math.floor(wanted.length * 0.05)));
    storage.setFailWhen((p) => [...failing].some((id) => p.includes(`/${id}/`)));
    const got = await loadCatalogThumbMapCached(ORG, WH);
    for (const id of failing) expect(got[id]).toBeUndefined();
  });

  it('a piece that is missing is read alone and the answer is whole', async () => {
    const made = await bigWarehouse();
    const first = await loadCatalogThumbMapCached(ORG, WH);
    cache.store.delete(piece(1));
    const reads = imageReads();
    expect(await loadCatalogThumbMapCached(ORG, WH)).toEqual(first);
    expect(imageReads() - reads).toBeGreaterThan(0);
    expect(imageReads() - reads).toBeLessThan(4);
    expect(Object.keys(first)).toHaveLength(made.photographed.length);
  });
});

describe('signing that fails for some photos of a warehouse: what is stored', () => {
  it('(1) the batch call fails whole: the read rejects and nothing is stored, whole or piece', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 200 }).rows);
    storage.failCalls.set(0, 'fetch failed');
    await expect(loadCatalogThumbMapCached(ORG, WH)).rejects.toThrow(/sign failed/);
    expect(entries()).toHaveLength(0);

    cache.reset();
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 }).rows);
    storage.reset();
    await loadCatalogThumbMapCached(ORG, WH);
    const n = pieceCount();
    cache.store.delete(piece(1));
    storage.failCalls.set(storage.calls.length, 'fetch failed');
    await expect(loadCatalogThumbMapCached(ORG, WH)).rejects.toThrow(/sign failed/);
    expect(pieceKeys()).toHaveLength(n - 1);
  });

  it('(2) a whole map in which a few paths come back without an address (under 10 %) is stored for its full life, as before', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 200 });
    seed(made.rows);
    const clean = (await loadCatalogThumbMapCached(ORG, WH));
    cache.store.clear();
    const failing = made.photographed.slice(0, 5);
    storage.setFailWhen((p) => failing.some((id) => p.includes(`/${id}/`)));
    const firstRead = await loadCatalogThumbMapCached(ORG, WH);
    const first = firstRead;
    expect(first).toEqual(Object.fromEntries(Object.entries(clean).filter(([id]) => !failing.includes(id))));
    for (const id of failing) expect(first[id]?.url ?? null).toBe(null);
    expect(entries()).toHaveLength(1);
    const signs = storage.calls.length;
    storage.setFailWhen(null);
    await loadCatalogThumbMapCached(ORG, WH);
    expect(storage.calls.length).toBe(signs);
    expect(cache.store.get(entries()[0]!)!.expiresAt - cache.clock.now).toBe(4 * 60 * 60 * 1000);
  });

  it('(2) a PIECE in which a few paths come back without an address is stored for its full life with those items short, and the joined answer is the clean read of the same rows less those items', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    // The clean read of the same rows: every piece signs.
    const clean = await loadCatalogThumbMapCached(ORG, WH);
    expect(Object.keys(clean).length).toBe(made.photographed.length);
    cache.store.clear();
    // Two ids (well under 10 % of anything) whose signing comes back without an address, in the first slice.
    const failing = made.photographed.filter((id) => id.startsWith('0')).slice(0, 2);
    storage.setFailWhen((p) => failing.some((id) => p.includes(`/${id}/`)));
    const first = await loadCatalogThumbMapCached(ORG, WH);
    // Every piece is stored for the full life; the answer is the clean one less the two items.
    expect(pieceKeys().length).toBeGreaterThan(1);
    for (const key of entries()) expect(cache.store.get(key)!.expiresAt - cache.clock.now).toBe(4 * 60 * 60 * 1000);
    for (const id of failing) expect((first[id]?.url ?? null) === null).toBe(true);
    const rest = Object.fromEntries(Object.entries(clean).filter(([id]) => !failing.includes(id)));
    expect(first).toEqual(rest);
    // Stored as kept: the next read signs and reads nothing, and says the same.
    const reads = imageReads();
    const signs = storage.calls.length;
    storage.setFailWhen(null);
    const second = await loadCatalogThumbMapCached(ORG, WH);
    expect(imageReads()).toBe(reads);
    expect(storage.calls.length).toBe(signs);
    expect(second).toEqual(first);
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining('serving it for this'));
  });

  it('(3) everything signs: the whole map and every piece are stored for 4 hours', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 }).rows);
    await loadCatalogThumbMapCached(ORG, WH);
    expect(pieceKeys().length).toBeGreaterThan(1);
    for (const key of entries()) expect(cache.store.get(key)!.expiresAt - cache.clock.now).toBe(4 * 60 * 60 * 1000);
  });
});

describe('the age guard: an address is never handed out with under one day of its signature left', () => {
  it('a whole entry 29 days old is served; one millisecond older is rebuilt; 29 days 23 hours is rebuilt', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 200 });
    seed(made.rows);
    await loadCatalogThumbMapCached(ORG, WH);
    const signs = storage.calls.length;

    setNow(T0 + 29 * DAY);
    const served = await loadCatalogThumbMapCached(ORG, WH);
    expect(storage.calls.length).toBe(signs);
    expect(served).toEqual(expectedMedia(made.rows, T0));

    setNow(T0 + 29 * DAY + 1);
    const rebuilt = await loadCatalogThumbMapCached(ORG, WH);
    expect(storage.calls.length).toBeGreaterThan(signs);
    expect(rebuilt).toEqual(expectedMedia(made.rows, T0 + 29 * DAY + 1));

    setNow(T0 + 29 * DAY + 23 * 60 * 60 * 1000);
    const again = await loadCatalogThumbMapCached(ORG, WH);
    expect(again).toEqual(expectedMedia(made.rows, T0 + 29 * DAY + 23 * 60 * 60 * 1000));
  });

  it('the rebuild uses the same fail-closed rule: a failed rebuild rejects, never serves the old addresses', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 200 }).rows);
    await loadCatalogThumbMapCached(ORG, WH);
    setNow(T0 + 30 * DAY);
    storage.failCalls.set(storage.calls.length, 'storage unavailable');
    await expect(loadCatalogThumbMapCached(ORG, WH)).rejects.toThrow(/sign failed/);
  });

  it('the pages receive the same value as before: a plain map of item id to url and blur', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 20, lqipOnly: true }).rows);
    const media = await loadCatalogThumbMapCached(ORG, WH);
    for (const m of Object.values(media)) expect(Object.keys(m).sort()).toEqual(['lqip', 'url']);
    expect('signedAt' in media).toBe(false);
  });

  it('one old piece among fresh ones: the whole answer is rebuilt, never mixed with an expired address', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    await loadCatalogThumbMapCached(ORG, WH);
    // At day 25 one piece is rebuilt fresh; the others stay as signed at T0.
    setNow(T0 + 25 * DAY);
    cache.store.delete(piece(0));
    await loadCatalogThumbMapCached(ORG, WH);
    // At day 29 and 1 hour the old pieces have under a day left, the rebuilt one has not.
    const at = T0 + 29 * DAY + 60 * 60 * 1000;
    setNow(at);
    const got = await loadCatalogThumbMapCached(ORG, WH);
    expect(got).toEqual(expectedMedia(made.rows, at));
    for (const m of Object.values(got)) expect(m.url).toContain(`token=t${at}.`);
  });

  it('every piece with at least one day left is served as it is, mixed signing times and all', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    await loadCatalogThumbMapCached(ORG, WH);
    setNow(T0 + 20 * DAY);
    cache.store.delete(piece(0));
    await loadCatalogThumbMapCached(ORG, WH);
    setNow(T0 + 29 * DAY);
    const signs = storage.calls.length;
    const got = await loadCatalogThumbMapCached(ORG, WH);
    expect(storage.calls.length).toBe(signs);
    expect(Object.keys(got)).toHaveLength(made.photographed.length);
  });
});

describe('a piece over the budget (skewed ids)', () => {
  it('builds the map whole for that visit, says so once an hour, and reports it', async () => {
    // Every id starts with 0: one slice of two holds every photo, far over the budget.
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4200, firstHexDigit: '0' });
    seed(made.rows);
    const first = await loadCatalogThumbMapCached(ORG, WH);
    expect(first).toEqual(expectedMedia(made.rows, T0));
    const second = await loadCatalogThumbMapCached(ORG, WH);
    expect(Object.keys(second)).toHaveLength(made.photographed.length);
    const pieceWarnings = (console.warn as unknown as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0]))
      .filter((m) => m.includes('over the entry budget'));
    expect(pieceWarnings).toHaveLength(1);
    expect(pieceWarnings[0]).toContain(WH);
    expect(reportError).toHaveBeenCalled();
    expect(String((reportError.mock.calls[0] as unknown[])[1] && JSON.stringify(reportError.mock.calls[0]))).toContain(
      'orders_new_thumbmap_piece',
    );
  });
});

describe('no size warning for this entry any more (#1051 dropped: no cliff once split)', () => {
  it('3,000 items (over the old 1.5 MB line) log nothing and report nothing', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 3000 }).rows);
    await loadCatalogThumbMapCached(ORG, WH);
    const mentions = (console.warn as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) =>
      String(c[0]).includes('thumb map'),
    );
    expect(mentions).toEqual([]);
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe('prewarm fills the pieces too', () => {
  it('prewarmOrdersNewCatalog on a big warehouse leaves the marker and every piece in the cache', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    // Every other table (the catalog items, the sites) is empty.
    const empty: Record<string, unknown> = new Proxy(
      {},
      {
        get: (_t, prop) =>
          prop === 'then'
            ? (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null, count: 0 }).then(ok)
            : () => empty,
      },
    );
    adminRef.current = {
      from: (table: string) => (table === 'item_images' ? fake.client.from(table) : empty),
      rpc: () => empty,
      storage: storage.storage,
    };
    const result = await prewarmOrdersNewCatalog(ORG, WH);
    expect(result.thumbMapError).toBeNull();
    expect(result.mediaCount).toBe(made.photographed.length);
    expect(pieceKeys().length).toBeGreaterThan(0);
    const reads = imageReads();
    await loadCatalogThumbMapCached(ORG, WH);
    expect(imageReads()).toBe(reads);
  });
});
