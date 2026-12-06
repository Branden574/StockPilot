import {
  crateOnRackHolding,
  formatCrateLocationName,
  type CrateOnRackTarget,
} from '@stockpilot/core';

/**
 * A RACK PICK THAT SHOULD GO TO THE CRATE ON THAT RACK.
 *
 * One decision, shared by the Transfer dialog and the put-away dialog: when the
 * person picks a rack as the destination and a crate sitting on that rack
 * already holds the item, the pick is switched to that crate (once), and one
 * line says so under the picker. The crate has to be a destination the dialog
 * itself offers, so an archived crate, or one the person cannot use, never
 * gets chosen for them. Pure: each dialog supplies its own lists.
 */

/** One holding of the item and the columns of the location it sits in. */
export interface CrateSwitchHolding {
  locationId: string;
  quantity: number;
  kind: string | null;
  rackNumber: string | null;
  rackRow: string | null;
  warehouseId: string | null;
}

/** A destination the dialog offers: just what the switch reads. */
export interface CrateSwitchOffered {
  id: string;
  name: string;
  crateColor?: string | null;
  crateNumber?: string | null;
}

export interface CrateSwitch {
  crateId: string;
  /** The crate named the way its location name starts ("Blue #42"). */
  crateName: string;
}

/**
 * The crate to switch to for `rack`, or null when nothing should change: no
 * crate on the rack holds the item, the crate holding the most units is not an
 * offered destination, or it is `excludeLocationId` (the source of a move).
 */
export function crateOnRackSwitch(args: {
  rack: CrateOnRackTarget;
  holdings: readonly CrateSwitchHolding[];
  offered: readonly CrateSwitchOffered[];
  excludeLocationId?: string | null;
}): CrateSwitch | null {
  const top = crateOnRackHolding(args.rack, args.holdings);
  if (!top || top.locationId === args.excludeLocationId) return null;
  const crate = args.offered.find((l) => l.id === top.locationId);
  if (!crate) return null;
  return {
    crateId: crate.id,
    crateName: formatCrateLocationName(crate.crateColor ?? null, crate.crateNumber ?? null) || crate.name,
  };
}

/**
 * The line shown under the picker after a switch. The crate is named without
 * the "on rack" tail, since the sentence says "on this rack" itself.
 */
export function crateOnRackNotice(crateName: string): string {
  const where = /^crate\b/i.test(crateName) ? crateName : `crate ${crateName}`;
  return `This item is already in ${where} on this rack, so the crate is selected. Choose the rack again to place it on the rack itself.`;
}
