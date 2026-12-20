import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

vi.mock('@/lib/auth/warehouse', () => ({ assertWarehouseAccess: vi.fn() }));
vi.mock('./audit', () => ({ audit: vi.fn(async () => {}) }));
vi.mock('./notifications', () => ({ createNotification: vi.fn(async () => {}) }));
vi.mock('./integration-events', () => ({ dispatchEvent: vi.fn(async () => {}) }));
vi.mock('@/lib/email/order-requests', () => ({ sendOrderRequestEmail: vi.fn(async () => {}) }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
const adminHandle = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => adminHandle.client }));

import { reportError } from '@/lib/error-reporter';

import { OrderRequestsService } from './order-requests';

/**
 * The schedule-event update that follows a delivery assignment points the
 * order's entry at the new driver. It runs deferred, through the service
 * client, so it names the organization it acts in, and a failed answer
 * (supabase-js returns { error }, it does not throw) is reported under the
 * assignment's own tag while the assignment itself stays as it was.
 */

const ORG = 'org-test';

function build(adminResults: Record<string, { data: unknown; error: { message: string } | null }>) {
  const admin = makeSupabaseStub(adminResults);
  adminHandle.client = admin.client;
  const stub = makeSupabaseStub({
    'order_requests.select.maybeSingle': {
      data: { warehouse_id: 'wh-1', status: 'staged_for_delivery', fulfillment_type: 'delivery' },
      error: null,
    },
    'organization_members.select.maybeSingle': { data: { user_id: 'drv-2' }, error: null },
    'rpc:assign_order_delivery': {
      data: { id: 'ord-1', assigned_delivery_user_id: 'drv-2', requester_name: 'Pat' },
      error: null,
    },
  });
  const svc = new (OrderRequestsService as unknown as new (ctx: unknown) => OrderRequestsService)(
    makeServiceContext(stub.client, {
      role: 'manager',
      userId: 'mgr-1',
      organizationId: ORG,
      enabledModules: new Set<ModuleId>(['orders']),
    }),
  );
  return { admin, svc };
}

beforeEach(() => vi.clearAllMocks());

describe('assignDelivery: the schedule-event update that follows', () => {
  it('names the caller organization as well as the order', async () => {
    const { admin, svc } = build({ 'schedule_events.update': { data: null, error: null } });
    await svc.assignDelivery('ord-1', 'drv-2');
    await vi.waitFor(() => expect(admin.chainArgs.get('schedule_events.update')).toBeDefined());
    const args = admin.chainArgs.get('schedule_events.update')!;
    expect(args[0]?.[0]).toEqual({ assigned_user_id: 'drv-2' });
    expect(args).toEqual(
      expect.arrayContaining([
        ['organization_id', ORG],
        ['order_request_id', 'ord-1'],
      ]),
    );
    expect(reportError).not.toHaveBeenCalled();
  });

  it('reports a returned error under the assignment tag and still returns the assigned order', async () => {
    const { svc } = build({
      'schedule_events.update': { data: null, error: { message: 'update refused' } },
    });
    const row = await svc.assignDelivery('ord-1', 'drv-2');
    expect(row).toMatchObject({ id: 'ord-1', assigned_delivery_user_id: 'drv-2' });
    await vi.waitFor(() => expect(reportError).toHaveBeenCalledTimes(1));
    expect(vi.mocked(reportError).mock.calls[0]?.[1]).toMatchObject({
      tag: 'orders.auto-schedule.assign',
      organizationId: ORG,
    });
    expect(String((vi.mocked(reportError).mock.calls[0]?.[0] as Error).message)).toContain('update refused');
  });

  it('reports nothing when the update succeeds', async () => {
    const { svc } = build({ 'schedule_events.update': { data: null, error: null } });
    await svc.assignDelivery('ord-1', 'drv-2');
    await new Promise((r) => setTimeout(r, 20));
    expect(reportError).not.toHaveBeenCalled();
  });
});
