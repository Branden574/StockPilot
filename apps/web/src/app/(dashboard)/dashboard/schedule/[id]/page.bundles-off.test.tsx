// The event page's linked kit card with the Bundles module turned off (B108).
// Completing the event will not hand the kit out (ScheduleService.update
// skips the hand-out while Bundles is off), so before completion the card
// says so instead of "will be distributed", names no kit ("Unknown bundle"
// came from a kit read that the module refused and the page swallowed), and
// does not read the kit at all. A kit read that fails for another reason,
// with Bundles on, is reported instead of swallowed.
import { render, screen } from '@testing-library/react';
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
vi.mock('@/server/actions/schedule', () => ({ updateScheduleEventAction: vi.fn() }));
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

const EVENT_ID = '5eed0000-0000-4000-8000-0000000000c1';
const KIT = 'b0000000-0000-4000-8000-00000000000c';
const EAST = 'a0000000-0000-4000-8000-00000000001e';

const NOT_HANDED_OUT =
  "This event's kit will not be handed out when it is marked complete, because Bundles is turned off.";

function event(
  status: 'scheduled' | 'in_progress' | 'completed',
  distribution: { bundleId: string; quantity: number; warehouseId: string } | null = null,
) {
  return {
    id: EVENT_ID,
    title: 'Book fair setup',
    status,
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
    bundleDistributed: distribution !== null,
    bundleDistribution: distribution,
  };
}

async function kitCard(): Promise<string> {
  const ui = await ScheduleEventDetailPage({ params: Promise.resolve({ id: EVENT_ID }) });
  render(ui);
  const card = screen.getByText('Linked bundle').closest('section');
  expect(card, 'the Linked bundle card').not.toBeNull();
  return (card?.textContent ?? '').replace(/\s+/g, ' ');
}

beforeEach(() => {
  vi.clearAllMocks();
  h.bundlesEnabled = false;
  h.bundlesCheckFailed = false;
  h.bundleRead.mockImplementation(async () => ({
    bundle: { id: KIT, name: 'Starter kit', sku: 'KIT-START' },
  }));
});

describe('the linked kit card with Bundles turned off', () => {
  it.each(['scheduled', 'in_progress'] as const)(
    'before completion (%s) it says the kit will not be handed out',
    async (status) => {
      h.event = event(status);
      const card = await kitCard();
      expect(card).toContain(NOT_HANDED_OUT);
      expect(card).not.toMatch(/will be distributed/);
      expect(card).not.toContain('Unknown bundle');
      expect(card).not.toContain('Pending');
      expect(h.bundleRead).not.toHaveBeenCalled();
      expect(h.reportError).not.toHaveBeenCalled();
    },
  );

  it('a kit handed out before Bundles was turned off still says what was handed out', async () => {
    h.event = event('completed', { bundleId: KIT, quantity: 2, warehouseId: EAST });
    const card = await kitCard();
    expect(card).toContain('2 kits were distributed from East Warehouse.');
    expect(card).not.toContain(NOT_HANDED_OUT);
    expect(card).toContain('Distributed');
  });
});

describe('the linked kit card with Bundles on', () => {
  beforeEach(() => {
    h.bundlesEnabled = true;
  });

  it('keeps the sentence about what completing will hand out', async () => {
    h.event = event('in_progress');
    const card = await kitCard();
    expect(card).toContain(
      '2 kits will be distributed from East Warehouse when this event is marked complete.',
    );
    expect(card).toContain('Starter kit');
    expect(card).not.toContain(NOT_HANDED_OUT);
  });

  it('a kit read that fails for an unexpected reason is reported, not swallowed', async () => {
    h.bundleRead.mockRejectedValue(new Error('statement timeout'));
    h.event = event('in_progress');
    await kitCard();
    expect(h.reportError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ tag: 'schedule.event.kit_read_failed' }),
    );
  });

  it('a Bundles state that could not be read is not taken as off', async () => {
    h.bundlesEnabled = false;
    h.bundlesCheckFailed = true;
    h.event = event('in_progress');
    const card = await kitCard();
    expect(card).not.toContain(NOT_HANDED_OUT);
    expect(h.bundleRead).toHaveBeenCalled();
  });
});
