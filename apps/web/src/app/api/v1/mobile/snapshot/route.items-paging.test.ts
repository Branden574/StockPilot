import { ROLE_PERMISSIONS } from '@stockpilot/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withApiContext } from '@/lib/auth/api-context';
import { getWarehouseAccess } from '@/lib/auth/warehouse';
import { checkRateLimit } from '@/lib/rate-limit';
import { UnreadableModuleSet } from '@/lib/modules/module-state';

import {
  MODULES,
  itemReads,
  itemRow,
  itemSent,
  makeWorld,
  request as baseRequest,
  sentReads,
  sentTables,
  uid,
  type Who,
  type World,
} from './items-paging-test-helpers';

/**
 * The snapshot's items can be asked for a page at a time: ?itemsLimit=<n> for
 * the first page, and ?itemsLimit=<n>&itemsAfter=<item id> for a later one.
 * A request with neither is answered as it always was (route.golden.test.ts).
 *
 * Security invariant: a later page is never a way around what page one refuses or
 * narrows. It gets every refusal page one gets (sign-in, set-up owed, module
 * state, warehouse access, rate limit, item permission), the caller's warehouse
 * scope and the since filter on every page, and its bucket is keyed on the
 * verified user.
 */

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/auth/warehouse', () => ({ getWarehouseAccess: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetAt: Date.now() + 60_000 })),
}));

/** A request as the role's default permissions would make it. */
const request = (world: World, qs = '', who: Who = {}) =>
  baseRequest(world, qs, { permissions: ROLE_PERMISSIONS[who.role ?? 'owner'], ...who });

const SINCE = '2026-11-02T00:00:00.000Z';
const worldOf = (n: number, extra: Record<string, unknown> = {}): World =>
  makeWorld({
    warehouses: [{ id: 'wh1', name: 'Main', organization_id: 'org-1' }],
    inventory_items: Array.from({ length: n }, (_v, i) => itemRow(i + 1, extra)),
  });

const json = async (res: Response) => (await res.json()) as Record<string, any>;
const ids = (body: Record<string, any>) => (body.items as Array<{ id: string }>).map((i) => i.id);

/** Walks every page the way a phone would; returns each answer. */
async function walk(world: World, limit: number, who: Who = {}, since = '') {
  const pages: Array<Record<string, any>> = [];
  let qs = `?itemsLimit=${limit}${since}`;
  for (let guard = 0; guard < 50; guard += 1) {
    const res = await request(world, qs, who);
    expect(res.status).toBe(200);
    const body = await json(res);
    pages.push(body);
    if (!body.itemsNextCursor) break;
    qs = `?itemsLimit=${limit}&itemsAfter=${body.itemsNextCursor}${since}`;
  }
  return pages;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(checkRateLimit).mockImplementation(async () => ({
    allowed: true,
    resetAt: Date.now() + 60_000,
  }) as never);
});

describe('page one: the whole answer with the first page of items', () => {
  it.each([
    [0, 0, false],
    [1, 1, false],
    [499, 499, false],
    [500, 500, false],
    [501, 500, true],
    [1000, 500, true],
    [1001, 500, true],
  ])('%i items at a limit of 500: %i sent, cursor set: %s', async (n, sent, cursor) => {
    const world = worldOf(n);
    const body = await json(await request(world, '?itemsLimit=500'));
    expect(body.items).toHaveLength(sent);
    expect(body.itemsNextCursor).toBe(cursor ? uid(500) : undefined);
    expect('itemsNextCursor' in body).toBe(cursor);
    // The rest of the answer is there, as on any page one.
    expect(body.warehouses).toEqual([{ id: 'wh1', name: 'Main' }]);
    expect(body.openPOs).toEqual([]);
    expect(body.permissions).toBeDefined();
  });

  it('asks for one row past the page and sends none of it: no count query, no range', async () => {
    const world = worldOf(501);
    await request(world, '?itemsLimit=500');
    const reads = itemReads(world);
    expect(reads).toHaveLength(1);
    const call = reads[0]!.call;
    expect(call.methods).toContain('limit');
    expect(call.args[call.methods.indexOf('limit')]).toEqual([501]);
    expect(call.methods).not.toContain('range');
    expect(sentReads(world).some((r) => JSON.stringify(r.call.args).includes('"head":true'))).toBe(false);
  });

  it('a page of 5,000 is read 1,000 at a time, each after the last id held', async () => {
    const world = worldOf(5001);
    const body = await json(await request(world, '?itemsLimit=5000'));
    expect(body.items).toHaveLength(5000);
    expect(body.itemsNextCursor).toBe(uid(5000));
    const reads = itemReads(world);
    expect(reads.map((r) => r.call.args[r.call.methods.indexOf('limit')]![0])).toEqual([
      1000, 1000, 1000, 1000, 1000, 1,
    ]);
    const afters = reads.map((r) => {
      const i = r.call.methods.indexOf('gt');
      return i === -1 ? null : r.call.args[i]![1];
    });
    expect(afters).toEqual([null, uid(1000), uid(2000), uid(3000), uid(4000), uid(5000)]);
  });

  it('exactly 5,000 items at a limit of 5,000 is complete: no cursor', async () => {
    const body = await json(await request(worldOf(5000), '?itemsLimit=5000'));
    expect(body.items).toHaveLength(5000);
    expect('itemsNextCursor' in body).toBe(false);
  });

  it('a request without itemsLimit carries every item and no cursor, whatever the size', async () => {
    const body = await json(await request(worldOf(1201), ''));
    expect(body.items).toHaveLength(1201);
    expect('itemsNextCursor' in body).toBe(false);
    expect('removedCut' in body).toBe(false);
  });
});

describe('the pages, walked', () => {
  it.each([
    [0, [0]],
    [1, [1]],
    [499, [499]],
    [500, [500]],
    [501, [500, 1]],
    [999, [500, 499]],
    [1000, [500, 500]],
    [1001, [500, 500, 1]],
    [1201, [500, 500, 201]],
  ])('%i items at a limit of 500 come in pages of %j, every item once, in id order', async (n, sizes) => {
    const world = worldOf(n);
    const pages = await walk(world, 500);
    expect(pages.map((p) => p.items.length)).toEqual(sizes);
    const all = pages.flatMap(ids);
    expect(all).toEqual(Array.from({ length: n }, (_v, i) => uid(i + 1)));
    // Every page but the last has a cursor, and it is the last id of the page.
    pages.slice(0, -1).forEach((p) => expect(p.itemsNextCursor).toBe(p.items[p.items.length - 1].id));
    expect('itemsNextCursor' in (pages[pages.length - 1] as object)).toBe(false);
  });

  it('a later page carries the items, the cursor and serverTime, and nothing else', async () => {
    const world = worldOf(1201);
    const body = await json(await request(world, `?itemsLimit=500&itemsAfter=${uid(500)}`));
    expect(Object.keys(body).sort()).toEqual(['items', 'itemsNextCursor', 'serverTime']);
    expect(body.items[0]).toEqual(itemSent(501));
    expect(Number.isNaN(Date.parse(body.serverTime))).toBe(false);
    const last = await json(await request(world, `?itemsLimit=500&itemsAfter=${uid(1000)}`));
    expect(Object.keys(last).sort()).toEqual(['items', 'serverTime']);
  });

  it('a later page reads the items and nothing else', async () => {
    const world = worldOf(1201);
    await request(world, `?itemsLimit=500&itemsAfter=${uid(500)}`);
    expect(sentTables(world)).toEqual(['inventory_items']);
    // Not even built: no other table was started.
    expect(world.reads.map((r) => r.call.table)).toEqual(['inventory_items']);
  });

  it('a later page past the last item is an empty page with no cursor', async () => {
    const body = await json(await request(worldOf(10), `?itemsLimit=500&itemsAfter=${uid(10)}`));
    expect(body.items).toEqual([]);
    expect('itemsNextCursor' in body).toBe(false);
  });
});

describe('a delta with pages', () => {
  const deltaWorld = () =>
    makeWorld({
      warehouses: [{ id: 'wh1', name: 'Main', organization_id: 'org-1' }],
      inventory_items: Array.from({ length: 1200 }, (_v, i) =>
        itemRow(i + 1, {
          // Items 1-100 did not change since the cursor; the rest did.
          updated_at: i < 100 ? '2026-11-01T00:00:00.000Z' : '2026-11-05T00:00:00.000Z',
        }),
      ),
    });

  it('every page carries only items changed since the cursor', async () => {
    const pages = await walk(deltaWorld(), 500, {}, `&since=${SINCE}`);
    expect(pages.map((p) => p.items.length)).toEqual([500, 500, 100]);
    expect(pages.flatMap(ids)).toEqual(Array.from({ length: 1100 }, (_v, i) => uid(i + 101)));
  });

  it('the since filter is on every items read of every page', async () => {
    const world = deltaWorld();
    await walk(world, 500, {}, `&since=${SINCE}`);
    const pageReads = itemReads(world).filter((r) => r.call.methods.includes('limit'));
    expect(pageReads.length).toBeGreaterThanOrEqual(3);
    for (const r of pageReads) {
      const i = r.call.methods.indexOf('gte');
      expect(r.call.args[i]).toEqual(['updated_at', SINCE]);
    }
  });

  it('page one lists as removed only what changed up to its own last item, and says the list is cut', async () => {
    const world = deltaWorld();
    // Item 150 was archived; item 1100 too (beyond page one).
    world.tables.inventory_items![149] = itemRow(150, {
      status: 'archived',
      updated_at: '2026-11-05T00:00:00.000Z',
    });
    world.tables.inventory_items![1099] = itemRow(1100, {
      status: 'archived',
      updated_at: '2026-11-05T00:00:00.000Z',
    });
    const body = await json(await request(world, `?itemsLimit=500&since=${SINCE}`));
    expect(body.itemsNextCursor).toBeDefined();
    expect(body.removedItemIds).toEqual([uid(150)]);
    expect(body.removedCut).toBe(true);
  });

  it('a delta that fits one page lists every removal and is not cut', async () => {
    const world = deltaWorld();
    world.tables.inventory_items![149] = itemRow(150, {
      status: 'archived',
      updated_at: '2026-11-05T00:00:00.000Z',
    });
    world.tables.inventory_items = world.tables.inventory_items!.slice(0, 200);
    const body = await json(await request(world, `?itemsLimit=500&since=${SINCE}`));
    expect('itemsNextCursor' in body).toBe(false);
    expect(body.removedItemIds).toEqual([uid(150)]);
    expect('removedCut' in body).toBe(false);
  });

  it('the removal list is capped at 20,000 ids and cut, only when pages were asked for', async () => {
    const archived = Array.from({ length: 20_001 }, (_v, i) =>
      itemRow(i + 1, { status: 'archived', updated_at: '2026-11-05T00:00:00.000Z' }),
    );
    const world = makeWorld({ warehouses: [], inventory_items: archived });
    const paged = await json(await request(world, `?itemsLimit=500&since=${SINCE}`));
    expect(paged.removedItemIds).toHaveLength(20_000);
    expect(paged.removedCut).toBe(true);
    const plain = await json(await request(makeWorld({ warehouses: [], inventory_items: archived }), `?since=${SINCE}`));
    expect(plain.removedItemIds).toHaveLength(20_001);
    expect('removedCut' in plain).toBe(false);
  });

  it('the removal read stops at the cap: 30,000 changed ids are not all read when pages were asked for', async () => {
    const archived = Array.from({ length: 30_000 }, (_v, i) =>
      itemRow(i + 1, { status: 'archived', updated_at: '2026-11-05T00:00:00.000Z' }),
    );
    const world = makeWorld({ warehouses: [], inventory_items: archived });
    await request(world, `?itemsLimit=500&since=${SINCE}`);
    const idReads = itemReads(world).filter((r) => String(r.call.args[0]?.[0]).trim() === 'id');
    // 20,001 ids: twenty reads of 1,000 and one of 1.
    expect(idReads).toHaveLength(21);
  });

  it('a later page has no removal list', async () => {
    const body = await json(
      await request(deltaWorld(), `?itemsLimit=500&itemsAfter=${uid(500)}&since=${SINCE}`),
    );
    expect('removedItemIds' in body).toBe(false);
    expect('removedCut' in body).toBe(false);
  });
});

describe('warehouse scope holds on every page', () => {
  const scopedWorld = () =>
    makeWorld({
      warehouses: [
        { id: 'wh1', name: 'Main', organization_id: 'org-1' },
        { id: 'wh2', name: 'Annex', organization_id: 'org-1' },
      ],
      // Odd items are in the caller's warehouse, even ones are not.
      inventory_items: Array.from({ length: 1400 }, (_v, i) =>
        itemRow(i + 1, { warehouse_id: (i + 1) % 2 === 1 ? 'wh1' : 'wh2' }),
      ),
    });

  it('a scoped member is sent only the items of the warehouses they read, on every page', async () => {
    const pages = await walk(scopedWorld(), 500, { role: 'staff', readable: ['wh1'] });
    expect(pages.map((p) => p.items.length)).toEqual([500, 200]);
    for (const item of pages.flatMap((p) => p.items as Array<{ warehouseId: string }>)) {
      expect(item.warehouseId).toBe('wh1');
    }
  });

  it('the warehouse filter is on every items read of a later page', async () => {
    const world = scopedWorld();
    await request(world, `?itemsLimit=500&itemsAfter=${uid(10)}`, { role: 'staff', readable: ['wh1'] });
    const call = itemReads(world)[0]!.call;
    const i = call.methods.indexOf('in');
    expect(call.args[i]).toEqual(['warehouse_id', ['wh1']]);
  });

  it.each([
    ['page one', '?itemsLimit=500'],
    ['a later page', `?itemsLimit=500&itemsAfter=${uid(10)}`],
  ])('a member who reads no warehouse gets an empty page on %s, and no item is read', async (_l, qs) => {
    const world = scopedWorld();
    const body = await json(await request(world, qs, { role: 'staff', readable: [] }));
    expect(body.items).toEqual([]);
    expect('itemsNextCursor' in body).toBe(false);
    expect(itemReads(world)).toEqual([]);
  });
});

describe('the later page runs the same checks as page one, in the same order', () => {
  const PAGE_ONE = '?itemsLimit=500';
  const LATER = `?itemsLimit=500&itemsAfter=${uid(10)}`;
  const NO_ITEMS = ROLE_PERMISSIONS.viewer.filter((p) => p !== 'items:read');

  const refusals: Array<[string, Who, number]> = [
    ['no sign-in', { noContext: true }, 401],
    ['an authenticator still to set up', { mfaRequired: true }, 403],
    ['no effective permission set', { noPermissions: true }, 500],
    ['the module state unreadable', { modules: new UnreadableModuleSet(['inventory']) }, 500],
    ['the warehouse access unreadable', { role: 'staff', unreadableAccess: true }, 500],
  ];

  it.each(refusals)('%s: the same answer on page one and on a later page, and nothing read', async (_l, who, status) => {
    const a = worldOf(1000);
    const resOne = await request(a, PAGE_ONE, who);
    const bodyOne = await resOne.text();
    const b = worldOf(1000);
    const resLater = await request(b, LATER, who);
    const bodyLater = await resLater.text();
    expect(resOne.status).toBe(status);
    expect(resLater.status).toBe(status);
    expect(bodyLater).toBe(bodyOne);
    expect(sentReads(a)).toEqual([]);
    expect(sentReads(b)).toEqual([]);
  });

  it('a refusal comes before the parameters are looked at: no sign-in is 401 even with a bad cursor', async () => {
    const res = await request(worldOf(5), '?itemsLimit=500&itemsAfter=nope', { noContext: true });
    expect(res.status).toBe(401);
  });

  it('the rate limit refuses a later page as it does page one (429 with retry-after), and nothing is read', async () => {
    vi.mocked(checkRateLimit).mockImplementation(async () => ({ allowed: false, resetAt: Date.now() + 5_000 }) as never);
    const a = worldOf(1000);
    const resOne = await request(a, PAGE_ONE);
    const b = worldOf(1000);
    const resLater = await request(b, LATER);
    expect(resOne.status).toBe(429);
    expect(resLater.status).toBe(429);
    expect(await resLater.json()).toEqual(await resOne.json());
    expect(resLater.headers.get('retry-after')).toBe(resOne.headers.get('retry-after'));
    expect(sentReads(b)).toEqual([]);
    expect(itemReads(a)).toEqual([]);
  });

  it.each([
    ['page one', PAGE_ONE],
    ['a later page', LATER],
  ])('no items:read and no kit permission: %s is 200 with no items and no item read', async (_l, qs) => {
    const world = worldOf(1000);
    const res = await request(world, qs, { role: 'viewer', permissions: NO_ITEMS });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.items).toEqual([]);
    expect('itemsNextCursor' in body).toBe(false);
    expect(itemReads(world)).toEqual([]);
  });

  it('a kit permission keeps the items on a later page, as on page one', async () => {
    const perms = [...NO_ITEMS.filter((p) => !p.startsWith('bundles:')), 'bundles:read'];
    const world = worldOf(1000);
    const body = await json(await request(world, LATER, { role: 'viewer', permissions: perms }));
    expect(body.items).toHaveLength(500);
  });

  it('a kit permission with the kits module off does not keep the items, on a later page either', async () => {
    const perms = [...NO_ITEMS.filter((p) => !p.startsWith('bundles:')), 'bundles:read'];
    const world = worldOf(1000);
    const body = await json(
      await request(world, LATER, { role: 'viewer', permissions: perms, modules: MODULES.filter((m) => m !== 'bundles') }),
    );
    expect(body.items).toEqual([]);
    expect(itemReads(world)).toEqual([]);
  });

  it('a failed items read is the same 500 with the query named, on both', async () => {
    const a = worldOf(10);
    a.failTable = 'inventory_items';
    const b = worldOf(10);
    b.failTable = 'inventory_items';
    const one = await request(a, PAGE_ONE);
    const later = await request(b, LATER);
    expect(one.status).toBe(500);
    expect(later.status).toBe(500);
    expect(await later.json()).toEqual({ error: 'internal_error', query: 'items' });
    expect(await one.json()).toEqual({ error: 'internal_error', query: 'items' });
  });
});

describe('the parameters are checked', () => {
  it.each([
    ['a limit that is not a number', '?itemsLimit=abc'],
    ['a limit with a fraction', '?itemsLimit=500.5'],
    ['a limit with a unit', '?itemsLimit=500rows'],
    ['an empty limit', '?itemsLimit='],
    ['a limit in exponent form', '?itemsLimit=5e2'],
    ['a cursor that is not an id', `?itemsLimit=500&itemsAfter=not-an-id`],
    ['an empty cursor', `?itemsLimit=500&itemsAfter=`],
    ['a cursor with a filter in it', `?itemsLimit=500&itemsAfter=${uid(1)},id.gt.0`],
    ['a cursor and no limit', `?itemsAfter=${uid(1)}`],
  ])('%s is 400, says nothing of what was sent, reads nothing and spends no slot', async (_l, qs) => {
    const world = worldOf(10);
    const res = await request(world, qs);
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'bad_request', code: 'invalid_items_paging' });
    for (const piece of qs.replace('?', '').split('&').flatMap((kv) => kv.split('=').slice(1))) {
      if (piece) expect(text).not.toContain(piece);
    }
    expect(sentReads(world)).toEqual([]);
    expect(checkRateLimit).not.toHaveBeenCalled();
    expect(getWarehouseAccess).not.toHaveBeenCalled();
  });

  it.each([
    ['0', 500],
    ['-7', 500],
    ['1', 500],
    ['499', 500],
    ['500', 500],
    ['2500', 2500],
    ['5000', 5000],
    ['5001', 5000],
    ['99999999999999999999999', 5000],
  ])('an integer limit of %s is read as %i', async (given, used) => {
    const world = worldOf(3);
    const res = await request(world, `?itemsLimit=${given}`);
    expect(res.status).toBe(200);
    const call = itemReads(world)[0]!.call;
    expect(call.args[call.methods.indexOf('limit')]).toEqual([Math.min(1000, used + 1)]);
  });

  it('an upper case id is a cursor', async () => {
    const res = await request(worldOf(10), `?itemsLimit=500&itemsAfter=${uid(3).toUpperCase()}`);
    expect(res.status).toBe(200);
  });
});

describe('the rate limit buckets', () => {
  it('page one and a request without the parameters keep the snapshot bucket and its number', async () => {
    await request(worldOf(1), '');
    await request(worldOf(1), '?itemsLimit=500');
    expect(vi.mocked(checkRateLimit).mock.calls).toEqual([
      ['mobile-snapshot:user:u-1', 30, 60_000],
      ['mobile-snapshot:user:u-1', 30, 60_000],
    ]);
  });

  it('a later page has its own bucket, keyed on the verified user id, sized for a 50,000-item first sync', async () => {
    await request(worldOf(1), `?itemsLimit=500&itemsAfter=${uid(1)}`);
    expect(vi.mocked(checkRateLimit).mock.calls).toEqual([['mobile-snapshot-pages:user:u-1', 240, 60_000]]);
    // 50,000 items at the smallest page: 100 requests, page one on the first bucket
    // and 99 later pages here. 240 is more than twice that.
    expect(Math.ceil(50_000 / 500) - 1).toBeLessThanOrEqual(240 / 2);
  });

  it('the bucket is the verified user, not anything the request carries', async () => {
    vi.mocked(withApiContext).mockClear();
    await request(worldOf(1), `?itemsLimit=500&itemsAfter=${uid(1)}&userId=someone-else`);
    expect(vi.mocked(checkRateLimit).mock.calls[0]![0]).toBe('mobile-snapshot-pages:user:u-1');
  });
});
