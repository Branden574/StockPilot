import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { BulkActions } from './bulk-actions';

// B11 part 4, the bulk bar: Set category, Set supplier, Add tags, Remove tags,
// Set location, Set rack, Archive and Restore were drawn for every member,
// while the bulk update answers only items:update; Create draft POs was drawn
// for every member, while it answers only purchase_orders:manage with the
// module on. The bar now draws them only when the page says so.

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/dashboard/inventory',
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock('@/server/actions/inventory', () => ({
  bulkUpdateInventoryAction: vi.fn(async () => ({
    ok: true as const,
    data: { ok: 0, skipped: 0 },
  })),
}));
vi.mock('@/server/actions/purchase-orders', () => ({
  createDraftPosFromItemsAction: vi.fn(),
}));
vi.mock('./export-builder/export-builder-dialog', () => ({
  ExportBuilderDialog: () => null,
}));

const EDIT_ACTIONS = [
  'Set category',
  'Set supplier',
  'Add tags',
  'Remove tags',
  'Set location',
  'Set rack',
];

function bar(props: {
  canEditItems?: boolean;
  canDraftPos?: boolean;
  hasArchivedSelection?: boolean;
}) {
  return (
    <BulkActions
      selectedIds={['item-1', 'item-2']}
      categories={[{ id: 'c1', name: 'Shelving' }]}
      suppliers={[{ id: 's1', name: 'Northwind Supply' }]}
      locations={[]}
      tags={[]}
      onClear={() => {}}
      onCycleCount={() => {}}
      {...props}
    />
  );
}

const button = (name: string) => screen.queryByRole('button', { name });

describe('BulkActions: the edit actions follow canEditItems (B11 part 4)', () => {
  it.each([undefined, false])('with canEditItems %s: none of them is drawn', (canEditItems) => {
    render(bar({ canEditItems, canDraftPos: true }));
    for (const name of EDIT_ACTIONS) expect(button(name)).toBeNull();
    expect(button('Archive')).toBeNull();
    expect(button('Restore')).toBeNull();
    // What the member can still use stays.
    expect(screen.getByRole('link', { name: 'Print labels' })).toBeInTheDocument();
    expect(button('Clear')).not.toBeNull();
  });

  it('with canEditItems false and an archived selection: no Restore either', () => {
    render(bar({ canEditItems: false, hasArchivedSelection: true }));
    expect(button('Restore')).toBeNull();
    expect(button('Archive')).toBeNull();
  });

  it('with canEditItems true: every one is drawn, with Archive', () => {
    render(bar({ canEditItems: true }));
    for (const name of EDIT_ACTIONS) expect(button(name)).not.toBeNull();
    expect(button('Archive')).not.toBeNull();
  });

  it('with canEditItems true and an archived selection: Restore', () => {
    render(bar({ canEditItems: true, hasArchivedSelection: true }));
    expect(button('Restore')).not.toBeNull();
  });

  it('a dialog left open closes when canEditItems is taken away, and stays closed when it returns', async () => {
    const user = userEvent.setup();
    const { rerender } = render(bar({ canEditItems: true }));
    await user.click(screen.getByRole('button', { name: 'Set category' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    rerender(bar({ canEditItems: false }));
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(bar({ canEditItems: true }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('BulkActions: Create draft POs follows canDraftPos (B11 part 4)', () => {
  it.each([undefined, false])('with canDraftPos %s: not drawn', (canDraftPos) => {
    render(bar({ canEditItems: true, canDraftPos }));
    expect(button('Create draft POs')).toBeNull();
  });

  it('with canDraftPos true: drawn, also for a member who cannot edit items', () => {
    render(bar({ canEditItems: false, canDraftPos: true }));
    expect(button('Create draft POs')).not.toBeNull();
  });
});
