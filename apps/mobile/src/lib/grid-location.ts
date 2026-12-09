/**
 * WHERE THE STOCK SITS, for the Items and Books Grid cards (N57).
 *
 * The owner asked for "rack information and what not" on the Grid: a card
 * names the rack (or crate, area or shelf) and the site, so a worker can walk
 * to the shelf from the card, without opening the record.
 *
 * Built from the item's HOLDINGS (`item_stock_levels` joined to `locations`),
 * never from the free-text `bin_location` or the stored rack keys alone: the
 * holdings are where the stock IS. The rules this keeps:
 *
 *   - A crate SITS ON a rack. One record's card names the crate by its own
 *     name ("Gray #4 on rack 43-B" already says which rack); a grouped card
 *     lists racks, so a crate on a rack counts as that rack.
 *   - `locations.kind` NULL is a Site. The warehouse's building row reads
 *     "No rack" (the web Items table's words); any other NULL-kind place (a
 *     room, a vehicle) keeps its own name. Never "Unplaced".
 *   - Unplaced is the Unplaced BUCKET (`kind = 'unplaced'`), stock nobody has
 *     put away. It is not `bin_location`.
 *
 * Pure: no React Native import, no Supabase client.
 */
import { rackPositionOfLocationName, type RackHoldingLike } from '@stockpilot/core';

/** One holding: a location with stock in it, and the location's kind. */
export interface PlaceHolding {
  name: string;
  /** `locations.kind`: rack, crate, area, staging, unplaced, or NULL (a Site). */
  kind: string | null;
  /** `locations.type`; only 'warehouse' matters (the building row of a Site). */
  type?: string | null;
  quantity: number;
}

/** The words the web Items table uses for its buckets. */
export const PLACE_WORDS = {
  unplaced: 'Unplaced',
  staging: 'Staging',
  site: 'No rack',
} as const;

/** Names shown before "+N". Two fit a card's line at the default text size. */
const SHOWN = 2;

interface Entry {
  label: string;
  /** A rack position that takes the "Rack" / "Racks" word in front of it. */
  rack: boolean;
  /** Racks, then racks named with their own word, then other places, the Site, Staging, Unplaced. */
  rank: number;
}

/** A rack named with its own word ("Rack 5", "racks north"): it takes no second "Rack". */
const OWN_RACK_WORD = /^racks?\b/i;

/** A rack position as an entry: prefixed, unless its name already says "Rack". */
function rackEntry(label: string): Entry {
  return OWN_RACK_WORD.test(label)
    ? { label, rack: false, rank: 0.5 }
    : { label, rack: true, rank: 0 };
}

function entryOf(h: PlaceHolding, mode: 'record' | 'group'): Entry | null {
  const name = (h.name ?? '').trim();
  switch (h.kind) {
    case 'rack': {
      const at = rackPositionOfLocationName(name, 'rack');
      return at ? rackEntry(at) : null;
    }
    case 'crate': {
      if (!name) return null;
      if (mode === 'group') {
        const at = rackPositionOfLocationName(name, 'crate');
        if (at && at !== name) return rackEntry(at);
      }
      return { label: name, rack: false, rank: 1 };
    }
    case 'staging':
      return { label: PLACE_WORDS.staging, rack: false, rank: 3 };
    case 'unplaced':
      return { label: PLACE_WORDS.unplaced, rack: false, rank: 4 };
    case null:
    case undefined:
      if (h.type === 'warehouse') return { label: PLACE_WORDS.site, rack: false, rank: 2 };
      return name ? { label: name, rack: false, rank: 1 } : null;
    default:
      // 'area' and any kind added later: a place with a name.
      return name ? { label: name, rack: false, rank: 1 } : null;
  }
}

function entriesOf(
  holdings: readonly (readonly PlaceHolding[] | null | undefined)[],
  mode: 'record' | 'group',
): Entry[] {
  const byLabel = new Map<string, Entry>();
  for (const list of holdings) {
    for (const h of list ?? []) {
      if (!(Number(h.quantity) > 0)) continue;
      const e = entryOf(h, mode);
      if (!e) continue;
      const seen = byLabel.get(e.label);
      if (!seen || e.rank < seen.rank) byLabel.set(e.label, e);
    }
  }
  return [...byLabel.values()].sort(
    (a, b) => a.rank - b.rank || a.label.localeCompare(b.label, undefined, { numeric: true }),
  );
}

/**
 * "Rack A3", "Racks A3, B1", "Racks A3, B1 +2", "Rack A3, Unplaced", "Unplaced",
 * "Rack 5". The prefixed racks sort first, so the one "Rack"/"Racks" word in
 * front always reads onto them.
 */
function formatEntries(entries: readonly Entry[]): string | null {
  if (entries.length === 0) return null;
  const shown = entries.slice(0, SHOWN);
  const more = entries.length - shown.length;
  const racks = shown.filter((e) => e.rack).length;
  const prefix = racks === 0 ? '' : racks === 1 ? 'Rack ' : 'Racks ';
  const text = prefix + shown.map((e) => e.label).join(', ');
  return more > 0 ? `${text} +${more}` : text;
}

/** Where ONE record's stock sits, or null when no holding is known. */
export function gridPlaceText(holdings: readonly PlaceHolding[] | null | undefined): string | null {
  return formatEntries(entriesOf([holdings], 'record'));
}

/** The racks a GROUPED card's placements sit on, across all of them. */
export function gridGroupPlaces(
  holdingsPerRecord: readonly (readonly PlaceHolding[] | null | undefined)[],
): string | null {
  return formatEntries(entriesOf(holdingsPerRecord, 'group'));
}

/** The card's line: "Rack A3 · North Warehouse", "Unplaced · North Warehouse". */
export function gridLocationLabel(parts: {
  place: string | null | undefined;
  site: string | null | undefined;
}): string | null {
  const line = [parts.place, parts.site]
    .map((p) => (p ?? '').trim())
    .filter(Boolean)
    .join(' · ');
  return line || null;
}

/**
 * The rack and crate holdings only, per item, for the rack rule
 * (`resolvePlacement` in @stockpilot/core). The Staging and Unplaced buckets
 * and Sites are not racks, and a split counted over them would be wrong.
 */
export function rackHoldingsByItem(
  places: ReadonlyMap<string, readonly PlaceHolding[]>,
): Map<string, RackHoldingLike[]> {
  const out = new Map<string, RackHoldingLike[]>();
  for (const [id, list] of places) {
    const racks = list
      .filter((h) => h.kind === 'rack' || h.kind === 'crate')
      .map((h) => ({ name: h.name, kind: h.kind, quantity: h.quantity }));
    if (racks.length > 0) out.set(id, racks);
  }
  return out;
}
