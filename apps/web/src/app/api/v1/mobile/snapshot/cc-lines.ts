import 'server-only';

import { reportError } from '@/lib/error-reporter';
import type { ServiceContext } from '@/server/services/context';
import { fetchAllRowsKeyset } from '@/server/services/lib/keyset-rows';
import { PAGE_SIZE } from '@/server/services/lib/paginate';

type CountLineRow = {
  id: string;
  item_id: string;
  expected_quantity: number;
  counted_quantity: number | null;
};

/**
 * Every line of every open cycle count in the snapshot.
 *
 * The snapshot reads each count with its lines embedded, and the data API cuts
 * an embedded list at 1,000 rows (max_rows) just as it cuts a plain read: a
 * count of 1,001 or more lines reached the phone with 1,000, and the phone
 * removes the clean stored lines the snapshot does not carry, so the rest
 * could not be found, scanned or counted from the phone. A count whose
 * embedded list is full may be cut, so its lines are read again, page by page
 * (keyset on the line's id). Counts under 1,000 lines cost nothing extra. A
 * failed page is an error: the snapshot fails, the phone keeps what it had,
 * and never takes a short list as the count.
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
export async function withEveryCountLine<C extends { id: string; lines?: unknown }>(
  ctx: Pick<ServiceContext, 'supabase' | 'organizationId'>,
  counts: C[],
): Promise<{ counts: C[]; error: null } | { counts: null; error: { message: string } }> {
  const out: C[] = [];
  for (const count of counts) {
    const embedded = Array.isArray(count.lines) ? (count.lines as unknown[]) : [];
    if (embedded.length < PAGE_SIZE) {
      out.push(count);
      continue;
    }
    try {
      const lines = await fetchAllRowsKeyset<CountLineRow>(
        'id',
        (after) => {
          const q = ctx.supabase
            .from('cycle_count_lines')
            .select('id, item_id, expected_quantity, counted_quantity')
            .eq('cycle_count_id', count.id);
          return (after === null ? q : q.gt('id', after)).order('id', { ascending: true }).limit(PAGE_SIZE);
        },
        'cycle_count_lines',
      );
      out.push({ ...count, lines });
    } catch (e) {
      // The cause is reported here; the caller sees only the query's name.
      void reportError(e instanceof Error ? e : new Error(String(e)), {
        tag: 'mobile.snapshot.count_lines.read',
        organizationId: ctx.organizationId,
        extra: { cycleCountId: count.id },
      });
      return { counts: null, error: { message: 'cycle_count_lines read failed' } };
    }
  }
  return { counts: out, error: null };
}
