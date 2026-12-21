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
  ReportsService: { forCurrentUser: vi.fn(async () => ({ supplierScorecard: async () => box.report })) },
}));
vi.mock('@/components/reports/pdf-download-dropdown', () => ({
  PdfDownloadDropdown: () => <span />,
}));

import SupplierScorecardPage from './page';

const ROW = {
  supplierId: 's1',
  supplierName: 'Acme',
  totalPos: 4,
  receivedPos: 2,
  openPos: 2,
  totalSpend: 100,
  openValue: 40,
  onTimeRate: 0.5,
  avgLeadDays: 3,
  fillRate: 0.9,
  lastReceivedAt: '2026-12-01T10:00:00.000Z',
};

type Node = { type?: unknown; props?: { children?: unknown } };

/** The report body is an async component under Suspense: find it and run it. */
function findBody(node: unknown): Node | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const f = findBody(n);
      if (f) return f;
    }
    return null;
  }
  const el = node as Node;
  if (typeof el.type === 'function' && el.type.name === 'SupplierScorecardBody') return el;
  return findBody(el.props?.children);
}

async function show() {
  const page = (await SupplierScorecardPage({ searchParams: Promise.resolve({ days: '365' }) })) as Node;
  const shell = (await (page.type as (p: unknown) => Promise<unknown>)(page.props)) as Node;
  const body = findBody(shell)!;
  const rendered = await (body.type as (p: unknown) => Promise<React.ReactNode>)(body.props);
  return render(<>{rendered}</>);
}

beforeEach(() => {
  box.report = null;
});

describe('Supplier scorecard page: a read that was cut says so', () => {
  const base = { rangeDays: 365, rows: [ROW], totalPos: 4, totalSpend: 100, totalOpenValue: 40 };

  it('shows no notice when every purchase order was counted', async () => {
    box.report = { ...base, readCut: null };
    await show();
    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says how many of how many beside the totals when it was cut', async () => {
    box.report = { ...base, readCut: { counted: 50000, total: 61200 } };
    await show();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Only the most recent 50,000 of 61,200 purchase orders in this period are counted, so the purchase orders, spend and rates leave out the older ones. Choose a shorter period to count every purchase order.',
    );
  });

  it('says there are more when the total is unknown', async () => {
    box.report = { ...base, readCut: { counted: 50000, total: null } };
    await show();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Only the most recent 50,000 purchase orders in this period are counted, and there are more, so the purchase orders, spend and rates leave out the older ones. Choose a shorter period to count every purchase order.',
    );
  });
});
