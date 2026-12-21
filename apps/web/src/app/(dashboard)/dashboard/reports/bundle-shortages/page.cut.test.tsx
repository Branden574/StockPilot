import { render, screen } from '@testing-library/react';
import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ROLE_PERMISSIONS } from '@stockpilot/core';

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
  PdfDownloadDropdown: () => <span />,
}));

import BundleShortagesPage from './page';

const ROW = {
  itemId: 'i1',
  itemName: 'Pencil',
  itemSku: 'PEN-1',
  events: 4,
  unitsShort: 9,
  lastShortAt: '2026-12-01T10:00:00.000Z',
};

async function show() {
  const el = await BundleShortagesPage({ searchParams: Promise.resolve({ days: '365' }) });
  return render(<>{el}</>);
}

beforeEach(() => {
  box.report = null;
});

describe('Bundle shortages page: a read that was cut says so', () => {
  it('shows no notice when every event was counted', async () => {
    box.report = { rangeDays: 365, rows: [ROW], totalEvents: 4, totalUnitsShort: 9, readCut: null };
    await show();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/are counted/)).toBeNull();
  });

  it('says how many of how many beside the totals when it was cut', async () => {
    box.report = {
      rangeDays: 365,
      rows: [ROW],
      totalEvents: 50000,
      totalUnitsShort: 9,
      readCut: { counted: 50000, total: 61200 },
    };
    await show();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Only the most recent 50,000 of 61,200 shortage events in this period are counted, so the events and units short are lower than the real figures. Choose a shorter period to count every event.',
    );
  });

  it('says there are more when the total is unknown', async () => {
    box.report = {
      rangeDays: 365,
      rows: [ROW],
      totalEvents: 50000,
      totalUnitsShort: 9,
      readCut: { counted: 50000, total: null },
    };
    await show();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Only the most recent 50,000 shortage events in this period are counted, and there are more, so the events and units short are lower than the real figures. Choose a shorter period to count every event.',
    );
  });
});
