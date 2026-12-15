import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// F11-2: the phone's photo map. One value per warehouse, about 518 bytes a
// photographed item (the 200 px thumbnail first), so Next's 2 MiB entry limit
// fell at about 4,050 items and past it every request re-read every image row
// and re-signed every photo. Past the entry budget the map is stored in pieces
// by the first digits of the ITEM id, with the same tag and time to live; the
// phone route's answer is the same object either way, and its `signedAt` is the
// oldest piece's. Every cached value (whole or piece) carries its signed time
// and an address is never handed out with under one day of its signature left.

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
    __cache: cache,
  };
});
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminRef.current }));
vi.mock('@/lib/error-reporter', () => ({ reportError }));

import * as nextCache from 'next/cache';

import { ORDER_PHOTO_URL_TTL_SECONDS } from '@stockpilot/core';

import {
  CACHE_ENTRY_LIMIT_BYTES,
  cacheEntryBytes,
  resetCacheEntryReportsForTest,
} from '@/server/services/lib/cache-entry-size';
import { SPLIT_ENTRY_BUDGET_BYTES, isSplitMarker, uuidSlice, type SplitCount } from '@/server/services/lib/split-cache';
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
  loadPhoneThumbMapCached,
  PHONE_THUMB_MAP_KEY,
  PHONE_THUMB_MAP_PIECE_KEY,
  prewarmPhoneThumbMap,
  type PhoneThumbMap,
} from './orders-phone-catalog';

const cache = (nextCache as unknown as { __cache: FakeDataCache }).__cache;
const ORG = '00000000-0000-4000-8000-00000000000a';
const ORG2 = '00000000-0000-4000-8000-0000000000fa';
const WH = '00000000-0000-4000-8000-0000000000b1';
const WH2 = '00000000-0000-4000-8000-0000000000b2';
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const T0 = Date.parse('2026-12-14T12:00:00.000Z');

let storage: ReturnType<typeof createFakeStorage>;
let fake: ReturnType<typeof createFakePostgrest>;

function seed(rows: ImageRowFixture[]) {
  fake = createFakePostgrest({ item_images: rows as never });
  adminRef.current = { from: fake.client.from, storage: storage.storage };
}
const imageReads = () => fake.reads.filter((r) => r.table === 'item_images').length;
const setNow = (ms: number) => vi.setSystemTime(ms);
const entries = () => cache.keysWith('thumbmap');
const pieceKeys = () => cache.keysWith('thumbmap-piece');
/** The cache key of piece `index` of `count` for this organization and warehouse. */
const pieceKey = (org: string, wh: string, count: number, index: number) =>
  pieceKeys().find((k) => k.endsWith(`-${JSON.stringify([org, wh, count, index])}`));

/** The number of pieces the first read stored, and the key of one of them. */
const pieceCount = () => pieceKeys().length;
const piece = (i: number) => pieceKey(ORG, WH, pieceCount(), i)!;
const inPiece = (i: number, n: number) => (path: string) => pathInSlice(path, uuidSlice(n as SplitCount, i));

/** The phone's map, worked out from the rows alone: each item's first photo, its thumbnail before its master. */
function expectedPhotos(rows: ImageRowFixture[], at: number): Record<string, string> {
  const first = new Map<string, ImageRowFixture>();
  const ordered = [...rows].sort(
    (a, b) =>
      Number(b.is_primary) - Number(a.is_primary) ||
      (a.sort_order as number) - (b.sort_order as number) ||
      ((a.id as string) < (b.id as string) ? -1 : 1),
  );
  for (const r of ordered) if (!first.has(r.item_id as string)) first.set(r.item_id as string, r);
  const out: Record<string, string> = {};
  for (const [id, r] of first) {
    const path = (r.thumb_path ?? r.storage_path) as string | null;
    if (path) out[id] = signedAddress(path, at);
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

describe('measured size of the phone map entry, before and after', () => {
  it('3,000 photographed items stay one whole entry; 10,000 are a marker and pieces, none over the budget', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 3000 }).rows);
    const small = await loadPhoneThumbMapCached(ORG, WH);
    const wholeBytes = cacheEntryBytes(small);
    expect(Object.keys(small.photos)).toHaveLength(3000);
    expect(wholeBytes / 3000).toBeGreaterThan(500);
    expect(wholeBytes / 3000).toBeLessThan(560);
    expect(wholeBytes).toBeLessThan(SPLIT_ENTRY_BUDGET_BYTES);
    expect(pieceKeys()).toHaveLength(0);

    cache.reset();
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 10_000 }).rows);
    const big = await loadPhoneThumbMapCached(ORG, WH);
    expect(Object.keys(big.photos)).toHaveLength(10_000);
    expect(cacheEntryBytes(big)).toBeGreaterThan(CACHE_ENTRY_LIMIT_BYTES);
    expect(pieceKeys()).toHaveLength(8);
    const marker = [...cache.store.entries()].find(([k]) => !k.includes('piece'))![1];
    expect(isSplitMarker(JSON.parse(marker.body!))).toBe(true);
    for (const key of pieceKeys()) {
      expect(cacheEntryBytes(JSON.parse(cache.store.get(key)!.body!))).toBeLessThan(CACHE_ENTRY_LIMIT_BYTES);
    }
    expect(cache.stats.refusedOversize).toBe(0);
  });
});

describe('the pieces and the whole read give the same map', () => {
  it('4,000 items with ids on the slice edges and several photos: deep equal, thumbnail first, primary pick identical', async () => {
    const made = madeUpPhotoRows({
      organizationId: ORG,
      warehouseId: WH,
      count: 4000,
      fixedIds: EDGE_ITEM_IDS,
      several: true,
      lqipOnly: true,
    });
    seed(made.rows);
    const got = await loadPhoneThumbMapCached(ORG, WH);
    expect(pieceKeys().length).toBeGreaterThan(0);
    expect(got.photos).toEqual(expectedPhotos(made.rows, T0));
    expect(got.signedAt).toBe(new Date(T0).toISOString());
    for (const id of EDGE_ITEM_IDS) expect(got.photos[id]).toContain(`/${id}/thumb-1.jpg`);
    expect(Object.keys(got).sort()).toEqual(['photos', 'signedAt']);
  });

  it('no call signs more than 1,000 paths, all with the 30 day lifetime the answer states', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 }).rows);
    await loadPhoneThumbMapCached(ORG, WH);
    expect(Math.max(...storage.calls.map((c) => c.length))).toBeLessThanOrEqual(1000);
    expect(storage.lifetimes.every((l) => l === ORDER_PHOTO_URL_TTL_SECONDS)).toBe(true);
  });

  it("the answer's signedAt is the OLDEST piece's, so expiresAt is never later than any address's own", async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 }).rows);
    await loadPhoneThumbMapCached(ORG, WH);
    // One piece is rebuilt three days later; the answer still dates from the first signing.
    setNow(T0 + 3 * DAY);
    cache.store.delete(piece(0));
    const got = await loadPhoneThumbMapCached(ORG, WH);
    expect(got.signedAt).toBe(new Date(T0).toISOString());
    for (const url of Object.values(got.photos)) {
      const signed = Number(/token=t(\d+)\./.exec(url)![1]);
      expect(signed).toBeGreaterThanOrEqual(Date.parse(got.signedAt));
    }
  });
});

describe('the keys', () => {
  it('the whole entry keeps its stated key part; the pieces have their own', () => {
    expect(PHONE_THUMB_MAP_KEY).toBe('orders-phone-thumbmap-v2');
    expect(PHONE_THUMB_MAP_PIECE_KEY).toBe('orders-phone-thumbmap-piece-v1');
  });

  it('neither key text is the one a build from before the split reads (its entry may now hold a marker)', () => {
    expect(PHONE_THUMB_MAP_KEY).not.toBe('orders-phone-thumbmap-v1');
    expect(PHONE_THUMB_MAP_PIECE_KEY).not.toBe('orders-phone-thumbmap-v1');
  });
});

describe('each piece holds only its own slice of item ids', () => {
  it('every key of piece i has an id inside slice i, and the pieces together are every photographed item once', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000, fixedIds: EDGE_ITEM_IDS });
    seed(made.rows);
    await loadPhoneThumbMapCached(ORG, WH);
    const n = pieceCount();
    const seen: string[] = [];
    for (let i = 0; i < n; i += 1) {
      const slice = uuidSlice(n as SplitCount, i);
      const ids = Object.keys(JSON.parse(cache.store.get(piece(i))!.body!).photos);
      for (const id of ids) expect(pathInSlice(`/items/${id}/`, slice)).toBe(true);
      seen.push(...ids);
    }
    expect(seen.sort()).toEqual([...made.photographed].sort());
  });
});

describe('a visit after the first', () => {
  it('reads nothing: no image rows, no storage', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 }).rows);
    const first = await loadPhoneThumbMapCached(ORG, WH);
    const reads = imageReads();
    const signs = storage.calls.length;
    expect(await loadPhoneThumbMapCached(ORG, WH)).toEqual(first);
    expect(imageReads()).toBe(reads);
    expect(storage.calls.length).toBe(signs);
    expect(cache.stats.refusedOversize).toBe(0);
  });
});

// Re-pinned by fix/photo-edits-refresh-the-order-photo-maps: the maps' wrappers are made per call so each entry also carries the organization's photo-map tag; callbacks, keys, lifetimes and values are unchanged.
describe('same tag and time to live on every piece; one warehouse never reads another', () => {
  it('whole entry and pieces carry the tag orders-phone-thumbmap and four hours', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 }).rows);
    await loadPhoneThumbMapCached(ORG, WH);
    expect(pieceKeys().length).toBeGreaterThan(0);
    for (const key of entries()) {
      const e = cache.store.get(key)!;
      expect(e.tags).toEqual(['orders-phone-thumbmap', `orders-photo-map:${ORG}`]);
      expect(e.expiresAt - cache.clock.now).toBe(4 * HOUR);
    }
    cache.revalidateTag('orders-phone-thumbmap');
    expect(entries()).toHaveLength(0);
  });

  it('two organizations and two warehouses: each reads its own pieces', async () => {
    const a = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000, seed: 1 });
    const b = madeUpPhotoRows({ organizationId: ORG2, warehouseId: WH, count: 4000, seed: 2 });
    const c = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH2, count: 4000, seed: 3 });
    seed([...a.rows, ...b.rows, ...c.rows]);
    const ma = await loadPhoneThumbMapCached(ORG, WH);
    const mb = await loadPhoneThumbMapCached(ORG2, WH);
    const mc = await loadPhoneThumbMapCached(ORG, WH2);
    expect(Object.keys(ma.photos).sort()).toEqual([...a.photographed].sort());
    expect(Object.keys(mb.photos).sort()).toEqual([...b.photographed].sort());
    expect(Object.keys(mc.photos).sort()).toEqual([...c.photographed].sort());
    for (const k of entries()) expect(cache.store.get(k)).toBeDefined();
    // Pieces of one piece index exist once per organization and warehouse.
    const count = pieceKeys().length / 3;
    expect(Number.isInteger(count)).toBe(true);
    expect(pieceKey(ORG, WH, count, 0)).toBeDefined();
    expect(pieceKey(ORG2, WH, count, 0)).toBeDefined();
    expect(pieceKey(ORG, WH2, count, 0)).toBeDefined();
    const reads = imageReads();
    expect(Object.keys((await loadPhoneThumbMapCached(ORG2, WH)).photos).sort()).toEqual([...b.photographed].sort());
    expect(imageReads()).toBe(reads);
  });

  it('every read filters the organization and the warehouse', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 }).rows);
    await loadPhoneThumbMapCached(ORG, WH);
    for (const read of fake.reads.filter((r) => r.table === 'item_images')) {
      expect(read.filters).toContainEqual(['eq', 'organization_id', ORG]);
      expect(read.filters).toContainEqual(['eq', 'item.warehouse_id', WH]);
    }
  });
});

describe('all or nothing', () => {
  it('a failed image-row read in a piece fails the whole read; the next visit retries it', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    await loadPhoneThumbMapCached(ORG, WH);
    const victim = piece(1);
    cache.store.delete(victim);
    fake.failing.set('item_images', 'connection reset');
    await expect(loadPhoneThumbMapCached(ORG, WH)).rejects.toThrow(/image rows read failed/);
    expect(cache.store.has(victim)).toBe(false);
    fake.failing.delete('item_images');
    expect(Object.keys((await loadPhoneThumbMapCached(ORG, WH)).photos).sort()).toEqual(
      [...made.photographed].sort(),
    );
  });

  it('a whole failed sign call in one piece fails the whole read; nothing is stored for it', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    await loadPhoneThumbMapCached(ORG, WH);
    const victim = piece(1);
    cache.store.delete(victim);
    storage.failCalls.set(storage.calls.length, 'storage unavailable');
    await expect(loadPhoneThumbMapCached(ORG, WH)).rejects.toThrow(/photo sign failed/);
    expect(cache.store.has(victim)).toBe(false);
    storage.failCalls.clear();
    expect(Object.keys((await loadPhoneThumbMapCached(ORG, WH)).photos).sort()).toEqual(
      [...made.photographed].sort(),
    );
  });

  it('a piece whose sign failures pass 10 % fails the whole read; up to 10 % leaves those items out', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    await loadPhoneThumbMapCached(ORG, WH);
    const n = pieceCount();
    const victim = piece(1);
    cache.store.delete(victim);
    storage.setFailWhen(inPiece(1, n));
    await expect(loadPhoneThumbMapCached(ORG, WH)).rejects.toThrow(/failure ratio too high/);
    expect(cache.store.has(victim)).toBe(false);

    storage.setFailWhen(null);
    const slice1 = uuidSlice(n as SplitCount, 1);
    const wanted = made.photographed.filter((id) => pathInSlice(`/items/${id}/`, slice1));
    const failing = new Set(wanted.slice(0, Math.floor(wanted.length * 0.05)));
    storage.setFailWhen((p) => [...failing].some((id) => p.includes(`/${id}/`)));
    const got = await loadPhoneThumbMapCached(ORG, WH);
    for (const id of failing) expect(got.photos[id]).toBeUndefined();
    expect(Object.keys(got.photos).length).toBe(made.photographed.length - failing.size);
  });

  it('a piece that is missing is read alone and the answer is whole', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    const first = await loadPhoneThumbMapCached(ORG, WH);
    cache.store.delete(piece(1));
    const reads = imageReads();
    expect(await loadPhoneThumbMapCached(ORG, WH)).toEqual(first);
    expect(imageReads() - reads).toBeGreaterThan(0);
    expect(imageReads() - reads).toBeLessThan(4);
  });
});

describe('signing that fails for some photos of a warehouse: what is stored', () => {
  it('(1) the batch call fails whole: the read rejects and nothing is stored, whole or piece', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 200 }).rows);
    storage.failCalls.set(0, 'fetch failed');
    await expect(loadPhoneThumbMapCached(ORG, WH)).rejects.toThrow(/sign failed/);
    expect(entries()).toHaveLength(0);

    cache.reset();
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 }).rows);
    storage.reset();
    await loadPhoneThumbMapCached(ORG, WH);
    const n = pieceCount();
    cache.store.delete(piece(1));
    storage.failCalls.set(storage.calls.length, 'fetch failed');
    await expect(loadPhoneThumbMapCached(ORG, WH)).rejects.toThrow(/sign failed/);
    expect(pieceKeys()).toHaveLength(n - 1);
  });

  it('(2) a whole map in which a few paths come back without an address (under 10 %) is stored for its full life, as before', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 200 });
    seed(made.rows);
    const clean = (await loadPhoneThumbMapCached(ORG, WH)).photos;
    cache.store.clear();
    const failing = made.photographed.slice(0, 5);
    storage.setFailWhen((p) => failing.some((id) => p.includes(`/${id}/`)));
    const firstRead = await loadPhoneThumbMapCached(ORG, WH);
    const first = firstRead.photos;
    expect(first).toEqual(Object.fromEntries(Object.entries(clean).filter(([id]) => !failing.includes(id))));
    for (const id of failing) expect(first[id]).toBe(undefined);
    expect(entries()).toHaveLength(1);
    const signs = storage.calls.length;
    storage.setFailWhen(null);
    await loadPhoneThumbMapCached(ORG, WH);
    expect(storage.calls.length).toBe(signs);
    expect(cache.store.get(entries()[0]!)!.expiresAt - cache.clock.now).toBe(4 * 60 * 60 * 1000);
  });

  it('(2) a PIECE in which a few paths come back without an address is stored for its full life with those items short, and the joined answer is the clean read of the same rows less those items', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    // The clean read of the same rows: every piece signs.
    const clean = (await loadPhoneThumbMapCached(ORG, WH)).photos;
    expect(Object.keys(clean).length).toBe(made.photographed.length);
    cache.store.clear();
    // Two ids (well under 10 % of anything) whose signing comes back without an address, in the first slice.
    const failing = made.photographed.filter((id) => id.startsWith('0')).slice(0, 2);
    storage.setFailWhen((p) => failing.some((id) => p.includes(`/${id}/`)));
    const first = (await loadPhoneThumbMapCached(ORG, WH)).photos;
    // Every piece is stored for the full life; the answer is the clean one less the two items.
    expect(pieceKeys().length).toBeGreaterThan(1);
    for (const key of entries()) expect(cache.store.get(key)!.expiresAt - cache.clock.now).toBe(4 * 60 * 60 * 1000);
    for (const id of failing) expect(first[id] === undefined).toBe(true);
    const rest = Object.fromEntries(Object.entries(clean).filter(([id]) => !failing.includes(id)));
    expect(first).toEqual(rest);
    // Stored as kept: the next read signs and reads nothing, and says the same.
    const reads = imageReads();
    const signs = storage.calls.length;
    storage.setFailWhen(null);
    const second = (await loadPhoneThumbMapCached(ORG, WH)).photos;
    expect(imageReads()).toBe(reads);
    expect(storage.calls.length).toBe(signs);
    expect(second).toEqual(first);
    expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining('serving it for this'));
  });

  it('(3) everything signs: the whole map and every piece are stored for 4 hours', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 }).rows);
    await loadPhoneThumbMapCached(ORG, WH);
    expect(pieceKeys().length).toBeGreaterThan(1);
    for (const key of entries()) expect(cache.store.get(key)!.expiresAt - cache.clock.now).toBe(4 * 60 * 60 * 1000);
  });
});

describe('the age guard: an address is never handed out with under one day of its signature left', () => {
  it('a whole entry 29 days old is served; one millisecond older is rebuilt; 29 days 23 hours is rebuilt', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 200 });
    seed(made.rows);
    await loadPhoneThumbMapCached(ORG, WH);
    const signs = storage.calls.length;

    setNow(T0 + 29 * DAY);
    const served = await loadPhoneThumbMapCached(ORG, WH);
    expect(storage.calls.length).toBe(signs);
    expect(served.photos).toEqual(expectedPhotos(made.rows, T0));

    setNow(T0 + 29 * DAY + 1);
    const rebuilt = await loadPhoneThumbMapCached(ORG, WH);
    expect(storage.calls.length).toBeGreaterThan(signs);
    expect(rebuilt.photos).toEqual(expectedPhotos(made.rows, T0 + 29 * DAY + 1));
    expect(rebuilt.signedAt).toBe(new Date(T0 + 29 * DAY + 1).toISOString());

    const late = T0 + 29 * DAY + 23 * HOUR;
    setNow(late);
    expect((await loadPhoneThumbMapCached(ORG, WH)).photos).toEqual(expectedPhotos(made.rows, late));
  });

  it('the rebuild uses the same fail-closed rule: a failed rebuild rejects, never serves the old addresses', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 200 }).rows);
    await loadPhoneThumbMapCached(ORG, WH);
    setNow(T0 + 30 * DAY);
    storage.failCalls.set(storage.calls.length, 'storage unavailable');
    await expect(loadPhoneThumbMapCached(ORG, WH)).rejects.toThrow(/photo sign failed/);
  });

  it('one old piece among fresh ones: the whole answer is rebuilt, never mixed with an expired address', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    await loadPhoneThumbMapCached(ORG, WH);
    setNow(T0 + 25 * DAY);
    cache.store.delete(piece(0));
    await loadPhoneThumbMapCached(ORG, WH);
    const at = T0 + 29 * DAY + HOUR;
    setNow(at);
    const got = await loadPhoneThumbMapCached(ORG, WH);
    expect(got.photos).toEqual(expectedPhotos(made.rows, at));
    expect(got.signedAt).toBe(new Date(at).toISOString());
  });

  it('every piece with at least one day left is served as it is', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    await loadPhoneThumbMapCached(ORG, WH);
    setNow(T0 + 20 * DAY);
    cache.store.delete(piece(0));
    await loadPhoneThumbMapCached(ORG, WH);
    setNow(T0 + 29 * DAY);
    const signs = storage.calls.length;
    const got = await loadPhoneThumbMapCached(ORG, WH);
    expect(storage.calls.length).toBe(signs);
    expect(Object.keys(got.photos)).toHaveLength(made.photographed.length);
    expect(got.signedAt).toBe(new Date(T0).toISOString());
  });
});

describe('a piece over the budget (skewed ids)', () => {
  it('builds the map whole for that visit, says so once an hour, and reports it', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4200, firstHexDigit: '0' });
    seed(made.rows);
    const first = await loadPhoneThumbMapCached(ORG, WH);
    expect(first.photos).toEqual(expectedPhotos(made.rows, T0));
    await loadPhoneThumbMapCached(ORG, WH);
    const warnings = (console.warn as unknown as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0]))
      .filter((m) => m.includes('over the entry budget'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(WH);
    expect(JSON.stringify(reportError.mock.calls[0])).toContain('orders_phone_thumbmap_piece');
  });
});

describe('no size warning for this entry any more (#1051 dropped: no cliff once split)', () => {
  it('3,000 items (over the old 1.5 MB line) log nothing and report nothing', async () => {
    seed(madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 3000 }).rows);
    await loadPhoneThumbMapCached(ORG, WH);
    const mentions = (console.warn as unknown as ReturnType<typeof vi.fn>).mock.calls.filter((c) =>
      String(c[0]).includes('photo map'),
    );
    expect(mentions).toEqual([]);
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe('prewarm fills the pieces too', () => {
  it('prewarmPhoneThumbMap on a big warehouse leaves the marker and every piece in the cache', async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    seed(made.rows);
    const result = await prewarmPhoneThumbMap(ORG, WH);
    expect(result.error).toBeNull();
    expect(result.photoCount).toBe(made.photographed.length);
    expect(pieceKeys().length).toBeGreaterThan(0);
    const reads = imageReads();
    await loadPhoneThumbMapCached(ORG, WH);
    expect(imageReads()).toBe(reads);
  });
});

export type { PhoneThumbMap };
