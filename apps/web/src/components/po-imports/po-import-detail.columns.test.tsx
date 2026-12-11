// @vitest-environment happy-dom
/**
 * N91: the review table's column widths. At a 1280 px window a long
 * description (it used to run to a 280 px single line) plus the 220 px
 * Internal item column pushed "Pick item" past the card's right edge in both
 * looks. The description now wraps inside a 200 px cap (three lines, the full
 * text in its title), and the Internal item column asks for 180 px, with the
 * Create button wrapping under the picker instead of beside it. The 390 px
 * stacked layout and the 1101 px breakpoint of #1003 are untouched.
 */
import { render, screen } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Radix Select needs pointer-capture APIs happy-dom doesn't implement.
beforeAll(() => {
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.setPointerCapture ??= () => {};
  Element.prototype.releasePointerCapture ??= () => {};
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

const { approvePoImportAction } = vi.hoisted(() => ({ approvePoImportAction: vi.fn() }));

vi.mock('@/server/actions/po-imports', () => ({
  approvePoImportAction,
  cancelPoImportAction: vi.fn(),
  parsePoImportAction: vi.fn(),
  createItemsFromPoLinesAction: vi.fn(),
  findDuplicatesForPoLinesAction: vi.fn(),
  resolvePoImportLineResultsAction: vi.fn(async () => ({ ok: true, data: {} })),
}));

import { PoImportDetail, type LineWithSuggestion } from './po-import-detail';

import type { ComponentProps } from 'react';

import type { PoImportRow } from '@/server/services/po-imports';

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

// Owner's TC1/TC6: two DIFFERENT po_import_lines rows that happen to carry
// the IDENTICAL description/serial text (a real-world duplicate-looking pair
// — e.g. two units of the same model scanned back to back). Every per-line
// control in the table must key off `l.id`, never off description/serial,
// or acting on one row would silently mutate the other.
const SHARED_DESCRIPTION = 'Chromebook 11 G9 — SN: ABC123456';

const LINE_A: LineWithSuggestion = {
  id: 'line-a',
  po_import_id: 'imp-1',
  line_number: 1,
  line_type: 'inventory',
  qty_ordered_original: 1,
  uom_original: 'EA',
  description: SHARED_DESCRIPTION,
  unit_cost: 200,
  line_total: 200,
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

const LINE_B: LineWithSuggestion = {
  ...LINE_A,
  id: 'line-b',
  line_number: 2,
  // Same description/serial-ish text as line A on purpose (TC1/TC6 fixture).
  description: SHARED_DESCRIPTION,
};

type DetailItems = ComponentProps<typeof PoImportDetail>['items'];

const ITEMS: DetailItems = [
  {
    id: 'itm-alp',
    sku: 'SKU-X',
    name: 'Chromebook',
    quantityOnHand: 500,
    createdAt: '2024-01-01T00:00:00Z',
  },
];

function renderDetail(
  header: PoImportRow = HEADER,
  lines: LineWithSuggestion[] = [LINE_A, LINE_B],
) {
  return render(
    <PoImportDetail
      header={header}
      lines={lines}
      suppliers={[{ id: 'sup-1', name: 'Acme' }]}
      warehouses={[{ id: 'wh-1', name: 'Main' }]}
      charters={[{ id: 'ch-1', name: 'Harbor Ridge' }]}
      locations={[{ id: 'loc-1', name: 'North DC', warehouseId: 'wh-1' }]}
      items={ITEMS}
    />,
  );
}

beforeEach(() => {
  approvePoImportAction.mockReset();
});

const LONG =
  'Made-up Extra Long Description Classroom Whiteboard Markers Assorted Colors Chisel Tip 24 Count Case Pack With Many More Words To Reach The Cap';

describe('PoImportDetail column widths (N91)', () => {
  it('wraps the description inside a 200 px cap and keeps its full text in a title', () => {
    renderDetail(HEADER, [{ ...LINE_A, description: LONG }]);
    const text = screen.getByTitle(LONG);
    expect(text).toHaveTextContent(LONG);
    expect(text.className).toContain('max-w-[200px]');
    expect(text.className).toContain('line-clamp-3');
    expect(text.className).not.toContain('truncate');
    expect(text.className).not.toContain('280px');
    expect(text.closest('td')?.className ?? '').not.toContain('280px');
  });

  it('asks the Internal item column for 180 px, not 220 px, and lets Create wrap', () => {
    const { container } = renderDetail(HEADER, [{ ...LINE_A, description: LONG }]);
    const col = container.querySelector('td div.flex-col');
    expect(col?.className).toContain('min-w-[180px]');
    expect(col?.className).not.toContain('220px');
    expect(container.innerHTML).not.toContain('min-w-[220px]');
    expect(container.innerHTML).not.toContain('min-w-[200px]');
    expect(col?.firstElementChild?.className).toContain('flex-wrap');
    expect(col?.querySelector('button[type=button]')?.className).toContain('min-w-[180px]');
  });
});

// N120: with one line matched to a long item name the Internal item column was
// as wide as the whole name, because the picker's label was a single
// unwrappable line (`truncate`) and text that cannot wrap has a minimum width
// equal to its whole length. At a 1280 px window that pushed the Skip column
// (and, in Classic, the edge of the picker) past the right edge. The label is
// now a one-line clamp that can wrap, so the column can shrink to the picker's
// own 180 px when the table is short of room and still shows the whole name
// when there is room, and the trigger carries "SKU, name" in its title. The row
// itself is not capped: nothing was cut off before this change.
describe('PoImportDetail Internal item picker label (N120)', () => {
  it('clamps the matched item label to one line that can wrap, with SKU and name in the title', () => {
    renderDetail(HEADER, [{ ...LINE_A, suggested_item_id: null, item_id: 'itm-alp' }]);
    const trigger = document.querySelector('td div.flex-col button[type=button]') as HTMLElement;
    expect(trigger.getAttribute('title')).toMatch(/ · /);
    const label = trigger.querySelector('span') as HTMLElement;
    expect(label.className).toContain('line-clamp-1');
    expect(label.className).toContain('break-all');
    expect(label.className).not.toContain('truncate');
  });

  it('does not cap the picker + Create row, so a wide window shows the whole name', () => {
    const { container } = renderDetail(HEADER, [{ ...LINE_A, suggested_item_id: null }]);
    const create = container.querySelector('td button[title="Pick a vendor first"]');
    expect(create).not.toBeNull();
    const row = create!.parentElement as HTMLElement;
    expect(row.className).toContain('flex-wrap');
    expect(row.className).not.toContain('max-w-[180px]');
    expect(row.querySelectorAll('button')).toHaveLength(2);
  });

  it('a mapped line has no cap on its row either', () => {
    renderDetail(HEADER, [{ ...LINE_A, suggested_item_id: null, item_id: 'itm-alp' }]);
    const row = document.querySelector('td div.flex-col > div') as HTMLElement;
    expect(row.className).not.toContain('max-w-[180px]');
  });
});
