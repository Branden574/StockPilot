/**
 * "Order this item" on the item screen and the "Order supplies" card on Home
 * (F6-2). Both open the storefront (/order/new) with ?addItem=<id>; the
 * storefront adds one of that item once its catalog is read, when the item is
 * orderable now (never a second rule: the catalog's own notOrderable set), and
 * otherwise says it was not added. Who is offered either entry is
 * lib/orders-list.ts showPlaceOrder: the Orders module on and orders:request.
 */
export const ORDER_THIS_ITEM_COPY = 'Order this item';
export const ORDER_SUPPLIES_COPY = 'Order supplies';

const PLAIN_ID = /^[A-Za-z0-9-]{1,64}$/;

export function orderThisItemHref(itemId: string): string {
  return `/order/new?addItem=${encodeURIComponent(itemId)}`;
}

/** The route param as a plain id, or null (an absent, empty or odd value adds nothing). */
export function parseAddItemParam(raw: string | string[] | undefined): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' && PLAIN_ID.test(v) ? v : null;
}

/** The sentence recorded for F6-5 (scan to add); an item kept in another warehouse is "cannot be ordered here". */
export function orderThisItemNotOrderableCopy(): string {
  return 'That item cannot be ordered here.';
}

export function orderThisItemPlan(
  itemId: string,
  isOrderable: (itemId: string) => boolean,
): { add: boolean; note: string | null } {
  return isOrderable(itemId) ? { add: true, note: null } : { add: false, note: orderThisItemNotOrderableCopy() };
}
