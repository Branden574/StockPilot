import { describe, expect, it, vi } from 'vitest';

import { makeServiceContext as baseServiceContext, makeSupabaseStub } from '@/test/supabase-mock';
import { DEFAULT_MODULE_IDS, type ModuleId } from '@stockpilot/core';

// Re-pinned by the lots picking read: the whole-organization read uses the service role (the same stub here), and the reader's warehouses come from one mock.
vi.mock('@/lib/auth/warehouse', () => ({
  getWarehouseAccess: vi.fn(async () => ({ readableIds: [], writableIds: [], hasAllAccess: true, primaryWarehouseId: null })),
}));
const adminHolder = vi.hoisted(() => ({ client: undefined as unknown }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminHolder.client }));

import { LotsService } from './lots';

function makeServiceContext(...args: Parameters<typeof baseServiceContext>) {
  const ctx = baseServiceContext(...args);
  adminHolder.client = ctx.supabase;
  return ctx;
}

const withLotSerial = () => new Set<ModuleId>([...DEFAULT_MODULE_IDS, 'lot_serial']);

describe('LotsService module gate', () => {
  it('throws module_disabled when lot_serial is not enabled', async () => {
    const stub = makeSupabaseStub({});
    const svc = new LotsService(makeServiceContext(stub.client)); // default: no lot_serial
    await expect(svc.getAgingInventory(['item-1'])).rejects.toMatchObject({ code: 'module_disabled' });
    await expect(svc.traceLot('LOT-1')).rejects.toMatchObject({ code: 'module_disabled' });
    await expect(svc.getFefoSuggestion('item-1')).rejects.toMatchObject({ code: 'module_disabled' });
  });
});

describe('LotsService.getAgingInventory', () => {
  it('nets recorded picks out of received qty and buckets by expiry', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [{ id: 'item-1' }], error: null },
      'receipt_line_lots.select': {
        data: [
          {
            lot_number: 'A', expiration_date: '2000-01-01', qty_base: 10, created_at: '2026-05-01T00:00:00Z',
            receipt_lines: { item_id: 'item-1', receipts: { organization_id: 'org-test' },
              inventory_items: { name: 'Milk', sku: 'MILK', shelf_life_days: null } },
          },
          {
            lot_number: 'B', expiration_date: '2099-01-01', qty_base: 5, created_at: '2026-05-01T00:00:00Z',
            receipt_lines: { item_id: 'item-1', receipts: { organization_id: 'org-test' },
              inventory_items: { name: 'Milk', sku: 'MILK', shelf_life_days: null } },
          },
        ],
        error: null,
      },
      'lot_pick_events.select': {
        data: [{ item_id: 'item-1', lot_number: 'A', qty: 4 }],
        error: null,
      },
    });
    const svc = new LotsService(makeServiceContext(stub.client, { enabledModules: withLotSerial() }));
    const rows = await svc.getAgingInventory(['item-1']);
    const a = rows.find((r) => r.lotNumber === 'A');
    const b = rows.find((r) => r.lotNumber === 'B');
    expect(a?.remaining).toBe(6); // 10 received - 4 picked
    expect(a?.bucket).toBe('expired');
    expect(b?.remaining).toBe(5);
    expect(b?.bucket).toBe('ok');
    // FEFO order: expired 'A' before ok 'B'
    expect(rows.map((r) => r.lotNumber)).toEqual(['A', 'B']);
  });

  it('drops fully-consumed lots (remaining <= 0)', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [{ id: 'item-1' }], error: null },
      'receipt_line_lots.select': {
        data: [{
          lot_number: 'A', expiration_date: '2099-01-01', qty_base: 4, created_at: '2026-05-01T00:00:00Z',
          receipt_lines: { item_id: 'item-1', receipts: { organization_id: 'org-test' },
            inventory_items: { name: 'X', sku: 'X', shelf_life_days: null } },
        }],
        error: null,
      },
      'lot_pick_events.select': { data: [{ item_id: 'item-1', lot_number: 'A', qty: 4 }], error: null },
    });
    const svc = new LotsService(makeServiceContext(stub.client, { enabledModules: withLotSerial() }));
    expect(await svc.getAgingInventory(['item-1'])).toEqual([]);
  });

  it('wires the posted-only status filter on the lots query', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [{ id: 'item-1' }], error: null },
      'receipt_line_lots.select': { data: [], error: null },
      'lot_pick_events.select': { data: [], error: null },
    });
    const svc = new LotsService(makeServiceContext(stub.client, { enabledModules: withLotSerial() }));
    await svc.getAgingInventory(['item-1']);
    // The mock ignores filters when resolving data, so assert the WIRING: the
    // select chain must include an eq() on receipt_lines.receipts.status='posted'.
    const argsList = stub.chainArgsAll.get('receipt_line_lots.select');
    expect(argsList).toBeDefined();
    const flat = argsList!.flat();
    const hasPostedFilter = flat.some(
      (a) => a[0] === 'receipt_lines.receipts.status' && a[1] === 'posted',
    );
    expect(hasPostedFilter).toBe(true);
  });

  it('paginates the lot + pick scans past the 1000-row PostgREST cap (no dropped soonest-expiring lot)', async () => {
    // The Data API clamps any single response to max_rows=1000. A truncated lot
    // scan can omit the soonest-expiring lot entirely (food-safety hazard), so
    // both the receipt_line_lots scan and the lot_pick_events scan must loop
    // with .range(). Hand the stub successive 1000-row pages where the
    // soonest-expiring lot is the VERY LAST one (only visible if pagination
    // assembles every page).
    const PAGE = 1000;
    const TOTAL = 2300;
    let lotPage = 0;
    let pickPage = 0;
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [{ id: 'item-1' }], error: null },
      'receipt_line_lots.select': () => {
        const start = lotPage * PAGE;
        const rows: Record<string, unknown>[] = [];
        for (let i = start; i < Math.min(start + PAGE, TOTAL); i += 1) {
          // The last lot (i === TOTAL-1) expires soonest; everything else is far out.
          const expiration = i === TOTAL - 1 ? '2000-01-01' : '2099-01-01';
          rows.push({
            lot_number: `L${i}`,
            expiration_date: expiration,
            qty_base: 10,
            created_at: '2026-05-01T00:00:00Z',
            receipt_lines: {
              item_id: `item-${i}`,
              receipts: { organization_id: 'org-test', status: 'posted' },
              inventory_items: { name: `Item ${i}`, sku: `S${i}`, shelf_life_days: null },
            },
          });
        }
        lotPage += 1;
        return { data: rows, error: null };
      },
      'lot_pick_events.select': () => {
        // Two pages of pick events (1000 + 200) to exercise the pickTotals loop;
        // none reduce the lots to zero, so all lots survive.
        const PICK_TOTAL = 1200;
        const start = pickPage * PAGE;
        const rows: Record<string, unknown>[] = [];
        for (let i = start; i < Math.min(start + PAGE, PICK_TOTAL); i += 1) {
          rows.push({ item_id: `item-${i}`, lot_number: `L${i}`, qty: 1 });
        }
        pickPage += 1;
        return { data: rows, error: null };
      },
    });
    const svc = new LotsService(makeServiceContext(stub.client, { enabledModules: withLotSerial() }));
    const rows = await svc.getAgingInventory(['item-1']);

    // Every lot surfaced (none truncated), and the soonest-expiring lot — the
    // very last page's row — sorts first under FEFO.
    expect(rows).toHaveLength(TOTAL);
    expect(rows[0]?.lotNumber).toBe(`L${TOTAL - 1}`);
    expect(rows[0]?.bucket).toBe('expired');
    // Both scans looped across multiple .range() pages.
    const lotRanges = stub.chainArgsAll.get('receipt_line_lots.select') ?? [];
    const pickRanges = stub.chainArgsAll.get('lot_pick_events.select') ?? [];
    expect(lotRanges.length).toBeGreaterThanOrEqual(3); // 1000 + 1000 + 300
    expect(pickRanges.length).toBeGreaterThanOrEqual(2); // 1000 + 200
  });

  it('keeps the earliest non-null expiration when merging duplicate (item,lot) rows', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: [{ id: 'item-1' }], error: null },
      'receipt_line_lots.select': {
        data: [
          {
            lot_number: 'A', expiration_date: '2026-09-01', qty_base: 3, created_at: '2026-05-01T00:00:00Z',
            receipt_lines: { item_id: 'item-1', receipts: { organization_id: 'org-test', status: 'posted' },
              inventory_items: { name: 'Milk', sku: 'MILK', shelf_life_days: null } },
          },
          {
            lot_number: 'A', expiration_date: '2026-07-01', qty_base: 2, created_at: '2026-05-02T00:00:00Z',
            receipt_lines: { item_id: 'item-1', receipts: { organization_id: 'org-test', status: 'posted' },
              inventory_items: { name: 'Milk', sku: 'MILK', shelf_life_days: null } },
          },
        ],
        error: null,
      },
      'lot_pick_events.select': { data: [], error: null },
    });
    const svc = new LotsService(makeServiceContext(stub.client, { enabledModules: withLotSerial() }));
    const rows = await svc.getAgingInventory(['item-1']);
    const a = rows.find((r) => r.lotNumber === 'A');
    expect(a?.receivedQty).toBe(5); // 3 + 2 merged
    expect(a?.expirationDate).toBe('2026-07-01'); // earliest, not first-seen
  });
});

describe('LotsService.recordLotPicks', () => {
  it('blocks an expired-lot pick when the item expiry_policy is "block"', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: { expiry_policy: 'block', shelf_life_days: null }, error: null },
    });
    const svc = new LotsService(makeServiceContext(stub.client, { enabledModules: withLotSerial() }));
    await expect(
      svc.recordLotPicks({
        orderRequestId: 'o1', orderRequestLineId: 'l1', itemId: 'item-1',
        picks: [{ lotNumber: 'A', qty: 1, expirationDate: '2000-01-01' }],
      }),
    ).rejects.toMatchObject({ code: 'validation_error' });
  });

  it('rejects a missing/foreign item with not_found', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: null, error: null },
    });
    const svc = new LotsService(makeServiceContext(stub.client, { enabledModules: withLotSerial() }));
    await expect(
      svc.recordLotPicks({
        orderRequestId: 'o1', orderRequestLineId: 'l1', itemId: 'nope',
        picks: [{ lotNumber: 'A', qty: 1, expirationDate: '2099-01-01' }],
      }),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('inserts pick events when policy allows (warn)', async () => {
    const stub = makeSupabaseStub({
      'inventory_items.select': { data: { expiry_policy: 'warn', shelf_life_days: null }, error: null },
      'lot_pick_events.insert': { data: null, error: null },
    });
    const svc = new LotsService(makeServiceContext(stub.client, { enabledModules: withLotSerial() }));
    await svc.recordLotPicks({
      orderRequestId: 'o1', orderRequestLineId: 'l1', itemId: 'item-1',
      picks: [{ lotNumber: 'A', qty: 2, expirationDate: '2000-01-01' }],
    });
    expect(stub.fromCalls).toContain('lot_pick_events');
  });
});

// The lot-trace report shows which ORDER consumed a lot. lot_pick_events holds
// only the FK order_request_id, so the trace embeds the parent order's number —
// otherwise the report prints a raw UUID prefix mislabelled as an order number.
describe('LotsService.traceLot', () => {
  it('surfaces the picking order number from the embed', async () => {
    const stub = makeSupabaseStub({
      'receipt_line_lots.select': { data: [], error: null },
      'lot_pick_events.select': {
        data: [
          {
            order_request_id: 'o1', qty: 3, picked_at: '2026-07-01T00:00:00Z',
            picked_by: 'u1', lot_number: 'A', order_request: { order_number: 49 },
            // The item embed (inner join): present when the reader can read the item.
            item: { id: 'item-1' },
          },
        ],
        error: null,
      },
    });
    const svc = new LotsService(makeServiceContext(stub.client, { enabledModules: withLotSerial() }));
    const res = await svc.traceLot('A');
    expect(res.picks[0]).toMatchObject({ orderRequestId: 'o1', orderNumber: 49 });
    // Wiring: the pick select must ask the parent order for its number.
    expect(String(stub.chainArgs.get('lot_pick_events.select')?.[0]?.[0])).toContain(
      'order_requests!order_request_id',
    );
  });

  it('reports orderNumber null for a legacy pick with no order number', async () => {
    const stub = makeSupabaseStub({
      'receipt_line_lots.select': { data: [], error: null },
      'lot_pick_events.select': {
        data: [
          {
            order_request_id: 'o1', qty: 3, picked_at: '2026-07-01T00:00:00Z',
            picked_by: null, lot_number: 'A', order_request: { order_number: null },
            item: { id: 'item-1' },
          },
        ],
        error: null,
      },
    });
    const svc = new LotsService(makeServiceContext(stub.client, { enabledModules: withLotSerial() }));
    const res = await svc.traceLot('A');
    expect(res.picks[0]).toMatchObject({ orderRequestId: 'o1', orderNumber: null });
  });
});

// Pattern #16: a needle handed straight to PostgREST `.ilike()` keeps its
// LIKE metacharacters. Lot numbers legitimately contain `_` and `%`
// (core/schemas/receipts.ts allows any string), so tracing 'LOT_1' used to
// also report the receipts and picks of 'LOT11'/'LOT-1' as consumption of
// LOT_1 — a recall/expiry report naming the wrong lots — and a needle ending
// in a backslash produced an invalid LIKE pattern (Postgres error → 500).
describe('LotsService.traceLot wildcard escaping', () => {
  const ilikeArg = (stub: ReturnType<typeof makeSupabaseStub>, table: string) => {
    const chain = stub.chains.get(`${table}.select`) ?? [];
    const idx = chain.indexOf('ilike');
    expect(idx).toBeGreaterThanOrEqual(0);
    return stub.chainArgs.get(`${table}.select`)?.[idx];
  };

  const emptyStub = () =>
    makeSupabaseStub({
      'receipt_line_lots.select': { data: [], error: null },
      'lot_pick_events.select': { data: [], error: null },
    });

  it('escapes an underscore so LOT_1 does not match LOT11', async () => {
    const stub = emptyStub();
    const svc = new LotsService(makeServiceContext(stub.client, { enabledModules: withLotSerial() }));
    await svc.traceLot('LOT_1');
    expect(ilikeArg(stub, 'receipt_line_lots')).toEqual(['lot_number', '%LOT\\_1%']);
    expect(ilikeArg(stub, 'lot_pick_events')).toEqual(['lot_number', '%LOT\\_1%']);
  });

  it('escapes percent and backslash', async () => {
    const stub = emptyStub();
    const svc = new LotsService(makeServiceContext(stub.client, { enabledModules: withLotSerial() }));
    await svc.traceLot('50%\\');
    expect(ilikeArg(stub, 'receipt_line_lots')).toEqual(['lot_number', '%50\\%\\\\%']);
    expect(ilikeArg(stub, 'lot_pick_events')).toEqual(['lot_number', '%50\\%\\\\%']);
  });

  it('still reports the raw needle back to the caller', async () => {
    const stub = emptyStub();
    const svc = new LotsService(makeServiceContext(stub.client, { enabledModules: withLotSerial() }));
    const res = await svc.traceLot('  LOT_1  ');
    expect(res.lotNumber).toBe('LOT_1');
  });
});
