import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

// Security invariant: the paged read past the web cap (F11-6 step b), service side: listKeysetPage asks the database function with the
// member's own client, passes only the list's own filters (buildItemListValueFilters) and the opaque cursor, takes
// the scope from the session on every call, never touches the admin client, and tells a missing function and a
// refused cursor apart from a failure.

const adminClient = vi.hoisted(() => vi.fn(() => {
  throw new Error('the admin client must not be used by the paged read');
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: adminClient }));
const access = vi.hoisted(() => ({
  value: { readableIds: ['wh-a'], writableIds: ['wh-a'], hasAllAccess: true, primaryWarehouseId: 'wh-a' } as {
    readableIds: string[];
    writableIds: string[];
    hasAllAccess: boolean;
    primaryWarehouseId: string | null;
  },
}));
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => access.value),
  assertWarehouseAccess: vi.fn(),
  forcedWarehouseId: vi.fn(async () => null),
  ForbiddenError: class ForbiddenError extends Error {
    readonly code = 'forbidden' as const;
  },
}));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({ userId: 'user-test', organizationId: 'org-test', role: 'admin' })),
}));
const grants = vi.hoisted(() => ({ value: null as Set<string> | null }));
vi.mock('./user-categories', () => ({
  UserCategoriesService: class {
    async getGrantedCategoryIdsForViewer() {
      return grants.value;
    }
  },
}));

import {
  KeysetCursorRefusedError,
  KeysetUnavailableError,
  type KeysetAnswer,
} from '@/lib/inventory/keyset-read';

import { InventoryService } from './inventory';

const ID = '11111111-1111-4111-8111-111111111111';
const ANSWER: KeysetAnswer = { mode: 'units', ceiling: 10000, total: 1, next: null, rows: [{ id: ID, unit: null }] };

function svc(result: { data: unknown; error: unknown }, role: 'admin' | 'viewer' | 'staff' = 'admin') {
  const stub = makeSupabaseStub({ 'rpc:inventory_list_page': result as never });
  return { stub, service: new InventoryService(makeServiceContext(stub.client, { role }) as never) };
}

beforeEach(() => {
  access.value = { readableIds: ['wh-a'], writableIds: ['wh-a'], hasAllAccess: true, primaryWarehouseId: 'wh-a' };
  grants.value = null;
  adminClient.mockClear();
});

describe('listKeysetPage', () => {
  it('calls inventory_list_page with the list filters, the organization, the sort and the cursor', async () => {
    const { stub, service } = svc({ data: ANSWER, error: null });
    const out = await service.listKeysetPage(
      { q: 'jacket', itemType: 'product', status: 'active', categoryIds: ['c1'] },
      { view: 'items', sort: 'name_asc', cursor: 'abc' },
    );
    expect(out).toEqual(ANSWER);
    expect(stub.rpcCalls).toHaveLength(1);
    const call = stub.rpcCalls[0]!;
    expect(call.name).toBe('inventory_list_page');
    expect(call.args).toMatchObject({
      p_organization_id: 'org-test',
      p_view: 'items',
      p_sort: 'name_asc',
      p_cursor: 'abc',
      p_units: 30,
      p_rows: 300,
    });
    const f = (call.args as { p_filters: Record<string, unknown> }).p_filters;
    expect(f).toMatchObject({ search: 'jacket', category_ids: ['c1'], status: 'active', item_types: ['product'], is_rental: false });
    expect(adminClient).not.toHaveBeenCalled();
  });

  it('the scope comes from the session: a member with readable warehouses sends them, whatever the filters say', async () => {
    access.value = { readableIds: ['wh-1', 'wh-2'], writableIds: [], hasAllAccess: false, primaryWarehouseId: null };
    const { stub, service } = svc({ data: ANSWER, error: null }, 'staff');
    await service.listKeysetPage({ warehouseId: 'wh-other' }, { view: 'items', sort: 'updated_desc', cursor: null });
    const f = (stub.rpcCalls[0]!.args as { p_filters: Record<string, unknown> }).p_filters;
    expect(f.warehouse_ids).toEqual(['wh-1', 'wh-2']);
  });

  it('a member with no readable warehouse reads nothing and the function is not asked', async () => {
    access.value = { readableIds: [], writableIds: [], hasAllAccess: false, primaryWarehouseId: null };
    const { stub, service } = svc({ data: ANSWER, error: null }, 'staff');
    const out = await service.listKeysetPage({}, { view: 'items', sort: 'updated_desc', cursor: null });
    expect(out.total).toBe(0);
    expect(out.rows).toEqual([]);
    expect(stub.rpcCalls).toHaveLength(0);
  });

  it("a viewer's category grants are sent as category_grants", async () => {
    grants.value = new Set(['cat-1']);
    const { stub, service } = svc({ data: ANSWER, error: null }, 'viewer');
    await service.listKeysetPage({}, { view: 'books', sort: 'qty_asc', cursor: null });
    const f = (stub.rpcCalls[0]!.args as { p_filters: Record<string, unknown> }).p_filters;
    expect(f.category_grants).toEqual(['cat-1']);
    expect((stub.rpcCalls[0]!.args as { p_view: string }).p_view).toBe('books');
  });

  it('a viewer whose grant set is EMPTY reads nothing and the function is not asked (as the sibling reads)', async () => {
    grants.value = new Set();
    const { stub, service } = svc({ data: ANSWER, error: null }, 'viewer');
    const out = await service.listKeysetPage({}, { view: 'items', sort: 'updated_desc', cursor: null });
    expect(out).toEqual({ mode: 'units', ceiling: 10000, total: 0, next: null, rows: [] });
    expect(stub.rpcCalls).toHaveLength(0);
  });

  it('a viewer with no grants at all (null) is not narrowed and the function IS asked', async () => {
    grants.value = null;
    const { stub, service } = svc({ data: ANSWER, error: null }, 'viewer');
    await service.listKeysetPage({}, { view: 'items', sort: 'updated_desc', cursor: null });
    expect(stub.rpcCalls).toHaveLength(1);
    const f = (stub.rpcCalls[0]!.args as { p_filters: Record<string, unknown> }).p_filters;
    expect(f.category_grants).toBeUndefined();
  });

  it.each([
    ['PostgREST function not found', { code: 'PGRST202', message: 'Could not find the function public.inventory_list_page' }],
    ['Postgres undefined function', { code: '42883', message: 'function public.inventory_list_page does not exist' }],
  ])('%s becomes KeysetUnavailableError (the caller keeps today\'s slices)', async (_n, error) => {
    const { service } = svc({ data: null, error });
    await expect(
      service.listKeysetPage({}, { view: 'items', sort: 'updated_desc', cursor: null }),
    ).rejects.toBeInstanceOf(KeysetUnavailableError);
  });

  it('22023 becomes KeysetCursorRefusedError (start again from the top)', async () => {
    const { service } = svc({ data: null, error: { code: '22023', message: 'inventory_list_page: the list has grown', hint: 'start_again' } });
    await expect(
      service.listKeysetPage({}, { view: 'items', sort: 'updated_desc', cursor: 'abc' }),
    ).rejects.toBeInstanceOf(KeysetCursorRefusedError);
  });

  it('another failure is an internal error, not "unavailable" and not "refused"', async () => {
    const { service } = svc({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } });
    const err = await service
      .listKeysetPage({}, { view: 'items', sort: 'updated_desc', cursor: null })
      .catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(KeysetUnavailableError);
    expect(err).not.toBeInstanceOf(KeysetCursorRefusedError);
    expect((err as { code?: string }).code).toBe('internal_error');
  });

  it('refuses a sort that is not offered, and a cursor that is empty or too long, before any request', async () => {
    const { stub, service } = svc({ data: ANSWER, error: null });
    await expect(
      service.listKeysetPage({}, { view: 'items', sort: 'created_desc' as never, cursor: null }),
    ).rejects.toMatchObject({ code: 'validation_error' });
    await expect(
      service.listKeysetPage({}, { view: 'items', sort: 'name_asc', cursor: '' }),
    ).rejects.toBeInstanceOf(KeysetCursorRefusedError);
    await expect(
      service.listKeysetPage({}, { view: 'items', sort: 'name_asc', cursor: 'x'.repeat(5000) }),
    ).rejects.toBeInstanceOf(KeysetCursorRefusedError);
    expect(stub.rpcCalls).toHaveLength(0);
  });

  it('an answer that is not the documented shape is an internal error', async () => {
    const { service } = svc({ data: { mode: 'units' }, error: null });
    await expect(
      service.listKeysetPage({}, { view: 'items', sort: 'name_asc', cursor: null }),
    ).rejects.toMatchObject({ code: 'internal_error' });
  });

  it('clamps the page size it sends', async () => {
    const { stub, service } = svc({ data: ANSWER, error: null });
    await service.listKeysetPage({}, { view: 'items', sort: 'name_asc', cursor: null, units: 100000, rows: 0 });
    expect(stub.rpcCalls[0]!.args).toMatchObject({ p_units: 500, p_rows: 1 });
  });
});
