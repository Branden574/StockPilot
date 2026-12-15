/**
 * A LINE THE SCREEN SHOWS AS MAPPED STAYS MAPPED WHEN ONLY ITS SKIP CHANGES.
 *
 * The override a person touches carries only what they changed. Ticking and
 * then unticking "skip" on a line whose item came from the stored import leaves
 * the item untouched, so the approval names no item for that line (the stored
 * one is kept). Only a deliberate clearing of the item picker names "no item".
 */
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

const approvePoImportAction = vi.fn();
const createItemsFromPoLinesAction = vi.fn();
const findDuplicatesForPoLinesAction = vi.fn();

vi.mock('@/server/actions/po-imports', () => ({
  approvePoImportAction: (...args: unknown[]) => approvePoImportAction(...args),
  cancelPoImportAction: vi.fn(),
  parsePoImportAction: vi.fn(),
  createItemsFromPoLinesAction: (...args: unknown[]) => createItemsFromPoLinesAction(...args),
  findDuplicatesForPoLinesAction: (...args: unknown[]) => findDuplicatesForPoLinesAction(...args),
  resolvePoImportLineResultsAction: vi.fn(async () => ({ ok: true, data: {} })),
}));

import { PoImportDetail, type LineWithSuggestion } from './po-import-detail';

import type { ComponentProps } from 'react';

import type { PoImportLineRow, PoImportRow } from '@/server/services/po-imports';

const HEADER: PoImportRow = {
  id: 'imp-1',
  organization_id: 'org-1',
  uploaded_by: 'user-1',
  source_type: 'csv',
  extraction_confidence: null,
  extraction_model: null,
  vendor_id: null,
  warehouse_id: null,
  file_name: 'po.csv',
  file_mime_type: 'text/csv',
  file_size: 2048,
  storage_path: 'imports/po.csv',
  sha256: 'abc',
  status: 'parsed',
  parse_error: null,
  approved_po_id: null,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString(),
} as PoImportRow;

const CHARTERS = [
  { id: 'chr-grv', name: 'GRV' },
  { id: 'chr-bill', name: 'Bill Co' },
];
const LOCATIONS = [{ id: 'loc-1', name: 'Dock A', warehouseId: 'wh-1' }];

// Plain unmapped inventory line (no suggestion at all).
const PLAIN_LINE: PoImportLineRow = {
  id: 'l-plain',
  po_import_id: 'imp-1',
  line_number: 1,
  line_type: 'inventory',
  qty_ordered_original: 5,
  uom_original: 'EA',
  description: 'Blue Widget carton',
  unit_cost: 2,
  line_total: 10,
  vendor_item_number: 'V-BW-1',
  vendor_product_number: null,
  auxiliary_number: null,
  coa_code: null,
  item_id: null,
  suggested_item_id: null,
  match_status: 'needs_review',
  match_confidence: null,
  extraction_confidence: null,
  exception_reason: null,
  // Sports variant columns (0301) — null on a non-sports import, which is
  // every line these tests exercise.
  variant_size: null,
  variant_size_original: null,
  variant_size_system: null,
  variant_width: null,
  variant_fit: null,
  variant_color: null,
  jersey_number: null,
  player_name: null,
  group_hint: null,
  serial_hint: null,
  suggested_group_id: null,
  mapping_confidence: null,
} as PoImportLineRow;

// Arrived with an advisory match (barcode/ISBN/vendor-mapping hit) but the
// user has NOT accepted it — item_id stays null, so it's still unresolved.
// This is the case Task 5 must prove reaches the create flow (and the
// chosen item-charter) exactly like any other unmapped line.
const SUGGESTED_LINE: LineWithSuggestion = {
  id: 'l-suggested',
  po_import_id: 'imp-1',
  line_number: 2,
  line_type: 'inventory',
  qty_ordered_original: 10,
  uom_original: 'EA',
  description: 'Chromebook 11 G9',
  unit_cost: 200,
  line_total: 2000,
  vendor_item_number: 'V-CB-1',
  vendor_product_number: null,
  auxiliary_number: null,
  coa_code: null,
  item_id: null,
  suggested_item_id: 'itm-alp',
  suggestionLabel: 'Chromebook · SKU-X · ALP',
  match_status: 'suggested',
  match_confidence: null,
  extraction_confidence: null,
  exception_reason: null,
  // Sports variant columns (0301) — null on a non-sports import, which is
  // every line these tests exercise.
  variant_size: null,
  variant_size_original: null,
  variant_size_system: null,
  variant_width: null,
  variant_fit: null,
  variant_color: null,
  jersey_number: null,
  player_name: null,
  group_hint: null,
  serial_hint: null,
  suggested_group_id: null,
  mapping_confidence: null,
};

const MAPPED_LINE: PoImportLineRow = {
  ...PLAIN_LINE,
  id: 'l-mapped',
  item_id: 'itm-mapped',
  match_status: 'mapped',
} as PoImportLineRow;

type DetailItems = ComponentProps<typeof PoImportDetail>['items'];

const ITEMS: DetailItems = [
  { id: 'itm-alp', sku: 'SKU-X', name: 'Chromebook', quantityOnHand: 500, createdAt: '2024-01-01T00:00:00Z' },
  { id: 'itm-mapped', sku: 'BW-01', name: 'Blue Widget', quantityOnHand: 250, createdAt: '2024-01-01T00:00:00Z' },
];

function renderDetail(
  lines: LineWithSuggestion[],
  numbers: { entered?: string | null; scanned?: string | null; rejected?: boolean } = {},
) {
  return render(
    <PoImportDetail
      enteredPoNumber={numbers.entered ?? null}
      scannedPoNumber={numbers.scanned ?? null}
      scannedPoNumberRejected={numbers.rejected ?? false}
      header={HEADER}
      lines={lines}
      suppliers={[{ id: 'sup-1', name: 'Acme' }]}
      warehouses={[{ id: 'wh-1', name: 'Main' }]}
      charters={CHARTERS}
      locations={LOCATIONS}
      items={ITEMS}
    />,
  );
}

/** Finds a Radix Select trigger by its rendered text (value or placeholder). */
function getSelectTrigger(text: RegExp): HTMLElement {
  const trigger = screen
    .getAllByRole('combobox')
    .find((el) => text.test(el.textContent ?? ''));
  if (!trigger) throw new Error(`No select trigger showing ${String(text)}`);
  return trigger;
}

/** The two charter Selects both start as "No charter" — disambiguate by the
 *  field label tied to each trigger (its accessible name) instead of by
 *  trigger text. */
function getSelectTriggerByLabel(labelText: RegExp): HTMLElement {
  return screen.getByRole('combobox', { name: labelText });
}

async function pickFromTrigger(
  user: ReturnType<typeof userEvent.setup>,
  trigger: HTMLElement,
  optionName: string | RegExp,
) {
  await user.click(trigger);
  const listbox = await screen.findByRole('listbox');
  await user.click(within(listbox).getByRole('option', { name: optionName }));
}

async function pickFromSelect(
  user: ReturnType<typeof userEvent.setup>,
  triggerText: RegExp,
  optionName: string | RegExp,
) {
  await pickFromTrigger(user, getSelectTrigger(triggerText), optionName);
}


type Sent = { lineOverrides?: Array<{ lineId: string; itemId?: string | null; skip?: boolean }> };

async function approveAfter(user: ReturnType<typeof userEvent.setup>) {
  await pickFromSelect(user, /pick vendor/i, 'Acme');
  await pickFromSelect(user, /pick warehouse/i, 'Main');
  await pickFromSelect(user, /pick a location/i, 'Dock A');
}

async function submit(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /review & approve/i }));
  await screen.findByText(/approve this import\?/i);
  await user.click(screen.getByRole('button', { name: /approve & create po/i }));
  expect(approvePoImportAction).toHaveBeenCalledTimes(1);
  return approvePoImportAction.mock.calls[0]![0] as Sent;
}

describe('an override that only changes skip keeps the line item', () => {
  it('skip then unskip on a mapped line names no item for it (keep), never null', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    approvePoImportAction.mockReset();
    approvePoImportAction.mockResolvedValue({ ok: true, data: { poId: 'po-1' } });
    renderDetail([MAPPED_LINE]);
    await approveAfter(user);

    const skipBox = screen.getByRole('checkbox', { name: /skip line 1/i });
    await user.click(skipBox);
    await user.click(skipBox);

    const sent = await submit(user);
    const o = (sent.lineOverrides ?? []).find((x) => x.lineId === 'l-mapped');
    expect(o).toBeDefined();
    expect(o!.skip).toBe(false);
    expect('itemId' in o! && o!.itemId === null).toBe(false);
    expect(o!.itemId).toBeUndefined();
  });

  it('a skipped mapped line is sent as skipped with no item named', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    approvePoImportAction.mockReset();
    approvePoImportAction.mockResolvedValue({ ok: true, data: { poId: 'po-1' } });
    renderDetail([MAPPED_LINE, { ...MAPPED_LINE, id: 'l-two', line_number: 2 }]);
    await approveAfter(user);

    await user.click(screen.getByRole('checkbox', { name: /skip line 1/i }));

    const sent = await submit(user);
    const o = (sent.lineOverrides ?? []).find((x) => x.lineId === 'l-mapped');
    expect(o).toEqual({ lineId: 'l-mapped', skip: true });
  });

  it('a deliberate clearing of the item picker still names no item (null), so the person can unmap a line', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    approvePoImportAction.mockReset();
    approvePoImportAction.mockResolvedValue({ ok: true, data: { poId: 'po-1' } });
    renderDetail([MAPPED_LINE, { ...MAPPED_LINE, id: 'l-two', line_number: 2 }]);
    await approveAfter(user);

    await user.click(screen.getAllByTitle(/BW-01/)[0]!);
    await user.click(await screen.findByText(/clear selection/i));
    // An inventory line without an item blocks approval; skip it, as the screen tells the person to.
    await user.click(screen.getByRole('checkbox', { name: /skip line 1/i }));

    const sent = await submit(user);
    const o = (sent.lineOverrides ?? []).find((x) => x.lineId === 'l-mapped');
    expect(o).toEqual({ lineId: 'l-mapped', itemId: null, skip: true });
  });
});
