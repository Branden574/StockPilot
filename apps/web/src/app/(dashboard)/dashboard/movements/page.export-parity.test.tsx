import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Movements page and its CSV export must cut the same From/To days for the
 * same organization, so the rows on screen and the rows in the file agree.
 */

const h = vi.hoisted(() => ({
  timezone: 'UTC' as string | null,
  pageArgs: [] as Array<{ since?: string; until?: string; limit?: number }>,
  exportArgs: [] as Array<{ since?: string; until?: string }>,
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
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
vi.mock('@/lib/auth/api-context', () => ({
  withApiContext: vi.fn(async () => ({
    organizationId: 'org-lab',
    userId: 'user-manager',
    role: 'manager',
    permissions: new Set(['activity_logs:read']),
    enabledModules: new Set(),
  })),
}));
vi.mock('@/lib/export-rate-limit', () => ({ exportRateLimited: vi.fn(async () => null) }));
vi.mock('@/lib/warehouse-filter', () => ({
  getActiveWarehouseFilter: vi.fn(async () => null),
  getActiveWarehouseFilterFor: vi.fn(async () => null),
}));
vi.mock('@/lib/dashboard/cached-org', () => ({
  getCachedOrgDashboardRow: vi.fn(async () => ({ timezone: h.timezone })),
}));
vi.mock('@/server/actions/movements', () => ({ editMovementNoteAction: vi.fn() }));
vi.mock('@/server/services/movements', () => {
  const MovementsService = vi.fn(function () {
    return {
      exportRows: async (args: { since?: string; until?: string }) => {
        h.exportArgs.push(args);
        return { rows: [], total: 0 };
      },
    };
  }) as unknown as { forCurrentUser: unknown };
  MovementsService.forCurrentUser = vi.fn(async () => ({
    // Over the instant cap, so the page asks the server for the filtered page.
    count: async (a: { since?: string }) => (a.since ? 3 : 1500),
    list: async (a: { since?: string; until?: string; limit?: number }) => {
      h.pageArgs.push(a);
      return [];
    },
  }));
  return { MovementsService };
});

import {
  MovementsInstantTable,
  type MovementDisplayRow,
} from '@/components/movements/movements-instant-table';
import { GET } from '@/app/api/movements/export.csv/route';

import MovementsPage from './page';

beforeEach(() => {
  h.pageArgs = [];
  h.exportArgs = [];
});

describe('Movements page and CSV export agree on the days', () => {
  it.each([
    ['America/Los_Angeles', '2026-03-08', '2026-03-09'],
    ['America/Los_Angeles', '2026-11-01', '2026-11-01'],
    ['Australia/Sydney', '2026-04-05', '2026-04-06'],
    ['Australia/Sydney', '2026-10-04', '2026-10-04'],
    ['UTC', '2026-01-10', '2026-01-12'],
    [null, '2026-01-10', '2026-01-12'],
  ])('zone %s, from %s to %s', async (zone, from, to) => {
    h.timezone = zone;
    await MovementsPage({ searchParams: Promise.resolve({ from, to }) });
    await GET(
      new Request(`https://test.local/api/movements/export.csv?from=${from}&to=${to}`) as never,
    );
    const page = h.pageArgs.find((a) => a.limit === 51);
    expect(page?.since).toBeTruthy();
    expect(h.exportArgs).toHaveLength(1);
    expect({ since: h.exportArgs[0]!.since, until: h.exportArgs[0]!.until }).toEqual({
      since: page!.since,
      until: page!.until,
    });
  });

  it.each([
    ['America/Los_Angeles', '2026-03-08', '2026-03-09'],
    ['America/Los_Angeles', '2026-11-01', '2026-11-01'],
    ['Australia/Sydney', '2026-04-05', '2026-04-06'],
    ['Australia/Sydney', '2026-10-04', '2026-10-04'],
    ['UTC', '2026-01-10', '2026-01-12'],
    [null, '2026-01-10', '2026-01-12'],
  ])(
    'the small-ledger table shows exactly the rows the server bounds hold: zone %s, from %s to %s',
    async (zone, from, to) => {
      h.timezone = zone;
      await MovementsPage({ searchParams: Promise.resolve({ from, to }) });
      await GET(
        new Request(`https://test.local/api/movements/export.csv?from=${from}&to=${to}`) as never,
      );
      const bounds = h.exportArgs[0]!;
      const since = Date.parse(bounds.since!);
      const until = Date.parse(bounds.until!);
      const instants = [since - 60_000, since + 60_000, until - 60_000, until + 60_000].map((ms) =>
        new Date(ms).toISOString(),
      );
      const rows = instants.map((at, i) => ({
        id: `m-${i}`,
        itemName: `At ${at}`,
        itemSku: `SKU-${i}`,
        movementType: 'add',
        quantityChange: 1,
        movedQuantity: 1,
        newQuantity: 10,
        createdAt: at,
        actorLabel: 'Someone',
        actorEmail: null,
        note: null,
        noteEditable: false,
        reason: null,
        reasonHref: null,
      })) as unknown as MovementDisplayRow[];
      render(<MovementsInstantTable rows={rows} timeZone={zone} />);
      fireEvent.change(screen.getByLabelText('From date'), { target: { value: from } });
      fireEvent.change(screen.getByLabelText('To date'), { target: { value: to } });
      const shown = instants.map((at) => screen.queryByText(`At ${at}`) !== null);
      expect(shown).toEqual([false, true, true, false]);
    },
  );
});
