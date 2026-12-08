import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY,
  ORDER_WAREHOUSE_WRITE_REFUSED_COPY,
  type ModuleId,
  type Role,
} from '@stockpilot/core';

import { makeServiceContext, makeSupabaseStub, type QueryResult } from '@/test/supabase-mock';

vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('./notifications', () => ({ createNotification: vi.fn(async () => 'notif-1') }));
vi.mock('./integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));
vi.mock('@/lib/email/order-requests', () => ({ sendOrderRequestEmail: vi.fn(async () => {}) }));
vi.mock('@/lib/realtime/broadcast', () => ({ broadcastOrderChanged: vi.fn(async () => {}) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminHandle.client }));
const adminHandle: { client: unknown } = { client: null };

import { ServiceError } from './context';
import { OrderRequestsService } from './order-requests';

/**
 * Small fixes slice 2, review of the test stage (2026-10-05). The order
 * service refuses a change to an order outside the caller's warehouses with
 * ONE sentence on every path (core ORDER_WAREHOUSE_WRITE_REFUSED_COPY), and a
 * failed read of the caller's own access with another
 * (ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY), never a warehouse id:
 *
 *   - Cancel by an approver now asks write access to the order's warehouse,
 *     as Approve, Deny and every other approver action already did (an
 *     approver assigned to warehouse A could cancel a warehouse B order from
 *     the order page). The person who placed it still cancels it while it
 *     waits for approval, with no warehouse check: that is the requester's
 *     cancel, which a viewer may make.
 *   - Adding, changing and removing lines answered "User does not have read
 *     access to warehouse <uuid>." (loadEditableOrderHeader's own check).
 *   - A staff member whose assignments could not be read was told they do not
 *     work in the warehouse, even for their own.
 *
 * These run the REAL warehouse helpers (lib/auth/warehouse) against the stub:
 * staff assigned to wh-a only, the order in wh-b unless a test says otherwise.
 */

const FAILED: QueryResult = {
  data: null,
  error: { message: 'canceling statement due to statement timeout', code: '57014' },
};

function access(opts: { assignments?: QueryResult } = {}): Record<string, QueryResult> {
  return {
    'user_warehouse_assignments.select': opts.assignments ?? {
      data: [{ warehouse_id: 'wh-a', is_primary: true }],
      error: null,
    },
    'organization_members.select.maybeSingle': { data: { all_warehouses: false }, error: null },
  };
}

function svc(
  stub: ReturnType<typeof makeSupabaseStub>,
  opts: { role?: Role; userId?: string; permissions?: string[] } = {},
) {
  adminHandle.client = stub.client;
  return new (OrderRequestsService as unknown as new (ctx: unknown) => OrderRequestsService)(
    makeServiceContext(stub.client, {
      role: opts.role ?? 'staff',
      userId: opts.userId ?? 'appr-1',
      enabledModules: new Set<ModuleId>(['orders']),
      permissions: new Set(opts.permissions ?? ['orders:request', 'orders:approve', 'items:update']),
    }),
  );
}

const CANCELLED = {
  'rpc:cancel_order_request': { data: { id: 'ord-1', status: 'cancelled', order_number: 8 }, error: null },
};

function order(over: Record<string, unknown> = {}) {
  return {
    'order_requests.select': {
      data: {
        id: 'ord-1',
        status: 'approved',
        warehouse_id: 'wh-b',
        requester_user_id: 'someone-else',
        pick_slip_generated_at: null,
        order_number: 8,
        ...over,
      },
      error: null,
    },
  };
}

async function refusal(p: Promise<unknown>): Promise<Error & { code?: string; details?: Record<string, unknown> }> {
  const e = await p.then(
    () => {
      throw new Error('expected a refusal');
    },
    (x: unknown) => x,
  );
  return e as Error & { code?: string };
}

beforeEach(() => vi.clearAllMocks());

describe('cancel by an approver asks write access to the order\'s warehouse', () => {
  it("refuses a staff approver on another warehouse's order in the one sentence, before the function", async () => {
    const stub = makeSupabaseStub({ ...order(), ...access(), ...CANCELLED });
    const e = await refusal(svc(stub).cancel('ord-1', null));
    expect(e.name).toBe('ForbiddenError');
    expect(e.message).toBe(ORDER_WAREHOUSE_WRITE_REFUSED_COPY);
    expect(stub.rpcCalls).toHaveLength(0);
  });

  it("lets a staff approver cancel an order in their own warehouse", async () => {
    const stub = makeSupabaseStub({ ...order({ warehouse_id: 'wh-a' }), ...access(), ...CANCELLED });
    await svc(stub).cancel('ord-1', null);
    expect(stub.rpcCalls.map((c) => c.name)).toEqual(['cancel_order_request']);
  });

  it('lets the person who placed it cancel it while it waits for approval, wherever it is (the requester\'s cancel)', async () => {
    const stub = makeSupabaseStub({
      ...order({ status: 'pending_approval', requester_user_id: 'appr-1' }),
      ...access(),
      ...CANCELLED,
    });
    await svc(stub).cancel('ord-1', null);
    expect(stub.rpcCalls.map((c) => c.name)).toEqual(['cancel_order_request']);
    // Decided without reading the caller's warehouses.
    expect(stub.fromCalls).not.toContain('user_warehouse_assignments');
  });

  it('refuses the same approver on their own order once it is approved (an approver\'s cancel then)', async () => {
    const stub = makeSupabaseStub({ ...order({ requester_user_id: 'appr-1' }), ...access(), ...CANCELLED });
    const e = await refusal(svc(stub).cancel('ord-1', null));
    expect(e.message).toBe(ORDER_WAREHOUSE_WRITE_REFUSED_COPY);
    expect(stub.rpcCalls).toHaveLength(0);
  });

  it('keeps the read-only refusal for a viewer granted orders:approve on someone else\'s order', async () => {
    const stub = makeSupabaseStub({ ...order({ warehouse_id: 'wh-a' }), ...access(), ...CANCELLED });
    const e = await refusal(svc(stub, { role: 'viewer' }).cancel('ord-1', null));
    expect(e.message).toBe(
      'Your role is view-only, so nothing was saved. Ask an admin if you need to make changes.',
    );
    expect(stub.rpcCalls).toHaveLength(0);
  });

  it('says the access could not be checked when the assignments read failed, and changes nothing', async () => {
    const stub = makeSupabaseStub({
      ...order({ warehouse_id: 'wh-a' }),
      ...access({ assignments: FAILED }),
      ...CANCELLED,
    });
    const e = await refusal(svc(stub).cancel('ord-1', null));
    expect(e).toBeInstanceOf(ServiceError);
    expect(e).toMatchObject({ code: 'conflict', message: ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY });
    expect(stub.rpcCalls).toHaveLength(0);
  });

  it('refuses when the order read itself fails, before the function (never decides on a read that did not happen)', async () => {
    const stub = makeSupabaseStub({ 'order_requests.select': FAILED, ...access(), ...CANCELLED });
    await expect(svc(stub).cancel('ord-1', null)).rejects.toMatchObject({ code: 'internal_error' });
    expect(stub.rpcCalls).toHaveLength(0);
  });

  it("a manager's order is read in the organization, but no warehouse is checked: the role works in every warehouse", async () => {
    const stub = makeSupabaseStub({ ...order(), ...CANCELLED });
    await svc(stub, { role: 'manager', userId: 'mgr-1' }).cancel('ord-1', null);
    expect(stub.rpcCalls.map((c) => c.name)).toEqual(['cancel_order_request']);
    // S39: every caller's cancel reads the order in the organization first.
    expect(stub.fromCalls).toContain('order_requests');
    // No warehouse check. For a manager, getWarehouseAccess reads
    // `warehouses` (roleSeesEveryWarehouse) and never the assignments, so
    // `warehouses` is the read that would show a check; the assignments line
    // covers the staff branch.
    expect(stub.fromCalls).not.toContain('warehouses');
    expect(stub.fromCalls).not.toContain('user_warehouse_assignments');
  });
});

describe('adding, changing and removing items: the same sentence, never the warehouse id', () => {
  const line = {
    'order_request_lines.select': {
      data: { id: 'line-1', item_id: 'item-1', quantity_requested: 10, quantity_fulfilled: 0, quantity_picked: null, returned_quantity: 0 },
      error: null,
    },
  };

  it.each([
    ['addLines', (s: OrderRequestsService) => s.addLines('ord-1', [{ itemId: 'item-1', quantity: 2 }])],
    ['updateLineQuantity', (s: OrderRequestsService) => s.updateLineQuantity('ord-1', 'line-1', 4)],
    ['removeLine', (s: OrderRequestsService) => s.removeLine('ord-1', 'line-1')],
  ] as const)('%s by a staff approver on another warehouse\'s order', async (_name, run) => {
    const stub = makeSupabaseStub({ ...order(), ...access(), ...line });
    const e = await refusal(run(svc(stub)));
    expect(e.name).toBe('ForbiddenError');
    expect(e.message).toBe(ORDER_WAREHOUSE_WRITE_REFUSED_COPY);
    expect(e.message).not.toMatch(/wh-b|access to warehouse/);
    expect(stub.chains.get('order_request_lines.update')).toBeUndefined();
    expect(stub.chains.get('order_request_lines.delete')).toBeUndefined();
    expect(stub.chains.get('order_request_lines.insert')).toBeUndefined();
  });

  it('says the access could not be checked when the assignments read failed', async () => {
    const stub = makeSupabaseStub({ ...order({ warehouse_id: 'wh-a' }), ...access({ assignments: FAILED }), ...line });
    const e = await refusal(svc(stub).updateLineQuantity('ord-1', 'line-1', 4));
    expect(e).toMatchObject({ code: 'conflict', message: ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY });
    expect(stub.chains.get('order_request_lines.update')).toBeUndefined();
  });
});

describe('every other approver action: a failed access read is not "a warehouse you don\'t work in"', () => {
  it('Approve on an order in their own warehouse, with the assignments read failing: the retry sentence', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': { data: { warehouse_id: 'wh-a' }, error: null },
      ...access({ assignments: FAILED }),
    });
    const e = await refusal(svc(stub).approve('ord-1', null));
    expect(e).toMatchObject({ code: 'conflict', message: ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY });
    expect(stub.rpcCalls).toHaveLength(0);
  });

  it('Approve on another warehouse\'s order with the access read fine: the one sentence', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': { data: { warehouse_id: 'wh-b' }, error: null },
      ...access(),
    });
    const e = await refusal(svc(stub).approve('ord-1', null));
    expect(e.name).toBe('ForbiddenError');
    expect(e.message).toBe(ORDER_WAREHOUSE_WRITE_REFUSED_COPY);
  });
});

describe('Hold available stock and the needed-by date say the same sentence (one rule, one answer)', () => {
  it('Hold: a staff approver outside the warehouse', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': { data: { warehouse_id: 'wh-b' }, error: null },
      ...access(),
    });
    const e = await refusal(svc(stub).holdStock('ord-1'));
    expect(e).toBeInstanceOf(ServiceError);
    expect(e).toMatchObject({ code: 'forbidden', message: ORDER_WAREHOUSE_WRITE_REFUSED_COPY, details: { reason: 'forbidden' } });
    expect(stub.rpcCalls).toHaveLength(0);
  });

  it('Hold: the access could not be read', async () => {
    const stub = makeSupabaseStub({
      'order_requests.select.maybeSingle': { data: { warehouse_id: 'wh-a' }, error: null },
      ...access({ assignments: FAILED }),
    });
    const e = await refusal(svc(stub).holdStock('ord-1'));
    expect(e).toMatchObject({ code: 'conflict', message: ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY });
    expect(stub.rpcCalls).toHaveLength(0);
  });

  const revise = (s: OrderRequestsService) =>
    s.reviseNeededBy({
      id: 'ord-1',
      neededByLocal: '2026-10-20T10:00',
      expectedNeededBy: null,
      reason: 'Moved by the school',
    });
  const neededByOrder = (wh: string) => ({
    'order_requests.select.maybeSingle': {
      data: {
        id: 'ord-1',
        organization_id: 'org-test',
        warehouse_id: wh,
        status: 'approved',
        needed_by: null,
        order_number: 8,
        fulfillment_type: 'pickup',
        requester_name: 'Lena Hale',
        assigned_delivery_user_id: null,
      },
      error: null,
    },
    'organizations.select.maybeSingle': { data: { timezone: 'America/Los_Angeles' }, error: null },
  });

  it('Needed-by: a staff approver outside the warehouse', async () => {
    const stub = makeSupabaseStub({ ...neededByOrder('wh-b'), ...access() });
    const e = await refusal(revise(svc(stub)));
    expect(e).toMatchObject({ code: 'forbidden', message: ORDER_WAREHOUSE_WRITE_REFUSED_COPY, details: { reason: 'forbidden' } });
    expect(stub.rpcCalls).toHaveLength(0);
  });

  it('Needed-by: the access could not be read (retryable, nothing changed)', async () => {
    const stub = makeSupabaseStub({ ...neededByOrder('wh-a'), ...access({ assignments: FAILED }) });
    const e = await refusal(revise(svc(stub)));
    expect(e).toMatchObject({
      code: 'conflict',
      message: ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY,
      details: { reason: 'failed', retryable: true },
    });
    expect(stub.rpcCalls).toHaveLength(0);
  });
});

/**
 * Security slice E (0416): the six order functions an approver calls refuse a
 * caller outside the order's warehouse themselves (42501 forbidden, hint
 * warehouse_write). The service asks the same first, so the function's answer
 * reaches it only when the two disagree for a moment: an assignment removed
 * between the service's check and the call, or (cancel) the approver's own
 * order read as pending, so no warehouse was asked, and approved before the
 * call. Either way it is the one sentence, never "Missing permission:
 * orders:approve" or "You can only cancel your own requests" (what each
 * method's `includes('forbidden')` arm says).
 */
describe("the functions' own warehouse refusal (slice E, 0416) is the one sentence", () => {
  const OUTSIDE = {
    data: null,
    error: { code: '42501', message: 'forbidden', hint: 'warehouse_write' },
  } satisfies QueryResult;
  const inOwnWarehouse = { 'order_requests.select.maybeSingle': { data: { warehouse_id: 'wh-a' }, error: null } };

  it.each([
    ['approve', 'approve_order_request', (s: OrderRequestsService) => s.approve('ord-1', null)],
    ['approvePartial', 'approve_partial', (s: OrderRequestsService) => s.approvePartial('ord-1')],
    ['closePartial', 'close_partial', (s: OrderRequestsService) => s.closePartial('ord-1')],
    ['resumeFulfillment', 'resume_fulfillment', (s: OrderRequestsService) => s.resumeFulfillment('ord-1')],
    ['reopenPicking', 'reopen_picking', (s: OrderRequestsService) => s.reopenPicking('ord-1', 'Miscount')],
  ] as const)(
    '%s: the app check passed (their own warehouse), the function refused: the one sentence, not a missing permission',
    async (_name, fn, run) => {
      const stub = makeSupabaseStub({ ...inOwnWarehouse, ...access(), [`rpc:${fn}`]: OUTSIDE });
      const e = await refusal(run(svc(stub)));
      expect(stub.rpcCalls.map((c) => c.name)).toEqual([fn]);
      expect(e.name).toBe('ForbiddenError');
      expect(e).toMatchObject({ code: 'forbidden', message: ORDER_WAREHOUSE_WRITE_REFUSED_COPY });
    },
  );

  it('a plain forbidden from the same functions still reads as the missing permission (only the hint changes it)', async () => {
    const stub = makeSupabaseStub({
      ...inOwnWarehouse,
      ...access(),
      'rpc:approve_order_request': { data: null, error: { code: '42501', message: 'forbidden' } },
    });
    const e = await refusal(svc(stub).approve('ord-1', null));
    expect(e).toMatchObject({ code: 'forbidden', message: 'You do not have access to do that.' });
  });

  it("cancel: the approver's own order read as pending (no warehouse asked), approved before the call: the function refuses it, in the one sentence", async () => {
    // The service reads the order as the approver's own pending request in
    // warehouse B, so it asks no warehouse (the requester's cancel) and calls
    // the function, which finds it approved under its lock and refuses.
    const stub = makeSupabaseStub({
      ...order({ status: 'pending_approval', requester_user_id: 'appr-1' }),
      ...access(),
      'rpc:cancel_order_request': OUTSIDE,
    });
    const e = await refusal(svc(stub).cancel('ord-1', null));
    expect(stub.fromCalls).not.toContain('user_warehouse_assignments');
    expect(stub.rpcCalls.map((c) => c.name)).toEqual(['cancel_order_request']);
    expect(e.name).toBe('ForbiddenError');
    expect(e).toMatchObject({ code: 'forbidden', message: ORDER_WAREHOUSE_WRITE_REFUSED_COPY });
  });

  it("cancel: a manager's cancel refused by the function the same way (an assignment-free role never meets it, but the words do not depend on who)", async () => {
    // The order is read in the organization first (S39), then the function refuses.
    const stub = makeSupabaseStub({ ...order(), 'rpc:cancel_order_request': OUTSIDE });
    const e = await refusal(svc(stub, { role: 'manager', userId: 'mgr-1' }).cancel('ord-1', null));
    expect(stub.rpcCalls.map((c) => c.name)).toEqual(['cancel_order_request']);
    expect(e).toMatchObject({ code: 'forbidden', message: ORDER_WAREHOUSE_WRITE_REFUSED_COPY });
  });
});
