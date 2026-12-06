/**
 * THE CRATE ON THIS RACK THAT ALREADY HOLDS THE ITEM.
 *
 * A crate SITS ON a rack: a `locations` row of kind 'crate' whose
 * `rack_number` / `rack_row` equal a rack's, in the same warehouse (never
 * through `parent_id`). So one pile of an item can end up recorded under two
 * locations that are physically the same shelf: some units directly on rack
 * 22-B and some in "Blue #42 on rack 22-B". It happened two ways:
 *
 *   • a by-hand add with no location went to the item's biggest placed
 *     holding, which was often the bare rack rather than the crate on it;
 *   • a move or put-away named the rack as the destination although a crate on
 *     that rack already held the item.
 *
 * Given the rack that was chosen and the item's holdings, this returns the
 * crate holdings on that rack (most units first, ties by location id) so the
 * caller can send the units to the crate instead. Pure: the caller supplies
 * each holding's location columns.
 *
 * ═══ HOW TWO RACK POSITIONS ARE COMPARED ═══
 *
 * Exactly the way a crate's position is folded into its name
 * (`formatCrateLocationName` composes "on rack N-R" through
 * `formatRackPosition`) and read back out of it (`locationNameSitsOnRack`
 * canonicalises both sides and compares without regard to case). So a rack
 * stored ("22","B") matches a crate stored ("22-B", null) or ("22","b"), and a
 * crate with no position sits on no rack.
 */
import { formatRackPosition, type RackPosition } from './rack-label';

/** The rack that was chosen: its position and its warehouse. */
export interface CrateOnRackTarget extends RackPosition {
  warehouseId: string | null;
}

/** One holding of the item, with its location's columns. */
export interface CrateOnRackCandidate extends RackPosition {
  locationId: string;
  quantity: number;
  kind: string | null;
  warehouseId: string | null;
  /** True when the location is archived (deleted_at set). */
  archived?: boolean;
}

/** A rack position reduced to the one spelling every comparison uses; '' for none. */
function rackPositionKey(position: RackPosition): string {
  return formatRackPosition(position).trim().toLowerCase();
}

/**
 * Every live crate holding on `rack` that holds the item (quantity above
 * zero), most units first, ties broken by location id. Empty when the rack has
 * no position, no warehouse, or no such crate.
 */
export function crateOnRackHoldings<T extends CrateOnRackCandidate>(
  rack: CrateOnRackTarget,
  holdings: readonly T[],
): T[] {
  const key = rackPositionKey(rack);
  if (!key || !rack.warehouseId) return [];
  return holdings
    .filter(
      (h) =>
        h.kind === 'crate' &&
        h.archived !== true &&
        Number(h.quantity) > 0 &&
        h.warehouseId === rack.warehouseId &&
        rackPositionKey(h) === key,
    )
    .sort((a, b) => {
      const byQty = Number(b.quantity) - Number(a.quantity);
      if (byQty !== 0) return byQty;
      return a.locationId < b.locationId ? -1 : a.locationId > b.locationId ? 1 : 0;
    });
}

/** The crate holding on `rack` with the most units, or null when there is none. */
export function crateOnRackHolding<T extends CrateOnRackCandidate>(
  rack: CrateOnRackTarget,
  holdings: readonly T[],
): T | null {
  return crateOnRackHoldings(rack, holdings)[0] ?? null;
}
