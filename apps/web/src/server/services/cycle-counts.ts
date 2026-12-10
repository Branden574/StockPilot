import 'server-only';

import {
  can,
  COUNT_FILTER_PREVIEW_PAGE_SIZE,
  COUNT_FILTER_STILL_STARTING_COPY,
  COUNT_FILTER_THRESHOLD_COPY,
  COUNT_START_MANAGER_ONLY_COPY,
  countFilterNothingMatchedAtStart,
  parseCountFilterCriteria,
  type CountFilterCriteria,
  type CountFilterTypes,
  CYCLE_COUNT_CANCEL_MANAGER_ONLY_COPY,
  CYCLE_COUNT_PAGE_SIZE,
  CYCLE_COUNT_POST_MANAGER_ONLY_COPY,
  cycleCountCloseGate,
  formatOrgDateTime,
  isManagerOrAbove,
  parseCycleCountSearch,
  parsePageParam,
  resolveOrgTimezone,
  startOfOrgDay,
  toListPage,
  type ListPage,
} from '@stockpilot/core';

import { countScopeWarehouseIds, mayReadCount } from '@/lib/auth/count-read-scope';
import {
  assertWarehouseAccess,
  ForbiddenError,
  getWarehouseAccess,
  VIEW_ONLY_WRITE_REFUSED,
} from '@/lib/auth/warehouse';
import { getCachedOrgTimezone } from '@/lib/dashboard/cached-org';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';

import { audit } from './audit';
import { dispatchEvent } from './integration-events';
import { readCountScope } from './lib/count-read-scope';
import { assigneeRefusalError, type AssigneeRefusalReason } from './lib/count-assignee-refusal';
import { assertAcceptedMember, assertCountStartFloors, gateCountItems } from './lib/count-start-preflight';
import { scheduleExceptionSync } from './lib/exception-sync-schedule';
import { fetchAllRowsByIds } from './lib/fetch-by-ids';
import { readInActiveOrg } from './lib/in-active-org';
import { invalidateInventoryListAfterWrite } from './lib/inventory-list-cache';
import { fetchAllRows } from './lib/paginate';
import {
  assertModuleEnabled,
  assertPermission,
  mfaGateError,
  moduleTurnedOffMessage,
  ServiceError,
  withContext,
  type ServiceContext,
} from './context';
import { dbGuardRefusal } from './lib/db-guard-refusal';

export type CycleCountStatus = 'in_progress' | 'completed' | 'canceled';

export interface CycleCountRow {
  id: string;
  /** Permanent per-org reference number (0358), shown as CC-000042 via
   *  formatCycleCountNumber. Null only against a database that has not run
   *  0358 yet; render cycleCountReferenceLabel, never a made-up number. */
  count_number: number | null;
  organization_id: string;
  warehouse_id: string | null;
  status: CycleCountStatus;
  notes: string | null;
  started_by: string | null;
  started_at: string;
  completed_by: string | null;
  completed_at: string | null;
  canceled_by: string | null;
  canceled_at: string | null;
  /** Manager-set assignee responsible for the count. Null = unassigned. */
  assigned_to: string | null;
  /** 'warehouse' (every active item in scope) or 'selection' (hand-picked;
   *  a group count is stored as a selection). Migration 0141. */
  scope?: 'warehouse' | 'selection' | null;
  /** The filter a filtered count was started from (0536), as stored. Absent
   *  on a database before 0536; null on every other count. Read `criteria`. */
  filter_criteria?: unknown;
  /** filter_criteria read by core (parseCountFilterCriteria): null for every
   *  count that was not started from a filter. Set by get()/getDetailPage(). */
  criteria?: CountFilterCriteria | null;
}

/** What a filtered count's start asks for (F14). */
export interface CycleCountFilterInput {
  warehouseId: string;
  types: CountFilterTypes;
  /** Fewer than this many on hand; null for any quantity. */
  below: number | null;
}

/** One preview row (cycle_count_filter_preview, 0536). */
export interface CycleCountFilterPreviewRow {
  id: string;
  name: string;
  sku: string | null;
  itemType: string;
  quantityOnHand: number;
  location: string | null;
}

/** One page of a filter's preview. The caller is a manager, so the totals
 *  are the totals of the whole matching set. */
export interface CycleCountFilterPreview {
  total: number;
  books: number;
  items: number;
  offset: number;
  pageSize: number;
  maxOffset: number;
  rows: CycleCountFilterPreviewRow[];
}

/** What every start answers. The filtered start adds the optional fields. */
export interface CycleCountStartResult {
  id: string;
  lineCount: number;
  skipped: number;
  /** Who the count actually ended up assigned to. Null = unassigned. */
  assignedTo: string | null;
  countNumber?: number | null;
  criteria?: CountFilterCriteria | null;
  books?: number;
  items?: number;
  /** True when this answer is the earlier start of the same retry key. */
  replay?: boolean;
  /** Why the assignment failed after the count was made (the count is kept).
   *  Set only when a read after the failure found nobody holding the count. */
  assignError?: string;
  /** The assignment failed and who holds the count could not be read either:
   *  the answer claims neither that someone was assigned nor that nobody was. */
  assignUnconfirmed?: boolean;
}

export const COUNT_FILTER_BOOKS_OFF_COPY =
  'Books are turned off for your organization, so only items can be counted.';
export const COUNT_FILTER_WAREHOUSE_REFUSED_COPY = 'You cannot count that warehouse.';
/** A preview that ran into a lock or the statement timeout: nothing was
 *  started, so it must not say a count is starting (that is the start's). */
export const COUNT_FILTER_PREVIEW_BUSY_COPY =
  'The preview took too long to load. Wait a moment, then try again.';
/** details.reason of the preview's retryable busy error (the route answers it as 503). */
export const COUNT_FILTER_PREVIEW_BUSY_REASON = 'preview_busy';
export const COUNT_FILTER_KEY_CONFLICT_COPY =
  'This start was already used with different filters. Reload the page and start again.';

export interface CycleCountLineRow {
  id: string;
  cycle_count_id: string;
  item_id: string;
  /** Snapshot of the item's warehouse at start() time. Set by migration 0081. */
  warehouse_id: string | null;
  expected_quantity: number;
  counted_quantity: number | null;
  reason: string | null;
  notes: string | null;
  counted_by: string | null;
  counted_at: string | null;
  /** When the counter counted, for a count queued offline and synced later
   *  (0369): the line was measured against the book at this moment. Null for
   *  an online record. Filled on the detail page only (review, D7). */
  captured_at?: string | null;
}

export interface CycleCountLineWithItem extends CycleCountLineRow {
  item: {
    id: string;
    name: string;
    sku: string;
    unit_of_measure: string;
    barcode: string | null;
    /**
     * Sports variant identity (0298). `cycle_count_lines` already FKs
     * `item_id` and A VARIANT IS AN ITEM, so counting by variant needed no
     * schema change — the lines just have to SAY what they are. Without these
     * a size run reads as six near-identical rows differing only by a hex SKU,
     * which is how a counter puts the 10s in the 10.5 column.
     *
     * All three are null for every item in every non-sports org, and every
     * surface renders exactly as it did before when they are.
     */
    group_id: string | null;
    variant_size: string | null;
    /** A uniform NUMBER, never a serial and never labelled as one. */
    jersey_number: string | null;
  } | null;
}

/** The item columns every line read selects. One list, so the paginated page
 *  and the print/export path can never disagree about what a line knows. */
const LINE_ITEM_COLUMNS =
  'id, name, sku, unit_of_measure, barcode, group_id, variant_size, jersey_number';

/** Whole-count roll-up the server-paginated detail page can no longer derive
 *  from a single page of lines (computed set-based by cycle_count_summary). */
export interface CycleCountSummary {
  /** Total lines in the count (every line, regardless of page / filter). */
  total: number;
  /** Lines with a recorded counted_quantity. */
  counted: number;
  /** Counted lines whose count differs from the expected snapshot. */
  varianceCount: number;
  /** Σ (counted_quantity − expected_quantity) over counted lines. */
  netDelta: number;
}

/** One line the Post confirm lists: a counted line whose count differs from
 *  the system quantity, and where its adjustment lands. */
export interface CycleCountPostPreviewLine {
  lineId: string;
  name: string;
  sku: string;
  /** Counted minus expected: what posting moves this line's stock by. */
  delta: number;
  /** The live rack the line was counted at; Staging when the database falls
   *  back to it (no single rack was found when counting, or the rack was
   *  archived since); null when the place could not be read. */
  lands: { type: 'rack'; name: string } | { type: 'staging' } | null;
}

export interface CycleCountPostPreview {
  /** Every line with a difference, however many are listed. */
  total: number;
  lines: CycleCountPostPreviewLine[];
}

/** How many lines the Post confirm lists; the rest are counted, not listed. */
export const POST_PREVIEW_LIMIT = 100;

export interface CycleCountDetailPage {
  header: CycleCountRow;
  /** ONE server-paginated page of lines, ordered like the on-screen list. */
  lines: CycleCountLineWithItem[];
  summary: CycleCountSummary;
  /** 1-based page actually returned — the EFFECTIVE page, which can be
   *  LOWER than the requested one: a past-end request (stale ?page= after
   *  counting shrank an `uncounted` filter, deep link, etc.) is clamped to
   *  the real last page so the counter always lands on rows. The UI must
   *  render THIS page number, not the URL param. */
  page: number;
  pageSize: number;
  /** Filtered total (matches search + filter) — drives the page controls. */
  total: number;
  search: string;
  filter: CycleCountLineFilter;
}

export type CycleCountLineFilter = 'all' | 'uncounted' | 'variance';

/** One count SESSION on the history list (web table, /api/v1 list, phone). */
export interface CycleCountListItem {
  id: string;
  /** Null only before 0358 has run: show the unavailable label, never a guess. */
  countNumber: number | null;
  warehouseId: string | null;
  /** Null when the header has no warehouse, or the viewer cannot read it. */
  warehouseName: string | null;
  scope: 'warehouse' | 'selection';
  status: CycleCountStatus;
  notes: string | null;
  startedBy: string | null;
  /** Who started it (the phone shows this when nobody is assigned). */
  startedByName: string | null;
  startedAt: string;
  completedAt: string | null;
  canceledAt: string | null;
  assignedTo: string | null;
  assigneeName: string | null;
  /** Lines in the count and lines counted so far, aggregated server-side for
   *  this page's counts only. */
  lineTotal: number;
  lineCounted: number;
}

/** What the history list can be narrowed by. Every field is optional. */
export interface CycleCountListQuery {
  /** Raw search text. "CC-000042" / "cc-42" / "000042" / "42" look up that
   *  exact number; anything else matches notes and warehouse names literally. */
  q?: string | null;
  /** Requested 1-based page. The result carries the EFFECTIVE page. */
  page?: number | string | null;
  status?: CycleCountStatus | null;
  warehouseId?: string | null;
  /** Only counts assigned to this member. */
  assignedTo?: string | null;
  /** Only counts nobody is assigned to. */
  unassigned?: boolean;
}

/** Visibility-scoped totals the phone's summary tiles show. They ignore the
 *  search and filters (they describe the whole list), never the scope. */
export interface CycleCountListSummary {
  inProgress: number;
  /** Counts started since midnight in the workspace's timezone. */
  startedToday: number;
  /** That timezone (IANA name): the day "today" means, and the zone the phone
   *  prints exact start times in. */
  timezone: string;
}

export type CycleCountListResult = ListPage<CycleCountListItem> & {
  /** Present when asked for. Null when the totals could not be read. */
  summary?: CycleCountListSummary | null;
};

/** A row of the cycle_counts_page RPC (migration 0358). */
interface CycleCountPageRpcRow {
  id: string;
  count_number: number | string | null;
  warehouse_id: string | null;
  warehouse_name: string | null;
  scope: string | null;
  status: CycleCountStatus;
  notes: string | null;
  started_by: string | null;
  started_by_name: string | null;
  started_at: string;
  completed_at: string | null;
  canceled_at: string | null;
  assigned_to: string | null;
  assignee_name: string | null;
  line_total: number | string | null;
  line_counted: number | string | null;
  total_count: number | string | null;
  effective_page: number | string | null;
}

function toListItem(r: CycleCountPageRpcRow): CycleCountListItem {
  const n = r.count_number == null ? null : Number(r.count_number);
  return {
    id: r.id,
    countNumber: n != null && Number.isSafeInteger(n) && n > 0 ? n : null,
    warehouseId: r.warehouse_id ?? null,
    warehouseName: r.warehouse_name ?? null,
    scope: r.scope === 'selection' ? 'selection' : 'warehouse',
    status: r.status,
    notes: r.notes ?? null,
    startedBy: r.started_by ?? null,
    startedByName: r.started_by_name ?? null,
    startedAt: r.started_at,
    completedAt: r.completed_at ?? null,
    canceledAt: r.canceled_at ?? null,
    assignedTo: r.assigned_to ?? null,
    assigneeName: r.assignee_name ?? null,
    lineTotal: Number(r.line_total) || 0,
    lineCounted: Number(r.line_counted) || 0,
  };
}

/** The refusal a post gets when another count already posted a correction for
 *  one of its items after that line was counted (0369). The mobile fallback
 *  table (cycle-count-post-errors.ts) carries the same sentence. */
export const CYCLE_COUNT_LINE_SUPERSEDED_COPY =
  'Another count posted a correction for an item after this count recorded it, so posting would apply that correction twice. Clear and recount that line, then post again.';

/** The same refusal for several lines at once (the post names every
 *  superseded line in one refusal, 0369). */
function supersededManyCopy(n: number): string {
  return `Another count posted corrections for ${n} items after this count recorded them, so posting would apply those corrections twice. Clear and recount those lines, then post again.`;
}

/** The raise names up to 20 SKUs, then "(+n more)"; SKUs are free text, so the
 *  list is cut, never echoed whole. */
const SUPERSEDED_LIST_MAX_CHARS = 600;

/**
 * Maps stable PG raise-exception codes from post_cycle_count (v2 0079,
 * v4 0339) into user-friendly errors. Codes are kept stable across
 * releases; UI strings live in TypeScript so we can tune them without a
 * DB migration.
 *
 * v4 (0339) adds two fail-closed refusals. Both mean "one line's stock
 * moved in a way the count cannot attribute": the humane fix is a
 * clear + recount of that line, never a silent double-count.
 *
 * 0342/0343 add two more: cycle_count_location_out_of_org (42501) and
 * cycle_count_location_out_of_scope (22023), raised when a line's
 * trigger-derived counted_location_id lands outside the org / the count's
 * warehouse scope.
 *
 * 0369 adds cycle_count_line_superseded (P0001, `…: <sku>`): overlapping
 * counts, where another count already posted a correction for the item after
 * this line was counted.
 *
 * The phone posts through /api/v1/cycle-counts/[id]/post, which runs this
 * service, so it shows these sentences; its fallback table
 * (apps/mobile/src/lib/cycle-count-post-errors.ts) mirrors them for a raw
 * code that still arrives. Keep the two in step.
 */
export function mapPostCycleCountError(message: string, detail?: string | null): ServiceError {
  // 0369 (checked FIRST): the raise carries the items' SKUs after the code,
  // and a SKU is free text ("FORBIDDEN-1" would otherwise match `forbidden`
  // below). Another count posted a correction for an item after this count's
  // line was measured; posting it would apply the same correction twice. The
  // post names every superseded line in one refusal, and DETAIL carries how
  // many (`superseded_lines=<n>`; SKUs may contain commas, so the count is
  // never inferred from the list).
  const superseded = /cycle_count_line_superseded(?::\s*([\s\S]+))?/.exec(message);
  if (superseded) {
    const total = Number(/superseded_lines=(\d+)/.exec(detail ?? '')?.[1] ?? '1');
    if (Number.isFinite(total) && total > 1) {
      const items = superseded[1]?.trim().slice(0, SUPERSEDED_LIST_MAX_CHARS);
      return new ServiceError(
        'validation_error',
        items ? `${supersededManyCopy(total)} Items: ${items}.` : supersededManyCopy(total),
        { reason: 'cycle_count_line_superseded', count: total, ...(items ? { items } : {}) },
      );
    }
    // One line: a SKU is short; a runaway string is cut, never echoed whole.
    const sku = superseded[1]?.trim().slice(0, 120);
    return new ServiceError(
      'validation_error',
      sku ? `${CYCLE_COUNT_LINE_SUPERSEDED_COPY} Item: ${sku}.` : CYCLE_COUNT_LINE_SUPERSEDED_COPY,
      { reason: 'cycle_count_line_superseded', ...(sku ? { sku } : {}) },
    );
  }
  if (message.includes('cycle_count_not_found')) {
    return new ServiceError('not_found', 'Cycle count not found.');
  }
  if (message.includes('cycle_count_not_open')) {
    return new ServiceError(
      'conflict',
      'This cycle count is no longer open. Reload to see the latest status.',
    );
  }
  if (message.includes('forbidden')) {
    return new ServiceError(
      'forbidden',
      'You do not have permission to post this cycle count.',
    );
  }
  if (message.includes('item_out_of_scope')) {
    return new ServiceError(
      'validation_error',
      'An item moved to a different warehouse mid-count. Cancel this count and restart it for the new warehouse, or clear the affected lines.',
    );
  }
  if (message.includes('cycle_count_stale_line')) {
    return new ServiceError(
      'validation_error',
      'A line was counted before its stock changed and cannot be posted safely. Clear and recount that line, then post again.',
    );
  }
  if (message.includes('cycle_count_negative_result')) {
    return new ServiceError(
      'validation_error',
      'Posting would take an item below zero because stock moved out after it was counted. Recount that line, then post again.',
    );
  }
  // 0342/0343 counted-location validation. NOTE the substring trap that hid
  // these for a release (pattern #28b): `item_out_of_scope` is NOT a substring
  // of `cycle_count_location_out_of_scope`, and neither location code contains
  // any of the codes above — so both fell through to internal_error and the
  // operator saw a generic "internal error" with no idea which line to fix.
  // Keep these BEFORE the fallthrough; enumerate every raise the RPC can emit.
  if (message.includes('cycle_count_location_out_of_scope')) {
    return new ServiceError(
      'validation_error',
      'A line was counted at a location outside this count\'s warehouse. Clear and recount that line, then post again.',
    );
  }
  if (message.includes('cycle_count_location_out_of_org')) {
    return new ServiceError(
      'validation_error',
      'A line was counted at a location that does not belong to this organization. Clear and recount that line, then post again.',
    );
  }
  return new ServiceError('internal_error', message);
}

/** A selection with nothing countable left: archived, deleted, or (0369, D8)
 *  rental equipment and kit phantoms, which counts never include. */
export const NO_COUNTABLE_PICKS_COPY =
  'None of the selected items can be counted. Archived items, rental equipment and kits are left out of counts. Refresh and try again.';

/**
 * Maps the stable raise from start_cycle_count (migration 0226) back to the
 * exact user-facing errors the old TypeScript start() produced. The RPC
 * raises `cycle_count_no_items` when the scope snapshotted zero active items
 * (the header insert rolls back with it — no orphan); every other failure
 * (RLS-blocked header for a cross-org / non-manager caller, etc.) stays an
 * internal_error, matching the old bulk-insert error path.
 */
function mapStartCycleCountError(
  message: string,
  scope: 'warehouse' | 'selection',
  warehouseId: string | null,
): ServiceError {
  if (message.includes('cycle_count_no_items')) {
    if (scope === 'selection') {
      // A group scope has already been expanded to its variants by here, so it
      // reaches the RPC as a selection and shares this message.
      return new ServiceError('validation_error', NO_COUNTABLE_PICKS_COPY);
    }
    const where = warehouseId ? 'this warehouse' : 'your organization';
    return new ServiceError(
      'validation_error',
      `No active items found in ${where}. Add items first, or pick a different warehouse.`,
    );
  }
  return new ServiceError('internal_error', message);
}

/** A database error as supabase-js hands it over. */
type RpcError = { message?: string | null; code?: string | null; hint?: string | null };

/**
 * Maps a refusal from the filtered count functions (0536: the preview and
 * the start) to the user's sentence. They raise with a stable HINT. For the
 * START only (previewFilter answers these two itself): 55P03 (a
 * concurrent start holding the same retry key past lock_timeout) and 57014
 * (the role's statement_timeout) are not refusals: the whole start rolled
 * back, so the same request with the same key is safe to send again.
 * `noItems` builds the nothing-matched sentence (start only).
 */
function mapFilterCountError(error: RpcError, noItems?: () => string): ServiceError {
  const code = error.code ?? '';
  const hint = (error.hint ?? '').trim();
  const msg = error.message ?? '';
  const is = (h: string) => hint === h || msg === h;
  if (code === '55P03' || code === '57014') {
    return new ServiceError('conflict', COUNT_FILTER_STILL_STARTING_COPY);
  }
  if (noItems && is('cycle_count_no_items')) return new ServiceError('validation_error', noItems());
  if (is('idempotency_conflict')) return new ServiceError('conflict', COUNT_FILTER_KEY_CONFLICT_COPY);
  if (is('filter_threshold_invalid')) return new ServiceError('validation_error', COUNT_FILTER_THRESHOLD_COPY);
  if (is('books_module_off')) return new ServiceError('validation_error', COUNT_FILTER_BOOKS_OFF_COPY);
  if (is('invalid_warehouse')) return new ServiceError('forbidden', COUNT_FILTER_WAREHOUSE_REFUSED_COPY);
  if (is('forbidden') || is('not_authenticated')) {
    return new ServiceError('forbidden', COUNT_START_MANAGER_ONLY_COPY);
  }
  if (is('module_disabled')) {
    return new ServiceError('module_disabled', moduleTurnedOffMessage('cycle_counts'));
  }
  if (is('notes_too_long')) {
    return new ServiceError('validation_error', 'Notes can be at most 2,000 characters.');
  }
  return new ServiceError('internal_error', msg || 'Cycle count could not be started.');
}

/** A header as read, with its filter read by core. */
function withCriteria(header: unknown): CycleCountRow {
  const h = header as CycleCountRow;
  return { ...h, criteria: parseCountFilterCriteria(h.filter_criteria ?? null) };
}

/** One added note: 1 to 1000 characters. */
export const CYCLE_COUNT_NOTE_MAX = 1000;
/** The most a count's notes may hold once notes have been added to it. */
export const CYCLE_COUNT_NOTES_TOTAL_MAX = 8000;

export class CycleCountsService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new CycleCountsService(await withContext());
  }

  /**
   * Cheap count of cycle counts currently in progress, optionally scoped to
   * a single warehouse. Used by the dashboard "needs attention" hero so the
   * caller doesn't have to inline a head-count query. No role gate — every
   * member who can see the dashboard can see how many counts are open.
   */
  async inProgressCount(options: { warehouseId?: string | null } = {}): Promise<number> {
    let q = this.ctx.supabase
      .from('cycle_counts')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', this.ctx.organizationId)
      .eq('status', 'in_progress');
    if (options.warehouseId) q = q.eq('warehouse_id', options.warehouseId);
    const { count, error } = await q;
    if (error) throw new ServiceError('internal_error', error.message);
    return count ?? 0;
  }

  /**
   * ONE page of the cycle-count history (CYCLE_COUNT_PAGE_SIZE sessions),
   * searched and filtered in the database before paging, newest first
   * (started_at DESC, id DESC). The one implementation behind the web list
   * page and GET /api/v1/cycle-counts, so the phone and the browser can never
   * disagree about which counts exist or what "page 2" holds.
   *
   * It replaces list(), which returned the newest 200 and nothing older: a
   * count past that cap could not be found at all, and the phone's own read
   * stopped at 50.
   *
   * READ GATE: cycle_counts:read, or stock:adjust (someone who can count can
   * see the counts), the same pair the web page has always checked. No MFA
   * step-up, exactly like the page and the phone's read before this.
   *
   * VISIBILITY: the one count read rule (lib/auth/count-read-scope.ts), the
   * rule the count page and the phone's sync apply too. A warehouse-restricted
   * member sees counts in the warehouses they can READ, plus any count with no
   * header warehouse that is assigned to them personally; managers+ (and 0280
   * all-warehouse members) see every count in the org.
   *
   *   Why the null arm exists (SP-127): a count's header warehouse is null
   *   both for a true org-wide count AND for a manager's SELECTION whose picks
   *   span two warehouses (start() only labels the header when every pick
   *   shares one warehouse). A bare `warehouse_id = ANY(...)` never matches
   *   NULL (recurring bug pattern #23(b)), so the assignee's own count vanished
   *   from her web list while her notification link and her phone showed it.
   *   The arm stays narrow: null header AND assigned to the caller.
   *
   * The rule is decided HERE (readCountScope), from getWarehouseAccess, and
   * handed to the SECURITY INVOKER RPC as a narrowing list, so it only
   * narrows what the caller's own client returns, never widens it. Since S48
   * the database applies the warehouse rule itself (cycle_counts_select: a
   * staff member's or viewer's readable warehouses, every warehouse for
   * managers and all-warehouse members, a no-warehouse count when assigned to
   * them or touching their warehouses). A member with no readable warehouse
   * sees no counts, and the RPC is not called. An access read that FAILED is
   * an error, not an empty history: "No cycle counts yet" would be a wrong
   * answer from a read that did not happen.
   *
   * With `includeSummary`, the in-progress and started-today totals for the
   * same visibility are fetched alongside, sharing the one access read.
   */
  async listPage(
    query: CycleCountListQuery = {},
    opts: { includeSummary?: boolean; now?: Date } = {},
  ): Promise<CycleCountListResult> {
    assertModuleEnabled(this.ctx, 'cycle_counts');
    if (!can(this.ctx, 'cycle_counts:read') && !can(this.ctx, 'stock:adjust')) {
      throw new ServiceError('forbidden', 'You do not have access to cycle counts.');
    }
    const pageSize = CYCLE_COUNT_PAGE_SIZE;
    const page = parsePageParam(query.page);

    const scope = await readCountScope(this.ctx);
    const scopeIds = countScopeWarehouseIds(scope);
    if (scope.kind === 'none') {
      const empty = toListPage<CycleCountListItem>([], { page: 1, pageSize, total: 0 });
      if (!opts.includeSummary) return empty;
      const timezone = await getCachedOrgTimezone(this.ctx.organizationId);
      return { ...empty, summary: { inProgress: 0, startedToday: 0, timezone } };
    }

    const search = parseCycleCountSearch(query.q);
    const runPage = async (args: {
      page: number;
      pageSize: number;
      filtered: boolean;
      status?: CycleCountStatus | null;
      startedFrom?: string | null;
    }) => {
      const { data, error } = await this.ctx.supabase.rpc('cycle_counts_page', {
        p_organization_id: this.ctx.organizationId,
        p_number: args.filtered && search.kind === 'number' ? search.number : null,
        p_text: args.filtered && search.kind === 'text' ? search.text : null,
        p_status: args.status ?? null,
        p_warehouse_id: args.filtered ? (query.warehouseId ?? null) : null,
        p_assigned_to: args.filtered ? (query.assignedTo ?? null) : null,
        p_unassigned: args.filtered && query.unassigned === true,
        p_started_from: args.startedFrom ?? null,
        p_scope_warehouse_ids: scopeIds,
        p_page: args.page,
        p_page_size: args.pageSize,
      });
      if (error) {
        // Reported here with the page arguments' context for the web count
        // page, which does not report it; the /api/v1 list route reports the
        // ServiceError again under its own tag. The database text stays server-side (ServiceError keeps it as
        // internalDetail; the public message of an internal_error is generic).
        void reportError(new Error(`cycle_counts_page failed: ${error.message}`), {
          tag: 'cycle_counts.list_page',
          extra: { code: (error as { code?: string }).code ?? null },
        });
        throw new ServiceError('internal_error', `cycle_counts_page failed: ${error.message}`);
      }
      const rows = (data ?? []) as CycleCountPageRpcRow[];
      const first = rows[0];
      return {
        rows,
        total: first ? Number(first.total_count) || 0 : 0,
        page: first ? Number(first.effective_page) || 1 : 1,
      };
    };

    const listP = runPage({ page, pageSize, filtered: true, status: query.status ?? null });
    let summaryP: Promise<CycleCountListSummary | null> | null = null;
    if (opts.includeSummary) {
      summaryP = (async () => {
        const tz = await getCachedOrgTimezone(this.ctx.organizationId);
        const todayStart = startOfOrgDay(opts.now ?? new Date(), tz).toISOString();
        const [open, today] = await Promise.all([
          runPage({ page: 1, pageSize: 1, filtered: false, status: 'in_progress' }),
          runPage({ page: 1, pageSize: 1, filtered: false, startedFrom: todayStart }),
        ]);
        return { inProgress: open.total, startedToday: today.total, timezone: tz };
      })().catch((e: unknown) => {
        // The tiles are secondary: a failed total becomes "unknown" (null,
        // shown as a dash), never a zero and never a failed list.
        void reportError(e, { tag: 'cycle_counts.list.summary', level: 'warning' });
        return null;
      });
    }

    const [list, summary] = await Promise.all([listP, summaryP]);
    const result = toListPage(list.rows.map(toListItem), {
      page: list.page,
      pageSize,
      total: list.total,
    });
    return opts.includeSummary ? { ...result, summary: summary ?? null } : result;
  }

  /**
   * Manager+ only — point a cycle count at a specific person on the team
   * (or clear with null). The role gate is the new 'cycle_counts:assign'
   * permission added in the same change set; staff and viewers will get a
   * forbidden error and a clear toast on the client.
   *
   * The optional `expectedAssignee` arg does an optimistic-concurrency
   * check: if someone else changed the assignee in the meantime, we
   * surface a validation error so the caller knows their toolbar state
   * was stale. Pass undefined to skip the check.
   *
   * SP-108: the ASSIGN path now goes through 0282's `assign_cycle_count`
   * RPC instead of writing `assigned_to` directly. The direct update skipped
   * the migration's bookkeeping — assignment_claimed_at / _by and the
   * assignment_version "optimistic-lock token so a stale mobile screen cannot
   * act on a since-reassigned count" — so a web assign left provenance blank
   * and the version stale, while release()/forceReassign() (already on their
   * RPCs) bumped it. Same role floor either way: the cycle_counts UPDATE
   * policy (0140/0203) requires manager, exactly like the RPC's
   * has_org_role(...,'manager'); the RPC additionally re-checks warehouse
   * WRITE access for a warehouse-scoped count, matching start()'s gate.
   * UNASSIGN stays a direct update — the RPC cannot express it (its target
   * must be an accepted member) — and clears/bumps the same three columns
   * by hand so the token never goes backwards.
   */
  async assign(
    id: string,
    assignedTo: string | null,
    expectedAssignee?: string | null,
  ): Promise<CycleCountRow> {
    assertModuleEnabled(this.ctx, 'cycle_counts');
    assertPermission(this.ctx, 'cycle_counts:assign');

    // Refuse to update if the count is closed — assigning a completed
    // or canceled count is meaningless and would silently drop the
    // assignee history. The status filter below would already block it
    // (returning no row), but the explicit lookup gives us a clean
    // error code distinct from a stale-assignee conflict.
    const { data: header, error: hErr } = await this.ctx.supabase
      .from('cycle_counts')
      .select('status, assigned_to, assignment_version')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (hErr) throw new ServiceError('internal_error', hErr.message);
    if (!header) throw new ServiceError('not_found', 'Cycle count not found.');
    const current = header as {
      status: CycleCountStatus;
      assigned_to: string | null;
      assignment_version: number | null;
    };
    if (current.status !== 'in_progress') {
      throw new ServiceError(
        'conflict',
        'This cycle count is closed — assignment can\'t be changed.',
      );
    }

    // Optimistic-concurrency check. It used to ride on the UPDATE itself
    // (`.eq('assigned_to', expected)` → 0 rows → error), which was race-free;
    // reading it here opens a one-round-trip TOCTOU window. Acceptable: the
    // RPC takes a row lock, so concurrent assigns still serialize — the only
    // thing that can slip through is a same-instant reassign, which the loser
    // sees on the next render.
    if (expectedAssignee !== undefined && current.assigned_to !== (expectedAssignee ?? null)) {
      throw new ServiceError(
        'validation_error',
        'Cycle count not found, or its assignee changed since you opened this page.',
      );
    }

    let row: unknown;
    if (assignedTo) {
      // Pre-check for the clean message (the one implementation, shared with
      // start() and the recount; pattern #26); the RPC re-checks and raises
      // invalid_assignee if the membership changed in between.
      await assertAcceptedMember(this.ctx, assignedTo);
      // 0282 RPC: row-locks the count, re-checks manager role + warehouse
      // write, re-checks accepted membership, and stamps
      // assigned_to / assignment_claimed_at / assignment_claimed_by /
      // assignment_version in one statement. It updates assigned_to, so
      // trg_cycle_counts_assigned (0042) still fires and the assignee still
      // gets the in-app + push notification.
      const { data, error } = await this.ctx.supabase.rpc('assign_cycle_count', {
        p_count_id: id,
        p_user_id: assignedTo,
      });
      if (error) {
        const msg = error.message ?? '';
        if (msg.includes('invalid_assignee')) throw assigneeRefusalError(error);
        if (msg.includes('invalid_status_transition'))
          throw new ServiceError(
            'conflict',
            'This cycle count is closed — assignment can\'t be changed.',
          );
        if (msg.includes('cycle_count_not_found'))
          throw new ServiceError('not_found', 'Cycle count not found.');
        if (msg.includes('forbidden') || msg.includes('unauthenticated'))
          throw new ServiceError(
            'forbidden',
            'You do not have permission to assign this cycle count.',
          );
        throw new ServiceError('internal_error', msg);
      }
      row = Array.isArray(data) ? data[0] : data;
    } else {
      // Unassign. `assign_cycle_count` can't do this (its target must be an
      // accepted member), so the direct update stays — but it now clears the
      // claim columns and bumps the version by hand, so a client holding
      // version N can still tell the assignment moved under it.
      const { data, error } = await this.ctx.supabase
        .from('cycle_counts')
        .update({
          assigned_to: null,
          assignment_claimed_at: null,
          assignment_claimed_by: null,
          assignment_version: (current.assignment_version ?? 0) + 1,
        })
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', id)
        .select('*')
        .maybeSingle();
      if (error) throw new ServiceError('internal_error', error.message);
      row = data;
    }
    if (!row) {
      throw new ServiceError(
        'validation_error',
        'Cycle count not found, or its assignee changed since you opened this page.',
      );
    }
    await audit(
      {
        event: 'cycle_count.assigned',
        entityType: 'cycle_count',
        entityId: id,
        after: { assigned_to: assignedTo, expected: expectedAssignee ?? null },
      },
      this.ctx,
    );
    return row as CycleCountRow;
  }

  /**
   * Release the assignment: the assigned employee (self-release) or a
   * manager+. Authorization + reason enforcement live in the 0282
   * `release_cycle_count` RPC (race-safe, version-bumped). Counted lines are
   * preserved (owner decision) — only the assignment clears. A non-blank
   * reason is required and recorded in the audit trail.
   *
   * A refusal of a count that is already released says so (docket S42b):
   * since S42 the RPC refuses a non-manager on a count with no assignee,
   * which is also what an assignee meets when they tap Release count again
   * after their own release went through (its answer lost) or after a
   * manager released the count. See countIsAlreadyReleased.
   */
  async release(id: string, reason: string): Promise<CycleCountRow> {
    assertModuleEnabled(this.ctx, 'cycle_counts');
    assertPermission(this.ctx, 'stock:adjust');
    if (!reason || reason.trim() === '') {
      throw new ServiceError(
        'validation_error',
        'A release reason is required.',
        { reason: 'release_reason_required' },
      );
    }
    // S39: the count is read in THIS organization first, and a miss refuses
    // before the function. release_cycle_count decides on the COUNT's own
    // organization, so for a member of two organizations a phone screen left
    // open after a switch released the other organization's count while the
    // audit row below (with the reason) went to this one. A count the caller
    // does not read is still its assignee's to release (S48): see
    // assertAssigneeInActiveOrg.
    try {
      await readInActiveOrg(this.ctx, 'cycle_counts', id, 'Cycle count not found.');
    } catch (e) {
      if (!(e instanceof ServiceError && e.code === 'not_found')) throw e;
      await this.assertAssigneeInActiveOrg(id);
    }
    // A view-only member saves nothing on a count: the same answer, with the
    // same sentence, as the saves behind assertSessionAccess. After the count
    // is found, so a count the member cannot see is still not found.
    if (this.ctx.role === 'viewer') throw new ForbiddenError(VIEW_ONLY_WRITE_REFUSED);
    const { data, error } = await this.ctx.supabase.rpc('release_cycle_count', {
      p_count_id: id,
      p_reason: reason,
    });
    if (error) {
      const msg = error.message ?? '';
      if (msg.includes('release_reason_required'))
        throw new ServiceError('validation_error', 'A release reason is required.', {
          reason: 'release_reason_required',
        });
      if (msg.includes('invalid_status_transition'))
        throw new ServiceError('conflict', 'This cycle count is closed — it can\'t be released.');
      if (msg.includes('cycle_count_not_found'))
        throw new ServiceError('not_found', 'Cycle count not found.');
      if (msg.includes('forbidden')) {
        // Nothing was written: the RPC refused. A count already released
        // answers a conflict, with no audit row; every other refusal keeps
        // the sentence it had.
        if (await this.countIsAlreadyReleased(id)) {
          throw new ServiceError('conflict', 'This count was already released.');
        }
        throw new ServiceError(
          'forbidden',
          'Only the assigned employee or a manager can release this count.',
        );
      }
      throw new ServiceError('internal_error', 'Could not release the cycle count.');
    }
    await audit(
      {
        event: 'cycle_count.released',
        entityType: 'cycle_count',
        entityId: id,
        reason,
      },
      this.ctx,
    );
    return data as unknown as CycleCountRow;
  }

  /**
   * release() found no count in the active organization under the caller's
   * own read. A member reads the counts of their warehouses
   * (cycle_counts_select, S48), and a count of another warehouse is still
   * its assignee's to release (release_cycle_count's own rule). So the miss
   * is asked once more with the service role: the same count id, in the
   * active organization, assigned to the caller. Found, the function then
   * runs as the caller; otherwise not found, before the function, as for a
   * count of another organization or one assigned to someone else. Without
   * the service client, or when its read fails, nothing passes
   * (internal_error).
   */
  private async assertAssigneeInActiveOrg(id: string): Promise<void> {
    let admin: ReturnType<typeof createAdminClient>;
    try {
      admin = createAdminClient();
    } catch (e) {
      throw new ServiceError(
        'internal_error',
        `cycle count assignee unreadable: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    const { data, error } = await admin
      .from('cycle_counts')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .eq('assigned_to', this.ctx.userId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'Cycle count not found.');
  }

  /**
   * After release_cycle_count refused a release ('forbidden'): is the count
   * in progress with no assignee? Then the caller's release has nothing left
   * to do, and "Only the assigned employee or a manager can release this
   * count." would tell the person who WAS the assignee (their first release
   * went through, or a manager's did) that only the assignee may release.
   *
   * One read, with the caller's own client in the active organization, as
   * every read here: row level security decides what it sees (a member reads
   * the counts of their warehouses, cycle_counts_select, S48). Someone outside
   * the count's organization never gets here: release() found the count in
   * the active organization before the function (S39) and answered not found.
   * An assignee whose count this read does not show keeps the generic
   * refusal. A
   * count this read no longer finds keeps the generic refusal, and so does a
   * failed read (the refusal stands either way), which is reported. Asks no
   * permission and writes nothing.
   */
  private async countIsAlreadyReleased(id: string): Promise<boolean> {
    const { data, error } = await this.ctx.supabase
      .from('cycle_counts')
      .select('status, assigned_to')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (error) {
      void reportError(
        new Error(`cycle count read after a refused release failed: ${error.message}`),
        {
          tag: 'cycle_counts.release.refusal_read',
          level: 'warning',
          extra: { cycleCountId: id, code: (error as { code?: string }).code ?? null },
        },
      );
      return false;
    }
    const count = data as { status: CycleCountStatus; assigned_to: string | null } | null;
    return count?.status === 'in_progress' && count.assigned_to === null;
  }

  /**
   * Manager+ force-reassign of an ACTIVE (assigned) count to another member,
   * with a required reason (owner decision). Authorization + reason live in
   * the 0282 `force_reassign_cycle_count` RPC. Notifies the new assignee;
   * the previous-assignee notification is a Phase-3 follow-up.
   */
  async forceReassign(
    id: string,
    userId: string,
    reason: string,
  ): Promise<CycleCountRow> {
    assertModuleEnabled(this.ctx, 'cycle_counts');
    // The authenticator answer first (mfaGateError, as assertPermission gives
    // it). Authorization (manager+) is enforced inside the RPC; the module gate
    // is kept here. A permission assert would block a manager who is
    // manager-by-role but lacks a specific granular grant.
    if (this.ctx.mfaRequired && !this.ctx.mfaSatisfied) throw mfaGateError(this.ctx);
    if (!reason || reason.trim() === '') {
      throw new ServiceError(
        'validation_error',
        'A reassignment reason is required.',
        { reason: 'reassign_reason_required' },
      );
    }
    // S39: read in THIS organization first, as release() does: the function
    // decides on the count's own organization, and the audit row below (the
    // reason and the new assignee) is written here.
    await readInActiveOrg(this.ctx, 'cycle_counts', id, 'Cycle count not found.');
    const { data, error } = await this.ctx.supabase.rpc(
      'force_reassign_cycle_count',
      { p_count_id: id, p_user_id: userId, p_reason: reason },
    );
    if (error) {
      const msg = error.message ?? '';
      if (msg.includes('reassign_reason_required'))
        throw new ServiceError('validation_error', 'A reassignment reason is required.', {
          reason: 'reassign_reason_required',
        });
      if (msg.includes('invalid_assignee')) throw assigneeRefusalError(error);
      if (msg.includes('invalid_status_transition'))
        throw new ServiceError('conflict', 'This cycle count is closed — it can\'t be reassigned.');
      if (msg.includes('cycle_count_not_found'))
        throw new ServiceError('not_found', 'Cycle count not found.');
      if (msg.includes('forbidden'))
        throw new ServiceError('forbidden', 'Only a manager can force-reassign an active count.');
      throw new ServiceError('internal_error', 'Could not reassign the cycle count.');
    }
    await audit(
      {
        event: 'cycle_count.force_reassigned',
        entityType: 'cycle_count',
        entityId: id,
        reason,
        extra: { assigned_to: userId },
      },
      this.ctx,
    );
    return data as unknown as CycleCountRow;
  }

  /** Refuses, as not found, a count header the caller's read scope does not show. */
  private async assertMayRead(
    header: Pick<CycleCountRow, 'warehouse_id' | 'assigned_to'>,
  ): Promise<void> {
    if (!mayReadCount(await readCountScope(this.ctx), header)) {
      throw new ServiceError('not_found', 'Cycle count not found');
    }
  }

  async get(
    id: string,
  ): Promise<{ header: CycleCountRow; lines: CycleCountLineWithItem[] }> {
    assertModuleEnabled(this.ctx, 'cycle_counts');
    const { data: header, error: hErr } = await this.ctx.supabase
      .from('cycle_counts')
      .select('*')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (hErr) throw new ServiceError('internal_error', hErr.message);
    if (!header) throw new ServiceError('not_found', 'Cycle count not found');

    const h = withCriteria(header);
    // The one count read rule (readCountScope), before any line is read. A
    // count the caller does not read answers 404, not 403, in the words of a
    // count that does not exist, so the answer says nothing about a count in
    // a warehouse the caller can't see.
    await this.assertMayRead(h);

    // Fetch EVERY line. The PDF count sheet + variance report print all of
    // them, and a bare select silently clamps to [api] max_rows = 1000 —
    // which for a >1000-SKU count dropped the tail off the printout and the
    // on-screen list. Page by a stable id order, then apply the on-screen
    // sort below. The detail PAGE does NOT use this method (it pulls one
    // server-paginated page via getDetailPage), so shipping the whole set
    // here stays bounded to the print / export callers that genuinely need
    // every row.
    const rawLines = await fetchAllRows<Record<string, unknown>>((from, to) =>
      this.ctx.supabase
        .from('cycle_count_lines')
        .select(
          `id, cycle_count_id, item_id, warehouse_id, expected_quantity, counted_quantity,
           reason, notes, counted_by, counted_at,
           item:inventory_items!item_id (${LINE_ITEM_COLUMNS})`,
        )
        .eq('cycle_count_id', id)
        .order('id', { ascending: true })
        .range(from, to),
    );

    type JoinedItem = NonNullable<CycleCountLineWithItem['item']>;
    const flattened = rawLines.map((row) => {
      const r = row as Record<string, unknown>;
      const itemField = r.item as JoinedItem | JoinedItem[] | null | undefined;
      const item = Array.isArray(itemField) ? (itemField[0] ?? null) : (itemField ?? null);
      return { ...r, item } as CycleCountLineWithItem;
    });

    // Reproduce the exact on-screen / count-sheet ordering the caller saw
    // before pagination:
    //   • in_progress → SKU ascending (matches the printable count sheet);
    //     lines without an item sort last.
    //   • completed / canceled → counted_at descending, nulls last (the old
    //     DB `.order('counted_at', …)` order).
    // JS Array.sort is stable, so the id-ascending fetch order breaks any
    // ties deterministically.
    if (h.status === 'in_progress') {
      flattened.sort((a, b) => {
        const ak = a.item?.sku ?? '￿';
        const bk = b.item?.sku ?? '￿';
        return ak.localeCompare(bk);
      });
    } else {
      flattened.sort((a, b) => {
        const at = a.counted_at ? Date.parse(a.counted_at) : -Infinity;
        const bt = b.counted_at ? Date.parse(b.counted_at) : -Infinity;
        return bt - at;
      });
    }

    return { header: h, lines: flattened };
  }

  /**
   * ONE server-paginated page of a count's lines for the detail page, plus
   * the whole-count summary. Replaces get() on the interactive page so a
   * >1000-SKU count no longer ships (or silently caps at) the entire line
   * set — the counter pages / searches through every line server-side.
   *
   * The line page + filtered total come from cycle_count_lines_page (which
   * can order + search by the joined item's columns and filter on the
   * column-vs-column variance predicate — none of which PostgREST can do);
   * the summary (total / counted / variance / net delta the stat cards +
   * post dialog need) comes from cycle_count_summary. Both are SECURITY
   * INVOKER, so the caller's RLS applies exactly like get() did.
   *
   * A past-end page request is CLAMPED to the real last page (honest total
   * via an offset-0 probe, then that page's rows) and the returned `page`
   * is the effective one — see CycleCountDetailPage.page.
   */
  async getDetailPage(
    id: string,
    opts: {
      page?: number;
      pageSize?: number;
      search?: string;
      filter?: CycleCountLineFilter;
    } = {},
  ): Promise<CycleCountDetailPage> {
    assertModuleEnabled(this.ctx, 'cycle_counts');
    const { data: header, error: hErr } = await this.ctx.supabase
      .from('cycle_counts')
      .select('*')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (hErr) throw new ServiceError('internal_error', hErr.message);
    if (!header) throw new ServiceError('not_found', 'Cycle count not found');

    const h = withCriteria(header);
    // Same read rule as get() and the list, before any line is read. 404 (not
    // 403) so we don't leak the existence of a count the caller does not read.
    await this.assertMayRead(h);

    const pageSize = Math.min(Math.max(Math.trunc(opts.pageSize ?? 50), 1), 200);
    const page = Math.max(Math.trunc(opts.page ?? 1), 1);
    const filter: CycleCountLineFilter = opts.filter ?? 'all';
    const search = (opts.search ?? '').trim();
    // Open counts sort by SKU (matches the count sheet); closed counts by
    // most-recent activity — the same split get() applies.
    const order = h.status === 'in_progress' ? 'sku' : 'recent';

    const linesPageArgs = {
      p_cycle_count_id: id,
      p_search: search || null,
      p_filter: filter,
      p_order: order,
    };
    const [pageRes, sumRes] = await Promise.all([
      this.ctx.supabase.rpc('cycle_count_lines_page', {
        ...linesPageArgs,
        p_limit: pageSize,
        p_offset: (page - 1) * pageSize,
      }),
      this.ctx.supabase.rpc('cycle_count_summary', { p_cycle_count_id: id }),
    ]);
    if (pageRes.error) throw new ServiceError('internal_error', pageRes.error.message);
    if (sumRes.error) throw new ServiceError('internal_error', sumRes.error.message);

    let rows = (pageRes.data ?? []) as Array<Record<string, unknown>>;
    let total = rows.length > 0 ? Number(rows[0]?.full_count) || 0 : 0;
    let effectivePage = page;

    // Past-end CLAMP. An empty window past the last page carries no
    // window-count row, so `total` would read 0 and the UI would collapse to
    // a bogus "no items match" while lines remain — a deterministic strand
    // for the counter: finish the last page's lines under filter=uncounted
    // and the router.refresh() re-requests the same now-past-end ?page=N.
    // This is the PRIMARY counting flow, so don't just report the honest
    // total (the listPage probe pattern) — land the counter on real rows:
    // probe offset 0 for the true filtered total, then fetch the REAL last
    // page and return its number as the effective page.
    if (rows.length === 0 && page > 1) {
      const probe = await this.ctx.supabase.rpc('cycle_count_lines_page', {
        ...linesPageArgs,
        p_limit: 1,
        p_offset: 0,
      });
      if (probe.error) throw new ServiceError('internal_error', probe.error.message);
      const probeRows = (probe.data ?? []) as Array<Record<string, unknown>>;
      total = probeRows.length > 0 ? Number(probeRows[0]?.full_count) || 0 : 0;

      if (total > 0) {
        effectivePage = Math.max(1, Math.ceil(total / pageSize));
        const lastRes = await this.ctx.supabase.rpc('cycle_count_lines_page', {
          ...linesPageArgs,
          p_limit: pageSize,
          p_offset: (effectivePage - 1) * pageSize,
        });
        if (lastRes.error) throw new ServiceError('internal_error', lastRes.error.message);
        rows = (lastRes.data ?? []) as Array<Record<string, unknown>>;
        // Prefer the fetched page's own window count — the filtered set can
        // shift between probe and fetch under concurrent counting.
        if (rows.length > 0) total = Number(rows[0]?.full_count) || total;
      } else {
        // Genuinely empty filtered set: normalize to page 1 so the UI
        // renders the true empty state with no phantom paginator.
        effectivePage = 1;
      }
    }
    // Variant identity for THIS page's rows only.
    //
    // cycle_count_lines_page (0226) returns a fixed projection — name, sku,
    // uom, barcode — and widening it would mean re-issuing a SECURITY INVOKER
    // RPC that the assignee-lock work (0282) hardened. A page is capped at 200
    // rows, so one extra RLS-scoped read keyed on those item ids buys the
    // variant columns without touching the RPC at all. It is a LEFT-join in
    // spirit: a row the read cannot see just keeps null variant fields and
    // renders exactly as it did before.
    const pageItemIds = Array.from(
      new Set(rows.map((r) => r.item_id as string).filter(Boolean)),
    );
    const variantByItem = new Map<
      string,
      { group_id: string | null; variant_size: string | null; jersey_number: string | null }
    >();
    // When each line on this page was captured (0369, D7: an offline count is
    // accepted however old, and the review shows when it was taken). Same
    // page-scoped shape as the variant read and run beside it. Fail-SOFT: a
    // refused read (or a database without 0369) shows no capture time, never a
    // broken count page.
    const pageLineIds = rows.map((r) => r.id as string).filter(Boolean);
    const ctx = this.ctx;
    const capturedRead =
      pageLineIds.length > 0
        ? fetchAllRowsByIds<{ id: string; captured_at: string | null }>(
            pageLineIds,
            (batch) => (from, to) =>
              ctx.supabase
                .from('cycle_count_lines')
                .select('id, captured_at')
                .eq('cycle_count_id', id)
                .in('id', batch)
                .order('id')
                .range(from, to),
          ).catch((e: unknown) => {
            void reportError(e, {
              tag: 'cycle_counts.detail.captured_at_read',
              level: 'warning',
              extra: { cycleCountId: id },
            });
            return [] as Array<{ id: string; captured_at: string | null }>;
          })
        : Promise.resolve([] as Array<{ id: string; captured_at: string | null }>);
    if (pageItemIds.length > 0) {
      // Batched: 200 uuids in one `.in()` already sits at the local
      // gateway's ~8 KB limit (~215 uuids) once the rest of the URL is added.
      const vRows = await fetchAllRowsByIds<Record<string, unknown>>(
        pageItemIds,
        (batch) => (from, to) =>
          ctx.supabase
            .from('inventory_items')
            .select('id, group_id, variant_size, jersey_number')
            .eq('organization_id', ctx.organizationId)
            .in('id', batch)
            .order('id')
            .range(from, to),
      );
      for (const v of vRows) {
        variantByItem.set(v.id as string, {
          group_id: (v.group_id as string | null) ?? null,
          variant_size: (v.variant_size as string | null) ?? null,
          jersey_number: (v.jersey_number as string | null) ?? null,
        });
      }
    }

    const capturedByLine = new Map<string, string | null>();
    for (const c of await capturedRead) capturedByLine.set(c.id, c.captured_at ?? null);

    const lines: CycleCountLineWithItem[] = rows.map((r) => {
      const variant = variantByItem.get(r.item_id as string);
      return {
        id: r.id as string,
        cycle_count_id: r.cycle_count_id as string,
        item_id: r.item_id as string,
        warehouse_id: (r.warehouse_id as string | null) ?? null,
        expected_quantity: Number(r.expected_quantity) || 0,
        counted_quantity: r.counted_quantity == null ? null : Number(r.counted_quantity),
        reason: (r.reason as string | null) ?? null,
        notes: (r.notes as string | null) ?? null,
        counted_by: (r.counted_by as string | null) ?? null,
        counted_at: (r.counted_at as string | null) ?? null,
        captured_at: capturedByLine.get(r.id as string) ?? null,
        item: {
          id: r.item_id as string,
          name: (r.item_name as string) ?? '',
          sku: (r.item_sku as string) ?? '',
          unit_of_measure: (r.item_uom as string) ?? '',
          barcode: (r.item_barcode as string | null) ?? null,
          group_id: variant?.group_id ?? null,
          variant_size: variant?.variant_size ?? null,
          jersey_number: variant?.jersey_number ?? null,
        },
      };
    });

    const sumRow = (Array.isArray(sumRes.data) ? sumRes.data[0] : sumRes.data) as
      | { total: number; counted: number; variance_count: number; net_delta: number }
      | null
      | undefined;
    const summary: CycleCountSummary = {
      total: Number(sumRow?.total) || 0,
      counted: Number(sumRow?.counted) || 0,
      varianceCount: Number(sumRow?.variance_count) || 0,
      netDelta: Number(sumRow?.net_delta) || 0,
    };

    return { header: h, lines, summary, page: effectivePage, pageSize, total, search, filter };
  }

  /**
   * What the Post confirm lists: the first lines with a difference, in SKU
   * order, each with the place its adjustment lands (0342: the rack the line
   * was counted at, else Staging). The same count read rule as the page, the
   * same lines RPC (filter 'variance') and two reads of rows the count itself
   * holds; a refused place read lists the lines with no place, never fails the
   * page.
   */
  async postPreview(id: string): Promise<CycleCountPostPreview> {
    assertModuleEnabled(this.ctx, 'cycle_counts');
    const { data: header, error: hErr } = await this.ctx.supabase
      .from('cycle_counts')
      .select('*')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (hErr) throw new ServiceError('internal_error', hErr.message);
    if (!header) throw new ServiceError('not_found', 'Cycle count not found');
    await this.assertMayRead(header as unknown as CycleCountRow);

    const res = await this.ctx.supabase.rpc('cycle_count_lines_page', {
      p_cycle_count_id: id,
      p_search: null,
      p_filter: 'variance',
      p_order: 'sku',
      p_limit: POST_PREVIEW_LIMIT,
      p_offset: 0,
    });
    if (res.error) throw new ServiceError('internal_error', res.error.message);
    const rows = (res.data ?? []) as Array<Record<string, unknown>>;
    const total = rows.length > 0 ? Number(rows[0]?.full_count) || rows.length : 0;

    const lineIds = rows.map((r) => r.id as string).filter(Boolean);
    const locationByLine = new Map<string, string | null>();
    const locations = new Map<
      string,
      { name: string; kind: string | null; deleted_at: string | null }
    >();
    let placesRead = true;
    if (lineIds.length > 0) {
      const ctx = this.ctx;
      try {
        const lineRows = await fetchAllRowsByIds<{ id: string; counted_location_id: string | null }>(
          lineIds,
          (batch) => (from, to) =>
            ctx.supabase
              .from('cycle_count_lines')
              .select('id, counted_location_id')
              .eq('cycle_count_id', id)
              .in('id', batch)
              .order('id')
              .range(from, to),
        );
        for (const l of lineRows) locationByLine.set(l.id, l.counted_location_id ?? null);
        const locationIds = Array.from(
          new Set(lineRows.map((l) => l.counted_location_id).filter((v): v is string => !!v)),
        );
        if (locationIds.length > 0) {
          const locRows = await fetchAllRowsByIds<{
            id: string;
            name: string;
            kind: string | null;
            deleted_at: string | null;
          }>(locationIds, (batch) => (from, to) =>
            ctx.supabase
              .from('locations')
              .select('id, name, kind, deleted_at')
              .eq('organization_id', ctx.organizationId)
              .in('id', batch)
              .order('id')
              .range(from, to),
          );
          for (const l of locRows) locations.set(l.id, l);
        }
      } catch (e) {
        placesRead = false;
        void reportError(e, {
          tag: 'cycle_counts.post_preview.place_read',
          level: 'warning',
          extra: { cycleCountId: id },
        });
      }
    }

    const lines: CycleCountPostPreviewLine[] = rows.map((r) => {
      const counted = Number(r.counted_quantity) || 0;
      const expected = Number(r.expected_quantity) || 0;
      let lands: CycleCountPostPreviewLine['lands'] = null;
      if (placesRead) {
        const locId = locationByLine.get(r.id as string) ?? null;
        if (!locId) {
          lands = { type: 'staging' };
        } else {
          const loc = locations.get(locId);
          if (loc) {
            lands =
              loc.deleted_at == null && loc.kind !== 'staging'
                ? { type: 'rack', name: loc.name }
                : { type: 'staging' };
          }
        }
      }
      return {
        lineId: r.id as string,
        name: (r.item_name as string) ?? '',
        sku: (r.item_sku as string) ?? '',
        delta: counted - expected,
        lands,
      };
    });
    return { total, lines };
  }

  /**
   * Counts the active items in scope right now. Used by the UI to
   * surface a "new items added mid-count" warning when this number
   * exceeds the line count from the original snapshot. Cheap head
   * query — no row data is transferred.
   */
  async itemsInScopeCount(cycleCountId: string): Promise<number> {
    assertModuleEnabled(this.ctx, 'cycle_counts');
    const { data: header, error: hErr } = await this.ctx.supabase
      .from('cycle_counts')
      .select('warehouse_id, status, scope')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', cycleCountId)
      .maybeSingle();
    if (hErr) throw new ServiceError('internal_error', hErr.message);
    if (!header) throw new ServiceError('not_found', 'Cycle count not found.');
    const h = header as {
      warehouse_id: string | null;
      status: CycleCountStatus;
      scope?: string;
    };
    // Only meaningful for open counts. Closed counts compare against
    // a fixed snapshot — new items added afterwards aren't "missing".
    if (h.status !== 'in_progress') return 0;
    // Selection counts have a fixed, hand-picked line set — there's no
    // "items added to the warehouse since start" concept to warn about.
    if (h.scope === 'selection') return 0;

    let q = this.ctx.supabase
      .from('inventory_items')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', this.ctx.organizationId)
      .is('deleted_at', null)
      .eq('status', 'active')
      // The snapshot's own predicate (start_cycle_count, 0369): rental
      // equipment and kit phantoms are never lines, so counting them here
      // would raise the "new items added mid-count" warning for good in any
      // warehouse that holds one.
      .eq('is_rental', false)
      .eq('is_bundle', false);
    if (h.warehouse_id) q = q.eq('warehouse_id', h.warehouse_id);
    const { count, error } = await q;
    if (error) throw new ServiceError('internal_error', error.message);
    return count ?? 0;
  }

  /**
   * Starts a new cycle count session by snapshotting the current
   * quantity_on_hand for every item in scope.
   *
   *   • scope 'warehouse' (default) — every active item in the given
   *     warehouse, or the whole org when warehouseId is null.
   *   • scope 'selection' — only the explicitly chosen itemIds. The
   *     header warehouse_id is forced null (the picked set may span
   *     warehouses); each line still snapshots its item's warehouse so
   *     post_cycle_count's per-line move guard keeps working unchanged.
   *
   *   • scope 'group' — count a product group BY VARIANT. The named groups
   *     are EXPANDED to every variant item under them and the count then runs
   *     as an ordinary selection: one line per variant, so a size run is
   *     counted size by size and nothing is ever posted against a group.
   *     Groups own no quantity, so there is nothing else it could mean.
   *
   *     Expansion happens HERE, in TypeScript, on purpose: the DB `scope`
   *     check constraint (0141) and the atomic snapshot RPC (0226) both stay
   *     untouched, and every downstream consumer — post_cycle_count's move
   *     guard, itemsInScopeCount, the assignee lock — keeps behaving exactly
   *     as it does for a hand-picked selection.
   *
   * Returns `skipped` = how many requested ids were dropped because they
   * were archived / deleted / not in the org by the time we snapshotted, or
   * are rental equipment or kit phantoms, which are never counted (0369).
   */
  async start(
    input:
      | {
          scope?: 'warehouse' | 'selection' | 'group';
          warehouseId: string | null;
          itemIds?: string[];
          /** Product groups to expand into their variants. Scope 'group' only. */
          groupIds?: string[];
          notes?: string | null;
          assignedTo?: string | null;
        }
      | {
          /** A filtered count (F14): see startFiltered. */
          scope: 'filter';
          filter: CycleCountFilterInput;
          notes?: string | null;
          assignedTo?: string | null;
          idempotencyKey: string;
        },
  ): Promise<CycleCountStartResult> {
    // `assignedTo` in the answer is who the count actually ended up assigned
    // to. Null = unassigned: either none was requested, or the post-create
    // assign failed (see the assignment block at the end of this method).
    // Callers MUST believe it over what they asked for.
    if (input.scope === 'filter') return this.startFiltered(input);

    // The shared start preflight (lib/count-start-preflight.ts), in the same
    // order the Exception Center's recount runs it:
    //   1. module, cycle_counts:assign + stock:adjust, and the manager role.
    //      The cycle_counts INSERT RLS requires manager-level access, so a
    //      caller below it gets a clean `forbidden` BEFORE the DB round-trip
    //      instead of an opaque internal_error 500 from the RLS-blocked
    //      insert. stock:adjust is the floor for the line writes + the
    //      downstream post() this enables.
    assertCountStartFloors(this.ctx);
    //   2. the assignee, BEFORE the snapshot (SP-123). Doing it after
    //      start_cycle_count would leave a real, unassigned — and therefore
    //      wide-open (0282 `or cc.assigned_to is null`) — count behind
    //      whenever the assignee is bogus. Refusing here creates nothing.
    if (input.assignedTo) await assertAcceptedMember(this.ctx, input.assignedTo);
    const requestedScope = input.scope ?? 'warehouse';

    // Expand groups to their variants BEFORE anything else, then fall through
    // as a selection. `scope` from here down is the persisted one, which is
    // still only 'warehouse' | 'selection' — the DB check constraint and the
    // snapshot RPC never learn about groups.
    let groupItemIds: string[] | null = null;
    if (requestedScope === 'group') {
      assertModuleEnabled(this.ctx, 'sports');
      const groupIds = Array.from(new Set(input.groupIds ?? []));
      if (groupIds.length === 0) {
        throw new ServiceError('validation_error', 'Pick at least one product group to count.');
      }
      // Read the variants under the caller's own RLS, org-scoped. A group in
      // another org (or one the caller's category visibility hides) simply
      // yields no variants, and the empty-scope error below is what they see.
      //
      // PAGINATED via fetchAllRows (Task 17 review fix): a plain `.select()`
      // is silently clamped to PostgREST's `[api] max_rows = 1000`
      // (config.toml) with NO error. `groupIds` carries no analogous cap
      // (unlike hand-picked `itemIds`, capped at 1000 by the action schema),
      // so a handful of large groups can push their combined variant count
      // past 1000 easily — a big jersey run would otherwise start a count
      // scoped to an arbitrary 1000-row subset and nobody would ever know a
      // variant was dropped.
      //
      // BATCHED by group as well: `groupIds` has no cap, and one `.in()` past
      // ~215 uuids answers 414 locally and fails in production.
      const ctx = this.ctx;
      const expansionRows = await fetchAllRowsByIds<{ id: string }>(
        groupIds,
        (batch) => (from, to) =>
          ctx.supabase
            .from('inventory_items')
            .select('id')
            .eq('organization_id', ctx.organizationId)
            .in('group_id', batch)
            .is('deleted_at', null)
            .eq('status', 'active')
            // Same countable predicate start_cycle_count applies (0369, D8).
            .eq('is_rental', false)
            .eq('is_bundle', false)
            .order('id', { ascending: true })
            .range(from, to),
      );
      groupItemIds = expansionRows.map((r) => r.id);
      if (groupItemIds.length === 0) {
        throw new ServiceError(
          'validation_error',
          // Rental equipment and kits are never counted (0369, D8), so a
          // group of only those has nothing to count either.
          'Those product groups have no variants that can be counted. Archived items, rental equipment and kits are left out of counts.',
        );
      }
      // Hand-picked items may be counted alongside a group in the same pass.
      groupItemIds = Array.from(new Set([...groupItemIds, ...(input.itemIds ?? [])]));
    }

    const scope: 'warehouse' | 'selection' =
      requestedScope === 'warehouse' ? 'warehouse' : 'selection';
    const requestedItemIds = groupItemIds ?? input.itemIds ?? [];

    // Header warehouse: for a warehouse-scoped count it's the chosen
    // warehouse; for a selection it's derived below (the picks' shared
    // warehouse, or null when they span warehouses / have none).
    let headerWarehouseId: string | null = input.warehouseId;
    // Warehouse-scope item filter for the snapshot RPC (null = org-wide).
    let filterWarehouseId: string | null = null;
    // Selection-scope item filter for the snapshot RPC (null for warehouse
    // scope). The validated, active pick ids the RPC re-selects.
    let selectionItemIds: string[] | null = null;
    let requested = 0;

    if (scope === 'selection') {
      const ids = Array.from(new Set(requestedItemIds));
      requested = ids.length;
      if (ids.length === 0) {
        throw new ServiceError('validation_error', 'Pick at least one item to count.');
      }
      //   3. the items, read under the caller's RLS with the snapshot's own
      //      predicate, gated for WRITE access per distinct warehouse, and the
      //      header warehouse derived (the shared gateCountItems). It reads
      //      in batches and pages, so a group expansion past 1000 variants or
      //      past the URL limit is gated whole, never as a truncated subset.
      const gate = await gateCountItems(this.ctx, ids);
      if (gate.items.length === 0) {
        throw new ServiceError('validation_error', NO_COUNTABLE_PICKS_COPY);
      }
      // Label the count with its warehouse when every pick shares one
      // (the common case — picks usually come from a single warehouse /
      // the active workspace). Mixed- or no-warehouse selections stay null.
      headerWarehouseId = gate.headerWarehouseId;
      // Snapshot exactly the active picks we just validated + gated.
      selectionItemIds = gate.items.map((it) => it.id);
    } else {
      // Defense-in-depth: warehouse-write check so a manager can't
      // start a cycle count for a warehouse they can't write to (the
      // post() path eventually zeros out the warehouse's stock — that
      // must be gated). Org-wide counts (warehouseId = null) skip the
      // gate; only admins+ realistically reach that branch via UI.
      if (input.warehouseId) {
        await assertWarehouseAccess(input.warehouseId, 'write', this.ctx);
      }
      filterWarehouseId = input.warehouseId;
      headerWarehouseId = input.warehouseId;
    }

    // Atomic snapshot: the cycle_counts header + one cycle_count_lines row
    // per in-scope item are inserted in ONE transaction via INSERT … SELECT
    // (migration 0226). This (a) never ships the per-row payload over the
    // wire, so a 50k-SKU warehouse count actually starts instead of blowing
    // the 8s statement_timeout, and (b) can't orphan a header — an empty
    // scope raises and rolls the header back. SECURITY INVOKER, so item RLS
    // scopes the snapshot to the caller's visible items exactly like the old
    // user-client fetch did, and the manager-level header/line INSERT
    // policies still apply.
    const { data: rpcData, error: rpcErr } = await this.ctx.supabase.rpc('start_cycle_count', {
      p_organization_id: this.ctx.organizationId,
      p_scope: scope,
      p_header_warehouse_id: headerWarehouseId,
      p_filter_warehouse_id: filterWarehouseId,
      p_item_ids: selectionItemIds,
      p_notes: input.notes ?? null,
    });
    if (rpcErr) throw mapStartCycleCountError(rpcErr.message, scope, input.warehouseId);
    const row = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as
      | { cycle_count_id: string; line_count: number }
      | null
      | undefined;
    if (!row?.cycle_count_id) {
      throw new ServiceError('internal_error', 'Cycle count could not be started.');
    }
    const ccId = row.cycle_count_id;
    const lineCount = Number(row.line_count) || 0;

    // Assign as a SEPARATE step so trg_cycle_counts_assigned (0042)
    // fires and the assignee gets the in-app + push notification — the
    // snapshot RPC's inserts wouldn't trip an AFTER UPDATE OF assigned_to
    // trigger.
    //
    // SP-123: this used to be `try { … } catch {}`. A bad assignee (e.g. a
    // user_id that never accepted the invite, which only an API caller can
    // send) made assign() throw, the throw was swallowed, and the caller got
    // a 201 for a count with assigned_to NULL — which the 0282 line policy
    // deliberately leaves OPEN to every staffer (`or cc.assigned_to is null`),
    // the exact opposite of the lock that was asked for, with nobody
    // notified. Recurring bug pattern #28: a swallowed error is not
    // "best-effort", it is unmonitored. Now: the membership is validated
    // BEFORE the snapshot (above, so no orphan count is created), and a
    // residual failure here is reported AND told to the caller through
    // `assignedTo` in the result.
    let assignedTo: string | null = null;
    if (input.assignedTo) {
      try {
        const assigned = await this.assign(ccId, input.assignedTo);
        assignedTo = assigned.assigned_to ?? input.assignedTo;
      } catch (e) {
        // The count is KEPT: deleting it would throw away the snapshot the
        // operator just took. The caller learns it is unassigned instead.
        void reportError(e, {
          tag: 'cycle_counts.start.assign_failed',
          level: 'warning',
          extra: { cycleCountId: ccId },
        });
      }
    }

    await audit(
      {
        event: 'cycle_count.started',
        entityType: 'cycle_count',
        entityId: ccId,
        after: {
          // The PERSISTED scope, plus what the operator actually asked for.
          // A group count is stored as a selection, and the audit trail is the
          // only place that distinction survives.
          scope,
          requestedScope,
          ...(requestedScope === 'group' ? { groupIds: input.groupIds ?? [] } : {}),
          warehouseId: headerWarehouseId,
          lineCount,
        },
      },
      this.ctx,
    );

    return {
      id: ccId,
      // Warehouse scope never "skips" (the snapshot IS the scope); selection
      // skips picks that were archived / deleted / left the org.
      lineCount,
      skipped: scope === 'selection' ? requested - lineCount : 0,
      assignedTo,
    };
  }

  /**
   * Who holds an open or closed count now (null: nobody), for the panel after
   * a filtered start: after an assignment that failed or got no answer, it
   * says who actually holds the count rather than guessing (REVIEW-1031).
   * For someone who may assign counts; the count read rule of the table
   * applies, and a count this organization does not have is not_found.
   */
  async currentAssignee(id: string): Promise<string | null> {
    assertModuleEnabled(this.ctx, 'cycle_counts');
    assertPermission(this.ctx, 'cycle_counts:assign');
    const { data, error } = await this.ctx.supabase
      .from('cycle_counts')
      .select('assigned_to')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'Cycle count not found.');
    return (data as { assigned_to: string | null }).assigned_to ?? null;
  }

  /**
   * The checks a filtered count's preview and start both run before any
   * database call that reads stock: the start floors (module, step-up,
   * manager, cycle_counts:assign, stock:adjust), the Books module when books
   * are asked for, then WRITE access to the warehouse. The preview route runs
   * this before its rate limit, so a refused caller spends nothing.
   */
  async assertMayPreviewFilter(filter: Pick<CycleCountFilterInput, 'warehouseId' | 'types'>): Promise<void> {
    assertCountStartFloors(this.ctx);
    if (filter.types !== 'items' && !this.ctx.enabledModules.has('books')) {
      throw new ServiceError('validation_error', COUNT_FILTER_BOOKS_OFF_COPY);
    }
    await assertWarehouseAccess(filter.warehouseId, 'write', this.ctx);
  }

  /**
   * One page (25 rows, by name) of what a filtered count would hold, with the
   * totals of the whole set: cycle_count_filter_preview (0536), the same
   * predicate the start snapshots. SECURITY INVOKER: the caller's own item
   * rules apply, and the function re-checks every floor.
   */
  async previewFilter(
    input: CycleCountFilterInput & { offset: number },
  ): Promise<CycleCountFilterPreview> {
    await this.assertMayPreviewFilter(input);
    const { data, error } = await this.ctx.supabase.rpc('cycle_count_filter_preview', {
      p_org: this.ctx.organizationId,
      p_warehouse_id: input.warehouseId,
      p_types: input.types,
      p_below: input.below,
      p_offset: input.offset,
      p_limit: COUNT_FILTER_PREVIEW_PAGE_SIZE,
    });
    if (error) {
      // 55P03 / 57014 here mean the preview read ran out of time. Nothing was
      // started: a retryable error of the preview's own, never the start's
      // "still starting" sentence (which mapFilterCountError gives).
      if (error.code === '55P03' || error.code === '57014') {
        throw new ServiceError(
          'internal_error',
          `cycle_count_filter_preview_busy (${error.code}): ${error.message}`,
          { retryable: true, reason: COUNT_FILTER_PREVIEW_BUSY_REASON },
        );
      }
      throw mapFilterCountError(error);
    }
    const page = (data ?? null) as CycleCountFilterPreview | null;
    if (!page || typeof page !== 'object') {
      throw new ServiceError('internal_error', 'The preview answered nothing.');
    }
    return page;
  }

  /**
   * Starts a FILTERED count (F14): every record in one warehouse that matches
   * the type choice and "fewer than N on hand", frozen at the moment it
   * starts. start_filtered_cycle_count (0536) writes the header, its filter
   * and every line in one transaction, keyed by the client's retry key, so a
   * double tap or a retry after a lost answer returns the same count.
   *
   * Order (design F14 4.2):
   *   1. the start floors, and the Books module when books are asked for;
   *   2. WRITE access to the warehouse, before any definer read about it;
   *   3. the assignee, when one is asked for: accepted member, then the 0524
   *      rule (cycle_count_assignee_block, by its own parameter names) for
   *      this warehouse. A refusal creates nothing;
   *   4. the start;
   *   5. on a replay: assign only if asked and still unassigned; report who
   *      holds it;
   *   6. otherwise assign as a separate step (the 0042 trigger notifies); a
   *      failure keeps the count and says why in assignError;
   *   7. the started audit row (not on a replay).
   */
  private async startFiltered(input: {
    scope: 'filter';
    filter: CycleCountFilterInput;
    notes?: string | null;
    assignedTo?: string | null;
    idempotencyKey: string;
  }): Promise<CycleCountStartResult> {
    const { warehouseId, types, below } = input.filter;
    // 1 and 2.
    await this.assertMayPreviewFilter(input.filter);

    // 3.
    if (input.assignedTo) {
      await assertAcceptedMember(this.ctx, input.assignedTo);
      const { data: reason, error: blockErr } = await this.ctx.supabase.rpc('cycle_count_assignee_block', {
        p_organization_id: this.ctx.organizationId,
        p_user_id: input.assignedTo,
        p_count_id: null,
        p_warehouse_ids: [warehouseId],
        p_unwarehoused: false,
      });
      // Fail closed: a check that could not answer creates nothing.
      if (blockErr) throw new ServiceError('internal_error', blockErr.message);
      if (typeof reason === 'string' && reason) {
        throw assigneeRefusalError({ hint: reason as AssigneeRefusalReason });
      }
    }

    // 4.
    const { data, error } = await this.ctx.supabase.rpc('start_filtered_cycle_count', {
      p_org: this.ctx.organizationId,
      p_warehouse_id: warehouseId,
      p_types: types,
      p_below: below,
      p_notes: input.notes ?? null,
      p_idempotency_key: input.idempotencyKey,
    });
    if (error) {
      let name: string | null = null;
      const hint = (error.hint ?? '').trim();
      if (hint === 'cycle_count_no_items' || error.message === 'cycle_count_no_items') {
        name = await this.warehouseName(warehouseId);
      }
      throw mapFilterCountError(error, () =>
        countFilterNothingMatchedAtStart(name ?? 'this warehouse', types, below),
      );
    }
    const out = (data ?? null) as {
      cycleCountId?: string;
      countNumber?: number | null;
      lineCount?: number;
      books?: number;
      items?: number;
      criteria?: unknown;
      replay?: boolean;
    } | null;
    if (!out?.cycleCountId) {
      throw new ServiceError('internal_error', 'Cycle count could not be started.');
    }
    const ccId = out.cycleCountId;
    const replay = out.replay === true;
    const lineCount = Number(out.lineCount) || 0;
    const criteria = parseCountFilterCriteria(out.criteria ?? null);

    let assignedTo: string | null = null;
    let assignError: string | undefined;
    let assignUnconfirmed = false;
    const tryAssign = async (userId: string) => {
      try {
        const assigned = await this.assign(ccId, userId);
        assignedTo = assigned.assigned_to ?? userId;
      } catch (e) {
        void reportError(e, {
          tag: 'cycle_counts.start_filtered.assign_failed',
          level: 'warning',
          extra: { cycleCountId: ccId },
        });
        // A failed call is not proof that nobody holds the count: an answer
        // lost after the database committed, or another manager assigning
        // meanwhile. Read who holds it before saying anything (REVIEW-1031).
        let holder: string | null;
        try {
          holder = await this.currentAssignee(ccId);
        } catch {
          // Neither "assigned" nor "nobody was notified" can be said.
          assignUnconfirmed = true;
          return;
        }
        if (holder) {
          assignedTo = holder;
          return;
        }
        // Confirmed unassigned: the count is KEPT; the manager is told why
        // and can try again.
        assignError =
          e instanceof ServiceError && e.code !== 'internal_error'
            ? e.message
            : 'The assignment could not be saved.';
      }
    };

    if (replay) {
      // 5. The first try may already have assigned it, to this person or
      // (after a reassignment) to someone else: report who holds it.
      const { data: cur, error: curErr } = await this.ctx.supabase
        .from('cycle_counts')
        .select('assigned_to')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', ccId)
        .maybeSingle();
      if (curErr) throw new ServiceError('internal_error', curErr.message);
      const holder = (cur as { assigned_to?: string | null } | null)?.assigned_to ?? null;
      if (holder) assignedTo = holder;
      else if (input.assignedTo) await tryAssign(input.assignedTo);
    } else {
      // 6.
      if (input.assignedTo) await tryAssign(input.assignedTo);
      // 7.
      await audit(
        {
          event: 'cycle_count.started',
          entityType: 'cycle_count',
          entityId: ccId,
          after: {
            scope: 'selection',
            requestedScope: 'filter',
            criteria,
            warehouseId,
            lineCount,
          },
        },
        this.ctx,
      );
    }

    return {
      id: ccId,
      countNumber: out.countNumber ?? null,
      lineCount,
      skipped: 0,
      assignedTo,
      ...(assignError ? { assignError } : {}),
      ...(assignUnconfirmed ? { assignUnconfirmed } : {}),
      criteria,
      books: Number(out.books) || 0,
      items: Number(out.items) || 0,
      replay,
    };
  }

  /** A warehouse's name in this organization, for a sentence; null when unread. */
  private async warehouseName(warehouseId: string): Promise<string | null> {
    const { data } = await this.ctx.supabase
      .from('warehouses')
      .select('name')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', warehouseId)
      .maybeSingle();
    const name = (data as { name?: string | null } | null)?.name?.trim();
    return name || null;
  }

  /**
   * Loads the session's warehouse_id and asserts the caller can write
   * to it. Called by the seven saves keyed by a count id (recordCount,
   * getLineSetForAiScan, insertAiScan, clearCount, cancel, addNote, post)
   * so a manager can't tamper with a warehouse they don't have access to,
   * even if they hold the cycle-count id.
   */
  private async assertSessionAccess(cycleCountId: string): Promise<void> {
    const { data, error } = await this.ctx.supabase
      .from('cycle_counts')
      .select('warehouse_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', cycleCountId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'Cycle count not found.');
    // A view-only member saves nothing on a count: the answer and the
    // sentence assertWarehouseAccess gives. Only saves pass through here:
    // reading a count (get, list, the PDF) never calls this.
    if (this.ctx.role === 'viewer') throw new ForbiddenError(VIEW_ONLY_WRITE_REFUSED);
    const wh = (data as { warehouse_id: string | null }).warehouse_id;
    if (wh) {
      await assertWarehouseAccess(wh, 'write', this.ctx);
      return;
    }
    // Null header warehouse: either a true org-wide warehouse count OR a
    // selection that spans multiple warehouses / includes no-warehouse
    // items (start() forces the header null in those cases). The header
    // carries no warehouse to gate on, so fall back to gating on every
    // warehouse the count's LINES actually touch — mirroring start()'s
    // per-warehouse write gate. The whole count is refused unless the caller
    // may write every one of those warehouses. Items with no warehouse
    // require full (manager+) access, same as start().
    //
    // READ PAST RLS ON PURPOSE (S48): cycle_count_lines_select shows a
    // member only the lines of their own warehouses (and of items they may
    // open), so a read under RLS would find only the caller's warehouses and
    // the whole-count refusal would silently become a per-line one. The
    // header read above, under RLS, has already proved the count is in the
    // caller's organization and readable to them; the line warehouses are
    // then read with the service role, by count id, for this decision only.
    // A failed read throws internal_error and never passes.
    //
    // PAGINATED ON PURPOSE (SP-062): a bare select here is silently clamped
    // to `[api] max_rows = 1000` (pattern #3), which for a >1000-line count
    // turned this gate into "evaluate an ARBITRARY 1000-row subset". If the
    // other warehouse's lines happened to sit past the cap, the gate saw only
    // the caller's own warehouse and passed. An authorization check may never
    // read a truncated input.
    let admin: ReturnType<typeof createAdminClient>;
    try {
      admin = createAdminClient();
    } catch (e) {
      throw new ServiceError(
        'internal_error',
        `cycle count line warehouses unreadable: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    const lineRows = await fetchAllRows<{ warehouse_id: string | null }>(
      (from, to) =>
        admin
          .from('cycle_count_lines')
          .select('warehouse_id')
          .eq('cycle_count_id', cycleCountId)
          .order('id', { ascending: true })
          .range(from, to),
      { requireList: 'cycle_count_lines' },
    );
    const distinctWh = new Set<string>();
    let hasNullWh = false;
    for (const r of lineRows) {
      if (r.warehouse_id) distinctWh.add(r.warehouse_id);
      else hasNullWh = true;
    }
    if (hasNullWh) {
      const access = await getWarehouseAccess(this.ctx);
      if (!access.hasAllAccess) {
        // `accessUnreadable` as assertWarehouseAccess sets it: when the
        // caller's own access read failed, a staff member with every
        // warehouse (0280) reads as not having it. The count routes answer
        // that 503 (sent again) instead of 403, which the phone's outbox
        // parks in Unsent work once it has made sure the refusal is not the
        // authenticator answer (drain-failure.ts; S16 review).
        throw new ForbiddenError(
          'You cannot modify a count that includes items with no warehouse.',
          { accessUnreadable: access.unreadable === true },
        );
      }
    }
    for (const w of distinctWh) {
      await assertWarehouseAccess(w, 'write', this.ctx);
    }
  }

  /**
   * Assignee lock (defense-in-depth over the 0282 line-write RLS): a count
   * assigned to a specific staffer may only be counted by that staffer or a
   * manager+. An UNASSIGNED count stays open — parity with the RLS predicate
   * (`assigned_to IS NULL`), closed later by the assign-before-count flow.
   * Surfaces a clean `forbidden` (reason `assigned_to_another_user`) BEFORE
   * the DB round-trip instead of the RLS-blocked update's misleading
   * "line no longer editable" 404.
   */
  private async assertAssignee(cycleCountId: string): Promise<void> {
    if (isManagerOrAbove(this.ctx.role)) return;
    const { data, error } = await this.ctx.supabase
      .from('cycle_counts')
      .select('assigned_to')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', cycleCountId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'Cycle count not found.');
    const assignedTo = (data as { assigned_to: string | null }).assigned_to;
    if (assignedTo && assignedTo !== this.ctx.userId) {
      throw new ServiceError(
        'forbidden',
        'This cycle count is assigned to another employee. A manager must release or reassign it before you can count.',
        { reason: 'assigned_to_another_user' },
      );
    }
  }

  /** Records a counted quantity for a single line. When `aiScanId` is
   *  set, the line's `ai_scan_id` FK is also written so the audit
   *  trail traces the count back to the AI Shelf Scan that proposed
   *  it. NULL on the existing manual + barcode paths.
   *
   *  The write fires tg_cycle_count_line_rebase_expected (0339): the DB
   *  stamps expected_at_start (first count only) and rebases
   *  expected_quantity to the live system quantity NOW, so the variance
   *  every reader shows (counted - expected) is measured against what the
   *  shelf should have held when it was counted. Every writer — this
   *  method behind the web action and the /record API (mobile manual,
   *  barcode, AI scan, offline replay) — inherits it.
   *
   *  OFFLINE CAPTURE TIME (0369). `capturedAt` is when the counter counted,
   *  already skew-corrected onto the server clock by the record route. When
   *  given, the trigger measures the line against the book AT THAT MOMENT
   *  (on-hand now minus the ledger movements since), so a pick between the
   *  physical count and the sync is not a phantom variance. captured_at is
   *  ALWAYS written: NULL when none is given (the web action, old phone
   *  bundles), which makes the record an online record (measured at
   *  arrival) even over a line an earlier offline record left a capture time
   *  on. The trigger can then keep an unchanged capture time for what it is,
   *  a retry of the same record, instead of guessing from value equality
   *  that none was sent. (Requires 0369 before this code: the migration
   *  ships first.) counted_at stays the server's write time.
   *
   *  A record can wait behind an in-flight post of the same item (the
   *  trigger's FOR SHARE read). Past lock_timeout / statement_timeout
   *  (55P03 / 57014) it is a RETRYABLE internal error, never a conflict or a
   *  validation error: the phone's drain treats a 4xx as final and would
   *  discard the count. */
  async recordCount(input: {
    cycleCountId: string;
    lineId: string;
    countedQuantity: number;
    reason?: string | null;
    notes?: string | null;
    aiScanId?: string | null;
    /** ISO time the count was taken (offline replay only). Omitted = an
     *  online record: captured_at is written NULL. */
    capturedAt?: string;
  }): Promise<void> {
    assertModuleEnabled(this.ctx, 'cycle_counts');
    assertPermission(this.ctx, 'stock:adjust');
    await this.assertSessionAccess(input.cycleCountId);
    await this.assertAssignee(input.cycleCountId);
    // Use .select() so an RLS-blocked or already-missing row surfaces
    // as a real not_found error instead of a silent no-op. v1 silently
    // returned ok=true when RLS denied a staff record, which made the
    // mobile app look like it had recorded a count even though the DB
    // had ignored it. See hunter findings #3 + #13.
    const update: Record<string, unknown> = {
      counted_quantity: input.countedQuantity,
      reason: input.reason ?? null,
      notes: input.notes ?? null,
      counted_by: this.ctx.userId,
      counted_at: new Date().toISOString(),
    };
    // Only include ai_scan_id when the caller provides one — leaving
    // the column untouched on manual recounts preserves any prior AI
    // trace instead of nulling it out on a manual override.
    if (input.aiScanId !== undefined) {
      update.ai_scan_id = input.aiScanId;
    }
    update.captured_at = input.capturedAt ?? null;
    const { data, error } = await this.ctx.supabase
      .from('cycle_count_lines')
      .update(update)
      .eq('cycle_count_id', input.cycleCountId)
      .eq('id', input.lineId)
      .select('id')
      .maybeSingle();
    if (error) {
      if (error.code === '55P03' || error.code === '57014') {
        throw new ServiceError(
          'internal_error',
          `cycle_count_record_busy (${error.code}): ${error.message}`,
          { retryable: true },
        );
      }
      throw new ServiceError('internal_error', error.message);
    }
    if (!data) {
      // Row either doesn't exist OR RLS / parent-status blocked the
      // write. We can't tell the difference from the API, so map both
      // to a 404 with a helpful message — the UI will tell the user to
      // reload, which surfaces the real state.
      throw new ServiceError(
        'not_found',
        'Line not found or no longer editable. Reload the count.',
      );
    }
  }

  /**
   * AI Shelf Scan v1 — returns the cycle count's line set in the
   * minimal shape the Gemini prompt needs: lineId, sku, name, isbn,
   * author. The prompt assembler in `lib/ai/shelf-scan.ts` builds the
   * model input from this; the parser uses the lineIds to map matched
   * SKUs back to rows for the review screen.
   *
   * Books-only filter — v1 only scans books. Non-book items in the
   * count are simply omitted from the line set (Gemini wouldn't
   * match them anyway given the prompt's book-focused rules).
   */
  async getLineSetForAiScan(cycleCountId: string): Promise<
    Array<{
      lineId: string;
      sku: string;
      name: string;
      isbn: string | null;
      author: string | null;
    }>
  > {
    assertModuleEnabled(this.ctx, 'ai_shelf_scan');
    // Full pre-flight authorization BEFORE the caller (route) spends a paid
    // vision call + photo upload. Previously only module + warehouse scope
    // were checked here and the stock:adjust permission was deferred until
    // the confirm/record step — so an unauthorized or non-assignee user could
    // still trigger the expensive AI call. Gate on the SAME rules as
    // recordCount: permission + warehouse scope + assignee lock + open status.
    assertPermission(this.ctx, 'stock:adjust');
    await this.assertSessionAccess(cycleCountId);
    await this.assertAssignee(cycleCountId);
    const { data: statusRow, error: sErr } = await this.ctx.supabase
      .from('cycle_counts')
      .select('status')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', cycleCountId)
      .maybeSingle();
    if (sErr) throw new ServiceError('internal_error', sErr.message);
    if (!statusRow) throw new ServiceError('not_found', 'Cycle count not found.');
    if ((statusRow as { status: string }).status !== 'in_progress') {
      throw new ServiceError(
        'conflict',
        'This cycle count is closed — it can no longer be scanned.',
      );
    }

    // PAGINATED (SP-091): this set becomes the vision prompt's "only consider
    // these titles" list, and the parser drops any SKU that isn't in it. A
    // bare select is clamped to `[api] max_rows = 1000` (pattern #3), so on a
    // bigger count every book past row 1000 was invisible to the model —
    // scanning its shelf answered "not in this count" and the line silently
    // stayed uncounted. get() in this same file has been paged since the
    // count-sheet fix; this sibling read was missed.
    type AiScanItem = {
      sku: string;
      name: string;
      barcode: string | null;
      item_type: string | null;
      custom_fields: Record<string, unknown> | null;
    };
    const data = await fetchAllRows<{
      id: string;
      item: AiScanItem | AiScanItem[] | null;
    }>((from, to) =>
      this.ctx.supabase
        .from('cycle_count_lines')
        .select(
          `id,
         item:inventory_items!item_id (
           sku, name, barcode, item_type, custom_fields
         )`,
        )
        .eq('cycle_count_id', cycleCountId)
        .order('id', { ascending: true })
        .range(from, to),
    );

    const out: Array<{
      lineId: string;
      sku: string;
      name: string;
      isbn: string | null;
      author: string | null;
    }> = [];
    for (const row of data) {
      const item = Array.isArray(row.item) ? row.item[0] : row.item;
      if (!item) continue;
      // Books-only filter for v1.
      if (item.item_type !== 'book') continue;
      const cf = (item.custom_fields ?? {}) as Record<string, unknown>;
      const author = typeof cf.author === 'string' ? cf.author : null;
      out.push({
        lineId: row.id,
        sku: item.sku,
        name: item.name,
        isbn: item.barcode ?? null,
        author,
      });
    }
    return out;
  }

  /**
   * AI Shelf Scan v1 — inserts the audit row representing one scan
   * attempt. Called from the route handler AFTER the Gemini call
   * returns (we record the response even when the user later
   * abandons the review) so the response data is preserved for
   * tuning the model / thresholds.
   */
  async insertAiScan(input: {
    cycleCountId: string;
    photoStoragePath: string;
    geminiResponse: unknown;
    modelVersion: string;
  }): Promise<{ id: string }> {
    assertModuleEnabled(this.ctx, 'ai_shelf_scan');
    assertPermission(this.ctx, 'stock:adjust');
    await this.assertSessionAccess(input.cycleCountId);
    // Look up org_id from the parent count — we don't want to trust
    // a request param when the value is derivable.
    const { data: cc, error: ccErr } = await this.ctx.supabase
      .from('cycle_counts')
      .select('organization_id')
      .eq('id', input.cycleCountId)
      .maybeSingle();
    if (ccErr) throw new ServiceError('internal_error', ccErr.message);
    if (!cc) throw new ServiceError('not_found', 'Cycle count not found');

    const { data, error } = await this.ctx.supabase
      .from('cycle_count_ai_scans')
      .insert({
        organization_id: (cc as { organization_id: string }).organization_id,
        cycle_count_id: input.cycleCountId,
        created_by: this.ctx.userId,
        photo_storage_path: input.photoStoragePath,
        gemini_response: input.geminiResponse,
        model_version: input.modelVersion,
      })
      .select('id')
      .single();
    if (error) throw new ServiceError('internal_error', error.message);
    return { id: (data as { id: string }).id };
  }

  /**
   * AI Shelf Scan v1 — marks a scan confirmed when the user has
   * reviewed + saved the proposed counts. confirmed_at + confirmed_by
   * are filled in via the existing RLS policy (created_by or
   * manager+).
   */
  async markAiScanConfirmed(scanId: string): Promise<void> {
    assertModuleEnabled(this.ctx, 'ai_shelf_scan');
    assertPermission(this.ctx, 'stock:adjust');
    const { data, error } = await this.ctx.supabase
      .from('cycle_count_ai_scans')
      .update({
        confirmed_at: new Date().toISOString(),
        confirmed_by: this.ctx.userId,
      })
      // Filtered to THIS organization (S41), like every write named by a
      // row id: only the app knows which organization is active.
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', scanId)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) {
      throw new ServiceError(
        'not_found',
        'Scan not found or no longer editable.',
      );
    }
  }

  /** Clears a previously-recorded count for a line so the user can recount.
   *  The DB trigger (0339) restores expected_quantity to expected_at_start,
   *  so the line reads as it did at session start until recounted, and (0369)
   *  forgets the line's capture time and baseline, so the recount is measured
   *  on its own. */
  async clearCount(input: { cycleCountId: string; lineId: string }): Promise<void> {
    assertModuleEnabled(this.ctx, 'cycle_counts');
    assertPermission(this.ctx, 'stock:adjust');
    await this.assertSessionAccess(input.cycleCountId);
    await this.assertAssignee(input.cycleCountId);
    const { data, error } = await this.ctx.supabase
      .from('cycle_count_lines')
      .update({
        counted_quantity: null,
        reason: null,
        notes: null,
        counted_by: null,
        counted_at: null,
      })
      .eq('cycle_count_id', input.cycleCountId)
      .eq('id', input.lineId)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) {
      throw new ServiceError(
        'not_found',
        'Line not found or no longer editable. Reload the count.',
      );
    }
  }

  /** Cancels the session without posting any adjustments. */
  async cancel(id: string): Promise<void> {
    assertModuleEnabled(this.ctx, 'cycle_counts');
    // The cycle_counts UPDATE RLS requires manager-level access. Gate on the
    // SAME permission assign() uses so a staff caller gets a clean `forbidden`
    // BEFORE the DB round-trip instead of the misleading "no longer open"
    // conflict the RLS-blocked update would otherwise produce. Keep stock:adjust
    // too as the established floor for cycle-count mutations.
    assertPermission(this.ctx, 'cycle_counts:assign');
    assertPermission(this.ctx, 'stock:adjust');
    // Manager or above: the UPDATE policy's floor, which cycle_counts:assign
    // alone does not guarantee (an override can grant it lower). The same
    // predicate hides Cancel on the web page and the phone.
    if (
      !cycleCountCloseGate({
        role: this.ctx.role,
        canAdjust: can(this.ctx, 'stock:adjust'),
        canAssign: can(this.ctx, 'cycle_counts:assign'),
      }).canCancel
    ) {
      throw new ServiceError('forbidden', CYCLE_COUNT_CANCEL_MANAGER_ONLY_COPY, { reason: 'manager_cancels' });
    }
    await this.assertSessionAccess(id);
    // Use .select().maybeSingle() so a stale page (someone else
    // posted/canceled it first) returns a clean conflict instead of
    // silently succeeding. The status filter on the update ensures we
    // only flip an in_progress row.
    const nowIso = new Date().toISOString();
    const { data, error } = await this.ctx.supabase
      .from('cycle_counts')
      .update({
        status: 'canceled',
        canceled_by: this.ctx.userId,
        canceled_at: nowIso,
      })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .eq('status', 'in_progress')
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) {
      throw new ServiceError(
        'conflict',
        'This cycle count is no longer open. Reload to see the latest status.',
      );
    }
    // The count is closed. An Exception Center occurrence linked to it as its
    // recount (F1-2) is re-checked by the next sync; schedule that sync to
    // run AFTER the response, only now that the cancel has landed. Nothing
    // here waits for it (owner decision F1 Q9).
    scheduleExceptionSync(this.ctx.organizationId, 'cycle_count.cancel');
    await audit(
      {
        event: 'cycle_count.canceled',
        entityType: 'cycle_count',
        entityId: id,
        extra: { canceled_at: nowIso },
      },
      this.ctx,
    );
  }

  /**
   * Adds a note to a COMPLETED or CANCELED count (append-only: the text
   * already there is never edited or removed).
   *
   * WHO: the gate that lets a person record a counted line (recordCount):
   * the cycle_counts module, stock:adjust, and assertSessionAccess (write
   * access to the count's warehouse); plus the count's read scope. The
   * assignee lock does not apply: a closed count has no one counting.
   *
   * WHY THE ADMIN CLIENT: tg_cycle_counts_status_guard (0368) refuses every
   * UPDATE of a closed count made as `authenticated`, so the member's own
   * client cannot write it. Only AFTER every check above has run with the
   * member's context, one row is updated (id AND organization_id AND status
   * closed), only `notes`, compare-and-swap on updated_at so two people
   * adding at once never overwrite each other (one retry, then a conflict).
   * The stamp's name and time come from the server, never from the caller.
   */
  async addNote(id: string, text: string): Promise<{ notes: string }> {
    assertModuleEnabled(this.ctx, 'cycle_counts');
    assertPermission(this.ctx, 'stock:adjust');
    // Blank lines inside a note are folded to single line breaks: a blank line
    // is what separates one stamped note from the next, so a note can never
    // be read as two.
    const body = (text ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/\n{2,}/g, '\n')
      .trim();
    if (body.length < 1) throw new ServiceError('validation_error', 'Write a note first.');
    if (body.length > CYCLE_COUNT_NOTE_MAX) {
      throw new ServiceError(
        'validation_error',
        `A note can be at most ${CYCLE_COUNT_NOTE_MAX} characters.`,
      );
    }
    const { data: header, error: hErr } = await this.ctx.supabase
      .from('cycle_counts')
      .select('id, warehouse_id, assigned_to, status')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (hErr) throw new ServiceError('internal_error', hErr.message);
    if (!header) throw new ServiceError('not_found', 'Cycle count not found.');
    const h = header as unknown as Pick<CycleCountRow, 'warehouse_id' | 'assigned_to' | 'status'>;
    await this.assertMayRead(h);
    if (h.status !== 'completed' && h.status !== 'canceled') {
      throw new ServiceError(
        'conflict',
        'Notes are added here once a count is completed or canceled.',
      );
    }
    await this.assertSessionAccess(id);

    const stamp = await this.noteStamp();
    const admin = createAdminClient();
    for (let attempt = 0; attempt < 2; attempt++) {
      // The current text, read on every try, so a retry builds on what the
      // other person just wrote.
      const { data: cur, error: cErr } = await admin
        .from('cycle_counts')
        .select('notes, updated_at')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', id)
        .in('status', ['completed', 'canceled'])
        .maybeSingle();
      if (cErr) throw new ServiceError('internal_error', cErr.message);
      if (!cur) throw new ServiceError('not_found', 'Cycle count not found.');
      const prev = (cur as { notes: string | null; updated_at: string }).notes ?? '';
      const next = `${prev}${prev ? '\n\n' : ''}[${stamp}] ${body}`;
      if (next.length > CYCLE_COUNT_NOTES_TOTAL_MAX) {
        throw new ServiceError(
          'validation_error',
          'This count has too many notes to add another. Start a new count to keep going.',
        );
      }
      const { data: updated, error: uErr } = await admin
        .from('cycle_counts')
        .update({ notes: next })
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', id)
        .in('status', ['completed', 'canceled'])
        .eq('updated_at', (cur as { updated_at: string }).updated_at)
        .select('id')
        .maybeSingle();
      if (uErr) throw new ServiceError('internal_error', uErr.message);
      if (updated) {
        await audit(
          {
            event: 'cycle_count.note_added',
            entityType: 'cycle_count',
            entityId: id,
            extra: { length: body.length, status: h.status },
          },
          this.ctx,
        );
        return { notes: next };
      }
    }
    throw new ServiceError(
      'conflict',
      'Someone else added a note at the same moment. Reload to see it, then add yours again.',
    );
  }

  /** "Dec 1, 2026, 12:05 PM PST · Full Name": the organization's own time and
   *  the member's name, both from the server. */
  private async noteStamp(): Promise<string> {
    const [{ data: profile }, tz] = await Promise.all([
      this.ctx.supabase
        .from('user_profiles')
        .select('full_name, email')
        .eq('id', this.ctx.userId)
        .maybeSingle(),
      getCachedOrgTimezone(this.ctx.organizationId).catch(() => null),
    ]);
    const p = profile as { full_name: string | null; email: string | null } | null;
    const who = p?.full_name?.trim() || p?.email?.trim() || 'A team member';
    const when = formatOrgDateTime(
      new Date(),
      {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      },
      resolveOrgTimezone(tz),
    );
    return `${when} · ${who}`;
  }

  /**
   * Posts every counted line as an adjust-type stock_movement (only when
   * variance != 0), updates inventory_items.quantity_on_hand, flips the
   * session to 'completed'. Atomic via the post_cycle_count RPC.
   *
   * Variance semantics (0339): a line's expected_quantity is rebased to the
   * live system quantity at the moment it is counted (DB trigger on
   * recordCount/clearCount), and the RPC applies counted - expected ON TOP
   * OF the live quantity at post time. Stock that moved before the count is
   * already in the counted number; stock that moved after is preserved; the
   * movement row's previous_quantity chains from the ledger.
   */
  async post(id: string): Promise<CycleCountRow> {
    assertModuleEnabled(this.ctx, 'cycle_counts');
    assertPermission(this.ctx, 'stock:adjust');
    // Manager or above (F1-2's Post/Cancel fix). ledger.post_cycle_count
    // refuses anyone below manager, and a staff caller's refusal arrives as
    // "not found" (its FOR UPDATE runs under the manager-only UPDATE policy),
    // so staff who tapped Post were told the count did not exist. The same
    // predicate hides Post from them on the web page and the phone.
    if (
      !cycleCountCloseGate({
        role: this.ctx.role,
        canAdjust: can(this.ctx, 'stock:adjust'),
        canAssign: can(this.ctx, 'cycle_counts:assign'),
      }).canPost
    ) {
      throw new ServiceError('forbidden', CYCLE_COUNT_POST_MANAGER_ONLY_COPY, { reason: 'manager_posts' });
    }
    await this.assertSessionAccess(id);
    const { data, error } = await this.ctx.supabase.rpc('post_cycle_count', {
      p_cycle_count_id: id,
    });
    if (error) {
      // Map stable PG raise codes to user-friendly ServiceErrors.
      // post_cycle_count emits: cycle_count_not_found, cycle_count_not_open,
      // forbidden, item_out_of_scope (v2 0079), cycle_count_stale_line,
      // cycle_count_negative_result (v4 0339), cycle_count_location_out_of_org
      // and cycle_count_location_out_of_scope (0342/0343), and
      // cycle_count_line_superseded (0369, with DETAIL superseded_lines=<n>).
      // 0395: and forbidden with hint permission (the wrapper asks
      // stock:adjust, as assertPermission above does), mapped first.
      throw dbGuardRefusal(error, 'count_post') ?? mapPostCycleCountError(error.message, error.details);
    }
    // The RPC has committed the variance adjustments. The Items/Books views
    // must drop their cached quantities here, not in a caller: the phone posts
    // through /api/v1/cycle-counts/[id]/post, which never invalidated, so a
    // count posted on the floor left the web Items list showing pre-count
    // quantities to every manager for up to the 60s TTL.
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'cycle_count.post');
    // The post corrected stock, so Exception Center conditions may have
    // cleared (or appeared). Schedule a forced sync to run AFTER the
    // response, only now that the RPC committed; the web action and the
    // phone's /api/v1 route both come through here. The caller never waits
    // for it (owner decision F1 Q9), and a sync failure is reported by the
    // sync, never raised here.
    scheduleExceptionSync(this.ctx.organizationId, 'cycle_count.post');
    await audit(
      {
        event: 'cycle_count.posted',
        entityType: 'cycle_count',
        entityId: id,
      },
      this.ctx,
    );
    void dispatchEvent(this.ctx.organizationId, 'cycle_count.completed', { id });
    return data as unknown as CycleCountRow;
  }
}
