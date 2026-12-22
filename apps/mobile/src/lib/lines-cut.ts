import { formatLineCount } from './po-import-lines';

/**
 * C16: WHAT THE PHONE DOES WITH A CUT LIST OF LINES.
 *
 * The snapshot sends at most the first 1,000 lines of an order or a count it
 * could not read in full, and marks that parent: `linesCut: true` and the exact
 * `lineCount` (apps/web snapshot route; line-reread.ts). Whole parents carry
 * neither.
 *
 * A pull used to treat the lines it carried as all of them: it deleted a
 * count's stored clean lines that the snapshot did not list (so the lines the
 * count screen had read online were trimmed again every minute) and replaced an
 * order's stored lines with the carried ones. For a marked parent the pull now
 * only upserts what it carries and deletes nothing.
 *
 * The total is kept with the count (cycle_counts.lines_total, NULL for a whole
 * list) so the screens that read the phone's copy can say it is partial. The
 * count screen's own read online is paged and whole (cycle-count-lines-fetch.ts),
 * and so is the order screen's (readPoLines): only the stored copy can be short.
 */

export interface LinesCutMark {
  linesCut?: unknown;
  lineCount?: unknown;
  lines: readonly unknown[];
}

/**
 * Whether the parent is marked, and its exact total when that is a whole
 * number above the lines carried. A mark without a usable total still stops
 * the pull from deleting; it just has no number to say.
 */
export function readLinesCut(p: LinesCutMark): { cut: boolean; total: number | null } {
  if (p.linesCut !== true) return { cut: false, total: null };
  const n = p.lineCount;
  const total = typeof n === 'number' && Number.isInteger(n) && n > p.lines.length ? n : null;
  return { cut: true, total };
}

/** Params: (total, or null for a whole list; count id). */
export const COUNT_LINES_TOTAL_SET_SQL = `update cycle_counts set lines_total = ? where id = ?`;

/** An order line of a marked order: written by its id, nothing deleted. */
export const PO_LINE_UPSERT_SQL = `
  insert into po_lines (id, po_id, item_id, qty_ordered, qty_received, unit_cost)
  values (?, ?, ?, ?, ?, ?)
  on conflict(id) do update set
    po_id        = excluded.po_id,
    item_id      = excluded.item_id,
    qty_ordered  = excluded.qty_ordered,
    qty_received = excluded.qty_received,
    unit_cost    = excluded.unit_cost`;

/**
 * Said when the phone holds fewer lines of a count than the count has; null
 * when it holds them all or the total is not known.
 */
export function partialCountSentence(stored: number, total: number | null): string | null {
  if (total === null || stored >= total) return null;
  return `This count has ${formatLineCount(total)} lines; this phone has ${formatLineCount(stored)} of them.`;
}

/**
 * The scan screen's answer to a code that matches no line it holds. With the
 * whole list it is `whole`, what the screen always said. A phone holding fewer
 * lines than the count has says so instead: the item may be among the others.
 */
export function scanNotInCountMessage(partial: string | null, whole: string): string {
  if (partial === null) return whole;
  return (
    `${partial} The item may be one of the others. ` +
    'Open the count with a connection to load all of its lines.'
  );
}

/** The Post confirm, when the screen's list is not the whole count. */
export const POST_PARTIAL_LINES_SENTENCE =
  'Lines that are not on this phone are applied only if they have been counted.';
