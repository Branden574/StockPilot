import { describe, expect, it } from 'vitest';

import {
  EXPORT_CSV_ROW_LIMIT,
  EXPORT_DEADLINE_MS,
  EXPORT_FILE_ROW_LIMIT,
  EXPORT_PAGE_SIZE,
  exportFileLimitNote,
  exportLimitNote,
} from './export-limits';

describe('export limits', () => {
  it('states the numbers the routes enforce', () => {
    expect(EXPORT_FILE_ROW_LIMIT).toBe(1_000);
    expect(EXPORT_PAGE_SIZE).toBe(1_000);
    expect(EXPORT_DEADLINE_MS).toBe(240_000);
    expect(EXPORT_CSV_ROW_LIMIT).toBeLessThanOrEqual(100_000);
    expect(EXPORT_CSV_ROW_LIMIT % 1000).toBe(0);
  });

  it('says nothing when the set fits the chosen format', () => {
    expect(exportLimitNote({ format: 'csv', scope: 'all', total: EXPORT_CSV_ROW_LIMIT, noun: 'items' })).toBeNull();
    expect(exportLimitNote({ format: 'xlsx', scope: 'all', total: 1000, noun: 'items' })).toBeNull();
    expect(exportLimitNote({ format: 'pdf', scope: 'filtered', total: 0, noun: 'books' })).toBeNull();
  });

  it('a CSV over the limit names how many are left out', () => {
    const total = EXPORT_CSV_ROW_LIMIT + 41_230;
    expect(exportLimitNote({ format: 'csv', scope: 'all', total, noun: 'items' })).toBe(
      `This export has ${total.toLocaleString('en-US')} items. A CSV holds the first ${EXPORT_CSV_ROW_LIMIT.toLocaleString('en-US')}, so 41,230 will be left out. Narrow the filters to export the rest.`,
    );
  });

  it('Excel and PDF over 1,000 point to CSV', () => {
    const want =
      'This export has 41,230 books. An Excel or PDF file holds the first 1,000. Choose CSV to export all of them, or narrow the filters.';
    expect(exportLimitNote({ format: 'xlsx', scope: 'filtered', total: 41_230, noun: 'books' })).toBe(want);
    expect(exportLimitNote({ format: 'pdf', scope: 'all', total: 41_230, noun: 'books' })).toBe(want);
  });

  it('a selection over 1,000 in Excel or PDF says so in the selection words', () => {
    expect(exportLimitNote({ format: 'pdf', scope: 'selected', total: 3_000, noun: 'items' })).toBe(
      'You selected 3,000 items. An Excel or PDF file holds the first 1,000. Choose CSV to export all of them.',
    );
  });

  it('the file note for Excel and PDF', () => {
    expect(exportFileLimitNote(41_230, 'items')).toBe(
      'Showing the first 1,000 of 41,230 items. Export as CSV to get all of them.',
    );
  });
});

describe('the order note and the counts note', () => {
  it('a CSV past 10,000 rows is not in the list order, said once in plain words', async () => {
    const { exportOrderNote } = await import('./export-limits');
    expect(exportOrderNote({ format: 'csv', total: 10001 })).toBe("Past 10,000 rows the file is not in the list's order.");
    expect(exportOrderNote({ format: 'csv', total: 10000 })).toBeNull();
    expect(exportOrderNote({ format: 'xlsx', total: 50000 })).toBeNull();
  });
  it('the counts line says what each format holds', async () => {
    const { exportCountsNote } = await import('./export-limits');
    expect(exportCountsNote({ format: 'pdf', rows: 1000, total: 2500, noun: 'items' })).toBe(
      'The counts above are for the first 1,000 of 2,500 items.',
    );
    expect(exportCountsNote({ format: 'csv', rows: 1000, total: 2500, noun: 'items' })).toBe(
      'The counts above are for the first 1,000 of 2,500 items. The CSV holds all 2,500.',
    );
    expect(exportCountsNote({ format: 'csv', rows: 1000, total: 141230, noun: 'items' })).toBe(
      'The counts above are for the first 1,000 of 141,230 items. The CSV holds the first 100,000.',
    );
    expect(exportCountsNote({ format: 'csv', rows: 800, total: 800, noun: 'items' })).toBeNull();
  });
});
