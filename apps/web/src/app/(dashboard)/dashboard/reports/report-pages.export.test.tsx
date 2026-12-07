import { render, screen } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ROLE_PERMISSIONS, type Permission, type Role } from '@stockpilot/core';

/**
 * The export controls on the report pages follow the permission the export
 * routes ask for (reports:export), from the member's effective set, so an
 * override counts either way. Before, every reader of a report was offered
 * CSV, Excel and PDF, and the download then answered 403.
 *
 * The same rule for the one write on these pages: the Reorder forecast's
 * Draft POs button follows what its action asks for (the Purchase orders
 * module, purchase_orders:manage and purchase_orders:read).
 *
 * Everything else on each page stays for every reader.
 */

const box = vi.hoisted(() => ({
  ctx: null as unknown,
  modulesOff: new Set<string>(),
}));

vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`redirect:${url}`);
  }),
  usePathname: () => '/dashboard/reports',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    prefetch: _prefetch,
    scroll: _scroll,
    replace: _replace,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
    href: string;
    prefetch?: unknown;
    scroll?: unknown;
    replace?: unknown;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/reports/report-page-gate', () => ({ reportPageGate: vi.fn(async () => null) }));
vi.mock('@/server/services/context', () => ({ withContext: vi.fn(async () => box.ctx) }));
vi.mock('@/lib/auth/session', () => ({ requireOrgContext: vi.fn(async () => box.ctx) }));
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async (id: string) => ({
    enabled: !box.modulesOff.has(id),
    canManage: false,
  })),
}));
const ITEM = { id: 'item-1', sku: 'PPR-LTR-01', name: 'Copy Paper 8.5 x 11, Ream' };
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(async () => {
    const chain = {
      from: () => chain,
      select: () => chain,
      eq: () => chain,
      is: () => chain,
      order: () => chain,
      limit: async () => ({ data: [ITEM], error: null }),
    };
    return chain;
  }),
}));
vi.mock('@/server/services/reports', () => ({
  ReportsService: {
    forCurrentUser: vi.fn(async () => ({
      deadStock: async () => ({ itemCount: 0, totalCarryingValue: 0, rows: [] }),
      inventoryValuation: async () => ({
        totalValue: 0,
        itemCount: 0,
        totalUnits: 0,
        byWarehouse: [],
        byCategory: [],
        rows: [],
      }),
      shrinkage: async () => ({ totalUnits: 0, totalCost: 0, rows: [] }),
      movementSummary: async () => ({ totalMovements: 0, byType: [], topMovers: [] }),
      supplierScorecard: async () => ({ totalPos: 0, totalSpend: 0, rows: [] }),
      velocityClass: async () => ({
        totalValueOut: 0,
        summary: { A: 0, B: 0, C: 0, D: 0 },
        rows: [],
      }),
      bundleActivity: async () => ({ totalRuns: 0, totalKits: 0, totalValueOut: 0, rows: [] }),
      bundleShortages: async () => ({ totalEvents: 0, totalUnitsShort: 0, rows: [] }),
      itemCostHistoryReport: async () => ({
        lastUnitCost: null,
        avgUnitCost: null,
        pointCount: 0,
        series: [],
      }),
      reorderForecast: async () => ({
        totalItems: 4,
        totalDeficit: 9,
        totalEstimatedCost: 12,
        rows: [],
      }),
    })),
  },
}));
vi.mock('@/server/services/charters', () => ({
  ChartersService: { forCurrentUser: vi.fn(async () => ({ list: async () => [] })) },
}));
vi.mock('@/components/reports/pdf-download-dropdown', () => ({
  PdfDownloadDropdown: ({ baseUrl }: { baseUrl: string }) => (
    <span data-testid="pdf" data-base-url={baseUrl} />
  ),
}));
vi.mock('@/components/reports/draft-pos-from-reorder-button', () => ({
  DraftPosFromReorderButton: ({ itemCount }: { itemCount: number }) => (
    <span data-testid="draft-pos" data-item-count={itemCount} />
  ),
}));
vi.mock('@/components/reports/item-cost-history-search', () => ({
  ItemCostHistorySearch: () => <div data-testid="picker" />,
}));
vi.mock('@/components/dashboard/charts/cost-trend-island', () => ({
  CostTrendIsland: () => null,
}));
vi.mock('@/components/onboarding/page-tour', () => ({ PageTour: () => null }));

import BundleActivityPage from './bundle-activity/page';
import BundleShortagesPage from './bundle-shortages/page';
import DeadStockPage from './dead-stock/page';
import InventoryValuationPage from './inventory-valuation/page';
import ItemCostHistoryPage from './item-cost-history/page';
import ReportsPage from './page';
import ReorderForecastPage from './reorder-forecast/page';
import ShrinkagePage from './shrinkage/page';
import StockMovementsReportPage from './stock-movements/page';
import SupplierScorecardPage from './supplier-scorecard/page';
import VelocityClassPage from './velocity-class/page';

/** Render a server tree: await every async component in it, then hand the rest to React. */
async function resolveServer(node: React.ReactNode): Promise<React.ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map(resolveServer));
  if (!React.isValidElement(node)) return node;
  const el = node as React.ReactElement<Record<string, unknown>>;
  if (typeof el.type === 'function' && el.type.constructor.name === 'AsyncFunction') {
    return resolveServer(await (el.type as (p: unknown) => Promise<React.ReactNode>)(el.props));
  }
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(el.props)) {
    props[key] =
      React.isValidElement(value) || Array.isArray(value)
        ? await resolveServer(value as React.ReactNode)
        : value;
  }
  return React.cloneElement(el, props);
}

type PageFn = (props: { searchParams: Promise<Record<string, string>> }) => Promise<unknown>;

/** Each page, the title it keeps for every reader, and the downloads it offers an exporter. */
const PAGES: Array<{
  slug: string;
  page: PageFn;
  params: Record<string, string>;
  title: string;
  links: string[];
  pdf: string;
}> = [
  {
    slug: 'dead-stock',
    page: DeadStockPage as PageFn,
    params: { days: '90' },
    title: 'Dead stock',
    links: ['/api/reports/dead-stock/csv?days=90'],
    pdf: '/api/reports/dead-stock/pdf?days=90',
  },
  {
    slug: 'inventory-valuation',
    page: InventoryValuationPage as PageFn,
    params: {},
    title: 'Inventory valuation',
    links: ['/api/reports/inventory-valuation/csv'],
    pdf: '/api/reports/inventory-valuation/pdf',
  },
  {
    slug: 'shrinkage',
    page: ShrinkagePage as PageFn,
    params: { days: '30' },
    title: 'Shrinkage & adjustments',
    links: ['/api/reports/shrinkage/csv?days=30'],
    pdf: '/api/reports/shrinkage/pdf?days=30',
  },
  {
    slug: 'stock-movements',
    page: StockMovementsReportPage as PageFn,
    params: { days: '30' },
    title: 'Stock movement summary',
    links: ['/api/reports/stock-movements/csv?days=30'],
    pdf: '/api/reports/stock-movements/pdf?days=30',
  },
  {
    slug: 'supplier-scorecard',
    page: SupplierScorecardPage as PageFn,
    params: { days: '90' },
    title: 'Supplier scorecard',
    links: ['/api/reports/supplier-scorecard/csv?days=90'],
    pdf: '/api/reports/supplier-scorecard/pdf?days=90',
  },
  {
    slug: 'velocity-class',
    page: VelocityClassPage as PageFn,
    params: { days: '90' },
    title: 'Velocity classes (ABC)',
    links: ['/api/reports/velocity-class/csv?days=90'],
    pdf: '/api/reports/velocity-class/pdf?days=90',
  },
  {
    slug: 'bundle-activity',
    page: BundleActivityPage as PageFn,
    params: { days: '90' },
    title: 'Bundle activity',
    links: ['/api/reports/bundle-activity/csv?days=90'],
    pdf: '/api/reports/bundle-activity/pdf?days=90',
  },
  {
    slug: 'bundle-shortages',
    page: BundleShortagesPage as PageFn,
    params: { days: '90' },
    title: 'Bundle shortages',
    links: ['/api/reports/bundle-shortages/csv?days=90'],
    pdf: '/api/reports/bundle-shortages/pdf?days=90',
  },
  {
    slug: 'item-cost-history',
    page: ItemCostHistoryPage as PageFn,
    params: { itemId: 'item-1' },
    title: 'Item cost history',
    links: [
      '/api/reports/item-cost-history/csv?itemId=item-1',
      '/api/reports/item-cost-history/xlsx?itemId=item-1',
    ],
    pdf: '/api/reports/item-cost-history/pdf?itemId=item-1',
  },
  {
    slug: 'reorder-forecast',
    page: ReorderForecastPage as PageFn,
    params: {},
    title: 'Reorder forecast',
    links: ['/api/reports/reorder-forecast/csv'],
    pdf: '/api/reports/reorder-forecast/pdf',
  },
];

/** A member as the request context carries them: the role and the effective set. */
function member(role: Role, change: { grant?: Permission[]; deny?: Permission[] } = {}) {
  const permissions = new Set<Permission>(ROLE_PERMISSIONS[role]);
  for (const p of change.grant ?? []) permissions.add(p);
  for (const p of change.deny ?? []) permissions.delete(p);
  return {
    organizationId: 'org-1',
    userId: 'u-1',
    role,
    permissions,
    mfaRequired: false,
    mfaSatisfied: true,
    mfaEnrolled: false,
  };
}

/** Members whose export the routes answer, and members they refuse. */
const MAY_EXPORT: Array<[string, ReturnType<typeof member>]> = [
  ['owner', member('owner')],
  ['admin', member('admin')],
  ['manager', member('manager')],
  ['staff granted reports:export', member('staff', { grant: ['reports:export'] })],
];
const MAY_NOT_EXPORT: Array<[string, ReturnType<typeof member>]> = [
  ['staff', member('staff')],
  ['viewer granted reports:read', member('viewer', { grant: ['reports:read'] })],
  ['manager denied reports:export', member('manager', { deny: ['reports:export'] })],
];

async function renderPage(page: PageFn, params: Record<string, string>) {
  const el = (await page({ searchParams: Promise.resolve(params) })) as React.ReactNode;
  return render(<>{await resolveServer(el)}</>);
}

function downloads(container: HTMLElement) {
  return {
    links: Array.from(container.querySelectorAll('a[href^="/api/reports/"]')).map((a) =>
      a.getAttribute('href'),
    ),
    pdf: screen.queryAllByTestId('pdf').map((el) => el.getAttribute('data-base-url')),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  box.ctx = member('owner');
  box.modulesOff = new Set();
});

describe('report pages: the downloads follow reports:export', () => {
  for (const p of PAGES) {
    describe(p.slug, () => {
      it.each(MAY_EXPORT)('%s is offered every download', async (_name, who) => {
        box.ctx = who;
        const { container } = await renderPage(p.page, p.params);
        expect(downloads(container)).toEqual({ links: p.links, pdf: [p.pdf] });
        expect(screen.getByRole('heading', { level: 1, name: p.title })).toBeInTheDocument();
      });

      it.each(MAY_NOT_EXPORT)(
        '%s is offered none, and still reads the report',
        async (_name, who) => {
          box.ctx = who;
          const { container } = await renderPage(p.page, p.params);
          expect(downloads(container)).toEqual({ links: [], pdf: [] });
          expect(screen.queryByText('CSV')).toBeNull();
          expect(screen.queryByText('Excel')).toBeNull();
          expect(screen.getByRole('heading', { level: 1, name: p.title })).toBeInTheDocument();
          expect(screen.getByRole('link', { name: '← Back to reports' })).toHaveAttribute(
            'href',
            '/dashboard/reports',
          );
        },
      );
    });
  }

  it('a reader who may not export keeps the range picker beside the title', async () => {
    box.ctx = member('staff');
    await renderPage(StockMovementsReportPage as PageFn, { days: '30' });
    expect(screen.getByRole('navigation', { name: 'Date range' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '30d' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('Reports hub: the inventory snapshot PDF follows reports:export', () => {
  it.each(MAY_EXPORT)('%s is offered it', async (_name, who) => {
    box.ctx = who;
    render((await ReportsPage()) as React.ReactElement);
    expect(screen.getByTestId('pdf')).toHaveAttribute(
      'data-base-url',
      '/api/reports/inventory-snapshot/pdf',
    );
  });

  it.each(MAY_NOT_EXPORT)('%s is not, and still sees the report list', async (_name, who) => {
    box.ctx = who;
    render((await ReportsPage()) as React.ReactElement);
    expect(screen.queryByTestId('pdf')).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Reports' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Inventory valuation/ }).length).toBeGreaterThan(0);
  });
});

describe('Reorder forecast: Draft POs follows what its action asks for', () => {
  const page = ReorderForecastPage as PageFn;

  it.each([
    ['owner', member('owner')],
    ['admin', member('admin')],
    ['manager', member('manager')],
    [
      'staff granted purchase_orders:manage',
      member('staff', { grant: ['purchase_orders:manage'] }),
    ],
    // The two rules are separate: no export, still a buyer.
    ['manager denied reports:export', member('manager', { deny: ['reports:export'] })],
  ])('%s is offered it, with the count of items below par', async (_name, who) => {
    box.ctx = who;
    await renderPage(page, {});
    expect(screen.getByTestId('draft-pos')).toHaveAttribute('data-item-count', '4');
  });

  it.each([
    ['staff', member('staff')],
    ['viewer granted reports:read', member('viewer', { grant: ['reports:read'] })],
    [
      'manager denied purchase_orders:manage',
      member('manager', { deny: ['purchase_orders:manage'] }),
    ],
    ['manager denied purchase_orders:read', member('manager', { deny: ['purchase_orders:read'] })],
  ])('%s is not, and still reads the forecast', async (_name, who) => {
    box.ctx = who;
    await renderPage(page, {});
    expect(screen.queryByTestId('draft-pos')).toBeNull();
    expect(screen.getByText('Items to reorder')).toBeInTheDocument();
  });

  it('nobody is offered it while Purchase orders is turned off', async () => {
    box.modulesOff = new Set(['purchase_orders']);
    await renderPage(page, {});
    expect(screen.queryByTestId('draft-pos')).toBeNull();
    expect(screen.getByText('Items to reorder')).toBeInTheDocument();
  });
});
