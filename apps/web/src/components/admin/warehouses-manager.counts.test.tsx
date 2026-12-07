// @vitest-environment happy-dom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * Admin > Warehouses' Items and Users cells (docket B90, part 2): a count
 * that could not be read shows a dash, as the table's other empty cells do,
 * instead of a number that may be wrong; a count shows with thousands
 * separators, as the warehouse page shows its own.
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/dashboard/admin/warehouses',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/server/actions/warehouses', () => ({
  createWarehouseAction: vi.fn(),
  updateWarehouseAction: vi.fn(),
  archiveWarehouseAction: vi.fn(),
  restoreWarehouseAction: vi.fn(),
}));

import { WarehousesManager } from './warehouses-manager';

const BASE = {
  code: 'C',
  charters: [],
  contact_name: null,
  contact_email: null,
  contact_phone: null,
  manager_user_id: null,
  manager_name: 'Morgan Manager',
  status: 'active' as const,
  notes: null,
};

function cellsOf(name: string) {
  const row = screen.getByText(name).closest('tr')!;
  return within(row)
    .getAllByRole('cell')
    .map((c) => c.textContent);
}

describe('WarehousesManager count cells', () => {
  it('formats counts and shows a dash for a count that could not be read', () => {
    render(
      <WarehousesManager
        view="active"
        initial={[
          { ...BASE, id: 'w1', name: 'North DC', user_count: 1234, item_count: 12345 },
          { ...BASE, id: 'w2', name: 'South DC', user_count: null, item_count: null },
        ]}
        charters={[]}
        managers={[]}
        termSingular="Depot"
        charterSingular="Region"
        canManage
        eyebrow="Admin"
        title="Depots"
        subline="Physical locations stock lives in."
      />,
    );
    const north = cellsOf('North DC');
    expect(north).toContain('1,234');
    expect(north).toContain('12,345');
    const south = cellsOf('South DC');
    // Name, code, charters, manager, then Users and Items.
    expect(south.slice(4, 6)).toEqual(['—', '—']);
  });
});
