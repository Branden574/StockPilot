/**
 * A cheap check that a rendered count sheet has at least as many pages as its
 * rows can possibly fit on (N84).
 *
 * react-pdf can lay a long table out wrongly without saying anything: the rows
 * pile onto one page and print off the paper (see CC_ROWS_PER_CHUNK in
 * cycle-count.tsx). The sheet is chunked so that no longer happens, but a
 * silent wrong sheet is the failure that costs a warehouse a miscount, so the
 * route also checks the page count before it sends the file.
 *
 * The check is a floor, never an estimate: every row is at least
 * COUNT_SHEET_ROW_MIN_HEIGHT_PT tall (its minHeight), and a LETTER page is
 * 792 pt tall, so N rows cannot fit on fewer than N x 22 / 792 pages whatever
 * their text, headers or footers. A correct sheet therefore never trips it,
 * and a collapsed one (3 or 4 pages for 1,000 rows) always does.
 */

/** The shortest a printed row can be: the row View's minHeight. */
export const COUNT_SHEET_ROW_MIN_HEIGHT_PT = 22;

const LETTER_PAGE_HEIGHT_PT = 792;

/** The fewest pages `rowCount` rows can print on. At least 1. */
export function countSheetMinPages(rowCount: number): number {
  return Math.max(
    1,
    Math.ceil((Math.max(0, rowCount) * COUNT_SHEET_ROW_MIN_HEIGHT_PT) / LETTER_PAGE_HEIGHT_PT),
  );
}

/** How many pages a PDF made by react-pdf holds: its `/Type /Page` objects
 *  (the `/Type /Pages` tree root is not one). */
export function pdfPageCount(pdf: Uint8Array): number {
  return (
    Buffer.from(pdf)
      .toString('latin1')
      .match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []
  ).length;
}
