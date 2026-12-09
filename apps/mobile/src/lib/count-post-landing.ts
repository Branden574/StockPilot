/**
 * Where a count's differences land, for the Post confirm (F8-2). The server
 * stamps each counted line with the one rack or crate that held the item
 * (cycle_count_lines.counted_location_id, 0342); a line with none lands as
 * Unplaced stock. The phone reads those two facts again when Post is pressed
 * (the screen's own copy can trail a sync), so the sentence is never stale.
 * No React Native import, so it runs under vitest.
 */

import { formatHoldingLabel } from '@stockpilot/core';

import { fetchAllCycleCountLines, type CycleCountLinesClient } from './cycle-count-lines-fetch';
import { fetchAllRowsByIds, idReadSelect, type IdReadClient } from './id-batches';

/** How many lines the confirm names before it says how many more there are. */
export const POST_LANDING_MAX_LINES = 8;

export interface LandingLine {
  id: string;
  itemName: string;
  expected: number;
  counted: number | null;
}

/** The place per line id, as the server holds it: null is "no single place" (Unplaced). */
export type LandingPlaces = ReadonlyMap<string, string | null>;

/**
 * Reads each line's place for a count: the line's counted_location_id, then
 * the name of each distinct place. Null when either read does not answer, so
 * the confirm then says what it always has, never a guess.
 */
export async function readLandingPlaces(
  client: CycleCountLinesClient & IdReadClient,
  cycleCountId: string,
): Promise<LandingPlaces | null> {
  try {
    const { data, error } = await fetchAllCycleCountLines(client, cycleCountId);
    if (error || !data) return null;
    const locationIds = [
      ...new Set(
        data
          .map((r) => r.counted_location_id as string | null | undefined)
          .filter((x): x is string => typeof x === 'string' && x !== ''),
      ),
    ];
    const names = new Map<string, string>();
    if (locationIds.length > 0) {
      const rows = await fetchAllRowsByIds<{ id: string; name: string; kind: string | null }>(
        locationIds,
        (batch) => (from, to) =>
          idReadSelect(client, 'locations', 'id, name, kind')
            .in('id', batch)
            .order('id', { ascending: true })
            .range(from, to) as never,
      );
      for (const r of rows) names.set(r.id, formatHoldingLabel(r.kind ?? null, r.name));
    }
    const places = new Map<string, string | null>();
    for (const r of data) {
      const loc = (r.counted_location_id as string | null | undefined) ?? null;
      // A place the read could not name is not claimed: that line is named without one.
      if (loc === null) places.set(r.id as string, null);
      else if (names.has(loc)) places.set(r.id as string, names.get(loc) ?? null);
    }
    return places;
  } catch {
    return null;
  }
}

/** "+3" / "-2": the signed difference, as the line shows it. */
function signed(n: number): string {
  return `${n > 0 ? '+' : ''}${n}`;
}

/**
 * One line of the confirm per counted line with a difference, in screen order:
 * "Item name: +3, Rack A-1". A line the server has no single place for lands as
 * Unplaced. Lines whose place could not be read are named without one.
 */
export function postLandingLines(
  lines: readonly LandingLine[],
  places: LandingPlaces,
  max: number = POST_LANDING_MAX_LINES,
): string[] {
  const out: string[] = [];
  const diff = lines.filter((l) => l.counted !== null && l.counted !== l.expected);
  for (const l of diff.slice(0, max)) {
    const delta = signed((l.counted as number) - l.expected);
    if (!places.has(l.id)) {
      out.push(`${l.itemName}: ${delta}`);
    } else {
      out.push(`${l.itemName}: ${delta}, ${places.get(l.id) ?? 'Unplaced'}`);
    }
  }
  if (diff.length > max) out.push(`and ${diff.length - max} more with a difference.`);
  return out;
}

/** The confirm's message: the sentence it always had, then each difference and where it lands. */
export function postConfirmMessage(base: string, landing: readonly string[]): string {
  return landing.length === 0 ? base : `${base}\n\n${landing.join('\n')}`;
}
