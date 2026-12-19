import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BulkActions } from './bulk-actions';

// The selection is exported in the order the list was showing, and the bar
// writes its count with thousands separators like the rest of the dialog.

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams('sort=name_desc&q=algebra'),
  usePathname: () => '/dashboard/inventory',
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));
vi.mock('@/server/actions/inventory', () => ({
  bulkUpdateInventoryAction: vi.fn(async () => ({ ok: true as const, data: { ok: 0, skipped: 0 } })),
}));
vi.mock('@/server/actions/purchase-orders', () => ({ createDraftPosFromItemsAction: vi.fn() }));
const exportDialogSpy = vi.fn();
vi.mock('./export-builder/export-builder-dialog', () => ({
  ExportBuilderDialog: (props: Record<string, unknown>) => {
    exportDialogSpy(props);
    return null;
  },
}));

beforeEach(() => exportDialogSpy.mockClear());

const ids = (n: number) => Array.from({ length: n }, (_, i) => `item-${i}`);
const mount = (n: number) =>
  render(
    <BulkActions
      selectedIds={ids(n)}
      categories={[]}
      suppliers={[]}
      locations={[]}
      tags={[]}
      onClear={() => {}}
      onCycleCount={() => {}}
      canExport
      itemType="all"
    />,
  );

describe('BulkActions: the selection export', () => {
  it('hands the dialog the sort of the list, and nothing else of the view', () => {
    mount(3);
    expect(exportDialogSpy).toHaveBeenCalledWith(
      expect.objectContaining({ scope: 'selected', filters: { sort: 'name_desc' } }),
    );
  });

  it('writes 1,500 selected with a thousands separator', () => {
    mount(1500);
    expect(screen.getByText('1,500 selected')).toBeTruthy();
    expect(screen.getByLabelText('Unselect all 1,500 selected items')).toBeTruthy();
  });

  it('small counts read as before', () => {
    mount(3);
    expect(screen.getByText('3 selected')).toBeTruthy();
  });
});
