// @vitest-environment happy-dom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * Admin > Charters' Warehouses and Users cells (docket B90, part 2): a count
 * that could not be read shows a dash, as the table's other empty cells do;
 * a count shows with thousands separators.
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/dashboard/admin/charters',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/charters', () => ({
  createCharterAction: vi.fn(),
  updateCharterAction: vi.fn(),
  archiveCharterAction: vi.fn(),
  restoreCharterAction: vi.fn(),
}));

import { ChartersManager } from './charters-manager';

const BASE = {
  code: 'RG',
  description: null,
  notes: null,
  status: 'active' as const,
  contact_name: null,
  contact_email: null,
  contact_phone: null,
  address: null,
};

function cellsOf(name: string) {
  const row = screen.getByText(name).closest('tr')!;
  return within(row)
    .getAllByRole('cell')
    .map((c) => c.textContent);
}

describe('ChartersManager count cells', () => {
  it('formats counts and shows a dash for a count that could not be read', () => {
    render(
      <ChartersManager
        initial={[
          { ...BASE, id: 'c1', name: 'Harbor', warehouse_count: 1200, user_count: 1234 },
          { ...BASE, id: 'c2', name: 'Ridge', warehouse_count: null, user_count: null },
        ]}
        termSingular="Region"
        canManage
        eyebrow="Admin"
        title="Regions"
        subline="Top-level groupings for warehouses."
      />,
    );
    // Name, code, then Warehouses and Users.
    expect(cellsOf('Harbor').slice(2, 4)).toEqual(['1,200', '1,234']);
    expect(cellsOf('Ridge').slice(2, 4)).toEqual(['—', '—']);
  });
});
