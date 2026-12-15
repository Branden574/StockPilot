/**
 * What an items export holds, said in one place for the routes that enforce it
 * and the dialog that tells the person before they download. Plain TypeScript
 * (neither 'use client' nor 'server-only') so both sides import it.
 */

/** Rows a CSV holds. Past it the file ends with a line that says so. */
export const EXPORT_CSV_ROW_LIMIT = 100_000;

/** Rows an Excel or PDF file holds: both are built whole, in memory. */
export const EXPORT_FILE_ROW_LIMIT = 1_000;

/** Rows read from the database for one page of a streamed export. This is the
 *  API's own page size (supabase/config.toml max_rows), so every page returns
 *  in full. */
export const EXPORT_PAGE_SIZE = 1_000;

/** How long a streamed export may read before it stops and says so. The
 *  route's own budget (maxDuration) is 300 seconds. */
export const EXPORT_DEADLINE_MS = 240_000;

const n = (value: number): string => value.toLocaleString('en-US');

export type ExportNoun = 'items' | 'books';

/**
 * The sentence the export dialog shows before the download when the set is
 * bigger than the chosen format holds, or null when it fits.
 */
export function exportLimitNote(input: {
  format: 'csv' | 'xlsx' | 'pdf';
  scope: 'selected' | 'filtered' | 'all';
  total: number;
  noun: ExportNoun;
}): string | null {
  const { format, scope, total, noun } = input;
  if (format === 'csv') {
    if (total <= EXPORT_CSV_ROW_LIMIT) return null;
    return `This export has ${n(total)} ${noun}. A CSV holds the first ${n(EXPORT_CSV_ROW_LIMIT)}, so ${n(total - EXPORT_CSV_ROW_LIMIT)} will be left out. Narrow the filters to export the rest.`;
  }
  if (total <= EXPORT_FILE_ROW_LIMIT) return null;
  if (scope === 'selected') {
    return `You selected ${n(total)} ${noun}. An Excel or PDF file holds the first ${n(EXPORT_FILE_ROW_LIMIT)}. Choose CSV to export all of them.`;
  }
  return `This export has ${n(total)} ${noun}. An Excel or PDF file holds the first ${n(EXPORT_FILE_ROW_LIMIT)}. Choose CSV to export all of them, or narrow the filters.`;
}

/** The line inside an Excel or PDF file that holds only its first rows. */
export function exportFileLimitNote(total: number, noun: ExportNoun): string {
  return `Showing the first ${n(EXPORT_FILE_ROW_LIMIT)} of ${n(total)} ${noun}. Export as CSV to get all of them.`;
}
