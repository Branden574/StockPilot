import { ServiceError } from './context';

/**
 * An order with a rental line answers with its own sentence when the database
 * refuses it. Two refusals carry a hint and a JSON detail holding only the id of
 * the first rental item: `order_line_rental` (an order moves into approved or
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

/** The name used when the caller's own read finds no name for the item. */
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The item id the detail carries ({"item_id"}), or null when it is absent or
 * not a well-formed uuid. The detail carries nothing else that is read: the
 * name comes from a read the caller makes as themselves.
 */
export function orderRentalItemId(error: RentalDbError): string | null {
  const raw = error?.details ?? error?.detail;
  if (typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as { item_id?: unknown } | null;
    const id = parsed && typeof parsed === 'object' ? parsed.item_id : null;
    return typeof id === 'string' && UUID.test(id) ? id.toLowerCase() : null;
  } catch {
    return null;
  }
}

/** A name read by the caller: a non-empty string, trimmed, else null. */
export function cleanItemName(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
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
export function orderRentalRefusal(
  error: RentalDbError,
  screen: OrderRentalScreen,
  name: string | null = null,
): ServiceError | null {
  const hint = orderRentalHint(error);
  if (!hint) return null;
  return new ServiceError('validation_error', orderRentalSentence(cleanItemName(name), screen), {
    reason: hint,
  });
}
