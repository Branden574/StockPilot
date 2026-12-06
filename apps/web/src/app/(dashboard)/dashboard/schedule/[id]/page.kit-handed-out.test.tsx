// B158 (r): a kit handed out from its own page without naming the event does
// not count for it, so completing the event hands it out again. When the
// event's page reads that (ScheduleService.get's kitHandedOutWithoutEvent),
// Mark complete asks first with the approved sentence. With Bundles off,
// completing hands nothing out, so it asks nothing. Made-up data only.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  event: {} as Record<string, unknown>,
  bundlesEnabled: false,
  bundlesCheckFailed: false,
  bundleRead: vi.fn(),
  reportError: vi.fn(),
}));

vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async (moduleId: string) =>
    moduleId === 'bundles'
      ? {
          enabled: h.bundlesEnabled,
          canManage: true,
          ...(h.bundlesCheckFailed ? { checkFailed: true } : {}),
        }
      : { enabled: true, canManage: true },
  ),
}));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('notFound');
  }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/lib/error-reporter', () => ({ reportError: h.reportError }));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u1',
    role: 'manager',
  })),
}));
vi.mock('@/lib/dashboard/request-cache', () => ({
  getOrgRowForRequest: vi.fn(async () => ({ timezone: 'America/Los_Angeles' })),
}));
vi.mock('@/server/services/context', () => ({
  ServiceError: class ServiceError extends Error {
    constructor(
      public code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: vi.fn() }));
vi.mock('@/server/actions/schedule', () => ({
  updateScheduleEventAction: vi.fn(async () => ({ ok: true, data: { id: EVENT_ID, notice: null } })),
}));
vi.mock('@/server/services/schedule', () => ({
  ScheduleService: { forCurrentUser: vi.fn(async () => ({ get: vi.fn(async () => h.event) })) },
}));
vi.mock('@/server/services/bundles', () => ({
  BundlesService: { forCurrentUser: vi.fn(async () => ({ get: h.bundleRead })) },
}));
vi.mock('@/server/services/warehouses', () => ({
  WarehousesService: {
    forCurrentUser: vi.fn(async () => ({
      listNames: vi.fn(async () => [{ id: EAST, name: 'East Warehouse' }]),
    })),
  },
}));

import ScheduleEventDetailPage from './page';

const EVENT_ID = '5eed0000-0000-4000-8000-0000000000d1';
const KIT = 'b0000000-0000-4000-8000-00000000000d';
const EAST = 'a0000000-0000-4000-8000-00000000002e';

const WARNING =
  'This kit has already been handed out without this event. Completing the event will hand it out again.';

function event(kitHandedOutWithoutEvent: boolean) {
  return {
    id: EVENT_ID,
    title: 'Book fair setup',
    status: 'in_progress',
    startsAt: '2026-12-04T16:00:00.000Z',
    endsAt: null,
    allDay: false,
    locationText: null,
    warehouseName: null,
    requesterName: null,
    createdByName: null,
    details: null,
    orderRequestId: null,
    bundleId: KIT,
    bundleQuantity: 2,
    bundleWarehouseId: EAST,
    bundleDistributed: false,
    bundleDistribution: null,
    kitHandedOutWithoutEvent,
  };
}

async function pressMarkComplete() {
  const user = userEvent.setup();
  const ui = await ScheduleEventDetailPage({ params: Promise.resolve({ id: EVENT_ID }) });
  render(ui);
  await user.click(screen.getByRole('button', { name: 'Mark complete' }));
}

beforeEach(() => {
  vi.clearAllMocks();
  h.bundlesEnabled = true;
  h.bundlesCheckFailed = false;
  h.bundleRead.mockImplementation(async () => ({
    bundle: { id: KIT, name: 'Starter kit', sku: 'KIT-START' },
  }));
});

describe('Mark complete when the kit was handed out without this event', () => {
  it('asks first, with the approved sentence', async () => {
    h.event = event(true);
    await pressMarkComplete();
    expect(await screen.findByRole('dialog')).toHaveTextContent(WARNING);
  });

  it('asks nothing when the kit was not handed out elsewhere', async () => {
    h.event = event(false);
    await pressMarkComplete();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks nothing with Bundles off, where completing hands nothing out', async () => {
    h.bundlesEnabled = false;
    h.event = event(true);
    await pressMarkComplete();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
