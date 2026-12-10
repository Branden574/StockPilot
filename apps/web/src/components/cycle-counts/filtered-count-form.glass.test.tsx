// @vitest-environment happy-dom
import { render, screen, within } from '@testing-library/react';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Filter inventory (F14-5) in both appearances. The form is built only from
 * the shared parts (radio group, table, state panel, buttons), so it carries
 * their glass hooks and Liquid Glass draws it with the Start a count page's
 * rules (pages/counts.css, scoped to [data-glass-view='cycle-count-new']),
 * while Classic matches none of those rules.
 */

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), message: vi.fn() } }));
vi.mock('@/server/actions/cycle-counts', () => ({
  startCycleCountAction: vi.fn(),
  assignCycleCountAction: vi.fn(),
}));
vi.mock('@/components/auth/step-up-modal', () => ({
  useStepUp: () => ({ ensure: vi.fn(), modal: null }),
}));

import { cascaded } from '@/styles/liquid-glass/stage4-ops-cascade';

import { FilteredCountForm } from './filtered-count-form';

const FILES = ['pages/ops.css', 'pages/counts.css'];
const W1 = { id: '11111111-1111-4111-8111-111111111111', name: 'Main DC' };

function page() {
  return render(
    <div data-glass-page="ops" data-glass-view="cycle-count-new">
      <FilteredCountForm warehouses={[W1]} members={[]} canAssign={false} booksEnabled />
    </div>,
  );
}

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(
        JSON.stringify({
          organizationId: 'org-1',
          total: 2,
          books: 1,
          items: 1,
          offset: 0,
          pageSize: 25,
          maxOffset: 100000,
          rows: [
            { id: 'a', name: 'Example workbook', sku: 'EX-1', itemType: 'book', quantityOnHand: 4, location: 'A-01' },
            { id: 'b', name: 'Example clipboard', sku: 'EX-2', itemType: 'product', quantityOnHand: 0, location: null },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-appearance');
});

describe('Filter inventory in Liquid Glass and Classic', () => {
  it('carries the shared glass hooks on its choices, table and buttons', async () => {
    page();
    const table = await screen.findByRole('table');
    expect(table.getAttribute('data-glass')).toBe('table');
    for (const group of screen.getAllByRole('radiogroup')) {
      expect(group.getAttribute('data-glass')).toBe('radio-group');
    }
    expect(screen.getByRole('button', { name: 'Start count' }).getAttribute('data-glass-variant')).toBe(
      'gradient',
    );
  });

  it("Liquid Glass draws the preview's cells with the Start a count page's rule", async () => {
    document.documentElement.setAttribute('data-appearance', 'liquid-glass');
    page();
    const table = await screen.findByRole('table');
    const cell = within(table).getAllByRole('cell')[0]!;
    expect(cascaded(cell, 'font-size', FILES)?.value).toBe('13px');
  });

  it('Classic matches none of the glass rules', async () => {
    page();
    const table = await screen.findByRole('table');
    const cell = within(table).getAllByRole('cell')[0]!;
    expect(cascaded(cell, 'font-size', FILES)).toBeUndefined();
  });
});
