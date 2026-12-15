import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub, type MockCall } from '@/test/supabase-mock';

import type { ModuleId } from '@stockpilot/core';

/**
 * RMAService's exchange (returns RX-2, migration 0396): the approval that
 * creates the linked replacement order, changing, cancelling, releasing and
 * preparing it, the candidates search, the kill switch, and (RX-3) the
 * requester paths letting an exchange through to the database. Every write is one database function; the
 * replacement order's own trail (audit, events) and every message run only
 * for the call that answered `changed: true`.
 */

const auditMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
vi.mock('@/server/services/audit', () => ({ audit: auditMock, insertAuditRowReported: vi.fn(async () => true) }));
vi.mock('./audit', () => ({ audit: auditMock, insertAuditRowReported: vi.fn(async () => true) }));

const dispatchMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
vi.mock('./integration-events', () => ({ dispatchEvent: dispatchMock }));

const notifyRequester = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
vi.mock('./returns-notify', () => ({
  notifyRequesterReturnEvent: notifyRequester,
  notifyStaffNewReturnRequest: vi.fn(async () => undefined),
}));

vi.mock('./returns-workbench', () => ({
  buildReturnWorkbench: vi.fn(async (_ctx: unknown, id: string) => ({ return: { id } })),
  buildReturnListPage: vi.fn(async () => ({ rows: [] })),
}));

const invalidateMock = vi.hoisted(() => vi.fn());
vi.mock('./lib/inventory-list-cache', () => ({ invalidateInventoryListAfterWrite: invalidateMock }));


// The completion email when an RMA cancel closes a part-handed-over replacement.
const returnPromptMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ sent: true })));
vi.mock('@/server/email/return-prompt', () => ({ maybeSendReturnPrompt: returnPromptMock }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ admin: true }) }));

const prepareMock = vi.hoisted(() =>
  vi.fn(async (_id: string, _opts: unknown) => ({
    ran: [{ step: 'pick_slip', outcome: 'done' }],
    status: 'staged_for_pickup',
    fulfillmentType: 'pickup',
  })),
);
vi.mock('./order-requests', () => ({
  OrderRequestsService: vi.fn(function () {
    return { prepareForHandover: prepareMock };
  }),
}));


import { RMAService } from './returns';

/**
 * A rental line on a replacement order, met on the return exchange paths: the
 * sentence names the item through a read the caller makes as themselves, only
 * for an item this return's exchange asks for, and a read that finds nothing
 * or fails leaves the sentence unnamed without changing the refusal.
 */

const MODULES = new Set<ModuleId>(['returns', 'orders']);
const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const RET_ID = '55555555-5555-4555-8555-555555555555';
const RLINE_ID = '66666666-6666-4666-8666-666666666666';
const XLINE_ID = '77777777-7777-4777-8777-777777777777';
const ITEM = '33333333-3333-4333-8333-333333333333';
const OTHER = '44444444-4444-4444-8444-444444444444';
const NAME = 'Sample Projector';
const NAMED = `${NAME} is a rental item and can't be on an order. Change or decline that exchange line, then try again.`;
const UNNAMED = "One of the items is a rental item and can't be on an order. Change or decline that exchange line, then try again.";

const HEADER = {
  id: RET_ID,
  organization_id: 'org-test',
  order_request_id: ORDER_ID,
  return_number: 'RMA-20261005-ABC123',
  status: 'requested',
  source: 'requester',
  order_request: { order_number: 103, warehouse_id: 'wh-1' },
};
const DECISION = {
  lines: [{ returnLineId: RLINE_ID, disposition: 'restock' as const, restock: { target: 'original' as const } }],
  exchange: [{ action: 'approve' as const, exchangeLineId: XLINE_ID }],
};
const refusal = (hint: string, itemId: string, extra: Record<string, unknown> = {}) => ({
  data: null,
  error: { code: 'P0001', hint, message: hint, details: JSON.stringify({ item_id: itemId, ...extra }) },
});

function svcFor(results: Record<string, unknown>) {
  const stub = makeSupabaseStub({
    'returns.select': { data: [HEADER], error: null },
    'return_exchange_lines.select': { data: [{ requested_item_id: ITEM, approved_item_id: null }], error: null },
    'inventory_items.select.maybeSingle': { data: { name: NAME }, error: null },
    ...results,
  } as never);
  return { stub, svc: new RMAService(makeServiceContext(stub.client, { role: 'manager', enabledModules: MODULES })) };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('an order with a rental line answers with its own sentence on the return exchange paths', () => {
  it.each(['order_line_rental', 'order_hold_rental'])('approve: %s names an item the exchange asks for, read as the caller', async (hint) => {
    const { stub, svc } = svcFor({ 'rpc:approve_return': refusal(hint, ITEM) });
    await expect(svc.approve(RET_ID, { expectedRevision: 0, decision: DECISION })).rejects.toMatchObject({
      code: 'validation_error',
      message: NAMED,
      details: { reason: hint },
    });
    expect(stub.fromCalls).toContain('inventory_items');
  });

  it('change: the same sentence', async () => {
    const { svc } = svcFor({ 'rpc:change_return_replacement': refusal('order_hold_rental', ITEM) });
    await expect(
      svc.changeReplacement(RET_ID, {
        expectedRevision: 1,
        reason: 'swap',
        lines: [{ exchangeLineId: XLINE_ID, itemId: ITEM, quantity: 1 }],
      }),
    ).rejects.toMatchObject({ code: 'validation_error', message: NAMED });
  });

  it('an item that is not on this return is not read: unnamed', async () => {
    const { stub, svc } = svcFor({ 'rpc:approve_return': refusal('order_line_rental', OTHER) });
    await expect(svc.approve(RET_ID, { expectedRevision: 0, decision: DECISION })).rejects.toMatchObject({ message: UNNAMED });
    expect(stub.fromCalls).not.toContain('inventory_items');
  });

  it('an empty or failed read is unnamed, and a name in the detail is ignored', async () => {
    for (const read of [
      { data: null, error: null },
      { data: null, error: { code: '42501', message: 'denied' } },
    ]) {
      const { svc } = svcFor({
        'inventory_items.select.maybeSingle': read,
        'rpc:approve_return': refusal('order_line_rental', ITEM, { name: 'Injected Name' }),
      });
      await expect(svc.approve(RET_ID, { expectedRevision: 0, decision: DECISION })).rejects.toMatchObject({
        code: 'validation_error',
        message: UNNAMED,
      });
    }
    const { svc } = svcFor({ 'rpc:approve_return': refusal('order_line_rental', ITEM, { name: 'Injected Name' }) });
    await expect(svc.approve(RET_ID, { expectedRevision: 0, decision: DECISION })).rejects.toMatchObject({ message: NAMED });
  });
});
