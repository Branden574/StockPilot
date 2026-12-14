import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import type { ModuleId } from '@stockpilot/core';

/**
 * The database asks a session that owes its authenticator code for it on
 * create_return_request, approve_return and receive_return (42501, hint
 * aal2_required). The service answers the step-up refusal the web's prompt and
 * the phone's code screen read; a 42501 with any other hint is mapped as it
 * always was.
 */

vi.mock('@/server/services/audit', () => ({ audit: vi.fn(async () => undefined), insertAuditRowReported: vi.fn(async () => true) }));
vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined), insertAuditRowReported: vi.fn(async () => true) }));
vi.mock('./integration-events', () => ({ dispatchEvent: vi.fn(async () => undefined) }));
vi.mock('./returns-notify', () => ({
  notifyRequesterReturnEvent: vi.fn(async () => undefined),
  notifyStaffNewReturnRequest: vi.fn(async () => undefined),
}));
vi.mock('./returns-workbench', () => ({
  buildReturnWorkbench: vi.fn(async (_ctx: unknown, id: string) => ({ return: { id } })),
  buildReturnListPage: vi.fn(async () => ({ rows: [] })),
}));
vi.mock('./lib/inventory-list-cache', () => ({ invalidateInventoryListAfterWrite: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => makeSupabaseStub({}).client }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));

import { RMAService, returnRpcError } from './returns';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const OLINE_ID = '22222222-2222-4222-8222-222222222222';
const RET_ID = '55555555-5555-4555-8555-555555555555';
const RLINE_ID = '66666666-6666-4666-8666-666666666666';

const HEADER = {
  id: RET_ID,
  organization_id: 'org-test',
  order_request_id: ORDER_ID,
  return_number: 'RMA-20261005-ABC123',
  status: 'requested',
  source: 'requester',
  order_request: { order_number: 103, warehouse_id: 'wh-1' },
};

function svcFor(results: Record<string, unknown>) {
  const stub = makeSupabaseStub({
    'returns.select': { data: [HEADER], error: null },
    'return_lines.select': { data: [], error: null },
    'order_requests.select': { data: [{ id: ORDER_ID, organization_id: 'org-test', status: 'completed' }], error: null },
    ...results,
  } as never);
  const svc = new RMAService(
    makeServiceContext(stub.client, { role: 'manager', enabledModules: new Set<ModuleId>(['returns']) }),
  );
  return { stub, svc };
}

const refusal = (hint: string | null) => ({
  data: null,
  error: { code: '42501', hint, message: 'Enter your authenticator code to continue.', details: null },
});

const CREATE = { lines: [{ orderRequestLineId: OLINE_ID, quantity: 1, disposition: 'restock' as const }] };
const DECISION = { lines: [{ returnLineId: RLINE_ID, disposition: 'restock' as const, restock: { target: 'original' as const } }] };

const STEP_UP = { code: 'forbidden', details: { reason: 'aal2_required' } };

beforeEach(() => vi.clearAllMocks());

describe('returns: the authenticator-code refusal', () => {
  it('create_return_request answers the step-up refusal', async () => {
    const { svc } = svcFor({ 'rpc:create_return_request': refusal('aal2_required') });
    await expect(svc.createFromOrder(ORDER_ID, CREATE)).rejects.toMatchObject(STEP_UP);
  });

  it('approve_return answers the step-up refusal', async () => {
    const { svc } = svcFor({ 'rpc:approve_return': refusal('aal2_required') });
    await expect(svc.approve(RET_ID, { expectedRevision: 0, decision: DECISION })).rejects.toMatchObject(STEP_UP);
  });

  it('receive_return answers the step-up refusal', async () => {
    const { svc } = svcFor({ 'rpc:receive_return': refusal('aal2_required') });
    await expect(svc.receive(RET_ID)).rejects.toMatchObject(STEP_UP);
  });

  it('a 42501 without the hint is mapped as before (create_return_request)', async () => {
    const { svc } = svcFor({ 'rpc:create_return_request': refusal(null) });
    const before = returnRpcError({ code: '42501', hint: null, message: 'x' });
    const e = await svc.createFromOrder(ORDER_ID, CREATE).catch((x: unknown) => x);
    expect(e).toMatchObject({ code: before.code, details: before.details });
    expect((e as { details?: { reason?: string } }).details?.reason).not.toBe('aal2_required');
  });

  it('a 42501 without the hint is mapped as before (approve_return, receive_return)', async () => {
    const before = returnRpcError({ code: '42501', hint: null, message: 'x' });
    const a = svcFor({ 'rpc:approve_return': refusal(null) });
    const ea = await a.svc.approve(RET_ID, { expectedRevision: 0, decision: DECISION }).catch((x: unknown) => x);
    expect(ea).toMatchObject({ code: before.code, details: before.details });
    const r = svcFor({ 'rpc:receive_return': refusal(null) });
    const er = await r.svc.receive(RET_ID).catch((x: unknown) => x);
    expect(er).toMatchObject({ code: before.code, details: before.details });
  });
});
