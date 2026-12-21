import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Export CSV stops at 10,000 rows and the file says so in its last line. The
 * page says so too, before the download, when the filter on screen matches
 * more than the file holds.
 */

type CountArgs = { search?: string; types?: string[]; since?: string; until?: string };
type ListArgs = CountArgs & { limit?: number; offset?: number };

const h = vi.hoisted(() => ({
  count: null as unknown as (args: CountArgs) => Promise<number>,
  list: null as unknown as (args: ListArgs) => Promise<unknown[]>,
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-lab',
    userId: 'user-manager',
    role: 'manager',
    permissions: new Set(['activity_logs:read']),
  })),
}));
vi.mock('@/lib/warehouse-filter', () => ({ getActiveWarehouseFilter: vi.fn(async () => null) }));
vi.mock('@/lib/dashboard/cached-org', () => ({
  getCachedOrgDashboardRow: vi.fn(async () => ({ timezone: 'UTC' })),
}));
vi.mock('@/server/services/movements', () => ({
  MovementsService: {
    forCurrentUser: vi.fn(async () => ({
      count: (args: CountArgs) => h.count(args),
      list: (args: ListArgs) => h.list(args),
    })),
  },
}));
vi.mock('@/server/actions/movements', () => ({ editMovementNoteAction: vi.fn() }));

import MovementsPage from './page';

const filtered = (a: CountArgs) => Boolean(a.search || a.types?.length || a.since || a.until);

/** An org over the 1,000-row instant cap: the server-paged ledger. */
function serverLedger(total: number, matching: number) {
  h.count = async (a) => (filtered(a) ? matching : total);
  h.list = async () => [];
}

async function show(params: Record<string, string> = {}) {
  render(await MovementsPage({ searchParams: Promise.resolve(params) }));
}

afterEach(cleanup);
beforeEach(() => {
  serverLedger(0, 0);
});

const NOTE =
  'Export CSV holds the newest 10,000 of the 103,619 movements that match. The last line of the file says how many were left out.';

describe('Movements page: the export says what it holds', () => {
  it('tells the person before the download when more than 10,000 movements match', async () => {
    serverLedger(103_619, 12_948);
    await show();
    expect(screen.getByRole('status')).toHaveTextContent(NOTE);
  });

  it('counts the movements that match the filter on screen, not the whole ledger', async () => {
    serverLedger(103_619, 12_948);
    await show({ type: 'remove' });
    expect(screen.getByRole('status')).toHaveTextContent(
      'Export CSV holds the newest 10,000 of the 12,948 movements that match. The last line of the file says how many were left out.',
    );
  });

  it('says nothing when the filter matches 10,000 or fewer', async () => {
    serverLedger(103_619, 10_000);
    await show({ type: 'remove' });
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says nothing for a small ledger', async () => {
    serverLedger(800, 800);
    await show();
    expect(screen.queryByRole('status')).toBeNull();
  });
});
