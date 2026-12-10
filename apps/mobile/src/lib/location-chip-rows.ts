/**
 * THE DESTINATION CHIPS IN AISLE ROWS (N71), for Move stock and put-away
 * (components/move-stock-modal.tsx).
 *
 * The chips came in the order the locations read returned them, by name as
 * text, so "3-A" came after "29-C" and a warehouse with many racks was one
 * long wrap of chips. This lays them out the way the web's rack grid does
 * (N64, apps/web/src/lib/locations/location-grid.ts, #1022): racks grouped
 * into rows by aisle (the "28" of "28-A", the "A" of "A3"), the rows in
 * natural order (3 before 28), each row sorted by the rest. The same aisle
 * rule and natural order as the web, kept here as the phone's copy while the
 * web's is not on main; once both are, they can move to @stockpilot/core.
 *
 * Pure, and it decides nothing about what is offered: the caller hands in
 * exactly the chips it offered before and gets every one of them back, once.
 * Unplaced stays first (the easy way off a rack), with no header; then the
 * aisle rows; then rack names that fit no pattern ("Other"); then crates.
 */

export interface ChipOption {
  name: string;
  /** locations.kind: 'rack' | 'crate' | 'unplaced', or another kind / null. */
  kind: string | null;
}

export interface ChipRow<T extends ChipOption> {
  /** Stable key for React. */
  key: string;
  /** The aisle ("28", "A"), "Other", "Crates", or null for Unplaced. */
  header: string | null;
  options: T[];
}

/** The heading of the row for rack names that fit no aisle pattern. */
export const OTHER_ROW_HEADER = 'Other';
/** The heading of the crates' row. */
export const CRATES_ROW_HEADER = 'Crates';

/** Natural, case-insensitive order: "3-A" before "28-A". Ties break by code
 *  point so the order never depends on the input order. */
export function naturalCompare(a: string, b: string): number {
  const byValue = a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
  if (byValue !== 0) return byValue;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The aisle part of a rack name, and the rest (the web's rule, N64).
 *
 *   "28-A" -> 28 / A      "12-B-2" -> 12 / B-2     "12B" -> 12 / B
 *   "A3"   -> A  / 3      "WH-4"   -> WH / 4
 *
 * A leading number is read by value ("03-B" is aisle 3). Letters are
 * upper-cased so "a3" and "A4" share a row. Anything else ("Blue Shelf",
 * "Rack 5", a bare "100") gives null and goes to the "Other" row.
 */
export function rackAisle(name: string): { aisle: string; rest: string } | null {
  const trimmed = name.trim();
  const numberFirst = /^(\d+)(?:-(.+)|([A-Za-z].*))$/.exec(trimmed);
  if (numberFirst) {
    return { aisle: String(Number(numberFirst[1])), rest: (numberFirst[2] ?? numberFirst[3])! };
  }
  const lettersFirst = /^([A-Za-z]+)-?(\d.*)$/.exec(trimmed);
  if (lettersFirst) {
    return { aisle: lettersFirst[1]!.toUpperCase(), rest: lettersFirst[2]! };
  }
  return null;
}

/** Lay the offered destination chips out as rows. */
export function buildLocationChipRows<T extends ChipOption>(options: readonly T[]): ChipRow<T>[] {
  const byName = (a: T, b: T) => naturalCompare(a.name, b.name);
  const unplaced: T[] = [];
  const crates: T[] = [];
  const other: T[] = [];
  const aisles = new Map<string, { option: T; rest: string }[]>();
  for (const option of options) {
    if (option.kind === 'unplaced') {
      unplaced.push(option);
      continue;
    }
    if (option.kind === 'crate') {
      crates.push(option);
      continue;
    }
    const parts = option.kind === 'rack' ? rackAisle(option.name) : null;
    if (!parts) {
      other.push(option);
      continue;
    }
    const list = aisles.get(parts.aisle) ?? [];
    list.push({ option, rest: parts.rest });
    aisles.set(parts.aisle, list);
  }
  const rows: ChipRow<T>[] = [];
  if (unplaced.length > 0)
    rows.push({ key: 'unplaced', header: null, options: unplaced.sort(byName) });
  // Number aisles first, then letter aisles: natural order puts digits first.
  for (const aisle of [...aisles.keys()].sort(naturalCompare)) {
    rows.push({
      key: `aisle:${aisle}`,
      header: aisle,
      options: aisles
        .get(aisle)!
        .sort((a, b) => naturalCompare(a.rest, b.rest) || byName(a.option, b.option))
        .map((e) => e.option),
    });
  }
  if (other.length > 0)
    rows.push({ key: 'other', header: OTHER_ROW_HEADER, options: other.sort(byName) });
  if (crates.length > 0)
    rows.push({ key: 'crates', header: CRATES_ROW_HEADER, options: crates.sort(byName) });
  return rows;
}
