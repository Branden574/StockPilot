// Security invariant: the Book Order Totals page (0379). Every number comes
// from ONE awaited service answer; a failure never renders figures; the MFA
// refusal is a state, not an error page; the warehouse is resolved once and
// every derived URL (pages, filters, the drill-down fetch, both exports)
// carries the concrete warehouse, never "default"; export controls only for
// reports:export; the filter lists and the covers never hold back or change
// a total. 0382: a charter in the link the caller may not use is dropped on
// the server and said, never named and never shown as zeros; the Showing
// block states the charter, the dates and any single warehouse from the
// answer's echoes.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/image', () => ({
  default: (props: Record<string, unknown>) => {
    const { src, alt } = props as { src: string; alt?: string };
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src} alt={alt ?? ''} />;
  },
}));

const nav = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
  params: new URLSearchParams(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: nav.push,
    replace: nav.replace,
    refresh: nav.refresh,
    prefetch: vi.fn(),
  }),
  useSearchParams: () => nav.params,
  usePathname: () => '/dashboard/reports/book-order-totals',
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
}));

vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn() }));
vi.mock('@/lib/env', () => ({ env: { NEXT_PUBLIC_SUPABASE_URL: 'https://proj.supabase.co' } }));
const view = vi.hoisted(() => ({ current: null as string | null }));
vi.mock('@/lib/warehouse-filter', () => ({
  getActiveWarehouseFilter: vi.fn(async () => view.current),
}));
vi.mock('@/lib/dashboard/request-cache', () => ({
  getOrgRowForRequest: vi.fn(async () => ({
    order_status_config: { completed: { label: 'Handed over' } },
  })),
}));
vi.mock('@/server/services/item-images', () => ({ ItemImagesService: vi.fn() }));
const svc = vi.hoisted(() => ({ page: vi.fn(), coverLookup: vi.fn() }));
vi.mock('@/server/services/book-order-totals', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/services/book-order-totals')>()),
  BookOrderTotalsService: { forCurrentUser: vi.fn(async () => svc) },
}));

import { ServiceError } from '@/server/services/context';

import {
  BOOK_REPORT_CSV_MAX_ROWS,
  BOOK_REPORT_EMPTY,
  BOOK_REPORT_EMPTY_CHARTER_WAREHOUSE,
  BOOK_REPORT_EMPTY_CHARTER_WAREHOUSE_DATES,
  BOOK_REPORT_EMPTY_DEFAULT_STATUS,
  BOOK_REPORT_EMPTY_SEARCH,
  BOOK_REPORT_FILTERS_RESET,
  BOOK_REPORT_INVALID_CHARTER,
  BOOK_REPORT_MFA_ENROLL,
  BOOK_REPORT_MFA_VERIFY,
  BOOK_REPORT_PDF_MAX_ROWS,
  BOOK_REPORT_RESTRICTED,
  BOOK_REPORT_TIMEOUT,
  BOOK_REPORT_UI,
  type BookReportQuery,
} from '@stockpilot/core';

import {
  ALDER,
  BIRCH,
  CH_A,
  CH_B,
  ITEM_A,
  ITEM_B,
  ORG,
  USER,
  W1,
  W2,
  bookRow,
  optionsResponse,
  ordersJson,
  totalsResponse,
} from './__fixtures__/answers';
import { __resetBookReportOptionsForTests, loadBookReportOptions } from './options';
import { BookOrderTotalsBody, type BookOrderTotalsBodyProps } from './report-body';

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function optionsCalls(): number {
  return fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/options')).length;
}

async function body(sp: Record<string, string> = {}, over: Partial<BookOrderTotalsBodyProps> = {}) {
  return BookOrderTotalsBody({
    searchParams: Promise.resolve(sp),
    organizationId: ORG,
    userId: USER,
    canExport: true,
    hasWarehouseView: true,
    ...over,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetBookReportOptionsForTests();
  nav.params = new URLSearchParams();
  view.current = null;
  svc.page.mockImplementation(async (_q: unknown, w: { id: string | null; source: string }) =>
    totalsResponse({}, w as never),
  );
  svc.coverLookup.mockResolvedValue({ urls: {}, unresolved: [] });
  fetchMock.mockImplementation(async (url: string) => {
    if (url.endsWith('/options')) return jsonResponse(optionsResponse());
    return jsonResponse(ordersJson());
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Book Order Totals page body', () => {
  it('shows the three totals for the WHOLE filtered result, each with its definition, and an honest footer', async () => {
    svc.page.mockResolvedValue(
      totalsResponse({
        totalCount: 32,
        summary: {
          ...totalsResponse().summary,
          copies: '642',
          entries: 32,
          orders: 26,
        },
      }),
    );
    render(await body());

    const copies = screen.getByRole('group', { name: 'Total books ordered' });
    expect(within(copies).getByText('642')).toBeInTheDocument();
    expect(within(copies).getByText('copies requested')).toBeInTheDocument();
    expect(
      within(copies).getByText(
        'Copies requested through Orders; not copies purchased or current stock.',
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('group', { name: 'Distinct book entries' })).getByText('32'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('group', { name: 'Orders containing books' })).getByText('26'),
    ).toBeInTheDocument();

    expect(screen.getByText('Showing 1–2 of 32 book entries · Page 1 of 2')).toBeInTheDocument();
    expect(
      screen.getByText('Grand total for all 2 pages: 642 copies requested in 26 orders.'),
    ).toBeInTheDocument();
    // Scope: dates from SQL's own local strings, the org's status labels,
    // the warehouse, the generated time and the zone.
    expect(
      screen.getByText('Orders placed during: All time (May 12, 2026 – Sep 20, 2026)'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Status: Pending, In progress, Backordered, Handed over. Denied, cancelled and unconfirmed requests are left out.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Warehouse: All warehouses you can see')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Generated Sep 28, 2026, 10:42 AM. Orders can change after this time. Times are in America/Los_Angeles.',
      ),
    ).toBeInTheDocument();
  });

  it("names the table's scroll box with the table's own caption", async () => {
    render(await body());
    const table = screen.getByRole('table');
    const region = table.closest('[data-glass="table-scroll"]');
    expect(region).not.toBeNull();
    expect(region).toHaveAttribute('role', 'region');
    const caption = table.querySelector('caption');
    expect(caption).not.toBeNull();
    expect(caption!.id).not.toBe('');
    expect(region).toHaveAttribute('aria-labelledby', caption!.id);
    expect(screen.getByRole('region', { name: caption!.textContent! })).toBe(region);
  });

  it('renders an image-led table with column headers, row headers and a View orders action per book', async () => {
    render(await body());
    for (const name of ['Cover', 'Book', 'Copies requested', 'Orders', 'Latest order']) {
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    }
    const rowA = screen.getByRole('row', { name: /Book A/ });
    expect(within(rowA).getByRole('rowheader')).toHaveTextContent('Book A');
    // The identity line reads exactly as before; its SKU, ISBN and rack are
    // each kept whole (a narrow column breaks only between pieces).
    const identity = rowA.querySelector('[data-book-identity]');
    expect(identity).toHaveTextContent(/^SKU BK-A · ISBN 9780140449136 · North · Rack 12-B$/);
    for (const kind of ['sku', 'identifier', 'rack']) {
      expect(identity!.querySelector(`[data-part="${kind}"]`)).toHaveClass('whitespace-nowrap');
    }
    expect(identity!.querySelector('[data-part="warehouse"]')).not.toHaveClass('whitespace-nowrap');
    expect(within(rowA).getByText('30')).toBeInTheDocument();
    expect(within(rowA).getByText('Sep 20, 2026')).toBeInTheDocument();
    // One View orders action per layout (the other is display:none): under
    // the total at phone width, in its own column from sm up.
    const actions = within(rowA).getAllByRole('button', { name: 'View orders for Book A' });
    expect(actions).toHaveLength(2);
    expect(actions[0]!.parentElement).toHaveClass('sm:hidden');
    expect(actions[1]!.closest('td')).toHaveClass('hidden', 'sm:table-cell');
  });

  it('heads the quantity column "Quantity requested" when any book is in another unit', async () => {
    svc.page.mockImplementation(async () =>
      totalsResponse({
        summary: { ...totalsResponse().summary, unresolved: { entries: 1, quantity: '3' } },
      }),
    );
    render(await body());
    expect(screen.getByRole('columnheader', { name: 'Quantity requested' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Copies requested' })).toBeNull();
  });

  it('with no warehouse in the URL, applies the warehouse view ONCE and carries it into every link and the drill-down fetch', async () => {
    view.current = W1;
    nav.params = new URLSearchParams(`view=${ITEM_A}`);
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith('/options')) return jsonResponse(optionsResponse());
      return jsonResponse(
        ordersJson({
          warehouse: { id: W1, source: 'view' },
          filters: { warehouse: { id: W1, name: 'North', status: 'active' } },
        }),
      );
    });
    svc.page.mockResolvedValue(totalsResponse({ totalCount: 30 }, { id: W1, source: 'view' }));
    render(await body());

    expect(svc.page).toHaveBeenCalledTimes(1);
    expect(svc.page.mock.calls[0]![1]).toEqual({ id: W1, source: 'view' });
    // Said twice on purpose: in the Showing block above the figures (plan
    // D20) and in the scope lines under them.
    const showing = document.querySelector('[data-showing]') as HTMLElement;
    expect(within(showing).getByText('Warehouse: North (your warehouse view)')).toBeInTheDocument();
    // (The open sheet hides the page from the accessibility tree.)
    const scope = document.querySelector(
      `section[aria-label="${BOOK_REPORT_UI.scopeRegion}"]`,
    ) as HTMLElement;
    expect(within(scope).getByText('Warehouse: North (your warehouse view)')).toBeInTheDocument();

    const carried = `warehouse=${W1}&wview=1`;
    // The drill-down sheet is open (view= in the URL), so the page behind it
    // is aria-hidden: query it with hidden: true.
    const next = screen.getByRole('link', { name: 'Next', hidden: true });
    expect(next.getAttribute('href')).toContain(carried);
    expect(next.getAttribute('href')).toContain('page=2');
    const csv = screen.getByRole('link', { name: /CSV \(data only, no covers\)/, hidden: true });
    expect(csv.getAttribute('href')).toContain(carried);
    expect(csv.getAttribute('href')).toContain('format=csv');

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).includes(`/items/${ITEM_A}/orders?`)),
      ).toBe(true),
    );
    const drill = String(fetchMock.mock.calls.find(([u]) => String(u).includes('/orders?'))![0]);
    expect(drill).toContain(carried);
    expect(drill).not.toContain('warehouse=default');
  });

  it('warehouse=all beats the warehouse view, and the links say all', async () => {
    view.current = W1;
    svc.page.mockResolvedValue(totalsResponse({ totalCount: 30 }));
    render(await body({ warehouse: 'all' }));
    expect(svc.page.mock.calls[0]![1]).toEqual({ id: null, source: 'all' });
    const next = screen.getByRole('link', { name: 'Next' }).getAttribute('href')!;
    expect(next).toContain('warehouse=all');
    expect(next).not.toContain('wview');
  });

  it('a failed read goes to the error boundary: no card, no zero, no empty table', async () => {
    svc.page.mockRejectedValue(new ServiceError('internal_error', 'rpc failed (XX000)'));
    await expect(body()).rejects.toBeInstanceOf(ServiceError);
  });

  it('an unenrolled admin sees the enroll state, not an error page', async () => {
    svc.page.mockRejectedValue(new ServiceError('forbidden', 'enroll', { reason: 'mfa_required' }));
    render(await body());
    expect(screen.getByRole('alert')).toHaveTextContent(BOOK_REPORT_MFA_ENROLL);
    expect(screen.getByRole('link', { name: 'Set up two-step verification' })).toHaveAttribute(
      'href',
      '/dashboard/settings/security?enroll=1',
    );
    expect(screen.queryByText('Total books ordered')).not.toBeInTheDocument();
  });

  it('an enrolled session at AAL1 sees the verify state, back to this report', async () => {
    svc.page.mockRejectedValue(
      new ServiceError('forbidden', 'step up', { reason: 'aal2_required' }),
    );
    render(await body({ sort: 'title' }));
    expect(screen.getByRole('alert')).toHaveTextContent(BOOK_REPORT_MFA_VERIFY);
    expect(screen.getByRole('link', { name: 'Verify now' })).toHaveAttribute(
      'href',
      `/signin/mfa?redirect=${encodeURIComponent('/dashboard/reports/book-order-totals?sort=title')}`,
    );
  });

  it('a statement timeout says so, keeps the filters on screen, and shows no figures', async () => {
    svc.page.mockRejectedValue(
      new ServiceError('internal_error', BOOK_REPORT_TIMEOUT, { reason: 'timeout' }),
    );
    render(await body());
    expect(screen.getByRole('alert')).toHaveTextContent(BOOK_REPORT_TIMEOUT);
    expect(screen.getByRole('region', { name: 'Filters' })).toBeInTheDocument();
    expect(screen.queryByText('Total books ordered')).not.toBeInTheDocument();
  });

  it('a warehouse in the link the caller cannot see is dropped, read again once, and said', async () => {
    svc.page
      .mockRejectedValueOnce(
        new ServiceError('validation_error', 'x', { reason: 'invalid_warehouse' }),
      )
      .mockResolvedValueOnce(totalsResponse());
    render(await body({ warehouse: W2 }));
    expect(svc.page).toHaveBeenCalledTimes(2);
    expect(svc.page.mock.calls[0]![1]).toEqual({ id: W2, source: 'explicit' });
    expect(svc.page.mock.calls[1]![1]).toEqual({ id: null, source: 'all' });
    expect(screen.getByText(BOOK_REPORT_FILTERS_RESET)).toBeInTheDocument();
  });

  it('an invalid key in the link is reset and said', async () => {
    render(await body({ range: 'forever' }));
    expect(screen.getByText(BOOK_REPORT_FILTERS_RESET)).toBeInTheDocument();
  });

  it('the filter lists never hold back the numbers: a failed load disables only Warehouse and Category, with Retry', async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ error: 'internal_error' }, 500));
    render(await body());
    expect(screen.getByRole('group', { name: 'Total books ordered' })).toHaveTextContent('34');
    expect(screen.getByRole('row', { name: /Book A/ })).toBeInTheDocument();
    expect(
      await screen.findByText(/Couldn't load the charter, warehouse and category lists\./),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByLabelText('Charter')).toBeDisabled();
    expect(screen.getByLabelText('Warehouse')).toBeDisabled();
    expect(screen.getByLabelText('Category')).toBeDisabled();
    expect(screen.getByLabelText('Orders placed')).toBeEnabled();
    expect(screen.getByLabelText('Sort')).toBeEnabled();
    expect(screen.getByRole('searchbox', { name: 'Search books' })).toBeEnabled();
  });

  it('loads the filter lists once for three searches and two page changes', async () => {
    const view1 = render(await body());
    await waitFor(() => expect(screen.getByLabelText('Warehouse')).toBeEnabled());
    const later: Array<Record<string, string>> = [
      { q: 'a' },
      { q: 'ab' },
      { q: 'abc' },
      { q: 'abc', page: '2' },
      { page: '3' },
    ];
    for (const sp of later) {
      view1.rerender(await body(sp));
    }
    await waitFor(() => expect(screen.getByLabelText('Warehouse')).toBeEnabled());
    expect(optionsCalls()).toBe(1);
  });

  it('a filter change pushes a new URL with the page reset and the warehouse kept', async () => {
    svc.page.mockResolvedValue(
      totalsResponse({ totalCount: 60, page: 2 }, { id: W1, source: 'explicit' }),
    );
    render(await body({ warehouse: W1, page: '2' }));
    await userEvent.selectOptions(screen.getByLabelText('Sort'), 'title');
    expect(nav.push).toHaveBeenCalledTimes(1);
    const href = nav.push.mock.calls[0]![0] as string;
    expect(href).toContain('sort=title');
    expect(href).toContain(`warehouse=${W1}`);
    expect(href).not.toContain('page=');
  });

  it('typing a search replaces the URL once it settles (no history flood)', async () => {
    render(await body());
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search books' }), 'hobbit');
    await waitFor(() => expect(nav.replace).toHaveBeenCalled(), { timeout: 2000 });
    expect(nav.push).not.toHaveBeenCalled();
    const href = nav.replace.mock.calls.at(-1)![0] as string;
    expect(href).toContain('q=hobbit');
    expect(href).toContain('warehouse=all');
  });

  it('a custom range with the first date after the second is refused in place', async () => {
    render(await body());
    await userEvent.selectOptions(screen.getByLabelText('Orders placed'), 'custom');
    const dialog = await screen.findByRole('dialog', { name: 'Orders placed' });
    const from = within(dialog).getByLabelText('Start date');
    const to = within(dialog).getByLabelText('End date');
    await userEvent.type(from, '2026-09-28');
    await userEvent.type(to, '2026-09-01');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('first on or before the second');
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('a real empty answer says so and why, for the default status, a restricted scope and a search', async () => {
    svc.page.mockResolvedValue(
      totalsResponse({
        rows: [],
        totalCount: 0,
        scope: { restricted: true },
        summary: { ...totalsResponse().summary, copies: '0', entries: 0, orders: 0 },
      }),
    );
    render(await body({ q: 'zzz' }));
    expect(screen.getByText(BOOK_REPORT_EMPTY)).toBeInTheDocument();
    expect(
      screen.getByText(
        `${BOOK_REPORT_EMPTY_DEFAULT_STATUS} ${BOOK_REPORT_RESTRICTED} ${BOOK_REPORT_EMPTY_SEARCH}`,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Showing 0 book entries')).toBeInTheDocument();
  });

  it('shows no export control without reports:export', async () => {
    render(await body({}, { canExport: false }));
    expect(screen.queryByRole('link', { name: /CSV/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /PDF/ })).not.toBeInTheDocument();
  });

  it('disables a format above its ceiling, with the reason, before any request', async () => {
    svc.page.mockResolvedValue(totalsResponse({ totalCount: BOOK_REPORT_CSV_MAX_ROWS + 1 }));
    render(await body());
    expect(screen.getByRole('button', { name: /CSV/ })).toBeDisabled();
    expect(
      screen.getByText(
        'Too many books for one file (20,001; the limit is 20,000). Narrow the filters.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /PDF/ })).toBeDisabled();
    expect(
      screen.getByText(
        `Too many books for one file (20,001; the limit is ${BOOK_REPORT_PDF_MAX_ROWS.toLocaleString('en-US')}). Narrow the filters.`,
      ),
    ).toBeInTheDocument();
  });

  it('says when the warehouse view moved away from the warehouse this report still shows', async () => {
    view.current = W2;
    svc.page.mockResolvedValue(totalsResponse({}, { id: W1, source: 'view' }));
    render(await body({ warehouse: W1, wview: '1' }));
    expect(
      await screen.findByText(/Your warehouse view is now South\. This report still shows North\./),
    ).toBeInTheDocument();
    const show = screen.getByRole('link', { name: 'Show South' });
    expect(show.getAttribute('href')).not.toContain('warehouse=');
  });

  it('covers arrive after the numbers; a missing or failed cover is a placeholder and never changes a total', async () => {
    let release!: (v: { urls: Record<string, string>; unresolved: string[] }) => void;
    svc.coverLookup.mockReturnValue(new Promise((r) => (release = r)));
    render(await body());
    // Numbers first, covers still pending.
    expect(screen.getByRole('group', { name: 'Total books ordered' })).toHaveTextContent('34');
    expect(document.querySelectorAll('[data-cover-state="loading"]').length).toBe(2);
    await act(async () => {
      release({
        urls: {
          [ITEM_A]: 'https://proj.supabase.co/storage/v1/object/sign/item-images/a.jpg?token=t',
        },
        unresolved: [],
      });
    });
    expect(await screen.findByRole('img', { name: 'Cover of Book A' })).toBeInTheDocument();
    const rowB = screen.getByRole('row', { name: /Book B/ });
    expect(within(rowB).getByText('No cover')).toBeInTheDocument();
    expect(svc.coverLookup).toHaveBeenCalledWith([ITEM_A, ITEM_B]);
    expect(screen.getByRole('group', { name: 'Total books ordered' })).toHaveTextContent('34');
  });

  it('covers that fail to resolve at all leave every row and total in place, and say they could not be loaded', async () => {
    svc.coverLookup.mockRejectedValue(new Error('sign failed'));
    render(await body());
    await waitFor(() => expect(screen.getAllByText('Cover could not be loaded')).toHaveLength(2));
    expect(screen.queryByText('No cover')).toBeNull();
    expect(screen.getByRole('group', { name: 'Total books ordered' })).toHaveTextContent('34');
    expect(screen.getAllByRole('row')).toHaveLength(3);
  });

  it('a cover the lookup could not load says so; a book with no cover says "No cover"', async () => {
    svc.coverLookup.mockResolvedValue({ urls: {}, unresolved: [ITEM_A] });
    render(await body());
    const rowA = screen.getByRole('row', { name: /Book A/ });
    const rowB = screen.getByRole('row', { name: /Book B/ });
    expect(await within(rowA).findByText('Cover could not be loaded')).toBeInTheDocument();
    expect(within(rowB).getByText('No cover')).toBeInTheDocument();
  });

  it('marks a row in another unit and leaves it out of the copy total with a disclosure', async () => {
    svc.page.mockResolvedValue(
      totalsResponse({
        rows: [
          bookRow(ITEM_A),
          bookRow(ITEM_B, { countsAsCopies: false, unit: 'pack of 10', copies: '12' }),
        ],
        summary: {
          ...totalsResponse().summary,
          copies: '30',
          unresolved: { entries: 1, quantity: '12' },
        },
      }),
    );
    render(await body());
    const rowB = screen.getByRole('row', { name: /Book B/ });
    expect(within(rowB).getByText('12 (pack of 10)')).toBeInTheDocument();
    expect(within(rowB).getByText('Other unit: pack of 10')).toBeInTheDocument();
    expect(
      screen.getAllByText('Leaves out 1 book entry ordered in another unit (12 pack of 10).')
        .length,
    ).toBeGreaterThan(0);
  });

  // Redesign (P4.E2): the look moved onto the shared patterns; every word,
  // role and figure above stays. These pin the structure the restyle chose.
  it('draws the three totals as one stat strip, each figure a named group with its definition', async () => {
    render(await body());
    const region = screen.getByRole('region', { name: BOOK_REPORT_UI.summaryRegion });
    const strip = region.querySelector('[data-slot="stat-strip"]');
    expect(strip).not.toBeNull();
    const groups = within(region).getAllByRole('group');
    expect(groups.map((g) => g.getAttribute('data-slot'))).toEqual([
      'stat-strip-item',
      'stat-strip-item',
      'stat-strip-item',
    ]);
    for (const name of [
      'Total books ordered',
      'Distinct book entries',
      'Orders containing books',
    ]) {
      expect(within(region).getByRole('heading', { level: 2, name })).toBeInTheDocument();
    }
  });

  it('an empty answer is the shared no-match panel in place of the table, with no table', async () => {
    svc.page.mockResolvedValue(
      totalsResponse({
        rows: [],
        totalCount: 0,
        summary: { ...totalsResponse().summary, copies: '0', entries: 0, orders: 0 },
      }),
    );
    render(await body());
    const heading = screen.getByRole('heading', { level: 3, name: BOOK_REPORT_EMPTY });
    expect(heading.closest('[data-slot="state-panel"]')).toHaveAttribute(
      'data-state-kind',
      'no-match',
    );
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('a timeout is the shared failed-read panel, announced, with Refresh', async () => {
    svc.page.mockRejectedValue(
      new ServiceError('internal_error', BOOK_REPORT_TIMEOUT, { reason: 'timeout' }),
    );
    render(await body());
    const alert = screen.getByRole('alert');
    expect(alert).toHaveAttribute('data-state-kind', 'failed');
    expect(within(alert).getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
  });
});

function queryOf(call: number): BookReportQuery {
  return svc.page.mock.calls[call]![0] as BookReportQuery;
}

function refusal(reason: string) {
  return new ServiceError('validation_error', BOOK_REPORT_INVALID_CHARTER, { reason });
}

describe('the charter in the link (0382)', () => {
  it('a charter the caller may not use is dropped, read again as All charters, and said, never named', async () => {
    svc.page
      .mockRejectedValueOnce(refusal('invalid_charter'))
      .mockImplementationOnce(async (_q: unknown, w: never) => totalsResponse({}, w));
    render(
      await body({
        charter: CH_B,
        range: 'custom',
        from: '2026-09-01',
        to: '2026-09-30',
        page: '2',
      }),
    );
    expect(svc.page).toHaveBeenCalledTimes(2);
    expect(queryOf(0).charter).toBe(CH_B);
    const again = queryOf(1);
    expect(again.charter).toBe('all');
    // Only the charter was dropped; the dates stay, and the page starts over.
    expect(again.range).toBe('custom');
    expect(again.from).toBe('2026-09-01');
    expect(again.page).toBe(1);
    expect(screen.getByText(BOOK_REPORT_FILTERS_RESET)).toBeInTheDocument();
    // Nothing on the page names or carries the refused charter: no name, no
    // "0 results", and no link built from the refused query.
    expect(document.body.textContent).not.toContain('Charter Birch');
    expect(document.body.innerHTML).not.toContain(CH_B);
    expect(screen.getByRole('group', { name: 'Total books ordered' })).toHaveTextContent('34');
  });

  it('a link with a refused warehouse, category AND charter still renders after four reads', async () => {
    svc.page
      .mockRejectedValueOnce(refusal('invalid_warehouse'))
      .mockRejectedValueOnce(refusal('invalid_category'))
      .mockRejectedValueOnce(refusal('invalid_charter'))
      .mockImplementationOnce(async (_q: unknown, w: never) => totalsResponse({}, w));
    render(
      await body({
        warehouse: W2,
        category: '0e000000-0000-4000-8000-0000000000c9',
        charter: CH_B,
      }),
    );
    expect(svc.page).toHaveBeenCalledTimes(4);
    const last = queryOf(3);
    expect(last.warehouse).toBe('default');
    expect(last.category).toBe('all');
    expect(last.charter).toBe('all');
    expect(screen.getByText(BOOK_REPORT_FILTERS_RESET)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Total books ordered' })).toHaveTextContent('34');
  });

  it('Today or This week refused by an older server (a SQL-only revert) resets the dates to All time and says so', async () => {
    svc.page
      .mockRejectedValueOnce(refusal('invalid_range'))
      .mockImplementationOnce(async (_q: unknown, w: never) => totalsResponse({}, w));
    render(await body({ charter: CH_A, range: 'today', page: '2' }));
    expect(svc.page).toHaveBeenCalledTimes(2);
    expect(queryOf(0).range).toBe('today');
    const again = queryOf(1);
    expect(again).toMatchObject({ range: 'all', from: null, to: null, charter: CH_A, page: 1 });
    expect(screen.getByText(BOOK_REPORT_FILTERS_RESET)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Total books ordered' })).toHaveTextContent('34');
  });

  it('a link refused on every id AND its dates still renders after five reads', async () => {
    svc.page
      .mockRejectedValueOnce(refusal('invalid_range'))
      .mockRejectedValueOnce(refusal('invalid_warehouse'))
      .mockRejectedValueOnce(refusal('invalid_category'))
      .mockRejectedValueOnce(refusal('invalid_charter'))
      .mockImplementationOnce(async (_q: unknown, w: never) => totalsResponse({}, w));
    render(
      await body({
        range: 'week',
        warehouse: W2,
        category: '0e000000-0000-4000-8000-0000000000c9',
        charter: CH_B,
      }),
    );
    expect(svc.page).toHaveBeenCalledTimes(5);
    expect(queryOf(4)).toMatchObject({
      range: 'all',
      warehouse: 'default',
      category: 'all',
      charter: 'all',
    });
    expect(screen.getByText(BOOK_REPORT_FILTERS_RESET)).toBeInTheDocument();
  });

  it('refused All time cannot be cured by a reset: it goes to the error boundary, never a loop', async () => {
    svc.page.mockRejectedValue(refusal('invalid_range'));
    await expect(body()).rejects.toBeInstanceOf(ServiceError);
    expect(svc.page).toHaveBeenCalledTimes(1);
  });

  it('a refusal that dropping the key cannot cure is not retried: it goes to the error boundary', async () => {
    svc.page.mockRejectedValue(refusal('invalid_charter'));
    await expect(body({ charter: CH_B })).rejects.toBeInstanceOf(ServiceError);
    // The first read, then one read as All charters; never a loop.
    expect(svc.page).toHaveBeenCalledTimes(2);
  });

  it('an unreadable charter value in the link is reset and said, before any read', async () => {
    render(await body({ charter: 'Charter Birch' }));
    expect(queryOf(0).charter).toBe('all');
    expect(screen.getByText(BOOK_REPORT_FILTERS_RESET)).toBeInTheDocument();
  });
});

describe('Showing, the chips and the scope lines', () => {
  it('Showing names the charter and the dates from the answer, with the status, and no warehouse line for all warehouses', async () => {
    svc.page.mockImplementation(async (_q: unknown, w: never) =>
      totalsResponse(
        {
          range: {
            key: 'custom',
            from: '2026-09-01',
            to: '2026-09-30',
            timeZone: 'America/Los_Angeles',
            timeZoneFallback: false,
          },
          filters: {
            warehouse: null,
            category: null,
            uncategorized: false,
            charter: ALDER,
            noCharter: false,
          },
        },
        w,
      ),
    );
    render(await body({ charter: CH_A, from: '2026-09-01', to: '2026-09-30', warehouse: 'all' }));
    const showing = document.querySelector('[data-showing]') as HTMLElement;
    expect(within(showing).getByRole('heading', { name: 'Showing' })).toBeInTheDocument();
    expect(within(showing).getByRole('status')).toHaveTextContent(
      'Charter Alder · CH-A·, Sep 1 – Sep 30, 2026',
    );
    expect(within(showing).getByText('Eligible orders')).toBeInTheDocument();
    expect(within(showing).queryByText(/^Warehouse:/)).toBeNull();
    // It sits above the figures.
    const cards = screen.getByRole('region', { name: BOOK_REPORT_UI.summaryRegion });
    expect(showing.compareDocumentPosition(cards) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The scope lines under the cards say it in full, the charter right
    // after the dates.
    const scope = screen.getByRole('region', { name: BOOK_REPORT_UI.scopeRegion });
    const lines = [...scope.querySelectorAll(':scope > p')].map((p) => p.textContent);
    expect(lines.slice(0, 2)).toEqual([
      'Orders placed during: Sep 1 – Sep 30, 2026',
      'Charter: Charter Alder · CH-A',
    ]);
  });

  it('All charters and All time read as such, and the scope line says All charters', async () => {
    render(await body());
    const showing = document.querySelector('[data-showing]') as HTMLElement;
    expect(within(showing).getByRole('status')).toHaveTextContent(
      'All charters·, All time (May 12, 2026 – Sep 20, 2026)',
    );
    expect(screen.getByText('Charter: All charters')).toBeInTheDocument();
    // Nothing is filtered: no chip, no Clear filters.
    expect(within(showing).queryByRole('link', { name: 'Clear filters' })).toBeNull();
  });

  it("a manager's warehouse view on a warehouse with nothing in it: Showing still names the warehouse", async () => {
    view.current = W2;
    svc.page.mockImplementation(async () =>
      totalsResponse(
        {
          rows: [],
          totalCount: 0,
          summary: { ...totalsResponse().summary, copies: '0', entries: 0, orders: 0 },
          filters: {
            warehouse: { id: W2, name: 'South', status: 'active' },
            category: null,
            uncategorized: false,
            charter: null,
            noCharter: false,
          },
        },
        { id: W2, source: 'view' },
      ),
    );
    render(await body());
    const showing = document.querySelector('[data-showing]') as HTMLElement;
    expect(within(showing).getByText('Warehouse: South (your warehouse view)')).toBeInTheDocument();
    // A view warehouse is not a chip: Clear filters goes back to it.
    expect(within(showing).queryByRole('link', { name: 'Remove warehouse filter' })).toBeNull();
  });

  it('a charter with one warehouse in effect and nothing matched says its orders may be elsewhere', async () => {
    svc.page.mockImplementation(async (_q: unknown, w: never) =>
      totalsResponse(
        {
          rows: [],
          totalCount: 0,
          summary: { ...totalsResponse().summary, copies: '0', entries: 0, orders: 0 },
          filters: {
            warehouse: { id: W1, name: 'North', status: 'active' },
            category: null,
            uncategorized: false,
            charter: ALDER,
            noCharter: false,
          },
        },
        w,
      ),
    );
    render(await body({ charter: CH_A, warehouse: W1 }));
    expect(screen.getByText(BOOK_REPORT_EMPTY)).toBeInTheDocument();
    // The empty state's description, the charter hint first.
    expect(document.body.textContent).toContain(
      `${BOOK_REPORT_EMPTY_CHARTER_WAREHOUSE} ${BOOK_REPORT_EMPTY_DEFAULT_STATUS}`,
    );
  });

  it('with dates chosen, the empty hint also names the dates (the zero may come from them)', async () => {
    svc.page.mockImplementation(async (_q: unknown, w: never) =>
      totalsResponse(
        {
          rows: [],
          totalCount: 0,
          summary: { ...totalsResponse().summary, copies: '0', entries: 0, orders: 0 },
          range: {
            key: 'today',
            from: '2026-09-29',
            to: '2026-09-29',
            timeZone: 'America/Los_Angeles',
            timeZoneFallback: false,
          },
          filters: {
            warehouse: { id: W1, name: 'North', status: 'active' },
            category: null,
            uncategorized: false,
            charter: ALDER,
            noCharter: false,
          },
        },
        w,
      ),
    );
    render(await body({ charter: CH_A, warehouse: W1, range: 'today' }));
    expect(document.body.textContent).toContain(BOOK_REPORT_EMPTY_CHARTER_WAREHOUSE_DATES);
    expect(document.body.textContent).not.toContain(`${BOOK_REPORT_EMPTY_CHARTER_WAREHOUSE} `);
  });

  it("the scope line names a charter with the Charter select's label once the lists are loaded", async () => {
    const twin = {
      id: '0e000000-0000-4000-8000-0000000000b9',
      name: 'Charter Alder',
      code: null,
      status: 'active',
    };
    const alder = { ...ALDER, code: null };
    fetchMock.mockImplementation(async (url: string) =>
      url.endsWith('/options')
        ? jsonResponse(optionsResponse({ charters: [alder, twin] }))
        : jsonResponse(ordersJson()),
    );
    svc.page.mockImplementation(async (_q: unknown, w: never) =>
      totalsResponse(
        {
          filters: {
            warehouse: null,
            category: null,
            uncategorized: false,
            charter: alder,
            noCharter: false,
          },
        },
        w,
      ),
    );
    render(await body({ charter: CH_A, warehouse: 'all' }));
    const scope = screen.getByRole('region', { name: BOOK_REPORT_UI.scopeRegion });
    // Before the lists: the answer's echo.
    expect(within(scope).getByText('Charter: Charter Alder')).toBeInTheDocument();
    await act(async () => {
      await loadBookReportOptions(ORG, USER);
    });
    expect(within(scope).getByText(`Charter: Charter Alder (id ${CH_A})`)).toBeInTheDocument();
  });

  it('with all warehouses, an empty charter does not blame the warehouse', async () => {
    svc.page.mockImplementation(async (_q: unknown, w: never) =>
      totalsResponse(
        {
          rows: [],
          totalCount: 0,
          summary: { ...totalsResponse().summary, copies: '0', entries: 0, orders: 0 },
          filters: {
            warehouse: null,
            category: null,
            uncategorized: false,
            charter: ALDER,
            noCharter: false,
          },
        },
        w,
      ),
    );
    render(await body({ charter: CH_A, warehouse: 'all' }));
    expect(screen.getByText(BOOK_REPORT_EMPTY)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(BOOK_REPORT_EMPTY_CHARTER_WAREHOUSE);
  });

  it('each filter set is a chip with its own remove link on page 1, and Clear filters keeps only the sort', async () => {
    svc.page.mockImplementation(async (_q: unknown, w: never) =>
      totalsResponse(
        {
          page: 2,
          totalCount: 60,
          range: {
            key: 'custom',
            from: '2026-09-01',
            to: '2026-09-30',
            timeZone: 'America/Los_Angeles',
            timeZoneFallback: false,
          },
          filters: {
            warehouse: null,
            category: null,
            uncategorized: false,
            charter: ALDER,
            noCharter: false,
          },
        },
        w,
      ),
    );
    render(
      await body({
        charter: CH_A,
        range: 'custom',
        from: '2026-09-01',
        to: '2026-09-30',
        q: 'Outsiders',
        sort: 'title',
        warehouse: 'all',
        page: '2',
      }),
    );
    const showing = document.querySelector('[data-showing]') as HTMLElement;
    const chips = [...showing.querySelectorAll('[data-chip]')].map((c) => c.textContent);
    expect(chips).toEqual([
      'Charter: Charter Alder · CH-A',
      'Orders placed: Sep 1 – Sep 30, 2026',
      'Search: "Outsiders"',
    ]);
    const removeCharter = within(showing).getByRole('link', { name: 'Remove charter filter' });
    const href = removeCharter.getAttribute('href')!;
    expect(href).not.toContain('charter=');
    expect(href).toContain('range=custom&from=2026-09-01&to=2026-09-30');
    expect(href).toContain('q=Outsiders');
    expect(href).not.toContain('page=');
    const removeDates = within(showing).getByRole('link', { name: 'Remove date filter' });
    expect(removeDates.getAttribute('href')).toContain(`charter=${CH_A}`);
    expect(removeDates.getAttribute('href')).not.toContain('range=');
    expect(within(showing).getByRole('link', { name: 'Clear filters' })).toHaveAttribute(
      'href',
      '/dashboard/reports/book-order-totals?sort=title',
    );
  });
});

describe("View orders reads a rolling preset for the page's own days (brief 13)", () => {
  it("the drill-down fetch carries the answer's days, not This month again", async () => {
    svc.page.mockImplementation(async (_q: unknown, w: never) =>
      totalsResponse(
        {
          range: {
            key: 'month',
            from: '2026-09-01',
            to: '2026-09-30',
            timeZone: 'America/Los_Angeles',
            timeZoneFallback: false,
          },
        },
        w,
      ),
    );
    nav.params = new URLSearchParams(`range=month&warehouse=all&view=${ITEM_A}`);
    render(await body({ range: 'month', warehouse: 'all' }));
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).includes(`/items/${ITEM_A}/orders?`)),
      ).toBe(true),
    );
    const url = String(fetchMock.mock.calls.find(([u]) => String(u).includes('/orders?'))![0]);
    expect(url).toContain('range=custom&from=2026-09-01&to=2026-09-30');
    expect(url).not.toContain('range=month');
  });
});

describe('Books ordered by charter', () => {
  const rows = [
    { id: CH_A, name: 'Charter Alder', code: 'CH-A', status: 'active', copies: '20', orders: 2 },
    { id: CH_B, name: 'Charter Birch', code: null, status: 'active', copies: '10', orders: 1 },
    { id: null, name: null, code: null, status: null, copies: '4', orders: 1 },
  ];

  it('with All charters: a collapsed list that adds up to the summary, No charter last, each row applying its charter on page 1', async () => {
    svc.page.mockImplementation(async (_q: unknown, w: never) =>
      totalsResponse({ byCharter: rows, page: 2, totalCount: 60 }, w),
    );
    render(await body({ page: '2', q: 'hobbit' }));
    const box = document.querySelector('[data-by-charter]') as HTMLDetailsElement;
    expect(box.tagName).toBe('DETAILS');
    expect(box.open).toBe(false);
    expect(within(box).getByText('Books ordered by charter')).toBeInTheDocument();
    const links = within(box).getAllByRole('link', { hidden: true });
    expect(links.map((a) => a.getAttribute('aria-label'))).toEqual([
      'Show only Charter Alder · CH-A, 20 copies in 2 orders',
      'Show only Charter Birch, 10 copies in 1 order',
      'Show only No charter, 4 copies in 1 order',
    ]);
    // The rows partition the summary (34 copies in 3 orders + 1 = 4 orders
    // here by construction of the fixture's buckets): the closing line
    // states the summary itself.
    expect(
      within(box).getByText('All charters: 34 copies requested in 3 orders.'),
    ).toBeInTheDocument();
    const alder = links[0]!.getAttribute('href')!;
    expect(alder).toContain(`charter=${CH_A}`);
    expect(alder).toContain('q=hobbit');
    expect(alder).not.toContain('page=');
    expect(links[2]!.getAttribute('href')).toContain('charter=none');
  });

  it('is not shown with a charter chosen (the answer carries no breakdown)', async () => {
    svc.page.mockImplementation(async (_q: unknown, w: never) =>
      totalsResponse(
        {
          byCharter: null,
          filters: {
            warehouse: null,
            category: null,
            uncategorized: false,
            charter: BIRCH,
            noCharter: false,
          },
        },
        w,
      ),
    );
    render(await body({ charter: CH_B }));
    expect(document.querySelector('[data-by-charter]')).toBeNull();
  });
});
