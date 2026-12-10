import { describe, expect, it } from 'vitest';

import {
  gridGroupPlaces,
  gridLocationLabel,
  gridPlaceText,
  rackHoldingsByItem,
  type PlaceHolding,
} from './grid-location';

const rack = (name: string, quantity = 1): PlaceHolding => ({ name, kind: 'rack', quantity });
const crate = (name: string, quantity = 1): PlaceHolding => ({ name, kind: 'crate', quantity });
const unplaced = (quantity = 1): PlaceHolding => ({ name: 'Unplaced', kind: 'unplaced', quantity });
const staging = (quantity = 1): PlaceHolding => ({ name: 'Staging', kind: 'staging', quantity });

describe('gridPlaceText (one record card)', () => {
  it('names a single rack', () => {
    expect(gridPlaceText([rack('A3', 5)])).toBe('Rack A3');
  });

  it('names two racks, racks first and in rack order', () => {
    expect(gridPlaceText([rack('B1'), rack('A3')])).toBe('Racks A3, B1');
  });

  it('counts the racks past two as +N', () => {
    expect(gridPlaceText([rack('D4'), rack('A3'), rack('C2'), rack('B1')])).toBe('Racks A3, B1 +2');
  });

  it('says Unplaced for stock nobody has put away', () => {
    expect(gridPlaceText([unplaced(4)])).toBe('Unplaced');
  });

  it('says Staging for stock waiting in Staging', () => {
    expect(gridPlaceText([staging(4)])).toBe('Staging');
  });

  it('puts a rack ahead of the Unplaced bucket', () => {
    expect(gridPlaceText([unplaced(2), rack('A3', 3)])).toBe('Rack A3, Unplaced');
  });

  it('names a crate by its own name (it says which rack it sits on)', () => {
    expect(gridPlaceText([crate('Gray #4 on rack 43-B')])).toBe('Gray #4 on rack 43-B');
    expect(gridPlaceText([crate('Blue Shelf')])).toBe('Blue Shelf');
  });

  it('a NULL-kind building row is a Site: No rack, never Unplaced', () => {
    expect(gridPlaceText([{ name: 'Warehouse A', kind: null, type: 'warehouse', quantity: 3 }])).toBe(
      'No rack',
    );
  });

  it('a NULL-kind place that is not the building keeps its own name', () => {
    expect(gridPlaceText([{ name: 'Back Room', kind: null, type: 'room', quantity: 3 }])).toBe(
      'Back Room',
    );
    expect(gridPlaceText([{ name: 'Mezzanine', kind: 'area', quantity: 3 }])).toBe('Mezzanine');
  });

  it('ignores empty holdings and answers null when nothing is known', () => {
    expect(gridPlaceText([rack('A3', 0)])).toBeNull();
    expect(gridPlaceText([])).toBeNull();
    expect(gridPlaceText(undefined)).toBeNull();
  });

  it('never says "Rack Rack": a rack named with its own word keeps its name (any case)', () => {
    expect(gridPlaceText([rack('Rack 5')])).toBe('Rack 5');
    expect(gridPlaceText([rack('rack 5')])).toBe('rack 5');
    expect(gridPlaceText([rack('RACKS NORTH')])).toBe('RACKS NORTH');
    expect(gridPlaceText([rack('Z1'), rack('Rack 5')])).toBe('Rack Z1, Rack 5');
    expect(gridGroupPlaces([[rack('Rack 5')], [rack('A3')]])).toBe('Rack A3, Rack 5');
    expect(gridGroupPlaces([[rack('Rack 5')], [rack('Rack 6')]])).toBe('Rack 5, Rack 6');
  });

  it('a rack whose name only begins with the letters keeps its prefix', () => {
    expect(gridPlaceText([rack('Racket-1')])).toBe('Rack Racket-1');
  });

  it('names a rack once when two holdings share it', () => {
    expect(gridPlaceText([rack('A3', 1), rack('A3', 2)])).toBe('Rack A3');
  });
});

describe('gridLocationLabel (the card line)', () => {
  it('joins the place and the site: "Rack A3 · North Warehouse"', () => {
    expect(gridLocationLabel({ place: 'Rack A3', site: 'North Warehouse' })).toBe(
      'Rack A3 · North Warehouse',
    );
  });

  it('"Unplaced · North Warehouse"', () => {
    expect(gridLocationLabel({ place: 'Unplaced', site: 'North Warehouse' })).toBe(
      'Unplaced · North Warehouse',
    );
  });

  it('shows whichever half is known, and nothing when neither is', () => {
    expect(gridLocationLabel({ place: 'Rack A3', site: null })).toBe('Rack A3');
    expect(gridLocationLabel({ place: null, site: 'North Warehouse' })).toBe('North Warehouse');
    expect(gridLocationLabel({ place: null, site: null })).toBeNull();
  });
});

describe('gridGroupPlaces (a grouped card)', () => {
  it('lists the racks across the placements: "Racks A3, B1"', () => {
    expect(gridGroupPlaces([[rack('A3')], [rack('B1')]])).toBe('Racks A3, B1');
  });

  it('adds +N past two', () => {
    expect(gridGroupPlaces([[rack('A3'), rack('C2')], [rack('B1')], [rack('D4')]])).toBe(
      'Racks A3, B1 +2',
    );
  });

  it('counts a crate sitting on a rack as that rack (Crate SITS ON a rack)', () => {
    expect(gridGroupPlaces([[rack('43-B')], [crate('Gray #4 on rack 43-B')]])).toBe('Rack 43-B');
  });

  it('keeps a crate with no rack by its own name', () => {
    expect(gridGroupPlaces([[rack('A3')], [crate('Blue Shelf')]])).toBe('Rack A3, Blue Shelf');
  });

  it('says Unplaced when every placement is unplaced', () => {
    expect(gridGroupPlaces([[unplaced()], [unplaced()]])).toBe('Unplaced');
  });

  it('null when no placement has a known holding', () => {
    expect(gridGroupPlaces([undefined, []])).toBeNull();
  });
});

describe('rackHoldingsByItem', () => {
  it('keeps only the rack and crate holdings, as the rack rule reads them', () => {
    const out = rackHoldingsByItem(
      new Map([
        ['a', [rack('38-A', 5), unplaced(2), crate('Blue Shelf', 1), staging(1)]],
        ['b', [unplaced(3)]],
      ]),
    );
    expect(out.get('a')).toEqual([
      { name: '38-A', kind: 'rack', quantity: 5 },
      { name: 'Blue Shelf', kind: 'crate', quantity: 1 },
    ]);
    expect(out.has('b')).toBe(false);
  });
});
