import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, describe, expect, it, vi } from 'vitest';

// Radix Select needs pointer-capture APIs happy-dom doesn't implement.
beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/server/actions/po-imports', () => ({
  approvePoImportAction: vi.fn(),
  cancelPoImportAction: vi.fn(),
  parsePoImportAction: vi.fn(),
  createItemsFromPoLinesAction: vi.fn(),
  findDuplicatesForPoLinesAction: vi.fn(),
  resolvePoImportLineResultsAction: vi.fn(async () => ({ ok: true, data: {} })),
}));

import { PoImportDetail } from './po-import-detail';

import type { ComponentProps } from 'react';

import type { PoImportRow } from '@/server/services/po-imports';

/**
 * The "Charter for items (ownership)" choice offers a member only the charters
 * they may save items under (canWorkInCharter through chartersMemberMayPick),
 * for the warehouse chosen on the same card. A manager, or a read that could
 * not be made (no chooser), sees every charter as before.
 */

const HEADER = {
  id: 'imp-1',
  organization_id: 'org-1',
  uploaded_by: 'user-1',
  source_type: 'csv',
  vendor_id: null,
  warehouse_id: null,
  file_name: 'po.csv',
  status: 'parsed',
  approved_po_id: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
} as unknown as PoImportRow;

const CHARTERS = [
  { id: 'chr-north', name: 'North Academy' },
  { id: 'chr-south', name: 'South Academy' },
];
const WAREHOUSES = [
  { id: 'wh-main', name: 'Main' },
  { id: 'wh-annex', name: 'Annex' },
];

type Chooser = ComponentProps<typeof PoImportDetail>['charterChooser'];

function renderDetail(charterChooser?: Chooser) {
  return render(
    <PoImportDetail
      header={HEADER}
      lines={[]}
      suppliers={[{ id: 'sup-1', name: 'Acme' }]}
      warehouses={WAREHOUSES}
      charters={CHARTERS}
      locations={[]}
      items={[]}
      charterChooser={charterChooser}
    />,
  );
}

async function itemCharterOptions(user: ReturnType<typeof userEvent.setup>): Promise<string[]> {
  await user.click(screen.getByRole('combobox', { name: /charter for items/i }));
  const listbox = await screen.findByRole('listbox');
  const names = within(listbox)
    .getAllByRole('option')
    .map((o) => o.textContent ?? '');
  await user.keyboard('{Escape}');
  return names;
}

async function pickWarehouse(user: ReturnType<typeof userEvent.setup>, name: string) {
  const trigger = screen.getAllByRole('combobox').find((el) => /pick warehouse/i.test(el.textContent ?? ''));
  if (!trigger) throw new Error('no warehouse select');
  await user.click(trigger);
  const listbox = await screen.findByRole('listbox');
  await user.click(within(listbox).getByRole('option', { name }));
}

const KEEP = "Keep each item's current charter";
const GENERIC = 'No charter (Generic)';

describe('PoImportDetail: the item-charter choice offers only charters the member may save under', () => {
  it('with no chooser (a manager, or a read that failed) it offers every charter', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderDetail(null);
    expect(await itemCharterOptions(user)).toEqual([KEEP, GENERIC, 'North Academy', 'South Academy']);
  });

  it('a charter-limited member is offered only their charter at the chosen warehouse', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderDetail({ role: 'staff', assignments: [{ warehouseId: 'wh-main', charterId: 'chr-south' }] });
    await pickWarehouse(user, 'Main');
    expect(await itemCharterOptions(user)).toEqual([KEEP, GENERIC, 'South Academy']);
  });

  it('a whole-warehouse member is offered every charter of that warehouse', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderDetail({ role: 'staff', assignments: [{ warehouseId: 'wh-main', charterId: null }] });
    await pickWarehouse(user, 'Main');
    expect(await itemCharterOptions(user)).toEqual([KEEP, GENERIC, 'North Academy', 'South Academy']);
  });

  it('rows at one warehouse add nothing at another', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderDetail({ role: 'staff', assignments: [{ warehouseId: 'wh-main', charterId: 'chr-south' }] });
    await pickWarehouse(user, 'Annex');
    expect(await itemCharterOptions(user)).toEqual([KEEP, GENERIC]);
  });
});
