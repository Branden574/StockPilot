import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub, type MockCall } from '@/test/supabase-mock';

import {
  OPEN_PO_CHECK_REPORT_TAG,
  OPEN_PO_LINE_READ_LIMIT,
  OPEN_PO_LINE_READ_PAGES,
  openPurchaseOrdersForItem,
} from './open-purchase-orders-for-item';

import { reportError } from '@/lib/error-reporter';

/**
 * The open purchase order lookup reads an item's lines in pages of
 * OPEN_PO_LINE_READ_LIMIT, in a fixed order (the line id), so a line received
 * in full on a still-receivable order cannot push an open line out of the
 * read. Made-up data only.
 */
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));

const ITEM = '11111111-1111-4111-8111-111111111111';

function row(poId: string, ordered: number, received: number) {
  return {
    purchase_order_id: poId,
    quantity_ordered: ordered,
    quantity_received: received,
    purchase_orders: {
      id: poId,
      po_number: poId.toUpperCase(),
      status: 'ordered',
      suppliers: { name: 'Sample Supply Co' },
    },
  };
}

const closed = (n: number) => Array.from({ length: n }, (_, i) => row(`po-c${i}`, 5, 5));

/** Answers each read from `all` by its `.range` window, like PostgREST. */
function stubOver(all: unknown[], failOnPage?: number) {
  return makeSupabaseStub({
    'purchase_order_items.select': (call: MockCall) => {
      const r = call.args[call.methods.indexOf('range')] as [number, number];
      if (failOnPage !== undefined && r[0] === failOnPage * OPEN_PO_LINE_READ_LIMIT) {
        return { data: null, error: { message: 'boom' } };
      }
      return { data: all.slice(r[0], r[1] + 1), error: null };
    },
  });
}

const run = (s: ReturnType<typeof stubOver>) =>
  openPurchaseOrdersForItem(makeServiceContext(s.client) as never, ITEM);

const ranges = (s: ReturnType<typeof stubOver>) =>
  (s.chainArgsAll.get('purchase_order_items.select') ?? []).map(
    (a, i) => a[s.chainsAll.get('purchase_order_items.select')![i]!.indexOf('range')],
  );

beforeEach(() => vi.clearAllMocks());

describe('openPurchaseOrdersForItem paging', () => {
  it('fewer than a page of lines is one read, ordered by the primary key', async () => {
    const s = stubOver([row('po-1', 10, 0), ...closed(3)]);
    const res = await run(s);
    expect(res).toMatchObject({ kind: 'checked', warning: { purchaseOrders: [{ id: 'po-1' }] } });
    expect(ranges(s)).toEqual([[0, 49]]);
    const m = s.chainsAll.get('purchase_order_items.select')![0]!;
    expect(s.chainArgsAll.get('purchase_order_items.select')![0]![m.indexOf('order')]).toEqual([
      'id',
      { ascending: true },
    ]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('an open line on page 2, behind a full page of received lines, is found in two reads', async () => {
    const s = stubOver([...closed(OPEN_PO_LINE_READ_LIMIT), row('po-open', 8, 3)]);
    const res = await run(s);
    expect(res).toMatchObject({
      kind: 'checked',
      warning: { purchaseOrders: [{ id: 'po-open', quantityExpected: 5 }] },
    });
    expect(ranges(s)).toEqual([
      [0, 49],
      [50, 99],
    ]);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('a full page followed by an empty one ends with two reads', async () => {
    const s = stubOver(closed(OPEN_PO_LINE_READ_LIMIT));
    expect(await run(s)).toEqual({ kind: 'checked', warning: null });
    expect(ranges(s)).toHaveLength(2);
  });

  it('a page 2 error answers failed and is reported', async () => {
    const s = stubOver([...closed(OPEN_PO_LINE_READ_LIMIT), row('po-open', 8, 3)], 1);
    expect(await run(s)).toEqual({ kind: 'failed' });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError).mock.calls[0]![1]).toMatchObject({ tag: OPEN_PO_CHECK_REPORT_TAG });
  });

  it('at the ceiling with an open order found: checked with it, one report', async () => {
    const all = [row('po-open', 8, 3), ...closed(OPEN_PO_LINE_READ_PAGES * OPEN_PO_LINE_READ_LIMIT)];
    const s = stubOver(all);
    const res = await run(s);
    expect(res).toMatchObject({ kind: 'checked', warning: { purchaseOrders: [{ id: 'po-open' }] } });
    expect(ranges(s)).toHaveLength(OPEN_PO_LINE_READ_PAGES);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError).mock.calls[0]![1]).toMatchObject({ tag: OPEN_PO_CHECK_REPORT_TAG });
  });

  it('at the ceiling with none found: failed, one report', async () => {
    const s = stubOver(closed(OPEN_PO_LINE_READ_PAGES * OPEN_PO_LINE_READ_LIMIT + 5));
    expect(await run(s)).toEqual({ kind: 'failed' });
    expect(ranges(s)).toHaveLength(OPEN_PO_LINE_READ_PAGES);
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it('exactly the ceiling of lines with the last page full and nothing after is still reported', async () => {
    // The last page allowed is full, so more lines cannot be ruled out.
    const s = stubOver(closed(OPEN_PO_LINE_READ_PAGES * OPEN_PO_LINE_READ_LIMIT));
    expect(await run(s)).toEqual({ kind: 'failed' });
  });
});
