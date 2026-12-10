import { describe, expect, it } from 'vitest';

import {
  buildLocationGrid,
  filterLocationGrid,
  locationTileName,
  NO_WAREHOUSE_KEY,
  naturalCompare,
  quantitiesByLocation,
  rackAisle,
  type LocationGridOption,
  UNKNOWN_WAREHOUSE_TITLE,
} from './location-grid';

function rack(name: string, extra: Partial<LocationGridOption> = {}): LocationGridOption {
  return { id: `r-${name}`, name, kind: 'rack', ...extra };
}

const names = (opts: readonly LocationGridOption[]) => opts.map((o) => o.name);

describe('naturalCompare (N64)', () => {
  it('sorts numbers by value, not as text: 3 before 28', () => {
    expect(['29-C', '3-A', '28-A', '10-B'].sort(naturalCompare)).toEqual([
      '3-A',
      '10-B',
      '28-A',
      '29-C',
    ]);
  });

  it('ignores case and breaks ties so the order is stable', () => {
    expect(['b2', 'A10', 'a2', 'B1'].sort(naturalCompare)).toEqual(['a2', 'A10', 'B1', 'b2']);
  });
});

describe('rackAisle (N64)', () => {
  it('reads <number>-<letter> as aisle number and the rest', () => {
    expect(rackAisle('28-A')).toEqual({ aisle: '28', rest: 'A' });
    expect(rackAisle('3-C')).toEqual({ aisle: '3', rest: 'C' });
    expect(rackAisle('03-B')).toEqual({ aisle: '3', rest: 'B' });
    expect(rackAisle('12-B-2')).toEqual({ aisle: '12', rest: 'B-2' });
    expect(rackAisle('12B')).toEqual({ aisle: '12', rest: 'B' });
  });

  it('reads <letters><number> as aisle letters and the rest', () => {
    expect(rackAisle('A3')).toEqual({ aisle: 'A', rest: '3' });
    expect(rackAisle('a12')).toEqual({ aisle: 'A', rest: '12' });
    expect(rackAisle('AB-4')).toEqual({ aisle: 'AB', rest: '4' });
  });

  it('gives null for a name that fits no pattern', () => {
    expect(rackAisle('Blue Shelf')).toBeNull();
    expect(rackAisle('Rack 5')).toBeNull();
    expect(rackAisle('100')).toBeNull();
    expect(rackAisle('')).toBeNull();
  });
});

describe('buildLocationGrid (N64)', () => {
  // The owner's screenshot: the dropdown read 28-A, 28-C, 29-A, 29-B, 29-C, 3-A.
  const OWNER = [
    '28-A',
    '28-C',
    '29-A',
    '29-B',
    '29-C',
    '3-A',
    '3-B',
    '10-A',
    'B2',
    'A10',
    'A2',
  ].map((n) => rack(n));

  it('groups racks into rows by aisle, rows in natural order (3 before 28)', () => {
    const grid = buildLocationGrid([...OWNER].reverse());
    const racks = grid.find((s) => s.key === 'racks');
    expect(racks?.rows.map((r) => r.header)).toEqual(['3', '10', '28', '29', 'A', 'B']);
    expect(racks?.rows.map((r) => names(r.options))).toEqual([
      ['3-A', '3-B'],
      ['10-A'],
      ['28-A', '28-C'],
      ['29-A', '29-B', '29-C'],
      ['A2', 'A10'],
      ['B2'],
    ]);
  });

  it('puts names that fit no pattern in a final, naturally sorted row', () => {
    const grid = buildLocationGrid([
      rack('Shelf 10'),
      rack('2-A'),
      rack('Shelf 9'),
      rack('Back room bin'),
    ]);
    const racks = grid.find((s) => s.key === 'racks');
    expect(racks?.rows.map((r) => r.header)).toEqual(['2', 'Other']);
    expect(names(racks!.rows[1]!.options)).toEqual(['Back room bin', 'Shelf 9', 'Shelf 10']);
  });

  it('gives crates and sites their own sections, after the racks', () => {
    const grid = buildLocationGrid([
      { id: 'c2', name: 'Blue #12', kind: 'crate', rackNumber: '28', rackRow: 'A' },
      { id: 's1', name: 'North Building', kind: '', type: 'warehouse' },
      rack('28-A'),
      { id: 'c1', name: 'Blue #4', kind: 'crate', rackNumber: null, rackRow: null },
    ]);
    expect(grid.map((s) => s.key)).toEqual(['racks', 'crates', 'sites']);
    expect(grid.map((s) => s.title)).toEqual(['Racks', 'Crates', 'Sites']);
    expect(names(grid[1]!.rows[0]!.options)).toEqual(['Blue #4', 'Blue #12']);
    expect(names(grid[2]!.rows[0]!.options)).toEqual(['North Building']);
  });

  it('keeps Unplaced first, on its own, when the caller offers it (the move dialog)', () => {
    const grid = buildLocationGrid([rack('1-A'), { id: 'u', name: 'Unplaced', kind: 'unplaced' }]);
    expect(grid.map((s) => s.key)).toEqual(['unplaced', 'racks']);
    expect(grid[0]!.title).toBeNull();
  });

  it('never invents a destination: Staging is dropped even if handed in', () => {
    const grid = buildLocationGrid([rack('1-A'), { id: 'st', name: 'Staging', kind: 'staging' }]);
    expect(grid.flatMap((s) => s.rows.flatMap((r) => names(r.options)))).toEqual(['1-A']);
  });

  it('treats a legacy NULL-kind shelf (not a site type) as a rack-like place', () => {
    const grid = buildLocationGrid([{ id: 'b', name: '4-B', kind: '', type: 'shelf' }]);
    expect(grid.map((s) => s.key)).toEqual(['racks']);
  });

  it('returns no sections for no options', () => {
    expect(buildLocationGrid([])).toEqual([]);
  });
});

describe('filterLocationGrid (N64)', () => {
  const grid = buildLocationGrid([
    rack('28-A'),
    rack('28-B'),
    rack('3-A'),
    { id: 'c1', name: 'Gray #4', kind: 'crate', rackNumber: '28', rackRow: 'A' },
  ]);

  it('narrows to tiles whose name contains the text, case-insensitively, dropping empty rows', () => {
    const out = filterLocationGrid(grid, '28-a');
    expect(out.flatMap((s) => s.rows.flatMap((r) => names(r.options)))).toEqual([
      '28-A',
      'Gray #4',
    ]);
  });

  it('matches a crate by the rack it sits on', () => {
    const out = filterLocationGrid(grid, 'gray');
    expect(out.map((s) => s.key)).toEqual(['crates']);
  });

  it('an empty search keeps everything', () => {
    expect(filterLocationGrid(grid, '   ')).toBe(grid);
  });
});

describe('quantitiesByLocation (N64)', () => {
  it('sums the already-loaded holdings by place', () => {
    expect(
      quantitiesByLocation([
        { locationId: 'a', quantity: 2 },
        { locationId: 'b', quantity: 5 },
        { locationId: 'a', quantity: 3 },
      ]),
    ).toEqual({ a: 5, b: 5 });
    expect(quantitiesByLocation(undefined)).toBeUndefined();
    expect(quantitiesByLocation([])).toBeUndefined();
  });
});

describe('locationTileName with a warehouse (review 1070, 3)', () => {
  it('names the warehouse after the place and before the quantity', () => {
    expect(locationTileName(rack('3-A'), 12, 'Big')).toBe('Rack 3-A, Big, 12 here');
    expect(locationTileName(rack('3-A'), undefined, 'Big')).toBe('Rack 3-A, Big');
  });
  it('is unchanged without a warehouse', () => {
    expect(locationTileName(rack('3-A'), 12)).toBe('Rack 3-A, 12 here');
  });
});

describe('the unnamed-warehouse wording (review 1070, 6)', () => {
  it('does not claim a different warehouse, since it can head the source', () => {
    expect(UNKNOWN_WAREHOUSE_TITLE).toBe('Warehouse name not available');
  });
});

describe('locationTileName (N64)', () => {
  it('names a rack "Rack 28-A", never "Rack Rack 5"', () => {
    expect(locationTileName(rack('28-A'))).toBe('Rack 28-A');
    expect(locationTileName(rack('Rack 5'))).toBe('Rack 5');
  });

  it('names a shelf, bin or area by its own kind, never "Rack Shelf 3" (#1022 review, 6)', () => {
    expect(locationTileName({ id: 'a', name: 'Shelf 3', kind: '', type: 'shelf' })).toBe('Shelf 3');
    expect(locationTileName({ id: 'b', name: '4-B', kind: null, type: 'shelf' })).toBe('Shelf 4-B');
    expect(locationTileName({ id: 'c', name: '7', kind: '', type: 'bin' })).toBe('Bin 7');
    expect(locationTileName({ id: 'd', name: 'Dock', kind: 'area' })).toBe('Area Dock');
    expect(locationTileName({ id: 'e', name: 'Area 1', kind: 'area' })).toBe('Area 1');
  });

  it('names a crate with the rack it sits on', () => {
    expect(
      locationTileName({ id: 'c', name: 'Gray #4', kind: 'crate', rackNumber: '28', rackRow: 'A' }),
    ).toBe('Crate Gray #4, on rack 28-A');
    expect(locationTileName({ id: 'c', name: 'Crate 7', kind: 'crate' })).toBe('Crate 7');
    // The put-away names a positioned crate "Blue #42 on rack 22-B": never twice.
    expect(
      locationTileName({
        id: 'c',
        name: 'Blue #42 on rack 22-B',
        kind: 'crate',
        rackNumber: '22',
        rackRow: 'B',
      }),
    ).toBe('Crate Blue #42 on rack 22-B');
  });

  it('names a site and the Unplaced bucket', () => {
    expect(locationTileName({ id: 's', name: 'North Building', kind: '', type: 'warehouse' })).toBe(
      'Site North Building',
    );
    expect(locationTileName({ id: 'u', name: 'Unplaced', kind: 'unplaced' })).toBe(
      'Unplaced, off the rack, stock kept',
    );
  });

  it('adds the quantity of this item already there', () => {
    expect(locationTileName(rack('28-A'), 12)).toBe('Rack 28-A, 12 here');
  });
});

describe('buildLocationGrid across warehouses (N102)', () => {
  const unp = (wh: string | null, id: string): LocationGridOption => ({
    id,
    name: 'Unplaced',
    kind: 'unplaced',
    warehouseId: wh,
  });
  const inWh = (name: string, wh: string | null): LocationGridOption =>
    rack(name, { id: `${wh}-${name}`, warehouseId: wh });
  const NAMES = { 'wh-main': 'Main', 'wh-big': 'Big' };

  it('one warehouse (or none named): the same sections as before, no warehouse fields', () => {
    const grid = buildLocationGrid([inWh('3-A', 'wh-main'), inWh('3-B', 'wh-main')], {
      warehouseNames: NAMES,
    });
    expect(grid).toHaveLength(1);
    expect(grid[0]!.warehouseKey).toBeUndefined();
    expect(grid[0]!.warehouseTitle).toBeUndefined();
  });

  it('one real warehouse plus a place with no warehouse (a default Site) is still one warehouse: no grouping (review 1070, 1)', () => {
    const site: LocationGridOption = {
      id: 's1',
      name: 'Main Warehouse',
      kind: '',
      type: 'warehouse',
      warehouseId: null,
    };
    const options = [unp('wh-main', 'u1'), inWh('3-A', 'wh-main'), site];
    const grid = buildLocationGrid(options, { warehouseNames: NAMES });
    expect(grid.some((s) => s.warehouseKey !== undefined || s.warehouseTitle !== undefined)).toBe(
      false,
    );
    expect(grid.map((s) => s.key)).toEqual(['unplaced', 'racks', 'sites']);
  });

  it('a place with no warehouse and no real warehouse at all is not grouped either', () => {
    const grid = buildLocationGrid([inWh('1-A', null), inWh('2-A', null)]);
    expect(grid.every((s) => s.warehouseKey === undefined)).toBe(true);
  });

  it('several warehouses: each gets its own sections and rows, so 3-A twice is two rows under two headings', () => {
    const grid = buildLocationGrid(
      [
        inWh('3-A', 'wh-main'),
        inWh('3-A', 'wh-big'),
        inWh('3-B', 'wh-big'),
        unp('wh-main', 'u1'),
        unp('wh-big', 'u2'),
      ],
      { warehouseNames: NAMES },
    );
    expect(grid.map((s) => [s.warehouseTitle, s.key])).toEqual([
      ['Big', 'unplaced'],
      ['Big', 'racks'],
      ['Main', 'unplaced'],
      ['Main', 'racks'],
    ]);
    const bigRacks = grid.find((s) => s.warehouseTitle === 'Big' && s.key === 'racks')!;
    expect(bigRacks.rows[0]!.options.map((o) => o.name)).toEqual(['3-A', '3-B']);
    const mainRacks = grid.find((s) => s.warehouseTitle === 'Main' && s.key === 'racks')!;
    expect(mainRacks.rows[0]!.options.map((o) => o.name)).toEqual(['3-A']);
  });

  it("the first warehouse asked for (the move's source) leads; a place with no warehouse comes last", () => {
    const grid = buildLocationGrid(
      [inWh('1-A', 'wh-big'), inWh('1-A', 'wh-main'), inWh('9-Z', null)],
      { warehouseNames: NAMES, firstWarehouseId: 'wh-main' },
    );
    expect(grid.map((s) => s.warehouseTitle)).toEqual(['Main', 'Big', 'No warehouse']);
  });

  it('a warehouse whose name is not known is still told apart', () => {
    const grid = buildLocationGrid([inWh('1-A', 'wh-main'), inWh('1-A', 'wh-x')], {
      warehouseNames: NAMES,
    });
    expect(grid.map((s) => s.warehouseTitle)).toEqual(['Main', UNKNOWN_WAREHOUSE_TITLE]);
  });

  it('two unreadable warehouses are numbered so they differ; one stays plain (N102 follow-up, C)', () => {
    const grid = buildLocationGrid(
      [inWh('1-A', 'wh-main'), inWh('1-A', 'wh-y'), inWh('1-A', 'wh-x')],
      { warehouseNames: NAMES },
    );
    expect(grid.map((s) => s.warehouseTitle)).toEqual([
      'Main',
      `${UNKNOWN_WAREHOUSE_TITLE} (1)`,
      `${UNKNOWN_WAREHOUSE_TITLE} (2)`,
    ]);
    expect(grid.map((s) => s.warehouseKey)).toEqual(['wh-main', 'wh-x', 'wh-y']);
  });

  it('a source with no warehouse leads when asked for by NO_WAREHOUSE_KEY (review 1070, 7)', () => {
    const grid = buildLocationGrid(
      [inWh('1-A', 'wh-main'), inWh('9-Z', null), inWh('1-A', 'wh-big')],
      {
        warehouseNames: NAMES,
        firstWarehouseId: NO_WAREHOUSE_KEY,
      },
    );
    expect(grid.map((s) => s.warehouseTitle)).toEqual(['No warehouse', 'Big', 'Main']);
  });

  it('search keeps the warehouse on the sections it leaves', () => {
    const grid = buildLocationGrid([inWh('3-A', 'wh-main'), inWh('4-A', 'wh-big')], {
      warehouseNames: NAMES,
    });
    const found = filterLocationGrid(grid, '4-a');
    expect(found.map((s) => s.warehouseTitle)).toEqual(['Big']);
  });
});
