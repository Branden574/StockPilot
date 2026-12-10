import { readFileSync } from 'node:fs';
import path from 'node:path';

import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ModuleId } from '@stockpilot/core';
import { MAINTENANCE_STATUS_LABELS } from '@stockpilot/core';

// This page is the first surface an ordinary employee sees for maintenance
// requests, so these tests pin the product rules that matter most: (1) the
// server — not the URL — decides scope (a plain-submit member asking for
// ?scope=all must still get their own list); (2) the module gate refuses the
// page, not just hides the nav entry; (3) the brief section 22 informational
// note renders VERBATIM and the section 20 forbidden vocabulary never does.

const ctxHolder = vi.hoisted(() => ({
  current: {
    role: 'staff' as 'owner' | 'admin' | 'manager' | 'staff' | 'viewer',
    permissions: undefined as Set<string> | undefined,
  },
}));

function setCtx(role: typeof ctxHolder.current.role, permissions?: string[]) {
  ctxHolder.current = { role, permissions: permissions ? new Set(permissions) : undefined };
}

vi.mock('@/server/services/context', () => ({
  withContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u-1',
    role: ctxHolder.current.role,
    permissions: ctxHolder.current.permissions,
    supabase: {} as never,
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set<ModuleId>(['maintenance_requests']),
  })),
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  // Client hooks used by embedded client components (MaintenanceSearch,
  // Pagination) — same stub shape as auditor-read-gates.test.tsx.
  usePathname: () => '/dashboard/maintenance',
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

const moduleAccess = vi.hoisted(() => ({ current: { enabled: true, canManage: false } }));
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async () => moduleAccess.current),
}));
const moduleNotEnabledProps = vi.fn();
vi.mock('@/components/dashboard/module-not-enabled', () => ({
  ModuleNotEnabled: (props: Record<string, unknown>) => {
    moduleNotEnabledProps(props);
    return <div data-testid="module-not-enabled" />;
  },
}));

const list = vi.fn();
vi.mock('@/server/services/maintenance-requests', () => ({ MaintenanceRequestsService: vi.fn() }));

import { MaintenanceRequestsService } from '@/server/services/maintenance-requests';

import MaintenancePage from './page';

const NOTE =
  'Ticket updates and replies are handled through the Outlook/Zendesk email conversation and are not synchronized into StockPilot.';

const FORBIDDEN = [
  'Ticket created',
  'Request submitted to Zendesk',
  'Warehouse A notified',
  'Ticket assigned',
  'Email sent',
];

/** One row per MaintenanceRequestListRow (server/services/maintenance-requests.ts). */
function row(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'r-1',
    requestNumber: 42,
    createdAt: '2026-08-01T12:00:00Z',
    subject: 'AC not working in Room 204',
    status: 'saved',
    priority: 'high',
    category: 'Heating or air conditioning',
    siteName: 'Warehouse A Delivery',
    requesterName: 'Jane Smith',
    requesterUserId: 'u-1',
    photoCount: 0,
    draftOpened: false,
    localOwnerUserId: null,
    ...overrides,
  };
}

function args(sp: Record<string, string | undefined> = {}) {
  return { searchParams: Promise.resolve(sp) };
}

beforeEach(() => {
  vi.clearAllMocks();
  setCtx('staff');
  moduleAccess.current = { enabled: true, canManage: false };
  list.mockReset();
  list.mockResolvedValue([]);
  vi.mocked(MaintenanceRequestsService).mockImplementation(function () {
    return { list } as unknown as InstanceType<typeof MaintenanceRequestsService>;
  });
});

describe('module gate', () => {
  it('refuses the page (not just hides nav) when the module is disabled', async () => {
    moduleAccess.current = { enabled: false, canManage: true };
    render(await MaintenancePage(args()));
    expect(screen.getByTestId('module-not-enabled')).toBeInTheDocument();
    expect(moduleNotEnabledProps).toHaveBeenCalledWith(
      expect.objectContaining({ moduleId: 'maintenance_requests', canManage: true }),
    );
    expect(list).not.toHaveBeenCalled();
  });
});

describe('permission gate', () => {
  it('redirects a caller with none of submit/read_all/manage', async () => {
    setCtx('viewer', []);
    await expect(MaintenancePage(args())).rejects.toThrow('redirect:/dashboard');
    expect(list).not.toHaveBeenCalled();
  });
});

describe('scope — server decides, not the URL (mutation target: dropping this must fail a test)', () => {
  it('staff (submit-only) always gets scope=mine, even when the URL asks for scope=all', async () => {
    setCtx('staff');
    render(await MaintenancePage(args({ scope: 'all' })));
    expect(screen.getByRole('heading', { name: 'My maintenance requests' })).toBeInTheDocument();
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ scope: 'mine' }));
    // No "All requests" link at all — not just an inactive one.
    expect(screen.queryByRole('link', { name: 'All requests' })).not.toBeInTheDocument();
  });

  it('manager (read_all) sees the All requests link and can switch to it', async () => {
    setCtx('manager');
    render(await MaintenancePage(args({ scope: 'all' })));
    expect(screen.getByRole('heading', { name: 'All maintenance requests' })).toBeInTheDocument();
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ scope: 'all' }));
    expect(screen.getByRole('link', { name: 'All requests' })).toHaveAttribute('aria-current', 'page');
  });

  it('manager defaults to scope=mine with no query param', async () => {
    setCtx('manager');
    render(await MaintenancePage(args()));
    expect(screen.getByRole('heading', { name: 'My maintenance requests' })).toBeInTheDocument();
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ scope: 'mine' }));
  });
});

describe('accurate status language (brief sections 20 + 22)', () => {
  it('renders the section 22 note verbatim', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([row()]);
    render(await MaintenancePage(args()));
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it('never renders forbidden vocabulary anywhere on the page', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([
      row({ status: 'draft_opened' }),
      row({ id: 'r-2', status: 'saved' }),
      row({ id: 'r-3', status: 'archived' }),
      row({ id: 'r-4', status: 'cancelled' }),
    ]);
    const { container } = render(await MaintenancePage(args()));
    const text = container.textContent ?? '';
    for (const banned of FORBIDDEN) {
      expect(text).not.toContain(banned);
    }
    // A named person notified, whatever the name.
    expect(text).not.toMatch(/\b[A-Z][a-z]+ notified\b/);
  });
});

describe('rows + table shape', () => {
  it('renders the request as a link using the MR-YYYY-###### handle', async () => {
    setCtx('staff');
    list.mockResolvedValueOnce([row()]);
    render(await MaintenancePage(args()));
    expect(screen.getByRole('link', { name: 'MR-2026-000042' })).toHaveAttribute(
      'href',
      '/dashboard/maintenance/r-1',
    );
  });

  it('shows the Requester column only in the all-scope view', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([row()]);
    render(await MaintenancePage(args({ scope: 'mine' })));
    expect(screen.queryByRole('columnheader', { name: 'Requester' })).not.toBeInTheDocument();

    list.mockResolvedValueOnce([row()]);
    render(await MaintenancePage(args({ scope: 'all' })));
    expect(screen.getByRole('columnheader', { name: 'Requester' })).toBeInTheDocument();
    expect(screen.getByText('Jane Smith')).toBeInTheDocument();
  });

  it('renders the status badge with the sanctioned label', async () => {
    setCtx('staff');
    list.mockResolvedValueOnce([row({ status: 'draft_opened' })]);
    render(await MaintenancePage(args()));
    // Scoped to the table: the same label also appears as a status-filter
    // pill in the toolbar (that's a separate, deliberate occurrence).
    const table = screen.getByRole('table');
    expect(within(table).getByText('Email draft opened')).toBeInTheDocument();
  });
});

describe('search — read_all/manage affordance only (brief section 22)', () => {
  it('does not render a search box on the mine scope', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([row()]);
    render(await MaintenancePage(args({ scope: 'mine' })));
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
  });

  it('renders a search box on the all scope for a read_all/manage caller', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([row()]);
    render(await MaintenancePage(args({ scope: 'all' })));
    expect(screen.getByRole('search')).toBeInTheDocument();
  });

  it('forwards q to the service, trimmed', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([]);
    render(await MaintenancePage(args({ scope: 'all', q: '  broken light  ' })));
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ q: 'broken light' }));
  });

  it('server-side gate: submit-only caller with ?q=sneaky does NOT pass q to the service (FIX 1)', async () => {
    setCtx('staff');
    list.mockResolvedValueOnce([]);
    render(await MaintenancePage(args({ q: 'sneaky' })));
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ q: undefined }));
  });
});

describe('status filter', () => {
  it('forwards a recognized status to the service', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([]);
    render(await MaintenancePage(args({ scope: 'all', status: 'archived' })));
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ status: 'archived' }));
    expect(screen.getByRole('link', { name: 'Archived' })).toHaveAttribute('aria-current', 'page');
  });

  // R9: seven status tiles left one alone on a row (6 + 1 in windows of about
  // 1,076 to 1,170 px beside the sidebar, where six 130 px tiles fit). The
  // strip now tells each width band its columns: four where four, five or six
  // fit (4 + 3), and where two or three fit the first tile takes the first row
  // (1 + 3 + 3, 1 + 2 + 2 + 2).
  it('tells each width band how the seven status tiles sit, so none is alone on a row', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([]);
    const view = render(await MaintenancePage(args({ scope: 'all' })));
    const tiles = view.container.querySelector<HTMLElement>('[data-slot="stat-strip"]')!
      .firstElementChild as HTMLElement;
    expect(tiles.children).toHaveLength(7);
    const band = (name: 'cols' | 'first') =>
      [1, 2, 3, 4, 5, 6].map((m) => tiles.style.getPropertyValue(`--stage-${name}-${m}`));
    expect(band('cols')).toEqual(['1', '2', '3', '4', '4', '4']);
    expect(band('first')).toEqual(['auto', '1 / -1', '1 / -1', 'auto', 'auto', 'auto']);
    expect(tiles).toHaveClass(
      '@min-[779px]:grid-cols-[repeat(var(--stage-cols-6),minmax(0,1fr))]',
      '@min-[880px]:flex',
    );
    expect(tiles.className).not.toContain('auto-fit');
  });

  it('drops a garbage status param rather than forwarding it', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([]);
    render(await MaintenancePage(args({ scope: 'all', status: 'deleted-forever' })));
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ status: undefined }));
  });

  it('derives pill labels from MAINTENANCE_STATUS_LABELS to prevent drift (FIX 2)', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([]);
    render(await MaintenancePage(args({ scope: 'all' })));
    // Assert that the rendered pill label for 'archived' matches MAINTENANCE_STATUS_LABELS,
    // and also literal-pin the expected string so both a constant change and a derivation
    // break are caught by this test.
    const archivedPill = screen.getByRole('link', { name: 'Archived' });
    expect(archivedPill).toHaveTextContent(MAINTENANCE_STATUS_LABELS.archived);
    expect(MAINTENANCE_STATUS_LABELS.archived).toBe('Archived');
  });

  it('forwards status=resolved to the service, marks the Resolved pill current, and renders the Resolved badge variant for a resolved row', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([row({ id: 'r-resolved', status: 'resolved' })]);
    render(await MaintenancePage(args({ scope: 'all', status: 'resolved' })));
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ status: 'resolved' }));
    expect(screen.getByRole('link', { name: 'Resolved' })).toHaveAttribute('aria-current', 'page');

    // Scoped to the table — 'Resolved' also appears as the status-filter
    // pill above, a separate, deliberate occurrence (same pattern as the
    // 'renders the status badge with the sanctioned label' test).
    const table = screen.getByRole('table');
    const badge = within(table).getByText('Resolved');
    expect(badge).toBeInTheDocument();
    // Visual-only expectation updated by P2.4 (test owner P4.F3): the badge
    // moved off the emerald palette classes onto the Badge's success tone.
    expect(badge.className).toContain('success');
  });
});

/**
 * T2 review debt, explicitly owed to Task 7 (brief §4): the 'derives pill
 * labels from MAINTENANCE_STATUS_LABELS' test above only ever compares the
 * rendered pill against the SAME imported constant STATUS_FILTERS itself
 * reads — a tautology that cannot catch a de-derivation (e.g. STATUS_FILTERS
 * hand-rolling its own label array instead of mapping MAINTENANCE_STATUS_
 * LABELS, or a plain typo baked into that map). This suite pins the five
 * literal label strings independently, so a de-derivation regression fails
 * HERE even though the tautological test above would stay green.
 */
describe('five-label pill pin — independent literal assertion (T2 review debt / Task 7)', () => {
  it('renders exactly these five status-filter labels, in this literal order, never derived from MAINTENANCE_STATUS_LABELS in the assertion itself', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([]);
    render(await MaintenancePage(args({ scope: 'all' })));

    const expectedLabels = ['Saved', 'Email draft opened', 'Resolved', 'Archived', 'Cancelled'];
    const nav = screen.getByRole('navigation', { name: 'Filter maintenance requests' });
    for (const label of expectedLabels) {
      expect(within(nav).getByRole('link', { name: label })).toBeInTheDocument();
    }

    // Order pinned too — insertion order drives both the web pills and the
    // REST route's STATUS_VALUES with zero changes there (spec §1.1).
    const linkTexts = within(nav)
      .getAllByRole('link')
      .map((el) => el.textContent)
      .filter((t): t is string => expectedLabels.includes(t ?? ''));
    expect(linkTexts).toEqual(expectedLabels);
  });
});

describe('pagination (list() has no count() sibling — hasNext via one extra fetched row)', () => {
  it('requests limit=PAGE_SIZE+1 at offset 0 on page 1', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([]);
    render(await MaintenancePage(args({ scope: 'all' })));
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ limit: 26, offset: 0 }));
  });

  it('a full extra row enables Next and trims the visible rows to PAGE_SIZE', async () => {
    setCtx('manager');
    const rows = Array.from({ length: 26 }, (_, i) => row({ id: `r-${i}`, requestNumber: i + 1 }));
    list.mockResolvedValueOnce(rows);
    render(await MaintenancePage(args({ scope: 'all' })));
    // 25 rows rendered (26th was the over-fetch sentinel), Next enabled.
    expect(screen.getAllByRole('row')).toHaveLength(1 + 25); // header + 25 body rows
    const next = screen.getByRole('link', { name: /Next/ });
    expect(next).toHaveAttribute('href', expect.stringContaining('page=2'));
  });

  it('page=2 computes offset=PAGE_SIZE', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([]);
    render(await MaintenancePage(args({ scope: 'all', page: '2' })));
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ limit: 26, offset: 25 }));
  });

  it('a non-numeric page param clamps to page 1', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([]);
    render(await MaintenancePage(args({ scope: 'all', page: 'nope' })));
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ offset: 0 }));
  });

  it('page-2 link href contains active status and q params (FIX 3)', async () => {
    setCtx('manager');
    const rows = Array.from({ length: 26 }, (_, i) => row({ id: `r-${i}`, requestNumber: i + 1 }));
    list.mockResolvedValueOnce(rows);
    render(await MaintenancePage(args({ scope: 'all', status: 'saved', q: 'broken light' })));
    const next = screen.getByRole('link', { name: /Next/ });
    const href = next.getAttribute('href') ?? '';
    expect(href).toContain('page=2');
    expect(href).toContain('status=saved');
    expect(href).toContain('q=broken');
  });
});

describe('empty states', () => {
  it('genuinely empty (no filters, page 1): CTA shown for a submitter', async () => {
    setCtx('staff');
    list.mockResolvedValueOnce([]);
    render(await MaintenancePage(args()));
    expect(screen.getByText('No maintenance requests')).toBeInTheDocument();
    // Header CTA + the empty-state's own (differently worded) CTA — both
    // are submit affordances, never the same accessible name twice.
    expect(screen.getByRole('link', { name: 'New maintenance request' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create your first maintenance request' })).toBeInTheDocument();
  });

  it('active filters + zero rows: "No matches" with a Clear filters link, not the genuine-empty copy', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([]);
    render(await MaintenancePage(args({ scope: 'all', q: 'nonexistent thing' })));
    expect(screen.getByText('No matches')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Clear filters' })).toBeInTheDocument();
    expect(screen.queryByText('No maintenance requests')).not.toBeInTheDocument();
  });
});

describe('New maintenance request CTA — gated on submit, matching the auditor-visibility precedent of hiding write CTAs from read-only holders', () => {
  it('a read_all-only caller (no submit) does not see the CTA', async () => {
    setCtx('manager', ['maintenance_requests:read_all']);
    list.mockResolvedValueOnce([row()]);
    render(await MaintenancePage(args({ scope: 'all' })));
    expect(screen.queryByRole('link', { name: 'New maintenance request' })).not.toBeInTheDocument();
  });

  it('a submit holder sees the CTA', async () => {
    setCtx('staff');
    list.mockResolvedValueOnce([row()]);
    render(await MaintenancePage(args()));
    expect(screen.getByRole('link', { name: 'New maintenance request' })).toBeInTheDocument();
  });
});

/**
 * Task 25 fix wave — BUG 1 regression guard. The 2026-08-05 authed browser
 * walk found that this SERVER component passed an inline function
 * (`hrefForPage={(n) => buildMaintenanceHref(...)}`) into the 'use client'
 * Pagination. RSC cannot serialize function props, so ANY non-empty list
 * crashed to the error boundary (digest 3969804129) — while every JSDOM test
 * in this file kept passing, because @testing-library renders the awaited
 * element tree directly and never crosses a real server/client serialization
 * boundary. So this guard is a source-text pin (the repo's wiring-pin idiom,
 * see maintenance-onboarding.test.ts): it asserts the page never spells the
 * function-prop flavor (`hrefForPage=`) and does wire the serializable
 * basePath/baseParams flavor.
 *
 * HONEST LIMITS: a source-text assertion proves what the file SAYS, not what
 * React does — RSC serialization of the props this page passes is only truly
 * proven by an authed browser walk over a NON-EMPTY list (the pager block is
 * gated on rows, which is exactly why empty-list tests, typecheck, and
 * `next build` all missed the original bug).
 */
describe('RSC serialization guard — the pager gets serializable props only (Task 25 walk, BUG 1)', () => {
  const src = readFileSync(path.resolve(__dirname, 'page.tsx'), 'utf8');

  it('never passes the function-prop flavor (hrefForPage=) from this server component', () => {
    expect(src).not.toMatch(/hrefForPage=/);
  });

  it('wires the pager via serializable basePath + baseParams derived from the shared query-contract helper', () => {
    expect(src).toMatch(/basePath="\/dashboard\/maintenance"/);
    expect(src).toMatch(/baseParams=\{maintenanceListParams\(\{ scope, status, q \}\)\}/);
  });
});

describe('within-row sanity (guards against a titular-only requester-column test)', () => {
  it('the requester cell actually holds the row requesterName, not just present anywhere', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([row({ requesterName: 'Distinctive Name Q7' })]);
    render(await MaintenancePage(args({ scope: 'all' })));
    const table = screen.getByRole('table');
    expect(within(table).getByText('Distinctive Name Q7')).toBeInTheDocument();
  });
});

/**
 * Redesign (P4.F3): the filters are drawn as the shared segmented scope tabs
 * and the Orders-style stage strip, the empty states as the shared state
 * panel, and the pager as the table card's footer. These pin the structure
 * the restyle relies on, while the URL, aria-current and gate rules above
 * stay as they were.
 */
describe('redesign structure (P4.F3)', () => {
  it('keeps every scope and status link inside the one "Filter maintenance requests" navigation, carrying scope, status and q', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([row()]);
    render(await MaintenancePage(args({ scope: 'all', status: 'saved', q: 'light' })));
    const nav = screen.getByRole('navigation', { name: 'Filter maintenance requests' });
    expect(within(nav).getByRole('link', { name: 'My requests' })).toHaveAttribute(
      'href',
      '/dashboard/maintenance?status=saved&q=light',
    );
    expect(within(nav).getByRole('link', { name: 'All requests' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(nav).getByRole('link', { name: 'All statuses' })).toHaveAttribute(
      'href',
      '/dashboard/maintenance?scope=all&q=light',
    );
    expect(within(nav).getByRole('link', { name: 'Active' })).toHaveAttribute(
      'href',
      '/dashboard/maintenance?scope=all&status=active&q=light',
    );
    expect(within(nav).getByRole('link', { name: 'Saved' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(nav).getByRole('link', { name: 'All statuses' })).not.toHaveAttribute(
      'aria-current',
    );
  });

  it('draws the status links as a stage strip and the scope links as segmented tabs, with no figures', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([]);
    const { container } = render(await MaintenancePage(args({ scope: 'all' })));
    const nav = screen.getByRole('navigation', { name: 'Filter maintenance requests' });
    const tiles = nav.querySelectorAll('[data-slot="stat-strip-link"]');
    expect(Array.from(tiles).map((t) => t.textContent)).toEqual([
      'All statuses',
      'Active',
      'Saved',
      'Email draft opened',
      'Resolved',
      'Archived',
      'Cancelled',
    ]);
    expect(within(nav).getByRole('navigation', { name: 'Request scope' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'All statuses' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(container.querySelector('[data-slot="segmented-tab-count"]')).toBeNull();
  });

  it('a submit-only member sees only the My requests scope tab', async () => {
    setCtx('staff');
    list.mockResolvedValueOnce([]);
    render(await MaintenancePage(args()));
    const scope = screen.getByRole('navigation', { name: 'Request scope' });
    expect(
      within(scope)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['My requests']);
  });

  it('the page has exactly one h1, the header carries the tour and the create button', async () => {
    setCtx('staff');
    list.mockResolvedValueOnce([row()]);
    render(await MaintenancePage(args()));
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    const header = document.querySelector('[data-slot="page-header"]') as HTMLElement;
    expect(within(header).getByRole('link', { name: 'New maintenance request' })).toHaveAttribute(
      'href',
      '/dashboard/maintenance/new',
    );
    expect(within(header).getByText(NOTE)).toBeInTheDocument();
  });

  it('empty states use the shared state panel: no-match for filters, empty otherwise', async () => {
    setCtx('manager');
    list.mockResolvedValueOnce([]);
    const { container, unmount } = render(
      await MaintenancePage(args({ scope: 'all', status: 'saved' })),
    );
    expect(container.querySelector('[data-slot="state-panel"]')).toHaveAttribute(
      'data-state-kind',
      'no-match',
    );
    expect(screen.getByRole('link', { name: 'Clear filters' })).toHaveAttribute(
      'href',
      '/dashboard/maintenance?scope=all',
    );
    unmount();

    list.mockResolvedValueOnce([]);
    const second = render(await MaintenancePage(args({ scope: 'all', page: '3' })));
    expect(second.container.querySelector('[data-slot="state-panel"]')).toHaveAttribute(
      'data-state-kind',
      'empty',
    );
    expect(screen.getByRole('link', { name: 'Back to page 1' })).toHaveAttribute(
      'href',
      '/dashboard/maintenance?scope=all',
    );
  });

  it('a read_all-only member with no requests gets the empty panel without the create link', async () => {
    setCtx('manager', ['maintenance_requests:read_all']);
    list.mockResolvedValueOnce([]);
    render(await MaintenancePage(args({ scope: 'all' })));
    expect(screen.getByText('No maintenance requests')).toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'Create your first maintenance request' }),
    ).toBeNull();
  });

  it('the Photos cell sets only the figure in the mono face; an empty row keeps the plain dash like its other cells', async () => {
    setCtx('staff');
    list.mockResolvedValueOnce([
      row({ id: 'r-1', requestNumber: 1, photoCount: 3 }),
      row({ id: 'r-2', requestNumber: 2, photoCount: 0, siteName: null }),
    ]);
    render(await MaintenancePage(args()));
    const table = screen.getByRole('table');
    const headers = within(table)
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    const photosIdx = headers.indexOf('Photos');
    const siteIdx = headers.indexOf('Site');
    const bodyRows = within(table).getAllByRole('row').slice(1);
    expect(bodyRows).toHaveLength(2);
    const [withPhotos, withoutPhotos] = bodyRows as [HTMLElement, HTMLElement];
    const photoCell = within(withPhotos).getAllByRole('cell')[photosIdx] as HTMLElement;
    expect(photoCell).toHaveTextContent('3');
    expect(photoCell.querySelector('.font-mono')).toHaveTextContent('3');
    const cells = within(withoutPhotos).getAllByRole('cell');
    const emptyPhotoCell = cells[photosIdx] as HTMLElement;
    expect(emptyPhotoCell).toHaveTextContent('—');
    expect(emptyPhotoCell.querySelector('.font-mono')).toBeNull();
    expect(emptyPhotoCell).not.toHaveClass('font-mono');
    expect(cells[siteIdx]).toHaveTextContent('—');
  });

  it('the pager sits in the table card, after the table (its footer)', async () => {
    setCtx('manager');
    const rows = Array.from({ length: 26 }, (_, i) => row({ id: `r-${i}`, requestNumber: i + 1 }));
    list.mockResolvedValueOnce(rows);
    render(await MaintenancePage(args({ scope: 'all' })));
    const table = screen.getByRole('table');
    const next = screen.getByRole('link', { name: /Next/ });
    const card = table.closest('.rounded-lg') as HTMLElement;
    expect(card).toContainElement(next);
    expect(table.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
