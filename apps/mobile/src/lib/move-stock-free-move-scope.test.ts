import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildLocationChipRows } from './location-chip-rows';
import {
  destinationInScope,
  moveDestinationChoices,
  moveDestinationReadScope,
  moveDestinationScope,
  resolveMoveSource,
  type MoveDestination,
  type MoveHolding,
} from './move-stock-form';

/**
 * N78 (simulator walk 2026-12-10D, p17-n71-0-move-sheet): the item screen's
 * free "Move stock" offered six chips all named "Unplaced" (one bucket per
 * warehouse in the org) and racks of other warehouses (7-B, North's A3 and
 * B1) with no warehouse name on them.
 *
 * Cause: free-form mode resolved to the `all` scope, so the destinations read
 * every location of kind rack/crate/unplaced in the organization and nothing
 * narrowed them at render. The database keeps one Unplaced bucket per
 * warehouse (0188's partial unique index) plus one with no warehouse (0194),
 * so an org with six warehouses showed six identical chips.
 *
 * Now the destinations follow the CHOSEN source holding's warehouse, the
 * warehouse the server creates a new rack in, as put-away already did.
 */

const dest = (
  id: string,
  name: string,
  kind: string,
  warehouseId: string | null,
): MoveDestination => ({ id, name, kind, warehouseId });

// Made-up data in the walk's shape: six warehouses, each with its Unplaced
// bucket, an org-level Unplaced with no warehouse, Aisle's racks and crate,
// and racks in North and a third warehouse.
const DESTINATIONS: MoveDestination[] = [
  dest('unp-aisle', 'Unplaced', 'unplaced', 'wh-aisle'),
  dest('unp-north', 'Unplaced', 'unplaced', 'wh-north'),
  dest('unp-big', 'Unplaced', 'unplaced', 'wh-big'),
  dest('unp-4', 'Unplaced', 'unplaced', 'wh-4'),
  dest('unp-5', 'Unplaced', 'unplaced', 'wh-5'),
  dest('unp-6', 'Unplaced', 'unplaced', 'wh-6'),
  dest('unp-org', 'Unplaced', 'unplaced', null),
  dest('r-28a', '28-A', 'rack', 'wh-aisle'),
  dest('r-28b', '28-B', 'rack', 'wh-aisle'),
  dest('r-3a', '3-A', 'rack', 'wh-aisle'),
  dest('c-blue2', 'Blue #2 on rack 3-A', 'crate', 'wh-aisle'),
  dest('r-a3-north', 'A3', 'rack', 'wh-north'),
  dest('r-b1-north', 'B1', 'rack', 'wh-north'),
  dest('r-7b', '7-B', 'rack', 'wh-4'),
];

const ON_28A: MoveHolding = {
  locationId: 'r-28a',
  name: '28-A',
  kind: 'rack',
  quantity: 10,
  warehouseId: 'wh-aisle',
};
const ON_NORTH_A3: MoveHolding = {
  locationId: 'r-a3-north',
  name: 'A3',
  kind: 'rack',
  quantity: 4,
  warehouseId: 'wh-north',
};

function offered(holdings: MoveHolding[], chosen: MoveHolding | null) {
  const src = resolveMoveSource(holdings);
  return moveDestinationChoices(DESTINATIONS, {
    excludeLocationId: chosen?.locationId ?? null,
    scope: moveDestinationScope(src, chosen),
  });
}

describe('N78: free Move stock offers only the source warehouse', () => {
  it('offers one Unplaced and only the source warehouse racks and crates (the walk)', () => {
    const chips = offered([ON_28A], ON_28A);
    expect(chips.filter((d) => d.kind === 'unplaced').map((d) => d.id)).toEqual(['unp-aisle']);
    expect(chips.map((d) => d.id).sort()).toEqual(
      ['unp-aisle', 'r-28b', 'r-3a', 'c-blue2'].sort(),
    );
    // No rack of another warehouse: 7-B, North's A3 and B1.
    expect(chips.some((d) => d.warehouseId !== 'wh-aisle')).toBe(false);
    // Laid out, the chip rows hold exactly one "Unplaced".
    const names = buildLocationChipRows(chips).flatMap((r) => r.options.map((o) => o.name));
    expect(names.filter((n) => n === 'Unplaced')).toHaveLength(1);
  });

  it('follows the FROM chip: a holding in North offers North only', () => {
    const chips = offered([ON_28A, ON_NORTH_A3], ON_NORTH_A3);
    expect(chips.map((d) => d.id).sort()).toEqual(['unp-north', 'r-b1-north'].sort());
  });

  it('a holding with no warehouse offers only places with no warehouse', () => {
    const legacy: MoveHolding = { ...ON_28A, locationId: 'legacy', warehouseId: null };
    expect(offered([legacy], legacy).map((d) => d.id)).toEqual(['unp-org']);
  });

  it('offers nothing while no source is chosen', () => {
    expect(offered([], null)).toEqual([]);
  });

  it('put-away is unchanged: the fixed holding decides, whatever is passed', () => {
    const src = resolveMoveSource([ON_28A, ON_NORTH_A3], { putAwaySourceLocationId: 'r-28a' });
    expect(moveDestinationScope(src, ON_NORTH_A3)).toEqual({
      kind: 'warehouse',
      warehouseId: 'wh-aisle',
    });
  });

  it('the free-form READ still spans every warehouse, so switching the FROM chip has rows', () => {
    // Narrowing happens at render: the holdings can sit in several warehouses
    // and the chosen one changes with each tap.
    expect(moveDestinationReadScope(resolveMoveSource([ON_28A]))).toEqual({ kind: 'all' });
    const fixed = resolveMoveSource([ON_28A], { putAwaySourceLocationId: 'r-28a' });
    expect(moveDestinationReadScope(fixed)).toEqual({
      kind: 'warehouse',
      warehouseId: 'wh-aisle',
    });
    expect(moveDestinationReadScope({ mode: 'missing' })).toEqual({ kind: 'none' });
  });

  it('a pick in another warehouse no longer fits after the FROM chip changes', () => {
    const northScope = moveDestinationScope(resolveMoveSource([ON_28A, ON_NORTH_A3]), ON_NORTH_A3);
    expect(destinationInScope(DESTINATIONS.find((d) => d.id === 'r-28b'), northScope)).toBe(false);
    expect(destinationInScope(DESTINATIONS.find((d) => d.id === 'r-b1-north'), northScope)).toBe(
      true,
    );
    expect(destinationInScope(undefined, northScope)).toBe(false);
  });
});

describe('N78: the sheet is wired to the chosen holding', () => {
  const modal = readFileSync(
    path.resolve(__dirname, '../components/move-stock-modal.tsx'),
    'utf8',
  );

  it('reads with the read scope and renders with the chosen holding', () => {
    expect(modal).toContain('const readScope = moveDestinationReadScope(resolved);');
    expect(modal).toContain('scope: source ? moveDestinationScope(source, selected) : { kind: \'none\' },');
  });

  it('drops a picked destination outside the new FROM chip warehouse', () => {
    expect(modal).toContain('moveDestinationScope(source, h)');
    expect(modal).toContain('!destinationInScope(');
  });
});
