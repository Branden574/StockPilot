import { NextRequest } from 'next/server';
import { vi } from 'vitest';

import { withApiContext } from '@/lib/auth/api-context';
import { getWarehouseAccess } from '@/lib/auth/warehouse';
import { servedLikePostgrest, type MockCall } from '@/test/supabase-mock';

/**
 * A made-up world for the snapshot route's tests: tables of rows answered the
 * way the data API answers (servedLikePostgrest applies each read's own
 * filters, order and window), every read recorded with its chain.
 */

export const MODULES = ['inventory', 'cycle_counts', 'bundles', 'purchase_orders'];

/** The nth made-up item id: ids sort in the order of n. */
export const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export function itemRow(n: number, extra: Record<string, unknown> = {}) {
  return {
    id: uid(n),
    organization_id: 'org-1',
    sku: `SKU-${n}`,
    name: `Sample item ${n}`,
    barcode: null,
    quantity_on_hand: n,
    unit_cost: 2,
    warehouse_id: 'wh1',
    item_type: 'general',
    is_bundle: false,
    status: 'active',
    deleted_at: null,
    updated_at: '2026-11-01T09:00:00.000Z',
    ...extra,
  };
}

export function itemSent(n: number, extra: Record<string, unknown> = {}) {
  return {
    id: uid(n),
    sku: `SKU-${n}`,
    name: `Sample item ${n}`,
    barcode: null,
    quantityOnHand: n,
    unitCost: 2,
    warehouseId: 'wh1',
    itemType: 'general',
    ...extra,
  };
}

export interface Recorded {
  call: MockCall;
  sent: boolean;
}

export interface World {
  tables: Record<string, Array<Record<string, unknown>>>;
  /** Every read the route built, in order, with whether it was sent. */
  reads: Recorded[];
  /** Fail the read of this table (a returned error). */
  failTable?: string;
}

export function makeWorld(tables: World['tables']): World {
  return { tables, reads: [] };
}

function clientFor(world: World) {
  return {
    from(table: string) {
      const call: MockCall = { table, op: 'select', methods: [], args: [] };
      const rec: Recorded = { call, sent: false };
      world.reads.push(rec);
      const proxy: Record<string, unknown> = new Proxy(
        {},
        {
          get(_t, prop: string) {
            if (prop === 'then') {
              return (resolve: (v: unknown) => unknown) => {
                rec.sent = true;
                if (world.failTable === table) {
                  return Promise.resolve(
                    resolve({ data: null, error: { message: 'boom', code: 'PGRST999' } }),
                  );
                }
                const rows = world.tables[table] ?? [];
                return Promise.resolve(resolve(servedLikePostgrest(rows)(call)));
              };
            }
            return (...args: unknown[]) => {
              call.methods.push(prop);
              call.args.push(args);
              return proxy;
            };
          },
        },
      );
      return proxy as never;
    },
  };
}

export interface Who {
  role?: 'owner' | 'admin' | 'manager' | 'staff' | 'viewer';
  /** The member's effective permissions (the test names them; the route's own rules decide the rest). */
  permissions?: readonly string[];
  modules?: string[] | Set<string>;
  /** Readable warehouses for a scoped member (staff and viewer). */
  readable?: string[];
  mfaRequired?: boolean;
  noPermissions?: boolean;
  noContext?: boolean;
  unreadableAccess?: boolean;
}

export async function request(world: World, qs = '', who: Who = {}) {
  const role = who.role ?? 'owner';
  const readable = who.readable ?? ['wh1'];
  vi.mocked(getWarehouseAccess).mockResolvedValue({
    readableIds: readable,
    writableIds: readable,
    hasAllAccess: false,
    primaryWarehouseId: readable[0] ?? null,
    unreadable: who.unreadableAccess === true,
  } as never);
  vi.mocked(withApiContext).mockResolvedValue(
    who.noContext
      ? null
      : ({
          organizationId: 'org-1',
          userId: 'u-1',
          role,
          permissions: who.noPermissions
            ? undefined
            : new Set(who.permissions ?? []),
          enabledModules: who.modules instanceof Set ? who.modules : new Set(who.modules ?? MODULES),
          mfaRequired: who.mfaRequired === true,
          mfaSatisfied: false,
          mfaEnrolled: false,
          supabase: clientFor(world),
        } as never),
  );
  const { GET } = await import('./route');
  return GET(new NextRequest(`http://localhost/api/v1/mobile/snapshot${qs}`));
}

export const sentReads = (world: World) => world.reads.filter((r) => r.sent);
export const sentTables = (world: World) => sentReads(world).map((r) => r.call.table);
export const itemReads = (world: World) =>
  sentReads(world).filter((r) => r.call.table === 'inventory_items');
