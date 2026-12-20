import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A public request link's page decides which items it shows on EVERY view:
 * getPublicCatalogForLink asks public_link_eligible_items each time and shows
 * only the kept item details that answer names, with the answer's own
 * per-request cap. So a Hide of any kind, a removed entry and each of the
 * link's three switches disappear on the next view from a server instance
 * that still holds the old details (modelled here by never calling a clear),
 * and a Show appears on the next view.
 *
 * The eligibility function is modelled below from its SQL (0413 section 13,
 * whose conditions the last test pins). Made-up ids only.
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
  keptPublicCatalogSize,
} from './lib/public-catalog-memory';
import { expireOrgPublicCatalogs, getPublicCatalogForLink } from './public-catalog';

const ORG = 'org-1';
const WH = 'wh-1';
const LINK = { id: 'link-1', organizationId: ORG, availabilityDisplay: 'exact' as const };

interface ModelItem {
  id: string;
  name: string;
  type: 'book' | 'item';
  publicVisibility: 'internal_only' | 'public' | 'hidden';
  categoryId: string | null;
  orderVisible: boolean;
  onHand: number;
}

/** The inputs public_link_eligible_items reads, for one link and warehouse. */
let model: {
  link: {
    booksEnabled: boolean;
    itemsEnabled: boolean;
    includePublicPool: boolean;
    defaultMaxQty: number | null;
  };
  /** The link's catalog entries: item id -> max_qty_per_request. */
  entries: Map<string, number | null>;
  categories: Map<string, 'public' | 'internal_only'>;
  items: ModelItem[];
};

function freshModel(): typeof model {
  return {
    link: { booksEnabled: true, itemsEnabled: true, includePublicPool: true, defaultMaxQty: null },
    entries: new Map([['entry-c', 2]]),
    categories: new Map([['cat-x', 'public']]),
    items: [
      {
        id: 'pool-a',
        name: 'Atlas',
        type: 'book',
        publicVisibility: 'public',
        categoryId: null,
        orderVisible: true,
        onHand: 4,
      },
      {
        id: 'pool-b',
        name: 'Botany',
        type: 'book',
        publicVisibility: 'public',
        categoryId: null,
        orderVisible: true,
        onHand: 4,
      },
      {
        id: 'entry-c',
        name: 'Calculator',
        type: 'item',
        publicVisibility: 'internal_only',
        categoryId: null,
        orderVisible: true,
        onHand: 4,
      },
      {
        id: 'cat-d',
        name: 'Desk lamp',
        type: 'item',
        publicVisibility: 'public',
        categoryId: 'cat-x',
        orderVisible: true,
        onHand: 4,
      },
      {
        id: 'later-e',
        name: 'Easel',
        type: 'item',
        publicVisibility: 'internal_only',
        categoryId: null,
        orderVisible: true,
        onHand: 4,
      },
    ],
  };
}

/** The predicate's answer now (0413 section 13, the conditions this page depends on). */
function eligibleNow() {
  const { link, entries, categories } = model;
  return model.items
    .filter(
      (i) =>
        i.publicVisibility !== 'hidden' &&
        i.orderVisible &&
        (i.type === 'book' ? link.booksEnabled : link.itemsEnabled) &&
        (entries.has(i.id) ||
          (link.includePublicPool &&
            i.publicVisibility === 'public' &&
            (i.categoryId === null || categories.get(i.categoryId) === 'public'))),
    )
    .map((i) => ({ item_id: i.id, max_qty: entries.get(i.id) ?? link.defaultMaxQty }));
}

function serve() {
  const stub = makeSupabaseStub({
    'rpc:public_link_eligible_items': () => ({ data: eligibleNow(), error: null }),
    'inventory_items.select': servedLikePostgrest(() =>
      model.items.map((i) => ({
        id: i.id,
        organization_id: ORG,
        name: i.name,
        public_display_name: null,
        public_description: null,
        quantity_on_hand: i.onHand,
        item_type: i.type,
        category_id: i.categoryId,
        custom_fields: null,
      })),
    ),
    'stock_reservations.select': { data: [], error: null },
    'categories.select': { data: [{ id: 'cat-x', name: 'Lighting' }], error: null },
    'item_images.select': { data: [], error: null },
  });
  adminRef.current = stub.client;
  return stub;
}

const view = async () => (await getPublicCatalogForLink(LINK, WH)).map((i) => i.id);
const detailReads = (stub: ReturnType<typeof serve>) =>
  stub.fromCalls.filter((t) => t === 'inventory_items').length;
const item = (id: string) => model.items.find((i) => i.id === id)!;

beforeEach(() => {
  vi.clearAllMocks();
  forgetAllPublicCatalogs();
  model = freshModel();
});

describe('which items a link page shows comes from the eligibility answer on every view', () => {
  it('a warm view makes one call, the eligibility answer, and reads no item details', async () => {
    const stub = serve();
    expect(await view()).toEqual(['pool-a', 'pool-b', 'entry-c', 'cat-d']);
    const cold = { rpc: stub.rpcCalls.length, from: stub.fromCalls.length };
    expect(cold.rpc).toBe(1);

    expect(await view()).toEqual(['pool-a', 'pool-b', 'entry-c', 'cat-d']);
    expect(stub.rpcCalls.length - cold.rpc).toBe(1);
    expect(stub.fromCalls.length - cold.from).toBe(0);
    expect(stub.rpcCalls.map((c) => c.args)).toEqual([
      { p_link_id: LINK.id, p_warehouse_id: WH },
      { p_link_id: LINK.id, p_warehouse_id: WH },
    ]);
  });

  // Each change below is made without any clear, as on an instance that did
  // not make it: the old details stay in memory and are not read again.
  const hides: Array<[string, () => void, string[]]> = [
    [
      'a public Hide of one item',
      () => (item('pool-a').publicVisibility = 'hidden'),
      ['pool-b', 'entry-c', 'cat-d'],
    ],
    [
      'a bulk Hide',
      () => {
        item('pool-a').publicVisibility = 'hidden';
        item('entry-c').publicVisibility = 'hidden';
      },
      ['pool-b', 'cat-d'],
    ],
    [
      'a category Hide',
      () => model.categories.set('cat-x', 'internal_only'),
      ['pool-a', 'pool-b', 'entry-c'],
    ],
    [
      "removing an entry from the link's catalog",
      () => model.entries.delete('entry-c'),
      ['pool-a', 'pool-b', 'cat-d'],
    ],
    ['switching books off', () => (model.link.booksEnabled = false), ['entry-c', 'cat-d']],
    ['switching items off', () => (model.link.itemsEnabled = false), ['pool-a', 'pool-b']],
    ['switching the public pool off', () => (model.link.includePublicPool = false), ['entry-c']],
    [
      'a Hide from ordering',
      () => (item('cat-d').orderVisible = false),
      ['pool-a', 'pool-b', 'entry-c'],
    ],
  ];
  for (const [what, change, after] of hides) {
    it(`${what} disappears on the next view from an instance that still holds the old details`, async () => {
      const stub = serve();
      expect(await view()).toEqual(['pool-a', 'pool-b', 'entry-c', 'cat-d']);
      const reads = detailReads(stub);

      change();

      expect(await view()).toEqual(after);
      expect(detailReads(stub)).toBe(reads);
      expect(keptPublicCatalogSize().entries).toBe(1);
    });
  }

  it('a Show appears on the next view: the details are read again for the new item', async () => {
    const stub = serve();
    expect(await view()).toEqual(['pool-a', 'pool-b', 'entry-c', 'cat-d']);
    const reads = detailReads(stub);

    model.entries.set('later-e', null);

    expect(await view()).toEqual(['pool-a', 'pool-b', 'entry-c', 'cat-d', 'later-e']);
    expect(detailReads(stub)).toBeGreaterThan(reads);
    // The reload used this view's answer: one eligibility call per view.
    expect(stub.rpcCalls).toHaveLength(2);
    expect(keptPublicCatalogSize().entries).toBe(1);
  });

  it("the per-request cap comes from the view's own answer, not the kept details", async () => {
    const stub = serve();
    const first = await getPublicCatalogForLink(LINK, WH);
    expect(first.find((i) => i.id === 'entry-c')?.maxQty).toBe(2);
    expect(first.find((i) => i.id === 'pool-a')?.maxQty).toBeNull();
    const reads = detailReads(stub);

    model.entries.set('entry-c', 7);
    model.link.defaultMaxQty = 3;

    const second = await getPublicCatalogForLink(LINK, WH);
    expect(second.find((i) => i.id === 'entry-c')?.maxQty).toBe(7);
    expect(second.find((i) => i.id === 'pool-a')?.maxQty).toBe(3);
    expect(detailReads(stub)).toBe(reads);
  });

  it('what can lag is the details: a new name shows once the kept details expire or are dropped', async () => {
    serve();
    expect((await getPublicCatalogForLink(LINK, WH))[0]?.displayName).toBe('Atlas');
    item('pool-a').name = 'Atlas, second edition';
    expect((await getPublicCatalogForLink(LINK, WH))[0]?.displayName).toBe('Atlas');

    await expireOrgPublicCatalogs(ORG);
    expect((await getPublicCatalogForLink(LINK, WH))[0]?.displayName).toBe('Atlas, second edition');
  });

  it('a link cut at 500 items reads its details again when its eligible set changes, so the list refills', async () => {
    model.items = Array.from({ length: 502 }, (_, n) => ({
      id: `pool-${String(n).padStart(3, '0')}`,
      name: `Title ${String(n).padStart(3, '0')}`,
      type: 'book' as const,
      publicVisibility: 'public' as const,
      categoryId: null,
      orderVisible: true,
      onHand: 1,
    }));
    model.entries = new Map();
    const stub = serve();
    const first = await view();
    expect(first).toHaveLength(500);
    expect(first).not.toContain('pool-500');
    const reads = detailReads(stub);

    // Unchanged: served from memory.
    expect(await view()).toEqual(first);
    expect(detailReads(stub)).toBe(reads);

    item('pool-000').publicVisibility = 'hidden';
    const after = await view();
    expect(after).toHaveLength(500);
    expect(after).not.toContain('pool-000');
    expect(after).toContain('pool-500');
    expect(detailReads(stub)).toBeGreaterThan(reads);
  });

  it('a failed eligibility read fails the page; nothing kept is shown instead', async () => {
    const stub = serve();
    await view();
    stub.client.rpc = vi.fn(() =>
      Promise.resolve({ data: null, error: { message: 'canceling statement' } }),
    ) as never;
    await expect(getPublicCatalogForLink(LINK, WH)).rejects.toThrow(/eligibility failed/);
  });

  it('nothing eligible shows nothing and reads no details', async () => {
    model.link.booksEnabled = false;
    model.link.itemsEnabled = false;
    const stub = serve();
    expect(await view()).toEqual([]);
    expect(stub.fromCalls).toEqual([]);
    expect(keptPublicCatalogSize().entries).toBe(0);
  });
});

describe('the kept details are shared and frozen', () => {
  it('the kept items and their nested availability are frozen; each request gets its own array and item objects', async () => {
    serve();
    const first = await getPublicCatalogForLink(LINK, WH);
    const second = await getPublicCatalogForLink(LINK, WH);
    expect(first).not.toBe(second);
    expect(first[0]).not.toBe(second[0]);
    expect(Object.isFrozen(first)).toBe(false);
    expect(Object.isFrozen(first[0])).toBe(false);
    // The nested availability object is the kept one: shared, and frozen.
    expect(first[0]!.availability).toBe(second[0]!.availability);
    expect(Object.isFrozen(first[0]!.availability)).toBe(true);
    expect(() => {
      (first[0]!.availability as { count: number }).count = 99;
    }).toThrow(TypeError);

    // A change to one request's answer never reaches the next request's.
    first.push({ ...first[0]!, id: 'planted' });
    first[0]!.displayName = 'changed';
    const third = await getPublicCatalogForLink(LINK, WH);
    expect(third.map((i) => i.id)).toEqual(['pool-a', 'pool-b', 'entry-c', 'cat-d']);
    expect(third[0]!.displayName).toBe('Atlas');
    expect(third[0]!.availability).toEqual({ kind: 'exact', count: 4 });
  });

  it('what memory holds is frozen to the top', async () => {
    serve();
    await getPublicCatalogForLink(LINK, WH);
    const kept = (await keptPublicCatalog(
      { linkId: LINK.id, organizationId: ORG, warehouseId: WH, availabilityDisplay: 'exact' },
      async () => {
        throw new Error('the details should have been kept');
      },
      () => 0,
    )) as { items: ReadonlyArray<{ availability: object }> };
    expect(Object.isFrozen(kept.items)).toBe(true);
    for (const i of kept.items) {
      expect(Object.isFrozen(i)).toBe(true);
      expect(Object.isFrozen(i.availability)).toBe(true);
    }
  });
});

describe('expireOrgPublicCatalogs', () => {
  it("drops every kept entry of the organization's links on this instance, with no read, and no other organization's", async () => {
    const stub = makeSupabaseStub({});
    adminRef.current = stub.client;
    const keep = (linkId: string, organizationId: string, warehouseId: string) =>
      keptPublicCatalog(
        { linkId, organizationId, warehouseId, availabilityDisplay: 'exact' },
        async () => ({ items: [], cutFrom: null }),
        () => 0,
      );
    await keep('link-1', ORG, WH);
    await keep('link-1', ORG, 'wh-2');
    await keep('link-2', ORG, WH);
    await keep('link-x', 'org-other', WH);

    expect(await expireOrgPublicCatalogs(ORG)).toBe(3);
    expect(keptPublicCatalogSize().entries).toBe(1);
    expect(stub.fromCalls).toEqual([]);
  });
});

describe('the model above is the predicate', () => {
  // Re-pinned by db/order-entry-through-placing-functions: the function's current text is in 0635 (adds the rental and kit terms).
  it("0413's public_link_eligible_items has the conditions the model applies, and the page does not use the recently-hidden overlay", () => {
    const sql = readFileSync(
      resolve(
        __dirname,
        '../../../../../supabase/migrations/0635_orders_are_created_through_the_placing_function.sql',
      ),
      'utf8',
    );
    const fnStart = sql.indexOf('CREATE OR REPLACE FUNCTION public.public_link_eligible_items(');
    const fn = sql.slice(fnStart, sql.indexOf('$function$;', fnStart));
    for (const condition of [
      'coalesce(e.max_qty_per_request, l.default_max_qty) as max_qty',
      "and i.public_visibility <> 'hidden'",
      'and i.order_catalog_visible',
      "(i.item_type =  'book' and l.books_enabled)",
      "(i.item_type <> 'book' and l.items_enabled)",
      'e.item_id is not null',
      'l.include_public_pool',
      "and i.public_visibility = 'public'",
      "and (i.category_id is null or c.public_visibility = 'public')",
      'and not coalesce(i.is_rental, false)',
      'and not coalesce(i.is_bundle, false)',
    ]) {
      expect(fn, condition).toContain(condition);
    }
    const source = readFileSync(resolve(__dirname, './public-catalog.ts'), 'utf8');
    expect(source).not.toContain("from './lib/order-catalog-hidden'");
    expect(source).not.toContain('withoutRecentlyHidden');
  });

  it('no migration after 0413 defines public_link_eligible_items again', () => {
    const dir = resolve(__dirname, '../../../../../supabase/migrations');
    const pinned = 635;
    const redefiners = readdirSync(dir)
      .filter((name) => name.endsWith('.sql') && Number.parseInt(name.slice(0, 4), 10) > pinned)
      .filter((name) =>
        /function\s+public\.public_link_eligible_items/i.test(
          readFileSync(resolve(dir, name), 'utf8'),
        ),
      );
    expect(
      redefiners,
      `the model must be re-pinned to the newer file(s): ${redefiners.join(', ')}`,
    ).toEqual([]);
  });
});
