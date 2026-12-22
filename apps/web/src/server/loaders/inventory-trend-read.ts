import type { TrendAggregateRow } from '@/server/services/lib/item-trends';

/**
 * The most (item, day) rows the Items and Books trend read takes in. One
 * active item has at most 14 (one per day of the window), so 50,000 rows cover
 * the movements of about 3,500 items at their busiest, and far more at the
 * lab's mix (about 3.4 rows an item). Past it the read FAILS rather than
 * answer part of the list: the pages then read the trend of the items they
 * show, live (getItemTrends), or show no trend.
 */
export const TREND_ROW_CEILING = 50_000;

/** The Data API answers at most this many rows to one request (supabase/config.toml max_rows). */
const TREND_PAGE_SIZE = 1000;

/** The read reached TREND_ROW_CEILING with more rows still to come. */
export class TrendReadIncomplete extends Error {
  constructor(ceiling: number) {
    super(`inventory-list trend-buckets read reached its ceiling of ${ceiling} rows`);
    this.name = 'TrendReadIncomplete';
  }
}

type PageAnswer = { data: unknown; error: { message: string } | null };

/**
 * Every row of the `inventory_trend_buckets` answer, read in pages of 1,000.
 *
 * The function takes only an organization and a window, so the read cannot be
 * narrowed to the items on screen; one request returned 1,000 rows and
 * dropped the rest with no message (docket F11, L54c). `readPage(from, to)`
 * must ask for the rows ordered by item_id then day_index (unique together),
 * so a page break never repeats or skips a row; the order is checked on the
 * way in and a violation fails the read. A failed page, a page that is not a
 * list, and a read past `ceiling` rows all throw: a partial answer is never
 * returned as if it were whole.
 */
export async function readAllTrendRows(
  readPage: (from: number, to: number) => PromiseLike<PageAnswer>,
  ceiling: number = TREND_ROW_CEILING,
): Promise<TrendAggregateRow[]> {
  const rows: TrendAggregateRow[] = [];
  for (let from = 0; ; from += TREND_PAGE_SIZE) {
    // One row past the ceiling is asked for, to know whether it cut anything.
    const to = Math.min(from + TREND_PAGE_SIZE, ceiling + 1) - 1;
    if (to < from) break;
    const { data, error } = await readPage(from, to);
    if (error) throw new Error(`inventory-list trend-buckets rpc failed: ${error.message}`);
    if (!Array.isArray(data)) {
      throw new Error('inventory-list trend-buckets rpc failed: the answer was not a list');
    }
    for (const row of data as TrendAggregateRow[]) {
      const last = rows[rows.length - 1];
      if (last && !isAfter(row, last)) {
        throw new Error('inventory-list trend-buckets rows came back out of order');
      }
      rows.push(row);
    }
    if (data.length < to - from + 1) break;
  }
  if (rows.length > ceiling) throw new TrendReadIncomplete(ceiling);
  return rows;
}

/** True when `row` sorts strictly after `last` by (item_id, day_index). */
function isAfter(row: TrendAggregateRow, last: TrendAggregateRow): boolean {
  if (row.item_id !== last.item_id) return row.item_id > last.item_id;
  return Number(row.day_index) > Number(last.day_index);
}
