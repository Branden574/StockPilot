/**
 * THE IMPORT REVIEW'S LINES, IN PAGES (finding F9).
 *
 * The screen read `.limit(500)` and printed "LINES 500" from the array
 * length, so an invoice of 501 lines or more looked complete at 500. Now the
 * first read also asks for the exact count, the LINES figure is that count,
 * and the rest is read on request, 500 lines at a time.
 *
 * PAGING BY LINE NUMBER, not by offset: (po_import_id, line_number) is unique
 * (0010_po_imports.sql), so `line_number > last shown`, in line_number order,
 * can neither repeat a line nor skip one, even if the import changes between
 * pages. appendLinePage also drops a line already shown, so a repeated page
 * changes nothing.
 *
 * The sentence is in the vocabulary of list-cut-short.ts ("Showing the first
 * N ..."). Pure and platform-free.
 */

/** Lines per read: the number the screen always read, below the server's 1,000-row cap. */
export const PO_IMPORT_LINES_PAGE = 500;

interface NumberedLine {
  readonly id: string;
  readonly line_number: number;
}

/** 1,203, the same on every engine. The LINES figure and the sentence both use it. */
export function formatLineCount(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** The line number the next page starts after; null before any line is shown. */
export function lineCursor(shown: readonly NumberedLine[]): number | null {
  const last = shown[shown.length - 1];
  return last ? last.line_number : null;
}

/** The shown lines plus the page's lines not already shown, in line order.
 *  The same array back when the page adds nothing. */
export function appendLinePage<T extends NumberedLine>(shown: readonly T[], page: readonly T[]): T[] {
  const have = new Set(shown.map((l) => l.id));
  const added = page.filter((l) => !have.has(l.id));
  if (added.length === 0) return shown as T[];
  return [...shown, ...added].sort((a, b) => a.line_number - b.line_number);
}

/**
 * Whether the import has lines not shown yet. With the exact count: fewer
 * shown than counted. Without it (the count did not come back): a last page
 * that was full may be followed by more; a short one was the end.
 */
export function moreLinesExist(input: {
  total: number | null;
  shown: number;
  lastPageSize: number;
}): boolean {
  if (input.total !== null) return input.shown < input.total;
  return input.lastPageSize >= PO_IMPORT_LINES_PAGE;
}

/** Said under the lines when some are not shown yet; null otherwise. */
export function linesCutSentence(shown: number, total: number | null): string | null {
  if (total === null || shown >= total) return null;
  return `Showing the first ${formatLineCount(shown)} of ${formatLineCount(total)} lines.`;
}

/** The button that reads the next page. */
export function showMoreLabel(shown: number, total: number | null): string {
  const left = total === null ? PO_IMPORT_LINES_PAGE : Math.max(1, total - shown);
  const n = Math.min(PO_IMPORT_LINES_PAGE, left);
  return n === 1 ? 'Show 1 more line' : `Show ${formatLineCount(n)} more lines`;
}
