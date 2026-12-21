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

/** Who is choosing: the role and the person's own assignment rows. */
export interface CharterChooser {
  role: Role;
  assignments: readonly CharterScopeAssignment[];
}

/**
 * The charters a form offers one person for an item in one warehouse: the
 * ones canWorkInCharter allows, so a picker never offers what the save then
 * refuses. `keepCharterId` is the record's own stored charter on an edit
 * form: it stays in the list (selected, not silently changed) whether or not
 * the person could pick it afresh. Generic stock is not in this list; each
 * form offers it where it did before.
 *
 * With no warehouse chosen yet (the server may fill in the person's own
 * warehouse), a charter is offered when the person works in it at any
 * warehouse they are assigned to.
 */
export function chartersMemberMayPick<C extends { id: string }>(
  charters: readonly C[],
  who: CharterChooser,
  warehouseId: string | null,
  keepCharterId: string | null = null,
): C[] {
  const warehouses: Array<string | null> =
    warehouseId === null ? [...new Set(who.assignments.map((a) => a.warehouseId))] : [warehouseId];
  return charters.filter(
    (c) =>
      c.id === keepCharterId ||
      (warehouseId === null && isManagerOrAbove(who.role)) ||
      warehouses.some((w) =>
        canWorkInCharter({ role: who.role, assignments: who.assignments, warehouseId: w, charterId: c.id }),
      ),
  );
}

/** A warehouse and charter link, as warehouse_charters rows come back. */
export interface WarehouseCharterLink {
  warehouse_id: string;
  charter_id: string;
}

/**
 * The warehouse and charter links a form works from, narrowed to the ones the
 * person may save under (canWorkInCharter). The form lists a warehouse's
 * charters from these links, so narrowing them narrows its charter list in
 * every warehouse at once. `keep` is the record being edited: its own link
 * stays, so the stored charter stays visible and selected.
 */
export function pairsMemberMayPick<P extends WarehouseCharterLink>(
  pairs: readonly P[],
  who: CharterChooser,
  keep: { warehouseId: string | null; charterId: string | null } | null = null,
): P[] {
  return pairs.filter(
    (p) =>
      (keep !== null &&
        keep.charterId !== null &&
        p.warehouse_id === keep.warehouseId &&
        p.charter_id === keep.charterId) ||
      canWorkInCharter({
        role: who.role,
        assignments: who.assignments,
        warehouseId: p.warehouse_id,
        charterId: p.charter_id,
      }),
  );
}

/** What a refused save says when the charter is not one of the person's. */
export const CHARTER_NOT_YOURS_COPY =
  'You can only save items under charters you work in. Pick one of your charters, or mark the item as Generic.';
