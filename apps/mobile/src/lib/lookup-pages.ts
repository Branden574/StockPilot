import { fetchAllPages, IdBatchReadError, type PageBuilder } from './id-batches';

/**
 * The whole of one lookup list (categories, charters, tags), paged past the
 * server's 1,000-row answer cap, in the `{ data, error }` shape a single
 * Supabase read answers in, so a screen keeps the handling it already has.
 *
 * It never returns part of a list: a page that fails, a request that is
 * rejected, or a list too long to load gives `data: null` and the message,
 * exactly as a failed first read does. The builder's query must end in a
 * stable order that finishes on `id` and `.range(from, to)`.
 */
export async function readAllLookupPages<Row>(
  builder: PageBuilder<Row>,
): Promise<{ data: Row[] | null; error: { message: string } | null }> {
  try {
    return { data: await fetchAllPages<Row>(builder), error: null };
  } catch (e) {
    const message =
      e instanceof IdBatchReadError ? e.message : e instanceof Error ? e.message : String(e);
    return { data: null, error: { message } };
  }
}
