import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Ordering visibility (0413, design 7.2 item 5) on a public request link's
 * page. public_link_eligible_items leaves out an item hidden from ordering, so
 * a fresh entry never holds one. The entry is kept 60 s per (link,
 * organization, warehouse, display mode) in the server instance's memory, and
 * an entry read before a hide can be served after it (on another instance,
 * or by a read that began before the hide), so the page removes, uncached,
 * every item of the warehouse hidden since 30 s before the entry's read
 * began. The page has no request context and so no hide mark: the check
 * always runs when the entry has rows.
 *
 * A Show or Hide drops every link's kept entry of the organization on this
 * instance through expireOrgPublicCatalogs, with no read.
 */

const { adminRef } = vi.hoisted(() => ({
  adminRef: { current: null as unknown },
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminRef.current }));

import { makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

import {
  forgetAllPublicCatalogs,
  keptPublicCatalog,
  keptPublicCatalogCount,
} from './lib/public-catalog-memory';
import { expireOrgPublicCatalogs, getPublicCatalogForLink } from './public-catalog';

const ORG = 'org-1';
const WH = 'wh-1';
const LINK = { id: 'link-1', organizationId: ORG, availabilityDisplay: 'exact' as const };
const T0 = Date.parse('2026-10-26T12:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();

const entryItem = (id: string) => ({
  id,
  displayName: id,
  publicDescription: null,
  itemType: 'book',
  categoryLabel: null,
  availability: { kind: 'none' },
  maxQty: null,
  lqip: null,
});

/** The kept entry for LINK at WH answers `ids`, read at `readStartedAt`. */
async function cachedEntry(ids: string[], readStartedAt: number) {
  await keptPublicCatalog(
    {
      linkId: LINK.id,
      organizationId: LINK.organizationId,
      warehouseId: WH,
      availabilityDisplay: LINK.availabilityDisplay,
    },
    async () => ({ items: ids.map(entryItem), readStartedAt }),
  );
}

/** The overlay's admin read, evaluated against `rows` with its filters. */
function overlayAdmin(rows: Array<Record<string, unknown>>) {
  const stub = makeSupabaseStub({ 'inventory_items.select': servedLikePostgrest(rows) });
  adminRef.current = stub.client;
  return stub;
}

beforeEach(() => {
  vi.clearAllMocks();
  forgetAllPublicCatalogs();
});

describe('getPublicCatalogForLink and items hidden from ordering', () => {
  it('removes an item hidden after the cached entry was read', async () => {
    const stub = overlayAdmin([
      {
        id: 'book-b',
        organization_id: ORG,
        warehouse_id: WH,
        order_catalog_visible: false,
        order_catalog_visibility_changed_at: iso(T0 + 2_000),
      },
    ]);
    await cachedEntry(['book-a', 'book-b'], T0);

    const out = await getPublicCatalogForLink(LINK, WH);

    expect(out.map((i) => i.id)).toEqual(['book-a']);
    const chain = stub.chainsAll.get('inventory_items.select')?.[0] ?? [];
    const args = stub.chainArgsAll.get('inventory_items.select')?.[0] ?? [];
    const calls = chain.map((m, i) => [m, args[i]]);
    expect(calls).toContainEqual(['eq', ['organization_id', ORG]]);
    expect(calls).toContainEqual(['eq', ['warehouse_id', WH]]);
    expect(calls).toContainEqual(['eq', ['order_catalog_visible', false]]);
    expect(calls).toContainEqual(['gte', ['order_catalog_visibility_changed_at', iso(T0 - 30_000)]]);
  });

  it('keeps every item when nothing was hidden since the read', async () => {
    overlayAdmin([
      {
        id: 'book-b',
        organization_id: ORG,
        warehouse_id: WH,
        order_catalog_visible: false,
        // Hidden long before the entry was read: the entry never held it.
        order_catalog_visibility_changed_at: iso(T0 - 3_600_000),
      },
    ]);
    await cachedEntry(['book-a', 'book-c'], T0);

    const out = await getPublicCatalogForLink(LINK, WH);

    expect(out.map((i) => i.id)).toEqual(['book-a', 'book-c']);
  });

  it('a failed check fails the page closed', async () => {
    adminRef.current = makeSupabaseStub({
      'inventory_items.select': { data: null, error: { message: 'canceling statement' } },
    }).client;
    await cachedEntry(['book-a'], T0);

    await expect(getPublicCatalogForLink(LINK, WH)).rejects.toThrow(/recently hidden read failed/);
  });

  it('an empty entry makes no check', async () => {
    const stub = overlayAdmin([]);
    await cachedEntry([], T0);

    expect(await getPublicCatalogForLink(LINK, WH)).toEqual([]);
    expect(stub.fromCalls).not.toContain('inventory_items');
  });

  it('the kept entry carries its read time, taken before the read', async () => {
    adminRef.current = makeSupabaseStub({
      'rpc:public_link_eligible_items': { data: [], error: null },
    }).client;
    const before = Date.now();

    await getPublicCatalogForLink(LINK, WH);

    const kept = await keptPublicCatalog(
      { linkId: LINK.id, organizationId: ORG, warehouseId: WH, availabilityDisplay: 'exact' },
      async () => {
        throw new Error('the entry should have been kept');
      },
    );
    expect(kept).toMatchObject({ items: [] });
    expect((kept as { readStartedAt: number }).readStartedAt).toBeGreaterThanOrEqual(before);
  });

  it('the recently-hidden check still runs on a kept entry, on every render', async () => {
    const stub = overlayAdmin([
      {
        id: 'book-b',
        organization_id: ORG,
        warehouse_id: WH,
        order_catalog_visible: false,
        order_catalog_visibility_changed_at: iso(T0 + 2_000),
      },
    ]);
    await cachedEntry(['book-a', 'book-b'], T0);

    expect((await getPublicCatalogForLink(LINK, WH)).map((i) => i.id)).toEqual(['book-a']);
    expect((await getPublicCatalogForLink(LINK, WH)).map((i) => i.id)).toEqual(['book-a']);
    expect(stub.fromCalls.filter((t) => t === 'inventory_items')).toHaveLength(2);
  });

  it('each request gets its own list: a change to one answer never reaches the kept list', async () => {
    overlayAdmin([]);
    await cachedEntry(['book-a', 'book-b'], T0);
    const first = await getPublicCatalogForLink(LINK, WH);
    first.push(entryItem('planted') as never);

    expect((await getPublicCatalogForLink(LINK, WH)).map((i) => i.id)).toEqual([
      'book-a',
      'book-b',
    ]);
  });
});

describe('expireOrgPublicCatalogs', () => {
  it("drops every kept catalog of the organization's links on this instance, with no read, and no other organization's", async () => {
    const stub = makeSupabaseStub({});
    adminRef.current = stub.client;
    const keep = (linkId: string, organizationId: string, warehouseId: string) =>
      keptPublicCatalog(
        { linkId, organizationId, warehouseId, availabilityDisplay: 'exact' },
        async () => ({ items: [], readStartedAt: T0 }),
      );
    await keep('link-1', ORG, WH);
    await keep('link-1', ORG, 'wh-2');
    await keep('link-2', ORG, WH);
    await keep('link-x', 'org-other', WH);

    expect(await expireOrgPublicCatalogs(ORG)).toBe(3);
    expect(keptPublicCatalogCount()).toBe(1);
    expect(stub.fromCalls).toEqual([]);
  });
});
