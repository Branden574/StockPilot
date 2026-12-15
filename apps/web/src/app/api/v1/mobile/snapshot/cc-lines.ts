import 'server-only';

import type { ServiceContext } from '@/server/services/context';
import { PAGE_SIZE } from '@/server/services/lib/paginate';

import { rereadFullParents, type RereadBudget } from './line-reread';

type CountLineRow = {
  id: string;
  item_id: string;
  expected_quantity: number;
  counted_quantity: number | null;
};

/**
 * Every line of every open cycle count in the snapshot, up to the re-read
 * limits (line-reread.ts).
 *
 * The snapshot reads each count with its lines embedded, and the data API cuts
 * an embedded list at 1,000 rows (max_rows): a count of 1,001 or more lines
 * reached the phone with 1,000, and the phone removes the clean stored lines
 * the snapshot does not carry, so the rest could not be found, scanned or
 * counted from the phone. A count whose embedded list is full is counted, and
 * read again page by page (keyset on the line's id) when it is within the
 * limits; a count beyond them keeps its first 1,000 lines and carries
 * `linesCut: true` and its exact `lineCount`.
 *
 * What the read is limited to is what the embedded read was: the count's id
 * (the counts passed in are the ones the caller's own read answered, already
 * narrowed to the organization, to in-progress and to the warehouses the
 * caller may read), through the caller's own client, so the row rules of the
 * lines apply to this read exactly as they did to the embedded one. The lines
 * table has no organization column; the count's id is its only key.
 *
 * Fix is in this web route, so no phone release is needed.
 */
export function withEveryCountLine<C extends { id: string; lines?: unknown }>(
  ctx: Pick<ServiceContext, 'supabase' | 'organizationId'>,
  counts: C[],
  budget: RereadBudget,
) {
  return rereadFullParents<C, CountLineRow>(
    ctx,
    counts,
    {
      listKey: 'lines',
      table: 'cycle_count_lines',
      count: (id) =>
        ctx.supabase
          .from('cycle_count_lines')
          .select('id', { count: 'exact', head: true })
          .eq('cycle_count_id', id),
      page: (id, after) => {
        const q = ctx.supabase
          .from('cycle_count_lines')
          .select('id, item_id, expected_quantity, counted_quantity')
          .eq('cycle_count_id', id);
        return (after === null ? q : q.gt('id', after)).order('id', { ascending: true }).limit(PAGE_SIZE);
      },
      tag: 'mobile.snapshot.count_lines.read',
      failure: 'cycle_count_lines read failed',
      rowKey: 'id',
    },
    budget,
  ).then((r) => (r.error ? { counts: null, error: r.error } : { counts: r.parents, error: null }));
}
