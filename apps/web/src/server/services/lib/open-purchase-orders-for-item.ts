import 'server-only';

import { reportError } from '@/lib/error-reporter';
import { OVERDUE_PO_STATUSES } from '@/lib/purchase-orders/tabs';

import {
  can,
  canPostReceipt,
  OPEN_PURCHASE_ORDER_WARNING_MAX,
  type OpenPurchaseOrderForItem,
  type OpenPurchaseOrderWarning,
} from '@stockpilot/core';

import { isModuleEnabled, type ServiceContext } from '../context';

/**
 * THE OPEN PURCHASE ORDERS AN ITEM IS ON, FOR THE BY-HAND ADD WARNING
 * (InventoryService.adjustStockByHand; core manual-stock-reason.ts).
 *
 * OPEN means a delivery can still be received on it: the order is in one of
 * the three statuses post_receipt_v2 accepts (expected_inbound, ordered,
 * partially_received: OVERDUE_PO_STATUSES, "receivable and not yet fully
 * received"), and the item's line has received less than it ordered. A draft
 * cannot be received, so it is not a delivery that could be entered twice;
 * received and cancelled orders are closed.
 *
 * WHO SEES IT. Only a member who may open the order: the purchase_orders
 * module is on and the member holds purchase_orders:read (asked here, before
 * anything is read), and the order passes purchase_orders_select (0322: that
 * permission, and below manager the order's warehouse), which the INNER join
 * applies row by row. The line table alone is readable by every member
 * (purchase_order_items_select, 0140), so the header is always joined: a line
 * whose order the member cannot see never comes back. Anyone else gets
 * nothing, so neither the warning nor its absence says anything about orders.
 *
 * COST. One indexed read (purchase_order_items_item_idx on item_id, 0139),
 * with the order and supplier embedded in the same statement.
 *
 * Never throws: a read that fails is reported here (tag
 * `inventory.adjust_by_hand.open_po_check`) and answered as `failed`, and the
 * caller decides (the add is not stopped by a warning it could not check).
 * The error itself never leaves this function.
 */

/** The report tag of a check that could not be made. */
export const OPEN_PO_CHECK_REPORT_TAG = 'inventory.adjust_by_hand.open_po_check';

function checkFailed(cause: unknown): { kind: 'failed' } {
  void reportError(cause, { tag: OPEN_PO_CHECK_REPORT_TAG, level: 'warning' });
  return { kind: 'failed' };
}

export type OpenPurchaseOrderLookup =
  /** The member may not see purchase orders here: nothing was read. */
  | { kind: 'not_checked' }
  /** Read; null when the item is on no open order this member may see. */
  | { kind: 'checked'; warning: OpenPurchaseOrderWarning | null }
  /** The read (or the module check) failed; already reported. */
  | { kind: 'failed' };

/** Lines read at most: one item's lines on receivable orders, far above any real case. */
export const OPEN_PO_LINE_READ_LIMIT = 50;

type LineRow = {
  purchase_order_id: string;
  quantity_ordered: number | string | null;
  quantity_received: number | string | null;
  purchase_orders: {
    id: string;
    po_number: string | null;
    status: string;
    suppliers: { name: string | null } | { name: string | null }[] | null;
  } | null;
};

export async function openPurchaseOrdersForItem(
  ctx: ServiceContext,
  itemId: string,
): Promise<OpenPurchaseOrderLookup> {
  let allowed: boolean;
  try {
    allowed = isModuleEnabled(ctx, 'purchase_orders') && can(ctx, 'purchase_orders:read');
  } catch (cause) {
    // The module state could not be read: unknown, never "off".
    return checkFailed(cause);
  }
  if (!allowed) return { kind: 'not_checked' };

  let rows: LineRow[];
  try {
    const res = await ctx.supabase
      .from('purchase_order_items')
      .select(
        'purchase_order_id, quantity_ordered, quantity_received, purchase_orders!inner(id, po_number, status, suppliers!supplier_id(name))',
      )
      .eq('organization_id', ctx.organizationId)
      .eq('item_id', itemId)
      // in-list-bound: the three receivable statuses, a fixed list.
      .in('purchase_orders.status', [...OVERDUE_PO_STATUSES])
      .limit(OPEN_PO_LINE_READ_LIMIT);
    if (res.error) return checkFailed(res.error);
    rows = (res.data ?? []) as unknown as LineRow[];
  } catch (cause) {
    return checkFailed(cause);
  }

  const byOrder = new Map<string, OpenPurchaseOrderForItem>();
  for (const r of rows) {
    const po = r.purchase_orders;
    if (!po || !(OVERDUE_PO_STATUSES as readonly string[]).includes(po.status)) continue;
    const remaining = Number(r.quantity_ordered ?? 0) - Number(r.quantity_received ?? 0);
    if (!(remaining > 0)) continue;
    const supplier = Array.isArray(po.suppliers) ? po.suppliers[0] : po.suppliers;
    const seen = byOrder.get(po.id);
    if (seen) {
      seen.quantityExpected += remaining;
      continue;
    }
    byOrder.set(po.id, {
      id: po.id,
      poNumber: (po.po_number ?? '').trim() || 'Purchase order',
      supplierName: supplier?.name?.trim() || null,
      quantityExpected: remaining,
    });
  }
  if (byOrder.size === 0) return { kind: 'checked', warning: null };

  const purchaseOrders = [...byOrder.values()]
    .sort((a, b) => a.poNumber.localeCompare(b.poNumber, undefined, { numeric: true }))
    .slice(0, OPEN_PURCHASE_ORDER_WARNING_MAX);
  return { kind: 'checked', warning: { purchaseOrders, canReceive: canPostReceipt(ctx) } };
}
