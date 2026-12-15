import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_MODULE_IDS, ORDER_PHOTO_URL_TTL_SECONDS } from '@stockpilot/core';

import type { CatalogItem } from '@/components/orders/v2/types';
import { createFakePostgrest } from '@/test/fake-postgrest';
import { createFakeStorage, madeUpPhotoRows } from '@/test/photo-map-fixtures';
import { makeServiceContext, makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

// F11-2: GET /api/v1/orders/catalog/photos over the REAL phone photo map when the
// map is stored in pieces. The answer is the same object the phone has always
// received (same keys, same shape), holds only the caller's own catalog ids,
// and its signedAt is the oldest piece's, so expiresAt is signedAt + 30 days.

const { adminRef, resolveScopeKeyMock, catalogCachedMock } = vi.hoisted(() => ({
  adminRef: { current: null as unknown },
  resolveScopeKeyMock: vi.fn(),
  catalogCachedMock: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', async () => {
  const { createFakeDataCache } = await import('@/test/fake-data-cache');
  const cache = createFakeDataCache();
  return { unstable_cache: cache.unstable_cache, revalidateTag: cache.revalidateTag, __cache: cache };
});
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminRef.current }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/server/loaders/orders-new-catalog', () => ({
  CATALOG_ROW_CEILING: 10_000,
  resolveCatalogScopeKey: (...args: unknown[]) =>
    (resolveScopeKeyMock(...args) as Promise<string>).then((key) => key),
  loadOrderableCatalog: catalogCachedMock,
  catalogLastHideAt: () => null,
  loadChartersForWarehouse: vi.fn(),
}));
vi.mock('@/server/loaders/orders-kits', () => ({ loadOrderKits: vi.fn() }));
vi.mock('@/server/loaders/orders-frequently-ordered', () => ({ readFrequentlyOrdered: vi.fn() }));

import * as nextCache from 'next/cache';

import type { FakeDataCache } from '@/test/fake-data-cache';

import { OrderStorefrontService } from './order-storefront';

const cache = (nextCache as unknown as { __cache: FakeDataCache }).__cache;
const ORG = '00000000-0000-4000-8000-00000000000a';
const USER = '00000000-0000-4000-8000-0000000000aa';
const WH = '00000000-0000-4000-8000-0000000000b1';
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse('2026-12-14T12:00:00.000Z');

function catalogItem(id: string): CatalogItem {
  return {
    id,
    sku: `SKU-${id}`,
    name: `Item ${id}`,
    warehouseId: WH,
    quantityOnHand: 1,
    reservedQuantity: 0,
    itemType: 'product',
    categoryId: null,
    categoryName: null,
    charterId: null,
    charterName: null,
    charterCode: null,
    rackLabel: null,
    imageUrl: null,
    lqip: null,
    price: null,
    reorderPoint: 0,
  };
}

function service() {
  const stub = makeSupabaseStub({
    'warehouses.select': servedLikePostgrest([
      { id: WH, name: 'Warehouse A', organization_id: ORG, status: 'active' },
    ]),
  });
  const ctx = {
    ...makeServiceContext(stub.client, {
      organizationId: ORG,
      userId: USER,
      role: 'viewer',
      enabledModules: new Set(DEFAULT_MODULE_IDS),
      mfaRequired: false,
      mfaSatisfied: true,
    }),
    mfaEnrolled: false,
  };
  return new OrderStorefrontService(ctx as never);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  cache.reset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  resolveScopeKeyMock.mockResolvedValue('ALL');
});

describe('GET catalog/photos over a split map', () => {
  it("answers the same shape: only the caller's own ids, signedAt the oldest piece's, expiresAt 30 days on", async () => {
    const made = madeUpPhotoRows({ organizationId: ORG, warehouseId: WH, count: 4000 });
    const fake = createFakePostgrest({ item_images: made.rows as never });
    const storage = createFakeStorage(() => Date.now());
    adminRef.current = { from: fake.client.from, storage: storage.storage };
    // The caller's catalog holds 5 photographed items and one that has no photo.
    const mine = made.photographed.slice(0, 5);
    catalogCachedMock.mockResolvedValue([...mine, 'no-photo-item'].map(catalogItem));

    const first = await service().photos(WH);
    expect(cache.keysWith('thumbmap-piece').length).toBeGreaterThan(1);
    expect(Object.keys(first).sort()).toEqual(
      ['expiresAt', 'organizationId', 'photos', 'signedAt', 'warehouseId'].sort(),
    );
    expect(Object.keys(first.photos).sort()).toEqual([...mine].sort());
    expect(first.organizationId).toBe(ORG);
    expect(first.warehouseId).toBe(WH);

    // One piece is rebuilt three days later: signedAt is still the first signing's.
    vi.setSystemTime(T0 + 3 * DAY);
    cache.store.delete(cache.keysWith('thumbmap-piece')[0]!);
    const later = await service().photos(WH);
    expect(later.signedAt).toBe(new Date(T0).toISOString());
    expect(later.expiresAt).toBe(new Date(T0 + ORDER_PHOTO_URL_TTL_SECONDS * 1000).toISOString());
    expect(Object.keys(later.photos).sort()).toEqual([...mine].sort());
  });
});
