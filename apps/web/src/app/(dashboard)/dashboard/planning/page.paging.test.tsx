// @vitest-environment happy-dom
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { makeSupabaseStub } from '@/test/supabase-mock';

/**
 * The Planning page used to draw one table row for every ranked item (up to
 * 5,000: a 17.6 MB answer at 4,000 items). The below-par count and the draft
 * button read every item; the table draws one page of REPORT_ROWS_PER_PAGE.
 */

const { getReorderSuggestions, openPoItems } = vi.hoisted(() => ({
  getReorderSuggestions: vi.fn(),
  openPoItems: new Set<string>(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/link', async () => {
  const React = await import('react');
  return {
    default: ({ href, children }: { href: string; children: React.ReactNode }) =>
      React.createElement('a', { href }, children),
  };
});
vi.mock('@/lib/modules/module-gate', () => ({
  checkModuleAccess: vi.fn(async () => ({ enabled: true, canManage: false })),
}));
vi.mock('@/lib/auth/session', () => ({
  requireOrgContext: vi.fn(async () => ({
    organizationId: 'org-1',
    userId: 'u-1',
    role: 'manager',
  })),
}));
vi.mock('@/lib/supabase/server', () => ({
  createClient: vi.fn(
    async () => makeSupabaseStub({ 'organizations.select': { data: null, error: null } }).client,
  ),
}));
vi.mock('@/lib/error-reporter', () => ({ reportError: vi.fn(async () => {}) }));
vi.mock('@/server/services/auto-reorder', () => ({
  readAutoReorderSettings: vi.fn(async () => ({ settings: {}, readError: null })),
}));
vi.mock('@/server/actions/purchase-orders', () => ({
  createDraftPosFromReorderForecastAction: vi.fn(),
}));
vi.mock('@/components/settings/auto-reorder-panel', () => ({ AutoReorderPanel: () => null }));
vi.mock('@/components/settings/planning-params-panel', () => ({ PlanningParamsPanel: () => null }));
vi.mock('@/server/services/planning', () => ({
  PLANNING_MAX_ITEMS: 5_000,
  PlanningService: {
    forCurrentUser: vi.fn(async () => ({
      getReorderSuggestions,
      readParamsWithStatus: vi.fn(async () => ({
        params: { leadTimeDays: 14, safetyMultiplier: 1.5, velocityWindowDays: 90 },
        readError: null,
      })),
      itemIdsOnOpenPurchaseOrders: vi.fn(async () => openPoItems),
    })),
  },
}));

import PlanningPage from './page';

function ranked(n: number, belowParEvery = 0) {
  return Array.from({ length: n }, (_, i) => {
    const below = belowParEvery > 0 && i % belowParEvery === 0;
    return {
      itemId: `item-${i}`,
      sku: `LW-${String(i).padStart(5, '0')}`,
      name: `Lab Widget number ${i}`,
      quantityOnHand: below ? 1 : 10,
      currentReorderPoint: 2,
      suggestedReorderPoint: 4,
      suggestedReorderQty: 6,
      unitsPerDay: 0.35,
      daysOfStockRemaining: 12,
      supplierId: 's-1',
      supplierName: 'Brightwater Supply',
      unitCost: 1,
    };
  });
}

async function renderPage(n: number, page?: string, belowParEvery = 0) {
  getReorderSuggestions.mockResolvedValue({
    suggestions: ranked(n, belowParEvery),
    truncated: false,
  });
  return render(
    await PlanningPage({ searchParams: Promise.resolve(page === undefined ? {} : { page }) }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  openPoItems.clear();
});

describe('the planning page draws one page of suggestions', () => {
  it('4,000 ranked items: 100 table rows, a pager, and a small page', async () => {
    const { container } = await renderPage(4_000);
    expect(screen.getAllByRole('row')).toHaveLength(101);
    expect(container.textContent).toContain('Showing 1–100 of 4,000');
    // 4,000 rows weigh about 1.5 MB of markup here; one page is a fortieth.
    expect(container.innerHTML.length).toBeLessThan(250_000);
  });

  it('the draft count still covers every ranked item, not the page', async () => {
    // Every 10th of 4,000 items is below par: 400. Two are on open POs, one
    // on page 1 and one far past it.
    openPoItems.add('item-0').add('item-3990');
    const { container } = await renderPage(4_000, undefined, 10);
    expect(screen.getByRole('button', { name: /Draft PO from suggestions/i })).toBeEnabled();
    expect(container.textContent).toContain('398 to draft · 2 already on open POs (skipped)');
  });

  it('page 3 shows rows 201 to 300', async () => {
    await renderPage(4_000, '3');
    expect(screen.getByText('LW-00200')).toBeInTheDocument();
    expect(screen.queryByText('LW-00199')).not.toBeInTheDocument();
    expect(screen.getByText('LW-00299')).toBeInTheDocument();
    expect(screen.queryByText('LW-00300')).not.toBeInTheDocument();
  });

  it('a short list has no pager', async () => {
    await renderPage(60);
    expect(screen.getAllByRole('row')).toHaveLength(61);
    expect(screen.queryByText(/Showing/)).not.toBeInTheDocument();
  });
});
