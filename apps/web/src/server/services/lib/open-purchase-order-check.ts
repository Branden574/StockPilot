import 'server-only';

import {
  everyOpenPurchaseOrderAcknowledged,
  type OpenPurchaseOrderForItem,
  OPEN_PURCHASE_ORDER_WARNING,
  openPurchaseOrderWarningMessage,
} from '@stockpilot/core';

import { ServiceError, type ServiceContext } from '../context';
import { openPurchaseOrdersForItem } from './open-purchase-orders-for-item';

/**
 * THE OPEN PURCHASE ORDER CHECK BEFORE A BY-HAND ADD, shared by the two
 * callers that add stock by hand: InventoryService.adjustStockByHand (the web
 * Adjust stock dialog and the phone) and the assistant's adjustStock tool
 * (lib/ai/tools.ts). Run it as adjustStock's `beforeWrite`, for a quantity
 * going UP only.
 *
 * When the item is on an open purchase order this member may open
 * (openPurchaseOrdersForItem), the add is refused with a `conflict` carrying
 * the orders (details.reason open_purchase_order) unless
 * `acknowledged` names every order the warning would name now (core
 * everyOpenPurchaseOrderAcknowledged). `acknowledged` is the ids sent, or a
 * function that turns the orders found by this one read into the ids the
 * caller acknowledged (the assistant names orders by number). A member who cannot see purchase
 * orders gets no warning and no hint. A check that could not be made does not
 * stop the add.
 *
 * What happened is written into `record` (the audit row's
 * extra.manual_entry): `open_po_check`, and after an acknowledged warning the
 * orders it named (`open_purchase_order_ids`).
 */
export async function checkOpenPurchaseOrdersBeforeAdd(
  ctx: ServiceContext,
  itemId: string,
  acknowledged:
    | readonly string[]
    | null
    | undefined
    | ((found: readonly OpenPurchaseOrderForItem[]) => readonly string[]),
  record: Record<string, unknown>,
): Promise<void> {
  const found = await openPurchaseOrdersForItem(ctx, itemId);
  if (found.kind === 'failed') {
    // Already reported by the lookup; the add goes ahead.
    record.open_po_check = 'check_failed';
    return;
  }
  if (found.kind === 'not_checked') {
    record.open_po_check = 'not_checked_no_access';
    return;
  }
  if (!found.warning) {
    record.open_po_check = 'none_found';
    return;
  }
  // Acknowledged only when every order the warning names now was among those
  // shown (the ids sent back). A new order since, or a request that never met
  // the warning, gets the warning again with the current list, and nothing is
  // written. The ids sent are only compared with what this member's own read
  // found.
  const acknowledgedIds =
    typeof acknowledged === 'function'
      ? acknowledged(found.warning.purchaseOrders)
      : acknowledged;
  if (!everyOpenPurchaseOrderAcknowledged(found.warning.purchaseOrders, acknowledgedIds)) {
    throw new ServiceError(
      'conflict',
      openPurchaseOrderWarningMessage(found.warning.purchaseOrders),
      {
        reason: OPEN_PURCHASE_ORDER_WARNING,
        purchaseOrders: found.warning.purchaseOrders,
        canReceive: found.warning.canReceive,
      },
    );
  }
  record.open_po_check = 'warning_shown_added_anyway';
  record.open_purchase_order_ids = found.warning.purchaseOrders.map((p) => p.id);
}
