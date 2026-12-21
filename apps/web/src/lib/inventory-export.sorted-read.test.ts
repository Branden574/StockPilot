import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The CSV and the selection follow the list's order wherever a row can still
 * be written exactly once: the order is planned first (ids only, in the list's
 * sort with id as the tie-break), the rows are then read completely by id, and
 * they are written in plan order. A row the plan does not hold is appended; a
 * planned id the read did not return is skipped. Past EXPORT_SORTED_ROW_LIMIT
 * rows the file is streamed in id order.
 */

const { access, grants, adminClient, reportError } = vi.hoisted(() => ({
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
vi.mock('@/server/services/lib/inventory-list-cache', () => ({ invalidateInventoryListAfterWrite: vi.fn() }));
vi.mock('@/server/services/audit', () => ({ audit: vi.fn(async () => undefined), auditMany: vi.fn() }));
vi.mock('@/server/services/integration-events', () => ({ dispatchEvent: vi.fn(async () => undefined) }));
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => access.current),
  assertWarehouseAccess: vi.fn(),
  forcedWarehouseId: vi.fn(async () => 'wh-1'),
  ForbiddenError: class ForbiddenError extends Error {},
}));
vi.mock('@/server/services/user-categories', () => ({
  UserCategoriesService: class {
    async getGrantedCategoryIdsForViewer() {
      return grants.current;
    }
  },
}));
const lookup = vi.hoisted(() => vi.fn(async () => [] as Array<{ id: string; name: string }>));
vi.mock('@/server/services/categories', () => ({ CategoriesService: class { list = lookup; } }));
vi.mock('@/server/services/locations', () => ({ LocationsService: class { list = lookup; } }));
vi.mock('@/server/services/suppliers', () => ({ SuppliersService: class { list = lookup; } }));
vi.mock('@/server/services/warehouses', () => ({ WarehousesService: class { list = lookup; } }));
vi.mock('@/server/services/charters', () => ({ ChartersService: class { list = lookup; } }));
vi.spyOn(console, 'error').mockImplementation(() => {});

import { makeServiceContext, makeSupabaseStub, type MockCall } from '@/test/supabase-mock';

import { EXPORT_SORTED_ROW_LIMIT } from './exports/export-limits';
import { buildInventoryExportSourceRows, openInventoryExportCsvRead } from './inventory-export';

type Row = Record<string, unknown> & { id: string };
const pad = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const num = (n: number, w = 6) => String(n).padStart(w, '0');

/** A made-up row whose every sortable column differs from the id order. */
function item(n: number, over: Record<string, unknown> = {}): Row {
  // multiplicative scrambles so no sort column agrees with the id order
  const s = (k: number) => ((n * k) % 9973) + 1;
  return {
    id: pad(n),
    organization_id: 'org-test',
    deleted_at: null,
    sku: `S-${num(s(7919))}`,
    name: `Item ${num(s(6007))}`,
    status: 'active',
    item_type: 'product',
    is_rental: false,
    awaiting_first_receipt: false,
    category_id: 'cat-1',
    warehouse_id: 'wh-1',
    barcode: null,
    quantity_on_hand: s(4999),
    reorder_point: 0,
    reorder_quantity: 0,
    unit_cost: s(3511),
    retail_price: 2,
    primary_location_id: null,
    supplier_id: null,
    charter_id: null,
    tracking_type: 'none',
    updated_at: `2026-09-${num((s(1237) % 27) + 1, 2)}T00:00:00Z`,
    created_at: `2026-03-${num((s(2741) % 27) + 1, 2)}T00:00:00Z`,
    custom_fields: {},
    ...over,
  };
}

/** A table that answers the way PostgREST does for the chains the export builds. */
function table(getRows: () => Row[], hook?: (call: MockCall) => void) {
  const seen: MockCall[] = [];
  const handler = (call: MockCall) => {
    seen.push(call);
    hook?.(call);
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
        const c = cmp(x[col], y[col]);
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
const cmp = (a: unknown, b: unknown) => {
  const x = typeof a === 'number' ? a : String(a);
  const y = typeof b === 'number' ? b : String(b);
  return x < y ? -1 : x > y ? 1 : 0;
};

async function services(
  rows: () => Row[],
  role: 'admin' | 'viewer' = 'admin',
  hook?: (call: MockCall) => void,
) {
  const { InventoryService } = await import('@/server/services/inventory');
  void InventoryService;
  const t = table(rows, hook);
  const stub = makeSupabaseStub({ 'inventory_items.select': t.handler });
  return { ctx: makeServiceContext(stub.client, { role }) as never, seen: t.seen };
}

/** What the list shows: the database order of the sort, then id. */
const SORT_COLS = {
  updated_desc: ['updated_at', false],
  updated_asc: ['updated_at', true],
  name_asc: ['name', true],
  name_desc: ['name', false],
  sku_asc: ['sku', true],
  sku_desc: ['sku', false],
  qty_desc: ['quantity_on_hand', false],
  qty_asc: ['quantity_on_hand', true],
  cost_desc: ['unit_cost', false],
  cost_asc: ['unit_cost', true],
  created_desc: ['created_at', false],
  created_asc: ['created_at', true],
} as const;
type Sort = keyof typeof SORT_COLS;
function listOrder(rows: Row[], sort: Sort): string[] {
  const [col, asc] = SORT_COLS[sort];
  return [...rows]
    .sort((a, b) => {
      const c = cmp(a[col], b[col]);
      return c !== 0 ? (asc ? c : -c) : cmp(a.id, b.id);
    })
    .map((r) => r.id);
}

async function wholeFile(read: Awaited<ReturnType<typeof openInventoryExportCsvRead>>) {
  const ids: string[] = [];
  let page = read.firstPage;
  for (;;) {
    ids.push(...page.rows.map((r) => r.id));
    if (page.next === null) break;
    page = await read.readPage(page.next);
  }
  return ids;
}

/** Calls `fn` at the first full-column read that follows the plan's id-only reads. */
function afterPlan(fn: () => void) {
  let planned = false;
  return (c: MockCall) => {
    const sel = c.args[c.methods.indexOf('select')]?.[0];
    if (sel === 'id, category_id') planned = true;
    else if (planned) fn();
  };
}

const make = (n: number, from = 1) => Array.from({ length: n }, (_, i) => item(from + i));

beforeEach(() => {
  vi.clearAllMocks();
  access.current = { readableIds: ['wh-1'], writableIds: ['wh-1'], hasAllAccess: true, primaryWarehouseId: 'wh-1' };
  grants.current = null;
});

describe('a CSV of a view of 1,001 to 10,000 rows follows the list order', () => {
  const sorts = Object.keys(SORT_COLS) as Sort[];
  it.each(sorts.flatMap((s) => [1001, 2500].map((n) => [s, n] as const)))(
    'under %s, %i rows: the list order, each row once',
    async (sort, n) => {
      const rows = make(n);
      const { ctx } = await services(() => rows);
      const read = await openInventoryExportCsvRead(ctx, {
        scope: 'filtered',
        itemType: 'all',
        filters: { sort, status: 'active' },
      });
      expect(read.total).toBe(n);
      const ids = await wholeFile(read);
      expect(ids).toEqual(listOrder(rows, sort));
      expect(new Set(ids).size).toBe(n);
    },
  );

  it.each(['name_asc', 'qty_desc', 'updated_desc'] as const)(
    '10,000 rows under %s: the list order, each row once',
    async (sort) => {
      const rows = make(EXPORT_SORTED_ROW_LIMIT);
      const { ctx } = await services(() => rows);
      const read = await openInventoryExportCsvRead(ctx, {
        scope: 'filtered',
        itemType: 'all',
        filters: { sort, status: 'active' },
      });
      const ids = await wholeFile(read);
      expect(ids).toEqual(listOrder(rows, sort));
    },
  );

  it('10,001 rows take the streamed path: id order, no plan read', async () => {
    const rows = make(EXPORT_SORTED_ROW_LIMIT + 1);
    const { ctx, seen } = await services(() => rows);
    const read = await openInventoryExportCsvRead(ctx, {
      scope: 'filtered',
      itemType: 'all',
      filters: { sort: 'name_asc', status: 'active' },
    });
    // only the first page is in hand: the rest is read as the file is written
    expect(read.firstPage.rows).toHaveLength(1000);
    expect(read.firstPage.next).not.toBeNull();
    const idOnly = seen.filter((c) => {
      const sel = c.args[c.methods.indexOf('select')]?.[0];
      return sel === 'id, category_id';
    });
    expect(idOnly).toHaveLength(0);
    expect((await wholeFile(read))[0]).toBe(pad(1));
  });

  it('1,000 rows are unchanged: one read in the list order, no plan', async () => {
    const rows = make(1000);
    const { ctx, seen } = await services(() => rows);
    const read = await openInventoryExportCsvRead(ctx, {
      scope: 'filtered',
      itemType: 'all',
      filters: { sort: 'name_asc', status: 'active' },
    });
    expect(read.firstPage.next).toBeNull();
    expect(read.firstPage.rows.map((r) => r.id)).toEqual(listOrder(rows, 'name_asc'));
    expect(seen).toHaveLength(1);
  });

  it('a row inserted between the plan and the read is appended after the planned rows, once', async () => {
    const rows = make(2500);
    let planDone = false;
    const added = item(9000);
    const { ctx } = await services(() => (planDone ? [...rows, added] : rows), 'admin', afterPlan(() => (planDone = true)));
    const read = await openInventoryExportCsvRead(ctx, {
      scope: 'filtered',
      itemType: 'all',
      filters: { sort: 'sku_asc', status: 'active' },
    });
    const ids = await wholeFile(read);
    expect(ids.slice(0, 2500)).toEqual(listOrder(rows, 'sku_asc'));
    expect(ids[2500]).toBe(added.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('a row archived between the plan and the read is skipped, the others stay in order', async () => {
    const rows = make(2500);
    let planDone = false;
    const gone = rows[10]!.id;
    const { ctx } = await services(
      () => (planDone ? rows.filter((r) => r.id !== gone) : rows),
      'admin',
      afterPlan(() => (planDone = true)),
    );
    const read = await openInventoryExportCsvRead(ctx, {
      scope: 'filtered',
      itemType: 'all',
      filters: { sort: 'qty_asc', status: 'active' },
    });
    const ids = await wholeFile(read);
    expect(ids).toEqual(listOrder(rows, 'qty_asc').filter((id) => id !== gone));
  });

  it('a row that changes its sort value between the plan and the read keeps its planned place, once', async () => {
    const rows = make(2500);
    let planDone = false;
    const { ctx } = await services(
      () => (planDone ? rows.map((r, i) => (i === 5 ? { ...r, name: 'Zzz' } : r)) : rows),
      'admin',
      afterPlan(() => (planDone = true)),
    );
    const read = await openInventoryExportCsvRead(ctx, {
      scope: 'filtered',
      itemType: 'all',
      filters: { sort: 'name_asc', status: 'active' },
    });
    const ids = await wholeFile(read);
    expect(ids).toEqual(listOrder(rows, 'name_asc'));
  });

  it('every page is read with the member client and stays inside the warehouses the member may read', async () => {
    access.current = { readableIds: ['wh-1'], writableIds: [], hasAllAccess: false, primaryWarehouseId: 'wh-1' };
    const rows = [...make(1500), ...make(600, 5001).map((r) => ({ ...r, warehouse_id: 'wh-2' }))];
    const { ctx } = await services(() => rows);
    const read = await openInventoryExportCsvRead(ctx, {
      scope: 'filtered',
      itemType: 'all',
      filters: { sort: 'name_asc', status: 'active' },
    });
    const ids = await wholeFile(read);
    expect(ids).toHaveLength(1500);
    expect(ids).toEqual(listOrder(rows.filter((r) => r.warehouse_id === 'wh-1'), 'name_asc'));
    expect(adminClient).not.toHaveBeenCalled();
  });

  it('a viewer sees only the granted categories on the planned path too', async () => {
    grants.current = new Set(['cat-a']);
    const rows = make(2400).map((r, i) => ({ ...r, category_id: i % 2 === 0 ? 'cat-a' : 'cat-b' }));
    const { ctx } = await services(() => rows, 'viewer');
    const read = await openInventoryExportCsvRead(ctx, {
      scope: 'filtered',
      itemType: 'all',
      filters: { sort: 'sku_desc', status: 'active' },
    });
    const ids = await wholeFile(read);
    expect(ids).toEqual(listOrder(rows.filter((r) => r.category_id === 'cat-a'), 'sku_desc'));
    expect(adminClient).not.toHaveBeenCalled();
  });

  it('no readable warehouse: nothing, and no read', async () => {
    access.current = { readableIds: [], writableIds: [], hasAllAccess: false, primaryWarehouseId: null };
    const { ctx, seen } = await services(() => make(2500));
    const read = await openInventoryExportCsvRead(ctx, { scope: 'filtered', itemType: 'all', filters: { status: 'active' } });
    expect(read.total).toBe(0);
    expect(read.firstPage.rows).toEqual([]);
    expect(seen).toHaveLength(0);
  });
});

describe('a selection follows the list order', () => {
  it('a CSV of 2,500 selected ids: the list order of the sort sent, each row once', async () => {
    const rows = make(4000);
    const picked = rows.filter((_, i) => i % 8 < 5).slice(0, 2500);
    const { ctx } = await services(() => rows);
    const read = await openInventoryExportCsvRead(ctx, {
      scope: 'selected',
      itemType: 'all',
      ids: picked.map((r) => r.id),
      filters: { sort: 'name_desc' },
    });
    const ids = await wholeFile(read);
    expect(ids).toEqual(listOrder(picked, 'name_desc'));
  });

  it('without a sort it is the list default (last updated, newest first)', async () => {
    const rows = make(1500);
    const { ctx } = await services(() => rows);
    const read = await openInventoryExportCsvRead(ctx, {
      scope: 'selected',
      itemType: 'all',
      ids: rows.map((r) => r.id),
    });
    expect(await wholeFile(read)).toEqual(listOrder(rows, 'updated_desc'));
  });

  it('an archived selected row sits in the list order too, none lost', async () => {
    const rows = make(1500);
    const archived = { ...item(7777), status: 'archived' };
    const all = [...rows, archived];
    const { ctx } = await services(() => all);
    const read = await openInventoryExportCsvRead(ctx, {
      scope: 'selected',
      itemType: 'all',
      ids: all.map((r) => r.id),
      filters: { sort: 'sku_asc' },
    });
    expect(await wholeFile(read)).toEqual(listOrder(all, 'sku_asc'));
  });

  it('Excel and PDF of 3,000 selected hold the first 1,000 in the list order, and say 3,000', async () => {
    const rows = make(3000);
    const { ctx } = await services(() => rows);
    const res = await buildInventoryExportSourceRows(ctx, {
      scope: 'selected',
      itemType: 'all',
      ids: rows.map((r) => r.id),
      filters: { sort: 'qty_desc' },
    });
    expect(res.total).toBe(3000);
    expect(res.truncated).toBe(true);
    expect(res.rows.map((r) => r.id)).toEqual(listOrder(rows, 'qty_desc').slice(0, 1000));
  });

  it('a viewer selecting rows outside the grants gets none of them', async () => {
    grants.current = new Set(['cat-a']);
    const rows = make(1200).map((r, i) => ({ ...r, category_id: i < 600 ? 'cat-a' : 'cat-b' }));
    const { ctx } = await services(() => rows, 'viewer');
    const read = await openInventoryExportCsvRead(ctx, {
      scope: 'selected',
      itemType: 'all',
      ids: rows.map((r) => r.id),
      filters: { sort: 'name_asc' },
    });
    const ids = await wholeFile(read);
    expect(ids).toEqual(listOrder(rows.slice(0, 600), 'name_asc'));
    expect(adminClient).not.toHaveBeenCalled();
  });
});
