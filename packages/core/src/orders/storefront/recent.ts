/**
 * RECENT ITEMS AND ORDER AGAIN (phone ordering phase 2, F6-1). Pure.
 *
 * The person's own recent orders, as the storefront reads them (the orders
 * they placed, plus the ones placed for them), become two things: a list of
 * the last 20 distinct items, and a one-press way to put an earlier order's
 * lines back in the cart. Which items are orderable NOW is decided by the
 * caller (the storefront catalog it already holds), never here.
 */

/** One earlier order and what it asked for. */
export interface RecentOrder {
  id: string;
  orderNumber: number | null;
  /** ISO timestamp the order was created. */
  createdAt: string;
  lines: ReadonlyArray<{ itemId: string; quantity: number }>;
  /** This person placed it (a submission of theirs), not just received it. Read by the identical-order check. */
  placedByMe?: boolean;
  /** How it was to be fulfilled. Read by the method default. */
  fulfillmentType?: 'pickup' | 'delivery' | null;
}

export interface RecentItem {
  itemId: string;
  /** The quantity on the most recent order that had the item. */
  quantity: number;
  lastOrderedAt: string;
}

/** How many distinct items "Recent items" lists. */
export const RECENT_ITEMS_LIMIT = 20;
/** How many earlier orders the storefront offers "Order again" for. */
export const ORDER_AGAIN_SHOWN = 3;

function usable(quantity: number): boolean {
  return Number.isFinite(quantity) && quantity > 0;
}

/** Distinct items, newest order first, at most RECENT_ITEMS_LIMIT. */
export function recentItemsFrom(orders: readonly RecentOrder[]): RecentItem[] {
  const newestFirst = [...orders].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  const seen = new Set<string>();
  const out: RecentItem[] = [];
  for (const o of newestFirst) {
    for (const l of o.lines) {
      if (!usable(l.quantity) || seen.has(l.itemId)) continue;
      seen.add(l.itemId);
      out.push({ itemId: l.itemId, quantity: l.quantity, lastOrderedAt: o.createdAt });
      if (out.length === RECENT_ITEMS_LIMIT) return out;
    }
  }
  return out;
}

export interface OrderAgainPlan {
  add: Array<{ itemId: string; quantity: number }>;
  /** Lines of the old order that cannot be ordered now. */
  leftOut: number;
}

/**
 * The lines to put in the cart at their OLD quantities, and how many lines
 * could not go. Nothing is clamped or changed: a line the stock no longer
 * covers is shown by the cart as it is for any other line.
 */
export function orderAgainPlan(order: RecentOrder, isOrderable: (itemId: string) => boolean): OrderAgainPlan {
  const add = new Map<string, number>();
  let leftOut = 0;
  for (const l of order.lines) {
    if (!usable(l.quantity)) continue;
    if (!isOrderable(l.itemId)) {
      leftOut += 1;
      continue;
    }
    add.set(l.itemId, (add.get(l.itemId) ?? 0) + l.quantity);
  }
  return { add: [...add].map(([itemId, quantity]) => ({ itemId, quantity })), leftOut };
}

// Words. Each sentence is recorded in DECISIONS-MADE-2026-12-08.md (F6-1).
export const RECENT_ITEMS_TITLE_COPY = 'Recent items';
export const RECENT_ITEMS_SUBTITLE_COPY = 'Items from your recent orders.';
export const ORDER_AGAIN_TITLE_COPY = 'Order again';
export const ORDER_AGAIN_SUBTITLE_COPY = 'Add the items from an earlier order to your cart.';

function items(n: number): string {
  return `${n} ${n === 1 ? 'item' : 'items'}`;
}

/** "1 item from that order is not available ..." */
export function orderAgainLeftOutCopy(n: number): string {
  return n === 1
    ? `${items(n)} from that order is not available to order now, so it was left out of your cart.`
    : `${items(n)} from that order are not available to order now, so they were left out of your cart.`;
}

/** "Added 3 items from SO-000007 to your cart." */
export function orderAgainAddedCopy(orderLabel: string, n: number): string {
  return `Added ${items(n)} from ${orderLabel} to your cart.`;
}

/** The window the identical-order check looks back over. */
export const SAME_ORDER_WINDOW_MS = 24 * 60 * 60 * 1000;

function quantitiesByItem(lines: ReadonlyArray<{ itemId: string; quantity: number }>): Map<string, number> {
  const m = new Map<string, number>();
  for (const l of lines) if (usable(l.quantity)) m.set(l.itemId, (m.get(l.itemId) ?? 0) + l.quantity);
  return m;
}

/**
 * The soft identical-order check (F6-3): an order this person PLACED in this
 * warehouse (the caller reads only this warehouse's) in the last 24 hours with
 * exactly the cart's lines and quantities. The newest such order, or null.
 * Soft on purpose: it only asks; the submission key already stops true
 * duplicates.
 */
export function sameOrderCheck(input: {
  cartLines: ReadonlyArray<{ itemId: string; quantity: number }>;
  orders: readonly RecentOrder[];
  now: number;
}): { orderId: string; placedAt: number } | null {
  const want = quantitiesByItem(input.cartLines);
  if (want.size === 0) return null;
  const newestFirst = [...input.orders].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  for (const o of newestFirst) {
    if (o.placedByMe !== true) continue;
    const placedAt = Date.parse(o.createdAt);
    if (!Number.isFinite(placedAt) || placedAt > input.now || input.now - placedAt > SAME_ORDER_WINDOW_MS) continue;
    const have = quantitiesByItem(o.lines);
    if (have.size !== want.size) continue;
    let same = true;
    for (const [id, q] of want) if (have.get(id) !== q) same = false;
    if (same) return { orderId: o.id, placedAt };
  }
  return null;
}

/** The method of the person's newest order in the warehouse; Pickup when there is none. */
export function lastOrderMethod(orders: readonly RecentOrder[]): 'pickup' | 'delivery' {
  const newest = [...orders]
    .filter((o) => o.fulfillmentType === 'pickup' || o.fulfillmentType === 'delivery')
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))[0];
  return newest?.fulfillmentType === 'delivery' ? 'delivery' : 'pickup';
}

// Words. Each is recorded in DECISIONS-MADE-2026-12-08.md (F6-3); the plan (FEATURES-PLAN F6.4) writes them.
export function sameOrderCopy(timeLabel: string): string {
  return `You placed the same order at ${timeLabel}. Place it again?`;
}
export const SAME_ORDER_PLACE_AGAIN_COPY = 'Place again';
export const SAME_ORDER_GO_BACK_COPY = 'Go back';
