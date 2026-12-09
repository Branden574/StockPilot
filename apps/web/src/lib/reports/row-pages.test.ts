import { describe, expect, it } from 'vitest';

import { REPORT_ROWS_PER_PAGE, clampReportPage, pageOfRows } from './row-pages';

describe('clampReportPage', () => {
  it('reads a whole page number and falls back to 1', () => {
    expect(clampReportPage('3')).toBe(3);
    expect(clampReportPage(undefined)).toBe(1);
    expect(clampReportPage('0')).toBe(1);
    expect(clampReportPage('-4')).toBe(1);
    expect(clampReportPage('abc')).toBe(1);
    expect(clampReportPage('2.9')).toBe(2);
  });
});

describe('pageOfRows', () => {
  const rows = Array.from({ length: 250 }, (_, i) => i);

  it('cuts one page and reports the totals', () => {
    const p = pageOfRows(rows, 2);
    expect(p.page).toBe(2);
    expect(p.total).toBe(250);
    expect(p.pageSize).toBe(REPORT_ROWS_PER_PAGE);
    expect(p.rows[0]).toBe(REPORT_ROWS_PER_PAGE);
    expect(p.rows).toHaveLength(REPORT_ROWS_PER_PAGE);
  });

  it('keeps a short last page', () => {
    expect(pageOfRows(rows, 3).rows).toHaveLength(50);
  });

  it('puts a page past the end on the last page', () => {
    const p = pageOfRows(rows, 99);
    expect(p.page).toBe(3);
    expect(p.rows).toHaveLength(50);
  });

  it('returns an empty first page for no rows', () => {
    const p = pageOfRows([], 5);
    expect(p).toMatchObject({ page: 1, total: 0, rows: [] });
  });
});
