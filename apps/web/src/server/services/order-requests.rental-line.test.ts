import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';

import { makeServiceContext, makeSupabaseStub, type MockCall } from '@/test/supabase-mock';

/**
 * An order with a rental line answers with its own sentence when the database
 * refuses it: the order actions (approve, approve partial, pick slip, resume,
 * hold stock) and the return exchange paths. Mapped by hint, the item's name
 * read from the detail, status 400 with details.reason the hint.
 */

vi.mock('@/lib/auth/warehouse', () => ({ assertWarehouseAccess: vi.fn(), getWarehouseAccess: vi.fn() }));
vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('./integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));
vi.mock('@/lib/email/order-requests', () => ({ sendOrderRequestEmail: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => makeSupabaseStub().client }));
vi.mock('@/lib/realtime/broadcast', () => ({ broadcastOrderChanged: vi.fn(async () => {}) }));
vi.mock('./lib/inventory-list-cache', () => ({ invalidateInventoryListAfterWrite: vi.fn() }));
vi.mock('next/server', () => ({ after: () => {}, NextResponse: { json: (b: unknown, i?: { status?: number }) => ({ body: b, status: i?.status ?? 200 }) } }));

import { serviceErrorResponse } from '@/server/lib/service-error-response';

import { OrderRequestsService } from './order-requests';
import { returnRpcError } from './returns';

const ORDER = 'ord-1';
const ITEM = '00000000-0000-4000-8000-000000000001';
const NAME = 'Sample Projector';
const ORDER_WORDS = `${NAME} is a rental item and can't be on an order. Remove it from the order, then try again.`;
const REPLACEMENT_WORDS = `${NAME} is a rental item and can't be on an order. A replacement's items are changed from its return: change or cancel the replacement there, then try again.`;

const detail = (extra: Record<string, unknown> = {}) => JSON.stringify({ item_id: ITEM, ...extra });
const refusal = (hint: string, details: string | null = detail()) => ({
  data: null,
  error: { code: 'P0001', hint, message: hint, ...(details === null ? {} : { details }) },
});

function svc(stub: ReturnType<typeof makeSupabaseStub>) {
  return new (OrderRequestsService as unknown as new (ctx: unknown) => OrderRequestsService)(
    makeServiceContext(stub.client, {
      role: 'manager',
      userId: 'mgr-1',
      enabledModules: new Set<ModuleId>(['orders', 'returns']),
    }),
  );
}

/** The caller's own read of the order's line for the item: its name. */
const LINE = { data: { item: { name: NAME } }, error: null };

/** The order header: ordinary, or a replacement for an RMA. */
const header = (replacement = false) => ({
  data: { warehouse_id: 'wh-1', status: 'approved', replacement_for_return_id: replacement ? 'rma-1' : null },
  error: null,
});

beforeEach(() => vi.clearAllMocks());

const REFUSED = { code: 'validation_error', details: { reason: 'order_line_rental' } };

describe('an order with a rental line answers with its own sentence when the database refuses it', () => {
  it('approve', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': header(),
      'order_request_lines.select.maybeSingle': LINE,
      'rpc:approve_order_request': refusal('order_line_rental'),
    });
    await expect(svc(stub).approve(ORDER)).rejects.toMatchObject({ ...REFUSED, message: ORDER_WORDS });
  });

  it('approve partial', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': header(),
      'order_request_lines.select.maybeSingle': LINE,
      'rpc:approve_partial': refusal('order_line_rental'),
    });
    await expect(svc(stub).approvePartial(ORDER)).rejects.toMatchObject({ ...REFUSED, message: ORDER_WORDS });
  });

  it('generate pick slip (the status write)', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': header(),
      'order_request_lines.select.maybeSingle': LINE,
      'order_requests.update.maybeSingle': refusal('order_line_rental'),
    });
    await expect(svc(stub).generatePickSlip(ORDER)).rejects.toMatchObject({ ...REFUSED, message: ORDER_WORDS });
  });

  it('resume from backorder', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': header(),
      'order_request_lines.select.maybeSingle': LINE,
      'rpc:resume_fulfillment': refusal('order_line_rental'),
    });
    await expect(svc(stub).resumeFulfillment(ORDER)).rejects.toMatchObject({ ...REFUSED, message: ORDER_WORDS });
  });

  it('hold stock names the same item and carries the hold hint', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select': header(),
      'order_request_lines.select.maybeSingle': LINE,
      'rpc:hold_order_stock': refusal('order_hold_rental'),
    });
    await expect(svc(stub).holdStock(ORDER)).rejects.toMatchObject({
      code: 'validation_error',
      message: ORDER_WORDS,
      details: { reason: 'order_hold_rental' },
    });
  });

  it('a replacement order is told where its items are changed, not to remove a line', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': header(true),
      'order_request_lines.select.maybeSingle': LINE,
      'rpc:resume_fulfillment': refusal('order_line_rental'),
    });
    await expect(svc(stub).resumeFulfillment(ORDER)).rejects.toMatchObject({ ...REFUSED, message: REPLACEMENT_WORDS });
  });

  const UNNAMED = (next = 'Remove it from the order, then try again.') =>
    `One of the items is a rental item and can't be on an order. ${next}`;

  async function approveWith(details: string | null, lineRead: unknown) {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': header(),
      'order_request_lines.select.maybeSingle': lineRead as never,
      'rpc:approve_order_request': refusal('order_line_rental', details),
    });
    return { stub, e: await svc(stub).approve(ORDER).catch((x: unknown) => x) };
  }

  it('the name comes from the caller read of the order line, and the read asks for that item on that order only', async () => {
    let seen: MockCall | null = null;
    const { e } = await approveWith(detail(), (call: MockCall) => {
      seen = call;
      return LINE;
    });
    expect((e as Error).message).toBe(ORDER_WORDS);
    expect(JSON.stringify(seen!.args)).toContain(ITEM);
    expect(JSON.stringify(seen!.args)).toContain(ORDER);
  });

  it('an id that is not a line of the order (no row), a failed read, an unreadable item: unnamed', async () => {
    for (const lineRead of [
      { data: null, error: null },
      { data: null, error: { code: '42501', message: 'denied' } },
      { data: { item: null }, error: null },
      { data: { item: { name: '  ' } }, error: null },
    ]) {
      const { e } = await approveWith(detail(), lineRead);
      expect(e).toMatchObject({ code: 'validation_error', message: UNNAMED(), details: { reason: 'order_line_rental' } });
    }
  });

  it('a detail with no usable id, or not a uuid, runs no line read and is unnamed', async () => {
    for (const details of ['not json', null, JSON.stringify({ name: NAME }), JSON.stringify({ item_id: 'abc' }), JSON.stringify({ item_id: 7 })]) {
      const { stub, e } = await approveWith(details, LINE);
      expect((e as Error).message).toBe(UNNAMED());
      expect(stub.fromCalls).not.toContain('order_request_lines');
    }
  });

  it('a name carried in the detail is ignored', async () => {
    const { e } = await approveWith(detail({ name: 'Injected Name' }), { data: null, error: null });
    expect((e as Error).message).toBe(UNNAMED());
    const named = await approveWith(detail({ name: 'Injected Name' }), LINE);
    expect((named.e as Error).message).toBe(ORDER_WORDS);
  });

  it('a read that throws never replaces the refusal', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': header(),
      'order_request_lines.select.maybeSingle': () => {
        throw new Error('boom');
      },
      'rpc:approve_order_request': refusal('order_line_rental'),
    });
    await expect(svc(stub).approve(ORDER)).rejects.toMatchObject({ code: 'validation_error', message: UNNAMED() });
  });

  it('answers as a 400 with the sentence and the hint, as the order routes answer a refusal', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': header(),
      'order_request_lines.select.maybeSingle': LINE,
      'rpc:approve_order_request': refusal('order_line_rental'),
    });
    const e = await svc(stub).approve(ORDER).catch((x: unknown) => x);
    const res = serviceErrorResponse(e, 'test') as unknown as { body: unknown; status: number };
    expect(res.status).toBe(400);
    expect(res.body).toEqual({
      error: 'validation_error',
      message: ORDER_WORDS,
      details: { reason: 'order_line_rental' },
    });
  });

  it('other refusals keep their words (no hint, other hint)', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': header(),
      'order_request_lines.select.maybeSingle': LINE,
      'rpc:approve_order_request': { data: null, error: { code: 'P0001', message: 'insufficient_stock' } },
    });
    await expect(svc(stub).approve(ORDER)).rejects.toMatchObject({
      message: 'Not enough stock to approve. Reduce quantities or top up the short items.',
    });
    const other = makeSupabaseStub({
      'order_requests.select.maybeSingle': header(),
      'order_request_lines.select.maybeSingle': LINE,
      'rpc:approve_order_request': refusal('some_other_hint'),
    });
    await expect(svc(other).approve(ORDER)).rejects.toMatchObject({ code: 'internal_error' });
  });
});

describe('the return exchange paths without a read (returnRpcError)', () => {
  it.each(['order_line_rental', 'order_hold_rental'])('%s says the exchange line is changed or declined, unnamed', (hint) => {
    const e = returnRpcError({ code: 'P0001', hint, message: hint, details: detail({ name: NAME }) }, { action: 'approve' });
    expect(e).toMatchObject({
      code: 'validation_error',
      message: "One of the items is a rental item and can't be on an order. Change or decline that exchange line, then try again.",
      details: { reason: hint },
    });
  });
});
