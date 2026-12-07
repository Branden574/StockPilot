/**
 * EVERY SENTENCE ORDER READINESS SHOWS, in one place, so the web order page
 * and the phone order screen read word for word the same.
 *
 * Honest words (owner rules):
 *   - the recorded quantity is "on record", never the accounting jargon;
 *   - no percentages;
 *   - "Ready" only for the ready state (and the all-ready roll-up);
 *   - a PO date is "expected", always with "not a promise";
 *   - nothing is "verified" or "guaranteed", and nothing says an email was
 *     sent.
 * readiness-copy.test.ts renders every sentence and checks those rules.
 */

import { formatCalendarDate } from '../time/calendar-date';
import { formatOrgDate, formatOrgTime, plainSpaces } from '../time/org-timezone';

import {
  PICKED_LINE_STATES,
  projectCompletePicking,
  READINESS_LINE_CAP,
  READINESS_ORDER_CHANGED_COPY,
  READINESS_STATES,
  type CompletionProjection,
  type CompletionProjectionLine,
  type NeededBySignal,
  type OrderReadinessResult,
  type ReadinessDraftFacts,
  type ReadinessHold,
  type ReadinessItemAssessment,
  type ReadinessLineAssessment,
  type ReadinessPoShare,
  type ReadinessTone,
} from './readiness';
import {
  completionRackTakes,
  PICK_RACKS_UNAVAILABLE_COPY,
  pickRacksUnlistedSentence,
  type CompletionLineRacks,
  type PickRackOption,
} from './pick-racks';

export interface ReadinessCopyOptions {
  /** The org's time zone, for dates and "Checked at". */
  timeZone?: string;
  /**
   * RX-2: an exchange replacement's return-first gate (order-state-machine's
   * replacementGate). Only while it is 'waiting' (the returned item not
   * received, nobody released it early) does a ready line read "Waiting for
   * return" and the all-ready roll-up say the stock is held and picking waits
   * (review fix P6); anything else reads as before.
   */
  replacementGate?: 'waiting' | 'open' | 'closed' | null;
  /** RX-2: the RMA the gate waits for, named in the roll-up's detail line. */
  returnNumber?: string | null;
}

function gateWaits(opts: ReadinessCopyOptions | undefined): boolean {
  return opts?.replacementGate === 'waiting';
}

// ── Formatting ──────────────────────────────────────────────────────────────

/** A quantity as people read it: grouped, at most four decimals. */
export function formatReadinessQty(n: number): string {
  const v = Number.isFinite(n) ? n : 0;
  return v.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

const fq = formatReadinessQty;

function isOne(n: number): boolean {
  return Math.abs(n - 1) < 0.00005;
}

/** "Oct 3" in the org's zone. */
function day(iso: string, tz?: string): string {
  return plainSpaces(formatOrgDate(iso, { month: 'short', day: 'numeric' }, tz));
}

/** A PO's expected date, "Oct 3". It is a CALENDAR DATE stored as midnight
 *  UTC of the day typed (the PO form's <input type="date">), so it is read in
 *  UTC: in the org's zone it would print the day before west of UTC (the PO
 *  PDF's rule, lib/pdf/po.tsx). The phone's PO screens and the web PO list
 *  print it through the same helper. */
function poDay(iso: string): string {
  return formatCalendarDate(iso);
}

/** "2:14 PM" in the org's zone. */
function clock(iso: string, tz?: string): string {
  return plainSpaces(formatOrgTime(iso, { hour: 'numeric', minute: '2-digit' }, tz));
}

function lines(n: number): string {
  return `${n} ${n === 1 ? 'line' : 'lines'}`;
}

// ── Fixed sentences ─────────────────────────────────────────────────────────

export const READINESS_READ_FAILED_COPY = "Couldn't check readiness. Try again.";
export const READINESS_LINES_CAPPED_COPY = `This order has more than ${READINESS_LINE_CAP} lines, so readiness isn't checked.`;
export const READINESS_NOT_VISIBLE_COPY =
  "This item isn't visible to you, so its stock can't be checked.";
export const READINESS_ITEM_DELETED_COPY = 'This item was deleted. Remove the line.';
export const READINESS_ITEM_MOVED_COPY =
  'This item now belongs to another warehouse. Approval will refuse it.';
export const READINESS_NEEDS_CONNECTION_COPY = 'Needs a connection.';
export const READINESS_EXPECTED_DATE_CAVEAT = '(an expected date, not a promise)';

/**
 * complete_picking's insufficient_placed_stock, in words (the web service and
 * the phone show the same sentence; the old one blamed Unplaced stock, which
 * the draw engine does take). The draw (0373) raises it whenever the racks,
 * crates, Sites and Unplaced hold less than the batch: units in Staging, OR
 * stock on record that no location holds, with nothing in Staging at all. The
 * error cannot say which, so the sentence names both and claims neither.
 * Since 0496 a pick raises pick_short_in_warehouse instead (its numbers and
 * sentence: core pickShortInWarehouseSentence); this one stays for a server
 * that has not applied 0496.
 */
export const INSUFFICIENT_PLACED_STOCK_COPY =
  "Picking takes stock from racks, crates, Sites and Unplaced, never from Staging, and they hold less of this item than the pick needs. Put away any of it that is in Staging, or count the item if its locations don't match its stock on record, then try again.";

// ── Failure details ─────────────────────────────────────────────────────────

/** The facts function's own refusals (0377 body gates), as both platforms
 *  word them. */
export const READINESS_ORDER_NOT_FOUND_COPY = 'Order not found.';
export const READINESS_FORBIDDEN_COPY = 'You are not allowed to check readiness for this order.';
export const READINESS_MODULE_OFF_COPY = 'Orders are turned off for this organization.';

const FAILURE_DETAILS: ReadonlySet<string> = new Set([
  READINESS_ORDER_NOT_FOUND_COPY,
  READINESS_FORBIDDEN_COPY,
  READINESS_MODULE_OFF_COPY,
  READINESS_ORDER_CHANGED_COPY,
]);

/**
 * What a failed check says under "Couldn't check readiness. Try again.": its
 * reason, when it is one both platforms can give (the refusals above, and an
 * order that changed while it was checked). Anything else (an internal fault,
 * no answer, an answer that could not be read) shows the headline alone, on
 * the web and the phone alike. Null for an answer that did not fail.
 */
export function readinessFailureDetail(result: OrderReadinessResult): string | null {
  if (result.state !== 'failed') return null;
  return FAILURE_DETAILS.has(result.message) ? result.message : null;
}

// ── Line ────────────────────────────────────────────────────────────────────

function onShelf(ready: number): string {
  return `${fq(ready)} on the shelf`;
}

function stagingSentence(putAway: number, more: boolean): string {
  const verb = isOne(putAway) ? 'is' : 'are';
  const them = isOne(putAway) ? 'it' : 'them';
  return `${fq(putAway)}${more ? ' more' : ''} ${verb} in Staging and must be put away before picking can take ${them}.`;
}

function shareSentence(share: ReadinessPoShare): string {
  if (share.kind === 'hidden') {
    return `${fq(share.units)} ${isOne(share.units) ? 'is' : 'are'} on a PO you can't open.`;
  }
  if (share.kind === 'unlisted') {
    return `${fq(share.units)} ${isOne(share.units) ? 'is' : 'are'} on a PO not listed here, so no expected date is shown.`;
  }
  const po = share.poNumber ?? 'A PO';
  const qty = fq(share.poRemaining ?? share.units);
  if (share.expectedAt) {
    return `${po} expects ${qty} on ${poDay(share.expectedAt)} ${READINESS_EXPECTED_DATE_CAVEAT}.`;
  }
  return `${po} has ${qty} on order, with no expected date on the PO.`;
}

function poSentences(shares: readonly ReadinessPoShare[]): string {
  if (shares.length === 0) return '';
  const first = shareSentence(shares[0]!);
  if (shares.length === 1) return first;
  const rest = shares.slice(1);
  const units = rest.reduce((s, x) => s + x.units, 0);
  const hidden = rest.filter((x) => x.kind === 'hidden').reduce((s, x) => s + x.units, 0);
  const where =
    rest.length === 1 && rest[0]!.kind === 'po'
      ? 'another PO'
      : hidden > 0 && hidden < units
        ? `other POs, ${fq(hidden)} of them on POs you can't open`
        : hidden > 0
          ? "POs you can't open"
          : 'other POs';
  return `${first} ${fq(units)} more ${isOne(units) ? 'is' : 'are'} on ${where}.`;
}

/**
 * Who already needs the item's open PO units when a line is short past them:
 * other orders' committed shortfall (it takes the earliest POs, readiness.ts),
 * and this order's other lines of the same item (earlier lines first). Null
 * when nothing is on order, or when all of it went to this line.
 */
function inboundTakenBy(line: ReadinessLineAssessment, item: ReadinessItemAssessment | null): string | null {
  const q = item?.quantities;
  const f = item?.facts;
  if (!q || !f?.inbound || q.inboundRemaining <= 0) return null;
  const others = Math.min(f.committedOtherShortfall, q.inboundRemaining) > 0.00005;
  const ownOther = q.awaiting - (line.units?.awaiting ?? 0) > 0.00005;
  if (others && ownOther) return "other orders and this item's other lines on this order";
  if (others) return 'other orders';
  if (ownOther) return "this item's other lines on this order";
  return null;
}

/**
 * The draft POs the reader can open, in words: "draft PO-0043" when there is
 * exactly one, "4 draft POs" for several, "more than 10 draft POs" past the
 * facts' row cap (0377 lists 10). Null when none can be opened.
 *
 * A draft's number is named only when it is the only one. F2-1 production
 * walk (2026-09-28): an item on four drafts of 25 said "On draft
 * PO-1700000000303 100", the first draft's number beside the total of all
 * four, so that PO read as holding 100.
 */
function openDraftsPhrase(drafts: ReadinessDraftFacts): string | null {
  const n = drafts.rows.length;
  if (drafts.truncated) return `more than ${n} draft POs`;
  if (n === 1) return `draft ${drafts.rows[0]!.poNumber}`;
  if (n > 1) return `${n} draft POs`;
  return null;
}

/**
 * What the item's draft POs do for a short line (L76, owner wording Q15).
 *
 * Other orders' committed shortfall takes what is on order first and then
 * the drafts, the same order readiness.ts uses for `draftable`
 * (short0 - max(0, inboundRemaining + draftRemaining - committed)). So the
 * drafts serve this order only with what is left of them after that claim:
 *   claimedOnDrafts = min(max(0, committed - inboundRemaining), draftRemaining)
 *   free            = draftRemaining - claimedOnDrafts
 *   covers          = min(short, free)
 * The claimed part is named ("50 of it is needed by other orders"; with
 * several drafts "50 of the units on them are needed by other orders"); with
 * nothing claimed the sentence is as before. When other orders need all of
 * it, the draft is still named, covering nothing here.
 */
function draftSentence(item: ReadinessItemAssessment | null, shortUnits: number): string | null {
  const drafts = item?.facts?.drafts;
  const q = item?.quantities;
  if (!drafts || !q) return null;
  const draftRemaining = q.draftRemaining;
  if (draftRemaining <= 0) return null;
  const committed = item?.facts?.committedOtherShortfall ?? 0;
  const claimed = Math.min(Math.max(0, committed - q.inboundRemaining), draftRemaining);
  const free = Math.max(0, draftRemaining - claimed);
  const covers = Math.min(shortUnits, free);
  if (covers <= 0 && claimed <= 0) return null;
  // Units on drafts the reader can't open are a quantity only (0377): how
  // many drafts hold them is not known, so none is counted or named.
  const open = drafts.hiddenRemaining > 0 ? null : openDraftsPhrase(drafts);
  const single = open !== null && drafts.rows.length === 1 && !drafts.truncated;
  const subject = !open
    ? 'Draft POs'
    : single
      ? `Draft ${drafts.rows[0]!.poNumber}`
      : `${open.charAt(0).toUpperCase()}${open.slice(1)}`;
  const has = single ? 'has' : 'have';
  // Several drafts: the claimed part is units on them, said so, since "50 of
  // them" read as 50 of the POs (review 2026-10-05). One draft keeps Q15's
  // "50 of it".
  if (covers <= 0) {
    return single
      ? `${subject} has not been ordered; all of it is needed by other orders.`
      : `${subject} have not been ordered; all of the units on them are needed by other orders.`;
  }
  const base = `${subject} ${single ? 'covers' : 'cover'} ${fq(covers)} but ${has} not been ordered`;
  if (claimed <= 0.00005) return `${base}.`;
  return single
    ? `${base}; ${fq(claimed)} of it is needed by other orders.`
    : `${base}; ${fq(claimed)} of the units on them ${isOne(claimed) ? 'is' : 'are'} needed by other orders.`;
}

/**
 * Why a short line's units are not free when the shelf holds them for others
 * (L45c, owner wording Q16): "10 on the shelf are held for other orders." The
 * count is what is held for other orders and rentals, never more than what is
 * on record. Null when nothing is held.
 */
function heldForOthersSentence(item: ReadinessItemAssessment | null): string | null {
  const f = item?.facts;
  if (!f) return null;
  const held = Math.min(f.onHand, f.heldOtherOrders + f.heldRentals);
  if (held <= 0.00005) return null;
  const forWhom =
    f.heldOtherOrders > 0 && f.heldRentals > 0
      ? 'other orders and rentals'
      : f.heldRentals > 0
        ? 'rentals'
        : 'other orders';
  return `${fq(held)} on the shelf ${isOne(held) ? 'is' : 'are'} held for ${forWhom}.`;
}

/**
 * One sentence (or two) for a line, by its state. `item` is the line's item
 * assessment (for drafts and the on-record numbers).
 */
export function describeReadinessLine(
  line: ReadinessLineAssessment,
  item: ReadinessItemAssessment | null,
  // Kept so every caller passes the org's zone the same way; a line's only
  // date is a PO's, a calendar day read in UTC (poDay).
  _opts: ReadinessCopyOptions = {},
): string {
  // What a line owes is on the line itself, readable or not.
  if (line.state === 'handed_over' || line.notes.includes('nothing_owed')) {
    return 'Nothing left to pick: all of this line was handed over.';
  }
  if (line.reasons.includes('not_visible') || !line.units) return READINESS_NOT_VISIBLE_COPY;
  const u = line.units;
  if (line.reasons.includes('item_deleted')) return READINESS_ITEM_DELETED_COPY;
  if (line.reasons.includes('item_moved')) return READINESS_ITEM_MOVED_COPY;

  const parts: string[] = [];
  const covered = u.ready > 0;
  if (line.state === 'ready') {
    parts.push(`${onShelf(u.ready)} for this order.`);
    if (u.noRack > 0) parts.push(`Includes ${fq(u.noRack)} with no rack recorded.`);
    return parts.join(' ');
  }

  if (covered) parts.push(`${onShelf(u.ready)}.`);
  if (u.putAway > 0) parts.push(stagingSentence(u.putAway, covered));
  if (u.gap > 0 && line.reasons.includes('held_elsewhere')) {
    parts.push(
      `${fq(u.gap)} ${isOne(u.gap) ? 'is' : 'are'} in another warehouse and ${isOne(u.gap) ? 'is' : 'are'} not counted here.`,
    );
  }
  // Who already needs what is on order, when this line is short past it
  // (never "nothing is on order" while a PO for the item is open).
  const takenBy = u.short > 0 ? inboundTakenBy(line, item) : null;
  if (u.awaiting > 0) {
    // "N short now", then where the awaited units come from; any rest is
    // short: not on order, or on order but already needed elsewhere.
    parts.push(`${fq(u.awaiting + u.short)} short now.`);
    parts.push(poSentences(line.poShares));
    if (u.short > 0) {
      const verb = isOne(u.short) ? 'is' : 'are';
      parts.push(
        takenBy
          ? `${fq(u.short)} of them ${verb} not covered: the rest of what is on order is already needed by ${takenBy}.`
          : `${fq(u.short)} of them ${verb} not on order.`,
      );
    }
  } else if (u.short > 0) {
    parts.push(`${fq(u.short)} short.`);
  }
  if (u.short > 0) {
    const draft = draftSentence(item, u.short);
    // A line short because the shelf is held for others says so, in the line
    // itself, instead of "Nothing is on order." (L45c).
    const held = u.awaiting <= 0 && !takenBy && !draft ? heldForOthersSentence(item) : null;
    if (u.awaiting <= 0 && item?.facts?.inbound) {
      if (takenBy) parts.push(`What is on order is already needed by ${takenBy}.`);
      else if (!draft && !held) parts.push('Nothing is on order.');
    }
    if (held) parts.push(held);
    if (draft) parts.push(draft);
  }
  if (line.reasons.includes('records_disagree') && item?.facts && item.quantities) {
    parts.push(recordsDisagreeSentence(item));
  }
  return parts.filter(Boolean).join(' ');
}

function recordsDisagreeSentence(item: ReadinessItemAssessment): string {
  const f = item.facts!;
  const q = item.quantities!;
  return `On record: ${fq(f.onHand)}, but its locations account for ${fq(q.locationsTotal)}. A count will settle it.`;
}

/** A line's chip: its words, tone and icon (never colour alone). */
export interface ReadinessLineChip {
  label: string;
  tone: ReadinessTone;
  icon: string;
}

/** The line chip while a replacement waits for its returned item (review fix P6). */
export const READINESS_WAITING_FOR_RETURN_CHIP: ReadinessLineChip = {
  label: 'Waiting for return',
  tone: 'info',
  icon: 'clock',
};

/**
 * A line's chip, on the web and the phone: its state's words, tone and icon;
 * a ready line of a replacement waiting for its returned item reads "Waiting
 * for return" instead (RX-2 review fix P6; its sentence and hold stay).
 */
export function readinessLineChip(line: Pick<ReadinessLineAssessment, 'state'>, opts: ReadinessCopyOptions = {}): ReadinessLineChip {
  if (line.state === 'ready' && gateWaits(opts)) return READINESS_WAITING_FOR_RETURN_CHIP;
  const meta = READINESS_STATES[line.state];
  return { label: meta.label, tone: meta.tone, icon: meta.icon };
}

/** The short label a line's chip shows. */
export function readinessLineLabel(line: ReadinessLineAssessment, opts: ReadinessCopyOptions = {}): string {
  return readinessLineChip(line, opts).label;
}

/** The screen-reader label for a line: "Line 2, Needs put-away, 4 in Staging". */
export function readinessLineAccessibilityLabel(line: ReadinessLineAssessment, opts: ReadinessCopyOptions = {}): string {
  const label = readinessLineChip(line, opts).label;
  const u = line.units;
  let detail: string;
  if (line.state === 'handed_over' || line.notes.includes('nothing_owed')) detail = 'nothing left to pick';
  else if (!u) detail = "stock can't be checked";
  else if (line.state === 'ready') detail = `${fq(u.ready)} on the shelf`;
  else if (line.state === 'needs_put_away') detail = `${fq(u.putAway)} in Staging`;
  else if (line.state === 'awaiting_po') detail = `${fq(u.awaiting)} on order`;
  else if (line.state === 'short') detail = `${fq(u.short)} short`;
  else if (line.reasons.includes('records_disagree')) detail = 'on record and locations disagree';
  else if (line.reasons.includes('held_elsewhere')) detail = `${fq(u.gap)} in another warehouse`;
  else detail = "stock can't be checked";
  return `Line ${line.position}, ${label}, ${detail}`;
}

// ── Holds ───────────────────────────────────────────────────────────────────

export function describeReadinessHold(hold: ReadinessHold | null): string | null {
  if (!hold) return null;
  if (hold.state === 'held') return 'Held for this order';
  if (hold.state === 'partly_held') return `Held ${fq(hold.held)} of ${fq(hold.of)}`;
  return 'Not held: another order could take this stock.';
}

// ── Why ─────────────────────────────────────────────────────────────────────

/**
 * The numbers behind an item's lines, as short parts ("On record 20", "In
 * Staging 4", ...). `text` joins them with " · ".
 */
export function describeReadinessWhy(
  item: ReadinessItemAssessment,
  // As describeReadinessLine: the PO dates here are calendar days (poDay).
  _opts: ReadinessCopyOptions = {},
): { parts: string[]; text: string } {
  if (!item.visible || !item.facts || !item.quantities) {
    return { parts: [READINESS_NOT_VISIBLE_COPY], text: READINESS_NOT_VISIBLE_COPY };
  }
  const f = item.facts;
  const q = item.quantities;
  const parts: string[] = [`On record ${fq(f.onHand)}`];
  const others = f.heldOtherOrders + f.heldRentals;
  if (others > 0) {
    parts.push(
      f.heldRentals > 0
        ? `Held for other orders ${fq(others)}, including ${fq(f.heldRentals)} for rentals`
        : `Held for other orders ${fq(others)}`,
    );
  }
  if (f.heldOwn > 0) parts.push(`Held for this order ${fq(f.heldOwn)}`);
  if (f.here.staging > 0) parts.push(`In Staging ${fq(f.here.staging)}`);
  const noRack = f.here.unplaced + f.here.site;
  if (noRack > 0) parts.push(`No rack recorded ${fq(noRack)}`);
  const elsewhere = f.elsewhere.pickable + f.elsewhere.staging;
  if (elsewhere > 0) parts.push(`In other warehouses ${fq(elsewhere)}, not counted here`);
  if (q.recordsDisagree) parts.push(`Its locations account for ${fq(q.locationsTotal)}`);
  if (f.inbound) {
    for (const row of f.inbound.rows.slice(0, 3)) {
      parts.push(
        row.expectedAt
          ? `On order ${row.poNumber}: ${fq(row.remaining)} expected ${poDay(row.expectedAt)} ${READINESS_EXPECTED_DATE_CAVEAT}`
          : `On order ${row.poNumber}: ${fq(row.remaining)}, no expected date`,
      );
    }
    const more = f.inbound.rows.slice(3).reduce((s, r) => s + r.remaining, 0) + f.inbound.truncatedRemaining;
    if (more > 0) parts.push(`On other POs ${fq(more)}`);
    if (f.inbound.hiddenRemaining > 0) {
      parts.push(`On POs you can't open ${fq(f.inbound.hiddenRemaining)}`);
    }
  }
  if (f.drafts && q.draftRemaining > 0) {
    // As on-order POs above: the drafts the reader can open (named when
    // there is one, counted when there are several), then a quantity only
    // for the ones they can't.
    const open = openDraftsPhrase(f.drafts);
    const openUnits = f.drafts.rows.reduce((s, r) => s + r.remaining, 0) + f.drafts.truncatedRemaining;
    if (open && openUnits > 0) parts.push(`On ${open} ${fq(openUnits)} (not ordered)`);
    if (f.drafts.hiddenRemaining > 0) {
      parts.push(`On draft POs you can't open ${fq(f.drafts.hiddenRemaining)} (not ordered)`);
    }
  }
  if (f.pendingOthers && f.pendingOthers.orders > 0) {
    const n = f.pendingOthers.orders;
    parts.push(
      `${n} other ${n === 1 ? 'order' : 'orders'} waiting for approval also ${n === 1 ? 'asks' : 'ask'} for this item (${fq(f.pendingOthers.units)}); stock is held by whichever is approved first`,
    );
  }
  if (f.isBundle) parts.push('A kit: its stock is the kit\'s own');
  return { parts, text: parts.join(' · ') };
}

// ── Needed-by ───────────────────────────────────────────────────────────────

export function neededBySignalCopy(
  signal: NeededBySignal | null,
  neededBy: string | null,
  opts: ReadinessCopyOptions = {},
): string | null {
  if (!signal) return null;
  if (signal === 'past_due') {
    return neededBy
      ? `Past its needed-by date (${day(neededBy, opts.timeZone)})`
      : 'Past its needed-by date';
  }
  return 'May miss its needed-by date';
}

// ── Order roll-up ───────────────────────────────────────────────────────────

export interface ReadinessRollupCopy {
  /** The one line the strip leads with. */
  headline: string;
  tone: ReadinessTone;
  icon: string;
  /** Further counts, worst first. */
  details: string[];
  /** The needed-by signal, if any. */
  neededBy: string | null;
  /** "Checked at 2:14 PM. Stock can change after this." (null when failed). */
  checkedAt: string | null;
  /** The line under the headline: a failed check's reason
   *  (readinessFailureDetail), when it has one both platforms give, or, while
   *  a replacement waits for its returned item, when picking starts; null
   *  otherwise. */
  detail: string | null;
}

/** "Checked at 2:14 PM. Stock can change after this." */
export function readinessCheckedAtCopy(observedAt: string, opts: ReadinessCopyOptions = {}): string {
  return `Checked at ${clock(observedAt, opts.timeZone)}. Stock can change after this.`;
}

/** The offline banner: the last assessment, and when it was taken. */
export function readinessOfflineCopy(observedAt: string, opts: ReadinessCopyOptions = {}): string {
  return `You're offline. This is how the order looked at ${clock(observedAt, opts.timeZone)}.`;
}

/** "Picking starts once RMA-… is received, or a manager releases it early." */
function gateDetail(returnNumber: string | null | undefined): string {
  return `Picking starts once ${returnNumber ? returnNumber : 'the returned item'} is received, or a manager releases it early.`;
}

/**
 * The strip's roll-up. Null for a closed order (nothing is shown). Green
 * ("Ready to pick (5 of 5 lines)") only when every line is ready and every fact
 * was readable; there is never a positive "on track" claim.
 *
 * RX-2 review fix P6: while a replacement waits for its returned item
 * (opts.replacementGate 'waiting'), the all-ready roll-up is never green: "Stock
 * held (1 of 1 line). Picking waits for the returned item." (or "In stock" when
 * not every line is held for this order), with when picking starts as its
 * detail. A roll-up that is not all ready keeps its own words.
 */
export function describeReadinessRollup(
  result: OrderReadinessResult,
  opts: ReadinessCopyOptions = {},
): ReadinessRollupCopy | null {
  if (result.state === 'failed') {
    return {
      headline: READINESS_READ_FAILED_COPY,
      tone: READINESS_STATES.unknown.tone,
      icon: READINESS_STATES.unknown.icon,
      details: [],
      neededBy: null,
      checkedAt: null,
      detail: readinessFailureDetail(result),
    };
  }
  const a = result.assessment;
  if (a.phase === 'closed') return null;
  const checkedAt = readinessCheckedAtCopy(a.observedAt, opts);
  const neededBy = neededBySignalCopy(a.rollup.neededBySignal, a.rollup.neededBy, opts);
  if (a.rollup.capped) {
    return {
      headline: READINESS_LINES_CAPPED_COPY,
      tone: READINESS_STATES.unknown.tone,
      icon: READINESS_STATES.unknown.icon,
      details: [],
      neededBy,
      checkedAt,
      detail: null,
    };
  }
  if (a.phase === 'picked') {
    const { counts, lineCount } = a.rollup;
    if (counts.short_picked === 0) {
      return {
        headline: `Picked (${lineCount} of ${lineCount} ${lineCount === 1 ? 'line' : 'lines'})`,
        tone: PICKED_LINE_STATES.picked_complete.tone,
        icon: PICKED_LINE_STATES.picked_complete.icon,
        details: [],
        neededBy,
        checkedAt,
        detail: null,
      };
    }
    return {
      headline: `${lines(counts.short_picked)} not fully picked`,
      tone: PICKED_LINE_STATES.short_picked.tone,
      icon: PICKED_LINE_STATES.short_picked.icon,
      details: [`${counts.picked_complete} of ${lineCount} ${lineCount === 1 ? 'line' : 'lines'} picked`],
      neededBy,
      checkedAt,
      detail: null,
    };
  }
  const { counts, lineCount } = a.rollup;
  // Handed-over lines have nothing to pick: they are counted apart, never as
  // ready (a backordered order's finished lines).
  const owedCount = lineCount - counts.handed_over;
  const handedOver = counts.handed_over > 0 ? `${lines(counts.handed_over)} handed over` : null;
  if (a.rollup.ready && gateWaits(opts)) {
    const held = a.holdAnnotated && a.lines.every((l) => l.state === 'handed_over' || l.hold?.state === 'held');
    return {
      headline: `${held ? 'Stock held' : 'In stock'} (${owedCount} of ${owedCount} ${owedCount === 1 ? 'line' : 'lines'}). Picking waits for the returned item.`,
      tone: READINESS_WAITING_FOR_RETURN_CHIP.tone,
      icon: READINESS_WAITING_FOR_RETURN_CHIP.icon,
      details: handedOver ? [handedOver] : [],
      neededBy,
      checkedAt,
      detail: gateDetail(opts.returnNumber),
    };
  }
  if (a.rollup.ready) {
    return {
      headline: `Ready to pick (${owedCount} of ${owedCount} ${owedCount === 1 ? 'line' : 'lines'})`,
      tone: READINESS_STATES.ready.tone,
      icon: READINESS_STATES.ready.icon,
      details: handedOver ? [handedOver] : [],
      neededBy,
      checkedAt,
      detail: null,
    };
  }
  const parts: Array<{ state: keyof typeof READINESS_STATES; text: string }> = [];
  if (counts.short > 0) parts.push({ state: 'short', text: `${lines(counts.short)} short` });
  if (counts.unknown > 0) {
    parts.push({
      state: 'unknown',
      text: `${lines(counts.unknown)} can't be confirmed`,
    });
  }
  if (counts.awaiting_po > 0) {
    parts.push({ state: 'awaiting_po', text: `${lines(counts.awaiting_po)} waiting on a PO` });
  }
  if (counts.needs_put_away > 0) {
    parts.push({
      state: 'needs_put_away',
      text: `${lines(counts.needs_put_away)} ${counts.needs_put_away === 1 ? 'needs' : 'need'} put-away`,
    });
  }
  const first = parts[0];
  if (!first && lineCount > 0 && owedCount === 0) {
    // Every line was handed over: nothing to pick, and nothing is claimed.
    return {
      headline: 'Nothing left to pick: every line was handed over.',
      tone: READINESS_STATES.handed_over.tone,
      icon: READINESS_STATES.handed_over.icon,
      details: [],
      neededBy,
      checkedAt,
      detail: null,
    };
  }
  if (!first) {
    // No lines at all: nothing is ready, and nothing is claimed.
    return {
      headline: 'This order has no lines to check.',
      tone: READINESS_STATES.unknown.tone,
      icon: READINESS_STATES.unknown.icon,
      details: [],
      neededBy,
      checkedAt,
      detail: null,
    };
  }
  const details = parts.slice(1).map((p) => p.text);
  details.push(`${counts.ready} of ${owedCount} ${owedCount === 1 ? 'line' : 'lines'} ready to pick`);
  if (handedOver) details.push(handedOver);
  return {
    headline: first.text,
    tone: READINESS_STATES[first.state].tone,
    icon: READINESS_STATES[first.state].icon,
    details,
    neededBy,
    checkedAt,
    detail: null,
  };
}

// ── Requester ───────────────────────────────────────────────────────────────

export const REQUESTER_ALL_IN_STOCK_COPY = 'All items are in stock.';
export const REQUESTER_WAITING_COPY = 'Some items are waiting on stock.';
export const REQUESTER_CHECKING_COPY = "We're checking stock for some items.";
/** The check failed: it says so, never that stock is being checked. */
export const REQUESTER_CHECK_FAILED_COPY = "Stock couldn't be checked just now.";

/**
 * The one sentence a requester (without the full panel) sees. Null outside
 * the to_pick phase, and when every line was handed over (nothing to say). No
 * numbers, no PO references, no other orders.
 */
export function readinessSummaryForRequester(result: OrderReadinessResult): string | null {
  if (result.state === 'failed') return REQUESTER_CHECK_FAILED_COPY;
  const a = result.assessment;
  if (a.phase !== 'to_pick') return null;
  if (a.rollup.capped || a.lines.length === 0) return REQUESTER_CHECKING_COPY;
  const { counts } = a.rollup;
  if (counts.handed_over === a.lines.length) return null;
  if (counts.short > 0 || counts.awaiting_po > 0) return REQUESTER_WAITING_COPY;
  if (counts.unknown > 0) return REQUESTER_CHECKING_COPY;
  return REQUESTER_ALL_IN_STOCK_COPY;
}

/** What the requester's card shows, on the web and the phone alike. */
export interface ReadinessRequesterCopy {
  sentence: string;
  tone: ReadinessTone;
  icon: string;
  /** "Checked at 2:14 PM. Stock can change after this." (null when failed). */
  checkedAt: string | null;
  /** The check failed: the button says Try again. */
  failed: boolean;
}

/**
 * The requester's card: the one sentence, its tone and icon (never colour
 * alone), and when it was checked, so both platforms lay it out the same way
 * (the sentence, "Checked at", and Check again / Try again). Null when there
 * is nothing to say.
 */
export function describeReadinessForRequester(
  result: OrderReadinessResult,
  opts: ReadinessCopyOptions = {},
): ReadinessRequesterCopy | null {
  const sentence = readinessSummaryForRequester(result);
  if (!sentence) return null;
  const [tone, icon]: [ReadinessTone, string] =
    sentence === REQUESTER_ALL_IN_STOCK_COPY
      ? [READINESS_STATES.ready.tone, READINESS_STATES.ready.icon]
      : sentence === REQUESTER_WAITING_COPY
        ? ['warning', 'clock']
        : [READINESS_STATES.unknown.tone, READINESS_STATES.unknown.icon];
  return {
    sentence,
    tone,
    icon,
    checkedAt: result.state === 'ok' ? readinessCheckedAtCopy(result.assessment.observedAt, opts) : null,
    failed: result.state === 'failed',
  };
}

// ── Completion confirm ──────────────────────────────────────────────────────

/** A line that will be picked short: what the pick takes against what the
 *  line owes. `batch` null (unknown) reads as 0. */
export interface ShortPickLine {
  itemName: string | null;
  batch: number | null;
  owed: number;
}

/**
 * "Not everything will be picked. L4L - Pen Black & Rose Gold: 0 of 60. It
 * will be owed at hand-over, or you can remove it from the order first."
 * Null when no line is short. One sentence for every completion confirm: the
 * one-click "Mark picking complete" (from projectCompletePicking) and the
 * digital pick's own dialog (from what the picker entered), on web and phone.
 */
export function describeShortPickLines(lines: readonly ShortPickLine[]): string | null {
  const short = lines.filter((l) => (l.batch ?? 0) < l.owed - 0.00005);
  if (short.length === 0) return null;
  const listed = short.map((l) => `${l.itemName ?? 'An item'}: ${fq(l.batch ?? 0)} of ${fq(l.owed)}`).join('; ');
  const one = short.length === 1;
  return `Not everything will be picked. ${listed}. ${one ? 'It' : 'They'} will be owed at hand-over, or you can remove ${one ? 'it' : 'them'} from the order first.`;
}

/**
 * One-click lines as the short-line sentence reads them: an item on more than
 * one line once, its lines added up. complete_picking draws an order's lines
 * ordered by item only, so which of an item's lines a shortfall lands on is
 * not fixed; the item's total is. One line an item: the lines as they are.
 */
function shortPerItem(lines: readonly CompletionProjectionLine[]): ShortPickLine[] {
  const byItem = new Map<string, CompletionProjectionLine[]>();
  for (const l of lines) {
    const key = l.itemId.toLowerCase();
    byItem.set(key, [...(byItem.get(key) ?? []), l]);
  }
  return [...byItem.values()]
    .filter((ls) => ls.every((l) => l.batch !== null))
    .map((ls) => ({
      itemName: ls[0]!.itemName,
      batch: ls.reduce((t, l) => t + (l.batch ?? 0), 0),
      owed: ls.reduce((t, l) => t + l.owed, 0),
    }));
}

/**
 * The confirm before "Mark picking complete" (F2-2 wires it): what will come up
 * short, what would make the pick fail, and what could not be checked. Null
 * when nothing needs saying. A failed readiness read always says so: the
 * confirm is never skipped for want of facts.
 */
export function describeCompletionProjection(
  projection: CompletionProjection | null,
  readinessFailed: boolean,
): string[] | null {
  if (readinessFailed || !projection) return ["Stock couldn't be checked. Picking may come up short."];
  if (projection.capped) return [READINESS_LINES_CAPPED_COPY, 'Picking may come up short.'];
  const out: string[] = [];
  const shortSentence = describeShortPickLines(
    projection.oneClick ? shortPerItem(projection.lines) : projection.shortLines,
  );
  if (shortSentence) out.push(shortSentence);
  for (const f of projection.failingItems) {
    if (f.reason !== 'pick_short_in_warehouse') {
      out.push(`Picking can't finish: ${f.itemName} has less on record than this pick needs.`);
      continue;
    }
    // Staging only for what IS in Staging here; another warehouse only for
    // what is there (0496: a pick never takes it); the rest is on record but
    // in no location (a count settles it), never "in Staging".
    if (f.needPutAway > 0) {
      out.push(
        `Picking can't finish until ${fq(f.needPutAway)} of ${f.itemName} in Staging ${isOne(f.needPutAway) ? 'is' : 'are'} put away.`,
      );
    }
    if (f.inOtherWarehouses > 0) {
      const one = isOne(f.inOtherWarehouses);
      out.push(
        `Picking can't finish: ${fq(f.inOtherWarehouses)} of ${f.itemName} ${one ? 'is' : 'are'} in another warehouse. Transfer ${one ? 'it' : 'them'} here first, or pick fewer.`,
      );
    }
    if (f.unaccounted > 0) {
      const one = isOne(f.unaccounted);
      out.push(
        `Picking can't finish: ${fq(f.unaccounted)} of ${f.itemName} ${one ? 'is' : 'are'} on record, but no location holds ${one ? 'it' : 'them'}. A count will settle it.`,
      );
    }
  }
  if (projection.unknownItemIds.length > 0) {
    const n = projection.unknownItemIds.length;
    out.push(`Stock couldn't be checked for ${n} ${n === 1 ? 'item' : 'items'}. Picking may come up short.`);
  }
  return out.length > 0 ? out : null;
}

/** The completion confirm's title and buttons (web and phone alike). */
export const COMPLETION_CONFIRM_TITLE = 'Before you complete picking';
export const COMPLETION_REVIEW_LABEL = 'Review short lines';
export const COMPLETION_CONFIRM_LABEL = 'Complete picking';

export interface CompletionConfirmCopy {
  title: string;
  /** What will come up short, what would stop the pick, what was not checked. */
  paragraphs: string[];
  /** "Review short lines": closes the confirm and focuses `focusLineId`. */
  reviewLabel: string;
  /** "Complete picking": goes ahead (the server decides, as always). */
  confirmLabel: string;
  /** The first line to look at: the first short line, else the first line of
   *  an item that would stop the pick; null when the check failed. */
  focusLineId: string | null;
  /**
   * "Mark picking complete" for someone who can open the digital pick: where
   * each line will be taken from, and "Change racks". Absent elsewhere (the
   * digital pick's own confirm, the phone).
   */
  racks?: CompletionRacksCopy;
}

/** Where "Mark picking complete" will take the stock from (0495/0496). */
export interface CompletionRacksCopy {
  /** "Where the stock will come from:", or null when no line is listed. */
  heading: string | null;
  /** One an item: "Notebook: 30 from RC-A, 10 from RC-B". */
  lines: string[];
  /** The racks could not be read: the pick screen's own sentence. */
  unavailable: string | null;
  /** "Change racks" (to the digital pick); null when the racks could not be read. */
  changeLabel: string | null;
}

export const COMPLETION_RACKS_HEADING = 'Where the stock will come from:';
export const COMPLETION_CHANGE_RACKS_LABEL = 'Change racks';

/**
 * One line of the list: "Notebook: 60 from RC-A", "Pens: 30 from RC-B, 10
 * from Blue 1 (on RC-C)". A part from places not listed is the pick screen's
 * sentence ("5 will come from places not listed here (...), unless you choose
 * racks."), without "unless you choose racks" when the line has no rack to
 * choose. A split that cannot be known here: "taken in the usual order"
 * (without a quantity when that is not certain either).
 */
export function describeCompletionRackLine(line: CompletionLineRacks): string {
  const name = line.itemName ?? 'An item';
  if (line.quantity === null) {
    return `${name}: taken in the usual order, which can include places not listed here.`;
  }
  if (!line.split) {
    return `${name}: ${fq(line.quantity)}, taken in the usual order, which can include places not listed here.`;
  }
  const listed = line.split.takes.map((t) => `${fq(t.quantity)} from ${t.place}`).join(', ');
  if (!(line.split.unlisted > 0)) return `${name}: ${listed}`;
  const unlisted = line.noneListed
    ? `${fq(line.split.unlisted)} will come from places not listed here (organization-level places, or places you can't see).`
    : pickRacksUnlistedSentence(fq(line.split.unlisted));
  return listed ? `${name}: ${listed}. ${unlisted}` : `${name}: ${unlisted}`;
}

function describeCompletionRacks(
  projection: CompletionProjection | null,
  readinessFailed: boolean,
  racks: readonly PickRackOption[] | 'failed',
): CompletionRacksCopy {
  if (racks === 'failed') {
    return {
      heading: null,
      lines: [],
      unavailable: PICK_RACKS_UNAVAILABLE_COPY,
      changeLabel: null,
    };
  }
  const lines = completionRackTakes(readinessFailed ? null : projection, racks).map(
    describeCompletionRackLine,
  );
  return {
    heading: lines.length > 0 ? COMPLETION_RACKS_HEADING : null,
    lines,
    unavailable: null,
    changeLabel: COMPLETION_CHANGE_RACKS_LABEL,
  };
}

/**
 * The confirm before "Mark picking complete" (the SO-000100 button) and the
 * digital pick's Complete, or null when nothing needs saying. It is shown
 * whenever a line will be picked short, the pick would fail, an item could not
 * be checked, or the check itself failed: the confirm is never skipped for
 * want of facts. UI only (F2 decision D17): complete_picking stays permissive.
 *
 * `racks` (the one-click "Mark picking complete", for someone who can open
 * the digital pick): the order's pick_rack_options rows, or 'failed' when
 * they could not be read. With rows, the confirm also lists where each line
 * will be taken from (completionRackTakes) and offers "Change racks", so it
 * is shown whenever a line takes something; 'failed' adds the pick screen's
 * "couldn't be loaded" sentence. `paragraphs` stays what it was ("Review
 * short lines" belongs to it). Omitted: exactly as before.
 */
export function describeCompletionConfirm(
  projection: CompletionProjection | null,
  readinessFailed: boolean,
  racks?: readonly PickRackOption[] | 'failed' | null,
): CompletionConfirmCopy | null {
  const paragraphs = describeCompletionProjection(projection, readinessFailed);
  const rackCopy = racks ? describeCompletionRacks(projection, readinessFailed, racks) : null;
  const racksSay = rackCopy !== null && (rackCopy.lines.length > 0 || rackCopy.unavailable !== null);
  if (!paragraphs && !racksSay) return null;
  const failing = projection?.failingItems[0]?.itemId ?? null;
  const focusLineId = readinessFailed || !projection
    ? null
    : projection.shortLines[0]?.lineId
      ?? (failing ? projection.lines.find((l) => l.itemId === failing)?.lineId ?? null : null);
  return {
    title: COMPLETION_CONFIRM_TITLE,
    paragraphs: paragraphs ?? [],
    reviewLabel: COMPLETION_REVIEW_LABEL,
    confirmLabel: COMPLETION_CONFIRM_LABEL,
    focusLineId,
    ...(rackCopy ? { racks: rackCopy } : {}),
  };
}

// ── The digital pick's confirm ──────────────────────────────────────────────

/** One line of a digital pick, as its completion confirm reads it. */
export interface PickCompletionLine {
  /** order_request_lines.id */
  id: string;
  itemName: string | null;
  /** lineOwedUnits: requested less handed over. */
  owed: number;
  /** What the picker entered (clamped), which Complete saves first. */
  picking: number;
}

function sameLineSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const theirs = new Set(a.map((x) => x.toLowerCase()));
  return b.every((x) => theirs.has(x.toLowerCase()));
}

/** Prepends what the picker entered short (when the copy could not know it),
 *  and points the review at the first of those lines. */
function withEnteredShortLines(
  copy: CompletionConfirmCopy,
  lines: readonly PickCompletionLine[],
): CompletionConfirmCopy {
  const sentence = describeShortPickLines(
    lines.map((l) => ({ itemName: l.itemName, batch: Math.min(l.picking, l.owed), owed: l.owed })),
  );
  const firstShort = lines.find((l) => Math.min(l.picking, l.owed) < l.owed - 0.00005)?.id ?? null;
  return {
    ...copy,
    paragraphs: sentence ? [sentence, ...copy.paragraphs] : copy.paragraphs,
    focusLineId: copy.focusLineId ?? firstShort,
  };
}

/**
 * The confirm before a DIGITAL pick is completed (F2-2), web and phone alike,
 * or null when nothing needs saying.
 *
 * The digital pick saves what the picker entered before it completes, so
 * complete_picking takes min(entered, owed) per line. With readiness read for
 * these lines, the order's assessment is taken with each line's `picked` set
 * to what was entered, and projectCompletePicking says which lines come up
 * short and whether the draw would fail (units in Staging are never picked);
 * describeCompletionConfirm words it. Without it (not read, failed, or read
 * for another set of lines), what was entered is still known: its short
 * lines are named, followed by "Stock couldn't be checked. Picking may come up
 * short." Never skipped for want of facts. An order past the line cap says so,
 * with what was entered.
 */
export function digitalPickCompletionConfirm(
  lines: readonly PickCompletionLine[],
  readiness: OrderReadinessResult | null | undefined,
): CompletionConfirmCopy | null {
  const assessment =
    readiness?.state === 'ok' && readiness.assessment.phase === 'to_pick' ? readiness.assessment : null;

  if (assessment && assessment.linesCapped) {
    const copy = describeCompletionConfirm(projectCompletePicking(assessment), false);
    return copy ? withEnteredShortLines(copy, lines) : null;
  }

  if (
    assessment &&
    sameLineSet(
      assessment.lines.map((l) => l.lineId),
      lines.map((l) => l.id),
    )
  ) {
    const entered = new Map(lines.map((l) => [l.id.toLowerCase(), l.picking]));
    const projection = projectCompletePicking({
      ...assessment,
      lines: assessment.lines.map((l) => ({ ...l, picked: entered.get(l.lineId.toLowerCase()) ?? 0 })),
    });
    return describeCompletionConfirm(projection, false);
  }

  const failed = describeCompletionConfirm(null, true);
  return failed ? withEnteredShortLines(failed, lines) : null;
}
