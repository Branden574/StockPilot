import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';
import { DEFAULT_MODULE_IDS, type ModuleId } from '@stockpilot/core';

const access = vi.hoisted(() => ({
  value: { readableIds: ['wh-b'], writableIds: ['wh-b'], hasAllAccess: false, primaryWarehouseId: 'wh-b' } as {
    readableIds: string[]; writableIds: string[]; hasAllAccess: boolean; primaryWarehouseId: string | null;
  },
}));
vi.mock('@/lib/auth/warehouse', () => ({ getWarehouseAccess: vi.fn(async () => access.value) }));
const reported = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/lib/error-reporter', () => ({ reportError: reported }));
const adminHolder = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminHolder.client }));

import { LotsService } from './lots';

/**
 * Receipts, receipt lines and lots follow the member's warehouses; picks
 * (lot_pick_events) are still read by every member of the organization. A
 * lot's received quantity and its picked quantity must therefore be counted on
 * the SAME basis, wherever the lot is read:
 *  - picking's first-expiring-lot hint reads the whole organization (service
 *    role, filtered by organization and by the items on the order), so a
 *    limited picker sees the hint a manager sees;
 *  - the reports for a reader limited by warehouse count received AND picked
 *    for their warehouses only (a pick belongs to the warehouse of its order).
 */

const ORG = 'org-test';
const ITEM = 'item-1';
const WITH_LOTS = () => new Set<ModuleId>([...DEFAULT_MODULE_IDS, 'lot_serial']);

function lotRow(qty: number, receiptNumber: string) {
  return {
    lot_number: 'LOT-1',
    expiration_date: '2099-01-01',
    qty_base: qty,
    created_at: '2026-09-01T00:00:00Z',
    receipt_lines: {
      item_id: ITEM,
      receipts: { organization_id: ORG, receipt_number: receiptNumber, status: 'posted' },
      inventory_items: { name: 'Cable', sku: 'CABLE-1', shelf_life_days: null },
    },
  };
}

function pick(qty: number, warehouseId: string | null, orderNumber = 1) {
  return {
    item_id: ITEM,
    lot_number: 'LOT-1',
    qty,
    order_request_id: warehouseId ? `o-${orderNumber}` : null,
    picked_at: '2026-09-02T00:00:00Z',
    picked_by: null,
    order_request: warehouseId ? { order_number: orderNumber, warehouse_id: warehouseId } : null,
    item: { id: ITEM },
  };
}

// The lot was received 10 in warehouse A (not the picker's) and 5 in warehouse B
// (the picker's). 3 were picked for an order of B, 4 for an order of A.
const ALL_LOTS = [lotRow(10, 'RC-A'), lotRow(5, 'RC-B')];
const MY_LOTS = [lotRow(5, 'RC-B')];
const PICKS = [pick(3, 'wh-b', 21), pick(4, 'wh-a', 22), pick(2, null)];

function stubFor(lots: unknown[], picks: unknown[], readableItems: string[] = [ITEM]) {
  return makeSupabaseStub({
    'inventory_items.select': { data: readableItems.map((id) => ({ id })), error: null },
    'receipt_line_lots.select': { data: lots, error: null },
    'lot_pick_events.select': { data: picks, error: null },
  });
}

function svc(member: ReturnType<typeof stubFor>, admin: ReturnType<typeof stubFor>, role: 'staff' | 'manager' = 'staff') {
  adminHolder.client = admin.client;
  return new LotsService(
    makeServiceContext(member.client, {
      organizationId: ORG, role, permissions: new Set(['reports:read', 'items:read']), enabledModules: WITH_LOTS(),
    }),
  );
}

const limited = () => {
  access.value = { readableIds: ['wh-b'], writableIds: ['wh-b'], hasAllAccess: false, primaryWarehouseId: 'wh-b' };
};
const everything = () => {
  access.value = { readableIds: ['wh-a', 'wh-b'], writableIds: ['wh-a', 'wh-b'], hasAllAccess: true, primaryWarehouseId: 'wh-a' };
};

beforeEach(() => {
  limited();
  reported.mockClear();
});

describe('picking hint: the same on both sides of the warehouse line', () => {
  it('a limited picker gets the same lot and remaining quantity as a manager', async () => {
    // Manager: sees every receipt and every pick (15 received, 9 picked).
    everything();
    const mgrMember = stubFor(ALL_LOTS, PICKS);
    const mgr = await svc(mgrMember, stubFor(ALL_LOTS, PICKS), 'manager').getFefoSuggestionsByItems([ITEM]);
    expect(mgr[ITEM]?.map((l) => [l.lotNumber, l.remaining])).toEqual([['LOT-1', 6]]);

    // Limited picker: the member client sees only warehouse B's receipt, but every pick.
    limited();
    const member = stubFor(MY_LOTS, PICKS);
    const lim = await svc(member, stubFor(ALL_LOTS, PICKS)).getFefoSuggestionsByItems([ITEM]);
    expect(lim).toEqual(mgr);
  });

  it('reads the whole organization with the service role, for the requested items only', async () => {
    const member = stubFor(MY_LOTS, PICKS);
    const admin = stubFor(ALL_LOTS, PICKS);
    await svc(member, admin).getFefoSuggestionsByItems([ITEM]);
    expect(member.fromCalls).toEqual(['inventory_items']);
    const calls = (table: string) =>
      (admin.chainsAll.get(`${table}.select`) ?? []).flatMap((chain, i) =>
        chain.map((m, j) => JSON.stringify([m, admin.chainArgsAll.get(`${table}.select`)![i]![j]])),
      );
    expect(calls('receipt_line_lots')).toContain(
      JSON.stringify(['eq', ['receipt_lines.receipts.organization_id', ORG]]),
    );
    expect(calls('receipt_line_lots')).toContain(JSON.stringify(['in', ['receipt_lines.item_id', [ITEM]]]));
    expect(calls('lot_pick_events')).toContain(JSON.stringify(['eq', ['organization_id', ORG]]));
    expect(calls('lot_pick_events')).toContain(JSON.stringify(['in', ['item_id', [ITEM]]]));
  });

  it('makes no read at all when the order has no lot items', async () => {
    const member = stubFor([], []);
    const admin = stubFor([], []);
    expect(await svc(member, admin).getFefoSuggestionsByItems([])).toEqual({});
    expect(admin.chainArgsAll.get('receipt_line_lots.select') ?? []).toEqual([]);
  });
});

describe('the whole-organization read is bounded by workspace and by items the member can read', () => {
  const calls = (s: ReturnType<typeof stubFor>, table: string) =>
    (s.chainsAll.get(`${table}.select`) ?? []).flatMap((chain, i) =>
      chain.map((m, j) => JSON.stringify([m, s.chainArgsAll.get(`${table}.select`)![i]![j]])),
    );

  it('makes no service-role read for an empty id list', async () => {
    const admin = stubFor(ALL_LOTS, PICKS);
    // @ts-expect-error the service-role read requires at least one item id
    expect(await svc(stubFor(MY_LOTS, PICKS), admin).getAgingInventory([])).toEqual([]);
    expect(admin.fromCalls).toEqual([]);
  });

  it('sends only the ids the member can read, and gives no hint for one they cannot', async () => {
    const member = stubFor(MY_LOTS, PICKS, [ITEM]); // row security shows only ITEM
    const admin = stubFor(ALL_LOTS, PICKS);
    const out = await svc(member, admin).getFefoSuggestionsByItems([ITEM, 'item-hidden']);
    expect(Object.keys(out)).toEqual([ITEM]);
    expect(calls(admin, 'receipt_line_lots')).toContain(JSON.stringify(['in', ['receipt_lines.item_id', [ITEM]]]));
    expect(calls(admin, 'lot_pick_events')).toContain(JSON.stringify(['in', ['item_id', [ITEM]]]));
  });

  it('reads nothing with the service role when the member can read none of the ids', async () => {
    const admin = stubFor(ALL_LOTS, PICKS);
    const out = await svc(stubFor([], [], []), admin).getFefoSuggestionsByItems(['item-hidden']);
    expect(out).toEqual({});
    expect(admin.fromCalls).toEqual([]);
  });

  it('drops a row of another workspace after the read and reports it', async () => {
    const foreign = lotRow(100, 'RC-X');
    foreign.receipt_lines.receipts.organization_id = 'org-other';
    const admin = stubFor([...ALL_LOTS, foreign], PICKS);
    const out = await svc(stubFor(MY_LOTS, PICKS), admin).getFefoSuggestionsByItems([ITEM]);
    expect(out[ITEM]?.[0]?.remaining).toBe(6); // 15 - 9; the foreign 100 is not counted
    expect(reported).toHaveBeenCalledTimes(1);
  });
});

describe('the lot reports for a reader limited by warehouse', () => {
  it('Aging & expiry counts received and picked for the reader\'s warehouses only', async () => {
    limited();
    const rows = await svc(stubFor(MY_LOTS, PICKS), stubFor([], [])).agingReport();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ receivedQty: 5, pickedQty: 3, remaining: 2 });
  });

  it('Aging & expiry for a reader of every warehouse still nets every pick', async () => {
    everything();
    const rows = await svc(stubFor(ALL_LOTS, PICKS), stubFor([], []), 'manager').agingReport();
    expect(rows[0]).toMatchObject({ receivedQty: 15, pickedQty: 9, remaining: 6 });
  });

  it('says whether the reader is limited by warehouse', async () => {
    limited();
    expect(await svc(stubFor([], []), stubFor([], [])).limitedByWarehouse()).toBe(true);
    everything();
    expect(await svc(stubFor([], []), stubFor([], []), 'manager').limitedByWarehouse()).toBe(false);
  });

  it('Recall / lot trace lists only the picks of orders in the reader\'s warehouses, and says so', async () => {
    limited();
    const t = await svc(stubFor(MY_LOTS, PICKS), stubFor([], [])).traceLot('LOT-1');
    expect(t.limitedToYourWarehouses).toBe(true);
    expect(t.receipts.map((r) => r.receiptNumber)).toEqual(['RC-B']);
    expect(t.picks.map((p) => p.orderNumber)).toEqual([21]);
  });

  it('Recall / lot trace for a reader of every warehouse lists every pick and carries no notice', async () => {
    everything();
    const t = await svc(stubFor(ALL_LOTS, PICKS), stubFor([], []), 'manager').traceLot('LOT-1');
    expect(t.limitedToYourWarehouses).toBe(false);
    expect(t.picks).toHaveLength(3);
  });
});
