import { describe, expect, it } from 'vitest';

import {
  crateOnRackHolding,
  crateOnRackHoldings,
  type CrateOnRackCandidate,
} from './crate-on-rack';

const RACK = { rackNumber: '22', rackRow: 'B', warehouseId: 'wh-1' };

function crate(
  locationId: string,
  quantity: number,
  extra: Partial<CrateOnRackCandidate> = {},
): CrateOnRackCandidate {
  return {
    locationId,
    quantity,
    kind: 'crate',
    rackNumber: '22',
    rackRow: 'B',
    warehouseId: 'wh-1',
    ...extra,
  };
}

describe('crateOnRackHolding', () => {
  it('finds the crate on the same rack that holds the item', () => {
    const rackHolding = {
      locationId: 'rack',
      quantity: 9,
      kind: 'rack',
      rackNumber: '22',
      rackRow: 'B',
      warehouseId: 'wh-1',
    };
    expect(crateOnRackHolding(RACK, [rackHolding, crate('c1', 3)])?.locationId).toBe('c1');
  });

  it('puts the crate with the most units first, ties by location id', () => {
    const list = crateOnRackHoldings(RACK, [crate('c-b', 2), crate('c-z', 5), crate('c-a', 2)]);
    expect(list.map((h) => h.locationId)).toEqual(['c-z', 'c-a', 'c-b']);
  });

  it('ignores a crate on a different rack or row', () => {
    expect(crateOnRackHolding(RACK, [crate('c1', 3, { rackRow: 'C' })])).toBeNull();
    expect(crateOnRackHolding(RACK, [crate('c1', 3, { rackNumber: '23' })])).toBeNull();
  });

  it('ignores a crate in another warehouse', () => {
    expect(crateOnRackHolding(RACK, [crate('c1', 3, { warehouseId: 'wh-2' })])).toBeNull();
  });

  it('ignores an archived crate, an empty holding, and a crate with no position', () => {
    expect(
      crateOnRackHolding(RACK, [
        crate('c1', 3, { archived: true }),
        crate('c2', 0),
        crate('c3', 4, { rackNumber: null, rackRow: null }),
      ]),
    ).toBeNull();
  });

  it('only a crate counts: an area or site with the same columns does not', () => {
    expect(crateOnRackHolding(RACK, [crate('a1', 3, { kind: 'area' })])).toBeNull();
    expect(crateOnRackHolding(RACK, [crate('s1', 3, { kind: null })])).toBeNull();
  });

  it('compares positions the way a crate name spells them (whole label, case)', () => {
    expect(
      crateOnRackHolding(RACK, [crate('c1', 3, { rackNumber: '22-B', rackRow: null })])?.locationId,
    ).toBe('c1');
    expect(crateOnRackHolding(RACK, [crate('c2', 3, { rackRow: 'b' })])?.locationId).toBe('c2');
  });

  it('a rack with no position or no warehouse matches nothing', () => {
    expect(
      crateOnRackHolding({ rackNumber: '', rackRow: null, warehouseId: 'wh-1' }, [crate('c1', 3)]),
    ).toBeNull();
    expect(crateOnRackHolding({ ...RACK, warehouseId: null }, [crate('c1', 3)])).toBeNull();
  });
});
