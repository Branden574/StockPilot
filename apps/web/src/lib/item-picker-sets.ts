import { PURCHASE_ORDER_ITEM_TYPES } from '@/lib/purchase-orders/item-types';

/**
 * The five screens that pick an item through the shared server-searching
 * picker (docket F11 piece 1). Each offers EXACTLY the items it offered when
 * its page read the first 500 or 1,000 rows into the browser; this file is the
 * one place that says which request selects each set, and its test pins them,
 * so a picker can not gain or lose a kind of item without a test saying so.
 *
 * What a request leaves out is the route's default (/api/items/search ->
 * InventoryService.list): product items only, active only, no rentals,
 * awaiting-first-receipt items left out, kits included.
 *
 * Every parameter below is one /api/items/search already validates against a
 * fixed list; `includeRentals` is the one added for item cost history, which
 * the route allows with exactly the value '1'.
 */
export const ITEM_PICKER_SETS = [
  'vendor-mappings',
  'uom-conversions',
  'customer-items',
  'recurring-templates',
  'cost-history',
] as const;

export type ItemPickerSet = (typeof ITEM_PICKER_SETS)[number];

/** Characters typed before the server is asked (the route's own floor). */
export const ITEM_PICKER_MIN_QUERY = 2;
/** Rows a search shows. A combobox, not a catalog browser. */
export const ITEM_PICKER_SEARCH_LIMIT = 25;

/** The parameters that select each screen's set, besides the search itself. */
function setParams(set: ItemPickerSet, p: URLSearchParams): void {
  switch (set) {
    case 'vendor-mappings':
      // Vendor mappings are receiving-adjacent: an item still awaiting its
      // first receipt is mappable (mig 0277). Products, active, kits as listed.
      p.set('expected', 'any');
      return;
    case 'uom-conversions':
    case 'customer-items':
      return;
    case 'recurring-templates':
      // The purchase order form's own request: its types, awaiting items
      // included, a kit's pre-assembled stock never offered.
      for (const t of PURCHASE_ORDER_ITEM_TYPES) p.append('type', t);
      p.set('expected', 'any');
      p.set('bundles', 'exclude');
      return;
    case 'cost-history':
      // Every type, every status, awaiting items and rentals: the report
      // reads any item the member may read.
      p.append('type', 'all');
      p.set('status', 'all');
      p.set('expected', 'any');
      p.set('includeRentals', '1');
      return;
  }
}

/** The search request for a typed query, in the set's terms. */
export function itemPickerSearchUrl(set: ItemPickerSet, q: string): string {
  const p = new URLSearchParams();
  p.set('q', q.trim());
  // Text rows only: no thumbnails to sign, no custom_fields blob to ship.
  p.set('slim', '1');
  // A book stocked under one ISBN form is found by the other.
  p.set('isbn', '1');
  p.set('sort', 'name_asc');
  p.set('limit', String(ITEM_PICKER_SEARCH_LIMIT));
  setParams(set, p);
  return `/api/items/search?${p.toString()}`;
}
