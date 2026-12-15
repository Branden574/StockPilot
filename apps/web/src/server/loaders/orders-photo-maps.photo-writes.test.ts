// @vitest-environment node
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// F11 photo writes: the Orders > New photo map and the phone's photo map are
// cached for four hours. Until this branch nothing that writes an item's photo
// expired them, so a photo added, replaced or removed reached Place an Order
// only when the entry next aged out (or, for a removed or replaced photo, the
// cached address pointed at an object that had been removed).
//
// These tests run the REAL write entry points (the web's record and remove
// actions, the duplicate action, the phone's finalize route) against the REAL
// map loaders with the cache stand-in of src/test/fake-data-cache.ts (Next's own
// key, tag and lifetime rules). Only the lowest inputs are doubles: the item
// photo service (it changes the rows and the stored objects, as the real one
// does), the database (src/test/fake-postgrest.ts) and storage (a stand-in that
// refuses to sign a missing object, and whose old addresses stop working once
// their object is gone: an assumption about Supabase storage, stated here, not
// provable in vitest).
// Every id and word is made up.

const { adminRef, world, services } = vi.hoisted(() => ({
  adminRef: { current: null as unknown },
  world: {
    rows: [] as Array<Record<string, unknown>>,
    objects: new Set<string>(),
  },
  services: {
    images: {
      record: null as unknown as (...a: unknown[]) => Promise<unknown>,
      remove: null as unknown as (...a: unknown[]) => Promise<unknown>,
      finalizePhoneUpload: null as unknown as (...a: unknown[]) => Promise<unknown>,
    },
    inventory: { duplicateItem: null as unknown as (...a: unknown[]) => Promise<unknown> },
  },
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', async () => {
  const { createFakeDataCache } = await import('@/test/fake-data-cache');
  const cache = createFakeDataCache();
  const expired: string[] = [];
  return {
    unstable_cache: cache.unstable_cache,
    revalidateTag: (tag: string) => {
      expired.push(tag);
      cache.revalidateTag(tag);
    },
    revalidatePath: vi.fn(),
    refresh: vi.fn(),
    __cache: cache,
    __expired: expired,
  };
});
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminRef.current }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/server/loaders/inventory-list', () => ({
  revalidateInventoryListForCurrentOrg: vi.fn(async () => true),
}));
vi.mock('@/server/services/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/context')>()),
  withContext: vi.fn(async () => ({
    organizationId: '00000000-0000-4000-8000-00000000000a',
    userId: 'user-made-up',
  })),
}));
vi.mock('@/server/services/item-images', () => {
  class ItemImagesService {
    static async forCurrentUser() {
      return services.images;
    }
    constructor() {
      return services.images as unknown as ItemImagesService;
    }
  }
  return { ItemImagesService };
});
vi.mock('@/server/services/inventory', () => ({
  InventoryService: { forCurrentUser: vi.fn(async () => services.inventory) },
}));
vi.mock('@/server/lib/api-context-gate', () => ({
  apiContextGate: vi.fn(async () => ({
    ctx: { organizationId: '00000000-0000-4000-8000-00000000000a', userId: 'user-made-up' },
  })),
}));

import * as nextCache from 'next/cache';

import { recordImageAction, removeImageAction } from '@/server/actions/item-images';
import { duplicateItemAction } from '@/server/actions/duplicate-item';
import { ServiceError } from '@/server/services/context';
import { POST as phoneFinalize } from '@/app/api/v1/items/[id]/images/route';
import type { FakeDataCache } from '@/test/fake-data-cache';
import { createFakePostgrest } from '@/test/fake-postgrest';
import { madeUpPhotoRows, signedAddress } from '@/test/photo-map-fixtures';

import { loadCatalogThumbMapCached } from './orders-new-catalog';
import { loadPhoneThumbMapCached } from './orders-phone-catalog';

const cache = (nextCache as unknown as { __cache: FakeDataCache }).__cache;
const ORG = '00000000-0000-4000-8000-00000000000a';
const ORG2 = '00000000-0000-4000-8000-0000000000fa';
const WH = '00000000-0000-4000-8000-0000000000b1';
const ITEM_A = '10000000-0000-4000-8000-0000000000a1'; // has a photo
const ITEM_B = '20000000-0000-4000-8000-0000000000b2'; // has no photo
const ITEM_C = '30000000-0000-4000-8000-0000000000c3'; // has a photo (the other organization keeps it)
const NOW = Date.parse('2026-12-15T12:00:00.000Z');

let fake: ReturnType<typeof createFakePostgrest>;
let signCalls: string[][];
let n = 0;

function row(org: string, item: string, file: string, primary = true) {
  const stem = `${org}/items/${item}/${file}`;
  return {
    id: `img-${(n += 1)}`,
    organization_id: org,
    item_id: item,
    'item.warehouse_id': WH,
    'item.deleted_at': null,
    lqip: null,
    storage_path: `${stem}.jpg`,
    thumb_path: `${stem}-thumb.webp`,
    is_primary: primary,
    sort_order: 0,
  };
}
function store(r: Record<string, unknown>) {
  world.rows.push(r);
  world.objects.add(r.storage_path as string);
  world.objects.add(r.thumb_path as string);
}
function drop(id: string) {
  const i = world.rows.findIndex((r) => r.id === id);
  const [gone] = world.rows.splice(i, 1);
  world.objects.delete(gone!.storage_path as string);
  world.objects.delete(gone!.thumb_path as string);
}
function reseed() {
  fake = createFakePostgrest({ item_images: world.rows as never });
  adminRef.current = {
    from: fake.client.from,
    storage: {
      from: () => ({
        createSignedUrls: async (paths: string[]) => {
          signCalls.push(paths);
          return {
            data: paths.map((p) =>
              world.objects.has(p)
                ? { path: p, signedUrl: signedAddress(p, NOW), error: null }
                : { path: p, signedUrl: null, error: 'Object not found' },
            ),
            error: null,
          };
        },
      }),
    },
  };
}
/** An address handed out before is good only while its object is still stored. */
function addressWorks(url: string): boolean {
  const m = /item-images\/(.+?)\?token/.exec(url);
  return !!m && world.objects.has(m[1]!);
}

/** The world's own answer: the web map signs the master, the phone map the thumbnail. */
function expectedPath(item: string, map: 'web' | 'phone'): string | undefined {
  const mine = world.rows.filter((r) => r.item_id === item && r.organization_id === ORG);
  const first = mine.sort((a, b) => Number(b.is_primary) - Number(a.is_primary))[0];
  if (!first) return undefined;
  return (map === 'web' ? first.storage_path : (first.thumb_path ?? first.storage_path)) as string;
}

async function readMaps() {
  const web = await loadCatalogThumbMapCached(ORG, WH);
  const phone = (await loadPhoneThumbMapCached(ORG, WH)).photos;
  return { web, phone };
}
async function expectMapsMatchWorld(items: string[]) {
  const { web, phone } = await readMaps();
  for (const item of items) {
    const w = expectedPath(item, 'web');
    const p = expectedPath(item, 'phone');
    const webUrl = web[item]?.url ?? undefined;
    const phoneUrl = phone[item];
    expect(webUrl === undefined ? undefined : /item-images\/(.+?)\?token/.exec(webUrl)![1], `web map, ${item}`).toBe(w);
    expect(phoneUrl === undefined ? undefined : /item-images\/(.+?)\?token/.exec(phoneUrl)![1], `phone map, ${item}`).toBe(p);
    // Never an address to an object that is gone (a broken photo on the card).
    if (webUrl) expect(addressWorks(webUrl), `web map address of ${item} points at a stored object`).toBe(true);
    if (phoneUrl) expect(addressWorks(phoneUrl), `phone map address of ${item} points at a stored object`).toBe(true);
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  cache.reset();
  world.rows.length = 0;
  world.objects.clear();
  signCalls = [];
  n = 0;
  (nextCache as unknown as { __expired: string[] }).__expired.length = 0;
  store(row(ORG, ITEM_A, 'a-old'));
  store(row(ORG, ITEM_C, 'c-keep'));
  store(row(ORG2, ITEM_C, 'other-org'));
  reseed();
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  services.images.record = async (...a: unknown[]) => {
    const [itemId, storagePath, isFirst, opts] = a as [string, string, boolean, { thumbPath?: string }];
    const r = row(ORG, itemId, 'unused', isFirst);
    r.storage_path = storagePath;
    r.thumb_path = opts?.thumbPath ?? storagePath;
    store(r);
    reseed();
    return { id: r.id };
  };
  services.images.remove = async (...a: unknown[]) => {
    drop(a[0] as string);
    reseed();
  };
  services.inventory.duplicateItem = async () => {
    // The database function copies the photo rows of the original onto the copy
    // and (as in real life) not the objects: both rows name the same files.
    const original = world.rows.find((r) => r.item_id === ITEM_A)!;
    world.rows.push({ ...original, id: `img-${(n += 1)}`, item_id: ITEM_B });
    reseed();
    return { id: ITEM_B };
  };
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ORIGINAL_FILE = (item: string, file: string) => `${ORG}/items/${item}/${file}`;

describe('web: add, replace and remove through the record and remove actions', () => {
  it('(3) a photo added to an item that had none shows on both maps on the next read', async () => {
    await readMaps(); // both maps are cached now: B has no photo
    const res = await recordImageAction({
      itemId: ITEM_B,
      storagePath: ORIGINAL_FILE(ITEM_B, 'b-new.jpg'),
      isFirst: true,
      thumbPath: ORIGINAL_FILE(ITEM_B, 'b-new-thumb.webp'),
    });
    expect(res.ok).toBe(true);
    await expectMapsMatchWorld([ITEM_A, ITEM_B, ITEM_C]);
  });

  it('(1) a photo replaced (new one recorded as main, old one removed) shows the new one and no address to the removed object', async () => {
    await readMaps();
    const oldId = world.rows.find((r) => r.item_id === ITEM_A)!.id as string;
    expect((await recordImageAction({
      itemId: ITEM_A,
      storagePath: ORIGINAL_FILE(ITEM_A, 'a-new.jpg'),
      isFirst: true,
      thumbPath: ORIGINAL_FILE(ITEM_A, 'a-new-thumb.webp'),
    })).ok).toBe(true);
    // The uploader demotes the old main photo before it removes it; here the old row simply goes.
    expect((await removeImageAction(oldId, ITEM_A)).ok).toBe(true);
    await expectMapsMatchWorld([ITEM_A, ITEM_B, ITEM_C]);
  });

  it('(2) a photo removed leaves the item with no photo and no address to the removed object', async () => {
    await readMaps();
    const oldId = world.rows.find((r) => r.item_id === ITEM_A)!.id as string;
    expect((await removeImageAction(oldId, ITEM_A)).ok).toBe(true);
    await expectMapsMatchWorld([ITEM_A, ITEM_B, ITEM_C]);
  });

  it('a duplicated item that copied its original photo shows it on both maps', async () => {
    await readMaps();
    const res = await duplicateItemAction({
      originalId: ITEM_A,
      itemType: 'product',
      rackNumber: '1',
      rackRow: 'B',
      quantity: 1,
    } as never);
    expect(res.ok).toBe(true);
    await expectMapsMatchWorld([ITEM_A, ITEM_B, ITEM_C]);
  });
});

describe('phone: finalize route (add, replace main photo)', () => {
  const post = (item: string, body: Record<string, unknown>) =>
    phoneFinalize(
      new NextRequest(`http://localhost/api/v1/items/${item}/images`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: item }) },
    );

  it('(3) a photo added from the phone shows on both maps on the next read', async () => {
    await readMaps();
    const path = ORIGINAL_FILE(ITEM_B, 'b-phone.jpg');
    services.images.finalizePhoneUpload = async (...a: unknown[]) => {
      const r = row(ORG, a[0] as string, 'unused');
      r.storage_path = path;
      r.thumb_path = path.replace('.jpg', '-thumb.webp');
      store(r);
      reseed();
      return { id: r.id, path, thumbPath: r.thumb_path, alreadyRecorded: false, replaced: 0 };
    };
    const res = await post(ITEM_B, { path, primary: true });
    expect(res.status).toBe(200);
    await expectMapsMatchWorld([ITEM_A, ITEM_B, ITEM_C]);
  });

  it('(1) Replace photo from the phone shows the new photo and no address to the removed one', async () => {
    await readMaps();
    const oldId = world.rows.find((r) => r.item_id === ITEM_A)!.id as string;
    const path = ORIGINAL_FILE(ITEM_A, 'a-phone.jpg');
    services.images.finalizePhoneUpload = async (...a: unknown[]) => {
      const r = row(ORG, a[0] as string, 'unused');
      r.storage_path = path;
      r.thumb_path = path.replace('.jpg', '-thumb.webp');
      store(r);
      drop(oldId);
      reseed();
      return { id: r.id, path, thumbPath: r.thumb_path, alreadyRecorded: false, replaced: 1 };
    };
    const res = await post(ITEM_A, { path, replacePrimary: true });
    expect(res.status).toBe(200);
    await expectMapsMatchWorld([ITEM_A, ITEM_B, ITEM_C]);
  });

  it('a Replace that was not made the main photo (rows changed on the way) still expires the maps; a refusal from the service before any write does not', async () => {
    await readMaps();
    const expired = (nextCache as unknown as { __expired: string[] }).__expired;
    const path = ORIGINAL_FILE(ITEM_A, 'a-lost.jpg');
    services.images.finalizePhoneUpload = async () => {
      throw new ServiceError('conflict', 'not replaced', { reason: 'not_replaced' });
    };
    expect((await post(ITEM_A, { path, replacePrimary: true })).status).toBe(409);
    expect(expired).toContain(`orders-photo-map:${ORG}`);

    expired.length = 0;
    services.images.finalizePhoneUpload = async () => {
      throw new ServiceError('validation_error', 'not an image');
    };
    expect((await post(ITEM_A, { path })).status).toBe(400);
    expect(expired).toEqual([]);
  });

  it('a finalize the server refuses before it writes anything expires nothing', async () => {
    await readMaps();
    const before = (nextCache as unknown as { __expired: string[] }).__expired.length;
    const res = await post(ITEM_B, { notAPath: true });
    expect(res.status).toBe(400);
    expect((nextCache as unknown as { __expired: string[] }).__expired.length).toBe(before);
  });
});

describe('one organization’s photo write never empties another organization’s maps', () => {
  it('the other organization’s entries stay cached and are not read or signed again', async () => {
    // Both organizations read their maps (same warehouse id on purpose: the tag, not the key, must keep them apart).
    const wh2 = '00000000-0000-4000-8000-0000000000b2';
    const otherRow = { ...row(ORG2, ITEM_C, 'other-org2'), 'item.warehouse_id': wh2 };
    world.rows.push(otherRow);
    world.objects.add(otherRow.storage_path as string);
    world.objects.add(otherRow.thumb_path as string);
    reseed();
    await loadCatalogThumbMapCached(ORG2, wh2);
    await loadPhoneThumbMapCached(ORG2, wh2);
    await readMaps();
    const warm = cache.store.size;
    const before = signCalls.length;

    await removeImageAction(world.rows.find((r) => r.item_id === ITEM_A)!.id as string, ITEM_A);

    // This organization's entries are gone and the other's are all still there.
    expect(cache.store.size).toBeLessThan(warm);
    const otherKeys = [...cache.store.keys()].filter((k) => k.includes(ORG2));
    expect(otherKeys.length).toBeGreaterThanOrEqual(2);
    const signed = signCalls.length;
    await loadCatalogThumbMapCached(ORG2, wh2);
    await loadPhoneThumbMapCached(ORG2, wh2);
    expect(signCalls.length).toBe(signed);
    expect(signed).toBe(before);
  });
});

describe('what one photo write costs an organization with 841 photographed items', () => {
  it('both maps are built again on the next visits: one image-row read and one sign call of 841 paths each, none over 1,000', async () => {
    const big = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 841, seed: 9 });
    for (const r of big.rows) {
      world.rows.push(r);
      world.objects.add(r.storage_path as string);
      world.objects.add(r.thumb_path as string);
    }
    reseed();
    await readMaps();
    signCalls.length = 0;
    const reads = () => fake.reads.filter((r) => r.table === 'item_images').length;

    await recordImageAction({
      itemId: ITEM_B,
      storagePath: ORIGINAL_FILE(ITEM_B, 'b-cost.jpg'),
      isFirst: true,
      thumbPath: ORIGINAL_FILE(ITEM_B, 'b-cost-thumb.webp'),
    });
    // The record double replaces the fake database; count from here.
    const readsBefore = reads();
    await readMaps();

    // The map of this warehouse is rebuilt for the web and again for the phone: two sign calls in all.
    expect(signCalls).toHaveLength(2);
    for (const call of signCalls) {
      expect(call.length).toBeGreaterThanOrEqual(841);
      expect(call.length).toBeLessThanOrEqual(1000);
    }
    expect(reads() - readsBefore).toBe(2);
  });
});
