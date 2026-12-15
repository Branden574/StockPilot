import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

// F11-6 step b: the first page of a list past the web cap, read for a page render, and what the page does when
// the paged read cannot answer. THE FALLBACK IS REQUIRED: the web never depends on the function being live.
// When it is missing (the web deploy is ahead of the migration, or the migration was reverted) the page keeps
// today's fixed slices, with one server log line and nothing shown to the person.

vi.mock('server-only', () => ({}));
const adminClient = vi.hoisted(() => vi.fn(() => {
  throw new Error('the admin client must not be used by the paged read');
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: adminClient }));
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({ readableIds: ['wh-a'], writableIds: ['wh-a'], hasAllAccess: true, primaryWarehouseId: 'wh-a' })),
  assertWarehouseAccess: vi.fn(),
  forcedWarehouseId: vi.fn(async () => null),
  ForbiddenError: class ForbiddenError extends Error {
    readonly code = 'forbidden' as const;
  },
}));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({ userId: 'user-test', organizationId: 'org-test', role: 'admin' })),
}));
vi.mock('../user-categories', () => ({
  UserCategoriesService: class {
    async getGrantedCategoryIdsForViewer() {
      return null;
    }
  },
}));
vi.mock('../movements', () => ({
  getItemTrends: vi.fn(async () => new Map([['a', { qtySeries: [1, 2], moveSeries: [0, 1] }]])),
}));

import { InventoryService } from '../inventory';

import { readKeysetPageRows, resetKeysetWarnThrottleForTests, tryKeysetFirstPage } from './keyset-page';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';

function ctxWith(results: Record<string, unknown>) {
  const stub = makeSupabaseStub(results as never);
  return { stub, ctx: makeServiceContext(stub.client) as never };
}

const imagesSvc = { primaryImagesWithThumbsForItems: vi.fn(async () => new Map()) } as never;

beforeEach(() => {
  vi.restoreAllMocks();
  resetKeysetWarnThrottleForTests();
});

describe('the fallback: the function is not in the database', () => {
  it.each([
    ['PGRST202', { code: 'PGRST202', message: 'Could not find the function public.inventory_list_page(p_cursor, ...) in the schema cache' }],
    ['42883', { code: '42883', message: 'function public.inventory_list_page(uuid) does not exist' }],
  ])('answers null (fixed slices) with ONE log line and no throw when the call answers %s', async (_n, error) => {
    const { ctx } = ctxWith({ 'rpc:inventory_list_page': { data: null, error } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await tryKeysetFirstPage({
      getCtx: async () => ctx,
      inventorySvc: new InventoryService(ctx),
      imagesSvc,
      viewFilters: { itemType: 'product' },
      view: 'items',
      sort: 'updated_desc',
      logLabel: '[inventory page]',
    });
    expect(out).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('not in the database yet');
    expect(adminClient).not.toHaveBeenCalled();
  });

  it('repeated renders while the function is missing write the line once (a page renders again for each prefetch)', async () => {
    const { ctx } = ctxWith({ 'rpc:inventory_list_page': { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (let i = 0; i < 4; i++) {
      const out = await tryKeysetFirstPage({
        getCtx: async () => ctx,
        inventorySvc: new InventoryService(ctx),
        imagesSvc,
        viewFilters: { itemType: 'product' },
        view: 'items',
        sort: 'updated_desc',
        logLabel: '[inventory page]',
      });
      expect(out).toBeNull();
    }
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('answers null with one log line for any other failure too (the list still shows)', async () => {
    const { ctx } = ctxWith({ 'rpc:inventory_list_page': { data: null, error: { code: '57014', message: 'timeout' } } });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await tryKeysetFirstPage({
      getCtx: async () => ctx,
      inventorySvc: new InventoryService(ctx),
      imagesSvc,
      viewFilters: { itemType: 'book' },
      view: 'books',
      sort: 'name_asc',
      logLabel: '[books page]',
    });
    expect(out).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('readKeysetPageRows', () => {
  it('reads the full rows by id with the member\'s own client, in the order the function gave, and says its mode', async () => {
    const answer = { mode: 'plain', ceiling: 10000, total: 12345, next: 'cur', rows: [{ id: C, unit: null }, { id: A, unit: null }, { id: B, unit: null }] };
    const row = (id: string) => ({ id, name: `Item ${id.slice(-1)}`, sku: id.slice(-1), quantity_on_hand: 1, custom_fields: null });
    const list = vi.fn(async (f: { ids?: string[] }) => ({
      // the database hands them back in ITS order, not the page's
      items: [row(A), row(B), row(C)].filter((r) => f.ids?.includes(r.id)),
      total: 12345,
      valueOnHand: 0,
      elsewhereUnavailable: false,
    }));
    const inventorySvc = {
      listKeysetPage: vi.fn(async () => answer),
      list,
      placementBreakdown: vi.fn(async () => new Map()),
    } as never;
    const { ctx } = ctxWith({ 'display_group_members.select': { data: [], error: null } });
    const out = await readKeysetPageRows({
      ctx,
      inventorySvc,
      imagesSvc,
      viewFilters: { itemType: 'product', q: 'x' },
      view: 'items',
      sort: 'updated_desc',
      cursor: null,
    });
    expect(out.mode).toBe('plain');
    expect(out.total).toBe(12345);
    expect(out.next).toBe('cur');
    expect(out.rows.map((r) => r.id)).toEqual([C, A, B]);
    // the rows were read by id, with the planned totals so no scan of the view repeats
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ ids: [C, A, B], plannedTotals: { total: 12345, valueOnHand: 0 } }));
    expect(out.trends).toEqual({ a: { qtySeries: [1, 2], moveSeries: [0, 1] } });
  });

  it('Books have no placement lines: the Books rows are one per book', async () => {
    const answer = { mode: 'units', ceiling: 10000, total: 1, next: null, rows: [{ id: A, unit: null }] };
    const placementBreakdown = vi.fn(async () => new Map());
    const inventorySvc = {
      listKeysetPage: vi.fn(async () => answer),
      list: vi.fn(async () => ({ items: [{ id: A, name: 'T', sku: 's', quantity_on_hand: 2, custom_fields: null }], total: 1, valueOnHand: 0, elsewhereUnavailable: false })),
      placementBreakdown,
    } as never;
    const { ctx } = ctxWith({});
    const out = await readKeysetPageRows({ ctx, inventorySvc, imagesSvc, viewFilters: { itemType: 'book' }, view: 'books', sort: 'sku_asc', cursor: null });
    expect(placementBreakdown).not.toHaveBeenCalled();
    expect(out.rows).toHaveLength(1);
  });
});
