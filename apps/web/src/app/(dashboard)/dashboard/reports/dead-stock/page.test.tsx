import { render, screen, within } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Dead stock draws one page of rows at a time (100), with the shared pager
 * under the table. The two figures above the table are over every row, and
 * the days picker starts again at page 1.
 */

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard/reports/dead-stock',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next/link', () => ({
  default: ({
    href,
    prefetch: _prefetch,
    scroll: _scroll,
    children,
    ...rest
  }: { href: string; prefetch?: unknown; scroll?: unknown; children: React.ReactNode } & Record<
    string,
    unknown
  >) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/reports/report-page-gate', () => ({ reportPageGate: vi.fn(async () => null) }));
vi.mock('@/server/services/context', () => ({
  withContext: vi.fn(async () => ({ role: 'manager' })),
}));
vi.mock('@/components/reports/pdf-download-dropdown', () => ({
  PdfDownloadDropdown: () => <span data-testid="pdf" />,
}));
const deadStock = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/reports', () => ({
  ReportsService: { forCurrentUser: vi.fn(async () => ({ deadStock })) },
}));

import DeadStockPage from './page';

/** Runs the page's async server components down to plain elements. */
async function resolve(node: unknown): Promise<unknown> {
  if (Array.isArray(node)) return Promise.all(node.map(resolve));
  if (!React.isValidElement(node)) return node;
  const el = node as React.ReactElement<{ children?: unknown }>;
  if (typeof el.type === 'function' && el.type.constructor.name === 'AsyncFunction') {
    return resolve(await (el.type as (p: unknown) => Promise<unknown>)(el.props));
  }
  const children = el.props.children;
  if (children === undefined) return el;
  return React.cloneElement(
    el,
    undefined,
    ...([] as React.ReactNode[]).concat((await resolve(children)) as React.ReactNode),
  );
}

async function renderPage(params: { days?: string; page?: string } = {}) {
  const el = await DeadStockPage({ searchParams: Promise.resolve(params) });
  render((await resolve(el)) as React.ReactElement);
}

function rows(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    itemId: `item-${i + 1}`,
    sku: `SKU-${i + 1}`,
    name: `Sample item ${i + 1}`,
    warehouseName: 'North',
    categoryName: null,
    quantityOnHand: 5,
    unitCost: 2,
    carryingValue: 10,
    ageDays: 120,
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  deadStock.mockResolvedValue({ itemCount: 250, totalCarryingValue: 2500, rows: rows(250) });
});

describe('Dead stock: one page of rows', () => {
  it('draws the first 100 rows and the pager range', async () => {
    await renderPage();
    expect(screen.getAllByRole('row')).toHaveLength(101); // header + 100
    expect(screen.getByText('Sample item 100')).toBeInTheDocument();
    expect(screen.queryByText('Sample item 101')).not.toBeInTheDocument();
    const pager = document.querySelector('[data-glass="pager"]') as HTMLElement;
    expect(pager.textContent).toContain('Showing 1–100 of 250');
    expect(within(pager).getByText(/Page 1 of 3/)).toBeInTheDocument();
  });

  it('draws the later page asked for in the URL, with a short last page', async () => {
    await renderPage({ page: '3' });
    expect(screen.getAllByRole('row')).toHaveLength(51);
    expect(screen.getByText('Sample item 250')).toBeInTheDocument();
    expect(screen.queryByText('Sample item 200')).not.toBeInTheDocument();
  });

  it('keeps the figures over every row, not just the page', async () => {
    await renderPage();
    expect(screen.getByText('Stagnant items').parentElement?.textContent).toContain('250');
    expect(screen.getByText('$2,500.00')).toBeInTheDocument();
  });

  it('keeps the days in the pager links and drops the page from the picker links', async () => {
    await renderPage({ days: '180' });
    const next = screen.getByRole('link', { name: /Next/ });
    expect(next.getAttribute('href')).toBe('/dashboard/reports/dead-stock?days=180&page=2');
    const range = screen.getByRole('navigation', { name: 'Date range' });
    for (const a of within(range).getAllByRole('link')) {
      expect(a.getAttribute('href')).not.toContain('page=');
    }
  });

  it('shows no pager and the empty sentence with no rows', async () => {
    deadStock.mockResolvedValue({ itemCount: 0, totalCarryingValue: 0, rows: [] });
    await renderPage();
    expect(screen.getByText(/No dead stock/)).toBeInTheDocument();
    expect(document.querySelector('[data-glass="pager"]')).toBeNull();
  });

  it('shows no pager for a single page', async () => {
    deadStock.mockResolvedValue({ itemCount: 40, totalCarryingValue: 400, rows: rows(40) });
    await renderPage();
    expect(screen.getAllByRole('row')).toHaveLength(41);
    expect(document.querySelector('[data-glass="pager"]')).toBeNull();
  });
});
