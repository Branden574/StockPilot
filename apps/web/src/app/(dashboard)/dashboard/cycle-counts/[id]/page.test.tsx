import { render, screen, within } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The count page's record header (redesign M6): the way back to the
// remembered list, the reference as the one h1 with its copy button (or
// "Reference unavailable"), what the count covers and when it started, the
// count sheet or variance report, and the linked exceptions streamed into the
// count's side rail. The count itself (entry, review, posting) is
// cycle-count-detail.test.tsx's; here it is a stub that records its props.

const ctxHolder = vi.hoisted(() => ({
  current: {
    role: 'manager' as 'owner' | 'admin' | 'manager' | 'staff' | 'viewer',
    permissions: undefined as Set<string> | undefined,
  },
}));

vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u-1',
    role: ctxHolder.current.role,
    permissions: ctxHolder.current.permissions,
  })),
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  notFound: vi.fn(() => {
    throw new Error('notFound');
  }),
  usePathname: () => '/dashboard/cycle-counts/5eed0000-0000-4000-8000-0000000000c1',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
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

const detailHolder = vi.hoisted(() => ({
  header: {} as Record<string, unknown>,
  summaryTotal: 2,
}));
const getDetailPage = vi.fn(async () => ({
  header: detailHolder.header,
  lines: [],
  summary: { total: detailHolder.summaryTotal, counted: 1, varianceCount: 1, netDelta: -1 },
  total: 2,
  pageSize: 50,
  page: 1,
}));
const PREVIEW = {
  total: 1,
  lines: [{ lineId: 'l1', name: 'Widget', sku: 'W-1', delta: 2, lands: { type: 'staging' } }],
};
const postPreview = vi.fn(async (_id: string) => PREVIEW);
vi.mock('@/server/services/cycle-counts', () => ({
  CycleCountsService: {
    forCurrentUser: vi.fn(async () => ({
      getDetailPage,
      itemsInScopeCount: vi.fn(async () => 2),
      postPreview,
    })),
  },
}));
vi.mock('@/server/services/warehouses', () => ({
  WarehousesService: {
    forCurrentUser: vi.fn(async () => ({
      listNames: vi.fn(async () => [{ id: 'wh-north', name: 'North DC' }]),
    })),
  },
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => {
    const chain: Record<string, unknown> = {};
    const self = new Proxy(chain, {
      get(_t, prop) {
        if (prop === 'maybeSingle') {
          return async () => ({
            data: { full_name: 'Leo Fairbanks', email: 'leo@x' },
            error: null,
          });
        }
        return () => self;
      },
    });
    return { from: () => self };
  }),
}));
const fetchCountAssignees = vi.fn(async () => [
  { id: 'u-leo', name: 'Leo Fairbanks', email: 'leo@x' },
]);
vi.mock('@/server/lib/count-assignees', () => ({
  fetchCountAssignees: (...a: unknown[]) => fetchCountAssignees(...(a as [])),
}));

vi.mock('@/components/exceptions/linked-exceptions-block', () => ({
  LinkedExceptionsBlock: ({ cycleCountId }: { cycleCountId: string }) => (
    <p data-testid="linked-exceptions-stub">{cycleCountId}</p>
  ),
}));
const detailProps = vi.fn();
vi.mock('@/components/cycle-counts/cycle-count-detail', () => ({
  CycleCountDetail: (props: { linkedExceptions?: React.ReactNode }) => {
    detailProps(props);
    return <div data-testid="count-detail-stub">{props.linkedExceptions}</div>;
  },
}));

import { notFound } from 'next/navigation';

import { ForbiddenError } from '@/lib/auth/warehouse';
import { ServiceError } from '@/server/services/context';

import CycleCountDetailPage from './page';

const CC_ID = '5eed0000-0000-4000-8000-0000000000c1';

const HEADER = {
  id: CC_ID,
  count_number: 42,
  status: 'in_progress',
  warehouse_id: 'wh-north',
  scope: 'warehouse',
  notes: 'Monthly count: North DC',
  assigned_to: null,
  started_at: '2026-09-23T03:00:00Z',
  completed_at: null,
};

async function renderPage(header: Record<string, unknown> = HEADER, summaryTotal = 2) {
  detailHolder.header = header;
  detailHolder.summaryTotal = summaryTotal;
  render(
    await CycleCountDetailPage({
      params: Promise.resolve({ id: CC_ID }),
      searchParams: Promise.resolve({}),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  ctxHolder.current = { role: 'manager', permissions: undefined };
});

describe('cycle count page header', () => {
  it('links back to the list beside the reference, which is the page heading', async () => {
    await renderPage();
    // B7: the top bar's region is already named "Breadcrumb" (topbar.tsx), so
    // this one has its own name; two regions of one name read as one place
    // to a screen reader. Owner-approved name, 2026-12-07.
    const crumbs = screen.getByRole('navigation', { name: 'Cycle count path' });
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).not.toBeInTheDocument();
    expect(within(crumbs).getByRole('link', { name: '← Back to cycle counts' })).toHaveAttribute(
      'href',
      '/dashboard/cycle-counts',
    );
    expect(within(crumbs).getByText('CC-000042')).toHaveAttribute('aria-current', 'page');
    expect(
      screen.getByRole('heading', { level: 1, name: 'Cycle count CC-000042' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy reference CC-000042' })).toBeInTheDocument();
  });

  it('says what the count covers and when it started, in the workspace time zone', async () => {
    await renderPage();
    expect(screen.getByText('North DC · Monthly count: North DC')).toBeInTheDocument();
    // 03:00 UTC on Sep 23 is 8:00 PM on Sep 22 in Los Angeles.
    expect(screen.getByText(/Sep 22, 2026, 8:00\s?PM/)).toHaveAttribute(
      'datetime',
      '2026-09-23T03:00:00Z',
    );
    expect(screen.getByText(/^Started /)).toBeInTheDocument();
  });

  it('prints the count sheet while open, in a new tab', async () => {
    await renderPage();
    const sheet = screen.getByRole('link', { name: 'Print count sheet' });
    expect(sheet).toHaveAttribute('href', `/api/cycle-counts/${CC_ID}/pdf`);
    expect(sheet).toHaveAttribute('target', '_blank');
    expect(sheet).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it.each(['completed', 'canceled'])(
    'a %s count offers the variance report instead',
    async (status) => {
      await renderPage({ ...HEADER, status, completed_at: '2026-09-24T03:00:00Z' });
      expect(screen.getByRole('link', { name: 'Variance report PDF' })).toHaveAttribute(
        'href',
        `/api/cycle-counts/${CC_ID}/pdf`,
      );
      expect(screen.queryByRole('link', { name: 'Print count sheet' })).not.toBeInTheDocument();
    },
  );

  // F14-5: a filtered count says what it was started from. The warehouse is
  // named by the filter's own warehouse id (the name stored at start when it
  // is not among the reader's warehouses), never by the header's.
  it('a filtered count says its filter in place of the warehouse alone', async () => {
    await renderPage({
      ...HEADER,
      scope: 'selection',
      criteria: {
        v: 1,
        kind: 'filter',
        warehouseId: 'wh-north',
        warehouseName: 'Old name',
        types: 'books',
        below: 10,
      },
    });
    expect(
      screen.getByText('North DC · Books only · Under 10 units at start · Monthly count: North DC'),
    ).toBeInTheDocument();
  });

  it("names the filter's warehouse by the filter, not by the count's warehouse", async () => {
    await renderPage({
      ...HEADER,
      scope: 'selection',
      notes: null,
      criteria: {
        v: 1,
        kind: 'filter',
        warehouseId: 'wh-not-listed',
        warehouseName: 'Example West DC',
        types: 'both',
        below: null,
      },
    });
    expect(
      screen.getByText('Example West DC · Items and books · Any quantity'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/North DC/)).not.toBeInTheDocument();
  });

  it("prints a longer count in parts, counted from the reader's own lines", async () => {
    await renderPage(HEADER, 2001);
    expect(screen.queryByRole('link', { name: 'Print count sheet' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Print count sheet/ })).toBeInTheDocument();
  });

  it('never makes up a reference for a count without a number', async () => {
    await renderPage({ ...HEADER, count_number: null });
    expect(screen.getByRole('heading', { level: 1, name: 'Cycle count' })).toBeInTheDocument();
    expect(screen.getByText('Reference unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Copy reference/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/CC-0/)).not.toBeInTheDocument();
  });

  it('streams the linked exceptions into the count, for this count', async () => {
    await renderPage();
    expect(
      within(screen.getByTestId('count-detail-stub')).getByTestId('linked-exceptions-stub'),
    ).toHaveTextContent(CC_ID);
  });

  it('hands the count its gates: a manager assigns from the member list, staff only read the name', async () => {
    await renderPage({ ...HEADER, assigned_to: 'u-leo' });
    expect(detailProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ canAssign: true, canAdjust: true, assigneeName: 'Leo Fairbanks' }),
    );
    expect(fetchCountAssignees).toHaveBeenCalledTimes(1);

    ctxHolder.current = { role: 'staff', permissions: undefined };
    detailProps.mockClear();
    fetchCountAssignees.mockClear();
    await renderPage({ ...HEADER, assigned_to: 'u-leo' });
    expect(detailProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ canAssign: false, canAdjust: true, assigneeName: 'Leo Fairbanks' }),
    );
    expect(fetchCountAssignees).not.toHaveBeenCalled();
  });

  // B89: every save by a view-only member is refused (lib/auth/warehouse.ts,
  // and the database's line rule), whatever an owner or admin granted them.
  // So the page gives them the read-only count, never boxes to fill in.
  it('a view-only member granted stock adjustment still gets the read-only count', async () => {
    ctxHolder.current = {
      role: 'viewer',
      permissions: new Set<string>(['cycle_counts:read', 'stock:adjust']),
    };
    await renderPage();
    expect(detailProps).toHaveBeenLastCalledWith(
      expect.objectContaining({ role: 'viewer', canAdjust: false }),
    );
  });

  it('a view-only member with only the read permission gets the read-only count', async () => {
    ctxHolder.current = { role: 'viewer', permissions: new Set<string>(['cycle_counts:read']) };
    await renderPage();
    expect(detailProps).toHaveBeenLastCalledWith(expect.objectContaining({ canAdjust: false }));
  });

  it('an unknown count is a 404', async () => {
    getDetailPage.mockRejectedValueOnce(new ServiceError('not_found', 'no such count'));
    await expect(
      CycleCountDetailPage({
        // A well-formed id the service does not find.
        params: Promise.resolve({ id: '5eed0000-0000-4000-8000-0000000000c2' }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toThrow('notFound');
    expect(notFound).toHaveBeenCalled();
  });

  // B63: a mistyped or cut-off link is Page not found before the count is
  // read (its invalid-uuid error reached the error boundary), and ahead of
  // the visibility redirect.
  it('a count id that is not a uuid is a 404 with nothing read', async () => {
    const { requireOrgContext } = await import('@/lib/auth/session');
    ctxHolder.current = { role: 'viewer', permissions: new Set<string>() };
    for (const id of ['not-a-uuid', CC_ID.slice(0, -1)]) {
      await expect(
        CycleCountDetailPage({
          params: Promise.resolve({ id }),
          searchParams: Promise.resolve({}),
        }),
        id,
      ).rejects.toThrow('notFound');
    }
    expect(getDetailPage).not.toHaveBeenCalled();
    expect(requireOrgContext).not.toHaveBeenCalled();
  });
});

describe('cycle count page: warehouse access that could not be read', () => {
  const SENTENCE = "We couldn't check your warehouse access. Try again in a moment.";

  beforeEach(() => {
    ctxHolder.current = { role: 'staff', permissions: undefined };
  });

  it('says so with the way back to the list, not "Page not found" and not the count', async () => {
    getDetailPage.mockRejectedValueOnce(new ForbiddenError(SENTENCE, { accessUnreadable: true }));
    await renderPage();

    expect(notFound).not.toHaveBeenCalled();
    const state = screen.getByTestId('count-access-unreadable');
    expect(state).toHaveTextContent(SENTENCE);
    expect(state).toHaveAttribute('data-state-kind', 'failed');
    expect(state).toHaveAttribute('role', 'status');
    expect(screen.getByRole('heading', { level: 1, name: SENTENCE })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '← Back to cycle counts' })).toHaveAttribute(
      'href',
      '/dashboard/cycle-counts',
    );
    expect(screen.queryByTestId('count-detail-stub')).not.toBeInTheDocument();
    expect(screen.queryByTestId('linked-exceptions-stub')).not.toBeInTheDocument();
  });

  it('any other warehouse refusal is still thrown', async () => {
    getDetailPage.mockRejectedValueOnce(new ForbiddenError('Outside your warehouses.'));
    await expect(renderPage()).rejects.toThrow('Outside your warehouses.');
  });
});

// F8-1: the Post confirm lists where the adjustments land. The page reads it
// only for someone who may post an open count that has a difference, and a
// failed read leaves the confirm as it always was.
describe('cycle count page: the Post confirm list', () => {
  it('hands a manager the preview of an open count with differences', async () => {
    await renderPage();
    expect(postPreview).toHaveBeenCalledWith(CC_ID);
    expect(detailProps).toHaveBeenLastCalledWith(expect.objectContaining({ postPreview: PREVIEW }));
  });

  it('reads nothing for staff, who cannot post', async () => {
    ctxHolder.current = { role: 'staff', permissions: undefined };
    await renderPage();
    expect(postPreview).not.toHaveBeenCalled();
    expect(detailProps).toHaveBeenLastCalledWith(expect.objectContaining({ postPreview: null }));
  });

  it('reads nothing for a finished count', async () => {
    await renderPage({ ...HEADER, status: 'completed', completed_at: '2026-09-24T03:00:00Z' });
    expect(postPreview).not.toHaveBeenCalled();
  });

  it('a failed read still draws the count, with no list', async () => {
    postPreview.mockRejectedValueOnce(new Error('boom'));
    await renderPage();
    expect(detailProps).toHaveBeenLastCalledWith(expect.objectContaining({ postPreview: null }));
  });
});
