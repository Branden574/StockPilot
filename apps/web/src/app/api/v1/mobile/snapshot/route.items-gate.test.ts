import { NextRequest } from 'next/server';
import { ROLE_PERMISSIONS } from '@stockpilot/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { withApiContext } from '@/lib/auth/api-context';
import { getWarehouseAccess } from '@/lib/auth/warehouse';

import { GET } from './route';

/**
 * The snapshot's items follow the View items permission. A member who holds
 * neither items:read nor a kit permission gets HTTP 200 with the same answer
 * and an empty items list, and no item is read for them; a member who holds a
 * kit permission keeps the items (the kit screen names its components from
 * them).
 */

vi.mock('@/lib/auth/api-context', () => ({ withApiContext: vi.fn() }));
vi.mock('@/lib/auth/warehouse', () => ({ getWarehouseAccess: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, resetAt: Date.now() + 60_000 })),
}));

interface Query {
  table: string;
  select: string;
  sent: boolean;
}
const queries: Query[] = [];

const ITEM_ROW = {
  id: 'i-1',
  sku: 'SKU-1',
  name: 'Sample item',
  barcode: null,
  quantity_on_hand: 5,
  unit_cost: 2,
  warehouse_id: 'wh1',
  item_type: 'general',
  is_bundle: false,
  updated_at: '2026-11-01T09:00:00.000Z',
};
const ITEM_SENT = {
  id: 'i-1',
  sku: 'SKU-1',
  name: 'Sample item',
  barcode: null,
  quantityOnHand: 5,
  unitCost: 2,
  warehouseId: 'wh1',
  itemType: 'general',
};

function respond(q: Query): { data: unknown; error: unknown } {
  if (q.table === 'warehouses') return { data: [{ id: 'wh1', name: 'Main' }], error: null };
  if (q.table === 'inventory_items') {
    if (q.select.includes('sku')) return { data: [ITEM_ROW], error: null };
    return { data: [{ id: 'i-1' }, { id: 'i-2' }], error: null };
  }
  return { data: [], error: null };
}

function makeClient() {
  return {
    from(table: string) {
      const q: Query = { table, select: '', sent: false };
      queries.push(q);
      const proxy: Record<string, unknown> = new Proxy(
        {},
        {
          get(_t, prop: string) {
            if (prop === 'then') {
              return (resolve: (v: unknown) => unknown) => {
                q.sent = true;
                return Promise.resolve(resolve(respond(q)));
              };
            }
            return (...args: unknown[]) => {
              if (prop === 'select') q.select = String(args[0] ?? '');
              return proxy;
            };
          },
        },
      );
      return proxy as never;
    },
  };
}

const ROLES = ['owner', 'admin', 'manager', 'staff', 'viewer'] as const;
const MODULES = ['inventory', 'cycle_counts', 'bundles', 'purchase_orders'];

async function pull(
  role: (typeof ROLES)[number],
  permissions: readonly string[],
  qs = '',
  modules: string[] = MODULES,
) {
  queries.length = 0;
  vi.mocked(withApiContext).mockResolvedValue({
    organizationId: 'org-1',
    userId: 'u-1',
    role,
    permissions: new Set(permissions),
    enabledModules: new Set(modules),
    supabase: makeClient(),
  } as never);
  const res = await GET(new NextRequest(`http://localhost/api/v1/mobile/snapshot${qs}`));
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

const itemsRead = () => queries.some((q) => q.table === 'inventory_items' && q.sent);
const without = (list: readonly string[], drop: string) => list.filter((v) => v !== drop);
const SINCE = '?since=2026-11-01T08:00:00.000Z';

beforeEach(() => {
  queries.length = 0;
  vi.clearAllMocks();
  vi.mocked(getWarehouseAccess).mockResolvedValue({
    readableIds: ['wh1'],
    writableIds: ['wh1'],
    hasAllAccess: false,
    primaryWarehouseId: 'wh1',
  } as never);
});

describe('the snapshot items follow the View items permission', () => {
  it.each(ROLES)('the default %s role holds items:read and gets the items as before', async (role) => {
    expect(ROLE_PERMISSIONS[role]).toContain('items:read');
    const body = await pull(role, ROLE_PERMISSIONS[role]);
    expect(body.items).toEqual([ITEM_SENT]);
    expect(itemsRead()).toBe(true);
  });

  it('a delta pull for a default member still carries the items and the removal list', async () => {
    const body = await pull('staff', ROLE_PERMISSIONS.staff, SINCE);
    expect(body.items).toEqual([ITEM_SENT]);
    expect(body.removedItemIds).toEqual(['i-2']);
  });

  it.each([
    ['a full pull', ''],
    ['a delta pull', SINCE],
  ])(
    'a member without items:read or a kit permission gets 200, an empty items list and no item read on %s',
    async (_l, qs) => {
      const body = await pull('viewer', without(ROLE_PERMISSIONS.viewer, 'items:read'), qs);
      expect(body.items).toEqual([]);
      expect(body.removedItemIds).toBeUndefined();
      expect(itemsRead()).toBe(false);
      // Everything else in the answer is unchanged.
      expect(body.warehouses).toEqual([{ id: 'wh1', name: 'Main' }]);
      expect(body.permissions).toBeDefined();
      expect(body.serverTime).toBeDefined();
    },
  );

  it.each([['bundles:read'], ['bundles:distribute'], ['bundles:manage']])(
    'a member with %s and no items:read still gets the items',
    async (perm) => {
      const perms = [
        ...without(ROLE_PERMISSIONS.staff, 'items:read').filter((p) => !p.startsWith('bundles:')),
        perm,
      ];
      const full = await pull('staff', perms);
      expect(full.items).toEqual([ITEM_SENT]);
      const delta = await pull('staff', perms, SINCE);
      expect(delta.items).toEqual([ITEM_SENT]);
    },
  );

  it('a kit permission with the kits module off does not keep the items without items:read', async () => {
    const body = await pull(
      'staff',
      without(ROLE_PERMISSIONS.staff, 'items:read'),
      '',
      without(MODULES, 'bundles'),
    );
    expect(body.items).toEqual([]);
    expect(itemsRead()).toBe(false);
  });
});
