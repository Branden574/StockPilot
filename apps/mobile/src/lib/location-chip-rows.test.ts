import { describe, expect, it } from 'vitest';

import {
  CRATES_ROW_HEADER,
  OTHER_ROW_HEADER,
  buildLocationChipRows,
  naturalCompare,
  rackAisle,
} from './location-chip-rows';

const rack = (name: string) => ({ id: `r-${name}`, name, kind: 'rack' as string | null });
const crate = (name: string) => ({ id: `c-${name}`, name, kind: 'crate' as string | null });
const unplaced = { id: 'u', name: 'Unplaced', kind: 'unplaced' as string | null };

const names = (
  rows: ReturnType<typeof buildLocationChipRows<{ id: string; name: string; kind: string | null }>>,
) => rows.map((r) => [r.header, r.options.map((o) => o.name)]);

describe('naturalCompare', () => {
  it('puts 3-A before 29-C (text order put it after)', () => {
    expect(['29-C', '3-A', '12-B'].sort(naturalCompare)).toEqual(['3-A', '12-B', '29-C']);
  });
  it('is case-insensitive and stable on ties', () => {
    expect(['b1', 'A2', 'a2'].sort(naturalCompare)).toEqual(['A2', 'a2', 'b1']);
  });
});

describe('rackAisle', () => {
  it.each([
    ['28-A', '28', 'A'],
    ['12-B-2', '12', 'B-2'],
    ['12B', '12', 'B'],
    ['03-B', '3', 'B'],
    ['A3', 'A', '3'],
    ['wh-4', 'WH', '4'],
  ])('%s -> aisle %s, rest %s', (name, aisle, rest) => {
    expect(rackAisle(name)).toEqual({ aisle, rest });
  });
  it.each(['Blue Shelf', 'Rack 5', '100', ''])('%s fits no pattern', (name) => {
    expect(rackAisle(name)).toBeNull();
  });
});

describe('buildLocationChipRows', () => {
  it('groups racks into aisle rows in natural order, each row sorted by the rest', () => {
    const rows = buildLocationChipRows([
      rack('29-C'),
      rack('3-B'),
      rack('29-A'),
      rack('3-A'),
      rack('A3'),
      rack('A1'),
    ]);
    expect(names(rows)).toEqual([
      ['3', ['3-A', '3-B']],
      ['29', ['29-A', '29-C']],
      ['A', ['A1', 'A3']],
    ]);
  });

  it('keeps Unplaced first in a row with no header, then racks, Other, crates', () => {
    const rows = buildLocationChipRows([
      crate('Gray #4 on rack 3-A'),
      rack('Blue Shelf'),
      rack('10-A'),
      unplaced,
      crate('Blue #2'),
      rack('2-A'),
    ]);
    expect(names(rows)).toEqual([
      [null, ['Unplaced']],
      ['2', ['2-A']],
      ['10', ['10-A']],
      [OTHER_ROW_HEADER, ['Blue Shelf']],
      [CRATES_ROW_HEADER, ['Blue #2', 'Gray #4 on rack 3-A']],
    ]);
  });

  it('keeps every option it is given exactly once (it only arranges)', () => {
    const input = [
      rack('1-A'),
      rack('Zone'),
      crate('X'),
      unplaced,
      { id: 's', name: 'Site', kind: null },
    ];
    const out = buildLocationChipRows(input).flatMap((r) => r.options);
    expect(out).toHaveLength(input.length);
    expect(new Set(out.map((o) => o.id))).toEqual(new Set(input.map((o) => o.id)));
  });

  it('gives an empty list no rows', () => {
    expect(buildLocationChipRows([])).toEqual([]);
  });

  it('gives each row a stable key', () => {
    const keys = buildLocationChipRows([unplaced, rack('3-A'), rack('Zone'), crate('X')]).map(
      (r) => r.key,
    );
    expect(keys).toEqual(['unplaced', 'aisle:3', 'other', 'crates']);
  });
});
