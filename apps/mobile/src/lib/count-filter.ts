import {
  COUNT_FILTER_PREVIEW_MAX_OFFSET,
  COUNT_FILTER_THRESHOLD_COPY,
  COUNT_FILTER_THRESHOLD_DEFAULT,
  countFilterLabel,
  countFilterMatchSentence,
  countFilterZeroPreview,
  formatCycleCountNumber,
  parseCountFilterThreshold,
  type CountFilterCriteria,
  type CountFilterTypes,
} from '@stockpilot/core';

import { REQUEST_TIMED_OUT_COPY } from './connection-copy';
import { countStartFailureMessage } from './count-select-offers';

/**
 * New count's FILTER mode on the phone (F14-6): one warehouse, a type choice
 * and "fewer than N on hand", previewed, then started as one count by the
 * server (POST /api/v1/cycle-counts with scope 'filter'). Pure: no React, no
 * native modules, so every state and sentence is tested here; the screen
 * (app/cycle-count/new.tsx) and the form (components/count-filter-form.tsx)
 * only draw what this decides.
 *
 * THE RULES IT KEEPS:
 *
 *   - No request is sent while there is nothing true to ask: no warehouse,
 *     a quantity that is not a whole number from 1 to 1,000,000, or no
 *     connection. Each says its own sentence.
 *   - An answer is shown only for the filters it was asked for (its key), so
 *     a slow answer for the old filters never stands under new ones.
 *   - Loading, a step-up owed, a failed read, nothing to count and results
 *     are different states with different words. A failed read offers Try
 *     again on a tap; nothing retries on its own (a busy server's Retry-After
 *     is never looped on).
 *   - Start count is on only with results for the current filters.
 *   - One retry key per start: the same key is sent again on a retry, so a
 *     double tap or a lost answer never makes two counts; a new key is made
 *     when anything the start sends changes (workspace, warehouse, types,
 *     threshold, notes), and after a success.
 *   - Totals said after the start are the server's answer to this manager's
 *     own start; the count screen works out its own from the lines it reads.
 */

export type CountStartMode = 'selection' | 'filter';

export const COUNT_MODE_SELECTION_LABEL = 'Selected items';
export const COUNT_MODE_FILTER_LABEL = 'Filter inventory';

// ── The form's words ───────────────────────────────────────────────────────

export const COUNT_FILTER_INTRO_COPY =
  'Count every record in one warehouse that matches the filters below. Starting the count records each record’s quantity on hand at that moment.';
export const COUNT_FILTER_WAREHOUSE_LABEL = 'Warehouse';
export const COUNT_FILTER_WAREHOUSE_HELP = 'The count covers records in this warehouse only.';
export const COUNT_FILTER_WAREHOUSES_LOADING_COPY = 'Loading warehouses…';
export const COUNT_FILTER_WAREHOUSES_FAILED_COPY = 'Could not load warehouses.';
export const COUNT_FILTER_NO_WAREHOUSES_COPY = 'This workspace has no warehouses.';
export const COUNT_FILTER_TYPES_LABEL = 'What do you want to count?';
export const COUNT_FILTER_ITEMS_ONLY_HELP = 'Counts items in this warehouse.';
export const COUNT_FILTER_QUANTITY_LABEL = 'Quantity on hand';
export const COUNT_FILTER_ANY_QUANTITY_LABEL = 'Any quantity';
export const COUNT_FILTER_LESS_THAN_LABEL = 'Less than';
export const COUNT_FILTER_UNITS_LABEL = 'units';
export const COUNT_FILTER_QUANTITY_HELP =
  'Each record is checked on its own. A record at exactly this number is left out. Archived items are left out, including items archived automatically after they ran out. Items still waiting for their first delivery are left out too; a whole-warehouse count includes them.';
export const COUNT_FILTER_NOTES_PLACEHOLDER = 'e.g. Low-stock check · Warehouse A books';

// ── The preview's words ────────────────────────────────────────────────────

export const COUNT_FILTER_CHOOSE_WAREHOUSE_COPY = 'Choose a warehouse to see what will be counted.';
export const COUNT_FILTER_FIX_QUANTITY_COPY = 'Fix the quantity above to see what will be counted.';
export const COUNT_FILTER_NEEDS_CONNECTION_COPY = 'Starting a count needs a connection.';
export const COUNT_FILTER_LOADING_COPY = 'Finding matching records…';
export const COUNT_FILTER_PREVIEW_FAILED_COPY =
  'Could not load the preview. Check your connection and try again.';
/** A 401: the session ended, or it owes its authenticator code (the Bearer path answers that 401
 *  before any route runs, and the phone raises its own code screen). Not the connection. */
export const COUNT_FILTER_SESSION_COPY =
  'This session needs you to sign in again or enter your authenticator code. Then try again.';
export const COUNT_FILTER_ZERO_TITLE = 'Nothing to count';
export const COUNT_FILTER_FOOTNOTE =
  'Quantities can change before you start. The count uses the quantities at the moment you select Start count.';
export const COUNT_FILTER_SHOW_MORE_LABEL = 'Show more';
/** The phone has no in-place step-up: a session reaches it only at sign-in. */
export const COUNT_FILTER_PHONE_AAL2_COPY =
  'Your account uses an authenticator app, and this session did not sign in with it. Sign out and sign back in with your code to see what will be counted.';
export const COUNT_FILTER_PHONE_MFA_COPY =
  'Your organization requires two-step verification to start a count. Set it up on the web, then sign in again.';

// ── The start's words ──────────────────────────────────────────────────────

/** No answer came back from a start: it may or may not have made the count. */
export const COUNT_FILTER_UNCONFIRMED_COPY =
  'We could not confirm the count started. Select Start count again: it will not make a second count.';

const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });

function records(n: number): string {
  return `${fmt.format(n)} ${n === 1 ? 'record' : 'records'}`;
}

// ── The draft ──────────────────────────────────────────────────────────────

export interface CountFilterDraft {
  warehouseId: string | null;
  types: CountFilterTypes;
  quantity: 'any' | 'below';
  /** The threshold as typed (checked before anything is asked). */
  belowText: string;
}

/** Items and books, Less than 10 (the brief's editable example). */
export function initialCountFilterDraft(warehouseId: string | null): CountFilterDraft {
  return {
    warehouseId,
    types: 'both',
    quantity: 'below',
    belowText: String(COUNT_FILTER_THRESHOLD_DEFAULT),
  };
}

/**
 * The warehouse chosen when the form opens: the drawer's active one when it
 * is in the list, the only one when there is one, else none (the person
 * chooses). Never a warehouse the list does not hold.
 */
export function preselectCountWarehouse(
  activeWarehouseId: string | null,
  warehouses: readonly { id: string }[],
): string | null {
  if (activeWarehouseId && warehouses.some((w) => w.id === activeWarehouseId)) return activeWarehouseId;
  return warehouses.length === 1 ? warehouses[0]!.id : null;
}

/** The threshold sentence under the field, or null when it is fine (or not used). */
export function countFilterThresholdAlert(draft: CountFilterDraft): string | null {
  if (draft.quantity !== 'below') return null;
  return parseCountFilterThreshold(draft.belowText) === null ? COUNT_FILTER_THRESHOLD_COPY : null;
}

// ── What the preview asks ──────────────────────────────────────────────────

export interface CountFilterInput {
  warehouseId: string;
  types: CountFilterTypes;
  below: number | null;
}

export type CountFilterPlan =
  | { kind: 'no-warehouse' }
  | { kind: 'invalid' }
  | { kind: 'offline' }
  | { kind: 'request'; key: string; filter: CountFilterInput };

export function countFilterPlan(
  draft: CountFilterDraft,
  ctx: { booksOffered: boolean; offline: boolean },
): CountFilterPlan {
  if (!draft.warehouseId) return { kind: 'no-warehouse' };
  let below: number | null = null;
  if (draft.quantity === 'below') {
    below = parseCountFilterThreshold(draft.belowText);
    if (below === null) return { kind: 'invalid' };
  }
  if (ctx.offline) return { kind: 'offline' };
  const types: CountFilterTypes = ctx.booksOffered ? draft.types : 'items';
  return {
    kind: 'request',
    key: `${draft.warehouseId}|${types}|${below ?? 'any'}`,
    filter: { warehouseId: draft.warehouseId, types, below },
  };
}

/** GET /api/v1/cycle-counts/filter-preview for one page (no offset on page 1). */
export function countFilterPreviewPath(filter: CountFilterInput, offset: number): string {
  let q = `warehouseId=${encodeURIComponent(filter.warehouseId)}&types=${encodeURIComponent(filter.types)}`;
  if (filter.below !== null) q += `&below=${filter.below}`;
  if (offset > 0) q += `&offset=${offset}`;
  return `/api/v1/cycle-counts/filter-preview?${q}`;
}

// ── What the preview answered ──────────────────────────────────────────────

export interface CountFilterPreviewRow {
  id: string;
  name: string;
  sku: string | null;
  itemType: string;
  quantityOnHand: number;
  location: string | null;
}

/** The route's 200 body. */
export interface CountFilterPreviewAnswer {
  organizationId: string;
  total: number;
  books: number;
  items: number;
  offset: number;
  pageSize: number;
  maxOffset: number;
  rows: CountFilterPreviewRow[];
}

export interface CountFilterPreviewError {
  kind: 'step-up' | 'failed';
  text: string;
}

/** What the screen holds for one key. */
export type CountFilterPreviewStored =
  | { key: string; kind: 'loading' }
  | {
      key: string;
      kind: 'ready';
      answer: { total: number; books: number; items: number; maxOffset: number };
      rows: CountFilterPreviewRow[];
      loadingMore: boolean;
      /** Why the last Show more failed (the rows already shown stay). */
      moreError: string | null;
    }
  | { key: string; kind: 'failed'; error: CountFilterPreviewError };

export type CountFilterPreviewView =
  | { kind: 'notice'; text: string }
  | { kind: 'loading'; text: string }
  | { kind: 'step-up'; text: string }
  | { kind: 'failed'; text: string }
  | { kind: 'zero'; title: string; text: string }
  | {
      kind: 'results';
      key: string;
      headline: string;
      total: number;
      rows: CountFilterPreviewRow[];
      /** 'more': Show more; 'stop': the furthest page was reached; 'none': every row is shown. */
      more: 'more' | 'stop' | 'none';
      stopText: string;
      footnote: string;
      loadingMore: boolean;
      moreError: string | null;
    };

export function countFilterPreviewView(
  plan: CountFilterPlan,
  stored: CountFilterPreviewStored | null,
  ctx: { warehouseName: string; booksOffered: boolean },
): CountFilterPreviewView {
  if (plan.kind === 'no-warehouse') return { kind: 'notice', text: COUNT_FILTER_CHOOSE_WAREHOUSE_COPY };
  if (plan.kind === 'invalid') return { kind: 'notice', text: COUNT_FILTER_FIX_QUANTITY_COPY };
  if (plan.kind === 'offline') return { kind: 'notice', text: COUNT_FILTER_NEEDS_CONNECTION_COPY };
  if (!stored || stored.key !== plan.key || stored.kind === 'loading') {
    return { kind: 'loading', text: COUNT_FILTER_LOADING_COPY };
  }
  if (stored.kind === 'failed') return { kind: stored.error.kind, text: stored.error.text };
  const { total, books, items, maxOffset } = stored.answer;
  if (total <= 0) {
    return {
      kind: 'zero',
      title: COUNT_FILTER_ZERO_TITLE,
      text: countFilterZeroPreview(ctx.warehouseName, plan.filter.types, plan.filter.below),
    };
  }
  const shown = stored.rows.length;
  const more = shown >= total ? 'none' : shown > maxOffset ? 'stop' : 'more';
  return {
    kind: 'results',
    key: plan.key,
    headline: countFilterMatchSentence(total, books, items, ctx.booksOffered),
    total,
    rows: stored.rows,
    more,
    stopText: `The preview stops here. All ${records(total)} will still be counted.`,
    footnote: COUNT_FILTER_FOOTNOTE,
    loadingMore: stored.loadingMore,
    moreError: stored.moreError,
  };
}

/** The offset of the next page Show more asks for (never past the furthest). */
export function countFilterNextOffset(rowsShown: number): number {
  return Math.min(rowsShown, COUNT_FILTER_PREVIEW_MAX_OFFSET);
}

/** "On hand 4", "On hand 9.5", "On hand 12,000". */
export function countFilterOnHandText(quantity: number): string {
  return `On hand ${fmt.format(quantity)}`;
}

/** Append a page, never repeating a row (stock moving between pages can shift them). */
export function appendCountFilterRows(
  prev: readonly CountFilterPreviewRow[],
  next: readonly CountFilterPreviewRow[],
): CountFilterPreviewRow[] {
  const seen = new Set(prev.map((r) => r.id));
  return [...prev, ...next.filter((r) => !seen.has(r.id))];
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null;
}

function statusOf(e: unknown): number | null {
  return isObj(e) && typeof e.status === 'number' ? e.status : null;
}

function reasonOf(e: unknown): string | null {
  const details = isObj(e) ? e.details : undefined;
  return isObj(details) && typeof details.reason === 'string' ? details.reason : null;
}

/** A message written for people (a sentence), never a lone code. */
function sentenceOf(e: unknown): string | null {
  return e instanceof Error && /\s/.test(e.message.trim()) ? e.message.trim() : null;
}

/**
 * Why a preview failed. Keyed on the status and the route's details.reason;
 * the server's own sentence for a refusal, its busy answer (503) and its rate
 * limit (429); the one plain sentence for anything else.
 */
export function describeCountFilterPreviewError(e: unknown): CountFilterPreviewError {
  const status = statusOf(e);
  const reason = reasonOf(e);
  if (status === 403 && reason === 'aal2_required') return { kind: 'step-up', text: COUNT_FILTER_PHONE_AAL2_COPY };
  if (status === 403 && reason === 'mfa_required') return { kind: 'step-up', text: COUNT_FILTER_PHONE_MFA_COPY };
  if (status === 401) return { kind: 'failed', text: COUNT_FILTER_SESSION_COPY };
  if (status === 400 || status === 403 || status === 409 || status === 429 || status === 503) {
    const said = sentenceOf(e);
    if (said) return { kind: 'failed', text: said };
  }
  if (status === null && e instanceof Error && e.message === REQUEST_TIMED_OUT_COPY) {
    return { kind: 'failed', text: REQUEST_TIMED_OUT_COPY };
  }
  return { kind: 'failed', text: COUNT_FILTER_PREVIEW_FAILED_COPY };
}

// ── Start count ────────────────────────────────────────────────────────────

/** Start count is on only with results for the current filters. */
export function countFilterCanStart(
  view: CountFilterPreviewView,
  ctx: { busy: boolean; managerOnly: boolean },
): boolean {
  return view.kind === 'results' && !ctx.busy && !ctx.managerOnly;
}

/** "18 records to count", beside Start count; null without results. */
export function countFilterFooterText(view: CountFilterPreviewView): string | null {
  return view.kind === 'results' ? `${records(view.total)} to count` : null;
}

/** Everything a start sends that its retry key stands for. */
export function countFilterStartSignature(
  orgId: string,
  filter: CountFilterInput,
  notes: string,
): string {
  return JSON.stringify([orgId, filter.warehouseId, filter.types, filter.below, notes.trim()]);
}

export interface CountFilterStartKey {
  sig: string;
  key: string;
}

/** The same key for the same start; a new one when anything sent changed. */
export function countFilterStartKey(
  prev: CountFilterStartKey | null,
  sig: string,
  mint: () => string,
): CountFilterStartKey {
  return prev && prev.sig === sig ? prev : { sig, key: mint() };
}

/** POST /api/v1/cycle-counts's body for a filtered count. */
export function countFilterStartBody(o: {
  filter: CountFilterInput;
  notes: string;
  assignedTo: string | null;
  idempotencyKey: string;
}) {
  return {
    scope: 'filter' as const,
    filter: { warehouseId: o.filter.warehouseId, types: o.filter.types, below: o.filter.below },
    notes: o.notes.trim() || null,
    assignedTo: o.assignedTo,
    idempotencyKey: o.idempotencyKey,
  };
}

/** The route's 201 body for a filtered start. */
export interface FilterStartResult {
  id: string;
  countNumber?: number | null;
  lineCount: number;
  skipped: number;
  assignedTo: string | null;
  assignError?: string;
  criteria?: CountFilterCriteria | null;
  books?: number;
  items?: number;
  replay?: boolean;
}

/**
 * What a failed start says. No answer at all (a dropped connection, a
 * timeout) may have made the count: it says so, and that the same Start
 * count makes no second one (the key is kept). A 409 is the server's own
 * sentence (still starting; a key used with other filters). A 400 (nothing
 * matched at start, a threshold refused) reloads the preview.
 */
export function countFilterStartFailure(e: unknown): { message: string; reloadPreview: boolean } {
  const status = statusOf(e);
  if (status === null) return { message: COUNT_FILTER_UNCONFIRMED_COPY, reloadPreview: false };
  return { message: countStartFailureMessage(e), reloadPreview: status === 400 };
}

export interface FilterStartNotice {
  countId: string;
  title: string;
  message: string;
  /** The starter's own line total (the server's answer to this start). */
  lineCount: number;
  reference: string | null;
}

function sentence(s: string): string {
  const t = s.trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
}

/**
 * The alert after a filtered start: "Count CC-000123 started" / "18 records
 * saved · Warehouse A · Books only · Under 10 units at start. Assigned to Sam
 * Taylor." The warehouse is named by the filter's own id (the current name
 * when the phone knows it), never by anything else.
 */
export function filterStartNotice(
  res: FilterStartResult,
  ctx: {
    asked: string | null;
    askedName: string | null;
    meId: string | null;
    previewTotal: number | null;
    warehouseNameById?: (id: string) => string | null | undefined;
  },
): FilterStartNotice {
  const reference = formatCycleCountNumber(res.countNumber ?? null);
  const parts: string[] = [];
  const saved = `${records(res.lineCount)} saved`;
  parts.push(res.criteria ? `${saved} · ${countFilterLabel(res.criteria, ctx.warehouseNameById)}.` : `${saved}.`);
  if (!res.replay && ctx.previewTotal !== null && ctx.previewTotal !== res.lineCount) {
    parts.push(
      `The preview showed ${fmt.format(ctx.previewTotal)}. Stock changed before the count started, so ${records(res.lineCount)} ${res.lineCount === 1 ? 'was' : 'were'} saved.`,
    );
  }
  const askedWho = ctx.asked !== null && ctx.asked === ctx.meId ? 'you' : (ctx.askedName ?? 'the counter you chose');
  if (res.assignError && !res.assignedTo) {
    parts.push(
      `It could not be assigned to ${askedWho}. ${sentence(res.assignError)} Nobody was notified. Assign it from the count.`,
    );
  } else if (!res.assignedTo) {
    parts.push('Unassigned.');
  } else if (res.assignedTo === ctx.meId) {
    parts.push('Assigned to you.');
  } else if (res.assignedTo === ctx.asked && ctx.askedName) {
    parts.push(`Assigned to ${ctx.askedName}.`);
  } else {
    parts.push('Assigned to another team member.');
  }
  return {
    countId: res.id,
    title: reference ? `Count ${reference} started` : 'Count started',
    message: parts.join(' '),
    lineCount: res.lineCount,
    reference,
  };
}

// ── The hand-off to the count screen ───────────────────────────────────────

/**
 * New count moves to the count it started (router.replace) and the count
 * screen says what was started, with Print count sheet beside OK: the alert
 * is the count screen's, so printing shows its progress there. Held in
 * memory for one count, taken once.
 */
let pendingNotice: FilterStartNotice | null = null;

export function rememberFilterStartNotice(notice: FilterStartNotice): void {
  pendingNotice = notice;
}

export function takeFilterStartNotice(countId: string): FilterStartNotice | null {
  if (!pendingNotice || pendingNotice.countId !== countId) return null;
  const n = pendingNotice;
  pendingNotice = null;
  return n;
}
