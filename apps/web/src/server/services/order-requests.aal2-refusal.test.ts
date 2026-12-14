import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('@/lib/auth/warehouse', () => ({ assertWarehouseAccess: vi.fn() }));
vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('./integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));
vi.mock('@/lib/email/order-requests', () => ({ sendOrderRequestEmail: vi.fn(async () => {}) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => makeSupabaseStub({}).client }));
vi.mock('next/server', () => ({ after: () => undefined }));

import { audit } from './audit';
import { OrderRequestsService } from './order-requests';

/**
 * The database asks a session that owes its authenticator code for it on
 * approve_order_request, approve_partial and complete_picking (42501, hint
 * aal2_required). The service answers the step-up refusal; a 42501 with no
 * hint is mapped as it always was.
 */

const ORDER = '11111111-1111-4111-8111-111111111111';
const LINE = '22222222-2222-4222-8222-222222222222';
const RACK = '33333333-3333-4333-8333-333333333333';

function svcWith(results: Record<string, unknown>) {
  const stub = makeSupabaseStub({
    'order_requests.select.maybeSingle': { data: { id: ORDER, warehouse_id: 'wh-1', status: 'pending' }, error: null },
    'order_request_lines.select': { data: [], error: null },
    ...results,
  } as never);
  const svc = new (OrderRequestsService as unknown as new (ctx: unknown) => OrderRequestsService)(
    makeServiceContext(stub.client, {
      role: 'manager',
      userId: 'mgr-1',
      enabledModules: new Set<ModuleId>(['orders']),
    }),
  );
  return { svc, stub };
}

const owed = {
  data: null,
  error: { code: '42501', hint: 'aal2_required', message: 'Enter your authenticator code to continue.' },
};
const noHint = {
  data: null,
  error: { code: '42501', message: 'Enter your authenticator code to continue.' },
};

const STEP_UP = { code: 'forbidden', details: { reason: 'aal2_required' } };

beforeEach(() => vi.clearAllMocks());

describe('orders: the authenticator-code refusal', () => {
  it('approve answers the step-up refusal and announces nothing', async () => {
    const { svc } = svcWith({ 'rpc:approve_order_request': owed });
    await expect(svc.approve(ORDER)).rejects.toMatchObject(STEP_UP);
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
  });

  it('approvePartial answers the step-up refusal', async () => {
    const { svc } = svcWith({ 'rpc:approve_partial': owed });
    await expect(svc.approvePartial(ORDER)).rejects.toMatchObject(STEP_UP);
    expect(vi.mocked(audit)).not.toHaveBeenCalled();
  });

  it('completePicking answers the step-up refusal (no racks)', async () => {
    const { svc, stub } = svcWith({ 'rpc:complete_picking': owed });
    await expect(svc.completePicking(ORDER)).rejects.toMatchObject(STEP_UP);
    expect(stub.rpcCalls.map((c) => c.name)).toEqual(['complete_picking']);
  });

  it('completePicking answers the step-up refusal (chosen racks)', async () => {
    const { svc, stub } = svcWith({ 'rpc:complete_picking_with_racks': owed });
    await expect(
      svc.completePicking(ORDER, [{ lineId: LINE, racks: [{ locationId: RACK, quantity: 1 }] }]),
    ).rejects.toMatchObject(STEP_UP);
    expect(stub.rpcCalls.map((c) => c.name)).toEqual(['complete_picking_with_racks']);
  });

  it('a 42501 without the hint is not read as the step-up refusal', async () => {
    for (const run of [
      () => svcWith({ 'rpc:approve_order_request': noHint }).svc.approve(ORDER),
      () => svcWith({ 'rpc:approve_partial': noHint }).svc.approvePartial(ORDER),
      () => svcWith({ 'rpc:complete_picking': noHint }).svc.completePicking(ORDER),
      () =>
        svcWith({ 'rpc:complete_picking_with_racks': noHint }).svc.completePicking(ORDER, [
          { lineId: LINE, racks: [{ locationId: RACK, quantity: 1 }] },
        ]),
    ]) {
      const e = await run().catch((x: unknown) => x);
      expect((e as { details?: { reason?: string } }).details?.reason).not.toBe('aal2_required');
      expect(e).toMatchObject({ code: 'internal_error' });
    }
  });
});
