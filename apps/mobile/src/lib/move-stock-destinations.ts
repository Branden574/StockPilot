import { crateOnRackHolding, formatCrateLocationName } from '@stockpilot/core';

import type { MoveDestination, MoveHolding } from './move-stock-form';

/**
 * A RACK TAP GOES TO THE CRATE ON THAT RACK THAT ALREADY HOLDS THE ITEM.
 *
 * A crate SITS ON a rack, so tapping the bare rack as the destination when a
 * crate on it already holds the item would record one pile under two
 * locations that are the same shelf. The phone's twin of the web Transfer
 * dialog's rule (apps/web/src/components/inventory/stock-transfer-dialog.tsx),
 * with the same decisions, through core's crateOnRackHolding:
 *
 *   - tapping such a rack switches the destination to the crate and says so;
 *   - tapping that rack again keeps the rack, and it is never switched again
 *     for the rest of the sheet (`keptRackIds`);
 *   - no switch when the crate with the most units is the SOURCE of the move,
 *     or when it is not a destination this member is offered.
 *
 * Pure, so it is unit-tested without a renderer. The sheet owns the state.
 */

/** A rack tap that was switched to a crate: what the notice line needs. */
export interface CrateOnRackSwitch {
  rackId: string;
  crateId: string;
  crateName: string;
}

export type DestinationPickDecision =
  | { kind: 'plain' }
  | { kind: 'keep-rack' }
  | { kind: 'switch'; crate: MoveDestination; notice: CrateOnRackSwitch };

/**
 * The line shown while a rack tap stands switched to a crate. The crate is
 * named the way its location name starts ("Blue #42", "Crate #42"), without the
 * "on rack" tail, since the sentence says "on this rack" itself.
 */
export function crateOnRackNotice(crateName: string): string {
  const where = /^crate\b/i.test(crateName) ? crateName : `crate ${crateName}`;
  return `This item is already in ${where} on this rack, so the crate is selected. Tap the rack again to place it on the rack itself.`;
}

/**
 * Decide a destination tap.
 *
 * `all` is every destination the sheet read (live racks and crates, with their
 * rack columns and warehouse), `choices` the ones this member is offered for
 * this source, `holdings` the item's holdings, `fromId` the source location.
 * A holding counts as a crate on the rack only when it is in `all`, which holds
 * live locations only, so an archived crate never counts.
 */
export function decideDestinationPick(input: {
  pickedId: string;
  all: readonly MoveDestination[];
  choices: readonly MoveDestination[];
  holdings: readonly MoveHolding[];
  fromId: string;
  keptRackIds: ReadonlySet<string>;
  current: CrateOnRackSwitch | null;
}): DestinationPickDecision {
  const picked = input.all.find((d) => d.id === input.pickedId);
  if (!picked || picked.kind !== 'rack') return { kind: 'plain' };
  // Tapped again (or tapped while the notice is up): the person chose the rack
  // itself. Keep it; this rack is never switched again.
  if (input.keptRackIds.has(picked.id) || input.current?.rackId === picked.id) {
    return { kind: 'keep-rack' };
  }
  const byId = new Map(input.all.map((d) => [d.id, d]));
  const candidates = input.holdings.flatMap((h) => {
    const loc = byId.get(h.locationId);
    if (!loc) return [];
    return [
      {
        locationId: h.locationId,
        quantity: h.quantity,
        kind: loc.kind,
        rackNumber: loc.rackNumber ?? null,
        rackRow: loc.rackRow ?? null,
        warehouseId: loc.warehouseId,
        archived: false,
      },
    ];
  });
  const top = crateOnRackHolding(
    {
      rackNumber: picked.rackNumber ?? null,
      rackRow: picked.rackRow ?? null,
      warehouseId: picked.warehouseId,
    },
    candidates,
  );
  if (!top || top.locationId === input.fromId) return { kind: 'plain' };
  const crate = input.choices.find((d) => d.id === top.locationId);
  if (!crate) return { kind: 'plain' };
  return {
    kind: 'switch',
    crate,
    notice: {
      rackId: picked.id,
      crateId: crate.id,
      crateName: formatCrateLocationName(crate.crateColor, crate.crateNumber) || crate.name,
    },
  };
}
