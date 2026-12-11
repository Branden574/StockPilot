import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The Reports hub lists Book Order Totals only where both modules it reads
// (Orders and Books) are on; its page checks both again.

// Re-pinned by fix/n152-inpage-failed-reads (2026-12-11; was: modules = { on } only): the mock gains a failed flag so the hub's in-page failed panel (N152) can be tested.
// Re-pinned by fix/n156-in-page-read-modules (2026-12-11; was: the failed panel test set modules.failed, an unreadable module state): that state is the "We couldn't check your access" card again (readInPage throws ModulesUnavailableError), so a rejects flag now makes the read itself fail, and the unreadable state has its own test.
const modules = vi.hoisted(() => ({
  on: new Set<string>(['orders', 'books']),
  failed: false,
  rejects: false,
}));

vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'manager',
    permissions: undefined,
  })),
}));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  // The tiles are IntentLinks, which warm a route through the router.
  usePathname: () => '/dashboard/reports',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
}));
// next/link as a recorder: the prefetch each link was given is asserted below.
const linkProps = vi.hoisted(() => [] as Array<{ href: string; prefetch: unknown }>);
vi.mock('next/link', () => ({
  default: ({
    href,
    prefetch,
    children,
    ...rest
  }: { href: string; prefetch?: unknown; children: React.ReactNode } & Record<string, unknown>) => {
    linkProps.push({ href, prefetch });
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    );
  },
}));
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async (id: string) => {
    if (modules.rejects) throw new Error('modules read failed');
    return {
      enabled: modules.on.has(id),
      canManage: false,
      checkFailed: modules.failed || undefined,
    };
  }),
}));
vi.mock('@/components/onboarding/page-tour', () => ({ PageTour: () => null }));
vi.mock('@/components/reports/pdf-download-dropdown', () => ({ PdfDownloadDropdown: () => null }));

import { ModulesUnavailableError } from '@/lib/modules/module-state';
import ReportsPage from './page';

beforeEach(() => {
  vi.clearAllMocks();
  modules.on = new Set(['orders', 'books']);
  modules.failed = false;
  modules.rejects = false;
  linkProps.length = 0;
});

describe('Reports hub: Book Order Totals card', () => {
  it('is listed with its description where Orders and Books are both on', async () => {
    render(await ReportsPage());
    const card = screen.getByRole('link', { name: /Book Order Totals/ });
    expect(card).toHaveAttribute('href', '/dashboard/reports/book-order-totals');
    expect(card).toHaveTextContent(
      'Book covers, quantities requested, and the orders behind each total.',
    );
  });

  it.each([[['orders']], [['books']], [[]]])('is not listed with only %j on', async (on) => {
    modules.on = new Set(on);
    render(await ReportsPage());
    expect(screen.queryByRole('link', { name: /Book Order Totals/ })).toBeNull();
  });

  it('no longer claims every report exports to CSV', async () => {
    render(await ReportsPage());
    expect(screen.queryByText(/exportable to CSV/)).toBeNull();
  });
});

describe('Reports hub: every card follows the modules its report reads', () => {
  const ALL = ['orders', 'books', 'bundles', 'purchase_orders', 'lot_serial'];

  it('lists every report where every module is on', async () => {
    modules.on = new Set(ALL);
    render(await ReportsPage());
    for (const name of [
      /Bundle activity/,
      /Bundle shortages/,
      /Supplier scorecard/,
      /Item cost history/,
      /Aging & expiry/,
      /Recall \/ lot trace/,
      /Inventory valuation/,
    ]) {
      expect(screen.getByRole('link', { name })).toBeInTheDocument();
    }
  });

  it('hides the two bundle reports when Bundles is off (their pages and data paths refuse too)', async () => {
    modules.on = new Set(ALL.filter((m) => m !== 'bundles'));
    render(await ReportsPage());
    expect(screen.queryByRole('link', { name: /Bundle activity/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Bundle shortages/ })).toBeNull();
    expect(screen.getByRole('link', { name: /Supplier scorecard/ })).toBeInTheDocument();
  });

  it('hides the supplier scorecard and item cost history when Purchase orders is off', async () => {
    modules.on = new Set(ALL.filter((m) => m !== 'purchase_orders'));
    render(await ReportsPage());
    expect(screen.queryByRole('link', { name: /Supplier scorecard/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /Item cost history/ })).toBeNull();
    expect(screen.getByRole('link', { name: /Bundle activity/ })).toBeInTheDocument();
  });

  it('keeps the core reports whatever is off', async () => {
    modules.on = new Set();
    render(await ReportsPage());
    for (const name of [
      /Inventory valuation/,
      /Stock movement summary/,
      /Reorder forecast/,
      /Shrinkage/,
      /Velocity classes/,
      /Dead stock/,
    ]) {
      expect(screen.getByRole('link', { name })).toBeInTheDocument();
    }
  });
});

describe('Reports hub: the redesigned page', () => {
  const ALL = ['orders', 'books', 'bundles', 'purchase_orders', 'lot_serial'];

  it('keeps the heading and the count line', async () => {
    modules.on = new Set(ALL);
    render(await ReportsPage());
    expect(screen.getByRole('heading', { level: 1, name: 'Reports' })).toBeInTheDocument();
    expect(screen.getByText('13 pre-baked reports.')).toBeInTheDocument();
  });

  // A page of tiles that prefetch on sight was 26 requests for 13 tiles in
  // production (components/ui/intent-link.tsx). Every tile is an IntentLink:
  // no viewport prefetch, warmed when someone reaches for it.
  it('renders every tile as a link that never prefetches on its own', async () => {
    modules.on = new Set(ALL);
    render(await ReportsPage());
    const tiles = linkProps.filter((l) => l.href.startsWith('/dashboard/reports/'));
    expect(tiles).toHaveLength(13);
    for (const tile of tiles) expect(tile.prefetch).toBe(false);
  });

  // The arrow is hidden at rest and shows on hover and while its tile has
  // keyboard focus: the descendant selector `.group:focus-visible &`, whose
  // group is the tile.
  it("shows each tile's arrow on hover and while the tile has keyboard focus", async () => {
    modules.on = new Set(ALL);
    render(await ReportsPage());
    const tile = screen
      .getAllByRole('link')
      .find((a) => a.getAttribute('href') === '/dashboard/reports/inventory-valuation')!;
    const arrow = tile.querySelector('svg.opacity-0')!;
    expect(arrow).toHaveClass(
      'opacity-0',
      'group-hover:opacity-100',
      '[.group:focus-visible_&]:opacity-100',
    );
    expect(arrow.closest('.group')).toBe(tile);
  });

  it('keeps each report on its own route, in the order the hub has always listed them', async () => {
    modules.on = new Set(ALL);
    render(await ReportsPage());
    const hrefs = screen
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'))
      .filter((h): h is string => h != null && h.startsWith('/dashboard/reports/'));
    expect(hrefs).toEqual([
      '/dashboard/reports/inventory-valuation',
      '/dashboard/reports/stock-movements',
      '/dashboard/reports/reorder-forecast',
      '/dashboard/reports/shrinkage',
      '/dashboard/reports/supplier-scorecard',
      '/dashboard/reports/velocity-class',
      '/dashboard/reports/dead-stock',
      '/dashboard/reports/bundle-activity',
      '/dashboard/reports/bundle-shortages',
      '/dashboard/reports/item-cost-history',
      '/dashboard/reports/book-order-totals',
      '/dashboard/reports/lot-expiry',
      '/dashboard/reports/lot-trace',
    ]);
  });
});

describe('Reports hub: a failed read (N152)', () => {
  it('shows the failed panel under the page title, with Try again, not the crash card', async () => {
    modules.rejects = true;
    const { container } = render(await ReportsPage());
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Reports');
    expect(container.querySelector('[data-state-kind="failed"]')).not.toBeNull();
    expect(screen.getByText("We couldn't load reports")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    // No tile is drawn as if its module were off.
    expect(screen.queryAllByRole('link', { name: /Inventory valuation/ })).toHaveLength(0);
  });

  it('a module state that could not be read is the access card, not a failed read', async () => {
    modules.failed = true;
    await expect(ReportsPage()).rejects.toBeInstanceOf(ModulesUnavailableError);
  });

  it('a hub that read fine shows no failed panel', async () => {
    const { container } = render(await ReportsPage());
    expect(container.querySelector('[data-state-kind="failed"]')).toBeNull();
  });
});
