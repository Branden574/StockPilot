import { formatRackPosition, isSiteLocation } from '@stockpilot/core';

/**
 * THE RACK GRID (N64): how a put-away or move dialog lays out the places it
 * offers, as tiles instead of one long dropdown.
 *
 * The dropdown sorted names as text, so "3-A" came after "29-C" and an
 * operator with 90 racks scrolled a single column to find theirs. The grid
 * groups racks into rows by aisle (the "28" of "28-A", the "A" of "A3"), puts
 * the rows in natural order (3 before 28), and sorts each row by the rest, so
 * a row reads 28-A, 28-B, 28-C. Crates and sites get their own sections.
 *
 * Pure: the component (components/inventory/location-grid-picker.tsx) and its
 * tests share it, and it decides nothing about what may be offered. The caller
 * hands in exactly the destinations its dialog offered before; the grid only
 * arranges them. The one exception is Staging, which no dialog offers as a
 * destination and the grid drops if it is ever handed one.
 */
export interface LocationGridOption {
  id: string;
  name: string;
  /** locations.kind: 'rack' | 'crate' | 'unplaced', or ''/null for a Site. */
  kind: string | null;
  /** locations.type, which tells a Site from a legacy NULL-kind shelf or bin. */
  type?: string | null;
  /** For a crate: the rack it SITS ON (locations.rack_number / rack_row). */
  rackNumber?: string | null;
  rackRow?: string | null;
  /** The warehouse the place is in. Only read when the options span more than
   *  one warehouse (Transfer stock may cross warehouses), to group them. */
  warehouseId?: string | null;
}

export type LocationGridSectionKey = 'unplaced' | 'racks' | 'crates' | 'sites';

export interface LocationGridRow {
  /** Stable key for React and for keyboard navigation. */
  key: string;
  /** The aisle ("28", "A"), "Other" for names that fit no pattern, or null. */
  header: string | null;
  options: LocationGridOption[];
}

export interface LocationGridSection {
  key: LocationGridSectionKey;
  /** The section heading, or null for the Unplaced bucket (its tile says it). */
  title: string | null;
  rows: LocationGridRow[];
  /** Set only when the grid spans several warehouses: which one this section
   *  belongs to, and the name shown above its first section (N102). */
  warehouseKey?: string;
  warehouseTitle?: string;
}

/** What the grid shows for places that belong to no warehouse (N102). */
export const NO_WAREHOUSE_TITLE = 'No warehouse';
/** A warehouse whose name the viewer's list does not hold (N102). */
export const UNKNOWN_WAREHOUSE_TITLE = 'Warehouse name not available';
/** The key a place with no warehouse groups under; pass it as `firstWarehouseId`
 *  when a move's source has no warehouse. */
export const NO_WAREHOUSE_KEY = '__none__';

export interface LocationGridLayoutOptions {
  /** Warehouse id -> name, for the headings used when places span warehouses. */
  warehouseNames?: Readonly<Record<string, string>>;
  /** The warehouse listed first (a move's source warehouse). */
  firstWarehouseId?: string | null;
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** Natural, case-insensitive order: "3-A" before "28-A". Ties break by code
 *  point so the order never depends on the input order. */
export function naturalCompare(a: string, b: string): number {
  const byValue = collator.compare(a, b);
  if (byValue !== 0) return byValue;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The aisle part of a rack name, and the rest.
 *
 *   "28-A" -> 28 / A      "12-B-2" -> 12 / B-2     "12B" -> 12 / B
 *   "A3"   -> A  / 3      "Warehouse A"   -> DC / 4
 *
 * A leading number is read by value ("03-B" is aisle 3). Letters are
 * upper-cased so "a3" and "A4" share a row. Anything else ("Blue Shelf",
 * "Rack 5", a bare "100") gives null and goes to the final group.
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

/** The heading of the row for names that fit no pattern. */
export const OTHER_ROW_HEADER = 'Other';

function sectionOf(option: LocationGridOption): LocationGridSectionKey | null {
  const kind = option.kind || null;
  if (kind === 'staging') return null;
  if (kind === 'unplaced') return 'unplaced';
  if (kind === 'crate') return 'crates';
  if (isSiteLocation({ type: option.type ?? null, kind })) return 'sites';
  return 'racks';
}

const SECTION_TITLES: Record<LocationGridSectionKey, string | null> = {
  unplaced: null,
  racks: 'Racks',
  crates: 'Crates',
  sites: 'Sites',
};

const SECTION_ORDER: readonly LocationGridSectionKey[] = ['unplaced', 'racks', 'crates', 'sites'];

const byName = (a: LocationGridOption, b: LocationGridOption) => naturalCompare(a.name, b.name);

function rackRows(racks: readonly LocationGridOption[]): LocationGridRow[] {
  const aisles = new Map<string, Array<{ option: LocationGridOption; rest: string }>>();
  const other: LocationGridOption[] = [];
  for (const option of racks) {
    const parts = rackAisle(option.name);
    if (!parts) {
      other.push(option);
      continue;
    }
    const list = aisles.get(parts.aisle) ?? [];
    list.push({ option, rest: parts.rest });
    aisles.set(parts.aisle, list);
  }
  // Number aisles first, then letter aisles: the natural collator already
  // puts digits before letters.
  const rows: LocationGridRow[] = [...aisles.keys()].sort(naturalCompare).map((aisle) => ({
    key: `aisle:${aisle}`,
    header: aisle,
    options: aisles
      .get(aisle)!
      .sort((a, b) => naturalCompare(a.rest, b.rest) || byName(a.option, b.option))
      .map((e) => e.option),
  }));
  if (other.length > 0) {
    rows.push({ key: 'other', header: OTHER_ROW_HEADER, options: other.sort(byName) });
  }
  return rows;
}

function buildSections(options: readonly LocationGridOption[]): LocationGridSection[] {
  const buckets = new Map<LocationGridSectionKey, LocationGridOption[]>();
  for (const option of options) {
    const key = sectionOf(option);
    if (!key) continue;
    const list = buckets.get(key) ?? [];
    list.push(option);
    buckets.set(key, list);
  }
  const sections: LocationGridSection[] = [];
  for (const key of SECTION_ORDER) {
    const list = buckets.get(key);
    if (!list || list.length === 0) continue;
    const rows =
      key === 'racks'
        ? rackRows(list)
        : [{ key: `${key}:all`, header: null, options: [...list].sort(byName) }];
    sections.push({ key, title: SECTION_TITLES[key], rows });
  }
  return sections;
}

/**
 * Lay the offered destinations out as sections of rows.
 *
 * When the places span more than one warehouse (Transfer stock may move stock
 * between warehouses), each warehouse gets its own sections and rows, tagged
 * with the warehouse, so "3-A" of one warehouse and "3-A" of another are not
 * merged into one aisle row and the three "Unplaced" tiles are told apart
 * (N102). Warehouses run by name, the move's own first, places with no
 * warehouse last. Places in one warehouse lay out exactly as before.
 */
export function buildLocationGrid(
  options: readonly LocationGridOption[],
  layout: LocationGridLayoutOptions = {},
): LocationGridSection[] {
  const shown = options.filter((o) => sectionOf(o) !== null);
  const keyOf = (o: LocationGridOption) => o.warehouseId ?? NO_WAREHOUSE_KEY;
  // Group only when the places span two or more REAL warehouses: a warehouse-
  // less place (every organization's default Site) is not a second warehouse.
  const realWarehouses = new Set(
    shown.map((o) => o.warehouseId).filter((id): id is string => !!id),
  );
  if (realWarehouses.size <= 1) return buildSections(options);
  const warehouses = new Set(shown.map(keyOf));

  const names = layout.warehouseNames ?? {};
  const titleOf = (key: string) =>
    key === NO_WAREHOUSE_KEY ? NO_WAREHOUSE_TITLE : (names[key] ?? UNKNOWN_WAREHOUSE_TITLE);
  const first = layout.firstWarehouseId ?? null;
  const ordered = [...warehouses].sort((a, b) => {
    if (a === b) return 0;
    if (a === first) return -1;
    if (b === first) return 1;
    if (a === NO_WAREHOUSE_KEY) return 1;
    if (b === NO_WAREHOUSE_KEY) return -1;
    // A warehouse with no known name goes after the named ones.
    const unknownA = names[a] === undefined;
    const unknownB = names[b] === undefined;
    if (unknownA !== unknownB) return unknownA ? 1 : -1;
    return naturalCompare(titleOf(a), titleOf(b)) || naturalCompare(a, b);
  });
  // Two or more warehouses with no readable name would all read the same, so
  // they are numbered in the order shown; a lone one keeps the plain wording.
  const unreadable = ordered.filter((key) => key !== NO_WAREHOUSE_KEY && names[key] === undefined);
  const headingOf = (key: string) =>
    unreadable.length > 1 && unreadable.includes(key)
      ? `${UNKNOWN_WAREHOUSE_TITLE} (${unreadable.indexOf(key) + 1})`
      : titleOf(key);
  return ordered.flatMap((key) =>
    buildSections(shown.filter((o) => keyOf(o) === key)).map((section) => ({
      ...section,
      warehouseKey: key,
      warehouseTitle: headingOf(key),
    })),
  );
}

/** The rack a crate sits on, as "28-A", or ''. */
export function crateRackLabel(option: LocationGridOption): string {
  if (option.kind !== 'crate') return '';
  return formatRackPosition({ rackNumber: option.rackNumber, rackRow: option.rackRow });
}

/** The crate's "on rack 28-A" line, or '' when it sits on no rack or its own
 *  name already says it ("Blue #42 on rack 22-B", how the put-away names one). */
export function crateOnRackDetail(option: LocationGridOption): string {
  const rack = crateRackLabel(option);
  if (!rack || /\bon rack\b/i.test(option.name)) return '';
  return `on rack ${rack}`;
}

/**
 * Narrow the grid to tiles whose name (or, for a crate, the rack it sits on)
 * contains the search text, case-insensitively. Rows and sections left empty
 * are dropped. An empty search returns the same grid.
 */
export function filterLocationGrid(
  sections: LocationGridSection[],
  query: string,
): LocationGridSection[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return sections;
  const matches = (o: LocationGridOption) =>
    o.name.toLowerCase().includes(needle) || crateRackLabel(o).toLowerCase().includes(needle);
  return sections
    .map((section) => ({
      ...section,
      rows: section.rows
        .map((row) => ({ ...row, options: row.options.filter(matches) }))
        .filter((row) => row.options.length > 0),
    }))
    .filter((section) => section.rows.length > 0);
}

/** Prefix a kind word unless the name already starts with it ("Rack 5"). */
function withKindWord(word: string, name: string): string {
  return new RegExp(`^${word}s?\\b`, 'i').test(name) ? name : `${word} ${name}`;
}

/**
 * A placement read aloud by its own kind (review of #1022, finding 6): a rack
 * "Rack 28-A", an area "Area Dock", a legacy NULL-kind shelf or bin "Shelf 3"
 * or "Bin 7", never "Rack Shelf 3". A kind the app does not name is read by
 * its name alone.
 */
function placementKindWord(option: LocationGridOption, name: string): string {
  const kind = option.kind || null;
  if (kind === 'rack') return withKindWord('Rack', name);
  if (kind === 'area') return withKindWord('Area', name);
  const type = (option.type ?? '').toLowerCase();
  if (!kind && type === 'shelf') return withKindWord('Shelf', name);
  if (!kind && type === 'bin') return withKindWord('Bin', name);
  return name;
}

/**
 * The tile's accessible name: "Rack 28-A", "Crate Gray #4, on rack 28-A",
 * "Site North Building", "Unplaced, off the rack, stock kept", with ", 12 here"
 * when the item already has stock there.
 */
export function locationTileName(
  option: LocationGridOption,
  quantityHere?: number,
  warehouseTitle?: string,
): string {
  let label: string;
  switch (sectionOf(option)) {
    case 'unplaced':
      label = `${option.name}, off the rack, stock kept`;
      break;
    case 'crates': {
      const onRack = crateOnRackDetail(option);
      label = withKindWord('Crate', option.name) + (onRack ? `, ${onRack}` : '');
      break;
    }
    case 'sites':
      label = withKindWord('Site', option.name);
      break;
    default:
      label = placementKindWord(option, option.name);
  }
  // The warehouse only when the grid is grouped, so same-named tiles in two
  // warehouses are told apart when a screen reader reads the cell (N102).
  const named = warehouseTitle ? `${label}, ${warehouseTitle}` : label;
  return quantityHere && quantityHere > 0 ? `${named}, ${quantityHere} here` : named;
}

/** Sum already-loaded holdings into the grid's quantity-by-place map. */
export function quantitiesByLocation(
  holdings: ReadonlyArray<{ locationId: string; quantity: number }> | null | undefined,
): Record<string, number> | undefined {
  if (!holdings || holdings.length === 0) return undefined;
  const out: Record<string, number> = {};
  for (const h of holdings) out[h.locationId] = (out[h.locationId] ?? 0) + h.quantity;
  return out;
}
