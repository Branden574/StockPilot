import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ScheduleService.update and .delete answer only a row the database really
 * changed or removed. The row rules of an event (0576) let a member who holds
 * schedule:manage, with the Schedule module on, change or remove an event that
 * has no warehouse or one they may write in; for anyone else the write matches
 * no row, and the service answers a refusal (update) or not-found (delete)
 * instead of success, writing no audit entry.
 */

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/auth/warehouse', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/warehouse')>()),
  assertWarehouseAccess: vi.fn(),
}));
vi.mock('./audit', () => ({ audit: vi.fn(async () => undefined) }));

import { makeServiceContext, makeSupabaseStub } from '@/test/supabase-mock';

import { audit } from './audit';
import { ScheduleService } from './schedule';

const EVENT = '3c1d2e4f-0000-4000-8000-000000000061';
const WAREHOUSE = '3c1d2e4f-0000-4000-8000-000000000062';

function service(overrides: Parameters<typeof makeServiceContext>[1] = {}) {
  const stub = makeSupabaseStub({
    'schedule_events.select': {
      data: {
        status: 'scheduled',
        starts_at: '2026-12-03T17:00:00.000Z',
        bundle_id: null,
        bundle_quantity: null,
        bundle_warehouse_id: null,
        warehouse_id: WAREHOUSE,
        title: 'Science night setup',
      },
      error: null,
    },
    // The write matches no row: the rule refused it.
    'schedule_events.update': { data: [], error: null },
    'schedule_events.delete': { data: null, error: null },
  });
  const ctx = makeServiceContext(stub.client, {
    organizationId: 'org-test',
    userId: 'user-test',
    role: 'staff',
    permissions: new Set(['schedule:manage']),
    ...overrides,
  });
  return new ScheduleService(ctx as never);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ScheduleService write refusals', () => {
  it('an update that matches no row is the refusal sentence, with no audit entry', async () => {
    await expect(service().update(EVENT, { title: 'Changed' })).rejects.toMatchObject({
      code: 'forbidden',
      message: "You can't change this event. Ask a manager.",
    });
    expect(audit).not.toHaveBeenCalled();
  });

  it('a delete that returns no row is not_found, with no audit entry', async () => {
    await expect(service().delete(EVENT)).rejects.toMatchObject({
      code: 'not_found',
      message: 'Event not found',
    });
    expect(audit).not.toHaveBeenCalled();
  });

  it('the Schedule module off and a missing schedule:manage stop both before anything is read', async () => {
    await expect(
      service({ enabledModules: new Set(['inventory']) }).update(EVENT, { title: 'x' }),
    ).rejects.toMatchObject({ code: 'module_disabled' });
    await expect(
      service({ permissions: new Set(['items:update']) }).delete(EVENT),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });
});
