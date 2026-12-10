import { describe, expect, it } from 'vitest';

import {
  COUNT_FILTER_PREVIEW_MAX_OFFSET,
  COUNT_FILTER_PREVIEW_PAGE_SIZE,
  COUNT_FILTER_STILL_STARTING_COPY,
  COUNT_FILTER_THRESHOLD_COPY,
  COUNT_FILTER_TYPES,
  countFilterDescription,
  countFilterLabel,
  countFilterMatchSentence,
  countFilterNothingMatchedAtStart,
  countFilterThresholdError,
  countFilterWarehouseName,
  countFilterZeroPreview,
  parseCountFilterCriteria,
  parseCountFilterThreshold,
  type CountFilterCriteria,
} from './filter-criteria';

const WH_A = '11111111-1111-4111-8111-111111111111';
const WH_B = '22222222-2222-4222-8222-222222222222';

function criteria(over: Partial<CountFilterCriteria> = {}): CountFilterCriteria {
  return {
    v: 1,
    kind: 'filter',
    warehouseId: WH_A,
    warehouseName: 'Warehouse A',
    types: 'books',
    below: 10,
    ...over,
  };
}

describe('preview paging', () => {
  it('shows 25 rows a page and stops at offset 100,000', () => {
    expect(COUNT_FILTER_PREVIEW_PAGE_SIZE).toBe(25);
    expect(COUNT_FILTER_PREVIEW_MAX_OFFSET).toBe(100_000);
  });
});

describe('COUNT_FILTER_TYPES', () => {
  it('lists the three choices in the order the form shows them', () => {
    expect(COUNT_FILTER_TYPES).toEqual(['both', 'items', 'books']);
  });
});

describe('parseCountFilterCriteria', () => {
  it('reads the stored v1 shape', () => {
    expect(
      parseCountFilterCriteria({
        v: 1,
        kind: 'filter',
        warehouseId: WH_A,
        warehouseName: 'Warehouse A',
        types: 'both',
        below: 10,
      }),
    ).toEqual(criteria({ types: 'both' }));
  });

  it('reads "any quantity" (below null) and a missing warehouse name', () => {
    expect(
      parseCountFilterCriteria({ v: 1, kind: 'filter', warehouseId: WH_A, types: 'items', below: null }),
    ).toEqual(criteria({ types: 'items', below: null, warehouseName: null }));
  });

  it('reads a numeric threshold sent as a string (Postgres numeric through JSON)', () => {
    expect(parseCountFilterCriteria({ ...criteria(), below: '9.5' })?.below).toBe(9.5);
  });

  it('accepts a JSON string as well as an object', () => {
    expect(parseCountFilterCriteria(JSON.stringify(criteria()))).toEqual(criteria());
  });

  it('keeps no totals, even when a stored row carries them', () => {
    const parsed = parseCountFilterCriteria({ ...criteria(), matched: 18, books: 7, items: 11 });
    expect(parsed).toEqual(criteria());
    expect(Object.keys(parsed ?? {}).sort()).toEqual(
      ['below', 'kind', 'types', 'v', 'warehouseId', 'warehouseName'].sort(),
    );
  });

  it('gives null for anything that is not a v1 filter (old counts, other shapes)', () => {
    expect(parseCountFilterCriteria(null)).toBeNull();
    expect(parseCountFilterCriteria(undefined)).toBeNull();
    expect(parseCountFilterCriteria('not json')).toBeNull();
    expect(parseCountFilterCriteria(42)).toBeNull();
    expect(parseCountFilterCriteria([])).toBeNull();
    expect(parseCountFilterCriteria({ ...criteria(), v: 2 })).toBeNull();
    expect(parseCountFilterCriteria({ ...criteria(), kind: 'selection' })).toBeNull();
    expect(parseCountFilterCriteria({ ...criteria(), types: 'assets' })).toBeNull();
    expect(parseCountFilterCriteria({ ...criteria(), warehouseId: '' })).toBeNull();
    expect(parseCountFilterCriteria({ ...criteria(), warehouseId: 7 })).toBeNull();
    expect(parseCountFilterCriteria({ ...criteria(), below: 'ten' })).toBeNull();
    expect(parseCountFilterCriteria({ ...criteria(), below: 0 })).toBeNull();
    expect(parseCountFilterCriteria({ ...criteria(), below: -3 })).toBeNull();
  });

  it('drops a warehouse name that is not a string', () => {
    expect(parseCountFilterCriteria({ ...criteria(), warehouseName: 12 })?.warehouseName).toBeNull();
  });
});

describe('countFilterThresholdError / parseCountFilterThreshold', () => {
  it('accepts whole numbers from 1 to 1,000,000, typed or numeric', () => {
    for (const ok of ['1', '5', '10', ' 20 ', '1000000', 1, 10, 1_000_000]) {
      expect(countFilterThresholdError(ok)).toBeNull();
    }
    expect(parseCountFilterThreshold(' 20 ')).toBe(20);
    expect(parseCountFilterThreshold(1_000_000)).toBe(1_000_000);
  });

  it('refuses anything else with one sentence', () => {
    for (const bad of ['', '   ', 'abc', '0', '-1', '1000001', '9.5', '1e3', '1,000', '10abc', 0, -5, 9.5, NaN, Infinity, null, undefined]) {
      expect(countFilterThresholdError(bad)).toBe('Enter a whole number from 1 to 1,000,000.');
      expect(parseCountFilterThreshold(bad)).toBeNull();
    }
    expect(COUNT_FILTER_THRESHOLD_COPY).toBe('Enter a whole number from 1 to 1,000,000.');
  });
});

describe('countFilterDescription', () => {
  it('names the types and the quantity', () => {
    expect(countFilterDescription('books', 10)).toBe('Books only · Under 10 units');
    expect(countFilterDescription('items', 5)).toBe('Items only · Under 5 units');
    expect(countFilterDescription('both', null)).toBe('Items and books · Any quantity');
  });

  it('says "at start" when asked (the saved count, not the preview)', () => {
    expect(countFilterDescription('books', 10, { atStart: true })).toBe('Books only · Under 10 units at start');
    expect(countFilterDescription('both', null, { atStart: true })).toBe('Items and books · Any quantity');
  });

  it('uses the singular for 1 and groups thousands', () => {
    expect(countFilterDescription('both', 1)).toBe('Items and books · Under 1 unit');
    expect(countFilterDescription('both', 1, { atStart: true })).toBe('Items and books · Under 1 unit at start');
    expect(countFilterDescription('both', 25_000)).toBe('Items and books · Under 25,000 units');
  });

  it('prints a fractional threshold the database allows as written', () => {
    expect(countFilterDescription('items', 9.5)).toBe('Items only · Under 9.5 units');
  });
});

describe('countFilterWarehouseName / countFilterLabel', () => {
  it('reads like the brief: "Warehouse A · Books only · Under 10 units at start"', () => {
    expect(countFilterLabel(criteria())).toBe('Warehouse A · Books only · Under 10 units at start');
    expect(countFilterLabel(criteria({ types: 'both', below: null }))).toBe(
      'Warehouse A · Items and books · Any quantity',
    );
  });

  it("resolves the name by the criteria's own warehouse id, preferring the current name", () => {
    const names = new Map([[WH_A, 'Warehouse B']]);
    const byId = (id: string) => names.get(id);
    expect(countFilterWarehouseName(criteria(), byId)).toBe('Warehouse B');
    expect(countFilterLabel(criteria(), byId)).toBe('Warehouse B · Books only · Under 10 units at start');
  });

  it("never uses another warehouse's name, even when the lookup knows one", () => {
    // The lookup knows only WH_B (say, the count header's warehouse). The label
    // must not borrow it for criteria that were taken in WH_A.
    const byId = (id: string) => (id === WH_B ? 'Warehouse C' : undefined);
    expect(countFilterWarehouseName(criteria(), byId)).toBe('Warehouse A');
    expect(countFilterLabel(criteria(), byId)).toBe('Warehouse A · Books only · Under 10 units at start');
  });

  it('falls back to the stored name, then to "Warehouse unavailable"', () => {
    expect(countFilterWarehouseName(criteria({ warehouseName: '  ' }))).toBe('Warehouse unavailable');
    expect(countFilterWarehouseName(criteria({ warehouseName: null }), () => '   ')).toBe(
      'Warehouse unavailable',
    );
    expect(countFilterLabel(criteria({ warehouseName: null }))).toBe(
      'Warehouse unavailable · Books only · Under 10 units at start',
    );
  });
});

describe('countFilterMatchSentence', () => {
  it('reads like the brief', () => {
    expect(countFilterMatchSentence(18, 7, 11, true)).toBe('18 records to count · 7 books and 11 items.');
  });

  it('drops a part that is zero and uses singular forms', () => {
    expect(countFilterMatchSentence(3, 0, 3, true)).toBe('3 records to count · 3 items.');
    expect(countFilterMatchSentence(2, 2, 0, true)).toBe('2 records to count · 2 books.');
    expect(countFilterMatchSentence(1, 1, 0, true)).toBe('1 record to count · 1 book.');
    expect(countFilterMatchSentence(2, 1, 1, true)).toBe('2 records to count · 1 book and 1 item.');
  });

  it('names no types when books are off', () => {
    expect(countFilterMatchSentence(11, 0, 11, false)).toBe('11 records to count.');
  });

  it('groups thousands', () => {
    expect(countFilterMatchSentence(1250, 250, 1000, true)).toBe(
      '1,250 records to count · 250 books and 1,000 items.',
    );
  });

  it('says nothing to count at zero', () => {
    expect(countFilterMatchSentence(0, 0, 0, true)).toBe('No records to count.');
  });
});

describe('zero and start sentences', () => {
  it('explains an empty preview with the warehouse and filters applied', () => {
    expect(countFilterZeroPreview('Warehouse A', 'books', 10)).toBe(
      'No records in Warehouse A match Books only · Under 10 units. Change the filters above, or choose another warehouse.',
    );
    expect(countFilterZeroPreview('F14 Warehouse A', 'books', 1)).toBe(
      'No records in F14 Warehouse A match Books only · Under 1 unit. Change the filters above, or choose another warehouse.',
    );
  });

  it('explains a start that found nothing', () => {
    expect(countFilterNothingMatchedAtStart('Warehouse A', 'books', 10)).toBe(
      'Nothing matched when the count started: Warehouse A · Books only · Under 10 units. Stock may have changed since the preview. Change the filters and try again.',
    );
  });

  it('has one still-starting sentence for both apps', () => {
    expect(COUNT_FILTER_STILL_STARTING_COPY).toBe(
      'The count is still starting. Wait a moment, then select Start count again: it will not make a second count.',
    );
  });
});
