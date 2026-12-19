/**
 * The five screens that pick an item through the shared server-searching
 * picker (docket F11 piece 1). Each keeps EXACTLY the set of items it offered
 * when it read the first 500 or 1,000 rows into the browser; this file pins,
 * for each, the request that selects that set, so no picker can gain or lose a
 * kind of item without a test saying so.
 */
import { describe, expect, it } from 'vitest';

import {
  ITEM_PICKER_SETS,
  itemPickerSearchUrl,
  type ItemPickerSet,
} from '@/lib/item-picker-sets';

function paramsOf(set: ItemPickerSet, q = 'blue pens'): Record<string, string[]> {
  const url = new URL(itemPickerSearchUrl(set, q), 'https://example.test');
  expect(url.pathname).toBe('/api/items/search');
  const out: Record<string, string[]> = {};
  for (const key of new Set(url.searchParams.keys())) out[key] = url.searchParams.getAll(key);
  return out;
}

const COMMON = { q: ['blue pens'], slim: ['1'], isbn: ['1'], sort: ['name_asc'], limit: ['25'] };

describe('the offered sets', () => {
  it('names exactly the five screens', () => {
    expect([...ITEM_PICKER_SETS].sort()).toEqual([
      'cost-history',
      'customer-items',
      'recurring-templates',
      'uom-conversions',
      'vendor-mappings',
    ]);
  });

  it('vendor mappings: products, active, awaiting-first-receipt items included, kits included (no type, no status, no bundle flag)', () => {
    expect(paramsOf('vendor-mappings')).toEqual({ ...COMMON, expected: ['any'] });
  });

  it('unit-of-measure conversions: products, active, awaiting-first-receipt items left out (no extra flag at all)', () => {
    expect(paramsOf('uom-conversions')).toEqual({ ...COMMON });
  });

  it('customer catalogs and price lists: products, active, awaiting left out, kits included', () => {
    expect(paramsOf('customer-items')).toEqual({ ...COMMON });
  });

  it('recurring purchase order templates: the purchase order types, awaiting included, kits excluded (the PO form request)', () => {
    expect(paramsOf('recurring-templates')).toEqual({
      ...COMMON,
      type: ['product', 'book'],
      expected: ['any'],
      bundles: ['exclude'],
    });
  });

  it('item cost history: every type, every status, awaiting included, rentals included', () => {
    expect(paramsOf('cost-history')).toEqual({
      ...COMMON,
      type: ['all'],
      status: ['all'],
      expected: ['any'],
      includeRentals: ['1'],
    });
  });

  it('sends the typed text trimmed and encoded, and nothing the member typed as a parameter', () => {
    const url = new URL(itemPickerSearchUrl('uom-conversions', '  a&type=book&ids=x  '), 'https://x.test');
    expect(url.searchParams.get('q')).toBe('a&type=book&ids=x');
    expect(url.searchParams.getAll('type')).toEqual([]);
    expect(url.searchParams.getAll('ids')).toEqual([]);
  });
});
