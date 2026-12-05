import { z } from 'zod';

import type { RackHoldingLike } from '../inventory/rack-holdings';
import { withEntryBudget } from '../schemas/entry-budget';

import type { CompletionProjection } from './readiness';

/**
 * The picker confirms or changes the rack at pick time (migration 0495).
 *
 * The pick screen reads `pick_rack_options(order)`: per order line, the places
 * in the order's warehouse holding the line's item that the reader may see,
 * in the order the draw engine takes them (racks, crates and Sites by age,
 * Unplaced last, never Staging). The database works out the automatic split
 * for the line's owed quantity: what it takes from each listed place
 * (`suggestedTake`) and ONE number a line for every place it does not list
 * (`unlistedTake`: since 0496 a pick takes only from live places in the
 * order's warehouse or at organization level, so this is the organization
 * level and places in this warehouse the reader may not see). Nothing per
 * location about a hidden place reaches the client. `suggestedPickRacks` turns that into the split for the
 * quantity being picked, or says it cannot be known here.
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
  /** 1 = the first listed place the automatic draw reaches (listed places only). */
  listOrder: number;
  /** The quantity the split below was worked out for: the line's owed quantity. */
  suggestedFor: number;
  /** What the automatic draw of `suggestedFor` takes from this place. */
  suggestedTake: number;
  /** What it takes from places not listed: one number a line, on each of its rows. */
  unlistedTake: number;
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

/**
 * A quantity at four decimal places, as the database holds and compares them
 * (1 - 0.7 is 0.30000000000000004 in floating point; this gives 0.3).
 */
export function roundPickQuantity(n: number): number {
  const r = Math.round(n * 10_000) / 10_000;
  return r === 0 ? 0 : r;
}

/**
 * Exactly a number with at most four decimal places: the value is its own
 * four-place rounding (0.3 passes, 0.30000000000000004 does not).
 */
function hasAtMostFourDecimals(n: number): boolean {
  return roundPickQuantity(n) === n;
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

/** The automatic split of one line: the listed places it takes from, and the rest. */
export interface PickRackSuggestion {
  /** Listed places in draw order, each with what the automatic draw takes. */
  takes: PickRackTake[];
  /** What it takes from places not listed. */
  unlisted: number;
}

/**
 * The automatic split for `picking` units of one line, from the line's
 * options (one line's rows of pick_rack_options), or null when it cannot be
 * known here:
 *   - picking is the quantity the database worked the split out for (the
 *     owed quantity, a full pick): its split, as given;
 *   - less than that, and the automatic draw of the full quantity takes
 *     nothing from unlisted places: every place it reaches is listed, so a
 *     smaller pick is the same walk stopped sooner, exactly;
 *   - otherwise (a smaller pick when unlisted places are involved, or a
 *     screen older than the order) the database alone knows: null. The line
 *     left alone is still drawn in the automatic order.
 */
export function suggestedPickRacks(
  options: readonly PickRackOption[],
  picking: number,
): PickRackSuggestion | null {
  const want = roundPickQuantity(picking);
  if (!(want > 0)) return { takes: [], unlisted: 0 };
  const ordered = [...options].sort((a, b) => a.listOrder - b.listOrder);
  const first = ordered[0];
  if (!first) return null;
  const full = roundPickQuantity(first.suggestedFor);
  const unlisted = roundPickQuantity(first.unlistedTake);
  if (want === full) {
    return {
      takes: ordered
        .map((o) => ({ locationId: o.locationId, quantity: roundPickQuantity(o.suggestedTake) }))
        .filter((t) => t.quantity > 0),
      unlisted,
    };
  }
  if (want < full && unlisted === 0) {
    const takes: PickRackTake[] = [];
    let left = want;
    for (const o of ordered) {
      if (!(left > 0)) break;
      const q = roundPickQuantity(Math.min(o.quantity, left));
      if (q > 0) takes.push({ locationId: o.locationId, quantity: q });
      left = roundPickQuantity(left - q);
    }
    return { takes, unlisted: 0 };
  }
  return null;
}

/** The sum of a line's chosen racks (four decimals, as the database adds). */
export function pickRacksTotal(racks: readonly PickRackTake[]): number {
  return roundPickQuantity(racks.reduce((s, t) => s + t.quantity, 0));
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

/**
 * A `racks` choice that pickRacksChoiceSchema refused, answered as the
 * database answers the same mistake (it never gets that far): the code, its
 * sentence, and the line and rack it is about, read from the request as sent.
 * With the line, a screen names the line's item and lands on its racks, as
 * for every other refusal (a zero quantity has no item name otherwise). Null
 * when no issue is about `racks`.
 */
export function pickRacksSchemaRefusal(
  issues: readonly { path: readonly PropertyKey[] }[],
  input: unknown,
): {
  code: PickRackRefusalCode;
  message: string;
  lineId: string | null;
  locationId: string | null;
} | null {
  const issue = issues.find((i) => i.path[0] === 'racks');
  if (!issue) return null;
  const code: PickRackRefusalCode =
    issue.path.at(-1) === 'quantity' ? 'pick_rack_quantity_invalid' : 'pick_racks_invalid';
  const uuid = (v: unknown) =>
    typeof v === 'string' && z.string().uuid().safeParse(v).success ? v : null;
  const at = (v: unknown, k: PropertyKey | undefined): unknown =>
    v !== null && typeof v === 'object' && k !== undefined
      ? (v as Record<PropertyKey, unknown>)[k]
      : undefined;
  const line =
    typeof issue.path[1] === 'number' ? at(at(input, 'racks'), issue.path[1]) : undefined;
  const rack =
    issue.path[2] === 'racks' && typeof issue.path[3] === 'number'
      ? at(at(line, 'racks'), issue.path[3])
      : undefined;
  return {
    code,
    message: PICK_RACK_REFUSAL_COPY[code],
    lineId: uuid(at(line, 'lineId')),
    locationId: uuid(at(rack, 'locationId')),
  };
}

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
 * A pick takes stock only from its order's warehouse (migration 0496): live
 * places there or at organization level, never another warehouse or an
 * archived place. When they hold less than a line's draw, complete_picking
 * (and complete_picking_with_racks for a line with no racks chosen) refuses
 * with this code, detail { item_id, available, picking, staging }, and
 * nothing moves.
 */
export const PICK_SHORT_IN_WAREHOUSE = 'pick_short_in_warehouse' as const;

/** pick_short_in_warehouse's JSON detail, read leniently. */
export interface PickShortInWarehouseDetail {
  itemId: string | null;
  /** What this warehouse's pickable places (and organization-level ones) hold. */
  available: number | null;
  /** What the line's draw needed. */
  picking: number | null;
  /** What this warehouse's Staging holds (a pick never takes it). */
  staging: number | null;
}

export function parsePickShortInWarehouseDetail(
  detail: string | null | undefined,
): PickShortInWarehouseDetail {
  const out: PickShortInWarehouseDetail = { itemId: null, available: null, picking: null, staging: null };
  if (!detail) return out;
  let j: unknown;
  try {
    j = JSON.parse(detail);
  } catch {
    return out;
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return out;
  const o = j as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  out.itemId = typeof o.item_id === 'string' ? o.item_id : null;
  out.available = num(o.available);
  out.picking = num(o.picking);
  out.staging = num(o.staging);
  return out;
}

function pickQty(n: number): string {
  return String(roundPickQuantity(n));
}

/**
 * The sentence for pick_short_in_warehouse (web toast, phone alert, API
 * message): the item, what this warehouse has to pick against what the pick
 * needs, and what to do. "Pen, black: This warehouse has only 2 to pick, and
 * this pick needs 5. Transfer stock in from another warehouse, or pick fewer.
 * 3 more are in Staging here; put them away first."
 */
export function pickShortInWarehouseSentence(
  detail?: Partial<PickShortInWarehouseDetail> | null,
  itemName?: string | null,
): string {
  const available = detail?.available ?? null;
  const picking = detail?.picking ?? null;
  const staging = detail?.staging ?? null;
  let s =
    available != null && picking != null
      ? `${available > 0 ? `This warehouse has only ${pickQty(available)} to pick` : 'This warehouse has none to pick'}, and this pick needs ${pickQty(picking)}. Transfer stock in from another warehouse, or pick fewer.`
      : "This warehouse doesn't hold enough of this item for the pick. Transfer stock in from another warehouse, or pick fewer.";
  if (staging != null && staging > 0) {
    const one = roundPickQuantity(staging) === 1;
    s += ` ${pickQty(staging)} more ${one ? 'is' : 'are'} in Staging here; put ${one ? 'it' : 'them'} away first.`;
  }
  return itemName ? `${itemName}: ${s}` : s;
}

/**
 * The pick slip's racks (0495): per item, its rack and crate holdings in the
 * order the pick takes them (each carries `drawOrder`, its listOrder, so
 * formatRackHoldings lists them that way). Sites and Unplaced are left out,
 * as the slip always has. Two lines of one item share the first line's list.
 */
export function pickRackHoldingsByItem(
  options: readonly PickRackOption[],
): Map<string, RackHoldingLike[]> {
  const firstLine = new Map<string, string>();
  const out = new Map<string, RackHoldingLike[]>();
  for (const o of [...options].sort((a, b) => a.listOrder - b.listOrder)) {
    const line = firstLine.get(o.itemId) ?? o.lineId;
    firstLine.set(o.itemId, line);
    if (line !== o.lineId) continue;
    if (o.locationKind !== 'rack' && o.locationKind !== 'crate') continue;
    const list = out.get(o.itemId) ?? [];
    list.push({ name: o.locationName, quantity: o.quantity, kind: o.locationKind, drawOrder: o.listOrder });
    out.set(o.itemId, list);
  }
  return out;
}

/**
 * The order's lines whose item is on more than one line of the order (their
 * ids as given). Such a line gets no rack choice on the pick screens and no
 * racks named in the "Mark picking complete" confirm: it is always taken in
 * the usual order. pick_rack_options works each line out on its own, as if it
 * were the item's only line, and what the item's earlier lines take depends
 * on what is entered there, so no answer read before the pick can say which
 * racks a later line will find. Item ids compare without regard to case; a
 * line whose item is not known (null) is never counted.
 */
export function sameItemLineIds(
  lines: Iterable<{ lineId: string; itemId: string | null | undefined }>,
): Set<string> {
  const byItem = new Map<string, string[]>();
  for (const l of lines) {
    if (!l.itemId) continue;
    const key = l.itemId.toLowerCase();
    byItem.set(key, [...(byItem.get(key) ?? []), l.lineId]);
  }
  const out = new Set<string>();
  for (const ids of byItem.values()) {
    if (ids.length > 1) for (const id of ids) out.add(id);
  }
  return out;
}

// ── "Mark picking complete": where each line will be taken from ─────────────

/** The pick screen's sentence when the racks could not be read. */
export const PICK_RACKS_UNAVAILABLE_COPY =
  "The racks for this order couldn't be loaded. Each line will be taken from its racks in the usual order.";

/**
 * What a line takes from places not listed, in the pick screen's words:
 * "5 will come from places not listed here (organization-level places, or
 * places you can't see), unless you choose racks." `quantity` comes formatted.
 */
export function pickRacksUnlistedSentence(quantity: string): string {
  return `${quantity} will come from places not listed here (organization-level places, or places you can't see), unless you choose racks.`;
}

/**
 * Where "Mark picking complete" takes one item from: its line, or all its
 * lines together when the item is on more than one (complete_picking draws
 * an item's lines in no fixed order, so no per-line number is stated).
 */
export interface CompletionLineRacks {
  /** The item's lines, in the order's order (usually one). */
  lineIds: string[];
  itemName: string | null;
  /**
   * What the pick takes for the item (the projection's batches, added up);
   * null when that is not certain (see completionRackTakes), and then nothing
   * is claimed.
   */
  quantity: number | null;
  /**
   * The automatic split of `quantity`: the listed places in the order the
   * pick takes them, with what it takes from each (`place` is how the pick
   * screen names it), and what it takes from places not listed. Null when it
   * cannot be known here; the item is then taken in the usual order.
   */
  split: {
    takes: Array<{ locationId: string; place: string; quantity: number }>;
    unlisted: number;
  } | null;
  /** No listed place holds the item (no rack to choose on the pick screen). */
  noneListed: boolean;
}

function splitTotal(s: PickRackSuggestion): number {
  return roundPickQuantity(pickRacksTotal(s.takes) + s.unlisted);
}

/**
 * The automatic split of `batch` units of an item, from one line's rows of
 * pick_rack_options, or null when it cannot be known here. Exact in three
 * cases, and only when the split adds up to `batch` (else the two reads
 * disagree, and nothing is claimed):
 *   - suggestedPickRacks knows it (the line's owed quantity, or less when the
 *     draw of the owed quantity takes nothing from places not listed);
 *   - the draw of the owed quantity ran out of places before it was covered
 *     (its takes add up to less than the owed quantity), and `batch` is what
 *     it took: the backorder of a one-click pick, which takes everything the
 *     places here hold. That draw is the same, place for place.
 */
function automaticSplit(rows: readonly PickRackOption[], batch: number): PickRackSuggestion | null {
  const known = suggestedPickRacks(rows, batch);
  if (known && splitTotal(known) === batch) return known;
  const first = rows[0];
  if (!first) return null;
  const owed = roundPickQuantity(first.suggestedFor);
  const full = suggestedPickRacks(rows, owed);
  if (full && splitTotal(full) < owed && splitTotal(full) === batch) return full;
  return null;
}

/**
 * Where "Mark picking complete" will take each item from, in the order of
 * the projection's lines: what complete_picking takes (the projection's
 * batches, 0496's one-click cap: min(owed, available, here)), split the way
 * the pick draws it (live places in the order's warehouse or at organization
 * level, never Staging, in the engine's placed order), as pick_rack_options
 * worked it out. Items that take nothing are left out (the short-line
 * sentence names them).
 *
 * An item on more than one line is listed once, combined: before 0497
 * complete_picking drew an order's lines ordered by item only, so which of
 * them came first (and so which one a one-click shortfall landed on) was not
 * fixed; since 0497 it is the line with the lower id, which is not the order
 * the projection uses. The item's draw is the same either way: one walk of
 * its total through its places.
 * Its one-click total is certain only when nothing is short: before 0497,
 * complete_picking read on hand once for all of an item's lines (its loop
 * fetches them before drawing), so when other orders' holds limit the first
 * line a later one can take more than the projection. Otherwise neither a
 * quantity nor a split is claimed. 0497 re-reads on hand for each line, so
 * the projection's total is then what is drawn; this rule can be dropped
 * once 0497 is live, never before.
 *
 * Nothing is listed when the pick would be refused (it takes nothing at all:
 * stock waiting in Staging, say), when the order is past the line cap, or
 * when there is no projection. A split is null (the usual order) when it
 * cannot be known here: an item whose stock could not be checked, a smaller
 * pick while places not listed are involved, or the case above. An item no
 * listed place holds takes it all from places not listed: the pick would
 * otherwise be refused, which the projection rules out.
 *
 * `options` are the order's rows of pick_rack_options, so only places the
 * reader may see are named; everything else is one number an item.
 *
 * An item on more than one line of the order (sameItemLineIds) never has a
 * split: it is taken in the usual order. Each line's rows are worked out for
 * that line alone, and what the item's earlier lines take depends on what
 * was entered there, which no rows can know, so any racks named could be
 * wrong. The pick screens offer no rack choice on such lines either.
 */
export function completionRackTakes(
  projection: CompletionProjection | null,
  options: readonly PickRackOption[],
): CompletionLineRacks[] {
  if (!projection || projection.capped || projection.willFail) return [];
  const sharing = sameItemLineIds(projection.lines);
  const rowsByLine = new Map<string, PickRackOption[]>();
  for (const o of options) {
    const key = o.lineId.toLowerCase();
    const rows = rowsByLine.get(key) ?? [];
    rows.push(o);
    rowsByLine.set(key, rows);
  }
  const byItem = new Map<string, CompletionProjection['lines']>();
  for (const l of projection.lines) {
    const key = l.itemId.toLowerCase();
    byItem.set(key, [...(byItem.get(key) ?? []), l]);
  }
  const unknown = new Set(projection.unknownItemIds.map((x) => x.toLowerCase()));

  const out: CompletionLineRacks[] = [];
  for (const [item, lines] of byItem) {
    // A batch that cannot be known (an item the reader cannot read) leaves
    // the item out: the projection's own sentence says it was not checked.
    if (lines.some((l) => l.batch === null)) continue;
    const total = roundPickQuantity(lines.reduce((t, l) => t + (l.batch ?? 0), 0));
    if (!(total > 0)) continue;
    const owed = roundPickQuantity(lines.reduce((t, l) => t + l.owed, 0));
    // An item on more than one line: the usual order, never a rack.
    const several = lines.some((l) => sharing.has(l.lineId));
    const rows = [...(rowsByLine.get(lines[0]!.lineId.toLowerCase()) ?? [])].sort(
      (a, b) => a.listOrder - b.listOrder,
    );
    const noneListed = lines.every((l) => !rowsByLine.has(l.lineId.toLowerCase()));
    const certain = !several || !projection.oneClick || total >= owed;
    let split: CompletionLineRacks['split'] = null;
    if (!unknown.has(item) && certain && !several) {
      if (rows.length === 0) {
        split = { takes: [], unlisted: total };
      } else {
        const s = automaticSplit(rows, total);
        if (s) {
          const byId = new Map(rows.map((r) => [r.locationId, r]));
          split = {
            takes: s.takes.map((t) => ({
              locationId: t.locationId,
              place: pickRackPlaceLabel(byId.get(t.locationId)!),
              quantity: t.quantity,
            })),
            unlisted: s.unlisted,
          };
        }
      }
    }
    out.push({
      lineIds: lines.map((l) => l.lineId),
      itemName: lines[0]!.itemName,
      quantity: certain ? total : null,
      split,
      noneListed,
    });
  }
  return out;
}
