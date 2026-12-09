/**
 * Paging for the report tables that are drawn from a full, already-computed
 * list (Velocity classes, Dead stock). The report's figures are computed over
 * every row; only the table below them is cut to one page, so the page stays
 * fast to render with thousands of items. The CSV and PDF downloads are built
 * by their own routes and still carry every row.
 */

/** Rows drawn per page. A test render of 5,000 rows took about two seconds; 200 took about 0.1. */
export const REPORT_ROWS_PER_PAGE = 100;

/** The `page` search param as a whole number of at least 1. */
export function clampReportPage(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.floor(n);
}

/** One page of `rows`; a page past the end becomes the last page. */
export function pageOfRows<T>(
  rows: readonly T[],
  requestedPage: number,
  pageSize: number = REPORT_ROWS_PER_PAGE,
): { rows: T[]; page: number; total: number; pageSize: number } {
  const total = rows.length;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(1, requestedPage), lastPage);
  return {
    rows: rows.slice((page - 1) * pageSize, page * pageSize),
    page,
    total,
    pageSize,
  };
}
