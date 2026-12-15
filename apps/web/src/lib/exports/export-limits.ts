/**
 * What an items export holds, said in one place for the routes that enforce it
 * and the dialog that tells the person before they download. Plain TypeScript
 * (neither 'use client' nor 'server-only') so both sides import it.
 */

/** Rows a CSV holds. Past it the file ends with a line that says so. */
export const EXPORT_CSV_ROW_LIMIT = 100_000;

/** Rows up to which a file follows the list's order: the order is planned
 *  first and the rows are held in memory while they are put in it. Past it the
 *  file is streamed in id order. */
export const EXPORT_SORTED_ROW_LIMIT = 10_000;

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

/** A count as the dialog writes it everywhere: thousands separators. */
export const formatCount = n;

/** The rows a file of this format holds when the view has `total` rows. */
export function exportFileRows(format: 'csv' | 'xlsx' | 'pdf', total: number): number {
  return Math.min(total, format === 'csv' ? EXPORT_CSV_ROW_LIMIT : EXPORT_FILE_ROW_LIMIT);
}

/** Said under the format cards when a CSV is past EXPORT_SORTED_ROW_LIMIT rows. */
export function exportOrderNote(input: { format: 'csv' | 'xlsx' | 'pdf'; total: number }): string | null {
  if (input.format !== 'csv' || input.total <= EXPORT_SORTED_ROW_LIMIT) return null;
  return `Past ${n(EXPORT_SORTED_ROW_LIMIT)} rows the file is not in the list's order.`;
}

/**
 * The line under the preview's counts when the sample read is smaller than the
 * view. A CSV says what the file holds too, so the counts do not read as its
 * limit.
 */
export function exportCountsNote(input: {
  format: 'csv' | 'xlsx' | 'pdf';
  rows: number;
  total: number;
  noun: ExportNoun;
}): string | null {
  const { format, rows, total, noun } = input;
  if (rows >= total) return null;
  const base = `The counts above are for the first ${n(rows)} of ${n(total)} ${noun}.`;
  if (format !== 'csv') return base;
  return total <= EXPORT_CSV_ROW_LIMIT
    ? `${base} The CSV holds all ${n(total)}.`
    : `${base} The CSV holds the first ${n(EXPORT_CSV_ROW_LIMIT)}.`;
}
