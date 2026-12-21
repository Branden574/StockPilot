import { render, screen } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ROLE_PERMISSIONS } from '@stockpilot/core';

/**
 * Bundle shortages: past REPORT_PDF_MAX_ROWS rows the PDF button is off and
 * says why (with a period to shorten), and a cut read's own notice stays.
 */

const box = vi.hoisted(() => ({ report: null as unknown }));

vi.mock('next/navigation', () => ({
  redirect: vi.fn(),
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
vi.mock('@/server/services/context', () => ({
  withContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'owner',
    permissions: new Set(ROLE_PERMISSIONS.owner),
    mfaRequired: false,
    mfaSatisfied: true,
    mfaEnrolled: false,
  })),
}));
vi.mock('@/server/services/reports', () => ({
  ReportsService: { forCurrentUser: vi.fn(async () => ({ bundleShortages: async () => box.report })) },
}));
vi.mock('@/components/reports/pdf-download-dropdown', () => ({
  PdfDownloadDropdown: ({ disabledReason }: { disabledReason?: string | null }) => (
    <span data-testid="pdf" data-reason={disabledReason ?? ''} />
  ),
}));

import BundleShortagesPage from './page';

function report(n: number, readCut: { counted: number; total: number } | null = null) {
  return {
    rangeDays: 90,
    rows: Array.from({ length: n }, (_, i) => ({
      itemId: `i${i}`,
      itemName: `Made up item ${i}`,
      itemSku: `SKU-${i}`,
      events: 1,
      unitsShort: 1,
      lastShortAt: '2026-12-01T10:00:00.000Z',
    })),
    totalEvents: n,
    totalUnitsShort: n,
    readCut,
  };
}

async function show() {
  const el = await BundleShortagesPage({ searchParams: Promise.resolve({ days: '90' }) });
  return render(<>{el}</>);
}

beforeEach(() => {
  box.report = null;
});

describe('Bundle shortages page: the PDF row limit', () => {
  it('is off, with the sentence, past the limit', async () => {
    box.report = report(4_001);
    await show();
    expect(screen.getByTestId('pdf').getAttribute('data-reason')).toBe(
      'Too many rows for one PDF (4,001; the limit is 4,000). Choose a shorter period, or download the CSV instead.',
    );
  });

  it('is on at the limit', async () => {
    box.report = report(4_000);
    await show();
    expect(screen.getByTestId('pdf').getAttribute('data-reason')).toBe('');
  });

  it('keeps the cut notice when the read was cut and the PDF is off', async () => {
    box.report = report(4_001, { counted: 50000, total: 61200 });
    await show();
    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.getByTestId('pdf').getAttribute('data-reason')).toContain('Too many rows');
  });
});
