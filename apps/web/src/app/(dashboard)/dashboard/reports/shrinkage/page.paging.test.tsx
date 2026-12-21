import { render, screen } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The shrinkage page used to draw one table row for every event in the period
 * (4,640 events in 90 days: a 15 MB answer). Its figures are over every event;
 * the table draws one page of REPORT_ROWS_PER_PAGE, like Velocity classes and
 * Dead stock. The downloads still carry every row.
 */

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard/reports/shrinkage',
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
  PdfDownloadDropdown: ({
    baseUrl,
    disabledReason,
  }: {
    baseUrl: string;
    disabledReason?: string | null;
  }) => <span data-testid="pdf" data-base-url={baseUrl} data-reason={disabledReason ?? ''} />,
}));
const shrinkage = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/reports', () => ({
  ReportsService: { forCurrentUser: vi.fn(async () => ({ shrinkage })) },
}));

import ShrinkagePage from './page';

function events(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    movementId: `m-${i}`,
    createdAt: '2026-12-01T10:00:00Z',
    itemId: `item-${i}`,
    sku: `LW-${String(i).padStart(5, '0')}`,
    itemName: `Lab Widget number ${i}`,
    quantityChange: -2,
    unitCost: 3.5,
    costImpact: 7,
    reason: 'Damaged',
    notes: 'Found broken on the rack',
  }));
}

async function renderPage(n: number, page?: string, days = '90') {
  shrinkage.mockResolvedValue({ rows: events(n), totalUnits: n * 2, totalCost: n * 7 });
  const el = (await ShrinkagePage({
    searchParams: Promise.resolve({ days, ...(page === undefined ? {} : { page }) }),
  })) as React.ReactElement;
  return render(el);
}

beforeEach(() => vi.clearAllMocks());

describe('the shrinkage page draws one page of events', () => {
  it('3,000 events: 100 table rows, the figures over all 3,000, a pager, and a small page', async () => {
    const { container } = await renderPage(3_000);
    // One header row and 100 body rows.
    expect(screen.getAllByRole('row')).toHaveLength(101);
    // The figures are over every event.
    expect(screen.getByText('Adjustments').parentElement).toHaveTextContent('3,000');
    expect(screen.getByText('Units lost').parentElement).toHaveTextContent('6,000');
    expect(container.textContent).toContain('Showing 1–100 of 3,000');
    // The whole page is a small fraction of what 3,000 rows weigh (about 1.5 KB a row).
    expect(container.innerHTML.length).toBeLessThan(250_000);
  });

  it('page 2 shows rows 101 to 200 and the pager keeps ?days', async () => {
    await renderPage(3_000, '2');
    expect(screen.getByText('LW-00100')).toBeInTheDocument();
    expect(screen.queryByText('LW-00099')).not.toBeInTheDocument();
    expect(screen.getByText('LW-00199')).toBeInTheDocument();
    expect(screen.queryByText('LW-00200')).not.toBeInTheDocument();
    const next = screen.getAllByRole('link').find((a) => /page=3/.test(a.getAttribute('href') ?? ''));
    expect(next?.getAttribute('href')).toContain('days=90');
  });

  it('a short list has no pager and every row', async () => {
    await renderPage(60);
    expect(screen.getAllByRole('row')).toHaveLength(61);
    expect(screen.queryByText(/Showing/)).not.toBeInTheDocument();
  });

  it('the PDF button is off, with the sentence, past the PDF row limit; on at the limit', async () => {
    await renderPage(4_001);
    expect(screen.getByTestId('pdf').getAttribute('data-reason')).toBe(
      'Too many rows for one PDF (4,001; the limit is 4,000). Choose a shorter period, or download the CSV instead.',
    );
  });

  it('the PDF button stays on at the limit', async () => {
    await renderPage(4_000);
    expect(screen.getByTestId('pdf').getAttribute('data-reason')).toBe('');
  });
});
