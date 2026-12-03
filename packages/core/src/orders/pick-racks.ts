import { z } from 'zod';

import type { RackHoldingLike } from '../inventory/rack-holdings';
import { withEntryBudget } from '../schemas/entry-budget';

/**
 * The picker confirms or changes the rack at pick time (migration 0495).
 *
 * The pick screen reads `pick_rack_options(order)`: per order line, the places
 * in the order's warehouse holding the line's item, in the order the draw
 * engine takes them (racks, crates and Sites by age, Unplaced last, never
 * Staging), each with `ahead_quantity`, what the automatic draw takes from
 * every place before it (places the screen does not list included: another
 * warehouse, the organization level, a deleted rack). So the automatic split
 * for any quantity is known without asking the database again
 * (`suggestedPickRacks`), and the suggested rack comes first.
 *
 * A line the picker leaves alone sends nothing and is drawn exactly as today.
 * A line where the picker chose racks sends `{ lineId, racks: [{ locationId,
 * quantity }] }` to `complete_picking_with_racks`, which checks every rack
 * (the refusal codes below) and draws exactly those holdings.
 *
 * Shared by the web (pick screen, server action, /api/v1) and the phone,
 * dependency-free apart from zod, so both say the same sentences.
 */

/** One row of `pick_rack_options`, as the web and /api/v1 hand it on. */
export interface PickRackOption {
  lineId: string;
  itemId: string;
  locationId: string;
  locationName: string;
  /** locations.kind: 'rack', 'crate', 'unplaced', or null for a Site. */
  locationKind: string | null;
  /** The rack a crate sits on, else null. */
  parentName: string | null;
  quantity: number;
  /** 1 = the first place the automatic draw takes the item from. */
  drawRank: number;
  /** What the automatic draw takes before this place (every place counted). */
  aheadQuantity: number;
}

/** One rack and the quantity the picker took from it. */
export interface PickRackTake {
  locationId: string;
  quantity: number;
}

/** The racks chosen for one order line. */
export interface PickRackLineChoice {
  lineId: string;
  racks: PickRackTake[];
}

/** The database's own bounds (0495 _pick_racks_parse). */
export const PICK_RACKS_MAX_LINES = 500;
export const PICK_RACKS_MAX_PER_LINE = 50;

/** At most four decimal places, as item_stock_levels.quantity holds. */
function hasAtMostFourDecimals(n: number): boolean {
  return Math.abs(Math.round(n * 10_000) - n * 10_000) < 1e-6;
}

export const pickRackTakeSchema = z.object({
  locationId: z.string().uuid(),
  quantity: z
    .number()
    .positive('Each rack needs a quantity above zero.')
    .max(9_999_999_999)
    .refine(hasAtMostFourDecimals, 'A rack quantity has at most four decimal places.'),
});

/**
 * The optional `racks` of a Complete picking request (web action and /api/v1).
 * A list inside a list, so it sits behind the request entry budget; at most
 * 500 lines of 50 racks, the database's own bounds, is 25,500 entries.
 */
export const pickRacksChoiceSchema = withEntryBudget(
  z
    .array(
      z.object({
        lineId: z.string().uuid(),
        racks: z.array(pickRackTakeSchema).min(1).max(PICK_RACKS_MAX_PER_LINE),
      }),
    )
    .max(PICK_RACKS_MAX_LINES),
);

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

/**
 * The automatic split for `picking` units over one line's options: what the
 * draw engine takes from each listed place, in its order. Places it would not
 * reach are left out. When places the screen does not list come first, the
 * listed ones give less than `picking` (see `pickRacksUnlisted`).
 */
export function suggestedPickRacks(
  options: readonly PickRackOption[],
  picking: number,
): PickRackTake[] {
  if (!(picking > 0)) return [];
  return [...options]
    .sort((a, b) => a.drawRank - b.drawRank)
    .map((o) => ({
      locationId: o.locationId,
      quantity: round4(Math.min(o.quantity, Math.max(0, picking - o.aheadQuantity))),
    }))
    .filter((t) => t.quantity > 0);
}

/** What the automatic draw would take from places the screen does not list. */
export function pickRacksUnlisted(options: readonly PickRackOption[], picking: number): number {
  const listed = suggestedPickRacks(options, picking).reduce((s, t) => s + t.quantity, 0);
  return Math.max(0, round4(picking - listed));
}

/** The sum of a line's chosen racks (four decimals, as the database adds). */
export function pickRacksTotal(racks: readonly PickRackTake[]): number {
  return round4(racks.reduce((s, t) => s + t.quantity, 0));
}

/** How a place reads on the pick screen: "Blue 1 (on Rack 2-C)" for a crate. */
export function pickRackPlaceLabel(o: {
  locationName: string;
  locationKind: string | null;
  parentName: string | null;
}): string {
  if (o.locationKind === 'crate' && o.parentName) return `${o.locationName} (on ${o.parentName})`;
  return o.locationName;
}

/** The refusal codes of complete_picking_with_racks (0495). */
export const PICK_RACK_REFUSAL_CODES = [
  'pick_racks_invalid',
  'pick_racks_duplicate_line',
  'pick_racks_line_not_on_order',
  'pick_rack_quantity_invalid',
  'pick_rack_duplicate',
  'pick_racks_sum_mismatch',
  'pick_rack_not_found',
  'pick_rack_wrong_warehouse',
  'pick_rack_staging',
  'pick_rack_not_holding',
  'pick_rack_short',
] as const;
export type PickRackRefusalCode = (typeof PICK_RACK_REFUSAL_CODES)[number];

/** One sentence per refusal, for people (web toast, phone alert, API message). */
export const PICK_RACK_REFUSAL_COPY: Record<PickRackRefusalCode, string> = {
  pick_racks_invalid:
    'The racks chosen for this pick could not be read. Reload the page and choose them again.',
  pick_racks_duplicate_line:
    'A line was listed twice in the racks chosen. Reload the page and choose them again.',
  pick_racks_line_not_on_order:
    'A line in the racks chosen is no longer on this order. Reload the page and choose them again.',
  pick_rack_quantity_invalid:
    'Each rack needs a quantity above zero, with at most four decimal places.',
  pick_rack_duplicate: 'The same rack is listed twice for one line. Enter its quantity once.',
  pick_racks_sum_mismatch:
    'The racks chosen for a line do not add up to the quantity being picked. Make them match, or choose Use suggested.',
  pick_rack_not_found: 'A rack you chose no longer exists. Reload the page to see where the item is now.',
  pick_rack_wrong_warehouse:
    "A rack you chose is not in this order's warehouse. Choose a rack in this warehouse.",
  pick_rack_staging: "Stock in Staging can't be picked. Put it away first, or choose another rack.",
  pick_rack_not_holding:
    'A rack you chose no longer holds this item. Reload the page to see where it is now.',
  pick_rack_short:
    'A rack you chose holds less than the quantity you chose from it. Reload the page to see what it holds now.',
};

/** The refusal code a database error message names, or null. */
export function pickRackRefusalCode(message: string | null | undefined): PickRackRefusalCode | null {
  const m = (message ?? '').trim();
  return (PICK_RACK_REFUSAL_CODES as readonly string[]).includes(m) ? (m as PickRackRefusalCode) : null;
}

/** The refusal's JSON detail (0495 raises it as text), read leniently. */
export interface PickRackRefusalDetail {
  lineId: string | null;
  locationId: string | null;
  holds: number | null;
  chosen: number | null;
  picking: number | null;
}

export function parsePickRackRefusalDetail(detail: string | null | undefined): PickRackRefusalDetail {
  const out: PickRackRefusalDetail = {
    lineId: null,
    locationId: null,
    holds: null,
    chosen: null,
    picking: null,
  };
  if (!detail) return out;
  let j: unknown;
  try {
    j = JSON.parse(detail);
  } catch {
    return out;
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return out;
  const o = j as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v : null);
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  out.lineId = str(o.line_id);
  out.locationId = str(o.location_id);
  out.holds = num(o.holds);
  out.chosen = num(o.chosen);
  out.picking = num(o.picking);
  return out;
}

/**
 * The sentence for a refusal, with its numbers when the database gave them,
 * and the item's name in front when the caller knows the line.
 */
export function pickRackRefusalSentence(
  code: PickRackRefusalCode,
  detail?: Partial<PickRackRefusalDetail> | null,
  itemName?: string | null,
): string {
  let s: string = PICK_RACK_REFUSAL_COPY[code];
  if (code === 'pick_racks_sum_mismatch' && detail?.chosen != null && detail?.picking != null) {
    s = `The racks chosen add up to ${detail.chosen}, but the line is picking ${detail.picking}. Make them match, or choose Use suggested.`;
  }
  if (code === 'pick_rack_short' && detail?.holds != null && detail?.chosen != null) {
    s = `A rack you chose holds ${detail.holds}, less than the ${detail.chosen} you chose from it. Reload the page to see what it holds now.`;
  }
  return itemName ? `${itemName}: ${s}` : s;
}

/**
 * The pick slip's racks (0495): per item, its rack and crate holdings in the
 * order the pick takes them (each carries `drawOrder`, so formatRackHoldings
 * lists them that way). Sites and Unplaced are left out, as the slip always
 * has. Two lines of one item share the first line's list.
 */
export function pickRackHoldingsByItem(
  options: readonly PickRackOption[],
): Map<string, RackHoldingLike[]> {
  const firstLine = new Map<string, string>();
  const out = new Map<string, RackHoldingLike[]>();
  for (const o of [...options].sort((a, b) => a.drawRank - b.drawRank)) {
    const line = firstLine.get(o.itemId) ?? o.lineId;
    firstLine.set(o.itemId, line);
    if (line !== o.lineId) continue;
    if (o.locationKind !== 'rack' && o.locationKind !== 'crate') continue;
    const list = out.get(o.itemId) ?? [];
    list.push({ name: o.locationName, quantity: o.quantity, kind: o.locationKind, drawOrder: o.drawRank });
    out.set(o.itemId, list);
  }
  return out;
}
