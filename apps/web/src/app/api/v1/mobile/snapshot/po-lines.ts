import 'server-only';

import type { ServiceContext } from '@/server/services/context';
import { PAGE_SIZE } from '@/server/services/lib/paginate';

import { rereadFullParents, type RereadBudget } from './line-reread';

type PoLineRow = {
  id: string;
  item_id: string;
  quantity_ordered: number;
  quantity_received: number;
  unit_cost: number;
};

/**
 * Every line of every open purchase order in the snapshot, up to the re-read
 * limits (line-reread.ts).
 *
 * The snapshot reads each order with its lines embedded, and the data API cuts
 * an embedded list at 1,000 rows (max_rows) just as it cuts a plain read: an
 * order of 1,001 or more lines reached the phone with 1,000, and the phone
 * replaces its stored lines with what the snapshot says, so the rest could
 * not be received from the phone. An order whose embedded list is full is
 * counted, and read again page by page (keyset on the line's id) when it is
 * within the limits; an order beyond them keeps its first 1,000 lines and
 * carries `linesCut: true` and its exact `lineCount`. Orders under 1,000 lines
 * cost nothing extra. A failed count or page is an error: the snapshot fails,
 * the phone keeps what it had, and never takes a short list as the order.
 *
 * Fix is in this web route, so no phone release is needed.
 */
export function withEveryPoLine<P extends { id: string; items?: unknown }>(
  ctx: Pick<ServiceContext, 'supabase' | 'organizationId'>,
  pos: P[],
  budget: RereadBudget,
) {
  return rereadFullParents<P, PoLineRow>(
    ctx,
    pos,
    {
      listKey: 'items',
      table: 'purchase_order_items',
      count: (id) =>
        ctx.supabase
          .from('purchase_order_items')
          .select('id', { count: 'exact', head: true })
          .eq('purchase_order_id', id)
          .eq('organization_id', ctx.organizationId),
      page: (id, after) => {
        const q = ctx.supabase
          .from('purchase_order_items')
          .select('id, item_id, quantity_ordered, quantity_received, unit_cost')
          .eq('purchase_order_id', id)
          .eq('organization_id', ctx.organizationId);
        return (after === null ? q : q.gt('id', after)).order('id', { ascending: true }).limit(PAGE_SIZE);
      },
      tag: 'mobile.snapshot.po_lines.read',
      failure: 'purchase_order_items read failed',
      rowKey: 'id',
    },
    budget,
  ).then((r) => (r.error ? { pos: null, error: r.error } : { pos: r.parents, error: null }));
}
