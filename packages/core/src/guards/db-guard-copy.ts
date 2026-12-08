/**
 * The database's own refusals that carry a hint (migration 0395, small fixes
 * slice 2), in the words the web and the phone both show.
 *
 * The web services map each hint to a ServiceError with one of these
 * sentences; the phone reaches every one of these actions through the API, so
 * it shows the service's sentence (the adjust, move, receive, count and order
 * screens all put the server's message on screen). Before 0395 the app
 * refused these cases itself and the database did not, so a hint normally
 * appears only when the two disagree for a moment: a status that changed
 * between the service's read and the call, a permission revoked mid-request,
 * or a raw call that skipped the service.
 *
 *   requester_pending_only (42501)  cancel_order_request: the person who
 *                                   placed the order cancels it only while it
 *                                   is pending approval.
 *   item_holds_stock       (23514)  an item with stock on record, or a
 *                                   holding, is never soft-deleted.
 *   permission             (42501)  a ledger function called without the
 *                                   permission the app checks first
 *                                   (distribute_bundle since 0415).
 */
import { err, type ActionResult } from '../types/action';
import { PERMISSION_META, type Permission } from '../constants/permissions';

export const ORDER_CANCEL_REQUESTER_PENDING_ONLY_COPY =
  'Only a pending order can be cancelled by the person who placed it. Ask someone who approves orders to cancel it.';

/**
 * The app's refusal of a change to an order by someone outside the order's
 * warehouse (L129a: the order update policy asks the same, so a raw write
 * matches no row). The order service says it for every change: approve, deny,
 * cancel (an approver's), notes, the pick slip, picking, staging, delivery,
 * adding or changing items, holding stock and the needed-by date. It names no
 * warehouse id, and it points to a manager: managers work in every warehouse,
 * while the person refused may not be able to see this one at all.
 */
export const ORDER_WAREHOUSE_WRITE_REFUSED_COPY =
  "This order is in a warehouse you don't work in, so you can't change it. Ask a manager.";

/**
 * The same check when the caller's own warehouse access could not be read (a
 * failed read is never treated as access): nothing was changed, and another
 * try may work. It claims no scope, so it is never false for someone acting in
 * a warehouse they do work in.
 */
export const ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY =
  "Your warehouse access couldn't be checked just now, so nothing was changed. Try again.";

/**
 * The warehouse access check's refusal (assertWarehouseAccess), for read and
 * write alike: the warehouse is not one the caller may use. It names no
 * warehouse id and no operation, and says who can change it and where. Many
 * screens show a refusal's own words (the count page, the phone's Unsent
 * work, Distribute kit), so these are the words a person reads.
 */
export const WAREHOUSE_ACCESS_REFUSED_COPY =
  "You don't have access to this warehouse. Ask an admin to add you to it on the Team page.";

/**
 * The database refuses the delete while the item has stock on record or a
 * non-zero holding on any location, so the sentence says exactly that. Moving
 * stock keeps it on the item, so a move is not offered.
 */
export const ITEM_HOLDS_STOCK_COPY =
  'This item still holds stock, so it cannot be deleted. It can be deleted once it has no stock on record and none on any location: adjust its stock to zero or write it off first.';

/**
 * The ledger actions 0395 gates (and distribute_bundle, gated by 0415), each
 * with the permission the app asks first.
 */
export type DbPermissionAction =
  | 'adjust'
  | 'transfer'
  | 'count_post'
  | 'receipt_post'
  | 'receipt_reverse'
  | 'kit_assemble'
  | 'kit_distribute';

const PERMISSION_ACTIONS: Record<DbPermissionAction, { lead: string; permission: Permission }> = {
  adjust: { lead: 'Adjusting stock', permission: 'stock:adjust' },
  transfer: { lead: 'Moving stock', permission: 'stock:transfer' },
  count_post: { lead: 'Posting a count', permission: 'stock:adjust' },
  receipt_post: { lead: 'Receiving stock', permission: 'stock:adjust' },
  receipt_reverse: { lead: 'Reversing a receipt', permission: 'stock:adjust' },
  kit_assemble: { lead: 'Assembling a kit', permission: 'bundles:manage' },
  kit_distribute: { lead: 'Distributing a kit', permission: 'bundles:distribute' },
};

/** The permission a gated ledger action needs (the one its service asserts). */
export function dbPermissionFor(action: DbPermissionAction): Permission {
  return PERMISSION_ACTIONS[action].permission;
}

/**
 * "Adjusting stock needs the Adjust on-hand permission. Ask an admin if you
 * need it." The permission is named as Settings > Roles names it.
 */
export function dbPermissionRefusedCopy(action: DbPermissionAction): string {
  const a = PERMISSION_ACTIONS[action];
  return `${a.lead} needs the ${PERMISSION_META[a.permission].label} permission. Ask an admin if you need it.`;
}

export type DbGuardHint = 'requester_pending_only' | 'item_holds_stock' | 'permission';

/**
 * Which 0395 refusal a PostgREST error is, or null for any other error. Keyed
 * on the SQLSTATE and the hint together: the message stays 'forbidden' on the
 * 42501s (so older mappings that only read the message still refuse), and a
 * hint alone could come from any function.
 */
export function dbGuardHint(
  error: { code?: string | null; hint?: string | null } | null | undefined,
): DbGuardHint | null {
  if (!error) return null;
  if (error.code === '42501' && (error.hint === 'requester_pending_only' || error.hint === 'permission')) {
    return error.hint;
  }
  if (error.code === '23514' && error.hint === 'item_holds_stock') return 'item_holds_stock';
  return null;
}

/**
 * What a person is told when an action is refused for a missing permission.
 * It names no permission. A thrown ServiceError keeps the name on its
 * `missingPermission` field for code and logs; it is never in the answer.
 */
export const PERMISSION_REFUSED_COPY = 'You do not have access to do that.';

/** An action result refused for a missing permission, in the plain sentence. */
export function permissionRefusedResult(): ActionResult<never> {
  return err('forbidden', PERMISSION_REFUSED_COPY);
}
