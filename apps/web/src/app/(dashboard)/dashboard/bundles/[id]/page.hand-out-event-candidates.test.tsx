import { cleanup, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { effectivePermissions } from '@stockpilot/core';

import { makeSupabaseStub, servedLikePostgrest } from '@/test/supabase-mock';

/**
 * B162: the kit page gives Distribute the open events that name THIS kit and
 * have no hand-out yet, each with the warehouse its kit comes from, so the
 * form can ask which event a hand-out is for. They are read whatever their
 * date. When they cannot be read the form is told so (null) and asks.
 * Made-up data only.
 */

const KIT = '5eed0000-0000-4000-8000-0000000000b9';
const OTHER_KIT = '5eed0000-0000-4000-8000-0000000000ba';
const EAST = 'a0000000-0000-4000-8000-00000000000e';
const ORG = 'org-own';
const OTHER_ORG = 'org-other';
const SOON = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

const event = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  organization_id: ORG,
  title: `Event ${id}`,
  starts_at: SOON(2),
  status: 'scheduled',
  bundle_id: KIT,
  bundle_quantity: 2,
  bundle_warehouse_id: EAST,
  ...over,
});

const EVENTS = [
  event('ev-soon'),
  // Past the next month, which the upcoming list stops at.
  event('ev-far', { starts_at: SOON(90), status: 'in_progress' }),
  event('ev-handed-out'),
  event('ev-other-kit', { bundle_id: OTHER_KIT }),
  event('ev-no-kit', { bundle_id: null, bundle_quantity: null, bundle_warehouse_id: null }),
  event('ev-completed', { status: 'completed' }),
  event('ev-other-org', { organization_id: OTHER_ORG }),
];
const HAND_OUTS = [{ organization_id: ORG, schedule_event_id: 'ev-handed-out' }];

const world = { eventsFail: false };
const offered = vi.fn();

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => undefined) }));
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async () => ({ enabled: true, canManage: true })),
}));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('notFound');
  }),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: ORG,
    userId: 'u-1',
    role: 'manager',
    permissions: effectivePermissions('manager'),
  })),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(
    async () =>
      makeSupabaseStub({
        'schedule_events.select': (call) =>
          world.eventsFail
            ? { data: null, error: { message: 'statement timeout' } }
            : servedLikePostgrest(() => EVENTS)(call),
        'bundle_distributions.select': servedLikePostgrest(() => HAND_OUTS),
      }).client,
  ),
}));
vi.mock('@/server/services/bundles', () => ({
  BundlesService: {
    forCurrentUser: vi.fn(async () => ({
      get: vi.fn(async () => ({
        bundle: {
          id: KIT,
          name: 'Kit',
          sku: null,
          description: null,
          is_active: true,
          archived_at: null,
          preassembly_enabled: false,
          created_at: '2026-09-25T12:00:00Z',
          updated_at: '2026-09-25T12:00:00Z',
        },
        components: [],
        phantom: null,
      })),
      recentDistributions: vi.fn(async () => []),
    })),
  },
}));
vi.mock('@/server/services/warehouses', () => ({
  WarehousesService: {
    forCurrentUser: vi.fn(async () => ({ listNames: vi.fn(async () => []) })),
  },
}));
vi.mock('@/components/bundles/distribute-bundle-modal', () => ({
  DistributeBundleModal: ({
    eventCandidates,
  }: {
    eventCandidates: Array<{ id: string; warehouseId: string }> | null;
  }) => {
    offered(eventCandidates && eventCandidates.map((e) => [e.id, e.warehouseId]));
    return <button type="button">Distribute</button>;
  },
}));
vi.mock('@/components/bundles/assemble-bundle-modal', () => ({ AssembleBundleModal: () => null }));
vi.mock('@/components/bundles/archive-bundle-button', () => ({ ArchiveBundleButton: () => null }));

import BundleDetailPage from './page';

beforeEach(() => {
  cleanup();
  offered.mockClear();
  world.eventsFail = false;
});

describe("Distribute's open events for this kit (B162)", () => {
  it('gives the form the open events that name this kit and have no hand-out, whatever their date', async () => {
    render(await BundleDetailPage({ params: Promise.resolve({ id: KIT }) }));
    expect(offered).toHaveBeenCalledWith([
      ['ev-soon', EAST],
      ['ev-far', EAST],
    ]);
  });

  it('says so (null) when they could not be read, and the page still loads', async () => {
    world.eventsFail = true;
    render(await BundleDetailPage({ params: Promise.resolve({ id: KIT }) }));
    expect(offered).toHaveBeenCalledWith(null);
  });
});
