import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { INSUFFICIENT_PLACED_STOCK_COPY, type ModuleId } from '@stockpilot/core';

import { makeServiceContext, makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

vi.mock('@/lib/auth/warehouse', () => ({ assertWarehouseAccess: vi.fn() }));
vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('./integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));

import { OrderRequestsService } from './order-requests';

/**
 * F2-1: complete_picking's insufficient_placed_stock, in words that match the
 * draw engine (0373: racks, crates, Sites and Unplaced, never Staging). The
 * old sentence said Staging "or unplaced" stock blocks a pick; Unplaced does
 * not. The draw raises it with nothing in Staging too (on record more than
 * the locations hold), so the sentence names both causes and asserts neither.
 * The per-line list stays, with each line's owed units from core's
 * lineOwedUnits.
 */

function svc(stub: ReturnType<typeof makeSupabaseStub>) {
  return new (OrderRequestsService as unknown as new (ctx: unknown) => OrderRequestsService)(
    makeServiceContext(stub.client, { role: 'admin', enabledModules: new Set<ModuleId>(['orders']) }),
  );
}

describe('completePicking: insufficient_placed_stock', () => {
  it('names both causes (Staging, or on record more than the locations hold), never claims either, and lists the lines with what each still owes', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': { data: { warehouse_id: 'wh-1' }, error: null },
      'rpc:complete_picking': {
        data: null,
        error: { message: 'insufficient_placed_stock', code: 'P0001' },
      },
      'order_request_lines.select': {
        data: [
          { quantity_requested: 10, quantity_fulfilled: 0, item: { name: 'Maus I', sku: 'MAUS-1' } },
          // over-fulfilled: owes 0, never a negative
          { quantity_requested: 5, quantity_fulfilled: 7, item: [{ name: 'Pens', sku: 'PEN-RG' }] },
        ],
        error: null,
      },
    });
    const err = await svc(stub)
      .completePicking('order-1')
      .then(
        () => null,
        (e: unknown) => e as { code: string; message: string },
      );
    expect(err?.code).toBe('validation_error');
    expect(err?.message).toBe(
      `${INSUFFICIENT_PLACED_STOCK_COPY} Lines on this order: Maus I (MAUS-1), 10 needed; Pens (PEN-RG), 0 needed.`,
    );
    expect(err?.message).toMatch(/never from Staging/);
    expect(err?.message).toContain('Sites and Unplaced');
    // It cannot know Staging holds anything (review 2026-09-28: a rack of 7
    // against 10 on record, nothing in Staging, raised this error).
    expect(err?.message).not.toMatch(/still in Staging/);
    expect(err?.message).toMatch(/count the item if its locations don't match its stock on record/);
  });

  it('still says what to do when the line list cannot be read', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': { data: { warehouse_id: 'wh-1' }, error: null },
      'rpc:complete_picking': { data: null, error: { message: 'insufficient_placed_stock', code: 'P0001' } },
      'order_request_lines.select': { data: null, error: { message: 'timeout' } },
    });
    const err = await svc(stub)
      .completePicking('order-1')
      .then(
        () => null,
        (e: unknown) => e as { code: string; message: string },
      );
    expect(err).toMatchObject({ code: 'validation_error', message: INSUFFICIENT_PLACED_STOCK_COPY });
  });
});

/**
 * 0496: a pick takes stock only from its order's warehouse. A line it cannot
 * cover there is refused with pick_short_in_warehouse and JSON numbers; the
 * service answers a 409 conflict with core's sentence, the item's name and
 * the line it is on. Invented ids and names only.
 */
describe('completePicking: pick_short_in_warehouse', () => {
  const ORDER = 'c0496000-0000-4000-8000-000000000001';
  const ITEM = 'c0496000-0000-4000-8000-000000000002';
  const LINE1 = 'c0496000-0000-4000-8000-000000000003';
  const LINE2 = 'c0496000-0000-4000-8000-000000000004';
  const OTHER = 'c0496000-0000-4000-8000-000000000005';
  const lines = [
    { id: LINE2, order_request_id: ORDER, item_id: ITEM, created_at: '2026-01-02T00:00:00Z', item: { name: 'Pen, black' } },
    { id: LINE1, order_request_id: ORDER, item_id: ITEM, created_at: '2026-01-01T00:00:00Z', item: [{ name: 'Pen, black' }] },
    { id: OTHER, order_request_id: ORDER, item_id: 'c0496000-0000-4000-8000-000000000006', created_at: '2025-12-31T00:00:00Z', item: { name: 'Eraser' } },
    { id: 'c0496000-0000-4000-8000-000000000007', order_request_id: 'c0496000-0000-4000-8000-000000000008', item_id: ITEM, created_at: '2025-01-01T00:00:00Z', item: { name: 'Pen, black' } },
  ];

  async function refuse(details: string | undefined, rows: unknown = servedLikePostgrest(lines)) {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': { data: { warehouse_id: 'wh-1' }, error: null },
      'rpc:complete_picking': {
        data: null,
        error: { message: 'pick_short_in_warehouse', code: 'P0001', ...(details === undefined ? {} : { details }) },
      },
      'order_request_lines.select': rows as never,
    });
    return svc(stub)
      .completePicking(ORDER)
      .then(
        () => null,
        (e: unknown) => e as { code: string; message: string; details?: Record<string, unknown> },
      );
  }

  it('a 409 naming the item, what this warehouse has, what the pick needs, and what to do; the first line of the item', async () => {
    const err = await refuse(JSON.stringify({ item_id: ITEM, available: 2, picking: 5, staging: 0 }));
    expect(err?.code).toBe('conflict');
    expect(err?.message).toBe(
      'Pen, black: This warehouse has only 2 to pick, and this pick needs 5. Transfer stock in from another warehouse, or pick fewer.',
    );
    expect(err?.details).toEqual({
      reason: 'pick_short_in_warehouse',
      itemId: ITEM,
      lineId: LINE1,
      available: 2,
      picking: 5,
      staging: 0,
    });
  });

  it('says none, and points at Staging here when it holds some', async () => {
    const err = await refuse(JSON.stringify({ item_id: ITEM, available: 0, picking: 3, staging: 1 }));
    expect(err?.message).toBe(
      'Pen, black: This warehouse has none to pick, and this pick needs 3. Transfer stock in from another warehouse, or pick fewer. 1 more is in Staging here; put it away first.',
    );
  });

  it('still says what to do without the numbers or the line', async () => {
    const err = await refuse(undefined, { data: null, error: { message: 'timeout' } });
    expect(err).toMatchObject({
      code: 'conflict',
      message:
        "This warehouse doesn't hold enough of this item for the pick. Transfer stock in from another warehouse, or pick fewer.",
      details: { reason: 'pick_short_in_warehouse', itemId: null, lineId: null },
    });
    const unreadable = await refuse(JSON.stringify({ item_id: ITEM, available: 2, picking: 5, staging: 0 }), {
      data: null,
      error: { message: 'timeout' },
    });
    expect(unreadable?.message).toBe(
      'This warehouse has only 2 to pick, and this pick needs 5. Transfer stock in from another warehouse, or pick fewer.',
    );
    expect(unreadable?.details).toMatchObject({ lineId: null, available: 2 });
  });
});

describe('owed has one definition (pattern #26)', () => {
  it('order-requests.ts computes a line\'s owed units only through core lineOwedUnits', () => {
    const src = readFileSync(path.resolve(__dirname, 'order-requests.ts'), 'utf8');
    // The per-line inline copy the service used to carry in three places.
    expect(src).not.toMatch(
      /Math\.max\(\s*0\s*,\s*\(Number\(\w+\.quantity_requested\) \|\| 0\) - \(Number\(\w+\.quantity_fulfilled\) \|\| 0\)/,
    );
    expect(src).not.toMatch(/Math\.max\(0, quantity - \(Number\(line\.quantity_fulfilled\) \|\| 0\)\)/);
    expect((src.match(/lineOwedUnits\(/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect(src).not.toContain('Not enough PUT-AWAY stock');
  });
});

/**
 * 0499: complete_picking and complete_picking_with_racks answer an order
 * outside the caller's organizations as not found (P0002
 * order_request_not_found). The service maps it to the sentence the other
 * picking calls use, never a 500.
 */
describe('completePicking: order_request_not_found', () => {
  it.each(['complete_picking', 'complete_picking_with_racks'])('%s: a 404 with "Order not found."', async (fn) => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': { data: { warehouse_id: 'wh-1' }, error: null },
      [`rpc:${fn}`]: { data: null, error: { message: 'order_request_not_found', code: 'P0002' } },
    });
    const racks =
      fn === 'complete_picking_with_racks'
        ? [{ lineId: 'c0499000-0000-4000-8000-000000000002', racks: [{ locationId: 'c0499000-0000-4000-8000-000000000003', quantity: 1 }] }]
        : undefined;
    const err = await svc(stub)
      .completePicking('c0499000-0000-4000-8000-000000000001', racks as never)
      .then(
        () => null,
        (e: unknown) => e as { code: string; message: string },
      );
    expect(err).toMatchObject({ code: 'not_found', message: 'Order not found.' });
  });
});
