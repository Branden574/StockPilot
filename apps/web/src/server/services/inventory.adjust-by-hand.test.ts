import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';

import {
  inFilters,
  makeServiceContext,
  makeSupabaseStub,
  type MockCall,
} from '@/test/supabase-mock';

/**
 * BY-HAND ADDS AND ADJUSTMENTS (InventoryService.adjustStockByHand, 2026-12).
 *
 * Owner request: one item's history showed the same deliveries entered once by
 * hand and once through the purchase order, and adjustments saved with no
 * reason. Pinned here, against a stub client:
 *   - the reason is checked on the server whatever the form did, and stored as
 *     "Label" or "Label: details";
 *   - an ADD of an item on an open purchase order the member may open is
 *     refused (nothing written) with the orders, until the request names every
 *     order the warning would name now (the ids it showed); that add is
 *     written and the audit row says the warning was shown. A bare yes, or an
 *     order not among those named, gets the warning again. The ids sent are
 *     never looked up, so one the member cannot see changes nothing;
 *   - removals never read purchase orders; a member who cannot see purchase
 *     orders (or with the module off) gets no read and no warning; a read that
 *     fails does not stop the add and is recorded;
 *   - the check runs after the archived refusal, so a refused change never
 *     shows a warning first.
 */
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({
    hasAllAccess: true,
    readableIds: ['wh-a'],
    writableIds: ['wh-a'],
  })),
  forcedWarehouseId: vi.fn(async () => null),
  assertWarehouseAccess: vi.fn(async () => undefined),
  ForbiddenError: class extends Error {},
}));
vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));

import { reportError } from '@/lib/error-reporter';

import { audit } from './audit';
import { ServiceError } from './context';
import { InventoryService } from './inventory';

const ITEM_ID = '11111111-1111-4111-8111-111111111111';
const ITEM = {
  id: ITEM_ID,
  organization_id: 'org-test',
  warehouse_id: 'wh-a',
  status: 'active',
  quantity_on_hand: 4,
  reorder_point: 0,
  name: 'Sample marker set',
  sku: 'MRK-1',
};

function line(
  poId: string,
  poNumber: string,
  ordered: number,
  received: number,
  supplier: string | null = 'Sample Supply Co',
  status = 'ordered',
) {
  return {
    purchase_order_id: poId,
    quantity_ordered: ordered,
    quantity_received: received,
    purchase_orders: {
      id: poId,
      po_number: poNumber,
      status,
      suppliers: supplier ? { name: supplier } : null,
    },
  };
}

function stub(
  opts: {
    lines?: unknown[];
    linesError?: { message: string } | null;
    item?: Record<string, unknown>;
  } = {},
) {
  return makeSupabaseStub({
    'inventory_items.select': { data: opts.item ?? ITEM, error: null },
    'item_stock_levels.select': { data: [], error: null },
    'locations.select.maybeSingle': { data: { id: 'loc-unplaced' }, error: null },
    'purchase_order_items.select': (_call: MockCall) => ({
      data: opts.linesError ? null : (opts.lines ?? []),
      error: opts.linesError ?? null,
    }),
    'rpc:adjust_stock': { data: { quantity_on_hand: 10, reorder_point: 0 }, error: null },
  });
}

function rpcArgs(s: ReturnType<typeof stub>) {
  return s.rpcCalls.find((c) => c.name === 'adjust_stock')?.args as
    { p_reason: string | null; p_notes: string | null; p_quantity_change: number } | undefined;
}

function auditExtra(): Record<string, unknown> {
  const payload = vi.mocked(audit).mock.calls[0]![0] as { extra: Record<string, unknown> };
  return payload.extra;
}

beforeEach(() => vi.clearAllMocks());

describe('adjustStockByHand: the reason', () => {
  it('refuses a change with no reason before reading or writing anything', async () => {
    const s = stub();
    const svc = new InventoryService(makeServiceContext(s.client));

    const err = await svc
      .adjustStockByHand({ itemId: ITEM_ID, quantityChange: 2, movementType: 'add' })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ServiceError);
    expect(err).toMatchObject({
      code: 'validation_error',
      message: 'Choose a reason for this stock change.',
      details: { reason: 'stock_reason_required' },
    });
    expect(s.fromCalls).toEqual([]);
    expect(s.rpcCalls).toEqual([]);
  });

  it('refuses Other without enough details, and a reason for the other direction', async () => {
    const svc = new InventoryService(makeServiceContext(stub().client));
    await expect(
      svc.adjustStockByHand({
        itemId: ITEM_ID,
        quantityChange: 2,
        movementType: 'add',
        reasonCode: 'other',
        reasonText: 'ok',
      }),
    ).rejects.toMatchObject({ code: 'validation_error' });
    await expect(
      svc.adjustStockByHand({
        itemId: ITEM_ID,
        quantityChange: -2,
        movementType: 'remove',
        reasonCode: 'delivery_without_po',
      }),
    ).rejects.toMatchObject({ code: 'validation_error' });
  });

  it('refuses a type of change that goes the other way from the quantity, before reading or writing anything', async () => {
    for (const [movementType, quantityChange, message] of [
      [
        'damage',
        5,
        'That type of change is for stock being removed. Choose another type of change.',
      ],
      [
        'remove',
        1,
        'That type of change is for stock being removed. Choose another type of change.',
      ],
      ['add', -3, 'That type of change is for stock being added. Choose another type of change.'],
      [
        'return',
        -1,
        'That type of change is for stock being added. Choose another type of change.',
      ],
    ] as const) {
      const s = stub({ lines: [line('po-1', 'PO-1001', 10, 0)] });
      const svc = new InventoryService(makeServiceContext(s.client));

      const err = await svc
        .adjustStockByHand({
          itemId: ITEM_ID,
          quantityChange,
          movementType,
          reasonCode: 'correction',
        })
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(ServiceError);
      expect(err).toMatchObject({
        code: 'validation_error',
        message,
        details: { reason: 'stock_movement_type_wrong_direction' },
      });
      expect(s.fromCalls).toEqual([]);
      expect(s.rpcCalls).toEqual([]);
    }
    expect(audit).not.toHaveBeenCalled();
  });

  it('a neutral type of change goes either way', async () => {
    const s = stub();
    const svc = new InventoryService(makeServiceContext(s.client));
    await svc.adjustStockByHand({
      itemId: ITEM_ID,
      quantityChange: -1,
      movementType: 'correction',
      reasonCode: 'correction',
    });
    expect(rpcArgs(s)).toMatchObject({ p_quantity_change: -1 });
  });

  it('a removal stores the composed reason and never reads purchase orders', async () => {
    const s = stub({ lines: [line('po-1', 'PO-1001', 10, 0)] });
    const svc = new InventoryService(makeServiceContext(s.client));

    await svc.adjustStockByHand({
      itemId: ITEM_ID,
      quantityChange: -2,
      movementType: 'remove',
      reasonCode: 'damaged_or_lost',
      reasonText: ' Water leak ',
      notes: 'Back room',
    });

    expect(rpcArgs(s)).toMatchObject({
      p_quantity_change: -2,
      p_reason: 'Damaged or lost: Water leak',
      p_notes: 'Back room',
    });
    expect(s.fromCalls).not.toContain('purchase_order_items');
    expect(auditExtra()).toMatchObject({
      manual_entry: { reason_code: 'damaged_or_lost', open_po_check: 'not_checked_removal' },
    });
    expect(vi.mocked(audit).mock.calls[0]![0]).toMatchObject({
      reason: 'Damaged or lost: Water leak',
    });
  });
});

describe('adjustStockByHand: the open purchase order warning', () => {
  it('an add with no open order is written, after one read of the item’s receivable lines', async () => {
    const s = stub({ lines: [line('po-1', 'PO-1001', 10, 10)] }); // fully received
    const svc = new InventoryService(makeServiceContext(s.client));

    await svc.adjustStockByHand({
      itemId: ITEM_ID,
      quantityChange: 3,
      movementType: 'add',
      reasonCode: 'found_in_count',
    });

    expect(rpcArgs(s)).toMatchObject({ p_reason: 'Found during a count' });
    const reads = s.chainsAll.get('purchase_order_items.select') ?? [];
    expect(reads).toHaveLength(1);
    const args = s.chainArgsAll.get('purchase_order_items.select')![0]!;
    const methods = reads[0]!;
    const call = {
      table: 'purchase_order_items',
      op: 'select',
      methods,
      args,
    } as unknown as MockCall;
    expect(String(args[methods.indexOf('select')]![0])).toContain('purchase_orders!inner(');
    expect(inFilters(call)).toEqual([
      ['purchase_orders.status', ['expected_inbound', 'ordered', 'partially_received']],
    ]);
    expect(args[methods.indexOf('order')]).toEqual(['id', { ascending: true }]);
    expect(args[methods.indexOf('range')]).toEqual([0, 49]);
    expect(auditExtra()).toMatchObject({
      manual_entry: { reason_code: 'found_in_count', open_po_check: 'none_found' },
    });
  });

  it('an add of an item on an open order is refused with the orders, and nothing is written', async () => {
    const s = stub({
      lines: [
        line('po-2', 'PO-1002', 6, 1, null, 'partially_received'),
        line('po-1', 'PO-1001', 10, 0),
        line('po-1', 'PO-1001', 2, 0),
        line('po-3', 'PO-1003', 5, 5), // received in full: not open
        line('po-4', 'PO-1004', 5, 0, 'Sample Supply Co', 'draft'), // never returned by the filter; ignored anyway
      ],
    });
    const svc = new InventoryService(makeServiceContext(s.client, { role: 'manager' }));

    const err = await svc
      .adjustStockByHand({
        itemId: ITEM_ID,
        quantityChange: 12,
        movementType: 'add',
        reasonCode: 'delivery_without_po',
      })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ServiceError);
    expect(err).toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('(PO-1001, PO-1002)'),
      details: {
        reason: 'open_purchase_order',
        canReceive: true,
        purchaseOrders: [
          {
            id: 'po-1',
            poNumber: 'PO-1001',
            supplierName: 'Sample Supply Co',
            quantityExpected: 12,
          },
          { id: 'po-2', poNumber: 'PO-1002', supplierName: null, quantityExpected: 5 },
        ],
      },
    });
    expect(s.rpcCalls).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it('below manager the warning says the member cannot receive', async () => {
    const s = stub({ lines: [line('po-1', 'PO-1001', 10, 0)] });
    const svc = new InventoryService(makeServiceContext(s.client, { role: 'staff' }));
    await expect(
      svc.adjustStockByHand({
        itemId: ITEM_ID,
        quantityChange: 1,
        movementType: 'add',
        reasonCode: 'correction',
      }),
    ).rejects.toMatchObject({ code: 'conflict', details: { canReceive: false } });
  });

  it('"Add by hand anyway" is written, and the audit row names the orders the warning showed', async () => {
    const s = stub({ lines: [line('po-1', 'PO-1001', 10, 0)] });
    const svc = new InventoryService(makeServiceContext(s.client));

    await svc.adjustStockByHand({
      itemId: ITEM_ID,
      quantityChange: 6,
      movementType: 'add',
      reasonCode: 'delivery_without_po',
      reasonText: 'Driver left a second box',
      acknowledgedPurchaseOrderIds: ['po-1'],
    });

    expect(rpcArgs(s)).toMatchObject({
      p_quantity_change: 6,
      p_reason: 'Delivery received without a purchase order: Driver left a second box',
    });
    expect(auditExtra()).toMatchObject({
      quantity_change: 6,
      manual_entry: {
        reason_code: 'delivery_without_po',
        open_po_check: 'warning_shown_added_anyway',
        open_purchase_order_ids: ['po-1'],
      },
    });
  });

  it('a bare acknowledgement with no orders named is not one: the warning is answered, nothing written', async () => {
    const s = stub({ lines: [line('po-1', 'PO-1001', 10, 0)] });
    const svc = new InventoryService(makeServiceContext(s.client));

    await expect(
      svc.adjustStockByHand({
        itemId: ITEM_ID,
        quantityChange: 6,
        movementType: 'add',
        reasonCode: 'delivery_without_po',
        // The earlier shape of the request: a yes with no list.
        ...({ acknowledgeOpenPo: true } as object),
      }),
    ).rejects.toMatchObject({ code: 'conflict', details: { reason: 'open_purchase_order' } });
    await expect(
      svc.adjustStockByHand({
        itemId: ITEM_ID,
        quantityChange: 6,
        movementType: 'add',
        reasonCode: 'delivery_without_po',
        acknowledgedPurchaseOrderIds: [],
      }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(s.rpcCalls).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it('an order open now that was not among those shown brings the warning back with the current list', async () => {
    const s = stub({
      lines: [line('po-1', 'PO-1001', 10, 0), line('po-2', 'PO-1002', 4, 0, null)],
    });
    const svc = new InventoryService(makeServiceContext(s.client, { role: 'manager' }));

    const err = await svc
      .adjustStockByHand({
        itemId: ITEM_ID,
        quantityChange: 6,
        movementType: 'add',
        reasonCode: 'delivery_without_po',
        acknowledgedPurchaseOrderIds: ['po-1'],
      })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ServiceError);
    expect(err).toMatchObject({
      code: 'conflict',
      message: expect.stringContaining('(PO-1001, PO-1002)'),
      details: {
        reason: 'open_purchase_order',
        canReceive: true,
        purchaseOrders: [
          expect.objectContaining({ id: 'po-1' }),
          expect.objectContaining({ id: 'po-2' }),
        ],
      },
    });
    expect(s.rpcCalls).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it('orders shown and since closed are simply unused: the add is written', async () => {
    const s = stub({ lines: [line('po-2', 'PO-1002', 4, 0)] });
    const svc = new InventoryService(makeServiceContext(s.client));

    await svc.adjustStockByHand({
      itemId: ITEM_ID,
      quantityChange: 2,
      movementType: 'add',
      reasonCode: 'delivery_without_po',
      acknowledgedPurchaseOrderIds: ['po-1', 'po-2'],
    });

    expect(s.rpcCalls.map((c) => c.name)).toEqual(['adjust_stock']);
    expect(auditExtra()).toMatchObject({
      manual_entry: {
        open_po_check: 'warning_shown_added_anyway',
        open_purchase_order_ids: ['po-2'],
      },
    });
  });

  it('ids the member cannot see, or that do not exist, change nothing and are never looked up', async () => {
    const UNKNOWN = '99999999-9999-4999-8999-999999999999';
    const HIDDEN = '88888888-8888-4888-8888-888888888888'; // an order outside this member's warehouses
    async function attempt(acknowledgedPurchaseOrderIds?: string[]) {
      const s = stub({ lines: [line('po-1', 'PO-1001', 10, 0)] });
      const svc = new InventoryService(makeServiceContext(s.client, { role: 'staff' }));
      const err = await svc
        .adjustStockByHand({
          itemId: ITEM_ID,
          quantityChange: 3,
          movementType: 'add',
          reasonCode: 'found_in_count',
          acknowledgedPurchaseOrderIds,
        })
        .catch((e: unknown) => e);
      return {
        err: err as ServiceError,
        fromCalls: s.fromCalls,
        reads: s.chainsAll.get('purchase_order_items.select'),
        args: s.chainArgsAll.get('purchase_order_items.select'),
        rpc: s.rpcCalls,
      };
    }

    const none = await attempt(undefined);
    for (const ids of [[UNKNOWN], [HIDDEN], [UNKNOWN, HIDDEN]]) {
      const withIds = await attempt(ids);
      // The same answer, word for word, as a request that named no order.
      expect(withIds.err.code).toBe(none.err.code);
      expect(withIds.err.message).toBe(none.err.message);
      expect(withIds.err.details).toEqual(none.err.details);
      // And the same work: the same one read, with the same filters, and no
      // read keyed on the ids sent.
      expect(withIds.fromCalls).toEqual(none.fromCalls);
      expect(withIds.reads).toEqual(none.reads);
      expect(withIds.args).toEqual(none.args);
      expect(JSON.stringify(withIds.args)).not.toContain(UNKNOWN);
      expect(JSON.stringify(withIds.args)).not.toContain(HIDDEN);
      expect(withIds.rpc).toEqual([]);
    }
  });

  it('a member without purchase_orders:read gets no read and no warning', async () => {
    const s = stub({ lines: [line('po-1', 'PO-1001', 10, 0)] });
    const svc = new InventoryService(
      makeServiceContext(s.client, {
        role: 'staff',
        permissions: new Set(['stock:adjust', 'items:read']),
      }),
    );

    await svc.adjustStockByHand({
      itemId: ITEM_ID,
      quantityChange: 2,
      movementType: 'add',
      reasonCode: 'found_in_count',
    });

    expect(s.fromCalls).not.toContain('purchase_order_items');
    expect(s.rpcCalls.map((c) => c.name)).toEqual(['adjust_stock']);
    expect(auditExtra()).toMatchObject({
      manual_entry: { open_po_check: 'not_checked_no_access' },
    });
  });

  it('with the purchase orders module off there is no read and no warning', async () => {
    const s = stub({ lines: [line('po-1', 'PO-1001', 10, 0)] });
    const svc = new InventoryService(
      makeServiceContext(s.client, { enabledModules: new Set<ModuleId>() }),
    );

    await svc.adjustStockByHand({
      itemId: ITEM_ID,
      quantityChange: 2,
      movementType: 'add',
      reasonCode: 'found_in_count',
    });

    expect(s.fromCalls).not.toContain('purchase_order_items');
    expect(s.rpcCalls.map((c) => c.name)).toEqual(['adjust_stock']);
  });

  it('a purchase order read that fails does not stop the add; it is reported and recorded', async () => {
    const s = stub({ linesError: { message: 'upstream timeout' } });
    const svc = new InventoryService(makeServiceContext(s.client));

    await svc.adjustStockByHand({
      itemId: ITEM_ID,
      quantityChange: 2,
      movementType: 'add',
      reasonCode: 'found_in_count',
    });

    expect(s.rpcCalls.map((c) => c.name)).toEqual(['adjust_stock']);
    expect(auditExtra()).toMatchObject({ manual_entry: { open_po_check: 'check_failed' } });
    expect(reportError).toHaveBeenCalledWith(
      { message: 'upstream timeout' },
      expect.objectContaining({ tag: 'inventory.adjust_by_hand.open_po_check' }),
    );
  });

  it('an archived item is refused before any purchase order is read (no warning first)', async () => {
    const s = stub({
      item: { ...ITEM, status: 'archived' },
      lines: [line('po-1', 'PO-1001', 10, 0)],
    });
    const svc = new InventoryService(makeServiceContext(s.client));

    await expect(
      svc.adjustStockByHand({
        itemId: ITEM_ID,
        quantityChange: 2,
        movementType: 'add',
        reasonCode: 'found_in_count',
      }),
    ).rejects.toMatchObject({
      code: 'validation_error',
      message: expect.stringMatching(/archived/),
    });
    expect(s.fromCalls).not.toContain('purchase_order_items');
  });
});

describe('adjustStock without the by-hand options is unchanged', () => {
  it('writes no manual_entry and reads no purchase orders (rack write-off, restore points, the assistant)', async () => {
    const s = stub({ lines: [line('po-1', 'PO-1001', 10, 0)] });
    const svc = new InventoryService(makeServiceContext(s.client));

    await svc.adjustStock({
      itemId: ITEM_ID,
      quantityChange: 2,
      movementType: 'add',
      reason: 'Restore point reconcile',
    });

    expect(s.fromCalls).not.toContain('purchase_order_items');
    expect(auditExtra()).not.toHaveProperty('manual_entry');
  });
});
