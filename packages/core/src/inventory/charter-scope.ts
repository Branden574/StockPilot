import type { Role } from '../constants/roles';
import { isManagerOrAbove } from '../constants/terminology';

/**
 * WHO MAY SAVE AN ITEM UNDER A CHARTER.
 *
 * The rule the server applies to every item create and every item edit that
 * names a charter:
 *
 *   - generic stock (no charter) is not a charter question: the warehouse
 *     rules decide it, as before;
 *   - a manager, admin or owner works in every charter of their
 *     organization's warehouses;
 *   - anyone else works in a charter when they are assigned to the whole
 *     warehouse (an assignment row with no charter), or to that charter in
 *     that warehouse.
 *
 * It is inventory_items_select's charter rule (0229) for a row that names a
 * charter, so an item a person can read is one they may keep saving, and a
 * save never leaves behind an item the person could not read afterwards.
 */

/** One of the person's own warehouse assignments (user_warehouse_assignments). */
export interface CharterScopeAssignment {
  warehouseId: string;
  /** null: assigned to the whole warehouse (every charter in it). */
  charterId: string | null;
}

export interface CharterScopeInput {
  /** The person's role in the item's organization. */
  role: Role;
  /** The person's own assignment rows. */
  assignments: readonly CharterScopeAssignment[];
  /** The item's warehouse (null: none chosen yet). */
  warehouseId: string | null;
  /** The item's charter (null: generic stock). */
  charterId: string | null;
}

/** Whether the person may save an item in that warehouse under that charter. */
export function canWorkInCharter(input: CharterScopeInput): boolean {
  if (input.charterId === null) return true;
  if (isManagerOrAbove(input.role)) return true;
  if (input.warehouseId === null) return false;
  return input.assignments.some(
    (a) =>
      a.warehouseId === input.warehouseId &&
      (a.charterId === null || a.charterId === input.charterId),
  );
}

/** What a refused save says when the charter is not one of the person's. */
export const CHARTER_NOT_YOURS_COPY =
  'You can only save items under charters you work in. Pick one of your charters, or mark the item as Generic.';
