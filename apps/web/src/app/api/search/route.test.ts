import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AUTHENTICATOR_SET_UP_OWED_COPY,
  ROLE_PERMISSIONS,
  type ModuleId,
  type Permission,
  type Role,
} from '@stockpilot/core';

import { withApiContext } from '@/lib/auth/api-context';
import { getWarehouseAccess } from '@/lib/auth/warehouse';
import { makeSupabaseStub } from '@/test/supabase-mock';

import { GET } from './route';

vi.mock('@/lib/auth/api-context', () => ({
  withApiContext: vi.fn(),
}));

vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(),
}));

const ALL_ACCESS = {
  readableIds: ['wh-1', 'wh-2'],
  writableIds: ['wh-1', 'wh-2'],
  hasAllAccess: true,
  primaryWarehouseId: 'wh-1',
};

function buildCtx(client: unknown) {
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'admin' as const,
    supabase: client as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(),
  };
}

describe('GET /api/search', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns 401 when there is no auth context', async () => {
    vi.mocked(withApiContext).mockResolvedValueOnce(null);
    const res = await GET(new Request('https://test.local/api/search?q=foo'));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'unauthorized' });
  });

  it('a member who must set up an authenticator first is refused, and nothing is searched', async () => {
    const stub = makeSupabaseStub({});
    vi.mocked(withApiContext).mockResolvedValueOnce({
      ...buildCtx(stub.client),
      mfaRequired: true,
      mfaSatisfied: false,
      mfaEnrolled: false,
    });

    const res = await GET(new Request('https://test.local/api/search?q=kettle'));
    expect(res.status).toBe(403);
    // The answer every API read gives such a member (server/lib/api-read-context.ts).
    expect(await res.json()).toEqual({
      error: 'forbidden',
      message: AUTHENTICATOR_SET_UP_OWED_COPY,
      details: { reason: 'mfa_required' },
    });
    expect(stub.fromCalls).toEqual([]);
    expect(getWarehouseAccess).not.toHaveBeenCalled();
  });

  it('a requirement that is not met by an account with an authenticator keeps the route own refusal', async () => {
    const stub = makeSupabaseStub({});
    vi.mocked(withApiContext).mockResolvedValueOnce({
      ...buildCtx(stub.client),
      mfaRequired: true,
      mfaSatisfied: false,
      mfaEnrolled: true,
    });

    const res = await GET(new Request('https://test.local/api/search?q=kettle'));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'mfa_required' });
    expect(stub.fromCalls).toEqual([]);
    expect(getWarehouseAccess).not.toHaveBeenCalled();
  });

  it('a requirement that is met searches as usual', async () => {
    const stub = makeSupabaseStub({});
    vi.mocked(withApiContext).mockResolvedValueOnce({
      ...buildCtx(stub.client),
      mfaRequired: true,
      mfaSatisfied: true,
      mfaEnrolled: true,
    });
    vi.mocked(getWarehouseAccess).mockResolvedValueOnce(ALL_ACCESS);

    const res = await GET(new Request('https://test.local/api/search?q=kettle'));
    expect(res.status).toBe(200);
    expect(stub.fromCalls.length).toBeGreaterThan(0);
  });

  it('returns empty arrays when q is shorter than 2 chars', async () => {
    const stub = makeSupabaseStub({});
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx(stub.client));
    vi.mocked(getWarehouseAccess).mockResolvedValueOnce(ALL_ACCESS);

    const res = await GET(new Request('https://test.local/api/search?q=a'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [], purchaseOrders: [], suppliers: [] });
    // Critical: short queries must not hit the DB at all.
    expect(stub.fromCalls).toEqual([]);
  });

  it('builds the items OR query with name/sku/barcode ilike clauses', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': {
        data: [
          { id: 'i-1', name: 'Widget', sku: 'W-1', quantity_on_hand: 10, warehouse_id: 'wh-1' },
        ],
        error: null,
      },
      'purchase_orders.select': { data: [], error: null },
      'suppliers.select': { data: [], error: null },
    });
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx(stub.client));
    vi.mocked(getWarehouseAccess).mockResolvedValueOnce(ALL_ACCESS);

    const res = await GET(new Request('https://test.local/api/search?q=foo'));
    expect(res.status).toBe(200);

    const itemsArgs = stub.chainArgs.get('inventory_items.select') ?? [];
    const orCall = itemsArgs.find(
      (args) => typeof args[0] === 'string' && (args[0] as string).startsWith('name.ilike'),
    );
    expect(orCall?.[0]).toBe('name.ilike.%foo%,sku.ilike.%foo%,barcode.ilike.%foo%');

    const body = await res.json();
    // No item_images stub seeded → imageUrl/previewUrl fall through to null.
    expect(body.items).toEqual([
      { id: 'i-1', name: 'Widget', sku: 'W-1', quantity: 10, imageUrl: null, previewUrl: null },
    ]);
  });

  it('hits suppliers + purchase_orders branches and returns mapped shape', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [], error: null },
      'purchase_orders.select': {
        data: [
          {
            id: 'po-1',
            po_number: 'PO-FOO-1',
            status: 'open',
            supplier_id: 's-1',
            warehouse_id: 'wh-1',
          },
        ],
        error: null,
      },
      'suppliers.select': {
        data: [{ id: 's-1', name: 'FooCo' }],
        error: null,
      },
    });
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx(stub.client));
    vi.mocked(getWarehouseAccess).mockResolvedValueOnce(ALL_ACCESS);

    const res = await GET(new Request('https://test.local/api/search?q=foo'));
    expect(res.status).toBe(200);
    expect(stub.fromCalls).toEqual(
      expect.arrayContaining(['inventory_items', 'purchase_orders', 'suppliers']),
    );

    const body = await res.json();
    expect(body.purchaseOrders).toEqual([{ id: 'po-1', poNumber: 'PO-FOO-1', status: 'open' }]);
    expect(body.suppliers).toEqual([{ id: 's-1', name: 'FooCo' }]);
  });

  it('narrows items + purchase_orders queries by readableIds when not hasAllAccess', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [], error: null },
      'purchase_orders.select': { data: [], error: null },
      'suppliers.select': { data: [], error: null },
    });
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx(stub.client));
    vi.mocked(getWarehouseAccess).mockResolvedValueOnce({
      readableIds: ['wh-9'],
      writableIds: ['wh-9'],
      hasAllAccess: false,
      primaryWarehouseId: 'wh-9',
    });

    const res = await GET(new Request('https://test.local/api/search?q=foo'));
    expect(res.status).toBe(200);

    const itemsChain = stub.chains.get('inventory_items.select') ?? [];
    expect(itemsChain).toContain('in');
    const itemsArgs = stub.chainArgs.get('inventory_items.select') ?? [];
    const itemsInCall = itemsArgs.find((args) => args[0] === 'warehouse_id');
    expect(itemsInCall?.[1]).toEqual(['wh-9']);

    const poChain = stub.chains.get('purchase_orders.select') ?? [];
    expect(poChain).toContain('in');

    const supChain = stub.chains.get('suppliers.select') ?? [];
    // Suppliers are org-scoped; never narrowed by readableIds.
    expect(supChain).not.toContain('in');
  });

  it('a warehouse-scoped user who can read NO warehouse gets no items and no POs (fail closed)', async () => {
    // It used to DROP the filter here and lean on row level security alone.
    const stub = makeSupabaseStub({
      'inventory_items.select': {
        data: [
          { id: 'i-1', name: 'Widget', sku: 'W-1', quantity_on_hand: 1, warehouse_id: 'wh-1' },
        ],
        error: null,
      },
      'purchase_orders.select': {
        data: [{ id: 'po-1', po_number: 'PO-FOO-1', status: 'open' }],
        error: null,
      },
      'suppliers.select': { data: [], error: null },
    });
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx(stub.client));
    vi.mocked(getWarehouseAccess).mockResolvedValueOnce({
      readableIds: [],
      writableIds: [],
      hasAllAccess: false,
      primaryWarehouseId: null,
    });

    const res = await GET(new Request('https://test.local/api/search?q=foo'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.items).toEqual([]);
    expect(body.purchaseOrders).toEqual([]);
  });

  it('POs reach a warehouse through their destination — purchase_orders has no warehouse_id column', async () => {
    // Every PO search failed in Postgres from 2026-05 to 2026-09-22 because
    // this route asked purchase_orders for a column it does not have.
    const all = makeSupabaseStub({
      'inventory_items.select': { data: [], error: null },
      'purchase_orders.select': { data: [], error: null },
      'suppliers.select': { data: [], error: null },
    });
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx(all.client));
    vi.mocked(getWarehouseAccess).mockResolvedValueOnce(ALL_ACCESS);
    await GET(new Request('https://test.local/api/search?q=foo'));
    const allSelect = String((all.chainArgs.get('purchase_orders.select') ?? [])[0]?.[0]);
    expect(allSelect).not.toMatch(/(^|,\s*)warehouse_id/);

    const scoped = makeSupabaseStub({
      'inventory_items.select': { data: [], error: null },
      'purchase_orders.select': { data: [], error: null },
      'suppliers.select': { data: [], error: null },
    });
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx(scoped.client));
    vi.mocked(getWarehouseAccess).mockResolvedValueOnce({
      readableIds: ['wh-9'],
      writableIds: ['wh-9'],
      hasAllAccess: false,
      primaryWarehouseId: 'wh-9',
    });
    await GET(new Request('https://test.local/api/search?q=foo'));
    const poArgs = scoped.chainArgs.get('purchase_orders.select') ?? [];
    const select = String(poArgs[0]?.[0]);
    expect(select).not.toMatch(/(^|,\s*)warehouse_id/);
    expect(select).toContain('destination:locations!destination_location_id!inner (warehouse_id)');
    expect(poArgs.find((a) => a[0] === 'destination.warehouse_id')?.[1]).toEqual(['wh-9']);
    expect(poArgs.find((a) => a[0] === 'warehouse_id')).toBeUndefined();
  });

  it('a failed group is logged with its code, and still comes back empty', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [], error: null },
      'purchase_orders.select': {
        data: null,
        error: { code: '42703', message: 'column does not exist' },
      },
      'suppliers.select': { data: [], error: null },
    });
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx(stub.client));
    vi.mocked(getWarehouseAccess).mockResolvedValueOnce(ALL_ACCESS);
    const res = await GET(new Request('https://test.local/api/search?q=foo'));
    expect((await res.json()).purchaseOrders).toEqual([]);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('purchaseOrders query failed: 42703');
    expect(logged).not.toContain('column does not exist');
  });

  it('strips % , ( ) characters from the query input', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [], error: null },
      'purchase_orders.select': { data: [], error: null },
      'suppliers.select': { data: [], error: null },
    });
    vi.mocked(withApiContext).mockResolvedValueOnce(buildCtx(stub.client));
    vi.mocked(getWarehouseAccess).mockResolvedValueOnce(ALL_ACCESS);

    const res = await GET(new Request('https://test.local/api/search?q=%25foo,(bar)'));
    expect(res.status).toBe(200);

    const itemsArgs = stub.chainArgs.get('inventory_items.select') ?? [];
    const orCall = itemsArgs.find(
      (args) => typeof args[0] === 'string' && (args[0] as string).startsWith('name.ilike'),
    );
    // URL decode -> "%foo,(bar)", then strip [%,()] -> "foobar".
    expect(orCall?.[0]).toBe('name.ilike.%foobar%,sku.ilike.%foobar%,barcode.ilike.%foobar%');
  });
});

/**
 * Each group of the answer asks the permission of the page its results open:
 * items the Items page's (items:read), suppliers the Suppliers page's
 * (suppliers:read). A member without one gets that group empty, as a member
 * with no warehouse gets no items; the other groups are unchanged.
 */
describe('GET /api/search: a group asks the permission its page asks', () => {
  const ROLES: Role[] = ['owner', 'admin', 'manager', 'staff', 'viewer'];
  const without = (role: Role, ...taken: Permission[]) =>
    new Set<Permission>(ROLE_PERMISSIONS[role].filter((p) => !taken.includes(p)));

  const seeded = () =>
    makeSupabaseStub({
      'inventory_items.select': {
        data: [
          { id: 'i-1', name: 'Sample kettle', sku: 'K-1', quantity_on_hand: 3, warehouse_id: 'wh-1' },
        ],
        error: null,
      },
      'purchase_orders.select': {
        data: [{ id: 'po-1', po_number: 'PO-KET-1', status: 'open' }],
        error: null,
      },
      'suppliers.select': { data: [{ id: 's-1', name: 'Kettle Supply Co' }], error: null },
      'warehouses.select': { data: [{ id: 'wh-1', name: 'Kettle Yard' }], error: null },
    });

  const ITEMS = [
    { id: 'i-1', name: 'Sample kettle', sku: 'K-1', quantity: 3, imageUrl: null, previewUrl: null },
  ];
  const PURCHASE_ORDERS = [{ id: 'po-1', poNumber: 'PO-KET-1', status: 'open' }];
  const SUPPLIERS = [{ id: 's-1', name: 'Kettle Supply Co' }];
  const WAREHOUSES = [{ id: 'wh-1', name: 'Kettle Yard' }];

  async function search(role: Role, permissions: Set<Permission>) {
    const stub = seeded();
    vi.mocked(withApiContext).mockResolvedValueOnce({
      ...buildCtx(stub.client),
      role,
      permissions,
    } as never);
    vi.mocked(getWarehouseAccess).mockResolvedValueOnce(ALL_ACCESS);
    const res = await GET(new Request('https://test.local/api/search?q=kettle'));
    return { res, stub, body: await res.json() };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(ROLES)('a %s with the role defaults gets every group, as before', async (role) => {
    const { res, body } = await search(role, new Set(ROLE_PERMISSIONS[role]));
    expect(res.status).toBe(200);
    expect(body).toEqual({
      items: ITEMS,
      purchaseOrders: PURCHASE_ORDERS,
      suppliers: SUPPLIERS,
      warehouses: WAREHOUSES,
    });
  });

  it.each(ROLES.filter((r) => r !== 'owner'))(
    'a %s without items:read gets no items; the other groups are unchanged',
    async (role) => {
      const { res, stub, body } = await search(role, without(role, 'items:read'));
      expect(res.status).toBe(200);
      expect(body).toEqual({
        items: [],
        purchaseOrders: PURCHASE_ORDERS,
        suppliers: SUPPLIERS,
        warehouses: WAREHOUSES,
      });
      expect(stub.fromCalls).not.toContain('inventory_items');
      expect(stub.fromCalls).not.toContain('item_images');
    },
  );

  it.each(ROLES.filter((r) => r !== 'owner'))(
    'a %s without suppliers:read gets no suppliers; the other groups are unchanged',
    async (role) => {
      const { res, stub, body } = await search(role, without(role, 'suppliers:read'));
      expect(res.status).toBe(200);
      expect(body).toEqual({
        items: ITEMS,
        purchaseOrders: PURCHASE_ORDERS,
        suppliers: [],
        warehouses: WAREHOUSES,
      });
      expect(stub.fromCalls).not.toContain('suppliers');
    },
  );

  it('a member without either gets neither', async () => {
    const { body, stub } = await search('staff', without('staff', 'items:read', 'suppliers:read'));
    expect(body).toEqual({
      items: [],
      purchaseOrders: PURCHASE_ORDERS,
      suppliers: [],
      warehouses: WAREHOUSES,
    });
    expect(stub.fromCalls).toEqual(expect.arrayContaining(['purchase_orders', 'warehouses']));
  });
});
