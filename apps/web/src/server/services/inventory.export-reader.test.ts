import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The export's reads: one page of the caller's view in the list's own order
 * (with the size of the view), then pages in id order for as long as the view
 * has more. The pages are read with the member's own client, a row that
 * exists for the whole walk is read exactly once, and a page is "full" by what
 * the database returned, never by what was left after a viewer's grants.
 */

const { reportError, access, grants, adminClient } = vi.hoisted(() => ({
  reportError: vi.fn(async () => {}),
  access: {
    current: {
      readableIds: ['wh-1'],
      writableIds: ['wh-1'],
      hasAllAccess: true,
      primaryWarehouseId: 'wh-1',
    } as {
      readableIds: string[];
      writableIds: string[];
      hasAllAccess: boolean;
      primaryWarehouseId: string | null;
    },
  },
  grants: { current: null as Set<string> | null },
  adminClient: vi.fn(() => {
    throw new Error('the service role must never read an export page');
  }),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: adminClient }));
vi.mock('./lib/inventory-list-cache', () => ({ invalidateInventoryListAfterWrite: vi.fn() }));
vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined), auditMany: vi.fn() }));
vi.mock('./integration-events', () => ({ dispatchEvent: vi.fn(async () => undefined) }));
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => access.current),
  assertWarehouseAccess: vi.fn(),
  forcedWarehouseId: vi.fn(async () => 'wh-1'),
  ForbiddenError: class ForbiddenError extends Error {},
}));
vi.mock('./user-categories', () => ({
  UserCategoriesService: class {
    async getGrantedCategoryIdsForViewer() {
      return grants.current;
    }
  },
}));
vi.spyOn(console, 'error').mockImplementation(() => {});

import { makeServiceContext, makeSupabaseStub, type MockCall } from '@/test/supabase-mock';

import { InventoryService } from './inventory';

type Row = Record<string, unknown> & { id: string };
const pad = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function item(n: number, over: Record<string, unknown> = {}): Row {
  const id = pad(n);
  return {
    id,
    organization_id: 'org-test',
    deleted_at: null,
    sku: `S-${n}`,
    name: `Item ${n}`,
    status: 'active',
    item_type: 'product',
    is_rental: false,
    awaiting_first_receipt: false,
    category_id: 'cat-1',
    warehouse_id: 'wh-1',
    quantity_on_hand: 1,
    updated_at: `2026-09-01T00:00:${String(n % 60).padStart(2, '0')}Z`,
    created_at: '2026-01-01T00:00:00Z',
    custom_fields: {},
    ...over,
  };
}

/** A table that answers the way PostgREST does for the chains the export builds. */
function table(getRows: () => Row[]) {
  const seen: MockCall[] = [];
  const handler = (call: MockCall) => {
    seen.push(call);
    let out = [...getRows()];
    let from = 0;
    let to = 999;
    let wantCount = false;
    const order: Array<{ col: string; asc: boolean }> = [];
    call.methods.forEach((m, i) => {
      const a = (call.args[i] ?? []) as unknown[];
      if (m === 'select' && (a[1] as { count?: string } | undefined)?.count === 'exact') wantCount = true;
      if (m === 'eq') out = out.filter((r) => r[a[0] as string] === a[1]);
      if (m === 'is') out = out.filter((r) => (r[a[0] as string] ?? null) === a[1]);
      if (m === 'gt') out = out.filter((r) => (r[a[0] as string] as string) > (a[1] as string));
      if (m === 'in') out = out.filter((r) => (a[1] as unknown[]).includes(r[a[0] as string]));
      if (m === 'order') order.push({ col: a[0] as string, asc: (a[1] as { ascending?: boolean } | undefined)?.ascending !== false });
      if (m === 'range') [from, to] = a as [number, number];
    });
    out.sort((x, y) => {
      for (const { col, asc } of order) {
        const c = String(x[col]) < String(y[col]) ? -1 : String(x[col]) > String(y[col]) ? 1 : 0;
        if (c !== 0) return asc ? c : -c;
      }
      return 0;
    });
    const total = out.length;
    return {
      data: out.slice(from, Math.min(to, from + 999) + 1),
      error: null,
      ...(wantCount ? { count: total } : {}),
    };
  };
  return { handler, seen };
}

function svc(rows: () => Row[], role: 'admin' | 'viewer' = 'admin') {
  const t = table(rows);
  const stub = makeSupabaseStub({ 'inventory_items.select': t.handler });
  const service = new InventoryService(makeServiceContext(stub.client, { role }) as never);
  return { service, stub, seen: t.seen };
}

const FILTERS = { itemType: 'all' as const, status: 'active' as const };

async function walk(reader: Awaited<ReturnType<InventoryService['exportReader']>>, between?: (page: number) => void) {
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let page = 1; ; page++) {
    const p = await reader.pageById(cursor);
    ids.push(...p.items.map((r) => r.id));
    if (p.next === null) break;
    cursor = p.next;
    between?.(page);
  }
  return ids;
}

beforeEach(() => {
  vi.clearAllMocks();
  grants.current = null;
  access.current = { readableIds: ['wh-1'], writableIds: ['wh-1'], hasAllAccess: true, primaryWarehouseId: 'wh-1' };
});

describe('exportReader: pages in id order', () => {
  it('reads a view of 2,500 exactly once each', async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => item(i + 1));
    const { service } = svc(() => rows);
    const reader = await service.exportReader(FILTERS);
    const ids = await walk(reader);
    expect(ids).toHaveLength(2500);
    expect(new Set(ids).size).toBe(2500);
    expect([...ids].sort()).toEqual(ids);
  });

  it('a row edited between pages (updated_at and name change) is still read exactly once', async () => {
    let rows = Array.from({ length: 2500 }, (_, i) => item(i + 1));
    const { service } = svc(() => rows);
    const reader = await service.exportReader({ ...FILTERS, sort: 'updated_desc' });
    const ids = await walk(reader, () => {
      // Edit one row already read and one not yet read: both move in the
      // list's own order (updated_at) and one is renamed.
      rows = rows.map((r) =>
        r.id === pad(5) || r.id === pad(2000)
          ? { ...r, updated_at: '2026-12-31T23:59:59Z', name: `Renamed ${String(r.id)}` }
          : r,
      );
    });
    expect(ids).toHaveLength(2500);
    expect(new Set(ids).size).toBe(2500);
  });

  it('a row added between pages is read only if it sorts after where the walk is; nothing twice, nothing lost', async () => {
    let rows = Array.from({ length: 2500 }, (_, i) => item(i + 1));
    const { service } = svc(() => rows);
    const reader = await service.exportReader(FILTERS);
    const ids = await walk(reader, (page) => {
      if (page === 1) rows = [...rows, item(9000), { ...item(0), id: '00000000-0000-4000-8000-000000000000' }];
    });
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain(pad(9000)); // after the cursor: read
    expect(ids).not.toContain('00000000-0000-4000-8000-000000000000'); // before the cursor: not in this file
    for (let i = 1; i <= 2500; i++) expect(ids).toContain(pad(i));
  });

  it('a page is full when the database returned a full page: next is set at 1000, not at 999', async () => {
    for (const [n, hasNext] of [[999, false], [1000, true], [1001, true]] as const) {
      const rows = Array.from({ length: n }, (_, i) => item(i + 1));
      const { service } = svc(() => rows);
      const reader = await service.exportReader(FILTERS);
      const p = await reader.pageById(null);
      expect(p.items).toHaveLength(Math.min(n, 1000));
      expect(p.next !== null).toBe(hasNext);
      if (n === 1000) expect((await reader.pageById(p.next)).next).toBeNull();
    }
  });

  it('continues by the database page length, not by the rows a viewer may see', async () => {
    grants.current = new Set(['cat-1']);
    // 1,500 rows; every third is in a category the viewer has no grant for.
    const rows = Array.from({ length: 1500 }, (_, i) => item(i + 1, { category_id: i % 3 === 0 ? 'cat-x' : 'cat-1' }));
    // 150 grants do not fit the URL, so the grants are applied to the rows read.
    grants.current = new Set(['cat-1', ...Array.from({ length: 149 }, (_, i) => `g-${i}-${'x'.repeat(40)}`)]);
    const { service } = svc(() => rows, 'viewer');
    const reader = await service.exportReader(FILTERS);
    const first = await reader.pageById(null);
    expect(first.items.length).toBeLessThan(1000);
    expect(first.next).not.toBeNull();
    const second = await reader.pageById(first.next);
    expect(first.items.length + second.items.length).toBe(1000);
    expect(second.next).toBeNull();
  });

  it('orders and cursors by id alone, never by an editable column', async () => {
    const rows = Array.from({ length: 1500 }, (_, i) => item(i + 1));
    const { service, seen } = svc(() => rows);
    const reader = await service.exportReader({ ...FILTERS, sort: 'name_asc' });
    const p = await reader.pageById(null);
    await reader.pageById(p.next);
    for (const call of seen) {
      const orders = call.methods.flatMap((m, i) => (m === 'order' ? [call.args[i]![0]] : []));
      expect(orders).toEqual(['id']);
    }
    const second = seen[1]!;
    const gt = second.methods.indexOf('gt');
    expect(second.args[gt]).toEqual(['id', p.next]);
    expect(second.args[second.methods.indexOf('range')]).toEqual([0, 999]);
  });

  it('every read goes through the member client; the service role is never asked', async () => {
    const rows = Array.from({ length: 1200 }, (_, i) => item(i + 1));
    const { service, stub } = svc(() => rows);
    const reader = await service.exportReader(FILTERS);
    await reader.firstInSortOrder();
    await walk(reader);
    expect(adminClient).not.toHaveBeenCalled();
    expect(stub.fromCalls.length).toBeGreaterThanOrEqual(3);
    expect(new Set(stub.fromCalls)).toEqual(new Set(['inventory_items']));
  });

  it('no access to any warehouse reads nothing', async () => {
    access.current = { readableIds: [], writableIds: [], hasAllAccess: false, primaryWarehouseId: null };
    const { service, stub } = svc(() => [item(1)]);
    const reader = await service.exportReader(FILTERS);
    expect(await reader.pageById(null)).toEqual({ items: [], next: null });
    expect(await reader.firstInSortOrder()).toEqual({ items: [], total: 0 });
    expect(stub.fromCalls).toEqual([]);
  });
});

describe('exportReader: the first read, in the list order', () => {
  it('returns up to 1,000 rows in the chosen order with the size of the whole view', async () => {
    const rows = Array.from({ length: 1400 }, (_, i) => item(i + 1));
    const { service, seen } = svc(() => rows);
    const reader = await service.exportReader({ ...FILTERS, sort: 'updated_desc' });
    const first = await reader.firstInSortOrder();
    expect(first.total).toBe(1400);
    expect(first.items).toHaveLength(1000);
    const stamps = first.items.map((r) => r.updated_at as string);
    expect([...stamps].sort().reverse()).toEqual(stamps);
    const call = seen[0]!;
    expect(call.methods.flatMap((m, i) => (m === 'order' ? [call.args[i]![0]] : []))).toEqual(['updated_at', 'id']);
  });
});

describe('listByIdsForExport: a selection is read in full', () => {
  function pickStub(n: number) {
    const stub = makeSupabaseStub({
      'inventory_items.select': (call) => {
        const list = ((call.args[call.methods.indexOf('in')] ?? [])[1] ?? []) as string[];
        return { data: list.map((id) => ({ ...item(Number(id.slice(-12))), id })), error: null };
      },
    });
    void n;
    return new InventoryService(makeServiceContext(stub.client) as never);
  }
  it('3,000 ids come back as 3,000 rows', async () => {
    const ids = Array.from({ length: 3000 }, (_, i) => pad(i + 1));
    const out = await pickStub(3000).listByIdsForExport(ids, { itemType: 'all' });
    expect(out.items).toHaveLength(3000);
    expect(out.total).toBe(3000);
  });
  it('a stated limit still cuts the rows and counts all of them', async () => {
    const ids = Array.from({ length: 1200 }, (_, i) => pad(i + 1));
    const out = await pickStub(1200).listByIdsForExport(ids, { itemType: 'all', limit: 1000 });
    expect(out.items).toHaveLength(1000);
    expect(out.total).toBe(1200);
  });
});
