import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The public-link item actions change only items the signed-in member can
 * themselves read. The member's own client reads the item(s) first (row rules
 * decide what comes back); the service client writes only ids that came back.
 * A single item that does not come back is the plain not-found answer; a bulk
 * call that is missing any id is refused whole, as it already was for an id
 * that does not exist; a category is changed only when the member can read it
 * and every item in it.
 */

const { adminRef, memberRef, audit } = vi.hoisted(() => ({
  adminRef: { current: null as unknown },
  memberRef: { current: null as unknown },
  audit: vi.fn(async () => undefined),
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock('@/server/services/lib/public-catalog-memory', () => ({ forgetOrgPublicCatalogs: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminRef.current }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/server/services/audit', () => ({ audit }));
vi.mock('@/server/services/lib/inventory-list-cache', () => ({
  invalidateInventoryListAfterWrite: vi.fn(),
}));
vi.mock('@/server/services/context', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/services/context')>();
  return {
    ...actual,
    withContext: vi.fn(async () => ({
      organizationId: 'org-1',
      userId: 'user-1',
      role: 'staff',
      supabase: memberRef.current,
    })),
    assertPermission: vi.fn(),
  };
});

import { callArgs, inFilters, makeSupabaseStub, servedLikePostgrest, type MockCall } from '@/test/supabase-mock';

import {
  bulkSetItemPublicVisibilityAction,
  setCategoryPublicVisibilityAction,
  setItemPublicDisplayAction,
  setItemPublicVisibilityAction,
} from './item-visibility';

const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const reachable = uuid(1);
const outOfReach = uuid(2);
const category = uuid(50);

const itemRow = (id: string) => ({
  id,
  organization_id: 'org-1',
  deleted_at: null,
  public_visibility: 'internal_only',
  public_display_name: null,
  public_description: null,
});

/** A count-only read (`select('id', { count: 'exact', head: true })`) answers the row count. */
const countOr = (rows: Array<Record<string, unknown>>) => {
  const rowsFn = servedLikePostgrest(rows);
  return (call: MockCall) => {
    const opts = callArgs(call, 'select')?.[1] as { head?: boolean } | undefined;
    return opts?.head ? { data: null, error: null, count: rows.length } : rowsFn(call);
  };
};

/** Admin client sees every item; the member's own client only `memberSees`. */
function stubs(memberSees: string[], opts: { categoryReadable?: boolean } = {}) {
  const all = [reachable, outOfReach];
  const written: string[][] = [];
  const idsIn = (call: MockCall) => (inFilters(call).find(([c]) => c === 'id')?.[1] ?? []) as string[];
  const admin = makeSupabaseStub({
    'inventory_items.select': countOr(all.map(itemRow)),
    'inventory_items.update': (call) => {
      const ids = idsIn(call);
      const eqId = call.methods.findIndex((m, i) => m === 'eq' && call.args[i]?.[0] === 'id');
      const one = eqId === -1 ? [] : [call.args[eqId]![1] as string];
      const list = ids.length > 0 ? ids : one;
      written.push(list);
      return { data: list.map((id) => ({ id })), error: null };
    },
    'categories.select': { data: { id: category, name: 'Cables', public_visibility: 'public' }, error: null },
    'categories.update': { data: { id: category }, error: null },
  });
  const member = makeSupabaseStub({
    'inventory_items.select': countOr(memberSees.map(itemRow)),
    'categories.select': opts.categoryReadable === false
      ? { data: null, error: null }
      : { data: { id: category, name: 'Cables', public_visibility: 'public' }, error: null },
  });
  adminRef.current = admin.client;
  memberRef.current = member.client;
  return { admin, member, written };
}

beforeEach(() => vi.clearAllMocks());

describe('a public-link item change follows the items the member can read', () => {
  it('one item visibility: an item the member cannot read answers not found and writes nothing', async () => {
    const { written } = stubs([reachable]);
    const r = await setItemPublicVisibilityAction({ itemId: outOfReach, visibility: 'public' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe('not_found');
      expect(r.error.message).toBe('Item not found');
    }
    expect(written).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it('one item visibility: an item the member can read is changed with the service client', async () => {
    const { written } = stubs([reachable]);
    const r = await setItemPublicVisibilityAction({ itemId: reachable, visibility: 'public' });
    expect(r).toEqual({ ok: true, data: { itemId: reachable, visibility: 'public' } });
    expect(written).toEqual([[reachable]]);
  });

  it('public display text: an item the member cannot read answers not found and writes nothing', async () => {
    const { written } = stubs([reachable]);
    const r = await setItemPublicDisplayAction({
      itemId: outOfReach,
      publicDisplayName: 'Cable',
      publicDescription: null,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe('not_found');
      expect(r.error.message).toBe('Item not found');
    }
    expect(written).toEqual([]);
  });

  it('bulk: one id the member cannot read refuses the whole call and writes nothing', async () => {
    const { written } = stubs([reachable]);
    const r = await bulkSetItemPublicVisibilityAction({
      itemIds: [reachable, outOfReach],
      visibility: 'hidden',
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe('not_found');
      expect(r.error.message).toBe('One or more items were not found.');
    }
    expect(written).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it('bulk: every id readable by the member is written, and only those', async () => {
    const { written } = stubs([reachable, outOfReach]);
    const r = await bulkSetItemPublicVisibilityAction({
      itemIds: [reachable, outOfReach],
      visibility: 'hidden',
    });
    expect(r).toEqual({ ok: true, data: { updated: 2, visibility: 'hidden' } });
    expect(written.flat().sort()).toEqual([reachable, outOfReach].sort());
  });

  it('category: a category the member cannot read answers not found and writes nothing', async () => {
    const { admin } = stubs([reachable, outOfReach], { categoryReadable: false });
    const r = await setCategoryPublicVisibilityAction({ categoryId: category, visibility: 'internal_only' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe('not_found');
      expect(r.error.message).toBe('Category not found');
    }
    expect(admin.chainsAll.get('categories.update') ?? []).toEqual([]);
  });

  it('category: refused when the member cannot read every item in it, since the change reaches them all', async () => {
    const { admin } = stubs([reachable]);
    const r = await setCategoryPublicVisibilityAction({ categoryId: category, visibility: 'internal_only' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('not_found');
    expect(admin.chainsAll.get('categories.update') ?? []).toEqual([]);
  });

  it('category: changed when the member can read the category and every item in it', async () => {
    const { admin } = stubs([reachable, outOfReach]);
    const r = await setCategoryPublicVisibilityAction({ categoryId: category, visibility: 'internal_only' });
    expect(r).toEqual({ ok: true, data: { categoryId: category, visibility: 'internal_only' } });
    expect(admin.chainsAll.get('categories.update')).toHaveLength(1);
  });
});
