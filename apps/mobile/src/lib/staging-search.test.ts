import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  STAGING_SEARCH_NO_MATCH_COPY,
  filterStagingRowsBySearch,
  matchesStagingSearch,
  type StagingWorklistRow,
} from './staging-worklist';

/**
 * F5-5: the Put away list's search, a client filter on name and SKU over the
 * rows already loaded (no new read). The web's staging search also matches the
 * PO and receipt numbers; the phone's decision (FEATURES-DECISIONS-2026-12-09)
 * is name and SKU.
 */

const row = (over: Partial<StagingWorklistRow>): StagingWorklistRow =>
  ({
    itemId: 'i1',
    name: 'Example Notebook',
    sku: 'NB-100',
    itemType: 'product',
    warehouseId: null,
    sourceLocationId: 'l1',
    sourceKind: 'staging',
    quantity: 3,
    sourceReceiptId: null,
    sourcePoNumber: 'PO-77',
    receiptNumber: 'RC-5',
    receivedAt: null,
    ageDays: null,
    sourceReturnId: null,
    sourceReturnNumber: null,
    bookStorage: null,
    ...over,
  }) as StagingWorklistRow;

const ROWS = [
  row({ itemId: 'a', name: 'Example Notebook', sku: 'NB-100' }),
  row({ itemId: 'b', name: 'Sample Marker Set', sku: 'MK-200' }),
  row({ itemId: 'c', name: 'Demo Folder', sku: 'fd-300' }),
];

describe('matchesStagingSearch', () => {
  it('matches a name or a SKU, ignoring case and surrounding spaces', () => {
    expect(matchesStagingSearch(ROWS[0]!, '  notebook ')).toBe(true);
    expect(matchesStagingSearch(ROWS[2]!, 'FD-3')).toBe(true);
    expect(matchesStagingSearch(ROWS[1]!, 'mk-200')).toBe(true);
    expect(matchesStagingSearch(ROWS[1]!, 'folder')).toBe(false);
  });

  it('matches everything for an empty or blank search', () => {
    expect(matchesStagingSearch(ROWS[0]!, '')).toBe(true);
    expect(matchesStagingSearch(ROWS[0]!, '   ')).toBe(true);
  });

  it('is a plain substring, never a pattern, and does not look at the PO or receipt', () => {
    expect(matchesStagingSearch(ROWS[0]!, '.*')).toBe(false);
    expect(matchesStagingSearch(ROWS[0]!, 'PO-77')).toBe(false);
    expect(matchesStagingSearch(ROWS[0]!, 'RC-5')).toBe(false);
  });
});

describe('filterStagingRowsBySearch', () => {
  it('keeps order and returns the same list for no search', () => {
    expect(filterStagingRowsBySearch(ROWS, '')).toBe(ROWS);
    expect(filterStagingRowsBySearch(ROWS, 'e').map((r) => r.itemId)).toEqual(['a', 'b', 'c']);
    expect(filterStagingRowsBySearch(ROWS, 'mark').map((r) => r.itemId)).toEqual(['b']);
  });

  it("says the web's sentence when nothing matches", () => {
    expect(STAGING_SEARCH_NO_MATCH_COPY).toBe('No staging items match these filters.');
    const web = readFileSync(
      path.resolve(__dirname, '../../../web/src/components/inventory/staging-table.tsx'),
      'utf8',
    );
    expect(web).toContain('title="No staging items match these filters."');
  });
});

describe('the Put away screen search', () => {
  const src = readFileSync(path.resolve(__dirname, '../../app/(drawer)/staging.tsx'), 'utf8');

  it('filters the loaded rows by the typed words and draws the filtered rows', () => {
    expect(src).toContain('const [search, setSearch] = React.useState(\'\');');
    expect(src).toContain('const shownRows = React.useMemo(() => filterStagingRowsBySearch(rows, search), [rows, search]);');
    expect(src).toContain('data={loading ? [] : shownRows}');
  });

  it('names the box and its clear button, and says when a search hides every row', () => {
    expect(src).toContain('accessibilityLabel="Search staging items"');
    expect(src).toContain('accessibilityLabel="Clear staging search"');
    expect(src).toContain('{STAGING_SEARCH_NO_MATCH_COPY}');
  });
});
