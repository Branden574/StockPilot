import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext as makeBaseServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({
    readableIds: ['wh-a'],
    writableIds: ['wh-a'],
    hasAllAccess: true,
    primaryWarehouseId: 'wh-a',
  })),
  assertWarehouseAccess: vi.fn(),
  forcedWarehouseId: vi.fn(async () => null),
  ForbiddenError: class ForbiddenError extends Error {
    readonly code = 'forbidden' as const;
  },
}));
// The keep-check reads every purchase order line of the organization as the
// service role (a member's own reads see only their warehouses); the tests
// hand it the same stub the service context holds.
const keepCheckAdmin = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => keepCheckAdmin.client }));
vi.mock('./audit', () => ({
  audit: vi.fn(async () => {}),
  auditMany: vi.fn(async (rows: readonly unknown[]) => ({ written: rows.length, lost: 0 })),
}));
vi.mock('./integration-events', () => ({ dispatchEvent: vi.fn(async () => undefined) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('./item-images', () => ({
  ItemImagesService: class {
    async primaryImagesWithThumbsForItems() {
      return new Map();
    }
  },
}));

import { reportError } from '@/lib/error-reporter';

import { audit, auditMany } from './audit';
import { PurchaseOrdersService } from './purchase-orders';
function makeServiceContext(...args: Parameters<typeof makeBaseServiceContext>) {
  keepCheckAdmin.client = args[0];
  return makeBaseServiceContext(...args);
}


/**
 * Cancelling a PO archives the catalog items it auto-created that were never
 * used. "Never used" is decided by ONE read of every PO line referencing them
 * (received history, or a live PO still expecting them). That read's error
 * used to be discarded: a failed read looked like "no lines at all" and
 * archived items with real receipt history or a pending order.
 */

beforeEach(() => vi.clearAllMocks());

function stubFor(
  keepCheck: { data: unknown; error: { message: string } | null },
  archived: Array<{ id: string; name: string }> = [{ id: 'item-new', name: 'Never used' }],
) {
  let poItemsReads = 0;
  return makeSupabaseStub({
    'purchase_orders.select': {
      data: { id: 'po-1', po_number: 'PO-1', status: 'ordered', total: 10, destination: null },
      error: null,
    },
    // 1st read: get()'s lines; 2nd: the keep-check.
    'purchase_order_items.select': () => {
      poItemsReads += 1;
      return poItemsReads === 1 ? { data: [], error: null } : keepCheck;
    },
    'purchase_orders.update': { data: { id: 'po-1' }, error: null },
    'inventory_items.select': {
      data: [
        { id: 'item-new', name: 'Never used' },
        { id: 'item-received', name: 'Received on another PO' },
      ],
      error: null,
    },
    'inventory_items.update': { data: archived, error: null },
  });
}

// The archive rows go through the batched writer (auditMany); audit() is
// never called once per archived item.
const archivedAudits = () => {
  const perItem = vi
    .mocked(audit)
    .mock.calls.map((c) => c[0] as { event?: string })
    .filter((a) => a.event === 'inventory.item.archived');
  expect(perItem).toEqual([]);
  return vi
    .mocked(auditMany)
    .mock.calls.flatMap((c) => c[0] as Array<{ event?: string; entityId?: string }>)
    .filter((a) => a.event === 'inventory.item.archived');
};

describe('PurchaseOrdersService.updateStatus(cancelled) — orphaned custom items', () => {
  it('archives only the item with no receipt history and no live PO', async () => {
    const stub = stubFor({
      data: [{ item_id: 'item-received', quantity_received: 3, po: { status: 'received' } }],
      error: null,
    });
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client) as never);

    await svc.updateStatus('po-1', 'cancelled');

    const updateArgs = (stub.chainArgsAll.get('inventory_items.update') ?? []).flat(Infinity);
    expect(updateArgs).toContain('item-new');
    expect(updateArgs).not.toContain('item-received');
    expect(archivedAudits().map((a) => a.entityId)).toEqual(['item-new']);
  });

  it('keeps an item whose line sits on a purchase order the canceller cannot read (left embed, po null)', async () => {
    // Purchase orders are read through purchase_orders_select alone, so a
    // writer limited to some warehouses does not see another warehouse's
    // purchase order, while its lines stay readable: the line comes back with
    // po null (a LEFT embed) and keeps its item.
    const stub = stubFor(
      {
        data: [
          { item_id: 'item-new', quantity_received: 0, po: null },
          { item_id: 'item-received', quantity_received: 0, po: { status: 'cancelled' } },
        ],
        error: null,
      },
      [{ id: 'item-received', name: 'Received on another PO' }],
    );
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client) as never);

    await svc.updateStatus('po-1', 'cancelled');

    const keepCheckSelects = (stub.chainArgsAll.get('purchase_order_items.select') ?? [])
      .slice(1)
      .map((chain) => chain[0]?.[0]);
    expect(keepCheckSelects).toEqual(['item_id, quantity_received, po:purchase_orders(status)']);
    const updateArgs = (stub.chainArgsAll.get('inventory_items.update') ?? []).flat(Infinity);
    expect(updateArgs).not.toContain('item-new');
    expect(updateArgs).toContain('item-received');
    expect(archivedAudits().map((a) => a.entityId)).toEqual(['item-received']);
  });

  it('reads the keep-check as the service role: a line the canceller cannot see still keeps its item', async () => {
    // The canceller's own reads return no line of another warehouse's purchase
    // order (lines follow the purchase order); the service-role read sees it.
    const member = stubFor({ data: [], error: null });
    const admin = makeSupabaseStub({
      'purchase_order_items.select': {
        data: [{ item_id: 'item-new', quantity_received: 0, po: { status: 'ordered' } }],
        error: null,
      },
    });
    const svc = new PurchaseOrdersService(makeServiceContext(member.client) as never);
    keepCheckAdmin.client = admin.client;

    await svc.updateStatus('po-1', 'cancelled');

    const adminSelects = (admin.chainArgsAll.get('purchase_order_items.select') ?? []).map((chain) => chain[0]?.[0]);
    expect(adminSelects).toEqual(['item_id, quantity_received, po:purchase_orders(status)']);
    const updateArgs = (member.chainArgsAll.get('inventory_items.update') ?? []).flat(Infinity);
    expect(updateArgs).not.toContain('item-new');
  });

  it('archives NOTHING when the keep-check read fails, and the cancel still lands', async () => {
    const stub = stubFor({
      data: null,
      error: { message: 'canceling statement due to statement timeout' },
    });
    const svc = new PurchaseOrdersService(makeServiceContext(stub.client) as never);

    await svc.updateStatus('po-1', 'cancelled');

    // The status change itself committed before the cleanup ran.
    expect(stub.chainsAll.get('purchase_orders.update')).toBeDefined();
    // Before the fix both items were archived here, including the one with
    // three units of receipt history.
    expect(stub.chainsAll.get('inventory_items.update')).toBeUndefined();
    expect(archivedAudits()).toEqual([]);
    expect(vi.mocked(reportError)).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'canceling statement due to statement timeout' }),
      expect.objectContaining({ tag: 'po.cancel.archive_custom_items.keep_check' }),
    );
  });
});
