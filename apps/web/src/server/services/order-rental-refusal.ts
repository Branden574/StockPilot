import { ServiceError } from './context';

/**
 * An order with a rental line answers with its own sentence when the database
 * refuses it. Two refusals carry a hint and a JSON detail naming the first
 * rental item: `order_line_rental` (an order moves into approved or
 * pick_slip_generated) and `order_hold_rental` (stock is held for an order).
 * They are read by hint, never by message text, the way the order and return
 * refusals beside them are.
 *
 * ONE reader for both hints and ONE set of words, for every path that can
 * meet them (the order actions, the phone's order routes, the return
 * exchange paths). Which closing sentence is true depends on what the person
 * at that screen can do about it, so the caller names the screen:
 *  - 'order': the order's own screen, where a line can be removed;
 *  - 'replacement': an exchange replacement order, whose lines come from its
 *    return and cannot be removed on the order;
 *  - 'return': an RMA action that issues or changes a replacement, where the
 *    exchange line can be changed or declined.
 */

export const ORDER_RENTAL_HINTS: readonly string[] = ['order_line_rental', 'order_hold_rental'];

export type OrderRentalScreen = 'order' | 'replacement' | 'return';

/** The item named when the detail does not give a readable name. */
const UNNAMED_ITEM = 'One of the items';

const NEXT_STEP: Record<OrderRentalScreen, string> = {
  order: 'Remove it from the order, then try again.',
  replacement:
    "A replacement's items are changed from its return: change or cancel the replacement there, then try again.",
  return: 'Change or decline that exchange line, then try again.',
};

type RentalDbError = { hint?: string | null; details?: string | null; detail?: string | null } | null | undefined;

/** The refusal's hint when it is one of the two, else null. */
export function orderRentalHint(error: RentalDbError): string | null {
  const hint = (error?.hint ?? '').trim();
  return hint && ORDER_RENTAL_HINTS.includes(hint) ? hint : null;
}

/** The item name in the detail ({"item_id", "name"}), or null when it does not parse to a non-empty string. */
export function orderRentalItemName(error: RentalDbError): string | null {
  const raw = error?.details ?? error?.detail;
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as { name?: unknown } | null;
    const name = parsed && typeof parsed === 'object' ? parsed.name : null;
    return typeof name === 'string' && name.trim() !== '' ? name.trim() : null;
  } catch {
    return null;
  }
}

/** The one sentence for a rental line, for the named screen. */
export function orderRentalSentence(name: string | null, screen: OrderRentalScreen): string {
  return `${name ?? UNNAMED_ITEM} is a rental item and can't be on an order. ${NEXT_STEP[screen]}`;
}

/**
 * The refusal as a ServiceError (validation_error, the code the neighbouring
 * rental-item refusal uses: 400 with `details.reason` the hint), or null for
 * any other error, which the caller maps as before.
 */
export function orderRentalRefusal(error: RentalDbError, screen: OrderRentalScreen): ServiceError | null {
  const hint = orderRentalHint(error);
  if (!hint) return null;
  return new ServiceError('validation_error', orderRentalSentence(orderRentalItemName(error), screen), {
    reason: hint,
  });
}
