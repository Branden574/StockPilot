/**
 * THE PICKER CHOOSES THE RACK, ON THE PHONE (0495/0496, the web's pick screen).
 *
 * The digital pick reads GET /api/v1/orders/<id>/pick-racks (core
 * PickRackOption rows: per order line, the places in the order's warehouse
 * holding its item that the reader may see, in the order the pick takes them,
 * with the database's automatic split of the line's owed quantity). For each
 * line it shows those racks, the suggested one first; once a quantity is
 * entered the picker may take the line from another rack or split it across
 * racks. A line left alone sends nothing and is drawn in the automatic order,
 * as before. The choice goes to the transition route's complete_picking as
 * `racks`, where the server checks every rack again (the refusal codes in core
 * pick-racks.ts) and draws exactly those holdings.
 *
 * What lives here is the phone's half, pure (no React Native import) so it is
 * tested on its own: the line state and its arithmetic (whole units, as the
 * phone's pick quantities are), the request body, the check before sending
 * (the server's own sentences), the "Where the stock will come from:" list of
 * the completion confirm, and a refused completion in plain words. Every
 * sentence is core's (the web's), word for word.
 *
 * NO QUEUE. The digital pick never queues: Save and Complete need a
 * connection (they are disabled offline), so a rack choice is never stored and
 * sent later from options read earlier. Racks that cannot be read (offline at
 * the read, a refusal, a fault, an answer this build cannot read) leave the
 * pick as it was before 0495: no rack choice, core's "couldn't be loaded"
 * sentence, and every line drawn by the server's rule. The server checks a
 * choice against the holdings at completion, so options that went stale while
 * the screen was open are refused there (pick_rack_short,
 * pick_rack_not_holding), never drawn wrong; the screen then reads the racks
 * again.
 */

import {
  COMPLETION_CHANGE_RACKS_LABEL,
  COMPLETION_CONFIRM_LABEL,
  COMPLETION_CONFIRM_TITLE,
  COMPLETION_RACKS_HEADING,
  COMPLETION_REVIEW_LABEL,
  describeCompletionRackLine,
  PICK_RACK_REFUSAL_CODES,
  PICK_RACK_REFUSAL_COPY,
  PICK_RACKS_UNAVAILABLE_COPY,
  PICK_SHORT_IN_WAREHOUSE,
  pickRackPlaceLabel,
  pickRackRefusalSentence,
  pickRacksTotal,
  pickShortInWarehouseSentence,
  roundPickQuantity,
  suggestedPickRacks,
  type CompletionConfirmCopy,
  type CompletionLineRacks,
  type CompletionRacksCopy,
  type PickRackLineChoice,
  type PickRackOption,
  type PickRackRefusalCode,
  type PickRackSuggestion,
  type PickRackTake,
} from '@stockpilot/core';

/**
 * What the picker chose for one line (the web's PickRackLineState). Undefined
 * is "left alone": the line sends nothing and is drawn in the automatic order.
 *   - single: the whole line from one rack (the quantity follows the line's);
 *   - split: a quantity per rack.
 */
export type PickRackLineState =
  | { mode: 'single'; locationId: string }
  | { mode: 'split'; takes: Record<string, number> };

/** Each line's choice, by line id. */
export type PickRackChoices = Record<string, PickRackLineState | undefined>;

/**
 * The racks as the pick screen holds them: still being read, read (the rows),
 * or not readable ('failed': offline, refused or a fault; the pick still
 * works, with no rack choice).
 */
export type PickRacksRead = 'loading' | 'failed' | readonly PickRackOption[];

/** One line of the pick, as the rack helpers read it. */
export interface PickRackLine {
  /** order_request_lines.id */
  id: string;
  itemId: string | null;
  itemName: string | null;
  /**
   * What the line takes at completion: complete_picking's min(entered, owed),
   * at four decimal places as the database compares it (pickingFor).
   */
  picking: number;
}

/** Racks a line lists before a quantity is entered; the rest are "and N more" (the web's). */
export const RESTING_RACKS_SHOWN = 4;

/** A quantity as the pick screen writes it (the web chooser's qty()). */
export function pickRackQty(n: number): string {
  return String(Math.round(n * 10_000) / 10_000);
}

/**
 * What a line takes at completion: min(entered, owed), never below zero, at
 * four decimals (the web digital pick's linePicking).
 */
export function pickingFor(entered: number, owed: number): number {
  return roundPickQuantity(Math.max(0, Math.min(entered, owed)));
}

/**
 * A rack quantity as typed: whole units only, as the phone's pick quantities
 * are (the number pad has no decimal point; a pasted "2.5" is 2, never 25).
 * Anything that is not a digit is dropped. Empty is 0.
 */
export function parseRackQuantity(text: string): number {
  const whole = text.trim().split(/[.,]/)[0] ?? '';
  return Math.floor(Number(whole.replace(/[^0-9]/g, '')) || 0);
}

/** The rows, per line, in the order the pick takes them (listOrder). */
export function racksByLine(options: readonly PickRackOption[]): Map<string, PickRackOption[]> {
  const m = new Map<string, PickRackOption[]>();
  for (const o of options) {
    const list = m.get(o.lineId) ?? [];
    list.push(o);
    m.set(o.lineId, list);
  }
  for (const list of m.values()) list.sort((a, b) => a.listOrder - b.listOrder);
  return m;
}

/**
 * The racks a line's choice takes for `picking` units, as the server reads
 * them (four decimals; a rack left at 0 is not sent). The web's pickRackTakes.
 */
export function pickRackTakes(state: PickRackLineState, picking: number): PickRackTake[] {
  if (state.mode === 'single') {
    const q = roundPickQuantity(picking);
    return q > 0 ? [{ locationId: state.locationId, quantity: q }] : [];
  }
  return Object.entries(state.takes)
    .map(([locationId, quantity]) => ({ locationId, quantity: roundPickQuantity(quantity) }))
    .filter((t) => t.quantity > 0);
}

/** A line with nothing entered: its first racks, and how many more there are. */
export function restingRacks(options: readonly PickRackOption[]): {
  shown: PickRackOption[];
  more: number;
  /** The first rack is marked Suggested: the automatic draw of the owed quantity takes from it. */
  firstSuggested: boolean;
} {
  const ordered = [...options].sort((a, b) => a.listOrder - b.listOrder);
  const shown = ordered.slice(0, RESTING_RACKS_SHOWN);
  return {
    shown,
    more: ordered.length - shown.length,
    firstSuggested: (ordered[0]?.suggestedTake ?? 0) > 0,
  };
}

/**
 * A line with a quantity entered, as the chooser draws it (the web chooser's
 * rule): the automatic split for `picking` (null when it cannot be known
 * here), the racks it takes from (marked Suggested), and the choice shown:
 * the picker's, else the suggestion preselected (one rack as a single choice,
 * several, or a part from places not listed, as a split), else nothing.
 */
export function chooserView(
  options: readonly PickRackOption[],
  picking: number,
  state: PickRackLineState | undefined,
): {
  suggestion: PickRackSuggestion | null;
  suggestedIds: ReadonlySet<string>;
  unlisted: number;
  effective: PickRackLineState | undefined;
  takes: PickRackTake[];
  total: number;
} {
  const suggestion = suggestedPickRacks(options, picking);
  const suggestedIds = new Set((suggestion?.takes ?? []).map((t) => t.locationId));
  const unlisted = suggestion?.unlisted ?? 0;
  const effective: PickRackLineState | undefined =
    state ??
    (suggestion === null
      ? undefined
      : suggestion.takes.length === 1 && unlisted === 0
        ? { mode: 'single', locationId: suggestion.takes[0]!.locationId }
        : {
            mode: 'split',
            takes: Object.fromEntries(suggestion.takes.map((t) => [t.locationId, t.quantity])),
          });
  const takes = effective ? pickRackTakes(effective, picking) : [];
  return { suggestion, suggestedIds, unlisted, effective, takes, total: pickRacksTotal(takes) };
}

/** "Split across racks": the racks shown, each with what it takes now. */
export function splitFrom(takes: readonly PickRackTake[]): PickRackLineState {
  return { mode: 'split', takes: Object.fromEntries(takes.map((t) => [t.locationId, t.quantity])) };
}

/**
 * Ticking or clearing one rack of a split (the web's rule, in whole units): a
 * rack ticked takes what is still to choose, at most what it holds; a rack
 * cleared is dropped.
 */
export function toggleSplitRack(
  takes: Record<string, number>,
  option: Pick<PickRackOption, 'locationId' | 'quantity'>,
  on: boolean,
  picking: number,
): PickRackLineState {
  const next = { ...takes };
  if (on) {
    const others = pickRacksTotal(
      Object.entries(next)
        .filter(([locationId]) => locationId !== option.locationId)
        .map(([locationId, quantity]) => ({ locationId, quantity })),
    );
    next[option.locationId] = Math.floor(
      roundPickQuantity(Math.min(option.quantity, Math.max(0, picking - others))),
    );
  } else {
    delete next[option.locationId];
  }
  return { mode: 'split', takes: next };
}

/** A typed quantity for one rack of a split (whole units). */
export function setSplitQuantity(
  takes: Record<string, number>,
  locationId: string,
  text: string,
): PickRackLineState {
  return { mode: 'split', takes: { ...takes, [locationId]: parseRackQuantity(text) } };
}

/**
 * The choices after a read of the racks: the ones that still fit the racks
 * read (pruneRackChoices), or none when the racks could not be read. A choice
 * is never kept, and so never sent, beside racks the screen cannot show: the
 * line goes back to the server's rule, as the "couldn't be loaded" sentence
 * says.
 */
export function choicesAfterRead(
  choices: PickRackChoices,
  read: 'failed' | readonly PickRackOption[],
): PickRackChoices {
  if (read === 'failed') return hasRackChoice(choices) ? {} : choices;
  return pruneRackChoices(choices, read);
}

/** Whether any line has a choice not yet sent (it lives only on this screen until Complete). */
export function hasRackChoice(choices: PickRackChoices): boolean {
  return Object.values(choices).some((s) => s !== undefined);
}

/**
 * The choices that still fit the racks just read: a rack no longer listed for
 * its line is dropped (a split keeps its other racks; a line with none left
 * goes back to the automatic order). Unchanged choices keep their identity.
 */
export function pruneRackChoices(
  choices: PickRackChoices,
  options: readonly PickRackOption[],
): PickRackChoices {
  const listed = new Map<string, Set<string>>();
  for (const o of options) {
    const set = listed.get(o.lineId) ?? new Set<string>();
    set.add(o.locationId);
    listed.set(o.lineId, set);
  }
  let changed = false;
  const out: PickRackChoices = {};
  for (const [lineId, state] of Object.entries(choices)) {
    if (!state) continue;
    const here = listed.get(lineId) ?? new Set<string>();
    if (state.mode === 'single') {
      if (here.has(state.locationId)) out[lineId] = state;
      else changed = true;
      continue;
    }
    const kept = Object.entries(state.takes).filter(([locationId]) => here.has(locationId));
    if (kept.length === Object.keys(state.takes).length) {
      out[lineId] = state;
    } else {
      changed = true;
      if (kept.length > 0) out[lineId] = { mode: 'split', takes: Object.fromEntries(kept) };
    }
  }
  return changed ? out : choices;
}

/**
 * The racks to send, per line the picker changed (and that picks something),
 * checked as the server checks them: they add up to what the line picks, and
 * no rack gives more than it holds. A refusal is the server's own sentence
 * with the item's name, and the line to land on. The web's chosenRacks.
 */
export function chosenPickRacks(
  lines: readonly PickRackLine[],
  choices: PickRackChoices,
  optionsByLine: ReadonlyMap<string, readonly PickRackOption[]>,
): { ok: true; racks: PickRackLineChoice[] } | { ok: false; lineId: string; message: string } {
  const out: PickRackLineChoice[] = [];
  for (const line of lines) {
    const state = choices[line.id];
    if (!state || !(line.picking > 0)) continue;
    const takes = pickRackTakes(state, line.picking);
    const chosen = pickRacksTotal(takes);
    if (chosen !== line.picking) {
      return {
        ok: false,
        lineId: line.id,
        message: pickRackRefusalSentence(
          'pick_racks_sum_mismatch',
          { chosen, picking: line.picking },
          line.itemName,
        ),
      };
    }
    for (const t of takes) {
      const holds = optionsByLine.get(line.id)?.find((o) => o.locationId === t.locationId)?.quantity;
      if (holds !== undefined && t.quantity > holds) {
        return {
          ok: false,
          lineId: line.id,
          message: pickRackRefusalSentence('pick_rack_short', { holds, chosen: t.quantity }, line.itemName),
        };
      }
    }
    out.push({ lineId: line.id, racks: takes });
  }
  return { ok: true, racks: out };
}

/**
 * The Complete picking request: the racks only when some were chosen (no
 * racks is complete_picking exactly, as before 0495).
 */
export function pickCompleteBody(
  racks: readonly PickRackLineChoice[],
): { action: 'complete_picking'; racks?: PickRackLineChoice[] } {
  return racks.length > 0
    ? { action: 'complete_picking', racks: racks.map((l) => ({ lineId: l.lineId, racks: [...l.racks] })) }
    : { action: 'complete_picking' };
}

// ── The completion confirm: where the stock will come from ───────────────────

/**
 * One line of the confirm's list (core CompletionLineRacks), for a line that
 * picks something:
 *   - racks chosen: exactly those, as the server draws them;
 *   - left alone: the automatic split when it is known here (the web
 *     chooser's suggestion, with its part from places not listed), else "taken
 *     in the usual order". Also the usual order for a line whose item no
 *     listed place holds (the pick may still be refused there; nothing is
 *     claimed), and for an item on more than one line, whose lines the
 *     database draws one after the other (a later line's split depends on
 *     what the earlier one took).
 */
function completionLine(
  line: PickRackLine,
  options: readonly PickRackOption[] | null,
  state: PickRackLineState | undefined,
  itemOnSeveralLines: boolean,
): CompletionLineRacks {
  const base = { lineIds: [line.id], itemName: line.itemName, quantity: line.picking };
  const listed = options ?? [];
  const byId = new Map(listed.map((o) => [o.locationId, o]));
  const usual: CompletionLineRacks = { ...base, split: null, noneListed: listed.length === 0 };
  if (options === null || listed.length === 0) return usual;
  if (state) {
    const takes = pickRackTakes(state, line.picking);
    if (takes.some((t) => !byId.has(t.locationId))) return usual;
    return {
      ...base,
      split: {
        takes: takes.map((t) => ({
          locationId: t.locationId,
          place: pickRackPlaceLabel(byId.get(t.locationId)!),
          quantity: t.quantity,
        })),
        unlisted: 0,
      },
      noneListed: false,
    };
  }
  if (itemOnSeveralLines) return usual;
  const s = suggestedPickRacks(listed, line.picking);
  if (!s) return usual;
  return {
    ...base,
    split: {
      takes: s.takes.map((t) => ({
        locationId: t.locationId,
        place: pickRackPlaceLabel(byId.get(t.locationId)!),
        quantity: t.quantity,
      })),
      unlisted: s.unlisted,
    },
    noneListed: false,
  };
}

/**
 * Where Complete picking will take the stock from, for the confirm: core's
 * heading and one core sentence a line that picks something ("Notebook: 30
 * from RC-A, 10 from RC-B"), and "Change racks" (back to the pick, where the
 * racks are). Racks that could not be read: the pick screen's own sentence and
 * no "Change racks" (there is nothing to change). Still being read: each line
 * "taken in the usual order".
 */
export function pickCompletionRacks(
  lines: readonly PickRackLine[],
  racks: PickRacksRead,
  choices: PickRackChoices,
): CompletionRacksCopy {
  if (racks === 'failed') {
    return { heading: null, lines: [], unavailable: PICK_RACKS_UNAVAILABLE_COPY, changeLabel: null };
  }
  const byLine = racks === 'loading' ? null : racksByLine(racks);
  const picking = lines.filter((l) => l.picking > 0);
  const perItem = new Map<string, number>();
  for (const l of picking) {
    if (l.itemId) perItem.set(l.itemId.toLowerCase(), (perItem.get(l.itemId.toLowerCase()) ?? 0) + 1);
  }
  const rows = picking.map((l) =>
    describeCompletionRackLine(
      completionLine(
        l,
        byLine ? (byLine.get(l.id) ?? []) : null,
        byLine ? choices[l.id] : undefined,
        l.itemId !== null && (perItem.get(l.itemId.toLowerCase()) ?? 0) > 1,
      ),
    ),
  );
  return {
    heading: rows.length > 0 ? COMPLETION_RACKS_HEADING : null,
    lines: rows,
    unavailable: null,
    changeLabel: COMPLETION_CHANGE_RACKS_LABEL,
  };
}

/**
 * The digital pick's confirm with where the stock will come from: core's
 * confirm (null when it has nothing to say) plus the racks. With a list (or
 * the "couldn't be loaded" sentence) the confirm is shown every time, even
 * when nothing is short.
 */
export function withPickRacks(
  confirm: CompletionConfirmCopy | null,
  racks: CompletionRacksCopy,
): CompletionConfirmCopy | null {
  if (racks.lines.length === 0 && racks.unavailable === null) return confirm;
  const base: CompletionConfirmCopy = confirm ?? {
    title: COMPLETION_CONFIRM_TITLE,
    paragraphs: [],
    reviewLabel: COMPLETION_REVIEW_LABEL,
    confirmLabel: COMPLETION_CONFIRM_LABEL,
    focusLineId: null,
  };
  return { ...base, racks };
}

// ── A refused Complete picking, in plain words ───────────────────────────────

/** Where the screen lands after a refusal: a line's racks, or its quantity. */
export interface PickRefusalFocus {
  lineId: string;
  on: 'racks' | 'quantity';
}

export interface PickCompleteRefusal {
  /** The sentence for the alert. */
  message: string;
  focus: PickRefusalFocus | null;
  /** The racks were refused, or the stock moved: read them again. */
  rereadRacks: boolean;
}

function detailsOf(err: unknown): Record<string, unknown> | null {
  const d = (err as { details?: unknown } | null)?.details;
  return d !== null && typeof d === 'object' && !Array.isArray(d) ? (d as Record<string, unknown>) : null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * The server's sentence, when the answer carried one. api() falls back to the
 * answer's code (or a status sentence) when it carried none; a code is never
 * shown to a person.
 */
function serverSentence(err: unknown, reason: string): string | null {
  const message = err instanceof Error ? err.message : null;
  const code = (err as { code?: unknown } | null)?.code;
  if (!message || message === reason || message === code) return null;
  if ((PICK_RACK_REFUSAL_CODES as readonly string[]).includes(message)) return null;
  if (message === PICK_SHORT_IN_WAREHOUSE) return null;
  return message;
}

/**
 * A refused Complete picking (the web digital pick's handling, as an alert):
 *   - a rack refusal (core's codes, details { reason, lineId, locationId }):
 *     the sentence with the line's item in front, landing on the line's racks;
 *   - pick_short_in_warehouse (0496: this warehouse cannot cover a line;
 *     details { reason, itemId, lineId, available, picking, staging }): the
 *     sentence, which names the item, landing on the line's quantity (picking
 *     fewer is one remedy);
 *   - anything else: its message, as before.
 * The sentence is the server's (core's, built there with the numbers); when
 * the answer carried none, core's sentence is built here from the details.
 */
export function pickCompleteRefusal(err: unknown, lines: readonly PickRackLine[]): PickCompleteRefusal {
  const details = detailsOf(err);
  const reason = str(details?.reason);
  const lineId = str(details?.lineId);
  if (reason && (PICK_RACK_REFUSAL_CODES as readonly string[]).includes(reason)) {
    const code = reason as PickRackRefusalCode;
    const sentence = serverSentence(err, reason) ?? PICK_RACK_REFUSAL_COPY[code];
    const line = lineId ? lines.find((l) => l.id.toLowerCase() === lineId.toLowerCase()) : undefined;
    return line
      ? {
          message: line.itemName ? `${line.itemName}: ${sentence}` : sentence,
          focus: { lineId: line.id, on: 'racks' },
          rereadRacks: true,
        }
      : { message: sentence, focus: null, rereadRacks: true };
  }
  if (reason === PICK_SHORT_IN_WAREHOUSE) {
    const itemId = str(details?.itemId);
    const line =
      (lineId ? lines.find((l) => l.id.toLowerCase() === lineId.toLowerCase()) : undefined) ??
      (itemId ? lines.find((l) => l.itemId?.toLowerCase() === itemId.toLowerCase()) : undefined);
    const message =
      serverSentence(err, reason) ??
      pickShortInWarehouseSentence(
        {
          available: num(details?.available),
          picking: num(details?.picking),
          staging: num(details?.staging),
        },
        line?.itemName ?? null,
      );
    return {
      message,
      focus: line ? { lineId: line.id, on: 'quantity' } : null,
      rereadRacks: true,
    };
  }
  return {
    message: err instanceof Error && err.message ? err.message : 'Please try again.',
    focus: null,
    rereadRacks: false,
  };
}

// ── Reading GET /api/v1/orders/<id>/pick-racks ───────────────────────────────

/** An answer this build cannot read: the racks are treated as not readable. */
export class PickRacksShapeError extends Error {
  constructor(why: string) {
    super(`Unexpected pick-racks answer: ${why}`);
    this.name = 'PickRacksShapeError';
  }
}

/**
 * The route's `{ racks }`, every row checked (never a guessed rack: a row
 * this build cannot read makes the whole answer unreadable, so the pick falls
 * back to the server's rule rather than offering a partial list). Keys it
 * does not know are ignored, so an additive change on the server never breaks
 * this build.
 */
export function parsePickRackOptions(raw: unknown): PickRackOption[] {
  const racks = (raw as { racks?: unknown } | null)?.racks;
  if (!Array.isArray(racks)) throw new PickRacksShapeError('racks is not a list');
  return racks.map((r, i) => {
    const o = (r ?? {}) as Record<string, unknown>;
    const s = (k: string) => {
      const v = o[k];
      if (typeof v !== 'string' || v === '') throw new PickRacksShapeError(`row ${i}: ${k}`);
      return v;
    };
    const sOrNull = (k: string) => {
      const v = o[k];
      if (v === null || v === undefined) return null;
      if (typeof v !== 'string') throw new PickRacksShapeError(`row ${i}: ${k}`);
      return v;
    };
    const n = (k: string) => {
      const v = o[k];
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new PickRacksShapeError(`row ${i}: ${k}`);
      return v;
    };
    return {
      lineId: s('lineId'),
      itemId: s('itemId'),
      locationId: s('locationId'),
      locationName: s('locationName'),
      locationKind: sOrNull('locationKind'),
      parentName: sOrNull('parentName'),
      quantity: n('quantity'),
      listOrder: n('listOrder'),
      suggestedFor: n('suggestedFor'),
      suggestedTake: n('suggestedTake'),
      unlistedTake: n('unlistedTake'),
    };
  });
}
