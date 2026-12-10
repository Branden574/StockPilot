import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { holdMembership, type BundleMembership } from '@/lib/auth/request-context-bundle';
import { makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

const { createAdminClientMock, createClientMock, ceiling, reportError } = vi.hoisted(() => ({
  createAdminClientMock: vi.fn(),
  createClientMock: vi.fn(),
  // The shared LOOKUP_ROW_CEILING, lowered by the delivery sites ceiling test.
  ceiling: { value: 10_000 },
  reportError: vi.fn(async (..._args: unknown[]) => {}),
}));

vi.mock('@/lib/error-reporter', () => ({ reportError }));
// A getter, so a test can lower the ceiling: the loader reads the binding on
// every call.
vi.mock('@/server/services/lib/lookup-ceiling', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/lib/lookup-ceiling')>()),
  get LOOKUP_ROW_CEILING() {
    return ceiling.value;
  },
}));

vi.mock('next/cache', () => ({
  revalidateTag: vi.fn(),
  unstable_cache: vi.fn((fn: unknown) => fn),
}));

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: createAdminClientMock,
}));

// The caller's OWN cookie client: the catalog scope is read through it, so the
// policy helpers see the caller's auth.uid().
vi.mock('@/lib/supabase/server', () => ({
  createClient: createClientMock,
}));

import { unstable_cache } from 'next/cache';

import { catalogEntryTags } from '@/test/orders-catalog-tags';

import {
  CATALOG_ENTRY_WARN_CHARS,
  CATALOG_ROW_CEILING,
  FULL_CATALOG_SCOPE_KEY,
  loadCatalogBundle,
  loadCatalogItems,
  loadCatalogThumbMapCached,
  loadChartersForWarehouse,
  resolveCatalogScopeKey,
  type CatalogViewer,
} from './orders-new-catalog';

const ORG = '00000000-0000-4000-8000-00000000000a';
const WH = '00000000-0000-4000-8000-0000000000b1';
const WH2 = '00000000-0000-4000-8000-0000000000b2';
const CHARTER_A = '00000000-0000-4000-8000-0000000000c1';
const CHARTER_B = '00000000-0000-4000-8000-0000000000c2';
const CAT_X = '00000000-0000-4000-8000-0000000000d1';
const CAT_Y = '00000000-0000-4000-8000-0000000000d2';

/**
 * The membership a request context carries (holdMembership), with the
 * organization's hide mark (0413). `null` is "this organization never hid an
 * item from ordering", the production common case: the freshness overlay is
 * skipped and the loader makes exactly the reads it made before 0413. The
 * overlay's own cases pass a mark, or no membership at all (unknown).
 */
function heldWith(
  organizationId: string,
  role: CatalogViewer['role'],
  lastHideAt: string | null | undefined,
): BundleMembership {
  return {
    organization_id: organizationId,
    role,
    organization: {
      id: organizationId,
      name: 'Example Org',
      logo_url: null,
      terminology: null,
      mfa_policy: 'optional',
      timezone: null,
      nav_overrides: null,
      dashboard_layout: null,
      order_status_config: null,
      all_modules_comp: false,
      ...(lastHideAt === undefined ? {} : { order_catalog_last_hide_at: lastHideAt }),
    },
    role_overrides: [],
    user_overrides: [],
    enabled_modules: [],
  };
}

const viewerWith = (
  role: CatalogViewer['role'],
  lastHideAt: string | null | undefined,
  organizationId = ORG,
): CatalogViewer =>
  holdMembership(
    { organizationId, userId: 'user-1', role },
    heldWith(organizationId, role, lastHideAt),
  );

const viewer = (role: CatalogViewer['role']): CatalogViewer => viewerWith(role, null);

// Expected-items visibility (mig 0277): the storefront/new-order catalog
// loader must exclude items awaiting their first receipt AT THE QUERY —
// a phantom auto-created from an inbound PO is not orderable until stock
// arrives. (Server-side order-line validation is the second gate; this
// keeps them out of the picker in the first place.)
describe('loadCatalogItems — expected-items exclusion (mig 0277)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('applies eq(awaiting_first_receipt, false) alongside the existing active/non-rental predicates', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': {
        data: [
          {
            id: 'i-1',
            name: 'Dell XPS',
            sku: 'SKU-1',
            quantity_on_hand: 0,
            warehouse_id: 'wh-1',
            item_type: 'product',
            bin_location: null,
            category_id: null,
            charter_id: null,
            retail_price: 900,
            unit_cost: 700,
            reorder_point: 2,
            rack_number: null,
            rack_row: null,
            book_rack_number: null,
            book_rack_row: null,
          },
        ],
        error: null,
      },
      'stock_reservations.select': { data: [], error: null },
    });
    createAdminClientMock.mockReturnValue(stub.client);

    // An admin's scope is the full one by role: no scope read at all.
    const items = await loadCatalogItems(viewerWith('admin', null, 'org-1'), 'wh-1');

    // The unflagged (established, even zero-stock) item still lists.
    expect(items.map((i) => i.id)).toEqual(['i-1']);

    // The items query carries the mig-0277 exclusion, next to the
    // existing predicates — asserted on the recorded builder chain.
    const chains = stub.chainsAll.get('inventory_items.select') ?? [];
    const argsAll = stub.chainArgsAll.get('inventory_items.select') ?? [];
    expect(chains.length).toBe(1);
    const eqCalls = chains[0]!
      .map((m, idx) => ({ m, args: argsAll[0]![idx] }))
      .filter((c) => c.m === 'eq')
      .map((c) => c.args);
    expect(eqCalls).toContainEqual(['awaiting_first_receipt', false]);
    // Ordering visibility (0413): an item hidden from new ordering is offered
    // to nobody, at the query.
    expect(eqCalls).toContainEqual(['order_catalog_visible', true]);
    expect(eqCalls).toContainEqual(['status', 'active']);
    expect(eqCalls).toContainEqual(['is_rental', false]);
    expect(eqCalls).toContainEqual(['organization_id', 'org-1']);
    expect(eqCalls).toContainEqual(['warehouse_id', 'wh-1']);
  });
});

/* ---- the catalog never holds a row RLS would hide from the caller ---- */

interface Row {
  id: string;
  organization_id: string;
  warehouse_id: string;
  charter_id: string | null;
  category_id: string | null;
  /** Ordering visibility (0413); omitted = shown, never changed. */
  order_catalog_visible?: boolean;
  order_catalog_visibility_changed_at?: string | null;
}

function item(id: string, warehouse: string, charter: string | null, category: string | null): Row {
  return {
    id,
    organization_id: ORG,
    warehouse_id: warehouse,
    charter_id: charter,
    category_id: category,
  };
}

// One warehouse holding generic stock and two charters' stock, across two
// categories and "no category". WH2 is another warehouse of the same org.
const ROWS: Row[] = [
  item('g-x', WH, null, CAT_X),
  item('g-y', WH, null, CAT_Y),
  item('g-none', WH, null, null),
  item('a-x', WH, CHARTER_A, CAT_X),
  item('a-y', WH, CHARTER_A, CAT_Y),
  item('b-x', WH, CHARTER_B, CAT_X),
  item('b-y', WH, CHARTER_B, CAT_Y),
  item('b-none', WH, CHARTER_B, null),
  item('w2-a-x', WH2, CHARTER_A, CAT_X),
];
const ALL_AT_WH = ['a-x', 'a-y', 'b-none', 'b-x', 'b-y', 'g-none', 'g-x', 'g-y'];

/**
 * An admin client whose inventory_items reads are EVALUATED against ROWS with
 * the filters the loader actually applied (eq, is null, in, or-groups), so a
 * test sees the rows the query would return, not a canned answer.
 */
function makeFilteringAdmin(rows: Array<Row & { name?: string }>) {
  const itemQueries: Array<Array<[string, unknown[]]>> = [];
  const matchTerm = (row: Record<string, unknown>, term: string): boolean => {
    const [col, op, ...rest] = term.split('.');
    const value = rest.join('.');
    if (op === 'is' && value === 'null') return row[col!] === null;
    if (op === 'eq') return String(row[col!]) === value;
    if (op === 'in')
      return value
        .slice(1, -1)
        .split(',')
        .includes(row[col!] as string);
    throw new Error(`fake: unsupported or-term ${term}`);
  };
  const splitTop = (expr: string) => {
    const out: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of expr) {
      if (ch === '(') depth += 1;
      if (ch === ')') depth -= 1;
      if (ch === ',' && depth === 0) {
        out.push(cur);
        cur = '';
      } else cur += ch;
    }
    out.push(cur);
    return out;
  };
  const evaluate = (calls: Array<[string, unknown[]]>) => {
    let out = rows.map((r) => ({
      ...r,
      name: r.name ?? r.id,
      sku: r.id.toUpperCase(),
      quantity_on_hand: 5,
      item_type: 'product',
      bin_location: null,
      retail_price: 1,
      unit_cost: 1,
      reorder_point: 0,
      rack_number: null,
      rack_row: null,
      book_rack_number: null,
      book_rack_row: null,
      status: 'active',
      is_rental: false,
      awaiting_first_receipt: false,
      deleted_at: null,
      is_bundle: null,
      order_catalog_visible: r.order_catalog_visible ?? true,
      order_catalog_visibility_changed_at: r.order_catalog_visibility_changed_at ?? null,
    })) as Array<Record<string, unknown>>;
    let limit = Infinity;
    let range: [number, number] | null = null;
    const orderBy: string[] = [];
    for (const [m, args] of calls) {
      if (m === 'eq') out = out.filter((r) => r[args[0] as string] === args[1]);
      else if (m === 'is') out = out.filter((r) => r[args[0] as string] === args[1]);
      else if (m === 'gte')
        // ISO timestamps compare as strings when both carry the same format.
        out = out.filter((r) => {
          const v = r[args[0] as string];
          return v !== null && v !== undefined && String(v) >= String(args[1]);
        });
      else if (m === 'in')
        out = out.filter((r) => (args[1] as unknown[]).includes(r[args[0] as string]));
      else if (m === 'or')
        out = out.filter((r) => splitTop(args[0] as string).some((t) => matchTerm(r, t)));
      else if (m === 'limit') limit = args[0] as number;
      else if (m === 'range') range = [args[0] as number, args[1] as number];
      else if (m === 'order') orderBy.push(args[0] as string);
      else if (m !== 'select') throw new Error(`fake: unsupported ${m}`);
    }
    // ORDER BY the recorded columns (all ascending here), then RANGE or
    // LIMIT, then PostgREST's max_rows: no response carries more than 1000
    // rows (supabase/config.toml), whatever was asked for.
    out.sort((a, b) => {
      for (const col of orderBy) {
        const x = String(a[col]);
        const y = String(b[col]);
        if (x !== y) return x < y ? -1 : 1;
      }
      return 0;
    });
    const windowed = range ? out.slice(range[0], range[1] + 1) : out.slice(0, limit);
    return windowed.slice(0, 1000);
  };
  const client = {
    from: vi.fn((table: string) => {
      const calls: Array<[string, unknown[]]> = [];
      if (table === 'inventory_items') itemQueries.push(calls);
      const builder: object = new Proxy(
        {},
        {
          get(_t, prop: string) {
            if (prop === 'then') {
              return (resolve: (v: unknown) => void) =>
                resolve({ data: table === 'inventory_items' ? evaluate(calls) : [], error: null });
            }
            return (...args: unknown[]) => {
              calls.push([prop, args]);
              return builder;
            };
          },
        },
      );
      return builder;
    }),
  };
  return { client, itemQueries };
}

type RpcAnswer = { data: unknown; error: { message: string } | null };

/**
 * The caller's cookie client. Each policy helper answers with the sets the SQL
 * helper would return FOR THIS CALLER (see 0229 / 0310), as PostgREST shapes
 * them: `setof uuid` as a bare string array, `returns table` as objects.
 */
function makeCallerClient(answers: {
  full?: string[];
  assigned?: string[];
  pairs?: Array<{ warehouse_id: string; charter_id: string }>;
  unrestricted?: string[];
  allowed?: Array<{ organization_id: string; category_id: string }>;
  override?: Record<string, RpcAnswer>;
}) {
  const byName: Record<string, RpcAnswer> = {
    rls_inv_read_full_warehouse_ids: { data: answers.full ?? [], error: null },
    rls_inv_read_assigned_warehouse_ids: { data: answers.assigned ?? [], error: null },
    rls_inv_read_warehouse_charter_ids: { data: answers.pairs ?? [], error: null },
    rls_cat_unrestricted_org_ids: { data: answers.unrestricted ?? [], error: null },
    rls_cat_allowed_category_ids: { data: answers.allowed ?? [], error: null },
    ...answers.override,
  };
  // Chainable, as supabase-js's rpc is: the two table-returning helpers are
  // read page by page, filtered and ordered (B90), so `.eq`, `.order` and
  // `.range` are applied to a list of rows the way PostgREST would. An error
  // or a non-list answer passes through unchanged.
  const rpc = vi.fn((name: string) => {
    const answer = byName[name];
    if (!answer) return Promise.reject(new Error(`unexpected rpc ${name}`));
    return rpcChain(answer);
  });
  return { rpc };
}

function rpcChain(answer: RpcAnswer) {
  const filters: Array<[string, unknown]> = [];
  const orders: string[] = [];
  let window: [number, number] | null = null;
  const resolved = (): RpcAnswer => {
    if (answer.error || !Array.isArray(answer.data)) return answer;
    let rows = answer.data as unknown[];
    for (const [col, value] of filters) {
      rows = rows.filter((r) => (r as Record<string, unknown> | null)?.[col] === value);
    }
    for (const col of [...orders].reverse()) {
      rows = [...rows].sort((a, b) => {
        const x = String((a as Record<string, unknown>)[col]);
        const y = String((b as Record<string, unknown>)[col]);
        return x < y ? -1 : x > y ? 1 : 0;
      });
    }
    if (window) rows = rows.slice(window[0], Math.min(window[1], window[0] + 999) + 1);
    return { ...answer, data: rows };
  };
  const chain = {
    eq(col: string, value: unknown) {
      filters.push([col, value]);
      return chain;
    },
    order(col: string) {
      orders.push(col);
      return chain;
    },
    range(from: number, to: number) {
      window = [from, to];
      return chain;
    },
    then<T>(onOk: (v: RpcAnswer) => T, onErr?: (e: unknown) => T) {
      return Promise.resolve(resolved()).then(onOk, onErr);
    },
  };
  return chain;
}

async function catalogIds(
  role: CatalogViewer['role'],
  caller: ReturnType<typeof makeCallerClient>,
) {
  const admin = makeFilteringAdmin(ROWS);
  createAdminClientMock.mockReturnValue(admin.client);
  createClientMock.mockResolvedValue(caller);
  const items = await loadCatalogItems(viewer(role), WH);
  return { ids: items.map((i) => i.id).sort(), admin };
}

describe("loadCatalogItems — the catalog is the caller's RLS view of the warehouse", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('a viewer assigned to charter A sees generic stock and charter A, never charter B', async () => {
    const { ids } = await catalogIds(
      'viewer',
      makeCallerClient({
        assigned: [WH],
        pairs: [{ warehouse_id: WH, charter_id: CHARTER_A }],
        unrestricted: [ORG],
      }),
    );
    expect(ids).toEqual(['a-x', 'a-y', 'g-none', 'g-x', 'g-y']);
  });

  it('a staff member assigned to charter B sees generic stock and charter B, never charter A', async () => {
    const { ids } = await catalogIds(
      'staff',
      makeCallerClient({
        assigned: [WH],
        pairs: [{ warehouse_id: WH, charter_id: CHARTER_B }],
        unrestricted: [ORG],
      }),
    );
    expect(ids).toEqual(['b-none', 'b-x', 'b-y', 'g-none', 'g-x', 'g-y']);
  });

  it('a charter assignment at ANOTHER warehouse opens nothing here', async () => {
    const { ids, admin } = await catalogIds(
      'viewer',
      makeCallerClient({
        assigned: [WH2],
        pairs: [{ warehouse_id: WH2, charter_id: CHARTER_A }],
        unrestricted: [ORG],
      }),
    );
    expect(ids).toEqual([]);
    expect(admin.itemQueries).toHaveLength(0);
  });

  it('a category-restricted viewer sees only granted categories, never another or none', async () => {
    const { ids } = await catalogIds(
      'viewer',
      makeCallerClient({
        full: [WH],
        assigned: [WH],
        allowed: [{ organization_id: ORG, category_id: CAT_X }],
      }),
    );
    expect(ids).toEqual(['a-x', 'b-x', 'g-x']);
  });

  it('charter and category restrictions apply together', async () => {
    const { ids } = await catalogIds(
      'viewer',
      makeCallerClient({
        assigned: [WH],
        pairs: [{ warehouse_id: WH, charter_id: CHARTER_A }],
        allowed: [
          { organization_id: ORG, category_id: CAT_Y },
          // A grant in another organization says nothing about this one.
          { organization_id: '00000000-0000-4000-8000-0000000000ff', category_id: CAT_X },
        ],
      }),
    );
    expect(ids).toEqual(['a-y', 'g-y']);
  });

  it('a FULL view of ANOTHER warehouse widens nothing here', async () => {
    // Full access is per warehouse: full at WH2 says nothing about WH, where
    // this staff member holds charter A only.
    const { ids } = await catalogIds(
      'staff',
      makeCallerClient({
        full: [WH2],
        assigned: [WH, WH2],
        pairs: [{ warehouse_id: WH, charter_id: CHARTER_A }],
        unrestricted: [ORG],
      }),
    );
    expect(ids).toEqual(['a-x', 'a-y', 'g-none', 'g-x', 'g-y']);
  });

  it('being category-unrestricted in ANOTHER organization lifts no grant here', async () => {
    const { ids } = await catalogIds(
      'viewer',
      makeCallerClient({
        full: [WH],
        assigned: [WH],
        unrestricted: ['00000000-0000-4000-8000-0000000000ff'],
        allowed: [{ organization_id: ORG, category_id: CAT_X }],
      }),
    );
    expect(ids).toEqual(['a-x', 'b-x', 'g-x']);
  });

  it('a staff member whose view of the warehouse is full gets the shared ALL variant', async () => {
    const caller = makeCallerClient({ full: [WH], assigned: [WH], unrestricted: [ORG] });
    createClientMock.mockResolvedValue(caller);
    await expect(resolveCatalogScopeKey(viewer('staff'), WH)).resolves.toBe(FULL_CATALOG_SCOPE_KEY);

    const { ids } = await catalogIds('staff', caller);
    expect(ids).toEqual(ALL_AT_WH);
  });

  it.each(['owner', 'admin', 'manager'] as const)(
    '%s: the full catalog, with no scope read (no added round trip)',
    async (role) => {
      const { ids } = await catalogIds(role, makeCallerClient({}));
      expect(ids).toEqual(ALL_AT_WH);
      expect(createClientMock).not.toHaveBeenCalled();
      await expect(resolveCatalogScopeKey(viewer(role), WH)).resolves.toBe(FULL_CATALOG_SCOPE_KEY);
    },
  );
});

// Phone ordering PO-3: a phone's Bearer request has no cookie session, so the
// cookie client is anonymous there and every helper would answer for nobody: a
// staff member or viewer got an EMPTY catalog, with no error. The route passes
// the caller's own client; the scope is then exactly the cookie path's.
describe("loadCatalogItems — the caller's own client (a Bearer request)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createClientMock.mockRejectedValue(new Error('cookie client used on a Bearer request'));
  });

  it('a category-restricted viewer: the helpers go to the passed client, the cookie client is never made', async () => {
    const own = makeCallerClient({
      assigned: [WH],
      pairs: [{ warehouse_id: WH, charter_id: CHARTER_A }],
      allowed: [{ organization_id: ORG, category_id: CAT_Y }],
    });
    const admin = makeFilteringAdmin(ROWS);
    createAdminClientMock.mockReturnValue(admin.client);
    const items = await loadCatalogItems(viewer('viewer'), WH, own as never);
    expect(items.map((i) => i.id).sort()).toEqual(['a-y', 'g-y']);
    expect(own.rpc.mock.calls.map(([name]) => name).sort()).toEqual([
      'rls_cat_allowed_category_ids',
      'rls_cat_unrestricted_org_ids',
      'rls_inv_read_assigned_warehouse_ids',
      'rls_inv_read_full_warehouse_ids',
      'rls_inv_read_warehouse_charter_ids',
    ]);
    expect(createClientMock).not.toHaveBeenCalled();
  });

  it('the passed client gives the same key as the cookie client with the same answers', async () => {
    const answers = {
      assigned: [WH],
      pairs: [{ warehouse_id: WH, charter_id: CHARTER_B }],
      allowed: [
        { organization_id: ORG, category_id: CAT_X },
        { organization_id: ORG, category_id: CAT_Y },
      ],
    };
    const viaClient = await resolveCatalogScopeKey(viewer('staff'), WH, makeCallerClient(answers) as never);
    createClientMock.mockResolvedValue(makeCallerClient(answers));
    const viaCookie = await resolveCatalogScopeKey(viewer('staff'), WH);
    expect(viaClient).toBe(viaCookie);
    expect(viaClient).not.toBe(FULL_CATALOG_SCOPE_KEY);
  });

  it('a failed helper on the passed client still denies (throws)', async () => {
    const own = makeCallerClient({
      assigned: [WH],
      override: { rls_cat_allowed_category_ids: { data: null, error: { message: 'boom' } } },
    });
    await expect(resolveCatalogScopeKey(viewer('viewer'), WH, own as never)).rejects.toThrow(
      /rls_cat_allowed_category_ids failed/,
    );
  });

  it.each(['owner', 'admin', 'manager'] as const)(
    '%s: ALL with no read on the passed client either',
    async (role) => {
      const own = makeCallerClient({});
      await expect(resolveCatalogScopeKey(viewer(role), WH, own as never)).resolves.toBe(
        FULL_CATALOG_SCOPE_KEY,
      );
      expect(own.rpc).not.toHaveBeenCalled();
    },
  );
});

/* ---- every orderable item, not the first 500 by name ---- */

// Production, 2026-09-25: Warehouse A held 565 orderable items and the catalog read
// only the first 500 by name, so "The Distance Between Us", "The Hunger Games
// Book 1" and "The Outsiders" (after "Suitcase") could not be found or ordered.
// The storefront's search runs over these rows, so a row left out is gone.
describe('loadCatalogItems — every orderable item in the warehouse', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns items past the old 500-row cut-off (the Warehouse A shape)', async () => {
    const rows: Array<Row & { name: string }> = [];
    for (let i = 0; i < 499; i += 1) {
      rows.push({ ...item(`a-${i}`, WH, null, CAT_X), name: `A item ${String(i).padStart(3, '0')}` });
    }
    rows.push({ ...item('suitcase', WH, null, CAT_X), name: 'Suitcase' });
    for (const [id, name] of [
      ['distance', 'The distance between us'],
      ['hunger', 'The Hunger Games Book 1'],
      ['outsiders', 'The Outsiders'],
    ] as const) {
      rows.push({ ...item(id, WH, null, CAT_Y), name });
    }
    const admin = makeFilteringAdmin(rows);
    createAdminClientMock.mockReturnValue(admin.client);

    const items = await loadCatalogItems(viewer('owner'), WH);

    expect(items).toHaveLength(503);
    expect(items.map((i) => i.id)).toEqual(
      expect.arrayContaining(['suitcase', 'distance', 'hunger', 'outsiders']),
    );
    // Asked page by page, never capped by a limit.
    for (const calls of admin.itemQueries) {
      expect(calls.some(([m]) => m === 'limit')).toBe(false);
      expect(calls.find(([m]) => m === 'range')?.[1]).toEqual([0, 999]);
    }
  });

  it('pages past PostgREST\'s 1000-row response cap: 2,345 items, every one, in (name, id) order', async () => {
    const rows: Array<Row & { name: string }> = [];
    for (let i = 0; i < 2345; i += 1) {
      rows.push({
        ...item(`i-${String(i).padStart(4, '0')}`, WH, null, CAT_X),
        name: `n-${String((i * 7919) % 2345).padStart(4, '0')}`,
      });
    }
    const admin = makeFilteringAdmin(rows);
    createAdminClientMock.mockReturnValue(admin.client);

    const items = await loadCatalogItems(viewer('owner'), WH);

    const expected = [...rows]
      .sort((a, b) => (a.name === b.name ? (a.id < b.id ? -1 : 1) : a.name < b.name ? -1 : 1))
      .map((r) => r.id);
    expect(items.map((i) => i.id)).toEqual(expected);
    expect(admin.itemQueries.map((calls) => calls.find(([m]) => m === 'range')?.[1])).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
    ]);
  });

  it('at the 10,000-row safety ceiling it stops reading and reports it, never silently', async () => {
    const rows: Array<Row & { name: string }> = [];
    for (let i = 0; i < CATALOG_ROW_CEILING + 50; i += 1) {
      rows.push({ ...item(`i-${String(i).padStart(5, '0')}`, WH, null, CAT_X), name: `n-${String(i).padStart(5, '0')}` });
    }
    const admin = makeFilteringAdmin(rows);
    createAdminClientMock.mockReturnValue(admin.client);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const items = await loadCatalogItems(viewer('owner'), WH);

    expect(items).toHaveLength(CATALOG_ROW_CEILING);
    expect(admin.itemQueries).toHaveLength(CATALOG_ROW_CEILING / 1000);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('10000-row ceiling'));
    errorSpy.mockRestore();
  });

  // Next stores no unstable_cache entry over 2 MB (no custom cache handler),
  // so past it every visit reads the whole catalog again. The loader says so
  // first, measured as Next measures the entry (the value JSON-encoded twice).
  describe('the entry size warning', () => {
    const WH_BIG = '00000000-0000-4000-8000-0000000000b7';
    const WH_SMALL = '00000000-0000-4000-8000-0000000000b8';
    const rowsAt = (warehouse: string, nameChars: number) =>
      Array.from({ length: 1000 }, (_, i) => ({
        ...item(`i-${String(i).padStart(4, '0')}`, warehouse, null, CAT_X),
        name: `${'n'.repeat(nameChars)}${String(i).padStart(4, '0')}`,
      }));
    const measured = (items: unknown) => JSON.stringify(JSON.stringify(items)).length;
    const sizeWarnings = (spy: { mock: { calls: unknown[][] } }) =>
      spy.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('catalog entry'));
    const sizeReports = () =>
      reportError.mock.calls.filter(
        (c) => (c[1] as { tag?: string } | undefined)?.tag === 'orders_new.catalog_entry_size',
      );

    it('past 1.5 MB: warns with the warehouse, rows and size, and reports it once an hour per warehouse', async () => {
      createAdminClientMock.mockReturnValue(makeFilteringAdmin(rowsAt(WH_BIG, 1200)).client);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const items = await loadCatalogItems(viewer('owner'), WH_BIG);

      const size = measured(items);
      expect(size).toBeGreaterThan(CATALOG_ENTRY_WARN_CHARS);
      expect(size).toBeLessThan(CATALOG_ENTRY_WARN_CHARS * 1.05);
      expect(items).toHaveLength(1000);
      const warnings = sizeWarnings(warn);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(WH_BIG);
      expect(warnings[0]).toContain('1000 rows');
      expect(warnings[0]).toContain(`${size} chars`);
      expect(sizeReports()).toEqual([
        [
          expect.any(Error),
          {
            tag: 'orders_new.catalog_entry_size',
            level: 'warning',
            organizationId: ORG,
            extra: {
              entry: 'orders_new_catalog',
              bytes: size,
              limitBytes: 2 * 1024 * 1024,
              warehouseId: WH_BIG,
              count: 1000,
            },
          },
        ],
      ]);

      // The next recompute warns again, but is not reported again within the hour.
      await loadCatalogItems(viewer('owner'), WH_BIG);
      expect(sizeWarnings(warn)).toHaveLength(2);
      expect(sizeReports()).toHaveLength(1);
      warn.mockRestore();
    });

    it('just under 1.5 MB: no warning and no report', async () => {
      createAdminClientMock.mockReturnValue(makeFilteringAdmin(rowsAt(WH_SMALL, 1150)).client);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const items = await loadCatalogItems(viewer('owner'), WH_SMALL);

      const size = measured(items);
      expect(size).toBeLessThanOrEqual(CATALOG_ENTRY_WARN_CHARS);
      expect(size).toBeGreaterThan(CATALOG_ENTRY_WARN_CHARS * 0.95);
      expect(sizeWarnings(warn)).toEqual([]);
      expect(sizeReports()).toEqual([]);
      warn.mockRestore();
    });

    it('is measured in the uncached loader body: the cached wrapper is the pinned one, unchanged', async () => {
      createAdminClientMock.mockReturnValue(makeFilteringAdmin(rowsAt(WH_BIG, 1200)).client);
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      await loadCatalogItems(viewer('owner'), WH_BIG);
      // The callback unstable_cache wraps calls the body, which warns.
      const call = vi.mocked(unstable_cache).mock.calls.at(-1)!;
      warn.mockClear();
      await (call[0] as (...a: string[]) => Promise<unknown>)(ORG, WH_BIG, FULL_CATALOG_SCOPE_KEY);
      expect(sizeWarnings(warn)).toHaveLength(1);
      warn.mockRestore();
    });
  });

  it('a failed second page rejects the catalog (never a partial one cached as whole)', async () => {
    const rows: Array<Row & { name: string }> = [];
    for (let i = 0; i < 1500; i += 1) {
      rows.push({ ...item(`i-${String(i).padStart(4, '0')}`, WH, null, CAT_X), name: `n-${i}` });
    }
    const admin = makeFilteringAdmin(rows);
    let reads = 0;
    const realFrom = admin.client.from;
    admin.client.from = vi.fn((table: string) => {
      const builder = realFrom(table) as Record<string, unknown>;
      if (table !== 'inventory_items') return builder;
      reads += 1;
      if (reads < 2) return builder;
      const failing: object = new Proxy(
        {},
        {
          get(_t, prop: string) {
            if (prop === 'then') {
              return (resolve: (v: unknown) => void) =>
                resolve({ data: null, error: { message: 'boom on page 2' } });
            }
            return () => failing;
          },
        },
      );
      return failing;
    });
    createAdminClientMock.mockReturnValue(admin.client);

    await expect(loadCatalogItems(viewer('owner'), WH)).rejects.toThrow(
      /catalog items read failed: .*boom on page 2/,
    );
  });
});

/* ---- long scope and name lists stay under the URL limits ---- */

// A viewer may hold up to 10,000 category grants (500 before B90). In one
// `.in()` that is ~19.5 KB of URL: the local gateway answers 414 past ~8 KB
// and production fails past ~15 KB after ~7 s of retries. RLS is bypassed in
// this loader, so the grant list is the security filter and cannot simply be
// dropped from the query: it goes out in batches and the rows are merged.
describe('loadCatalogItems — a long category grant list', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const cat = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  // 160 categories with 4 generic items each and 1 charter-B item each; the
  // viewer is granted the first 150. Names are scrambled so the overall first
  // 500 by name are spread across every batch.
  const LONG_ROWS: Array<Row & { name: string }> = [];
  for (let c = 0; c < 160; c += 1) {
    for (let k = 0; k < 4; k += 1) {
      LONG_ROWS.push({
        ...item(`g-${c}-${k}`, WH, null, cat(c)),
        name: `n-${String((c * 37 + k * 101) % 997).padStart(3, '0')}`,
      });
    }
    LONG_ROWS.push({ ...item(`b-${c}`, WH, CHARTER_B, cat(c)), name: 'a-b-charter' });
  }
  const granted = new Set(Array.from({ length: 150 }, (_, i) => cat(i)));
  const caller = () =>
    makeCallerClient({
      assigned: [WH],
      pairs: [{ warehouse_id: WH, charter_id: CHARTER_A }],
      allowed: [...granted].map((category_id) => ({ organization_id: ORG, category_id })),
    });

  it('reads the grants in batches that fit the URL with the charter list, and keeps every row in (name, id) order', async () => {
    const admin = makeFilteringAdmin(LONG_ROWS);
    createAdminClientMock.mockReturnValue(admin.client);
    createClientMock.mockResolvedValue(caller());

    const items = await loadCatalogItems(viewer('viewer'), WH);

    // What ONE query would return: every generic row (the viewer holds
    // charter A only) in a granted category, ordered by (name, id). That is
    // 600 rows: past the old 500-row cut-off.
    const expected = LONG_ROWS.filter((r) => r.charter_id === null && granted.has(r.category_id!))
      .sort((a, b) => (a.name === b.name ? (a.id < b.id ? -1 : 1) : a.name < b.name ? -1 : 1))
      .map((r) => r.id);
    expect(expected).toHaveLength(600);
    expect(items.map((i) => i.id)).toEqual(expected);

    // Two batches (100 + 50 grants), each well inside the character budget
    // once the charter list that shares the URL is counted.
    const sent = admin.itemQueries.map(
      (calls) => calls.find(([m, args]) => m === 'in' && args[0] === 'category_id')![1][1] as string[],
    );
    expect(sent.map((l) => l.length)).toEqual([100, 50]);
    expect(new Set(sent.flat())).toEqual(granted);
    for (const calls of admin.itemQueries) {
      const or = calls.find(([m, args]) => m === 'or' && String(args[0]).includes('charter_id'));
      expect(or?.[1][0]).toBe(`charter_id.is.null,charter_id.in.(${CHARTER_A})`);
      const categories = calls.find(([m, args]) => m === 'in' && args[0] === 'category_id')![1][1] as string[];
      const encoded = new URLSearchParams([
        ['category_id', `in.(${categories.join(',')})`],
        ['or', `(charter_id.is.null,charter_id.in.(${CHARTER_A}))`],
      ]).toString().length;
      expect(encoded).toBeLessThan(4_200);
    }
  });

  it('a long charter list shrinks each grant batch so the two lists together still fit', async () => {
    const admin = makeFilteringAdmin(LONG_ROWS);
    createAdminClientMock.mockReturnValue(admin.client);
    const charters = Array.from({ length: 30 }, (_, i) => `00000000-0000-4000-8000-0000000e${String(i).padStart(4, '0')}`);
    createClientMock.mockResolvedValue(
      makeCallerClient({
        assigned: [WH],
        pairs: charters.map((charter_id) => ({ warehouse_id: WH, charter_id })),
        allowed: [...granted].map((category_id) => ({ organization_id: ORG, category_id })),
      }),
    );

    await loadCatalogItems(viewer('viewer'), WH);

    expect(admin.itemQueries.length).toBeGreaterThan(2);
    for (const calls of admin.itemQueries) {
      const categories = calls.find(([m, args]) => m === 'in' && args[0] === 'category_id')![1][1] as string[];
      const charterFilter = String(calls.find(([m, args]) => m === 'or' && String(args[0]).includes('charter_id'))![1][0]);
      expect(charterFilter).toBe(`charter_id.is.null,charter_id.in.(${[...charters].sort().join(',')})`);
      const encoded = (v: string) => new URLSearchParams([['', v]]).toString().length - 1;
      // Both id lists, with their separators, inside the one 4,000-character
      // budget (the rest of the URL has its own 3.5 KB of headroom).
      expect(encoded(categories.join(',')) + encoded(charters.join(','))).toBeLessThanOrEqual(4_000);
    }
  });

  it('a short grant list is still one query', async () => {
    const admin = makeFilteringAdmin(LONG_ROWS);
    createAdminClientMock.mockReturnValue(admin.client);
    createClientMock.mockResolvedValue(
      makeCallerClient({
        full: [WH],
        assigned: [WH],
        allowed: [{ organization_id: ORG, category_id: cat(3) }],
      }),
    );
    const items = await loadCatalogItems(viewer('viewer'), WH);
    expect(admin.itemQueries).toHaveLength(1);
    expect(items.map((i) => i.id).sort()).toEqual(['b-3', 'g-3-0', 'g-3-1', 'g-3-2', 'g-3-3']);
  });

  it('one failed grant batch rejects the catalog (never a partial one)', async () => {
    const admin = makeFilteringAdmin(LONG_ROWS);
    let n = 0;
    const from = admin.client.from;
    admin.client.from = vi.fn((table: string) => {
      const builder = from(table);
      if (table !== 'inventory_items' || ++n !== 2) return builder;
      return new Proxy(builder as object, {
        get(target, prop, receiver) {
          if (prop === 'then') {
            return (resolve: (v: unknown) => void) =>
              resolve({ data: null, error: { message: 'fetch failed' } });
          }
          const value = Reflect.get(target, prop, receiver) as (...a: unknown[]) => unknown;
          return (...args: unknown[]) => {
            value(...args);
            return new Proxy(target, this);
          };
        },
      });
    });
    createAdminClientMock.mockReturnValue(admin.client);
    createClientMock.mockResolvedValue(caller());
    await expect(loadCatalogItems(viewer('viewer'), WH)).rejects.toThrow(
      /catalog items read failed: fetch failed/,
    );
  });
});

// Every read that decides the scope fails CLOSED: supabase-js resolves a
// failed query as { data: null, error }, and no scope may be built from it.
describe('loadCatalogItems — a failed scope read denies', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    'rls_inv_read_full_warehouse_ids',
    'rls_inv_read_assigned_warehouse_ids',
    'rls_inv_read_warehouse_charter_ids',
    'rls_cat_unrestricted_org_ids',
    'rls_cat_allowed_category_ids',
  ])('%s failing rejects the catalog and reads no items', async (name) => {
    const admin = makeFilteringAdmin(ROWS);
    createAdminClientMock.mockReturnValue(admin.client);
    createClientMock.mockResolvedValue(
      makeCallerClient({
        full: [WH],
        assigned: [WH],
        unrestricted: [ORG],
        override: { [name]: { data: null, error: { message: 'fetch failed' } } },
      }),
    );

    // Refused for the ERROR, not merely because null is not an array.
    await expect(loadCatalogItems(viewer('viewer'), WH)).rejects.toThrow(
      new RegExp(`catalog scope: ${name} failed`),
    );
    expect(admin.itemQueries).toHaveLength(0);
  });

  it('an answer in an unexpected shape rejects rather than guessing', async () => {
    const admin = makeFilteringAdmin(ROWS);
    createAdminClientMock.mockReturnValue(admin.client);
    createClientMock.mockResolvedValue(
      makeCallerClient({
        override: {
          rls_inv_read_full_warehouse_ids: { data: [{ id: WH }], error: null },
        },
      }),
    );

    await expect(loadCatalogItems(viewer('staff'), WH)).rejects.toThrow(/unexpected shape/);
    expect(admin.itemQueries).toHaveLength(0);
  });
});

/* ---- throw-don't-cache: no cached loader stores a failure as data ---- */

// Every loader below runs inside unstable_cache, which stores whatever the
// callback RESOLVES with and nothing when it throws. supabase-js resolves a
// failed query as { data: null, error }, so each of these used to turn a
// failure into a cached "empty" answer.
describe('storefront loaders throw on a failed read instead of caching it', () => {
  const ITEM = {
    id: 'i-1',
    name: 'Chromebook',
    sku: 'CB-1',
    quantity_on_hand: 10,
    warehouse_id: WH,
    item_type: 'product',
    bin_location: null,
    category_id: CAT_X,
    charter_id: CHARTER_A,
    retail_price: 200,
    unit_cost: 150,
    reorder_point: 0,
    rack_number: null,
    rack_row: null,
    book_rack_number: null,
    book_rack_row: null,
  };
  const FAILED = { data: null, error: { message: 'fetch failed' } };
  const owner = viewer('owner');

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('catalog items: a failed items read rejects (was an empty catalog for 60 s)', async () => {
    const stub = makeSupabaseStub({ 'inventory_items.select': FAILED });
    createAdminClientMock.mockReturnValue(stub.client);
    await expect(loadCatalogItems(owner, WH)).rejects.toThrow(/catalog items read failed/);
  });

  it('catalog items: a failed reservations read rejects (was "nothing reserved")', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [ITEM], error: null },
      'stock_reservations.select': FAILED,
      'categories.select': { data: [{ id: CAT_X, name: 'Tech' }], error: null },
      'charters.select': { data: [{ id: CHARTER_A, name: 'A', code: null }], error: null },
    });
    createAdminClientMock.mockReturnValue(stub.client);
    await expect(loadCatalogItems(owner, WH)).rejects.toThrow(/reservations read failed/);
  });

  it('catalog items: a failed category-name read rejects', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [ITEM], error: null },
      'stock_reservations.select': { data: [], error: null },
      'categories.select': FAILED,
      'charters.select': { data: [{ id: CHARTER_A, name: 'A', code: null }], error: null },
    });
    createAdminClientMock.mockReturnValue(stub.client);
    await expect(loadCatalogItems(owner, WH)).rejects.toThrow(/category names read failed/);
  });

  it('catalog items: a failed charter-name read rejects', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [ITEM], error: null },
      'stock_reservations.select': { data: [], error: null },
      'categories.select': { data: [{ id: CAT_X, name: 'Tech' }], error: null },
      'charters.select': FAILED,
    });
    createAdminClientMock.mockReturnValue(stub.client);
    await expect(loadCatalogItems(owner, WH)).rejects.toThrow(/charter names read failed/);
  });

  it('catalog items: reads that succeed still produce the card (reserved stock counted)', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [ITEM], error: null },
      'stock_reservations.select': { data: [{ item_id: 'i-1', quantity: 3 }], error: null },
      'categories.select': { data: [{ id: CAT_X, name: 'Tech' }], error: null },
      'charters.select': { data: [{ id: CHARTER_A, name: 'Alpha', code: 'A' }], error: null },
    });
    createAdminClientMock.mockReturnValue(stub.client);
    const [card] = await loadCatalogItems(owner, WH);
    expect(card).toMatchObject({
      id: 'i-1',
      reservedQuantity: 3,
      categoryName: 'Tech',
      charterName: 'Alpha',
      charterCode: 'A',
    });
  });

  // One query string with every catalog id failed at the gateway ("URI too
  // long": the local one refuses past ~8 KB, ~215 ids; production already sent
  // 15.8 KB). Batches keep each request small and still add up per item.
  it('catalog items: a big catalog reads reservations in batches of at most 100 ids, summed across batches', async () => {
    const items = Array.from({ length: 250 }, (_, i) => ({ ...ITEM, id: `i-${i}` }));
    const perBatch = [
      [{ item_id: 'i-5', quantity: 2 }],
      [
        { item_id: 'i-150', quantity: 4 },
        { item_id: 'i-150', quantity: 1 },
      ],
      [{ item_id: 'i-249', quantity: 7 }],
    ];
    let batch = 0;
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: items, error: null },
      'stock_reservations.select': () => ({ data: perBatch[batch++] ?? [], error: null }),
      'categories.select': { data: [{ id: CAT_X, name: 'Tech' }], error: null },
      'charters.select': { data: [{ id: CHARTER_A, name: 'Alpha', code: 'A' }], error: null },
    });
    createAdminClientMock.mockReturnValue(stub.client);

    const cards = await loadCatalogItems(owner, WH);

    const chains = stub.chainsAll.get('stock_reservations.select') ?? [];
    const argsAll = stub.chainArgsAll.get('stock_reservations.select') ?? [];
    expect(chains).toHaveLength(3);
    const argOf = (i: number, method: string) => argsAll[i]![chains[i]!.indexOf(method)];
    const sent = chains.map((_, i) => {
      const [column, ids] = argOf(i, 'in') as [string, string[]];
      expect(column).toBe('item_id');
      expect(ids.length).toBeLessThanOrEqual(100);
      // Paged past the row cap, in a stable order.
      expect(argOf(i, 'order')).toEqual(['id', { ascending: true }]);
      expect(argOf(i, 'range')).toEqual([0, 999]);
      return ids;
    });
    expect(sent.flat()).toEqual(items.map((i) => i.id));

    const reserved = new Map(cards.map((c) => [c.id, c.reservedQuantity]));
    expect(reserved.get('i-5')).toBe(2);
    expect(reserved.get('i-150')).toBe(5);
    expect(reserved.get('i-249')).toBe(7);
    expect(reserved.get('i-0')).toBe(0);
  });

  it('catalog items: one failed reservations batch rejects the whole read', async () => {
    const items = Array.from({ length: 250 }, (_, i) => ({ ...ITEM, id: `i-${i}` }));
    let batch = 0;
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: items, error: null },
      'stock_reservations.select': () =>
        batch++ === 1 ? FAILED : { data: [{ item_id: 'i-5', quantity: 2 }], error: null },
      'categories.select': { data: [{ id: CAT_X, name: 'Tech' }], error: null },
      'charters.select': { data: [{ id: CHARTER_A, name: 'Alpha', code: 'A' }], error: null },
    });
    createAdminClientMock.mockReturnValue(stub.client);
    await expect(loadCatalogItems(owner, WH)).rejects.toThrow(/reservations read failed: fetch failed/);
  });

  it('catalog items: category and charter names for 250 rows go out in batches of at most 100', async () => {
    const id = (p: string, i: number) => `${p.repeat(8)}-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const items = Array.from({ length: 250 }, (_, i) => ({
      ...ITEM,
      id: `i-${i}`,
      category_id: id('d', i),
      charter_id: id('c', i % 150),
    }));
    const listsFor = (table: string) => {
      const chains = stub.chainsAll.get(`${table}.select`) ?? [];
      const argsAll = stub.chainArgsAll.get(`${table}.select`) ?? [];
      return chains.map((c, i) => (argsAll[i]![c.indexOf('in')] as [string, string[]])[1]);
    };
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: items, error: null },
      'stock_reservations.select': { data: [], error: null },
      'categories.select': (call) => {
        const ids = call.args[call.methods.indexOf('in')]![1] as string[];
        return { data: ids.map((c) => ({ id: c, name: `cat ${c.slice(-3)}` })), error: null };
      },
      'charters.select': (call) => {
        const ids = call.args[call.methods.indexOf('in')]![1] as string[];
        return { data: ids.map((c) => ({ id: c, name: `ch ${c.slice(-3)}`, code: null })), error: null };
      },
    });
    createAdminClientMock.mockReturnValue(stub.client);

    const cards = await loadCatalogItems(owner, WH);

    expect(listsFor('categories').map((l) => l.length)).toEqual([100, 100, 50]);
    expect(listsFor('charters').map((l) => l.length)).toEqual([100, 50]);
    // The last batch's names reach the cards.
    expect(cards.find((c) => c.id === 'i-249')).toMatchObject({
      categoryName: 'cat 249',
      charterName: 'ch 099',
    });
  });

  it('catalog items: a failed second category-name batch rejects', async () => {
    const items = Array.from({ length: 150 }, (_, i) => ({
      ...ITEM,
      id: `i-${i}`,
      category_id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    }));
    let n = 0;
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: items, error: null },
      'stock_reservations.select': { data: [], error: null },
      'categories.select': () => (++n === 2 ? FAILED : { data: [], error: null }),
      'charters.select': { data: [], error: null },
    });
    createAdminClientMock.mockReturnValue(stub.client);
    await expect(loadCatalogItems(owner, WH)).rejects.toThrow(
      /category names read failed: fetch failed/,
    );
  });

  it('thumb map: a failed image-rows read rejects (was an empty map for 4 h), signs nothing', async () => {
    const stub = makeSupabaseStub({ 'item_images.select': FAILED });
    createAdminClientMock.mockReturnValue(stub.client);
    await expect(loadCatalogThumbMapCached(ORG, WH)).rejects.toThrow(/image rows read failed/);
    expect(stub.client.storage.from).not.toHaveBeenCalled();
  });

  it('thumb map: reads every image row past the 1000-row response cap, and the primary photo still wins', async () => {
    // 1,500 items with two images each: a non-primary at sort_order 0 and the
    // primary at sort_order 1. 3,000 rows is three full pages; one read used
    // to stop at the first 1000 rows (all primaries), so 500 items had none.
    const rows: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 1500; i += 1) {
      const itemId = `item-${String(i).padStart(4, '0')}`;
      for (const [n, primary] of [
        [0, false],
        [1, true],
      ] as const) {
        rows.push({
          id: `img-${String(i).padStart(4, '0')}-${n}`,
          organization_id: ORG,
          'item.warehouse_id': WH,
          'item.status': 'active',
          'item.deleted_at': null,
          item_id: itemId,
          lqip: null,
          thumb_path: null,
          storage_path: `${ORG}/${itemId}/${primary ? 'primary' : 'other'}.webp`,
          is_primary: primary,
          sort_order: n,
        });
      }
    }
    const stub = makeSupabaseStub({ 'item_images.select': servedLikePostgrest(rows) });
    const createSignedUrls = vi.fn(async (paths: string[]) => ({
      data: paths.map((path) => ({ path, signedUrl: `https://signed/${path}`, error: null })),
      error: null,
    }));
    (stub.client.storage as unknown as { from: unknown }).from = vi.fn(() => ({ createSignedUrls }));
    createAdminClientMock.mockReturnValue(stub.client);

    const media = await loadCatalogThumbMapCached(ORG, WH);

    expect(Object.keys(media)).toHaveLength(1500);
    expect(Object.values(media).every((m) => /\/primary\.webp$/.test(m.url ?? ''))).toBe(true);
    expect(stub.chainArgsAll.get('item_images.select')?.map((args) => args.at(-1))).toEqual([
      [0, 999],
      [1000, 1999],
      [2000, 2999],
      [3000, 3999],
    ]);
  });

  it('thumb map: a failed second page rejects (never a map missing the rest, cached for 4 h)', async () => {
    let page = 0;
    const firstPage = Array.from({ length: 1000 }, (_, i) => ({
      item_id: `item-${i}`,
      lqip: null,
      thumb_path: null,
      storage_path: `p/${i}.webp`,
    }));
    const stub = makeSupabaseStub({
      'item_images.select': (() => {
        page += 1;
        return page === 1 ? { data: firstPage, error: null } : FAILED;
      }) as never,
    });
    createAdminClientMock.mockReturnValue(stub.client);

    await expect(loadCatalogThumbMapCached(ORG, WH)).rejects.toThrow(
      /image rows read failed: .*fetch failed/,
    );
    expect(stub.client.storage.from).not.toHaveBeenCalled();
  });

  it('thumb map failure: the bundle still renders this request, photo-less', async () => {
    const stub = makeSupabaseStub({
      'item_images.select': FAILED,
      'inventory_items.select': { data: [ITEM], error: null },
      'stock_reservations.select': { data: [], error: null },
      'categories.select': { data: [{ id: CAT_X, name: 'Tech' }], error: null },
      'charters.select': { data: [{ id: CHARTER_A, name: 'Alpha', code: 'A' }], error: null },
    });
    createAdminClientMock.mockReturnValue(stub.client);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const bundle = await loadCatalogBundle(owner, WH);
    expect(bundle.items.map((i) => [i.id, i.imageUrl])).toEqual([['i-1', null]]);
    warn.mockRestore();
  });

  it('charters: a failed warehouse_charters read rejects (was "no sites" for 5 min)', async () => {
    const stub = makeSupabaseStub({ 'warehouse_charters.select': FAILED });
    createAdminClientMock.mockReturnValue(stub.client);
    await expect(loadChartersForWarehouse(WH)).rejects.toThrow(/warehouse charters read failed/);
  });

  it('charters: a successful read lists the active charters', async () => {
    const stub = makeSupabaseStub({
      'warehouse_charters.select': {
        data: [
          { charter: { id: CHARTER_A, name: 'Alpha', code: 'A', status: 'active', address: null } },
          {
            charter: { id: CHARTER_B, name: 'Beta', code: null, status: 'archived', address: null },
          },
        ],
        error: null,
      },
    });
    createAdminClientMock.mockReturnValue(stub.client);
    await expect(loadChartersForWarehouse(WH)).resolves.toEqual([
      { id: CHARTER_A, name: 'Alpha', code: 'A', address: null },
    ]);
  });

  it('charters: the failed read keeps the PostgREST text in its message, for the log', async () => {
    const stub = makeSupabaseStub({ 'warehouse_charters.select': FAILED });
    createAdminClientMock.mockReturnValue(stub.client);
    await expect(loadChartersForWarehouse(WH)).rejects.toThrow(
      /\[orders-new\] warehouse charters read failed: fetch failed/,
    );
  });
});

/* ---- delivery sites past 1000 links on one warehouse (B47 part B) ---- */

// Orders > New lists a warehouse's delivery sites from its warehouse_charters
// links (and serves the phone's order sites through /api/v1/orders/catalog).
// That read had no order and no range, and archived charters' links count
// too (the active filter runs after the read), so past 1000 links on one
// warehouse PostgREST answered an arbitrary 1000 and the rest were missing.
// It is now read page by page, ordered by charter.
describe('loadChartersForWarehouse: every delivery site, past 1000 links', () => {
  const charterId = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  const link = (i: number, status: string, warehouseId = WH) => ({
    warehouse_id: warehouseId,
    charter_id: charterId(i),
    charter: {
      id: charterId(i),
      name: `Site ${String(i).padStart(4, '0')}`,
      code: null,
      status,
      address: null,
    },
  });
  // 1,200 active and 30 archived links on WH, stored with the archived ones
  // first, and another warehouse's links that must never be listed.
  const LINKS = [
    ...Array.from({ length: 30 }, (_, i) => link(5000 + i, 'archived')),
    ...Array.from({ length: 1200 }, (_, i) => link(i, 'active')),
    ...Array.from({ length: 5 }, (_, i) => link(8000 + i, 'active', WH2)),
  ];

  function argsOf(stub: ReturnType<typeof makeSupabaseStub>, page: number, method: string) {
    const methods = stub.chainsAll.get('warehouse_charters.select')?.[page] ?? [];
    const args = stub.chainArgsAll.get('warehouse_charters.select')?.[page] ?? [];
    return methods.flatMap((m, i) => (m === method ? [args[i]] : []));
  }

  beforeEach(() => {
    ceiling.value = 10_000;
    reportError.mockClear();
  });

  it('lists the 1,200 active sites, in two pages ordered by charter, keeping the warehouse on every page', async () => {
    const stub = makeSupabaseStub({ 'warehouse_charters.select': servedLikePostgrest(LINKS) });
    createAdminClientMock.mockReturnValue(stub.client);

    const sites = await loadChartersForWarehouse(WH);
    expect(reportError).not.toHaveBeenCalled();

    expect(sites).toHaveLength(1200);
    expect(new Set(sites.map((s) => s.id))).toEqual(
      new Set(Array.from({ length: 1200 }, (_, i) => charterId(i))),
    );
    expect(stub.chainsAll.get('warehouse_charters.select')).toHaveLength(2);
    expect(argsOf(stub, 0, 'order').map((a) => a![0])).toEqual(['charter_id']);
    expect(argsOf(stub, 0, 'range')).toEqual([[0, 999]]);
    expect(argsOf(stub, 1, 'range')).toEqual([[1000, 1999]]);
    for (const page of [0, 1]) {
      expect(argsOf(stub, page, 'eq')).toContainEqual(['warehouse_id', WH]);
    }
  });

  it('a failed second page rejects with the PostgREST text, never a partial list cached for 5 minutes', async () => {
    const served = servedLikePostgrest(LINKS);
    let calls = 0;
    const stub = makeSupabaseStub({
      'warehouse_charters.select': (call) => {
        calls += 1;
        return calls === 1 ? served(call) : { data: null, error: { message: 'statement timeout' } };
      },
    });
    createAdminClientMock.mockReturnValue(stub.client);

    await expect(loadChartersForWarehouse(WH)).rejects.toThrow(
      /\[orders-new\] warehouse charters read failed: .*statement timeout/,
    );
    expect(calls).toBe(2);
  });

  // The pages are read in charter order only so that they are stable. A
  // charter id is a random uuid, and nothing after this loader sorts: the web
  // site picker (orders-storefront.tsx) and the phone's site sheet (through
  // /api/v1/orders/catalog) list the sites as given. So the loader lists them
  // by name, then id: the returns chooser's rule (readDeliverySites). The
  // tests above check which sites are listed; these check their order.
  const named = (i: number, name: string, status = 'active') => ({
    warehouse_id: WH,
    charter_id: charterId(i),
    charter: { id: charterId(i), name, code: null, status, address: null },
  });

  it('lists a handful of sites by name, then id, whatever order the rows arrive in', async () => {
    // Arrival order is neither charter order nor name order. Two sites share
    // a name and arrive larger id first; one name starts in lower case (name
    // order, not character-code order); the archived charter stays out.
    const stub = makeSupabaseStub({
      'warehouse_charters.select': {
        data: [
          named(9, 'Delta Site'),
          named(3, 'Bravo Site'),
          named(1, 'charlie Site'),
          named(8, 'Archived Site', 'archived'),
          named(7, 'Alpha Site'),
          named(5, 'Delta Site'),
        ],
        error: null,
      },
    });
    createAdminClientMock.mockReturnValue(stub.client);

    const sites = await loadChartersForWarehouse(WH);

    expect(sites.map((s) => [s.name, s.id])).toEqual([
      ['Alpha Site', charterId(7)],
      ['Bravo Site', charterId(3)],
      ['charlie Site', charterId(1)],
      ['Delta Site', charterId(5)],
      ['Delta Site', charterId(9)],
    ]);
  });

  it('past 1000 links, lists every site by name across both pages, not in the charter order they are read in', async () => {
    // Charter i is named Site <1199 - i>, so the first site by name has the
    // largest charter id and is read on the second page.
    const pad = (n: number) => String(n).padStart(4, '0');
    const REVERSED = Array.from({ length: 1200 }, (_, i) => named(i, `Site ${pad(1199 - i)}`));
    const stub = makeSupabaseStub({ 'warehouse_charters.select': servedLikePostgrest(REVERSED) });
    createAdminClientMock.mockReturnValue(stub.client);

    const sites = await loadChartersForWarehouse(WH);

    expect(stub.chainsAll.get('warehouse_charters.select')).toHaveLength(2);
    expect(argsOf(stub, 0, 'order').map((a) => a![0])).toEqual(['charter_id']);
    expect(sites.map((s) => s.id)).toEqual(
      Array.from({ length: 1200 }, (_, k) => charterId(1199 - k)),
    );
    expect(sites[0]!.name).toBe('Site 0000');
    expect(sites[1199]!.name).toBe('Site 1199');
  });

  /**
   * B47 decisions round (2026-11-01): the read stops at LOOKUP_ROW_CEILING
   * links, the first by charter, and reports it once with the warehouse only.
   * The cached value is then the active sites among those links, by name.
   */
  it('stops at the ceiling: the active sites of the first links by charter, by name, reported once', async () => {
    ceiling.value = 1100;
    const stub = makeSupabaseStub({ 'warehouse_charters.select': servedLikePostgrest(LINKS) });
    createAdminClientMock.mockReturnValue(stub.client);

    const sites = await loadChartersForWarehouse(WH);

    // Charters 0-1199 are active and sort before the archived 5000-5029.
    expect(sites.map((s) => s.id)).toEqual(Array.from({ length: 1100 }, (_, i) => charterId(i)));
    expect(argsOf(stub, 1, 'range')).toEqual([[1000, 1099]]);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0]?.[1]).toMatchObject({
      tag: 'lookup_ceiling.orders_new.delivery_sites',
      organizationId: null,
      extra: { lookup: 'orders_new.delivery_sites', warehouseId: WH },
    });
  });

  // F11-3: the sites entry is one value per warehouse; past 2 MB Next drops it.
  it('past 75 % of 2 MB: reports the entry once, with the organization read only then', async () => {
    const big = Array.from({ length: 1100 }, (_, i) => {
      const l = link(i, 'active');
      return { ...l, charter: { ...l.charter, name: `${'n'.repeat(1400)}${String(i).padStart(4, '0')}` } };
    });
    const stub = makeSupabaseStub({
      'warehouse_charters.select': servedLikePostgrest(big),
      'warehouses.select': { data: { organization_id: ORG }, error: null },
    });
    createAdminClientMock.mockReturnValue(stub.client);

    const sites = await loadChartersForWarehouse(WH);
    expect(sites).toHaveLength(1100);

    const sizeReports = () =>
      reportError.mock.calls.filter(
        (c) => (c[1] as { tag?: string } | undefined)?.tag === 'cache_entry_size.orders_new_delivery_sites',
      );
    await vi.waitFor(() => expect(sizeReports()).toHaveLength(1));
    expect(sizeReports()[0]?.[1]).toEqual({
      tag: 'cache_entry_size.orders_new_delivery_sites',
      level: 'warning',
      organizationId: ORG,
      extra: {
        entry: 'orders_new_delivery_sites',
        bytes: JSON.stringify(JSON.stringify(sites)).length,
        limitBytes: 2 * 1024 * 1024,
        warehouseId: WH,
        count: 1100,
      },
    });

    // a second recompute inside the hour reports nothing more
    await loadChartersForWarehouse(WH);
    expect(sizeReports()).toHaveLength(1);
  });

  it('a normal warehouse reports nothing and never reads the organization', async () => {
    const stub = makeSupabaseStub({ 'warehouse_charters.select': servedLikePostgrest(LINKS) });
    createAdminClientMock.mockReturnValue(stub.client);
    await loadChartersForWarehouse(WH);
    expect(stub.fromCalls).not.toContain('warehouses');
    expect(reportError).not.toHaveBeenCalled();
  });
});

/* ---- the thumb map stays bounded ---- */

// Since every image row is read (7f4bdc2d), the map had no bound of its own:
// one entry, with a ~550-char signed URL and its blur, for every photographed
// item of the warehouse including archived and soft-deleted ones; every path
// in ONE createSignedUrls body (storage-api's schema refuses more than 1000
// paths per call, and its 1 MiB body limit ~8,450; either threw the whole
// map); and past Next's 2 MB entry limit the map is never cached, silently.
describe('thumb map: bounded to what the pages show, signed in chunks, never silently too big', () => {
  const OTHER_ORG = '00000000-0000-4000-8000-0000000000ff';
  const pad = (i: number) => String(i).padStart(4, '0');

  function imageRow(
    itemId: string,
    over: {
      id?: string;
      primary?: boolean;
      sortOrder?: number;
      org?: string;
      warehouse?: string;
      status?: string;
      deletedAt?: string | null;
      rental?: boolean;
      bundle?: boolean;
      lqip?: string | null;
      path?: string | null;
    } = {},
  ): Record<string, unknown> {
    const primary = over.primary ?? true;
    return {
      id: over.id ?? `img-${itemId}-${primary ? 'p' : 'o'}`,
      organization_id: over.org ?? ORG,
      // The embed's columns, flattened as the mock filters them.
      'item.warehouse_id': over.warehouse ?? WH,
      'item.status': over.status ?? 'active',
      'item.deleted_at': over.deletedAt ?? null,
      'item.is_rental': over.rental ?? false,
      'item.is_bundle': over.bundle ?? false,
      item_id: itemId,
      lqip: over.lqip ?? null,
      thumb_path: null,
      storage_path:
        over.path === undefined
          ? `${ORG}/items/${itemId}/${primary ? 'primary' : 'other'}.webp`
          : over.path,
      is_primary: primary,
      sort_order: over.sortOrder ?? 0,
    };
  }

  type SignAnswer = {
    data: Array<{ path: string; signedUrl: string | null; error: string | null }> | null;
    error: { message: string } | null;
  };
  const signAll = (paths: string[], url = (p: string) => `https://signed/${p}`): SignAnswer => ({
    data: paths.map((path) => ({ path, signedUrl: url(path), error: null })),
    error: null,
  });

  /** An admin client serving `rows` like PostgREST, with a recording signer. */
  function thumbMapClient(
    rows: ReadonlyArray<Record<string, unknown>> | (() => ReadonlyArray<Record<string, unknown>>),
    sign: (paths: string[], call: number) => SignAnswer = (paths) => signAll(paths),
  ) {
    const stub = makeSupabaseStub({ 'item_images.select': servedLikePostgrest(rows) });
    const signCalls: string[][] = [];
    const createSignedUrls = vi.fn(async (paths: string[]) => {
      signCalls.push(paths);
      // storage-api's body schema: `paths` maxItems MAX_OBJECTS_PER_REQUEST
      // (1000). Past it the whole call is a 400, before any path is signed.
      if (paths.length > 1000) {
        return { data: null, error: { message: 'body/paths must NOT have more than 1000 items' } };
      }
      return sign(paths, signCalls.length - 1);
    });
    (stub.client.storage as unknown as { from: unknown }).from = vi.fn(() => ({ createSignedUrls }));
    createAdminClientMock.mockReturnValue(stub.client);
    /** Each page's chain as [method, args] pairs. */
    const pages = () => {
      const chains = stub.chainsAll.get('item_images.select') ?? [];
      const args = stub.chainArgsAll.get('item_images.select') ?? [];
      return chains.map((methods, p) => methods.map((m, k) => [m, args[p]?.[k] ?? []] as const));
    };
    return { stub, signCalls, pages };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('every page reads in one total order: is_primary desc, sort_order asc, then id', async () => {
    // 2,500 items, one photo each, all tied on (is_primary, sort_order). A
    // database may return tied rows in any order per statement, so the mock
    // flips the tie order on every request: only the id tiebreak keeps the
    // three pages from overlapping and skipping rows.
    const rows = Array.from({ length: 2500 }, (_, i) => imageRow(`item-${pad(i)}`));
    let reads = 0;
    const { pages } = thumbMapClient(() => (reads++ % 2 === 0 ? rows : [...rows].reverse()));

    const media = await loadCatalogThumbMapCached(ORG, WH);

    expect(Object.keys(media)).toHaveLength(2500);
    expect(pages()).toHaveLength(3);
    for (const page of pages()) {
      expect(page.filter(([m]) => m === 'order').map(([, a]) => a)).toEqual([
        ['is_primary', { ascending: false }],
        ['sort_order', { ascending: true }],
        ['id', { ascending: true }],
      ]);
    }
  });

  it('another warehouse, another org and soft-deleted items get no entry and no signature, on any page; archived items keep theirs', async () => {
    // 4,000 items with ids interleaved, so the excluded ones sit on both sides
    // of every page boundary. Rentals and bundles are photographed stock the
    // pages show: they stay. Archived (and discontinued) items stay too: one
    // unarchived or auto-restored by arriving stock is back in the catalog
    // within 60 s, and its photo must already be in this 4 h map.
    const rows: Array<Record<string, unknown>> = [];
    const kept: string[] = [];
    const excluded: string[] = [];
    for (let i = 0; i < 4000; i += 1) {
      const itemId = `item-${pad(i)}`;
      const kind = i % 8;
      if (kind === 0) rows.push(imageRow(itemId, { warehouse: WH2 }));
      else if (kind === 1) rows.push(imageRow(itemId, { org: OTHER_ORG }));
      else if (kind === 2) rows.push(imageRow(itemId, { status: 'archived' }));
      else if (kind === 3) rows.push(imageRow(itemId, { status: 'discontinued' }));
      else if (kind === 4) rows.push(imageRow(itemId, { deletedAt: '2026-09-01T00:00:00Z' }));
      else if (kind === 5) rows.push(imageRow(itemId, { rental: true }));
      else if (kind === 6) rows.push(imageRow(itemId, { bundle: true }));
      else rows.push(imageRow(itemId));
      (kind <= 1 || kind === 4 ? excluded : kept).push(itemId);
    }
    const { signCalls, pages } = thumbMapClient(rows);

    const media = await loadCatalogThumbMapCached(ORG, WH);

    expect(Object.keys(media).sort()).toEqual(kept);
    const signed = new Set(signCalls.flat());
    expect(excluded.filter((id) => signed.has(`${ORG}/items/${id}/primary.webp`))).toEqual([]);
    expect(signed.size).toBe(kept.length);
    // 2,500 kept rows: three pages, each with every filter.
    expect(pages()).toHaveLength(3);
    for (const page of pages()) {
      const filters = page.filter(([m]) => m === 'eq' || m === 'is').map(([m, a]) => [m, ...a]);
      expect(filters).toEqual([
        ['eq', 'organization_id', ORG],
        ['eq', 'item.warehouse_id', WH],
        ['is', 'item.deleted_at', null],
      ]);
      expect(page.find(([m]) => m === 'select')?.[1][0]).toContain('item:inventory_items!inner(');
    }
  });

  it('2,500 photographed items: three createSignedUrls calls of at most 1000 paths, every item on its primary photo', async () => {
    // Two photos per item (the primary sorts second by sort_order): 5,000 rows.
    const rows: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 2500; i += 1) {
      rows.push(imageRow(`item-${pad(i)}`, { primary: false, sortOrder: 0 }));
      rows.push(imageRow(`item-${pad(i)}`, { primary: true, sortOrder: 1 }));
    }
    const { signCalls } = thumbMapClient(rows);

    const media = await loadCatalogThumbMapCached(ORG, WH);

    expect(signCalls.map((paths) => paths.length)).toEqual([1000, 1000, 500]);
    expect(new Set(signCalls.flat()).size).toBe(2500);
    expect(Object.keys(media)).toHaveLength(2500);
    for (let i = 0; i < 2500; i += 1) {
      const itemId = `item-${pad(i)}`;
      expect(media[itemId]).toEqual({
        url: `https://signed/${ORG}/items/${itemId}/primary.webp`,
        lqip: null,
      });
    }
  });

  it('keeps an lqip only where there is no URL', async () => {
    const BLUR = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4';
    const rows = [
      imageRow('signed', { lqip: BLUR }),
      imageRow('no-path', { lqip: BLUR, path: null }),
      imageRow('sign-failed', { lqip: BLUR }),
      imageRow('no-path-no-blur', { path: null }),
      // Enough good signatures to stay under the fail-closed ratio (1 in 21).
      ...Array.from({ length: 19 }, (_, i) => imageRow(`ok-${i}`, { lqip: BLUR })),
    ];
    thumbMapClient(rows, (paths) => ({
      data: paths.map((path) =>
        path.includes('/sign-failed/')
          ? { path, signedUrl: null, error: 'Object not found' }
          : { path, signedUrl: `https://signed/${path}`, error: null },
      ),
      error: null,
    }));

    const media = await loadCatalogThumbMapCached(ORG, WH);

    expect(media.signed).toEqual({ url: `https://signed/${ORG}/items/signed/primary.webp`, lqip: null });
    expect(media['no-path']).toEqual({ url: null, lqip: BLUR });
    expect(media['sign-failed']).toEqual({ url: null, lqip: BLUR });
    expect(media['no-path-no-blur']).toBeUndefined();
    for (let i = 0; i < 19; i += 1) expect(media[`ok-${i}`]?.lqip).toBeNull();
  });

  it('warns with the warehouse, entry count and size past 1.5 MB serialized, and not below', async () => {
    // Next skips caching an entry over 2 MB with only its own warning; this
    // one comes first. Long tokens stand in for real ~550-char signed URLs.
    const LIMIT = 1.5 * 1024 * 1024;
    const rows = Array.from({ length: 1000 }, (_, i) => imageRow(`item-${pad(i)}`));
    const run = async (tokenChars: number) => {
      vi.clearAllMocks();
      thumbMapClient(rows, (paths) =>
        signAll(paths, (p) => `https://signed/${p}?token=${'t'.repeat(tokenChars)}`),
      );
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const media = await loadCatalogThumbMapCached(ORG, WH);
      const thumbWarnings = warn.mock.calls
        .map((c) => String(c[0]))
        .filter((m) => m.includes('thumb map'));
      warn.mockRestore();
      return { size: JSON.stringify(media).length, entries: Object.keys(media).length, thumbWarnings };
    };

    const above = await run(1500);
    expect(above.size).toBeGreaterThan(LIMIT);
    expect(above.entries).toBe(1000);
    expect(above.thumbWarnings).toHaveLength(1);
    expect(above.thumbWarnings[0]).toContain(WH);
    expect(above.thumbWarnings[0]).toContain('1000 entries');
    expect(above.thumbWarnings[0]).toContain(`${above.size} chars`);
    // ... and reports it (F11-3): entry, size, org and warehouse, no urls.
    const reports = reportError.mock.calls.filter(
      (c) => (c[1] as { tag?: string } | undefined)?.tag === 'cache_entry_size.orders_new_thumbmap',
    );
    expect(reports).toEqual([
      [
        expect.any(Error),
        {
          tag: 'cache_entry_size.orders_new_thumbmap',
          level: 'warning',
          organizationId: ORG,
          extra: {
            entry: 'orders_new_thumbmap',
            bytes: above.size,
            limitBytes: 2 * 1024 * 1024,
            warehouseId: WH,
            count: 1000,
          },
        },
      ],
    ]);

    const below = await run(1400);
    expect(below.size).toBeLessThan(LIMIT);
    expect(below.size).toBeGreaterThan(LIMIT * 0.95);
    expect(below.entries).toBe(1000);
    expect(below.thumbWarnings).toEqual([]);
    expect(
      reportError.mock.calls.filter((c) =>
        String((c[1] as { tag?: string } | undefined)?.tag).startsWith('cache_entry_size.'),
      ),
    ).toEqual([]);
  });

  it('a failed chunk rejects the map and signs nothing after it', async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => imageRow(`item-${pad(i)}`));
    const { signCalls } = thumbMapClient(rows, (paths, call) =>
      call === 1 ? { data: null, error: { message: 'Payload Too Large' } } : signAll(paths),
    );

    await expect(loadCatalogThumbMapCached(ORG, WH)).rejects.toThrow(
      /thumb batch sign failed \(paths 1001-2000 of 2500\): Payload Too Large/,
    );
    expect(signCalls.map((paths) => paths.length)).toEqual([1000, 1000]);
  });

  it('a mostly-failed signing across chunks rejects (fail-closed ratio over every chunk)', async () => {
    // The first chunk signs; the next two come back with per-path errors.
    const rows = Array.from({ length: 2500 }, (_, i) => imageRow(`item-${pad(i)}`));
    thumbMapClient(rows, (paths, call) =>
      call === 0
        ? signAll(paths)
        : {
            data: paths.map((path) => ({ path, signedUrl: null, error: 'Object not found' })),
            error: null,
          },
    );

    await expect(loadCatalogThumbMapCached(ORG, WH)).rejects.toThrow(
      /sign failure ratio too high \(1500\/2500\)/,
    );
  });

  it('the fail-closed ratio is the whole map\'s, not one chunk\'s', async () => {
    // 60 failures, all in the last chunk of 500: 12% of that call, 2.4% of the
    // map. Isolated failures degrade those items only.
    const rows = Array.from({ length: 2500 }, (_, i) => imageRow(`item-${pad(i)}`));
    const failing = new Set(
      Array.from({ length: 60 }, (_, i) => `${ORG}/items/item-${pad(2440 + i)}/primary.webp`),
    );
    const { signCalls } = thumbMapClient(rows, (paths) => ({
      data: paths.map((path) =>
        failing.has(path)
          ? { path, signedUrl: null, error: 'Object not found' }
          : { path, signedUrl: `https://signed/${path}`, error: null },
      ),
      error: null,
    }));

    const media = await loadCatalogThumbMapCached(ORG, WH);

    expect(signCalls.map((paths) => paths.length)).toEqual([1000, 1000, 500]);
    expect(Object.keys(media)).toHaveLength(2440);
    expect(media['item-2440']).toBeUndefined();
  });
});

/* ---- ordering visibility freshness (0413, design 7.2 item 3) ---- */

describe('loadCatalogItems: an item hidden after a cached read is never offered', () => {
  const T0 = Date.parse('2026-10-26T12:00:00.000Z');
  const iso = (ms: number) => new Date(ms).toISOString();
  const card = (id: string) => ({ id, name: id }) as never;

  beforeEach(() => {
    vi.clearAllMocks();
    // The clock is an hour after T0 unless a test says otherwise, so a hide
    // mark near T0 is never "recent" for the early overlay read below.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0 + 3_600_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The next unstable_cache entry answers `rows` read at `readStartedAt`,
   *  standing in for an entry stored before the hide committed (a stale serve,
   *  or a recompute that read before the hide and stored after the expiry). */
  function cachedEntry(ids: string[], readStartedAt: number) {
    vi.mocked(unstable_cache).mockImplementationOnce((() => async () => ({
      rows: ids.map(card),
      readStartedAt,
    })) as never);
  }

  const shown = (id: string) => item(id, WH, null, CAT_X);
  const hiddenAt = (id: string, at: number) => ({
    ...item(id, WH, null, CAT_X),
    order_catalog_visible: false,
    order_catalog_visibility_changed_at: iso(at),
  });

  it('removes an item hidden after the entry was read, when the hide mark is recent', async () => {
    const admin = makeFilteringAdmin([shown('g-x'), hiddenAt('g-y', T0 + 5_000)]);
    createAdminClientMock.mockReturnValue(admin.client);
    cachedEntry(['g-x', 'g-y'], T0);

    const items = await loadCatalogItems(viewerWith('owner', iso(T0 + 5_000)), WH);

    expect(items.map((i) => i.id)).toEqual(['g-x']);
    // One read, the overlay: hidden items of this org and warehouse whose
    // visibility changed since 30 s before the entry's read began.
    expect(admin.itemQueries).toHaveLength(1);
    const overlay = admin.itemQueries[0]!;
    expect(overlay).toContainEqual(['eq', ['organization_id', ORG]]);
    expect(overlay).toContainEqual(['eq', ['warehouse_id', WH]]);
    expect(overlay).toContainEqual(['eq', ['order_catalog_visible', false]]);
    expect(overlay).toContainEqual([
      'gte',
      ['order_catalog_visibility_changed_at', iso(T0 - 30_000)],
    ]);
  });

  it('checks when the hide mark is unknown (no membership held)', async () => {
    const admin = makeFilteringAdmin([shown('g-x'), hiddenAt('g-y', T0 + 1_000)]);
    createAdminClientMock.mockReturnValue(admin.client);
    cachedEntry(['g-x', 'g-y'], T0);

    const items = await loadCatalogItems({ organizationId: ORG, userId: 'user-1', role: 'owner' }, WH);

    expect(items.map((i) => i.id)).toEqual(['g-x']);
    expect(admin.itemQueries).toHaveLength(1);
  });

  it('checks when the membership answer did not carry the mark (a database before 0413)', async () => {
    const admin = makeFilteringAdmin([shown('g-x'), hiddenAt('g-y', T0 + 1_000)]);
    createAdminClientMock.mockReturnValue(admin.client);
    cachedEntry(['g-x', 'g-y'], T0);

    const items = await loadCatalogItems(viewerWith('owner', undefined), WH);

    expect(items.map((i) => i.id)).toEqual(['g-x']);
  });

  it('skips the check when the organization never hid anything (mark null)', async () => {
    const admin = makeFilteringAdmin([shown('g-x')]);
    createAdminClientMock.mockReturnValue(admin.client);
    cachedEntry(['g-x', 'g-y'], T0);

    const items = await loadCatalogItems(viewerWith('owner', null), WH);

    expect(items.map((i) => i.id)).toEqual(['g-x', 'g-y']);
    expect(admin.itemQueries).toHaveLength(0);
  });

  it('skips the check when the last hide is older than the entry\'s read, less 30 s', async () => {
    const admin = makeFilteringAdmin([shown('g-x')]);
    createAdminClientMock.mockReturnValue(admin.client);
    cachedEntry(['g-x'], T0);

    await loadCatalogItems(viewerWith('owner', iso(T0 - 30_001)), WH);
    expect(admin.itemQueries).toHaveLength(0);

    // At the edge of the margin it looks.
    cachedEntry(['g-x'], T0);
    await loadCatalogItems(viewerWith('owner', iso(T0 - 30_000)), WH);
    expect(admin.itemQueries).toHaveLength(1);
  });

  /** An entry that answers only when released, to see what starts first. */
  function heldEntry(ids: string[], readStartedAt: number) {
    const held: { release?: () => void } = {};
    vi.mocked(unstable_cache).mockImplementationOnce((() => () =>
      new Promise((resolve) => {
        held.release = () => resolve({ rows: ids.map(card), readStartedAt });
      })) as never);
    return held;
  }

  it('after a recent hide, the overlay read starts together with the cached read, not after it (review F3)', async () => {
    const now = T0 + 10_000;
    vi.setSystemTime(now);
    const admin = makeFilteringAdmin([shown('g-x'), hiddenAt('g-y', T0 + 5_000)]);
    createAdminClientMock.mockReturnValue(admin.client);
    const held = heldEntry(['g-x', 'g-y'], T0);

    const loading = loadCatalogItems(viewerWith('owner', iso(T0 + 5_000)), WH);
    await vi.waitFor(() => expect(held.release).toBeDefined());
    // The cached read has not answered, and the overlay is already asked.
    await vi.waitFor(() => expect(admin.itemQueries).toHaveLength(1));
    // From two minutes before the load began (vi.waitFor moves the fake
    // clock in 50 ms steps while it polls, so allow those).
    const gte = admin.itemQueries[0]!.find(([m]) => m === 'gte')![1] as [string, string];
    expect(gte[0]).toBe('order_catalog_visibility_changed_at');
    expect(Date.parse(gte[1]) - (now - 120_000)).toBeGreaterThanOrEqual(0);
    expect(Date.parse(gte[1]) - (now - 120_000)).toBeLessThan(1_000);
    held.release!();

    expect((await loading).map((i) => i.id)).toEqual(['g-x']);
    // The early read covered the entry (read at T0, after now - 2 min + 30 s):
    // no second query.
    expect(admin.itemQueries).toHaveLength(1);
  });

  it('an entry read before the early bound falls back to the serial overlay from its own read time', async () => {
    const now = T0 + 10_000;
    vi.setSystemTime(now);
    const readStartedAt = T0 - 200_000;
    const admin = makeFilteringAdmin([shown('g-x'), hiddenAt('g-y', T0 - 150_000)]);
    createAdminClientMock.mockReturnValue(admin.client);
    cachedEntry(['g-x', 'g-y'], readStartedAt);

    const items = await loadCatalogItems(viewerWith('owner', iso(T0 + 5_000)), WH);

    expect(items.map((i) => i.id)).toEqual(['g-x']);
    expect(admin.itemQueries).toHaveLength(2);
    expect(admin.itemQueries[1]).toContainEqual([
      'gte',
      ['order_catalog_visibility_changed_at', iso(readStartedAt - 30_000)],
    ]);
  });

  it('no early read when the organization never hid anything or its last hide is older than two minutes', async () => {
    vi.setSystemTime(T0 + 10_000);
    const admin = makeFilteringAdmin([shown('g-x')]);
    createAdminClientMock.mockReturnValue(admin.client);

    cachedEntry(['g-x'], T0);
    await loadCatalogItems(viewerWith('owner', null), WH);
    expect(admin.itemQueries).toHaveLength(0);

    // A hide 2 min 1 s ago, and an entry read after it: nothing to look for.
    cachedEntry(['g-x'], T0);
    await loadCatalogItems(viewerWith('owner', iso(T0 + 10_000 - 121_000)), WH);
    expect(admin.itemQueries).toHaveLength(0);
  });

  it('a failed early read fails the catalog closed too', async () => {
    vi.setSystemTime(T0 + 10_000);
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: null, error: { message: 'canceling statement' } },
    });
    createAdminClientMock.mockReturnValue(stub.client);
    cachedEntry(['g-x'], T0);

    await expect(loadCatalogItems(viewerWith('owner', iso(T0 + 5_000)), WH)).rejects.toThrow(
      /recently hidden read failed/,
    );
  });

  it('a failed check fails the catalog closed, never offering a list that might hold a hidden item', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: null, error: { message: 'canceling statement' } },
    });
    createAdminClientMock.mockReturnValue(stub.client);
    cachedEntry(['g-x'], T0);

    await expect(loadCatalogItems(viewerWith('owner', iso(T0)), WH)).rejects.toThrow(
      /recently hidden read failed/,
    );
  });

  it('the entry is per organization: tagged for a Show or Hide to expire, and its read time taken before reading', async () => {
    const admin = makeFilteringAdmin([shown('g-x')]);
    createAdminClientMock.mockReturnValue(admin.client);
    const before = Date.now();

    await loadCatalogItems(viewer('owner'), WH);

    const call = vi.mocked(unstable_cache).mock.calls.at(-1)!;
    expect(call[1]).toEqual(['orders-new-v2-catalog-v4']);
    expect(call[2]).toEqual({
      revalidate: 60,
      // The organization's tag and, since the review fix round (F1), the
      // organization's tag for this warehouse, which a Show or Hide expires
      // for exactly the warehouses it touched.
      tags: ['orders-new-v2-catalog', `orders-new-v2-catalog:${ORG}`, `orders-new-v2-catalog:${ORG}:${WH}`],
    });
    // The list the write-site tests check their expiries against.
    expect((call[2] as { tags: string[] }).tags).toEqual(catalogEntryTags(ORG, WH));
    // The wrapped callback answers { rows, readStartedAt }.
    const value = (await (call[0] as (...a: string[]) => Promise<unknown>)(
      ORG,
      WH,
      FULL_CATALOG_SCOPE_KEY,
    )) as { rows: Array<{ id: string }>; readStartedAt: number };
    expect(value.rows.map((r) => r.id)).toEqual(['g-x']);
    expect(value.readStartedAt).toBeGreaterThanOrEqual(before);
    expect(value.readStartedAt).toBeLessThanOrEqual(Date.now());
  });

  it('aisles and counts are built without the hidden size (design 11.1 row 7)', async () => {
    // Hide XS, leave S and M: the bundle's cards and its aisle count shrink.
    const admin = makeFilteringAdmin([
      { ...shown('x-xs'), order_catalog_visible: false, order_catalog_visibility_changed_at: iso(T0) },
      shown('x-s'),
      shown('x-m'),
    ]);
    createAdminClientMock.mockReturnValue(admin.client);

    const bundle = await loadCatalogBundle(viewer('owner'), WH);

    expect(bundle.items.map((i) => i.id).sort()).toEqual(['x-m', 'x-s']);
    const total = bundle.aisles.reduce((n, a) => n + a.itemCount, 0);
    expect(total).toBe(2);
  });

  it('a hidden item never enters a fresh entry (the items read filters it)', async () => {
    const admin = makeFilteringAdmin([shown('g-x'), hiddenAt('g-y', T0 - 3_600_000)]);
    createAdminClientMock.mockReturnValue(admin.client);

    const items = await loadCatalogItems(viewer('owner'), WH);

    expect(items.map((i) => i.id)).toEqual(['g-x']);
  });
});
