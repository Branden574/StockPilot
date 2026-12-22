import { render, screen } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Velocity classes lists every item, so its PDF is limited by item count
 * (REPORT_PDF_MAX_ROWS): past it the PDF button is off and says why, with no
 * period to shorten. The CSV button is untouched.
 */

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard/reports/velocity-class',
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
  PdfDownloadDropdown: ({ disabledReason }: { disabledReason?: string | null }) => (
    <span data-testid="pdf" data-reason={disabledReason ?? ''} />
  ),
}));
const velocityClass = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/reports', () => ({
  ReportsService: { forCurrentUser: vi.fn(async () => ({ velocityClass })) },
}));

import VelocityClassPage from './page';

async function renderPage(n: number) {
  velocityClass.mockResolvedValue({
    rangeDays: 90,
    totalValueOut: 1,
    summary: { A: n, B: 0, C: 0, D: 0 },
    rows: Array.from({ length: n }, (_, i) => ({
      itemId: `item-${i}`,
      sku: `SKU-${i}`,
      name: `Made up item ${i}`,
      warehouseName: 'North',
      categoryName: null,
      quantityOnHand: 1,
      unitCost: 1,
      unitsOut: 1,
      valueOut: 1,
      lastOutAt: null,
      velocityClass: 'A',
    })),
  });
  render(
    (await VelocityClassPage({
      searchParams: Promise.resolve({ days: '90' }),
    })) as React.ReactElement,
  );
}

beforeEach(() => vi.clearAllMocks());

describe('Velocity classes: the PDF row limit', () => {
  it('is off, with the sentence, past the limit', async () => {
    await renderPage(4_001);
    expect(screen.getByTestId('pdf').getAttribute('data-reason')).toBe(
      'Too many rows for one PDF (4,001; the limit is 4,000). Download the CSV instead.',
    );
  });

  it('is on at the limit', async () => {
    await renderPage(4_000);
    expect(screen.getByTestId('pdf').getAttribute('data-reason')).toBe('');
  });
});
