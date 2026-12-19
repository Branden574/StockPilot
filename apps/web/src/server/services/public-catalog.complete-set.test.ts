import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The public page reads the link's WHOLE eligible set, in a stable order, page
 * by page. The data API answers at most 1,000 rows to one read, and the
 * eligibility function has no ORDER BY, so one read of it gave an arbitrary
 * 1,000 of a larger set: the 500 the page shows (first by display name) were
 * the first 500 of THOSE, and a stock write could change which item was left
 * out. The page still shows the first 500 by name, says so when the set is
 * larger, and a page of the read that fails fails the whole read.
 */

const { adminRef, reportError } = vi.hoisted(() => ({
  adminRef: { current: null as unknown },
  reportError: vi.fn(async () => {}),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError, reportDegradedRead: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminRef.current }));

import { publicCatalogCutCopy } from '@/lib/list-limit-copy';
import { inFilters, makeSupabaseStub, servedLikePostgrest, type MockCall } from '@/test/supabase-mock';

import { forgetAllPublicCatalogs } from './lib/public-catalog-memory';
import * as catalog from './public-catalog';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LINK = { id: 'link-1', organizationId: 'org-1', availabilityDisplay: 'none' as const };

/** n items whose names sort in the REVERSE order of their ids. */
function world(n: number, opts: { failRpcWindowFrom?: number } = {}) {
  const rows = Array.from({ length: n }, (_, i) => ({
    id: id(i + 1),
    organization_id: 'org-1',
    name: `Item ${String(n - i).padStart(5, '0')}`,
    public_display_name: null,
    public_description: null,
    quantity_on_hand: 3,
    item_type: 'product',
    category_id: null,
    custom_fields: null,
  }));
  const eligible = rows.map((r) => ({ item_id: r.id, max_qty: null }));
  const rpcCalls: MockCall[] = [];
  const itemInLists: number[] = [];
  const serveItems = servedLikePostgrest(rows);
  const serveRpc = servedLikePostgrest(eligible);
  const stub = makeSupabaseStub({
    'rpc:public_link_eligible_items': (call) => {
      if (call.methods.length > 1) rpcCalls.push(call);
      const range = call.args[call.methods.indexOf('range')] as [number, number] | undefined;
      if (opts.failRpcWindowFrom !== undefined && range?.[0] === opts.failRpcWindowFrom) {
        return { data: null, error: { message: 'boom' } };
      }
      return serveRpc(call);
    },
    'inventory_items.select': (call) => {
      for (const [col, values] of inFilters(call)) if (col === 'id') itemInLists.push(values.length);
      return serveItems(call);
    },
    'stock_reservations.select': { data: [], error: null },
    'categories.select': { data: [], error: null },
    'item_images.select': { data: [], error: null },
  });
  adminRef.current = stub.client;
  return { rows, rpcCalls, itemInLists };
}

beforeEach(() => {
  vi.clearAllMocks();
  forgetAllPublicCatalogs();
});

describe('the public page reads the whole eligible set', () => {
  it('with 1,200 eligible, shows the first 500 by name of ALL of them and reports the true total', async () => {
    world(1200);
    const view = await catalog.getPublicCatalogViewForLink(LINK, 'wh-1');
    expect(view.total).toBe(1200);
    expect(view.items).toHaveLength(500);
    // Names run opposite to ids: the first 500 by name are the LAST 500 ids.
    expect(view.items.map((i) => i.id)).toEqual(
      Array.from({ length: 500 }, (_, k) => id(1200 - k)),
    );
  });

  it('reads the function in item-id order, one window of 1,000 after another', async () => {
    const { rpcCalls } = world(2300);
    await catalog.getPublicCatalogViewForLink(LINK, 'wh-1');
    expect(rpcCalls.length).toBeGreaterThanOrEqual(3);
    for (const call of rpcCalls) {
      const order = call.args[call.methods.indexOf('order')] as [string, unknown] | undefined;
      expect(order?.[0]).toBe('item_id');
    }
    const starts = rpcCalls.map((c) => (c.args[c.methods.indexOf('range')] as [number, number])[0]);
    expect(starts).toEqual([0, 1000, 2000]);
  });

  it('a page of the read that fails fails the whole read, never a partial list', async () => {
    world(2300, { failRpcWindowFrom: 1000 });
    await expect(catalog.getPublicCatalogViewForLink(LINK, 'wh-1')).rejects.toBeTruthy();
  });

  it('getPublicCatalogForLink answers the same items', async () => {
    world(700);
    const items = await catalog.getPublicCatalogForLink(LINK, 'wh-1');
    expect(items).toHaveLength(500);
    expect(items[0]?.id).toBe(id(700));
  });
});

describe('the names of a large set are read in batches', () => {
  it('no id list of an item read is longer than 100', async () => {
    const { itemInLists } = world(1200);
    await catalog.getPublicCatalogViewForLink(LINK, 'wh-1');
    expect(itemInLists.length).toBeGreaterThan(0);
    expect(Math.max(...itemInLists)).toBeLessThanOrEqual(100);
  });
});

describe('the sentence when the page shows the first rows of more', () => {
  it('is absent at exactly 500 and present at 501 with the true total', () => {
    expect(publicCatalogCutCopy(500)).toBeNull();
    expect(publicCatalogCutCopy(0)).toBeNull();
    expect(publicCatalogCutCopy(501)).toBe('Showing the first 500 of 501 items.');
    expect(publicCatalogCutCopy(1234)).toBe('Showing the first 500 of 1,234 items.');
  });

  it('the view carries the total the sentence needs', async () => {
    world(500);
    expect((await catalog.getPublicCatalogViewForLink(LINK, 'wh-1')).total).toBe(500);
    forgetAllPublicCatalogs();
    world(501);
    expect((await catalog.getPublicCatalogViewForLink(LINK, 'wh-1')).total).toBe(501);
  });
});
