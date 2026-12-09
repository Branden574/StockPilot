import { type Permission, type Role } from '@stockpilot/core';

import { showPlaceOrder } from '../orders-list';

/**
 * "Start an order" on the Items select bar (F6-7): the web's bulk bar button,
 * which opens the storefront with the checked items in the cart. On the phone
 * the storefront opens in the warehouse it already has chosen, with
 * ?addItems=<id,id,...>; its own catalog is the authority on what can be
 * ordered there (an item it does not list is left out, said with startOrderLeftOutCopy). Who is offered it is showPlaceOrder: the Orders
 * module on and orders:request.
 */
export const START_ORDER_COPY = 'Start an order';

const PLAIN_ID = /^[A-Za-z0-9-]{1,64}$/;
/** An order draft holds far fewer lines than this; a longer pick is cut, not refused. */
export const START_ORDER_MAX_ITEMS = 200;

export function startOrderOffered(input: {
  role: Role | null;
  permissions: ReadonlySet<Permission> | undefined;
  enabledModules: ReadonlySet<string>;
}): boolean {
  return showPlaceOrder({
    role: input.role,
    permissions: input.permissions,
    ordersModuleEnabled: input.enabledModules.has('orders'),
  });
}

export function startOrderHref(itemIds: readonly string[]): string {
  return `/order/new?addItems=${encodeURIComponent(itemIds.slice(0, START_ORDER_MAX_ITEMS).join(','))}`;
}

/** The route param as distinct plain ids, in order; anything odd is dropped. */
export function parseAddItemsParam(raw: string | string[] | undefined): string[] {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (typeof v !== 'string') return [];
  const out: string[] = [];
  for (const part of v.split(',')) {
    if (PLAIN_ID.test(part) && !out.includes(part)) out.push(part);
    if (out.length >= START_ORDER_MAX_ITEMS) break;
  }
  return out;
}

export function startOrderPlan(
  itemIds: readonly string[],
  isOrderable: (itemId: string) => boolean,
): { add: string[]; leftOut: number } {
  const add = itemIds.filter((id) => isOrderable(id));
  return { add, leftOut: itemIds.length - add.length };
}

/** Same voice as core's orderAgainAddedCopy ("Added 3 items from SO-000007 to your cart."). */
export function startOrderAddedCopy(n: number): string {
  return `Added ${n} ${n === 1 ? 'item' : 'items'} to your cart.`;
}

/** What was left out: the picks the storefront's chosen warehouse does not list or cannot order. */
export function startOrderLeftOutCopy(n: number): string {
  return n === 1
    ? '1 item you picked cannot be ordered here, so it was left out of your cart.'
    : `${n} items you picked cannot be ordered here, so they were left out of your cart.`;
}
