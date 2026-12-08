import { seesEveryHolding } from './holdings-elsewhere';
import type { OrderWarehouseScope } from './order-warehouse-scope';

/**
 * Which purchase orders the Receive POs screen counts and lists.
 *
 * The screen reads purchase orders under row-level security, which for staff
 * limited to certain warehouses also returns purchase orders with no
 * destination. The web's list and overdue reads join the destination, so they
 * leave those out for such a member, and the phone's "N OPEN" and "M OVERDUE"
 * ran higher. A member limited to certain warehouses now drops them here too.
 *
 * A manager or above, a scope that covers every warehouse, and a scope that
 * could not be read keep every row: a read that failed hides nothing.
 *
 * Pure, so vitest pins it.
 */
export function receiveRowsForScope<Row extends { destination_warehouse_id: string | null }>(
  rows: readonly Row[],
  input: {
    role: string | null | undefined;
    scope: OrderWarehouseScope | null | undefined;
  },
): Row[] {
  const { role, scope } = input;
  if (typeof role !== 'string' || role === '' || seesEveryHolding(role)) return [...rows];
  if (!scope || scope.unreadable || scope.readableIds === null) return [...rows];
  return rows.filter((row) => row.destination_warehouse_id !== null);
}
