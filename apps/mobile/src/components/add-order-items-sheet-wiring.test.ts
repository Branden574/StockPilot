import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Add-items sheet — WIRING PINS. The query plan is pure and tested in
 * add-order-items.test.ts, but the sheet applies the rest of the item filter
 * to the Supabase builder inline. These pins keep every predicate addLines
 * enforces on the picker, so the sheet never offers an item the server will
 * refuse.
 */

const sheet = readFileSync(path.resolve(__dirname, './add-order-items-sheet.tsx'), 'utf8');

describe('add-order-items-sheet.tsx — item query wiring', () => {
  it('offers only items addLines accepts', () => {
    // The order's warehouse, received stock, not deleted.
    expect(sheet).toContain(".eq('warehouse_id', warehouseId)");
    expect(sheet).toContain(".eq('awaiting_first_receipt', plan.awaitingFirstReceipt)");
    expect(sheet).toContain(".is('deleted_at', null)");
    // Rental items go out through Rentals; addLines refuses them (2026-09-24).
    expect(sheet).toContain(".eq('is_rental', false)");
  });

  // Ordering visibility (0413, design 5.1): the picker offers only records
  // shown in Orders. The server's line gate refuses a hidden item anyway
  // (old builds without this predicate still offer it and show the refusal);
  // this keeps the new build from offering one at all.
  it('offers only records shown in Orders (order_catalog_visible)', () => {
    expect(sheet).toContain(".eq('order_catalog_visible', true)");
  });
});

// F6-4 D2: pre-assembled kit stock (is_bundle) is refused by addLines, so the
// picker must not offer it. D3: the row says what is available (on hand minus
// open holds), read through the shared reservations reader, and a failed read
// is a failed list, never "nothing held".
describe('add-order-items-sheet.tsx — kit stock and availability (F6-4)', () => {
  it('does not offer pre-assembled kit stock', () => {
    expect(sheet).toContain(".or('is_bundle.is.null,is_bundle.eq.false')");
  });
  it('shows available, from the open reservations', () => {
    expect(sheet).toContain('readOpenReservations');
    expect(sheet).toContain('addItemsRowDetail(');
    expect(sheet).not.toContain('} on hand`');
  });
});

