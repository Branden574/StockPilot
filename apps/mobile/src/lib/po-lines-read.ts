/**
 * EVERY LINE OF ONE PURCHASE ORDER, for the receive screen.
 *
 * The screen read the lines with one unpaged select, and the data API answers
 * at most 1,000 rows (supabase/config.toml max_rows), so an order of more
 * lines showed 1,000 with no word. The screen needs the WHOLE list to say what
 * it says (whether anything is left to receive, the size runs, the scan lookup,
 * the receipt it posts), so the lines are read page by page, in id order, to
 * the end, never shown part by part. A page that fails, or an order past the
 * pager's ceiling (id-batches MAX_PAGES_PER_BATCH pages), is a failure with
 * words: the caller shows its load error, never a short list as the order.
 *
 * Pure: the screen passes `supabase` in. Do not import ./supabase here.
 */
import { fetchAllPages, idReadSelect, readErrorMessage, type IdReadClient } from './id-batches';

export const PO_LINE_COLUMNS = `id, item_id, quantity_ordered, quantity_received, unit_cost,
           item:inventory_items!item_id (id, sku, name, barcode, group_id, variant_size)`;

export type PoLinesRead =
  | { ok: true; lines: unknown[] }
  | { ok: false; message: string };

export async function readPoLines(client: IdReadClient, poId: string): Promise<PoLinesRead> {
  try {
    const lines = await fetchAllPages<unknown>(
      (from, to) =>
        idReadSelect(client, 'purchase_order_items', PO_LINE_COLUMNS)
          .eq('purchase_order_id', poId)
          .order('id', { ascending: true })
          .range(from, to),
    );
    return { ok: true, lines };
  } catch (err) {
    const message = err instanceof Error && err.message ? err.message : readErrorMessage({}, null);
    return { ok: false, message };
  }
}
