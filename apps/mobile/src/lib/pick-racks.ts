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
 * sentence is core's (the web's), word for word, except where the web's says
 * "Reload the page" or would not be true on the phone: those are the phone's
 * own, all in proposed-copy.ts (phoneRackRefusalSentence,
 * racksUnavailableSentence, the dropped-choice note).
 *
 * NO QUEUE. The digital pick never queues: Save and Complete need a
 * connection (they are disabled offline), so a rack choice is never stored and
 * sent later. The server checks every chosen rack against the holdings at
 * completion, so racks that went stale while the screen was open are refused
 * there (pick_rack_short, pick_rack_not_holding), never drawn wrong; the
 * screen then reads the racks again.
 *
 * RACKS THAT CANNOT BE READ (offline at the read, a refusal, a fault, an
 * answer this build cannot read; pickRacksReducer):
 *   - never read well yet: no racks, no rack choice, core's "couldn't be
 *     loaded" sentence; every line is drawn by the server's rule, as before
 *     0495;
 *   - read well before: the last racks read stay on screen with the choices
 *     made on them, under the same sentence, or, when a choice Complete will
 *     send was kept, the phone's own (racksUnavailableSentence). A kept
 *     choice is sent at Complete (safe: the server re-checks every rack).
 * They are read again when the connection comes back, or on "Tap to retry";
 * never in a loop. A read that succeeds keeps every choice whose racks are all
 * still listed, and drops a line's choice when one of its racks is not
 * (reconcileRackChoices); that line then says so (PickRacksSession.dropped).
 *
 * AN ITEM ON MORE THAN ONE LINE of the order (core sameItemLineIds, over all
 * the order's lines, picking or not: the web pick page's rule): its lines show
 * only what each rack holds, whatever quantity is entered, with nothing to
 * choose; nothing is sent in `racks` for them, they never hold the update
 * pop-up, and the confirmation says they are taken in the usual order. What
 * a later line finds depends on what the earlier ones take, which no read of
 * the racks can know.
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
  sameItemLineIds,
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

import { describeRequestFailure } from './connection-copy';
import { wholeUnitsFromText } from './pick-quantities';
import {
  PICK_RACK_CHOICES_UNREADABLE_PHONE_COPY,
  PICK_RACK_NOT_FOUND_FIRST,
  PICK_RACK_NOT_FOUND_PHONE_COPY,
  PICK_RACK_NOT_HOLDING_FIRST,
  PICK_RACK_NOT_HOLDING_PHONE_COPY,
  PICK_RACK_SHORT_FIRST,
  PICK_RACK_SHORT_PHONE_COPY,
  PICK_RACKS_REFRESH_FAILED_KEPT_COPY,
  pickRackShortFirst,
  pickRackShortPhoneSentence,
} from './proposed-copy';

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
  return wholeUnitsFromText(text);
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

/** Whether any line has a choice not yet sent (it lives only on this screen until Complete). */
export function hasRackChoice(choices: PickRackChoices): boolean {
  return Object.values(choices).some((s) => s !== undefined);
}

/**
 * Whether a choice not yet sent holds the phone update pop-up: only a choice
 * on a line that picks something (one the chooser shows). A line whose
 * quantity is cleared drops its choice (pickRacksReducer 'quantity'); this
 * also keeps a line whose owed quantity fell to 0 on a reload from holding the
 * pop-up with nothing on screen.
 */
export function rackChoiceHoldsUpdate(
  choices: PickRackChoices,
  lines: readonly Pick<PickRackLine, 'id' | 'itemId' | 'picking'>[],
): boolean {
  const sharing = sameItemLines(lines);
  return lines.some((l) => l.picking > 0 && choices[l.id] !== undefined && !sharing.has(l.id));
}

/**
 * The lines whose item is on another line of the order (core
 * sameItemLineIds, the web pick page's rule). `lines` must be ALL the order's
 * lines, picking or not. Such a line has no rack choice: the chooser shows it
 * as a plain list, nothing is sent for it, it never holds the update pop-up,
 * and the confirmation says it is taken in the usual order.
 */
export function sameItemLines(lines: readonly Pick<PickRackLine, 'id' | 'itemId'>[]): Set<string> {
  return sameItemLineIds(lines.map((l) => ({ lineId: l.id, itemId: l.itemId })));
}

/** The racks a line's choice names (a split's racks, ticked at any quantity). */
function racksNamed(state: PickRackLineState): string[] {
  return state.mode === 'single' ? [state.locationId] : Object.keys(state.takes);
}

/**
 * The choices after a successful read: a line keeps its choice when every
 * rack it names is still listed for it, and goes back to the automatic order
 * (the suggestion, shown as before any choice) when one of them is not. A rack
 * still listed but holding less than chosen is kept: the check before sending
 * and the server say so in their own sentence. Unchanged choices keep their
 * identity (no needless render).
 *
 * The web chooser keeps a choice across a fresh read without checking it (the
 * server then refuses a rack that is gone); the phone drops it instead, and
 * the line says so (PickRacksSession.dropped, PICK_RACK_CHOICE_DROPPED_COPY).
 *
 * What is sent is what the confirmation showed: Complete runs with the screen
 * as it was when the confirmation opened (its choices and racks), so a read
 * that lands while the confirmation is open changes the screen, not the
 * request. The server re-checks every rack either way.
 */
export function reconcileRackChoices(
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
    if (racksNamed(state).every((id) => here.has(id))) out[lineId] = state;
    else changed = true;
  }
  return changed ? out : choices;
}

// ── The racks on the pick screen: read, chosen, sent ─────────────────────────

/** The pick screen's racks and choices (the digital pick's useReducer). */
export interface PickRacksSession {
  /** The last racks read well; null until a read succeeds. */
  options: readonly PickRackOption[] | null;
  /** How the newest read ended: none answered yet, read, or not readable. */
  read: 'loading' | 'ok' | 'failed';
  /** What the picker chose per line; only for lines on `options`. */
  choices: PickRackChoices;
  /**
   * Lines whose choice a successful read dropped because a rack it named is
   * no longer listed (reconcileRackChoices): each says so until the picker
   * chooses on it again, clears its quantity, or the pick is sent.
   */
  dropped: readonly string[];
}

export const PICK_RACKS_SESSION_START: PickRacksSession = {
  options: null,
  read: 'loading',
  choices: {},
  dropped: [],
};

export type PickRacksEvent =
  /** A read answered: these are the racks now. */
  | { type: 'read_ok'; options: readonly PickRackOption[] }
  /** A read failed (offline, refused, a fault, an answer this build cannot read). */
  | { type: 'read_failed' }
  /** The picker chose for a line (undefined: "Use suggested"). */
  | { type: 'choose'; lineId: string; state: PickRackLineState | undefined }
  /** A line's quantity changed: what it now takes at completion. */
  | { type: 'quantity'; lineId: string; picking: number }
  /** Complete picking succeeded: the choices were sent. */
  | { type: 'sent' };

export function pickRacksReducer(s: PickRacksSession, e: PickRacksEvent): PickRacksSession {
  switch (e.type) {
    case 'read_ok': {
      const choices = reconcileRackChoices(s.choices, e.options);
      // The lines whose choice this read dropped (a rack it named is gone).
      const lost =
        choices === s.choices
          ? []
          : Object.keys(s.choices).filter(
              (id) => s.choices[id] !== undefined && choices[id] === undefined && !s.dropped.includes(id),
            );
      const dropped = lost.length > 0 ? [...s.dropped, ...lost] : s.dropped;
      return { options: e.options, read: 'ok', choices, dropped };
    }
    case 'read_failed':
      // The last good racks and the choices made on them are kept; with no
      // good read yet there are neither.
      return s.read === 'failed' ? s : { ...s, read: 'failed' };
    case 'choose': {
      if (s.options === null) return s;
      // Choosing on the line again (or Use suggested) answers its note.
      const dropped = withoutLine(s.dropped, e.lineId);
      if (e.state === undefined && s.choices[e.lineId] === undefined) {
        return dropped === s.dropped ? s : { ...s, dropped };
      }
      const choices = { ...s.choices };
      if (e.state === undefined) delete choices[e.lineId];
      else choices[e.lineId] = e.state;
      return { ...s, choices, dropped };
    }
    case 'quantity': {
      // A quantity cleared (or 0) drops the line's choice and its note: the
      // chooser shows the resting list again, and nothing hidden holds the
      // pop-up.
      if (e.picking > 0) return s;
      const dropped = withoutLine(s.dropped, e.lineId);
      if (s.choices[e.lineId] === undefined) return dropped === s.dropped ? s : { ...s, dropped };
      const choices = { ...s.choices };
      delete choices[e.lineId];
      return { ...s, choices, dropped };
    }
    case 'sent':
      return hasRackChoice(s.choices) || s.dropped.length > 0 ? { ...s, choices: {}, dropped: [] } : s;
  }
}

/** `ids` without `lineId`; the same array when it was not there. */
function withoutLine(ids: readonly string[], lineId: string): readonly string[] {
  return ids.includes(lineId) ? ids.filter((id) => id !== lineId) : ids;
}

/** Whether the line says its choice was dropped by a new read (PICK_RACK_CHOICE_DROPPED_COPY). */
export function choiceDropped(s: PickRacksSession, lineId: string): boolean {
  return s.dropped.includes(lineId);
}

/** The racks the screen draws: the last read well, or none. */
export function racksOnScreen(s: PickRacksSession): readonly PickRackOption[] {
  return s.options ?? [];
}

/** Whether the screen says the racks could not be read: the newest read failed. */
export function racksUnavailable(s: PickRacksSession): boolean {
  return s.read === 'failed';
}

/**
 * What the screen says when the newest read failed (racksUnavailable). After
 * a good read, with a rack choice kept that Complete will send (a line that
 * picks something, not one whose item is on another line:
 * rackChoiceHoldsUpdate), the phone's own sentence: the choices are kept and
 * checked at Complete. Otherwise core's: each line is taken in the usual
 * order, which is then what happens. `lines` are all the order's lines.
 */
export function racksUnavailableSentence(
  s: PickRacksSession,
  lines: readonly Pick<PickRackLine, 'id' | 'itemId' | 'picking'>[],
): string {
  return s.options !== null && rackChoiceHoldsUpdate(s.choices, lines)
    ? PICK_RACKS_REFRESH_FAILED_KEPT_COPY
    : PICK_RACKS_UNAVAILABLE_COPY;
}

/**
 * The racks as the confirmation reads them (pickCompletionRacks): the last
 * read well, with the choices made on them, even when a later read failed (the
 * list then says exactly what is sent; the screen carries the "couldn't be
 * loaded" sentence). 'failed' only when no read ever succeeded; 'loading'
 * while the first is out.
 */
export function racksForConfirm(s: PickRacksSession): PickRacksRead {
  if (s.options !== null) return s.options;
  return s.read === 'failed' ? 'failed' : 'loading';
}

/**
 * Whether the racks are read again now: the connection just came back and the
 * newest read failed. Never because a read failed while online (that is "Tap
 * to retry"), so a failing read cannot loop.
 */
export function rereadOnReconnect(
  wasOffline: boolean,
  offline: boolean,
  read: PickRacksSession['read'],
): boolean {
  return wasOffline && !offline && read === 'failed';
}

// ── Complete picking runs once ───────────────────────────────────────────────

/**
 * Complete picking's guard: one confirmation at a time, one request at a time.
 * `ask` before the confirmation opens (false: one is already open, or a
 * request is out); `close` when it closes without completing (Review short
 * lines, Change racks, Cancel, a refusal before it opens); `send` as the
 * request starts (false: one is already out); `done` when it ends, either way.
 */
export interface CompleteGate {
  readonly phase: 'idle' | 'asking' | 'sending';
  ask(): boolean;
  close(): void;
  send(): boolean;
  done(): void;
}

export function createCompleteGate(): CompleteGate {
  let phase: CompleteGate['phase'] = 'idle';
  return {
    get phase() {
      return phase;
    },
    ask() {
      if (phase !== 'idle') return false;
      phase = 'asking';
      return true;
    },
    close() {
      if (phase === 'asking') phase = 'idle';
    },
    send() {
      if (phase === 'sending') return false;
      phase = 'sending';
      return true;
    },
    done() {
      phase = 'idle';
    },
  };
}

// ── Where focus goes ─────────────────────────────────────────────────────────

/**
 * After a rack refusal: the first ticked rack of a split, in the order the
 * pick takes them (its quantity can be typed in). Null for a single rack or
 * no split (nothing to type in; the alert names the item).
 */
export function firstTickedRack(
  state: PickRackLineState | undefined,
  options: readonly PickRackOption[],
): string | null {
  if (!state || state.mode !== 'split') return null;
  const ordered = [...options].sort((a, b) => a.listOrder - b.listOrder);
  return ordered.find((o) => state.takes[o.locationId] !== undefined)?.locationId ?? null;
}

/**
 * The split rack quantity a refusal lands on: the rack that gives more than
 * it holds when the refusal names one that is ticked (the phone's own check,
 * or the server's pick_rack_short), else the first ticked rack (a total that
 * does not add up has no one rack to blame). Null for a single rack or no
 * split.
 */
export function rackToLandOn(
  state: PickRackLineState | undefined,
  options: readonly PickRackOption[],
  locationId: string | null | undefined,
): string | null {
  if (!state || state.mode !== 'split') return null;
  if (locationId) {
    const want = locationId.toLowerCase();
    const named = Object.keys(state.takes).find((id) => id.toLowerCase() === want);
    if (named !== undefined) return named;
  }
  return firstTickedRack(state, options);
}

/**
 * "Split across racks" is offered only when the line's item is on more than
 * one listed rack: with one there is nothing to split across.
 */
export function splitOffered(options: readonly PickRackOption[]): boolean {
  return options.length > 1;
}

/**
 * Where VoiceOver goes after "Split across racks" or "Use suggested" removes
 * the control pressed (the web chooser's keyboard rule): after a split, the
 * first rack quantity that can be typed in (a ticked rack), else the first
 * rack's box; after "Use suggested", "Split across racks" when it is shown,
 * else the first rack's own control (its box, or its radio when the line is
 * on one rack and nothing can be split).
 */
export function chooserFocusAfter(
  want: 'split' | 'suggested',
  effective: PickRackLineState | undefined,
  ordered: readonly PickRackOption[],
  splitShown: boolean = splitOffered(ordered),
): { kind: 'quantity' | 'box'; locationId: string } | { kind: 'split' } | null {
  const first = ordered[0]?.locationId;
  if (want === 'suggested') {
    if (effective?.mode !== 'split' && splitShown) return { kind: 'split' };
    return first ? { kind: 'box', locationId: first } : null;
  }
  if (effective?.mode !== 'split') return null;
  const ticked = ordered.find((o) => effective.takes[o.locationId] !== undefined)?.locationId;
  if (ticked) return { kind: 'quantity', locationId: ticked };
  return first ? { kind: 'box', locationId: first } : null;
}

/**
 * The running total, said on iOS when it changes ("4 of 5 chosen", the words
 * on screen): null when nothing is to be said (no split shown, or the total
 * just appeared with the split, where focus already lands on it).
 */
export function totalAnnouncement(previous: string | null, next: string | null): string | null {
  return previous !== null && next !== null && previous !== next ? next : null;
}

/**
 * The racks to send, per line the picker changed (and that picks something),
 * checked as the server checks them: they add up to what the line picks, and
 * no rack gives more than it holds. A refusal is the server's sentence with
 * the item's name, and the line to land on. The web's chosenRacks. `lines`
 * are all the order's lines: a line whose item is on another line sends
 * nothing (sameItemLines).
 *
 * A rack that gives more than it holds is said in its first sentence alone,
 * never with "The racks shown are up to date; choose again." (review ruling):
 * no read of the racks happened for this check. That ending is only for a
 * server refusal after a re-read that answered (pickCompleteRefusal).
 */
export function chosenPickRacks(
  lines: readonly PickRackLine[],
  choices: PickRackChoices,
  optionsByLine: ReadonlyMap<string, readonly PickRackOption[]>,
):
  | { ok: true; racks: PickRackLineChoice[] }
  | { ok: false; lineId: string; locationId: string | null; message: string } {
  const out: PickRackLineChoice[] = [];
  // An item on more than one line: never a rack (sameItemLines).
  const sharing = sameItemLines(lines);
  for (const line of lines) {
    const state = choices[line.id];
    if (!state || !(line.picking > 0) || sharing.has(line.id)) continue;
    const takes = pickRackTakes(state, line.picking);
    const chosen = pickRacksTotal(takes);
    if (chosen !== line.picking) {
      return {
        ok: false,
        lineId: line.id,
        locationId: null,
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
          // The rack that gives more than it holds: the refusal lands on it.
          locationId: t.locationId,
          message: withItemName(
            phoneShortSentence({ holds, chosen: t.quantity }, false),
            line.itemName,
          ),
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
 *   - an item on more than one line of the order (sameItemLines, over all
 *     its lines): "taken in the usual order", never a rack, chosen or not
 *     (the database draws its lines one after the other; a later line's
 *     split depends on what the earlier one took);
 *   - racks chosen: exactly those, as the server draws them;
 *   - left alone: the automatic split when it is known here (the web
 *     chooser's suggestion, with its part from places not listed), else "taken
 *     in the usual order". Also the usual order for a line whose item no
 *     listed place holds (the pick may still be refused there; nothing is
 *     claimed).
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
  // Never a rack for an item on more than one line, chosen or not.
  if (itemOnSeveralLines) return usual;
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
 * "taken in the usual order". `lines` are all the order's lines (an item on
 * more than one of them is taken in the usual order, sameItemLines); only the
 * ones that pick something are listed.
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
  // Over all the order's lines, picking or not (the pick screen's rule).
  const sharing = sameItemLines(lines);
  const picking = lines.filter((l) => l.picking > 0);
  const rows = picking.map((l) =>
    describeCompletionRackLine(
      completionLine(
        l,
        byLine ? (byLine.get(l.id) ?? []) : null,
        byLine ? choices[l.id] : undefined,
        sharing.has(l.id),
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
  /** The rack that gives more than it holds (pick_rack_short), when named. */
  locationId?: string | null;
}

export interface PickCompleteRefusal {
  /** The sentence for the alert once the racks were read again (or when none is needed). */
  message: string;
  /**
   * The sentence for the alert when the racks could not be read again: it
   * never says the racks shown are up to date. The same as `message` for
   * every refusal whose sentence makes no such claim.
   */
  unrefreshedMessage: string;
  focus: PickRefusalFocus | null;
  /** The racks were refused, or the stock moved: read them again. */
  rereadRacks: boolean;
}

/**
 * A rack refusal in the phone's words. The web's sentences end "Reload the
 * page ..." (core PICK_RACK_REFUSAL_COPY), and the phone has no page to
 * reload: it reads the racks again itself (pickCompleteRefusal rereadRacks).
 * For those codes the phone keeps the web's first half and says the racks
 * shown are up to date only when they are (`racksFresh`); the three that
 * cannot name a rack ask for the choices again. Null for every other code:
 * its web sentence says nothing of reloading and is used as it is. Core's
 * web sentences are not changed. `numbers` are pick_rack_short's, when known.
 */
export function phoneRackRefusalSentence(
  code: PickRackRefusalCode,
  numbers: { holds: number; chosen: number } | null,
  racksFresh: boolean,
): string | null {
  switch (code) {
    case 'pick_racks_invalid':
    case 'pick_racks_duplicate_line':
    case 'pick_racks_line_not_on_order':
      return PICK_RACK_CHOICES_UNREADABLE_PHONE_COPY;
    case 'pick_rack_not_found':
      return racksFresh ? PICK_RACK_NOT_FOUND_PHONE_COPY : PICK_RACK_NOT_FOUND_FIRST;
    case 'pick_rack_not_holding':
      return racksFresh ? PICK_RACK_NOT_HOLDING_PHONE_COPY : PICK_RACK_NOT_HOLDING_FIRST;
    case 'pick_rack_short':
      return phoneShortSentence(numbers, racksFresh);
    default:
      return null;
  }
}

/** pick_rack_short in the phone's words (phoneRackRefusalSentence). */
function phoneShortSentence(
  numbers: { holds: number; chosen: number } | null,
  racksFresh: boolean,
): string {
  if (!numbers) return racksFresh ? PICK_RACK_SHORT_PHONE_COPY : PICK_RACK_SHORT_FIRST;
  const holds = pickRackQty(numbers.holds);
  const chosen = pickRackQty(numbers.chosen);
  return racksFresh ? pickRackShortPhoneSentence(holds, chosen) : pickRackShortFirst(holds, chosen);
}

/** The line's item in front of a sentence, as core's pickRackRefusalSentence puts it. */
function withItemName(sentence: string, itemName: string | null): string {
  return itemName ? `${itemName}: ${sentence}` : sentence;
}

/**
 * pick_rack_short's numbers from the server's sentence, which core builds as
 * "A rack you chose holds {holds}, less than the {chosen} you chose from it."
 * (the route's details carry the line and the rack, not the numbers). Null
 * when the sentence is not in that form: the phone then says it without them.
 */
function shortNumbers(sentence: string | null): { holds: number; chosen: number } | null {
  const m = sentence?.match(/\bholds (\d+(?:\.\d+)?), less than the (\d+(?:\.\d+)?) you chose from it\./);
  if (!m) return null;
  const holds = Number(m[1]);
  const chosen = Number(m[2]);
  return Number.isFinite(holds) && Number.isFinite(chosen) ? { holds, chosen } : null;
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
 *     a code whose web sentence says to reload the page in the phone's words
 *     (phoneRackRefusalSentence: `message` once the racks were read again,
 *     `unrefreshedMessage` when that read failed);
 *   - pick_short_in_warehouse (0496: this warehouse cannot cover a line;
 *     details { reason, itemId, lineId, available, picking, staging }): the
 *     sentence, which names the item, landing on the line's quantity (picking
 *     fewer is one remedy);
 *   - anything else: the server's own sentence when it answered, and the
 *     app's connection sentence when it did not (connection-copy.ts
 *     describeRequestFailure). Never the network layer's text: unreachable at
 *     Complete, iOS rejected with "fetch failed: UnexpectedException: The
 *     network connection was lost. (at ExpoModulesCore/Promise.swift:56)",
 *     and it was shown as it was (walk-r1 7b).
 * The web sentence is the server's (core's, built there with the numbers);
 * when the answer carried none, core's sentence is built here from the details.
 */
export function pickCompleteRefusal(err: unknown, lines: readonly PickRackLine[]): PickCompleteRefusal {
  const details = detailsOf(err);
  const reason = str(details?.reason);
  const lineId = str(details?.lineId);
  if (reason && (PICK_RACK_REFUSAL_CODES as readonly string[]).includes(reason)) {
    const code = reason as PickRackRefusalCode;
    const server = serverSentence(err, reason);
    const web = server ?? PICK_RACK_REFUSAL_COPY[code];
    const numbers = code === 'pick_rack_short' ? shortNumbers(server) : null;
    const fresh = phoneRackRefusalSentence(code, numbers, true) ?? web;
    const stale = phoneRackRefusalSentence(code, numbers, false) ?? web;
    const line = lineId ? lines.find((l) => l.id.toLowerCase() === lineId.toLowerCase()) : undefined;
    return line
      ? {
          message: withItemName(fresh, line.itemName),
          unrefreshedMessage: withItemName(stale, line.itemName),
          focus:
            code === 'pick_rack_short'
              ? { lineId: line.id, on: 'racks', locationId: str(details?.locationId) }
              : { lineId: line.id, on: 'racks' },
          rereadRacks: true,
        }
      : { message: fresh, unrefreshedMessage: stale, focus: null, rereadRacks: true };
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
      unrefreshedMessage: message,
      focus: line ? { lineId: line.id, on: 'quantity' } : null,
      rereadRacks: true,
    };
  }
  const message = describeRequestFailure(err, 'Please try again.');
  return { message, unrefreshedMessage: message, focus: null, rereadRacks: false };
}

/**
 * The sentence under "Could not save pick" when a line's count did not save:
 * a server answer keeps its own sentence; no answer at all is the app's
 * connection sentence (or api()'s timeout sentence), never the network
 * layer's text (on iOS "fetch failed: UnexpectedException: The network
 * connection was lost. (at ExpoModulesCore/Promise.swift:56)").
 */
export function pickLineSaveSentence(err: unknown): string {
  return describeRequestFailure(err, 'Please try again.');
}

/** The same for the order's lines when they did not load. */
export function pickLinesLoadSentence(err: unknown): string {
  return describeRequestFailure(err, 'Could not load order lines.');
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
