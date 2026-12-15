import 'server-only';

import { reportError } from '@/lib/error-reporter';
import type { ServiceContext } from '@/server/services/context';
import { fetchAllRowsKeyset } from '@/server/services/lib/keyset-rows';
import { PAGE_SIZE } from '@/server/services/lib/paginate';

type PoLineRow = {
  id: string;
  item_id: string;
  quantity_ordered: number;
  quantity_received: number;
  unit_cost: number;
};

/**
 * Every line of every open purchase order in the snapshot.
 *
 * The snapshot reads each order with its lines embedded, and the data API cuts
 * an embedded list at 1,000 rows (max_rows) just as it cuts a plain read: an
 * order of 1,001 or more lines reached the phone with 1,000, and the phone
 * replaces its stored lines with what the snapshot says, so the rest could
 * not be received from the phone. An order whose embedded list is full may be
 * cut, so its lines are read again, page by page (keyset on the line's id).
 * Orders under 1,000 lines cost nothing extra. A failed page is an error: the
 * snapshot fails, the phone keeps what it had, and never takes a short list
 * as the order.
 *
 * Fix is in this web route, so no phone release is needed.
 */
export async function withEveryPoLine<P extends { id: string; items?: unknown }>(
  ctx: Pick<ServiceContext, 'supabase' | 'organizationId'>,
  pos: P[],
): Promise<{ pos: P[]; error: null } | { pos: null; error: { message: string } }> {
  const out: P[] = [];
  for (const po of pos) {
    const embedded = Array.isArray(po.items) ? (po.items as unknown[]) : [];
    if (embedded.length < PAGE_SIZE) {
      out.push(po);
      continue;
    }
    try {
      const items = await fetchAllRowsKeyset<PoLineRow>(
        'id',
        (after) => {
          const q = ctx.supabase
            .from('purchase_order_items')
            .select('id, item_id, quantity_ordered, quantity_received, unit_cost')
            .eq('organization_id', ctx.organizationId)
            .eq('purchase_order_id', po.id);
          return (after === null ? q : q.gt('id', after)).order('id', { ascending: true }).limit(PAGE_SIZE);
        },
        'purchase_order_items',
      );
      out.push({ ...po, items });
    } catch (e) {
      // The cause is reported here; the caller sees only the query's name.
      void reportError(e instanceof Error ? e : new Error(String(e)), {
        tag: 'mobile.snapshot.po_lines.read',
        organizationId: ctx.organizationId,
        extra: { purchaseOrderId: po.id },
      });
      return { pos: null, error: { message: 'purchase_order_items read failed' } };
    }
  }
  return { pos: out, error: null };
}
