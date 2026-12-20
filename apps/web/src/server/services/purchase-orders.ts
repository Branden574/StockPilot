import 'server-only';

import { z } from 'zod';

import { assertWarehouseAccess, ForbiddenError, getWarehouseAccess } from '@/lib/auth/warehouse';
import { reportError } from '@/lib/error-reporter';
import { OVERDUE_PO_STATUSES } from '@/lib/purchase-orders/tabs';
import { createAdminClient } from '@/lib/supabase/admin';
import { mapWithConcurrency } from '@/lib/supabase/in-filter';
import { RowFailures } from '@/server/lib/action-error-result';
import { purchaseOrderOrderedPayload } from '@/server/lib/export-event-payloads';
import { noticeAudience, PURCHASE_ORDER_NOTICE_AUDIENCE } from '@/server/lib/notice-audience';
import { publishOutboxEvent } from '@/server/lib/outbox-events';
import { createNotification } from './notifications';

import { assertModuleEnabled, assertPermission, ServiceError, withContext, type ServiceContext } from './context';
import { keepAlive } from './lib/defer';
import {
  planAutoReorder,
  shouldAutoSend,
  type AutoReorderCandidate,
  type AutoReorderSettings,
} from './auto-reorder';
import {
  fetchAllRowsByIds,
  rawErrorText,
  reportDegradedRead,
  writeInIdBatches,
} from './lib/fetch-by-ids';
import { invalidateInventoryListAfterWrite } from './lib/inventory-list-cache';
import { fetchAllRowsKeyset } from './lib/keyset-rows';
import { ListReadError } from './lib/list-rows';
import { PAGE_SIZE } from './lib/paginate';
import { whereOrderableItem, whereReorderCandidate } from './lib/orderable-items';
import { orgTimeZoneFor } from './lib/org-time-zone';
import { fetchAllRows } from './lib/paginate';
import { postgrestErrorText } from './lib/postgrest-error';
import { audit, auditMany } from './audit';
import { dispatchEvent } from './integration-events';
import { ItemImagesService } from './item-images';
import { InventoryService } from './inventory';
import {
  createItemSchema,
  formatLimit,
  isManagerOrAbove,
  MAX_PO_LINES,
  ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY,
  pastExpectedDayCutoff,
} from '@stockpilot/core';

/** Notifications created at once by one fan-out (maintenance-notify.ts uses
 *  the same number for the same reason). */
const PO_NOTIFY_CONCURRENCY = 6;

/**
 * The PO states in which an item is still "on order": a draft (it will be
 * sent), and every state that still expects goods. An item on a PO in one of
 * these is not drafted again by the reorder paths. Received and cancelled POs
 * do not count.
 */
const OPEN_PO_STATUSES = ['draft', 'expected_inbound', 'ordered', 'partially_received'] as const;

/** Rows per open-PO read page: PostgREST's max_rows (supabase/config.toml). */
const OPEN_PO_PAGE_SIZE = 1000;

/** One line as save_purchase_order_draft (0366) takes it. */
type SaveDraftLine = { itemId: string; quantityOrdered: number; unitCost: number };

/** What save_purchase_order_draft returns. `id` is null only for a reorder
 *  draft whose every line was already on an open PO (nothing written). */
type SavedDraft = {
  id: string | null;
  stamped: number;
  stampError: string | null;
  /** Items left off because they are already on an open PO (reorder only). */
  skippedItemIds: string[];
};

/**
 * A change to a purchase order the caller may read but not write: its
 * destination is in a warehouse where their access is view only. Below
 * manager only a viewer reaches it (staff read and write the same
 * warehouses), so it says so.
 */
const PO_VIEW_ONLY_COPY =
  "Your warehouse access is view only, so you can't change this purchase order.";

/** The warehouse of a purchase order's destination, as get() embeds it. */
function destinationWarehouseOf(po: unknown): string | null {
  const dest = (po as { destination?: unknown }).destination;
  const destRow = Array.isArray(dest) ? dest[0] : dest;
  return (destRow as { warehouse_id?: string | null } | null | undefined)?.warehouse_id ?? null;
}

/** The unique index on a live PO's number (cancelled POs excepted). */
const PO_NUMBER_INDEX = 'purchase_orders_org_ponumber_active_key';
const PO_NUMBER_TAKEN = 'po_number_taken';

function isPoNumberTaken(e: unknown): boolean {
  return e instanceof ServiceError && e.code === 'conflict' && e.details?.reason === PO_NUMBER_TAKEN;
}

/**
 * details.reason of a CREATE whose save may have committed although it did
 * not answer with a purchase order: the request itself failed (a lost or
 * timed-out connection, a gateway answer; no SQLSTATE), or the answer carried
 * no id. A refusal the database raised carries its SQLSTATE and wrote
 * nothing (the save is one transaction), so it is never marked. The details
 * also carry the number the save was sent with (`poNumber`). Only on an
 * internal_error, whose details never leave the server.
 */
const SAVE_ANSWER_UNREADABLE = 'save_answer_unreadable';

/** An error the database itself raised: a five-character SQLSTATE. PostgREST's
 *  own codes (PGRST000, a connection it lost) and a failed request (no code)
 *  are not. */
function isDatabaseRaised(code: string | undefined | null): boolean {
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code);
}

/** The number of a create whose answer was lost or unreadable, else null. */
function unreadableSaveNumber(e: unknown): string | null {
  if (!(e instanceof ServiceError) || e.code !== 'internal_error') return null;
  if (e.details?.reason !== SAVE_ANSWER_UNREADABLE) return null;
  const number = e.details.poNumber;
  return typeof number === 'string' && number ? number : null;
}

/** resolveDestinationWarehouseId's refusals of a destination, by reason. */
const DESTINATION_DELETED = 'destination_deleted';
const DESTINATION_NO_WAREHOUSE = 'destination_no_warehouse';

/**
 * The destination a save refused (resolveDestinationWarehouseId): deleted, or
 * linked to no warehouse, with the location's name as it read it (null when
 * it has none); null when `e` is any other error. The recurring run says a
 * template's refused destination in the template's words with this.
 */
export function refusedDestination(
  e: unknown,
): { why: 'deleted' | 'no_warehouse'; locationName: string | null } | null {
  if (!(e instanceof ServiceError)) return null;
  const reason = e.details?.reason;
  if (reason !== DESTINATION_DELETED && reason !== DESTINATION_NO_WAREHOUSE) return null;
  const name = e.details?.locationName;
  return {
    why: reason === DESTINATION_DELETED ? 'deleted' : 'no_warehouse',
    locationName: typeof name === 'string' && name.trim() ? name.trim() : null,
  };
}

/** The refusal of a deleted destination, by name: the save's and the order's. */
function deletedDestinationError(rawName: string | null | undefined): ServiceError {
  const locationName = (rawName ?? '').trim() || null;
  return new ServiceError(
    'validation_error',
    `${locationName ? `"${locationName}"` : 'The destination location'} was deleted, so a purchase order can't go there. Choose another destination.`,
    { reason: DESTINATION_DELETED, locationName },
  );
}

/** refusedDestination, for a deleted destination only. */
export function refusedDeletedDestination(e: unknown): { locationName: string | null } | null {
  const refused = refusedDestination(e);
  return refused?.why === 'deleted' ? { locationName: refused.locationName } : null;
}

/**
 * Map a save_purchase_order_draft error onto a ServiceError. The function
 * marks its own refusals with a hint (0366 header); a PO number taken by
 * another PO surfaces as the unique index's 23505. Anything else (an RLS or
 * guard refusal, a lost connection) stays an internal error, as the direct
 * writes it replaces reported it.
 *
 * Mapped by hint, never by SQLSTATE: po_not_draft is 55000. A function must
 * never raise 40001 for a refusal (PostgREST < 16 re-runs the transaction
 * forever, so the request never answers; 0367 guards the class), so no 40001
 * reaches this function from the save.
 */
function saveDraftRpcError(err: { message?: string; code?: string; hint?: string | null }): ServiceError {
  const message = err.message ?? '';
  if (err.code === '23505') {
    // details.reason marks the PO-number index, so an auto-drawn number can
    // be drawn again (createDraftPo); any other unique violation is not.
    return new ServiceError(
      'conflict',
      'That PO number is already in use.',
      message.includes(PO_NUMBER_INDEX) ? { reason: PO_NUMBER_TAKEN } : undefined,
    );
  }
  switch (err.hint) {
    case 'po_not_draft':
      return new ServiceError(
        'conflict',
        'This purchase order is no longer a draft (it may have just been ordered).',
      );
    case 'po_not_found':
      return new ServiceError('not_found', 'Purchase order not found');
    case 'po_lines_required':
      return new ServiceError('validation_error', 'Add at least one line item');
    case 'po_line_invalid':
    case 'po_invalid':
    case 'po_not_in_org':
      return new ServiceError('validation_error', message);
    // A kit's pre-assembled stock or a deleted item on a line (0366). The
    // database message names the item when the caller can see it; the
    // fallback says the same without the name.
    case 'po_line_bundle':
      return new ServiceError(
        'validation_error',
        message ||
          "A pre-assembled kit can't be ordered on a purchase order. Kits are built from their components, so order the components instead.",
      );
    case 'po_line_deleted':
      return new ServiceError(
        'validation_error',
        message ||
          "An item on this purchase order was deleted, so it can't be ordered. Remove it from the purchase order and save again.",
      );
    default:
      break;
  }
  // A deadlock or a lock wait the database gave up on. The save locks the
  // header and then the lines; a direct DELETE of the same draft's lines (the
  // editor before 0366, still served to old tabs for up to 12 h by Vercel
  // skew protection, or a raw API call) locks them the other way round, and
  // Postgres aborts one of the two (40P01; PostgREST does not retry it). The
  // whole call rolled back, so trying again is safe.
  if (err.code === '40P01' || err.code === '55P03') {
    return new ServiceError(
      'conflict',
      'This purchase order was changed at the same time. Reload it and try again.',
    );
  }
  return new ServiceError('internal_error', message || 'Could not save the purchase order.');
}

const TOO_MANY_PO_LINES = `A purchase order can have at most ${formatLimit(MAX_PO_LINES)} lines.`;

const lineInputSchema = z
  .object({
    itemId: z.string().uuid().optional(),
    newItemName: z.string().trim().min(1).max(200).optional(),
    quantityOrdered: z.coerce.number().positive(),
    unitCost: z.coerce.number().nonnegative(),
  })
  .refine(
    (l) => Boolean(l.itemId) !== Boolean(l.newItemName),
    {
      message: 'Each line must have exactly one of itemId or newItemName (not both, not neither)',
    },
  );

export const createPoSchema = z.object({
  supplierId: z.string().uuid().nullable().optional(),
  destinationLocationId: z.string().uuid().nullable().optional(),
  /** Bill-to charter rendered on the PO PDF. Distinct from item ownership. */
  charterId: z.string().uuid().nullable().optional(),
  expectedAt: z.string().datetime().nullable().optional(),
  notes: z.string().max(2000).optional(),
  poNumber: z.string().trim().min(1).max(64).optional(),
  lines: z
    .array(lineInputSchema)
    .min(1, 'Add at least one line item')
    .max(MAX_PO_LINES, TOO_MANY_PO_LINES),
});
export type CreatePoInput = z.infer<typeof createPoSchema>;

export const updatePoStatusSchema = z.object({
  status: z.enum(['draft', 'ordered', 'cancelled']),
});

export const receivePoSchema = z.object({
  lines: z
    .array(z.object({ lineId: z.string().uuid(), quantity: z.coerce.number().nonnegative() }))
    .min(1)
    .max(MAX_PO_LINES, TOO_MANY_PO_LINES),
  notes: z.string().max(2000).optional(),
});
export type ReceivePoInput = z.infer<typeof receivePoSchema>;

/** Aggregates for the PO index header + stat cards (purchase_orders_stats). */
export interface PoListStats {
  totalCount: number;
  totalValue: number;
  openCount: number;
  committedValue: number;
  openSupplierCount: number;
  inboundCount: number;
  nextEtaPoNumber: string | null;
  nextEtaExpectedAt: string | null;
  /** Fractional days — the page rounds for display (Math.round parity). */
  avgLeadDays: number | null;
}

const EMPTY_PO_LIST_STATS: PoListStats = {
  totalCount: 0,
  totalValue: 0,
  openCount: 0,
  committedValue: 0,
  openSupplierCount: 0,
  inboundCount: 0,
  nextEtaPoNumber: null,
  nextEtaExpectedAt: null,
  avgLeadDays: null,
};

/** One purchase_orders_page RPC row (filtered_count repeats per row). */
interface PoPageRpcRow {
  id: string;
  po_number: string;
  status: string;
  supplier_id: string | null;
  destination_location_id: string | null;
  expected_at: string | null;
  ordered_at: string | null;
  received_at: string | null;
  total: number;
  created_at: string;
  updated_at: string;
  line_count: number;
  filtered_count: number;
}

/** One PO index table row — the RPC row minus the window count. */
export type PoPageRow = Omit<PoPageRpcRow, 'filtered_count'>;

/**
 * Every status that COMMITS spend / creates a receivable PO — i.e. a
 * transition OUT of 'draft' that a spend control must clear. The canonical
 * placement is 'ordered', but 'expected_inbound' and 'partially_received' are
 * equally receivable, and 'received' additionally fabricates a fully-received
 * PO (no receipts, no stock movements). The action's TS union is compile-time
 * only, so a forged call can carry any of these; each must clear the approval
 * threshold. 'draft' (de-commit) and 'cancelled' (terminal) are NOT here — they
 * stay open to any purchase_orders:manage holder.
 */
export const SPEND_COMMITTING_PO_STATUSES: ReadonlySet<string> = new Set([
  'ordered',
  'expected_inbound',
  'partially_received',
  'received',
]);

/**
 * PO approval threshold (Intacct-grade spend governance, no migration — lives
 * in the purchase_orders module's organization_modules.settings as
 * `approvalThresholdAmount`). When configured (> 0), a PO whose total is AT OR
 * ABOVE the threshold can only be committed by an owner or admin; managers keep
 * full draft/cancel rights at any size. Absent/0 = feature off (the default —
 * existing orgs are unaffected).
 *
 * Shared by the PO status transition (PurchaseOrdersService.updateStatus) AND
 * the PO-import approval (PoImportsService.approve) so the two spend-committing
 * paths can never drift — a threshold enforced on one but not the other is not
 * a threshold.
 *
 * FAIL CLOSED: a settings read error blocks the transition rather than silently
 * waiving governance (an approval gate that disappears on a transient DB error
 * is not a gate).
 */
export async function assertPoApprovalThreshold(
  ctx: ServiceContext,
  total: number,
): Promise<void> {
  if (ctx.role === 'owner' || ctx.role === 'admin') return;
  const { data, error } = await ctx.supabase
    .from('organization_modules')
    .select('settings')
    .eq('organization_id', ctx.organizationId)
    .eq('module_id', 'purchase_orders')
    .maybeSingle();
  if (error) throw new ServiceError('internal_error', error.message);
  const settings = ((data as { settings?: unknown } | null)?.settings ?? {}) as Record<
    string,
    unknown
  >;
  const raw = Number(settings.approvalThresholdAmount);
  const threshold = Number.isFinite(raw) && raw > 0 ? raw : null;
  if (threshold !== null && total >= threshold) {
    throw new ServiceError(
      'forbidden',
      `This purchase order ($${total.toLocaleString()}) meets the $${threshold.toLocaleString()} approval threshold — ask an owner or admin to place it.`,
    );
  }
}

export class PurchaseOrdersService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new PurchaseOrdersService(await withContext());
  }

  /**
   * Cheap count of receivable POs that are OVERDUE — used by the dashboard
   * "needs attention" hero to surface inbound deliveries that are late, and
   * by the Insights briefing (page and morning notification). Warehouse-scoped
   * via the destination location's warehouse, matching the same access rules
   * as `list()`. Returns 0 when the user has zero readable warehouses.
   *
   * OVERDUE (owner rule, 2026-10-06): the organization's current date is AFTER
   * the expected day. `expected_at` is a DAY stored as its midnight UTC, so the
   * old `expected_at < now` counted a purchase order expected Oct 10 from 5 PM
   * Pacific on Oct 9. The filter is the same rule as core isPastExpectedDay,
   * as an instant: `expected_at <` the organization's today at midnight UTC
   * (pastExpectedDayCutoff). The zone is read alongside the warehouse access.
   */
  async overdueCount(params: { warehouseId?: string } = {}): Promise<number> {
    const overdue = await this.overdueFilter(params, 'purchase-orders.overdue_count.org_timezone');
    if (overdue === null) return 0;

    const query = overdue.apply(
      this.ctx.supabase
        .from('purchase_orders')
        .select(`id, ${overdue.destEmbed}`, { count: 'exact', head: true }),
    );

    const { count, error } = await query;
    if (error) throw new ServiceError('internal_error', error.message);
    return count ?? 0;
  }

  /**
   * The overdue purchase orders themselves: the rows overdueCount counts, for
   * the purchase orders list's Overdue view (the dashboard's overdue line
   * links there; until 2026-10-11 the list had no such view and showed All).
   * The same filter as the count (overdueFilter), so the view lists exactly
   * what the dashboard counts for the same warehouse. Newest first, as the
   * list's other views, every row (paged past PostgREST's 1000-row cap), in
   * the list's row shape. `asOfDay` is the organization's day the rule was
   * applied on ("YYYY-MM-DD"), for the view to say; null when nothing can be
   * overdue for this caller (no readable warehouse, or the runtime cannot
   * name the day). A failed read throws (the page shows its retry banner).
   */
  async listOverdue(
    params: { warehouseId?: string } = {},
  ): Promise<{ rows: PoPageRow[]; asOfDay: string | null }> {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    const overdue = await this.overdueFilter(params, 'purchase-orders.list_overdue.org_timezone');
    if (overdue === null) return { rows: [], asOfDay: null };

    type OverdueRow = Omit<PoPageRow, 'line_count'> & {
      destination?: unknown;
      purchase_order_items?: Array<{ count: number }>;
    };
    const rows = await fetchAllRows<OverdueRow>(
      (from, to) =>
        overdue
          .apply(
            this.ctx.supabase
              .from('purchase_orders')
              .select(
                `id, po_number, status, supplier_id, destination_location_id, expected_at, ordered_at, received_at, total, created_at, updated_at, ${overdue.destEmbed}, purchase_order_items(count)`,
              ),
          )
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to) as unknown as PromiseLike<{
          data: OverdueRow[] | null;
          error: { message: string } | null;
        }>,
    );
    return {
      rows: rows.map(({ destination: _destination, purchase_order_items, ...row }) => ({
        ...row,
        line_count: Array.isArray(purchase_order_items) ? (purchase_order_items[0]?.count ?? 0) : 0,
      })),
      asOfDay: overdue.asOfDay,
    };
  }

  /**
   * THE overdue filter, once, for overdueCount and listOverdue: receivable
   * (ordered, in transit or partly received), with an expected date before
   * the organization's today at midnight UTC (pastExpectedDayCutoff, #338's
   * rule), in this organization, scoped by the destination's warehouse as
   * list() scopes (a warehouse-scoped member: their readable warehouses, the
   * header's pick ignored; an all-access member: the header's pick, if any).
   * Null when nothing can be overdue for this caller: no readable warehouse,
   * or the runtime cannot name the organization's day (nothing is called
   * overdue on a guess).
   */
  private async overdueFilter(
    params: { warehouseId?: string },
    timeZoneTag: string,
  ): Promise<{
    asOfDay: string;
    destEmbed: string;
    apply: <Q>(query: Q) => Q;
  } | null> {
    const [access, timeZone] = await Promise.all([
      getWarehouseAccess(this.ctx),
      orgTimeZoneFor(this.ctx, timeZoneTag),
    ]);
    if (!access.hasAllAccess && access.readableIds.length === 0) return null;
    const now = new Date();
    const cutoff = pastExpectedDayCutoff(now, timeZone);
    if (cutoff === null) return null;
    const needsScope = !access.hasAllAccess || !!params.warehouseId;
    const organizationId = this.ctx.organizationId;

    type Filters = {
      eq(column: string, value: string): Filters;
      in(column: string, values: readonly string[]): Filters;
      not(column: string, operator: string, value: null): Filters;
      lt(column: string, value: string): Filters;
    };
    // The destination's embed, for the count's and the list's select on
    // purchase_orders (inner when the rows are scoped by its warehouse).
    // postgrest-from: purchase_orders
    const destEmbed = needsScope
      ? 'destination:locations!destination_location_id!inner (warehouse_id)'
      : 'destination:locations!destination_location_id (warehouse_id)';
    return {
      asOfDay: cutoff.slice(0, 10),
      destEmbed,
      apply: <Q>(query: Q): Q => {
        let q = (query as unknown as Filters)
          .eq('organization_id', organizationId)
          .in('status', OVERDUE_PO_STATUSES)
          .not('expected_at', 'is', null)
          .lt('expected_at', cutoff);
        if (!access.hasAllAccess) {
          // in-list-bound: the caller's readable warehouses (an org's handful of sites)
          q = q.in('destination.warehouse_id', access.readableIds);
        } else if (params.warehouseId) {
          q = q.eq('destination.warehouse_id', params.warehouseId);
        }
        return q as unknown as Q;
      },
    };
  }

  async list(params: { warehouseId?: string } = {}) {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    const access = await getWarehouseAccess(this.ctx);

    // Scope by destination location's warehouse via inner-join when needed.
    const needsScope = !access.hasAllAccess || !!params.warehouseId;
    const destEmbed = needsScope
      ? 'destination:locations!destination_location_id!inner (warehouse_id)'
      : 'destination:locations!destination_location_id (warehouse_id)';

    if (!access.hasAllAccess && access.readableIds.length === 0) return [];

    type PoListRow = {
      id: string;
      po_number: string;
      status: string;
      supplier_id: string | null;
      destination_location_id: string | null;
      expected_at: string | null;
      ordered_at: string | null;
      received_at: string | null;
      total: number;
      created_at: string;
      updated_at: string;
      destination?: unknown;
      purchase_order_items?: Array<{ count: number }>;
    };

    // Paginate the FULL rowset rather than relying on PostgREST's 1000-row cap,
    // so the page's in-memory stat aggregation (open count, committed value,
    // lead time, …) stays accurate at any PO volume (repo rule: paginate every
    // aggregation SELECT). The stable secondary `.order('id')` is required for
    // window correctness. `purchase_order_items(count)` is an embedded
    // aggregate (RLS-scoped) giving the LINES column without an N+1;
    // `ordered_at`/`received_at` feed the placed/lead-time stats.
    const rows = await fetchAllRows<PoListRow>((from, to) => {
      let query = this.ctx.supabase
        .from('purchase_orders')
        .select(
          `id, po_number, status, supplier_id, destination_location_id, expected_at, ordered_at, received_at, total, created_at, updated_at, ${destEmbed}, purchase_order_items(count)`,
        )
        .eq('organization_id', this.ctx.organizationId);
      if (!access.hasAllAccess) {
        // in-list-bound: the caller's readable warehouses (an org's handful of sites)
        query = query.in('destination.warehouse_id', access.readableIds);
      } else if (params.warehouseId) {
        query = query.eq('destination.warehouse_id', params.warehouseId);
      }
      return query
        .order('created_at', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to) as unknown as PromiseLike<{
        data: PoListRow[] | null;
        error: { message: string } | null;
      }>;
    });

    // Normalize the embedded `purchase_order_items(count)` shape (PostgREST
    // returns `[{ count: N }]`) into a flat `line_count` number.
    return rows.map((row) => {
      const line_count = Array.isArray(row.purchase_order_items)
        ? (row.purchase_order_items[0]?.count ?? 0)
        : 0;
      return { ...row, line_count };
    });
  }

  /**
   * Maps the caller's warehouse situation onto the `p_warehouse_ids`
   * parameter the 0227 list RPCs take — EXACTLY the branch structure
   * list() applies via its `destination:locations` embed:
   *   • restricted user with zero readable warehouses → empty result,
   *     no query (list() returns [] the same way);
   *   • restricted user → their readableIds (the active warehouse
   *     view-filter is IGNORED for them, same as list());
   *   • all-access + view-filter → that single warehouse;
   *   • all-access, no filter → null (org-wide, left-join semantics).
   * The ids only ever NARROW: purchase_orders' RLS (purchase_orders_select
   * alone) already applies the read permission and, below manager, the
   * warehouse scope, so no id list can widen what the caller's own client
   * could already read. The web's rule stays the stricter one: it also hides
   * POs with no warehouse from a member limited to some warehouses.
   */
  private async warehouseScope(params: {
    warehouseId?: string;
  }): Promise<{ empty: boolean; ids: string[] | null }> {
    const access = await getWarehouseAccess(this.ctx);
    if (!access.hasAllAccess && access.readableIds.length === 0) {
      return { empty: true, ids: null };
    }
    if (!access.hasAllAccess) return { empty: false, ids: access.readableIds };
    if (params.warehouseId) return { empty: false, ids: [params.warehouseId] };
    return { empty: false, ids: null };
  }

  /**
   * Header + stat-card aggregates for the PO index — ONE set-based RPC
   * (purchase_orders_stats, migration 0227) over the warehouse-scoped
   * full list, replacing the page's JS roll-up over a fetchAllRows dump
   * of every org PO. Tab/search never affect these figures (parity with
   * the page, which computed them from the unfiltered list). SECURITY:
   * the RPC is SECURITY INVOKER and runs on the USER client, so
   * purchase_orders RLS (org membership) binds inside it — a cross-org
   * org id aggregates zero rows.
   *
   * `avgLeadDays` is returned UNROUNDED (may be fractional); the page
   * keeps its own Math.round so the displayed math is unchanged.
   */
  async listStats(params: { warehouseId?: string } = {}): Promise<PoListStats> {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    const scope = await this.warehouseScope(params);
    if (scope.empty) return EMPTY_PO_LIST_STATS;

    const { data, error } = await this.ctx.supabase.rpc('purchase_orders_stats', {
      p_organization_id: this.ctx.organizationId,
      p_warehouse_ids: scope.ids,
    });
    if (error) throw new ServiceError('internal_error', error.message);
    const row = (Array.isArray(data) ? data[0] : data) as
      | {
          total_count: number | string | null;
          total_value: number | string | null;
          open_count: number | string | null;
          committed_value: number | string | null;
          open_supplier_count: number | string | null;
          inbound_count: number | string | null;
          next_eta_po_number: string | null;
          next_eta_expected_at: string | null;
          avg_lead_days: number | string | null;
        }
      | null
      | undefined;
    return {
      totalCount: Number(row?.total_count ?? 0),
      totalValue: Number(row?.total_value ?? 0),
      openCount: Number(row?.open_count ?? 0),
      committedValue: Number(row?.committed_value ?? 0),
      openSupplierCount: Number(row?.open_supplier_count ?? 0),
      inboundCount: Number(row?.inbound_count ?? 0),
      nextEtaPoNumber: row?.next_eta_po_number ?? null,
      nextEtaExpectedAt: row?.next_eta_expected_at ?? null,
      avgLeadDays: row?.avg_lead_days == null ? null : Number(row.avg_lead_days),
    };
  }

  /**
   * ONE server-side page of the PO index table (purchase_orders_page,
   * migration 0227): tab statuses + q (po_number OR the rendered
   * supplier label, with %/_/\ treated literally like the old JS
   * .includes) + the same warehouse scoping and created_at DESC / id ASC
   * ordering list() had, but only `perPage` rows leave the database —
   * the page no longer dumps and renders every org PO. `total` is the
   * FILTERED set size (never clamped — it's a window count in SQL).
   *
   * When a stale deep link lands past the last page, the empty window
   * carries no window-count row, so a one-row probe at offset 0 recovers
   * the true total (rare path; keeps "Showing X–Y of N" honest instead
   * of misreporting "no matches").
   */
  async listPage(params: {
    warehouseId?: string;
    statuses?: readonly string[] | null;
    q?: string;
    page: number;
    perPage: number;
  }): Promise<{ rows: PoPageRow[]; total: number }> {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    const scope = await this.warehouseScope(params);
    if (scope.empty) return { rows: [], total: 0 };

    const perPage = Math.max(1, Math.floor(params.perPage));
    const page = Math.max(1, Math.floor(params.page));
    const q = (params.q ?? '').trim();
    const rpcArgs = {
      p_organization_id: this.ctx.organizationId,
      p_warehouse_ids: scope.ids,
      p_statuses: params.statuses && params.statuses.length > 0 ? [...params.statuses] : null,
      p_q: q || null,
    };

    const { data, error } = await this.ctx.supabase.rpc('purchase_orders_page', {
      ...rpcArgs,
      p_limit: perPage,
      p_offset: (page - 1) * perPage,
    });
    if (error) throw new ServiceError('internal_error', error.message);
    const raw = (data ?? []) as PoPageRpcRow[];

    let total = raw.length > 0 ? Number(raw[0]!.filtered_count ?? 0) : 0;
    if (raw.length === 0 && page > 1) {
      const probe = await this.ctx.supabase.rpc('purchase_orders_page', {
        ...rpcArgs,
        p_limit: 1,
        p_offset: 0,
      });
      if (probe.error) throw new ServiceError('internal_error', probe.error.message);
      const probeRows = (probe.data ?? []) as PoPageRpcRow[];
      total = probeRows.length > 0 ? Number(probeRows[0]!.filtered_count ?? 0) : 0;
    }

    return {
      rows: raw.map(({ filtered_count: _filtered, ...row }) => ({
        ...row,
        line_count: Number(row.line_count ?? 0),
      })),
      total,
    };
  }

  /**
   * EVERY line of one purchase order. The data API answers at most 1,000 rows
   * to one read (max_rows, supabase/config.toml), and this read used to ask
   * once and ignore its error: an order of 1,001 or more lines showed 1,000 of
   * them on the detail page and the PDF, and the edit page saved the draft
   * back from that list, which deletes the rest (save_purchase_order_draft
   * replaces every line).
   *
   * An order that fits (fewer than 1,000 lines) is read once, exactly as
   * before. A full first answer may be cut, so the order is then read again
   * page by page, keyset on the line's id (the table's primary key; it has no
   * line number). A failed read, or a page that is not a list, is an error,
   * never a short list shown as the whole order.
   */
  private async readAllLines(id: string): Promise<Array<Record<string, unknown>>> {
    const columns = 'id, item_id, quantity_ordered, quantity_received, unit_cost, line_total';
    const base = () =>
      this.ctx.supabase
        .from('purchase_order_items')
        .select(columns)
        .eq('purchase_order_id', id)
        .eq('organization_id', this.ctx.organizationId);
    const first = await base();
    if (first.error) throw new ServiceError('internal_error', postgrestErrorText(first.error, first));
    if (!Array.isArray(first.data)) {
      throw new ServiceError(
        'internal_error',
        new ListReadError('purchase_order_items', first.status ?? null).message,
      );
    }
    if (first.data.length < PAGE_SIZE) return first.data as unknown as Array<Record<string, unknown>>;
    return fetchAllRowsKeyset<Record<string, unknown>>(
      'id',
      (after) => {
        const q = base();
        return (after === null ? q : q.gt('id', after)).order('id', { ascending: true }).limit(PAGE_SIZE);
      },
      'purchase_order_items',
    ) as Promise<Array<Record<string, unknown>>>;
  }

  /**
   * The purchase order's header row, with every check get() makes (module,
   * read permission, organization, warehouse access) and none of its lines.
   * For a caller that changes or checks the header (rename, notes, status,
   * the edit pre-check): it has no use for the lines, and a failed or very
   * large lines read must not stop a rename.
   */
  private async getHeader(id: string) {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    // Permission gate — `get()` is reused by the detail page, the PDF
    // route, and bulk actions, so the cheapest place to enforce read is
    // here. RLS would also keep the row hidden, but an explicit check
    // returns a clear `forbidden` instead of a confusing `not_found`.
    assertPermission(this.ctx, 'purchase_orders:read');
    const { data: po, error } = await this.ctx.supabase
      .from('purchase_orders')
      .select('*, destination:locations!destination_location_id (warehouse_id)')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!po) throw new ServiceError('not_found', 'Purchase order not found');

    const wh = destinationWarehouseOf(po);
    if (wh) {
      const access = await getWarehouseAccess(this.ctx);
      if (!access.hasAllAccess && !access.readableIds.includes(wh)) {
        throw new ServiceError('not_found', 'Purchase order not found');
      }
    }

    return po;
  }

  async get(id: string) {
    const po = await this.getHeader(id);
    const lines = await this.readAllLines(id);

    // Keep the raw row shape (callers downstream — detail page, PDF
    // route — read snake_case fields off these lines), and tack
    // `imageUrl` on as an extra. Casting to the explicit row shape so
    // TypeScript doesn't collapse the union when we spread.
    type RawLine = {
      id: string;
      item_id: string | null;
      quantity_ordered: number;
      quantity_received: number;
      unit_cost: number;
      line_total: number;
    };
    const rawLines = lines as RawLine[];

    // Batch-fetch primary thumbnails for the line items so the detail
    // page can render real photos. Single `item_images IN (...)` +
    // one `createSignedUrls` call. Skipped when there are no lines.
    const lineItemIds = rawLines
      .map((l) => l.item_id)
      .filter((id): id is string => Boolean(id));
    // Thumb for the small line-table tile + master for the sharp hover
    // preview — the tile used to download the 2048px master into a 40px cell.
    const imageMap =
      lineItemIds.length > 0
        ? await new ItemImagesService(this.ctx).primaryImagesWithThumbsForItems(lineItemIds)
        : new Map<string, { url: string; thumbUrl: string | null; lqip: string | null }>();

    const linesWithImages: Array<
      RawLine & { imageUrl: string | null; previewUrl: string | null }
    > = rawLines.map((l) => {
      const img = l.item_id ? imageMap.get(l.item_id) : undefined;
      return {
        ...l,
        imageUrl: img ? (img.thumbUrl ?? img.url) : null,
        previewUrl: img ? img.url : null,
      };
    });

    return { po, lines: linesWithImages };
  }

  /**
   * A change to an existing purchase order needs write access to the warehouse
   * of its destination, as the database's purchase order update policy asks
   * (user_can_access_warehouse 'write': managers and above, and staff assigned
   * to it, never a viewer). get() asks read access only, which a viewer has in
   * the warehouses they are assigned to, so this refuses a viewer's change
   * here, in words, before anything is written. No destination, or a place in
   * no warehouse, stays open, as in the database. Called with get()'s row by
   * updateStatus, updateNotes, renamePoNumber and update.
   */
  private async assertPoWritable(po: unknown): Promise<void> {
    const wh = destinationWarehouseOf(po);
    // Managers and above write in every warehouse: the role is the whole rule
    // (getWarehouseAccess), so they skip the access read.
    if (!wh || isManagerOrAbove(this.ctx.role)) return;
    try {
      await assertWarehouseAccess(wh, 'write', this.ctx);
    } catch (e) {
      if (!(e instanceof ForbiddenError)) throw e;
      // A failed read of the caller's own access is not a scope: it claims none.
      if (e.accessUnreadable) {
        throw new ServiceError('conflict', ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY, {
          reason: 'failed',
          retryable: true,
        });
      }
      throw new ServiceError('forbidden', PO_VIEW_ONLY_COPY);
    }
  }

  /**
   * Resolves the warehouse a PO's destination location belongs to, enforcing
   * write access. Throws a clear validation error when the location is missing
   * or — critically — has no warehouse_id. A warehouse-less destination makes
   * the PO impossible to receive against (received stock has nowhere to post):
   * the detail page silently hides the Receive button AND the "set destination"
   * recovery card (which only fires when destination is null), stranding the PO
   * in a dead-end. Rejecting it at write time keeps that state from ever forming.
   *
   * A DELETED location is refused too, by name (small fixes slice 8). Deleted
   * locations stay readable and the database checks only the organization
   * (save_purchase_order_draft, location_in_org), so until 2026-10-11 a
   * purchase order could be saved to one, and a recurring template whose
   * destination was deleted after it was saved created purchase orders to a
   * place that no longer exists, every period. The refusal carries
   * `details.reason = 'destination_deleted'` (and the name), which is how the
   * recurring run tells it apart from other refusals and says it in the
   * template's words (refusedDeletedDestination; RecurringPoTemplatesService.
   * runDueTemplates). Every
   * caller: create (the New purchase order form, the recurring run; the
   * reorder and AI drafts pass no destination), update (Edit purchase order)
   * and the recurring-template save, which refuses a deleted destination
   * itself first, in its own words.
   *
   * Not checked here: the location's kind (a staging area is linked to its
   * warehouse, so it passes). The recurring-template save calls this too
   * (RecurringPoTemplatesService), so a template is held to the destination
   * rule of the purchase orders its daily run saves through create().
   *
   * A failed read refuses the save as an error: "could not read" is neither
   * "not found" nor a pass.
   */
  async resolveDestinationWarehouseId(
    destinationLocationId: string | null | undefined,
  ): Promise<string | null> {
    if (!destinationLocationId) return null;
    const { data: loc, error } = await this.ctx.supabase
      .from('locations')
      .select('warehouse_id, name, deleted_at')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', destinationLocationId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!loc) {
      throw new ServiceError('validation_error', 'The selected destination location was not found.');
    }
    const location = loc as { warehouse_id?: string | null; name?: string | null; deleted_at?: string | null };
    if (location.deleted_at) throw deletedDestinationError(location.name);
    const wh = location.warehouse_id ?? null;
    if (!wh) {
      // Tagged (and named) like a deleted one, so the recurring run can say it
      // in the template's words; the form shows this message as it is.
      throw new ServiceError(
        'validation_error',
        "That destination location isn't linked to a warehouse, so received stock would have nowhere to go. Pick a warehouse-backed location.",
        { reason: DESTINATION_NO_WAREHOUSE, locationName: (location.name ?? '').trim() || null },
      );
    }
    await assertWarehouseAccess(wh, 'write', this.ctx);
    return wh;
  }

  /**
   * Refuses a deleted destination by name, as resolveDestinationWarehouseId
   * does (same words, same `details.reason`), for an order that is not being
   * saved: updateStatus committing a draft. Only the deleted rule: the
   * warehouse rule and its write check stay with the save. A failed read
   * refuses as an error.
   */
  private async assertDestinationNotDeleted(destinationLocationId: string | null): Promise<void> {
    if (!destinationLocationId) return;
    const { data, error } = await this.ctx.supabase
      .from('locations')
      .select('name, deleted_at')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', destinationLocationId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    const location = data as { name?: string | null; deleted_at?: string | null } | null;
    if (location?.deleted_at) throw deletedDestinationError(location.name);
  }

  /**
   * Throws a validation_error if the given supplierId does not belong to this org.
   * null/undefined input is a no-op (no supplier is always valid).
   */
  private async assertSupplierInOrg(supplierId: string | null | undefined) {
    if (!supplierId) return;
    const { data, error } = await this.ctx.supabase
      .from('suppliers')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', supplierId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('validation_error', 'The selected supplier was not found in your organization.');
  }

  /**
   * Verifies a bill-to charter belongs to this org before tagging a PO with it.
   * Returns the id when valid, else null — a spoofed/cross-tenant or stale
   * charter id is silently dropped (never written), mirroring the charter
   * defense in the PO-import create-items path. null input → null (no charter).
   */
  private async resolveCharterId(charterId: string | null | undefined): Promise<string | null> {
    if (!charterId) return null;
    const { data: charter } = await this.ctx.supabase
      .from('charters')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', charterId)
      .maybeSingle();
    return (charter?.id as string | undefined) ?? null;
  }

  async create(input: CreatePoInput): Promise<{ id: string; poNumber: string }> {
    const res = await this.createDraftPo(input, { skipItemsOnOpenPo: false });
    // Without the reorder flag the save never skips a line, so it always
    // returns a PO; anything else is a broken contract, not "nothing to do".
    if (res.id === null) {
      throw new ServiceError('internal_error', 'save_purchase_order_draft returned no purchase order id');
    }
    return { id: res.id, poNumber: res.poNumber };
  }

  /**
   * A reorder draft (the "Draft PO from suggestions" button, the AI tool and
   * the daily auto-reorder): the database leaves off every line whose item is
   * already on an open PO, under a per-organization lock, so two runs at once
   * can never draft the same item twice (0366, p_skip_items_on_open_po). The
   * callers' own open-PO check only groups and counts; this is the guarantee.
   * `id` is null when every line was already on order (nothing was written).
   */
  private async createReorderDraft(
    supplierId: string | null,
    lines: SaveDraftLine[],
  ): Promise<{ id: string | null; poNumber: string; skippedItemIds: string[] }> {
    return this.createDraftPo({ supplierId, lines }, { skipItemsOnOpenPo: true });
  }

  private async createDraftPo(
    input: CreatePoInput,
    opts: { skipItemsOnOpenPo: boolean },
  ): Promise<{ id: string | null; poNumber: string; skippedItemIds: string[] }> {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');
    // The database's insert policy needs View purchase orders too: a member
    // who may manage but not read is refused here, in the permission's words,
    // instead of by the save.
    assertPermission(this.ctx, 'purchase_orders:read');

    // Validate the destination location is in a warehouse the user can write to
    // (and reject a warehouse-less one). Also capture the warehouse_id so we can
    // assign custom items to it.
    const destinationWarehouseId = await this.resolveDestinationWarehouseId(
      input.destinationLocationId,
    );

    // Resolve the warehouse to assign to any custom (new) items.
    // Priority: PO destination warehouse → org's primary/first warehouse.
    // If there is no warehouse at all, throw a clear error before touching the DB.
    const hasCustomLines = input.lines.some((l) => Boolean(l.newItemName));
    let customItemWarehouseId: string | null = destinationWarehouseId;
    if (hasCustomLines && !customItemWarehouseId) {
      const access = await getWarehouseAccess(this.ctx);
      customItemWarehouseId = access.primaryWarehouseId;
      if (!customItemWarehouseId) {
        throw new ServiceError(
          'validation_error',
          'Pick a destination location (or set up a warehouse) before adding a custom item.',
        );
      }
    }

    // Resolve the PO number BEFORE creating any custom items. A caller-supplied
    // number is pre-checked against this org's existing POs so a duplicate fails
    // FAST — otherwise we'd create the custom catalog items, then hit the unique
    // constraint on insert, and strand those items as orphans (made more likely
    // now that a duplicate po_number is a real, user-triggerable failure). The
    // save below still maps the unique index's 23505 for the rare concurrent
    // race (and archives the custom items it created).
    const suppliedPoNumber = input.poNumber?.trim();
    let poNumber: string;
    if (suppliedPoNumber) {
      // A CANCELLED PO is void and does NOT reserve its number — exclude it so a
      // number "spent" on a later-cancelled PO can be reissued. The partial
      // unique index (status <> 'cancelled') backs this at the DB level.
      const { data: existing } = await this.ctx.supabase
        .from('purchase_orders')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('po_number', suppliedPoNumber)
        .neq('status', 'cancelled')
        .maybeSingle();
      if (existing) {
        throw new ServiceError('conflict', 'That PO number is already in use.');
      }
      poNumber = suppliedPoNumber;
    } else {
      poNumber = await this.drawPoNumber();
    }

    // Pure reads, before any custom item exists: a foreign supplier must not
    // leave items behind (these used to run after the item loop).
    await this.assertSupplierInOrg(input.supplierId);
    const billToCharterId = await this.resolveCharterId(input.charterId);

    // Custom "newItemName" lines become real catalog items (InventoryService
    // enforces items:create, plan limits, SKU auto-gen and warehouse access)
    // BEFORE the one-transaction save below. Items created here are archived
    // again if anything after their creation fails, so a failed create leaves
    // neither a PO nor hidden items behind.
    const customItemIds: string[] = [];
    let saved: SavedDraft;
    let resolvedLines: SaveDraftLine[];
    try {
      resolvedLines = await this.resolveLines(input.lines, customItemWarehouseId, customItemIds);
      const lines = resolvedLines;
      const save = (number: string) =>
        this.saveDraft({
          poId: null,
          poNumber: number,
          supplierId: input.supplierId ?? null,
          destinationLocationId: input.destinationLocationId ?? null,
          charterId: billToCharterId,
          expectedAt: input.expectedAt ?? null,
          notes: input.notes ?? null,
          lines,
          customItemIds,
          op: 'po.create',
          skipItemsOnOpenPo: opts.skipItemsOnOpenPo,
        });
      try {
        saved = await save(poNumber);
      } catch (e) {
        // An AUTO-DRAWN number another PO took between the draw and the
        // save (next_po_number is a count, read before the reorder drafts'
        // lock is taken; a shortfall draft (0385) or another create holding
        // or skipping that lock can write the same number first): drawn
        // again, once. The failed save rolled back whole, so nothing is
        // written twice. A number the person typed is never replaced.
        if (suppliedPoNumber || !isPoNumberTaken(e)) throw e;
        poNumber = await this.drawPoNumber();
        saved = await save(poNumber);
      }
    } catch (e) {
      await this.discardCreatedCustomItems(customItemIds, 'po.create.rollback_custom_items');
      throw e;
    }
    const poId = saved.id;
    // Every line was already on an open PO (reorder drafts only): nothing
    // was written, so there is nothing to announce. The PO number drawn
    // above is simply not used.
    if (poId === null) return { id: null, poNumber, skippedItemIds: saved.skippedItemIds };

    const skipped = new Set(saved.skippedItemIds);
    const lineCount = resolvedLines.filter((l) => !skipped.has(l.itemId)).length;

    void audit(
      {
        event: 'purchase_order.created',
        entityType: 'purchase_order',
        entityId: poId,
        extra: {
          po_number: poNumber,
          supplier_id: input.supplierId ?? null,
          line_count: lineCount,
        },
      },
      this.ctx,
    );
    // Fan out to configured webhooks / Slack / Teams (best-effort).
    void dispatchEvent(this.ctx.organizationId, 'po.created', {
      id: poId,
      poNumber,
      lineCount,
    });

    return { id: poId, poNumber, skippedItemIds: saved.skippedItemIds };
  }

  /**
   * The next PO number (next_po_number: the org's PO count plus one).
   *
   * ═══ THE FALLBACK MUST BE LOUD ═══
   *
   * This discarded the RPC error and fell back to `PO-${Date.now()}`. The
   * function was MISSING from production from 2026-05-20 until 0350, so every
   * auto-numbered PO silently got an epoch timestamp (27 of them, e.g.
   * PO-1700000000505) and nobody could see why. The fallback still exists — a
   * PO must never fail to get a number — but a failure is now reported, so the
   * next time an RPC goes missing it is a Sentry event and not three months of
   * ugly supplier-facing documents.
   */
  private async drawPoNumber(): Promise<string> {
    const { data: numberRpc, error: numberErr } = await this.ctx.supabase.rpc('next_po_number', {
      p_org_id: this.ctx.organizationId,
    });
    if (numberErr) {
      void reportError(new Error(`next_po_number failed: ${numberErr.message}`), {
        tag: 'purchase-orders.next_po_number',
        organizationId: this.ctx.organizationId,
      });
    }
    return (numberRpc as string | null) ?? `PO-${Date.now()}`;
  }

  /**
   * Resolve form lines to item ids, creating a catalog item for every
   * `newItemName` line (hidden as "Expected" until its first receipt,
   * migration 0277). Each created id is pushed onto `createdIds` AS IT IS
   * CREATED, so a failure on a later line still tells the caller which items
   * to archive.
   */
  private async resolveLines(
    lines: CreatePoInput['lines'],
    customItemWarehouseId: string | null,
    createdIds: string[],
  ): Promise<SaveDraftLine[]> {
    const invSvc = new InventoryService(this.ctx);
    const resolved: SaveDraftLine[] = [];
    for (const l of lines) {
      if (l.newItemName) {
        // Parse through the item schema to apply all Zod defaults (retailPrice,
        // reorderPoint, reorderQuantity, unitOfMeasure, trackingType, etc.)
        // before passing to InventoryService.create(), which expects the fully
        // resolved CreateItemInput shape.
        const itemInput = createItemSchema.parse({
          name: l.newItemName,
          itemType: 'product',
          status: 'active',
          unitCost: l.unitCost,
          quantityOnHand: 0,
          warehouseId: customItemWarehouseId,
        });
        const newItem = await invSvc.create(itemInput, { awaitingFirstReceipt: true });
        createdIds.push(newItem.id as string);
        resolved.push({
          itemId: newItem.id as string,
          quantityOrdered: l.quantityOrdered,
          unitCost: l.unitCost,
        });
      } else {
        // itemId is guaranteed present by the refine (validated upstream).
        resolved.push({
          itemId: l.itemId!,
          quantityOrdered: l.quantityOrdered,
          unitCost: l.unitCost,
        });
      }
    }
    return resolved;
  }

  /**
   * Write a draft PO — header, lines and custom-item tags — in ONE
   * transaction (save_purchase_order_draft, migration 0366). `poId` null
   * creates; otherwise it replaces that draft's header and lines, refusing a
   * PO that is no longer a draft. The database computes subtotal and total.
   *
   * `p_actor` keeps the cron's created_by (a service-role call has no
   * auth.uid()); for a signed-in caller the function and the 0364 guard use
   * auth.uid(), so it cannot be spoofed.
   */
  private async saveDraft(args: {
    poId: string | null;
    poNumber: string;
    supplierId: string | null;
    destinationLocationId: string | null;
    charterId: string | null;
    expectedAt: string | null;
    notes: string | null;
    lines: SaveDraftLine[];
    customItemIds: string[];
    /** Names the report and invalidation tags. */
    op: 'po.create' | 'po.update';
    /** Reorder drafts only (create): leave off items already on an open PO. */
    skipItemsOnOpenPo?: boolean;
  }): Promise<SavedDraft> {
    const { data, error } = await this.ctx.supabase.rpc('save_purchase_order_draft', {
      p_org_id: this.ctx.organizationId,
      p_po_id: args.poId,
      p_po_number: args.poNumber,
      p_supplier_id: args.supplierId,
      p_destination_location_id: args.destinationLocationId,
      p_charter_id: args.charterId,
      p_expected_at: args.expectedAt,
      p_notes: args.notes,
      p_lines: args.lines.map((l) => ({
        item_id: l.itemId,
        quantity_ordered: l.quantityOrdered,
        unit_cost: l.unitCost,
      })),
      p_custom_item_ids: args.customItemIds,
      p_actor: this.ctx.userId,
      p_skip_items_on_open_po: args.skipItemsOnOpenPo === true,
    });
    if (error) {
      const raw = error as { message?: string; code?: string; hint?: string | null };
      const mapped = saveDraftRpcError(raw);
      // A create that did not answer may still have committed: say so, with
      // the number it was sent with, so a caller can look for it.
      if (args.poId === null && mapped.code === 'internal_error' && !isDatabaseRaised(raw.code)) {
        mapped.details = { reason: SAVE_ANSWER_UNREADABLE, poNumber: args.poNumber };
      }
      throw mapped;
    }
    const row = data as {
      id?: string | null;
      stamped?: number | null;
      stamp_error?: string | null;
      skipped_item_ids?: string[] | null;
    } | null;
    const skippedItemIds = Array.isArray(row?.skipped_item_ids) ? row.skipped_item_ids : [];
    if (!row?.id) {
      // Only a reorder draft whose every line was already on order may come
      // back without a PO; anything else is a broken contract.
      if (args.skipItemsOnOpenPo === true && row && skippedItemIds.length > 0) {
        return { id: null, stamped: 0, stampError: null, skippedItemIds };
      }
      throw new ServiceError(
        'internal_error',
        'save_purchase_order_draft returned no purchase order id',
        args.poId === null
          ? { reason: SAVE_ANSWER_UNREADABLE, poNumber: args.poNumber }
          : undefined,
      );
    }
    const saved = {
      id: row.id,
      stamped: Number(row.stamped ?? 0),
      stampError: row.stamp_error ?? null,
      skippedItemIds,
    };
    if (args.customItemIds.length > 0) {
      this.reportStampShortfall(`${args.op}.stamp_custom_items`, args.customItemIds.length, saved);
      // The tag bumps updated_at (tg_inventory_items_set_updated_at), the
      // default view's sort key. The items themselves came from
      // InventoryService.create, which already invalidated.
      invalidateInventoryListAfterWrite(this.ctx.organizationId, args.op);
    }
    return saved;
  }

  /**
   * The custom-item tag is best-effort (a shortfall only weakens cancel-time
   * cleanup), but never silent: RLS filtering some rows, or an error, is
   * reported with how many items were left untagged.
   */
  private reportStampShortfall(
    tag: string,
    expected: number,
    saved: { stamped: number; stampError: string | null },
  ): void {
    if (saved.stampError === null && saved.stamped >= expected) return;
    void reportError(
      new Error(saved.stampError ?? `tagged ${saved.stamped} of ${expected} custom items`),
      {
        tag,
        organizationId: this.ctx.organizationId,
        extra: { stamped: saved.stamped, unstamped: Math.max(0, expected - saved.stamped) },
      },
    );
  }


  /**
   * Edit a DRAFT purchase order in place. The header fields (supplier,
   * destination, expected date, notes, PO number) and the full line-item
   * list are replaced in ONE database transaction
   * (save_purchase_order_draft, migration 0366): the header and lines change
   * together or not at all. Only drafts can be edited — once ordered the PO is
   * immutable (use receive/cancel flows instead).
   *
   * Custom "newItemName" lines are created as catalog items BEFORE that
   * transaction (InventoryService owns item creation); if anything after
   * their creation fails, the items created by this call are archived again.
   *
   * Security guarantees:
   *   - assertModuleEnabled + assertPermission gate matches create()
   *   - Every query is scoped to ctx.organizationId (no cross-tenant edit)
   *   - get() refuses a non-draft BEFORE any item is created (fast pre-check)
   *   - The function locks the header row and re-reads its status: a PO that
   *     was ordered after the pre-check is refused ("no longer a draft")
   *     and nothing is written; two saves of one draft run one after the
   *     other, never interleaved
   *   - Line replacement is safe: a draft PO has no receipt_lines yet
   */
  async update(id: string, input: CreatePoInput): Promise<{ id: string; poNumber: string }> {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');

    // Fetch the current PO (org-scoped, permission-gated).
    const po = await this.getHeader(id);
    await this.assertPoWritable(po); // the destination it has now (the new one: below)
    const currentStatus = (po as { status?: string }).status ?? '';
    if (currentStatus !== 'draft') {
      throw new ServiceError('forbidden', 'Only draft purchase orders can be edited.');
    }
    const currentPoNumber = (po as { po_number?: string }).po_number ?? '';
    // Captured BEFORE the write so a bill-to change is auditable as a billing
    // event (B4). Operational placement is captured alongside it purely to
    // PROVE it did not move — this edit path writes no stock movement, no
    // receipt and no item, so a bill-to-only save can never be a placement
    // change.
    const beforeCharterId = (po as { charter_id?: string | null }).charter_id ?? null;
    const beforeDestinationLocationId =
      (po as { destination_location_id?: string | null }).destination_location_id ?? null;

    // Resolve the destination warehouse id for custom-item creation (and reject
    // a warehouse-less destination — same guard as create()).
    const destinationWarehouseId = await this.resolveDestinationWarehouseId(
      input.destinationLocationId,
    );

    // Resolve the warehouse for any custom (new) items — same logic as create().
    const hasCustomLines = input.lines.some((l) => Boolean(l.newItemName));
    let customItemWarehouseId: string | null = destinationWarehouseId;
    if (hasCustomLines && !customItemWarehouseId) {
      const access = await getWarehouseAccess(this.ctx);
      customItemWarehouseId = access.primaryWarehouseId;
      if (!customItemWarehouseId) {
        throw new ServiceError(
          'validation_error',
          'Pick a destination location (or set up a warehouse) before adding a custom item.',
        );
      }
    }

    // PO number uniqueness pre-check — run BEFORE creating custom items so
    // a duplicate number never orphans catalog items.
    const suppliedPoNumber = input.poNumber?.trim();
    let poNumber: string;
    if (suppliedPoNumber && suppliedPoNumber !== currentPoNumber) {
      // Only check uniqueness when the caller is actually changing the number.
      // Cancelled POs don't reserve their number (matches the partial unique
      // index), so a number freed by a cancellation can be claimed on edit.
      const { data: existing } = await this.ctx.supabase
        .from('purchase_orders')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('po_number', suppliedPoNumber)
        .neq('id', id)
        .neq('status', 'cancelled')
        .maybeSingle();
      if (existing) {
        throw new ServiceError('conflict', 'That PO number is already in use.');
      }
      poNumber = suppliedPoNumber;
    } else {
      // Keep the current number when omitted or unchanged.
      poNumber = suppliedPoNumber ?? currentPoNumber;
    }

    await this.assertSupplierInOrg(input.supplierId);
    const billToCharterId = await this.resolveCharterId(input.charterId);

    // Create the custom items, then save header + lines in one transaction.
    // The function's row lock and status re-read are the AUTHORITATIVE draft
    // gate (the get() check above is only a fast pre-check): a concurrent
    // "mark as ordered" makes it refuse, and the items this call created are
    // archived again, so a now-ordered PO is never mutated and no hidden
    // items are left behind.
    const customItemIds: string[] = [];
    let resolvedLines: SaveDraftLine[];
    try {
      resolvedLines = await this.resolveLines(input.lines, customItemWarehouseId, customItemIds);
      await this.saveDraft({
        poId: id,
        poNumber,
        supplierId: input.supplierId ?? null,
        destinationLocationId: input.destinationLocationId ?? null,
        charterId: billToCharterId,
        expectedAt: input.expectedAt ?? null,
        notes: input.notes ?? null,
        lines: resolvedLines,
        customItemIds,
        op: 'po.update',
      });
    } catch (e) {
      await this.discardCreatedCustomItems(customItemIds, 'po.update.rollback_custom_items');
      throw e;
    }

    void audit(
      {
        event: 'purchase_order.updated',
        entityType: 'purchase_order',
        entityId: id,
        extra: {
          po_number: poNumber,
          supplier_id: input.supplierId ?? null,
          line_count: resolvedLines.length,
          // BILLING (B4): a bill-to charter change is a first-class, auditable
          // billing event with its own before/after. It is recorded here and
          // NOT as any kind of placement change.
          bill_to_charter_id_before: beforeCharterId,
          bill_to_charter_id_after: billToCharterId,
          bill_to_changed: beforeCharterId !== billToCharterId,
          // OPERATIONAL placement, recorded so history can show it held still
          // across a billing-only edit.
          destination_location_id_before: beforeDestinationLocationId,
          destination_location_id_after: input.destinationLocationId ?? null,
          placement_changed:
            beforeDestinationLocationId !== (input.destinationLocationId ?? null),
        },
      },
      this.ctx,
    );

    void dispatchEvent(this.ctx.organizationId, 'po.updated', {
      id,
      poNumber,
      lineCount: resolvedLines.length,
    });

    // Notify org owners/admins (best-effort, except the editor themselves):
    // the accepted ones, never an Act-as seat, who still hold
    // purchase_orders:manage and purchase_orders:read with the organization's
    // overrides applied. When those cannot be read, nobody is told and it is
    // reported once (noticeAudience).
    // Started now and kept alive past the response (lib/defer.ts keepAlive):
    // a bare `void (async () => ...)()` held nothing once update() returned,
    // so a suspended instance never sent the notifications.
    keepAlive(
      (async () => {
        try {
          const audience = await noticeAudience(createAdminClient(), {
            organizationId: this.ctx.organizationId,
            ...PURCHASE_ORDER_NOTICE_AUDIENCE,
            tag: 'purchase_orders.update.notify',
          });
          // Fan out notifications concurrently — createNotification catches its
          // own errors, so a serial await-loop only adds latency (N round-trips) —
          // but at most PO_NOTIFY_CONCURRENCY at once: each one is a profile read
          // and an INSERT, and this list is every owner and admin of the org.
          const recipients = audience.filter(
            (userId) => userId !== this.ctx.userId, // don't notify the editor
          );
          await mapWithConcurrency(recipients, PO_NOTIFY_CONCURRENCY, (userId) =>
            createNotification({
              organizationId: this.ctx.organizationId,
              userId,
              type: 'purchase_order.updated',
              title: 'Purchase order updated',
              body: `PO ${poNumber} was edited (${resolvedLines.length} item(s)).`,
              link: `/dashboard/purchase-orders/${id}`,
            }),
          );
        } catch {
          // Best-effort: notification errors never fail the edit.
        }
      })(),
    );

    return { id, poNumber };
  }

  /**
   * Rename a PO's number, independent of status. The full draft-edit (update())
   * is gated to drafts, but the PO NUMBER is just a label — imported POs land in
   * 'expected_inbound' and users still need to relabel them (e.g. to the
   * vendor's real PO #). Allowed for any non-cancelled PO; a cancelled PO has
   * released its number, so renaming it is pointless and blocked. Uniqueness
   * mirrors create()/update(): no OTHER non-cancelled PO may hold the number.
   */
  async renamePoNumber(id: string, newPoNumber: string): Promise<{ id: string; poNumber: string }> {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');

    const trimmed = newPoNumber.trim();
    if (!trimmed) throw new ServiceError('validation_error', 'Enter a PO number.');
    if (trimmed.length > 100) throw new ServiceError('validation_error', 'PO number is too long.');

    const po = await this.getHeader(id);
    await this.assertPoWritable(po);
    const currentStatus = (po as { status?: string }).status ?? '';
    const currentNumber = (po as { po_number?: string }).po_number ?? '';
    if (currentStatus === 'cancelled') {
      throw new ServiceError('conflict', 'A cancelled purchase order cannot be renamed.');
    }
    if (trimmed === currentNumber) return { id, poNumber: trimmed }; // no-op

    // Uniqueness pre-check (exclude cancelled — they don't reserve their number).
    const { data: existing } = await this.ctx.supabase
      .from('purchase_orders')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('po_number', trimmed)
      .neq('id', id)
      .neq('status', 'cancelled')
      .maybeSingle();
    if (existing) throw new ServiceError('conflict', 'That PO number is already in use.');

    const { data: row, error } = await this.ctx.supabase
      .from('purchase_orders')
      .update({ po_number: trimmed, updated_by: this.ctx.userId, updated_at: new Date().toISOString() })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .neq('status', 'cancelled')
      .select('id')
      .maybeSingle();
    // Concurrent claim of the number → partial unique index 23505. Map to a
    // clean conflict like create()/update() rather than leaking the raw error.
    if (error?.code === '23505') {
      throw new ServiceError('conflict', 'That PO number is already in use.');
    }
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('conflict', 'Purchase order not found or was cancelled.');

    void audit(
      {
        event: 'purchase_order.updated',
        entityType: 'purchase_order',
        entityId: id,
        before: { po_number: currentNumber },
        after: { po_number: trimmed, renamed: true },
      },
      this.ctx,
    );
    return { id, poNumber: trimmed };
  }

  /**
   * Update just the free-text notes on a PO. Unlike update() (which replaces
   * lines + recomputes totals and is therefore draft-only), notes are a pure
   * annotation with no stock/money impact, so this is allowed at ANY status —
   * including received/ordered/expected_inbound POs that can't use the
   * draft-only edit form. Pass an empty string to clear the notes.
   */
  async updateNotes(id: string, notes: string): Promise<{ id: string }> {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');

    const trimmed = (notes ?? '').trim();
    if (trimmed.length > 2000) {
      throw new ServiceError('validation_error', 'Notes are too long (2000 characters max).');
    }

    // get() enforces org scope + warehouse read access; throws not_found if the
    // caller can't see this PO. Reused so notes editing can't reach another
    // org's (or an inaccessible warehouse's) PO.
    const po = await this.getHeader(id);
    await this.assertPoWritable(po);
    const before = (po as { notes?: string | null }).notes ?? null;
    const nextNotes = trimmed.length > 0 ? trimmed : null;

    const { data: row, error } = await this.ctx.supabase
      .from('purchase_orders')
      .update({ notes: nextNotes, updated_by: this.ctx.userId, updated_at: new Date().toISOString() })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    // Fail closed: a 0-row update means the PO vanished between get() and write.
    if (!row) throw new ServiceError('not_found', 'Purchase order not found');

    void audit(
      {
        event: 'purchase_order.updated',
        entityType: 'purchase_order',
        entityId: id,
        before: { notes: before },
        after: { notes: nextNotes, notesUpdated: true },
      },
      this.ctx,
    );
    return { id };
  }

  async updateStatus(id: string, status: 'draft' | 'ordered' | 'cancelled') {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');
    const { po } = await this.get(id); // throws not_found if user can't see this PO's warehouse
    await this.assertPoWritable(po); // forbidden if they may only view it
    // Cancelled is terminal. A cancelled PO releases its po_number (the partial
    // unique index only covers non-cancelled rows), so its number may already
    // have been reissued to a new active PO — reopening it would collide. Block
    // the revive with a clear message instead of leaking a raw 23505; create a
    // new PO instead.
    if ((po as { status?: string }).status === 'cancelled' && status !== 'cancelled') {
      throw new ServiceError(
        'conflict',
        'This purchase order was cancelled and cannot be reopened. Create a new one instead.',
      );
    }
    // Already there (a second tab, a stale page): nothing to change. Writing
    // it again would re-stamp ordered_at, which the database refuses for a PO
    // that is not moving out of draft (migration 0360), and re-publish the
    // outbox event the dedupe key already treats as a no-op.
    if ((po as { status?: string }).status === status) return;
    if (SPEND_COMMITTING_PO_STATUSES.has(status)) {
      // Spend governance: committing the order is the gated act — drafting
      // and cancelling stay open to everyone with purchase_orders:manage.
      // Gate EVERY receivable transition, not just 'ordered': a forged action
      // payload can carry 'expected_inbound' / 'partially_received' / 'received'
      // (the TS union is compile-time only), each of which writes a receivable
      // PO — 'received' fabricates a fully-received one — and must clear the
      // same threshold. The action boundary (updatePoStatusAction) additionally
      // zod-rejects those states so the UI's real set (draft/ordered/cancelled)
      // is the only thing a client can send; this is the defense-in-depth twin.
      await this.assertApprovalThreshold(Number((po as { total?: unknown }).total ?? 0));
      // A draft whose destination was deleted (saved before the save refused
      // one, or deleted since) is not ordered there: it would become a
      // receivable purchase order to a place that no longer exists, with
      // nobody editing it (slice 8 review). Edit it to choose another.
      await this.assertDestinationNotDeleted(
        (po as { destination_location_id?: string | null }).destination_location_id ?? null,
      );
    }
    const { data: row, error } = await this.ctx.supabase
      .from('purchase_orders')
      .update({
        status,
        ordered_at: status === 'ordered' ? new Date().toISOString() : undefined,
        updated_by: this.ctx.userId,
      })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    // Defense-in-depth: a residual collision (e.g. a TOCTOU revive race) hits the
    // partial unique index → 23505. Map it to a clean conflict, mirroring create().
    if ((error as { code?: string } | null)?.code === '23505') {
      throw new ServiceError('conflict', 'That PO number is already in use by another order.');
    }
    if (error) throw new ServiceError('internal_error', error.message);
    // Fail closed: a 0-row update means the PO vanished/changed under us — never
    // audit a no-op or fire the QBO outbox for a status change that didn't land.
    if (!row) throw new ServiceError('conflict', 'Purchase order not found or already changed.');
    void audit(
      {
        event: 'purchase_order.status_changed',
        entityType: 'purchase_order',
        entityId: id,
        extra: { new_status: status },
      },
      this.ctx,
    );
    if (status === 'ordered') {
      // Publish to the connector outbox → the QuickBooks connector pushes a QBO
      // PurchaseOrder (drained by the every-5-min cron; dedupe key makes a
      // draft↔ordered toggle idempotent). Best-effort: never fails the status
      // change. Only fires when the org has an active QBO connection + the
      // api/integrations module enabled (the drainer gates on that).
      // Recorded through the service client by the one export-event helper
      // (server/lib/outbox-events.ts), after the status change landed; it
      // never throws and reports a failed write.
      await publishOutboxEvent(this.ctx, {
        topic: 'purchase_order.ordered',
        aggregateId: id,
        payload: purchaseOrderOrderedPayload(id),
      });
    }
    if (status === 'cancelled') {
      const poNumber = (po as { po_number?: string | null }).po_number ?? null;
      void dispatchEvent(this.ctx.organizationId, 'po.cancelled', {
        id,
        poNumber,
        cancelledBy: this.ctx.userId,
      });
      // Clean up the catalog items this PO auto-created but that never went
      // anywhere — a cancelled PO shouldn't leave phantom items on the Items
      // page. Awaited (it does DB writes + audits) but self-contained so it
      // can't fail the cancel.
      await this.archiveOrphanedCustomItems(id);
    }
  }

  /**
   * When a PO is cancelled, archive the catalog items it auto-created (custom
   * "newItemName" lines) that were never actually used. "Never used" means:
   * status 'active', zero on-hand, AND the item has no received history on ANY
   * PO line AND is not referenced by any non-cancelled PO. We deliberately do
   * NOT treat quantity_on_hand=0 alone as "unused" — an item that was received
   * then sold/consumed is also zero, and archiving it would hide real receipt /
   * stock-movement / cost history. Reversible (archive, not delete) and
   * race-guarded; if a kept item is later received on another PO the receiving
   * flow auto-unarchives it. Best-effort — never throws.
   */
  private async archiveOrphanedCustomItems(poId: string): Promise<void> {
    try {
      const { data: candidates, error: candErr } = await this.ctx.supabase
        .from('inventory_items')
        .select('id, name')
        .eq('organization_id', this.ctx.organizationId)
        .eq('created_from_purchase_order_id', poId)
        .eq('status', 'active')
        .eq('quantity_on_hand', 0)
        .is('deleted_at', null);
      if (candErr) {
        void reportError(new Error(candErr.message), {
          tag: 'po.cancel.archive_custom_items.candidates',
          organizationId: this.ctx.organizationId,
        });
        return;
      }
      const cand = (candidates ?? []) as Array<{ id: string; name: string }>;
      await this.retireUnusedCandidates(cand, {
        tag: 'po.cancel.archive_custom_items',
        reason: 'po_cancelled',
        purchaseOrderId: poId,
      });
    } catch (e) {
      void reportError(e, {
        tag: 'po.cancel.archive_custom_items.unhandled',
        organizationId: this.ctx.organizationId,
      });
    }
  }

  /**
   * Compensation for a failed create()/update(): SOFT-DELETE the custom items
   * THIS call created, by id, when they were never used. The failed save
   * wrote nothing, so these items exist only because of it: on no PO, never
   * received, hidden as "Expected". Archiving them was not enough: an
   * archived item still counts toward the plan's item cap (deleted_at is the
   * only thing the cap and the Expected count exclude), so every failed
   * retry at the cap used up another slot and added an Expected phantom no
   * receipt could clear. Deleted, they are as if never created; the audit
   * row (reason po_save_failed) keeps the trail.
   *
   * Same "never used" keep rule as the cancel-time cleanup: an item that ever
   * received stock, or that is on a non-cancelled PO (e.g. the save actually
   * committed and only its answer was lost), is kept.
   *
   * Never silent: these ids are known to be this call's fresh items, so a
   * candidate read that returns fewer of them than were created (RLS: a
   * category-restricted caller cannot see a category-less item) is reported
   * as a shortfall, as is a delete that matched fewer rows than asked (RLS:
   * items:create without items:update). Best-effort: never throws, so it
   * cannot mask the error that triggered it.
   */
  private async discardCreatedCustomItems(itemIds: string[], tag: string): Promise<void> {
    if (itemIds.length === 0) return;
    try {
      const ctx = this.ctx;
      let cand: Array<{ id: string; name: string }>;
      try {
        cand = await fetchAllRowsByIds<{ id: string; name: string }>(
          itemIds,
          (batch) => (from, to) =>
            ctx.supabase
              .from('inventory_items')
              .select('id, name')
              .eq('organization_id', ctx.organizationId)
              .in('id', batch)
              .eq('status', 'active')
              .eq('quantity_on_hand', 0)
              .eq('awaiting_first_receipt', true)
              .is('deleted_at', null)
              .order('id')
              .range(from, to),
        );
      } catch (readErr) {
        void reportError(new Error(rawErrorText(readErr)), {
          tag: `${tag}.candidates`,
          organizationId: this.ctx.organizationId,
          extra: { items: itemIds.length },
        });
        return;
      }
      if (cand.length < itemIds.length) {
        void reportError(
          new Error(`could read ${cand.length} of the ${itemIds.length} custom items this save created`),
          {
            tag: `${tag}.shortfall`,
            organizationId: this.ctx.organizationId,
            extra: { created: itemIds.length, readable: cand.length },
          },
        );
      }
      await this.retireUnusedCandidates(cand, {
        tag,
        reason: 'po_save_failed',
        purchaseOrderId: null,
      });
    } catch (e) {
      void reportError(e, { tag: `${tag}.unhandled`, organizationId: this.ctx.organizationId });
    }
  }

  /**
   * The shared "never used" rule: of `cand` (active, zero on-hand, not
   * deleted), retire the items with no received history on any PO line and
   * on no non-cancelled PO, then audit each. A failed keep-check retires
   * nothing. Throws only on a bug; callers catch.
   *
   * How an item is retired depends on why:
   *   - po_cancelled: ARCHIVED (reversible; a later receipt on another PO
   *     auto-unarchives it). The item may have been on a real PO for a while.
   *   - po_save_failed: SOFT-DELETED (see discardCreatedCustomItems). Only
   *     items still awaiting their first receipt; a received item has stock.
   * A write that matches fewer rows than asked (with no error) is reported:
   * a 0-row UPDATE is how an RLS refusal looks.
   */
  private async retireUnusedCandidates(
    cand: Array<{ id: string; name: string }>,
    opts: { tag: string; reason: 'po_cancelled' | 'po_save_failed'; purchaseOrderId: string | null },
  ): Promise<void> {
    if (cand.length === 0) return;
    const candIds = cand.map((c) => c.id);

    // One pass over every PO line referencing these items. Keep (do NOT
    // retire) an item if EITHER it ever received stock (quantity_received>0
    // on any line — qoh=0 then just means it was consumed) OR it's still on a
    // non-cancelled PO (a cancelled PO is excluded — and such an item may yet
    // receive stock + auto-unarchive there).
    //
    // A LEFT embed, and a line whose PO the keep-check cannot read keeps its
    // item (fail closed). Purchase orders and their lines are both read by the
    // member's own warehouses, so this one read, which must see EVERY line of
    // the organization to know whether another warehouse's live PO still
    // expects an item, runs as the service role, scoped by organization_id
    // below. It only decides what NOT to archive.
    //
    // Batched AND paged: an unpaged read was cut at 1000 lines with no
    // error, and a dropped line that would have said "keep" archived an item
    // a live PO still needs. One `.in()` past ~215 ids failed outright.
    const ctx = this.ctx;
    let poLines: Array<Record<string, unknown>>;
    try {
      poLines = await fetchAllRowsByIds<Record<string, unknown>>(
        candIds,
        (batch) => (from, to) =>
          createAdminClient()
            .from('purchase_order_items')
            .select('item_id, quantity_received, po:purchase_orders(status)')
            .eq('organization_id', ctx.organizationId) // defense-in-depth: keep the keep-check single-org
            .in('item_id', batch)
            .order('id')
            .range(from, to),
      );
    } catch (keepErr) {
      // An unreadable keep-check retires NOTHING. Its error used to be
      // discarded, so a failed read (statement timeout, pooler hiccup) looked
      // like "never received, on no live PO" and archived items with real
      // receipt history, or ones another open PO still expects, off the Items
      // list. Leaving an unused item active costs nothing.
      void reportError(new Error(rawErrorText(keepErr)), {
        tag: `${opts.tag}.keep_check`,
        organizationId: this.ctx.organizationId,
      });
      return;
    }
    const keep = new Set<string>();
    for (const row of poLines) {
      const itemId = row.item_id as string;
      if (Number(row.quantity_received) > 0) keep.add(itemId);
      const poField = row.po as { status?: string } | { status?: string }[] | null;
      const poStatus = Array.isArray(poField) ? poField[0]?.status : poField?.status;
      // No status: a PO the caller cannot read. Keep (fail closed).
      if (poStatus !== 'cancelled') keep.add(itemId);
    }

    const toRetire = cand.filter((c) => !keep.has(c.id));
    if (toRetire.length === 0) return;

    const discard = opts.reason === 'po_save_failed';
    const nowIso = new Date().toISOString();
    // Batched, one batch at a time. A failure stops the rest; whatever
    // committed is still invalidated and audited before it is reported.
    const flip = await writeInIdBatches<string, { id: string; name: string }>(
      toRetire.map((c) => c.id),
      (batch) =>
        discard
          ? ctx.supabase
              .from('inventory_items')
              .update({ deleted_at: nowIso, deleted_by: ctx.userId, updated_by: ctx.userId })
              .eq('organization_id', ctx.organizationId)
              .in('id', batch)
              // race guards: still the untouched item this save created
              .eq('status', 'active')
              .eq('quantity_on_hand', 0)
              .eq('awaiting_first_receipt', true)
              .is('deleted_at', null)
              .select('id, name')
          : ctx.supabase
              .from('inventory_items')
              .update({ status: 'archived' })
              .eq('organization_id', ctx.organizationId)
              .in('id', batch)
              .eq('status', 'active') // race guard
              .select('id, name'),
    );
    if (flip.error !== null) {
      void reportError(new Error(flip.error), {
        tag: opts.tag,
        organizationId: this.ctx.organizationId,
        extra: { retired: flip.rows.length, notRetired: flip.notWritten.length },
      });
    } else if (flip.rows.length < toRetire.length) {
      void reportError(
        new Error(`${discard ? 'deleted' : 'archived'} ${flip.rows.length} of ${toRetire.length} unused custom items`),
        {
          tag: `${opts.tag}.shortfall`,
          organizationId: this.ctx.organizationId,
          extra: { expected: toRetire.length, written: flip.rows.length },
        },
      );
    }
    if (flip.rows.length === 0) return;
    // Archived and deleted rows both leave the default view.
    invalidateInventoryListAfterWrite(this.ctx.organizationId, opts.tag);

    // Batched INSERTs (auditMany): a Promise.all of one audit() per item
    // started every INSERT at once, however many items the PO carried.
    await auditMany(
      flip.rows.map((item) =>
        discard
          ? {
              event: 'inventory.item.deleted' as const,
              entityType: 'inventory_item',
              entityId: item.id,
              extra: {
                reason: opts.reason,
                purchaseOrderId: opts.purchaseOrderId,
                itemName: item.name,
              },
            }
          : {
              event: 'inventory.item.archived' as const,
              entityType: 'inventory_item',
              entityId: item.id,
              after: { status: 'archived' },
              before: { status: 'active' },
              extra: {
                reason: opts.reason,
                purchaseOrderId: opts.purchaseOrderId,
                itemName: item.name,
              },
            },
      ),
      this.ctx,
    );
  }

  /**
   * Spend-governance gate for a status transition. Delegates to the shared
   * `assertPoApprovalThreshold` (module scope) so the PO-import approval path
   * enforces the identical threshold — see that function for the full rationale
   * and the fail-closed posture.
   */
  private async assertApprovalThreshold(total: number): Promise<void> {
    await assertPoApprovalThreshold(this.ctx, total);
  }

  /**
   * Supplier id -> name, for draft names and failure messages. Cosmetic: a
   * failed read leaves names blank (the callers fall back) and is reported.
   * Batched: the suppliers on a large selection have no cap.
   */
  private async supplierNames(supplierIds: string[], tag: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (supplierIds.length === 0) return out;
    const ctx = this.ctx;
    try {
      const rows = await fetchAllRowsByIds<{ id: string; name: string }>(
        supplierIds,
        (batch) => (from, to) =>
          ctx.supabase
            .from('suppliers')
            .select('id, name')
            .eq('organization_id', ctx.organizationId)
            .in('id', batch)
            .order('id')
            .range(from, to),
      );
      for (const r of rows) out.set(r.id, r.name);
    } catch (err) {
      reportDegradedRead(tag, err, { suppliers: supplierIds.length });
    }
    return out;
  }

  /**
   * Ids of the items already on an open PO (OPEN_PO_STATUSES: draft,
   * expected_inbound, ordered, partially_received) in this org — the set the
   * reorder paths must not draft again. Shared by runAutoReorder (cron),
   * createDraftsFromReorderForecast (the manual button and the AI tool), the
   * Items selection warning and the Planning count, so they can never
   * disagree about what "already on order" means. (The reorder saves also
   * re-check in the database under a lock; see createReorderDraft.)
   *
   * FAIL CLOSED: a read error THROWS. An unreadable set must never look like
   * "nothing is on order", which would draft every below-par item again.
   *
   * KEYSET-paged on item_id, not OFFSET-paged. Each page is its own
   * snapshot, and the set changes under it during working hours: saving a
   * draft deletes and re-inserts every line (new random ids), and a PO that
   * leaves the open states drops its lines out of the filter. With offset
   * windows over `order by id`, either shifts later rows back past the
   * window edge and silently skips them, so an item on order could be
   * drafted again. The cursor here is the item id itself: a line re-inserted
   * under a new id keeps its item_id, so it stays on the same side of the
   * cursor, and once an item is known to be on order its other lines do not
   * matter (hence `gt`, which also guarantees progress).
   *
   * Reads through the caller's client: a signed-in user sees the POs RLS lets
   * them see; the cron's service client sees all.
   */
  private async openPoItemIds(): Promise<Set<string>> {
    const out = new Set<string>();
    let after: string | null = null;
    for (;;) {
      let query = this.ctx.supabase
        .from('purchase_order_items')
        .select('item_id, purchase_orders!inner(status)')
        .eq('organization_id', this.ctx.organizationId)
        .in('purchase_orders.status', OPEN_PO_STATUSES);
      if (after !== null) query = query.gt('item_id', after);
      const res: {
        data: Array<{ item_id: string }> | null;
        error: { message: string; code?: string | null } | null;
        status?: number;
        statusText?: string;
      } = await query.order('item_id', { ascending: true }).limit(OPEN_PO_PAGE_SIZE);
      if (res.error) {
        throw new ServiceError('internal_error', postgrestErrorText(res.error, res));
      }
      const page = res.data ?? [];
      for (const r of page) out.add(r.item_id);
      if (page.length < OPEN_PO_PAGE_SIZE) return out;
      const last = page[page.length - 1]!.item_id;
      if (after !== null && last <= after) {
        // The server ignored the cursor: never loop, never return a partial set.
        throw new ServiceError('internal_error', 'open-PO read did not advance');
      }
      after = last;
    }
  }

  /**
   * The open-PO item set for a page that previews what the reorder button
   * will do (Planning). Gated like a PO read. Throws on a read error; the
   * caller decides how to say it could not check.
   */
  async listOpenPoItemIds(): Promise<Set<string>> {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:read');
    return this.openPoItemIds();
  }

  /**
   * Bulk-creates draft POs from a list of inventory item IDs. Items are
   * fetched, grouped by supplier_id, and one draft PO is created per
   * supplier with line quantities pre-filled from each item's
   * reorder_quantity (fallback: max(1, reorder_point - quantity_on_hand)).
   *
   * Items without a supplier_id are skipped (`skippedNoSupplier`), and so are
   * ids that cannot go on a purchase order at all (`skippedNotOrderable`):
   * deleted items, a kit's pre-assembled stock (is_bundle), and ids not found
   * in this organization. Archived and rental items are drafted: the user
   * chose them (whereOrderableItem). `skipped` is the sum of the two.
   * Per-supplier failures are collected so callers can report partial
   * success — we do NOT roll back already-created drafts.
   *
   * Unlike the reorder paths, an explicit selection is NOT filtered by what
   * is already on order: the user chose these items. `alreadyOnOpenPo`
   * reports how many of the drafted items were already on another open PO,
   * so the caller can warn. It is null when that could not be checked (the
   * read failed): unknown, never a silent 0. The warning is advisory, so a
   * failed check does not block the drafts.
   *
   * Powers both the BulkActions toolbar button (via
   * createDraftPosFromItemsAction) and the Gemini draftPos tool.
   *
   * Spec: docs/superpowers/specs/2026-05-08-draft-pos-from-low-stock-design.md
   */
  async createDraftsFromItems(itemIds: string[]): Promise<{
    createdPoIds: string[];
    /** skippedNoSupplier + skippedNotOrderable. */
    skipped: number;
    /** Chosen items with no supplier set. */
    skippedNoSupplier: number;
    /** Chosen ids that cannot be ordered: deleted, a kit's pre-assembled
     *  stock, or not found in this organization. */
    skippedNotOrderable: number;
    /** Drafted items that were already on another open PO; null = unknown. */
    alreadyOnOpenPo: number | null;
    supplierFailures: Array<{ supplierId: string; supplierName: string; error: string }>;
    supplierCount: number;
  }> {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');
    // Checked once here, as createDraftPo checks it per draft, so a member
    // without View purchase orders gets one refusal, not one per supplier.
    assertPermission(this.ctx, 'purchase_orders:read');

    type Row = {
      id: string;
      supplier_id: string | null;
      reorder_quantity: number | null;
      reorder_point: number | null;
      quantity_on_hand: number | null;
      unit_cost: number | null;
    };
    // Batched: the selection has no cap here, and one `.in()` past ~215 ids
    // fails. A failed batch throws rather than drafting from a partial set.
    // Only orderable items come back (not deleted, not a kit's pre-assembled
    // stock); every id that does not is counted as not orderable below, never
    // silently dropped. The database refuses both kinds of line anyway
    // (0366), and one such line would fail its whole supplier's draft.
    const ctx = this.ctx;
    const uniqueIds = [...new Set(itemIds)];
    const items = await fetchAllRowsByIds<Row>(
      uniqueIds,
      (batch) => (from, to) => {
        const selection = ctx.supabase
          .from('inventory_items')
          .select('id, supplier_id, reorder_quantity, reorder_point, quantity_on_hand, unit_cost')
          .in('id', batch);
        return whereOrderableItem(selection, ctx.organizationId).order('id').range(from, to);
      },
    );
    const noSupplier = items.filter((r) => !r.supplier_id);
    const withSupplier = items.filter((r) => !!r.supplier_id);
    const skippedNoSupplier = noSupplier.length;
    const skippedNotOrderable = uniqueIds.length - items.length;
    const skipped = skippedNoSupplier + skippedNotOrderable;

    if (items.length === 0) {
      throw new ServiceError(
        'validation_error',
        "None of the selected items can go on a purchase order: they were deleted, or they are pre-assembled kits (order a kit's components instead).",
      );
    }
    if (withSupplier.length === 0) {
      throw new ServiceError(
        'validation_error',
        'No items had a supplier set. Assign suppliers and try again.',
      );
    }

    const bySupplier = new Map<string, Row[]>();
    for (const r of withSupplier) {
      const key = r.supplier_id as string;
      const list = bySupplier.get(key) ?? [];
      list.push(r);
      bySupplier.set(key, list);
    }

    const supplierIds = [...bySupplier.keys()];
    const supplierName = await this.supplierNames(
      supplierIds,
      'po.drafts_from_items.supplier_names',
    );

    // Read BEFORE the drafts below exist, or they would count themselves.
    let openItemIds: Set<string> | null;
    try {
      openItemIds = await this.openPoItemIds();
    } catch (err) {
      reportDegradedRead('po.drafts_from_items.open_po_items', err, { items: withSupplier.length });
      openItemIds = null;
    }
    let alreadyOnOpenPo = 0;

    const createdPoIds: string[] = [];
    const supplierFailures: Array<{
      supplierId: string;
      supplierName: string;
      error: string;
    }> = [];
    const failures = draftFailures('po.drafts_from_items', this.ctx.organizationId);

    for (const [supplierId, group] of bySupplier) {
      const lines = group.map((r) => {
        const reorderQty = Number(r.reorder_quantity ?? 0);
        const reorderPoint = Number(r.reorder_point ?? 0);
        const onHand = Number(r.quantity_on_hand ?? 0);
        const qty =
          reorderQty > 0 ? reorderQty : Math.max(1, reorderPoint - onHand);
        return {
          itemId: r.id,
          quantityOrdered: qty,
          unitCost: Number(r.unit_cost ?? 0),
        };
      });
      try {
        const po = await this.create({ supplierId, lines });
        createdPoIds.push(po.id);
        if (openItemIds) {
          for (const r of group) if (openItemIds.has(r.id)) alreadyOnOpenPo++;
        }
      } catch (e) {
        supplierFailures.push({
          supplierId,
          supplierName: supplierName.get(supplierId) ?? 'Unknown supplier',
          error: failures.message(e),
        });
      }
    }
    failures.report();

    return {
      createdPoIds,
      skipped,
      skippedNoSupplier,
      skippedNotOrderable,
      alreadyOnOpenPo: openItemIds ? alreadyOnOpenPo : null,
      supplierFailures,
      supplierCount: bySupplier.size,
    };
  }

  /**
   * Recomputes the reorder forecast (items at or below their reorder point)
   * and turns the suggestions into editable DRAFT purchase orders — the
   * "last mile" of reorder automation.
   *
   * Items are grouped by their supplier_id and one draft PO is created per
   * supplier. Line quantities are pre-filled with the deficit needed to
   * bring each item back up to its target level — `max(reorder_quantity,
   * reorder_point) - quantity_on_hand` (floored at 1 unit for a flagged
   * item). This mirrors the deficit shown on the reorder-forecast report.
   *
   * Items with no supplier_id are NOT dropped: they are collected into a
   * single "unassigned" draft PO (supplier_id null) so the buyer can assign
   * a supplier during review. `unassignedCount` reports how many landed
   * there.
   *
   * Items already on an OPEN PO (draft, expected_inbound, ordered,
   * partially_received) are SKIPPED, exactly as the daily auto-reorder does,
   * so clicking twice never drafts the same item twice and nothing already
   * on order is ordered again. `skippedOnOpenPo` counts them. The open-PO
   * read fails CLOSED: if it errors, this throws before any draft exists.
   * That read only groups and counts: each draft is saved with the database
   * re-checking the open set under a per-organization lock
   * (createReorderDraft), so two runs at the SAME moment (two buyers, two
   * tabs, a click during the daily cron) still draft each item once; the
   * later run's copies are left off and counted as skipped.
   *
   * Drafts are editable and NOT auto-sent — the caller routes the user to
   * the created drafts for review before sending. Per-supplier failures are
   * collected so callers can report partial success; we do NOT roll back
   * already-created drafts.
   *
   * Org-scoped + gated identically to other PO creation (assertModuleEnabled
   * + assertPermission run inside the shared create()).
   */
  async createDraftsFromReorderForecast(): Promise<{
    createdPoIds: string[];
    /** How many items landed on the unassigned (no-supplier) draft PO. */
    unassignedCount: number;
    /** Items that were below par but couldn't be processed at all. */
    skipped: number;
    /** Below-par items NOT drafted because they are already on an open PO. */
    skippedOnOpenPo: number;
    supplierFailures: Array<{ supplierId: string | null; supplierName: string; error: string }>;
    /** Distinct real suppliers (excludes the unassigned bucket). */
    supplierCount: number;
  }> {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');
    // As createDraftsFromItems: one refusal without View purchase orders.
    assertPermission(this.ctx, 'purchase_orders:read');

    type Row = {
      id: string;
      supplier_id: string | null;
      reorder_point: number | null;
      reorder_quantity: number | null;
      quantity_on_hand: number | null;
      unit_cost: number | null;
    };

    // Recompute the below-par set with the reorder-candidate predicate the
    // reorder-forecast report and the daily auto-reorder share (active, not
    // deleted, not a rental, not a kit's pre-assembled stock, reorder_point >
    // 0; lib/orderable-items).
    // PostgREST clamps any single response to `[api] max_rows = 1000`, so the
    // former `.limit(5_000)` SILENTLY returned at most 1000 candidates — every
    // below-par item past the first 1000 got NO draft PO. Paginate in 1000-row
    // `.range()` windows with a stable `.order('id')` and accumulate the full
    // candidate set (same cap class as forecasting.ts / order-requests.ts).
    const rows = await fetchAllRows<Row>((from, to) =>
      whereReorderCandidate(
        this.ctx.supabase
          .from('inventory_items')
          .select('id, supplier_id, reorder_point, reorder_quantity, quantity_on_hand, unit_cost'),
        this.ctx.organizationId,
        { withReorderPoint: true },
      )
        .order('id', { ascending: true })
        .range(from, to),
    );

    // Items already on an open PO are not drafted again (the same set and
    // rule as the daily auto-reorder). Throws on a read error: fail closed.
    const openItemIds = await this.openPoItemIds();

    // Build a prefilled line for each item that is at or below its reorder
    // point. Quantity = deficit to bring it back to target.
    type PreparedLine = { itemId: string; quantityOrdered: number; unitCost: number };
    const bySupplier = new Map<string, PreparedLine[]>();
    const unassigned: PreparedLine[] = [];
    let skippedOnOpenPo = 0;

    for (const raw of rows) {
      const qty = Number(raw.quantity_on_hand ?? 0);
      const reorderPoint = Number(raw.reorder_point ?? 0);
      if (qty > reorderPoint) continue; // healthy — skip
      if (openItemIds.has(raw.id)) {
        skippedOnOpenPo++; // already on order — never draft it twice
        continue;
      }
      const reorderQty = Number(raw.reorder_quantity ?? 0);
      const targetQty = Math.max(reorderQty, reorderPoint);
      // Floor at 1 so a flagged item always produces a positive line even
      // when it sits exactly at its reorder point with no reorder qty set.
      const quantityOrdered = Math.max(1, targetQty - qty);
      const line: PreparedLine = {
        itemId: raw.id,
        quantityOrdered,
        unitCost: Number(raw.unit_cost ?? 0),
      };
      if (raw.supplier_id) {
        const list = bySupplier.get(raw.supplier_id) ?? [];
        list.push(line);
        bySupplier.set(raw.supplier_id, list);
      } else {
        unassigned.push(line);
      }
    }

    // Resolve supplier names for failure messages.
    const supplierIds = [...bySupplier.keys()];
    const supplierName = await this.supplierNames(
      supplierIds,
      'po.drafts_from_lines.supplier_names',
    );

    const createdPoIds: string[] = [];
    const supplierFailures: Array<{
      supplierId: string | null;
      supplierName: string;
      error: string;
    }> = [];
    const failures = draftFailures('po.drafts_from_reorder', this.ctx.organizationId);
    let skipped = 0;

    // One draft per supplier. The save re-checks the open set in the
    // database under a per-org lock (createReorderDraft), so a run that
    // started at the same moment as this one cannot draft these items too:
    // whatever it drafted first is left off here and counted as skipped.
    for (const [supplierId, lines] of bySupplier) {
      try {
        const po = await this.createReorderDraft(supplierId, lines);
        skippedOnOpenPo += po.skippedItemIds.length;
        if (po.id !== null) createdPoIds.push(po.id);
      } catch (e) {
        skipped += lines.length;
        supplierFailures.push({
          supplierId,
          supplierName: supplierName.get(supplierId) ?? 'Unknown supplier',
          error: failures.message(e),
        });
      }
    }

    // One draft for the unassigned bucket (supplier_id null) so no
    // suggestion is silently dropped.
    // unassignedCount is how many items are ON that draft: 0 when it was not
    // created (every line already on order, or the save failed, in which
    // case its items are counted in `skipped` instead). The toast reads the
    // unassigned draft's existence from it.
    let unassignedCount = 0;
    if (unassigned.length > 0) {
      try {
        const po = await this.createReorderDraft(null, unassigned);
        skippedOnOpenPo += po.skippedItemIds.length;
        if (po.id !== null) {
          createdPoIds.push(po.id);
          unassignedCount = unassigned.length - po.skippedItemIds.length;
        }
      } catch (e) {
        skipped += unassigned.length;
        supplierFailures.push({
          supplierId: null,
          supplierName: 'Unassigned (no supplier)',
          error: failures.message(e),
        });
      }
    }
    failures.report();

    return {
      createdPoIds,
      unassignedCount,
      skipped,
      skippedOnOpenPo,
      supplierFailures,
      supplierCount: bySupplier.size,
    };
  }

  /**
   * AUTOMATIC reordering (daily cron). Like createDraftsFromReorderForecast, but:
   *   - DEDUPS against open POs (any below-par item already on a draft/ordered
   *     PO is skipped) so a daily run never double-orders — the core guarantee;
   *   - skips no-supplier items entirely (can't auto-send to nobody);
   *   - in `send` mode, transitions each draft to `ordered` ONLY when its total
   *     is under the auto-send cap AND under the org's PO approval threshold —
   *     otherwise it's left as a draft for a human (we enforce the threshold
   *     EXPLICITLY here because owners bypass assertApprovalThreshold, and the
   *     cron runs as an owner-equivalent system context).
   *
   * Designed to run in EITHER a user context (manual "run now") or the cron's
   * per-org system context. Returns a summary for notifications.
   *
   * FAILURES (B106). One supplier's failure never stops the others. Each is
   * reported and counted as one of two kinds, so the cron can tell the owners
   * and admins:
   *   - sendFailed: the purchase order was created (it is in `created`) but
   *     could not be marked as ordered. It stays a draft, an open purchase
   *     order, so later runs leave its items out until someone marks it as
   *     ordered;
   *   - createFailed: no purchase order was made for that supplier; the next
   *     run tries its items again. A save that did not answer is read for
   *     first (findDraftOfUnreadableSave): a draft it did make is counted as
   *     created and goes on to be marked as ordered. The one remainder: when
   *     that read fails too, it is counted here without knowing (reported as
   *     auto_reorder.create_reread_failed).
   * supplierFailures is the two together.
   */
  async runAutoReorder(settings: AutoReorderSettings): Promise<{
    created: number;
    sent: number;
    heldForReview: number;
    skippedDuplicate: number;
    skippedNoSupplier: number;
    supplierFailures: number;
    sendFailed: number;
    createFailed: number;
  }> {
    assertModuleEnabled(this.ctx, 'purchase_orders');
    assertPermission(this.ctx, 'purchase_orders:manage');

    type Row = {
      id: string;
      supplier_id: string | null;
      reorder_point: number | null;
      reorder_quantity: number | null;
      quantity_on_hand: number | null;
      unit_cost: number | null;
    };

    // 1. Below-par candidates — the shared reorder-candidate predicate, the
    //    same one the reorder forecast and the manual draft button use.
    const rows = await fetchAllRows<Row>((from, to) =>
      whereReorderCandidate(
        this.ctx.supabase
          .from('inventory_items')
          .select('id, supplier_id, reorder_point, reorder_quantity, quantity_on_hand, unit_cost'),
        this.ctx.organizationId,
        { withReorderPoint: true },
      )
        .order('id', { ascending: true })
        .range(from, to),
    );

    const candidates: AutoReorderCandidate[] = [];
    for (const raw of rows) {
      const qty = Number(raw.quantity_on_hand ?? 0);
      const reorderPoint = Number(raw.reorder_point ?? 0);
      if (qty > reorderPoint) continue; // healthy
      const reorderQty = Number(raw.reorder_quantity ?? 0);
      const quantityOrdered = Math.max(1, Math.max(reorderQty, reorderPoint) - qty);
      candidates.push({
        itemId: raw.id,
        supplierId: raw.supplier_id,
        quantityOrdered,
        unitCost: Number(raw.unit_cost ?? 0),
      });
    }

    // 2. Open-PO item set — FAIL CLOSED (openPoItemIds throws): if we can't
    //    read it, abort rather than risk double-ordering.
    const openItemIds = await this.openPoItemIds();

    // 3. Plan (pure): dedup + group by supplier.
    const plan = planAutoReorder(candidates, openItemIds);

    // 4. Approval threshold (dollars) — read once for send-mode decisions.
    //    FAIL CLOSED: if the settings read errors we cannot verify the spend
    //    ceiling, so we BLOCK all auto-sends for this run (drafts still created).
    //    A vanished approval gate must never become "no gate" (owners bypass
    //    assertApprovalThreshold, so this read is the ONLY send-side gate).
    let threshold: number | null = null;
    let capDollars: number | null = null;
    let sendBlocked = false;
    if (settings.mode === 'send') {
      const { data: modRow, error: modErr } = await this.ctx.supabase
        .from('organization_modules')
        .select('settings')
        .eq('organization_id', this.ctx.organizationId)
        .eq('module_id', 'purchase_orders')
        .maybeSingle();
      if (modErr) {
        sendBlocked = true;
      } else {
        const modSettings = ((modRow as { settings?: unknown } | null)?.settings ?? {}) as Record<
          string,
          unknown
        >;
        const rawThreshold = Number(modSettings.approvalThresholdAmount);
        threshold = Number.isFinite(rawThreshold) && rawThreshold > 0 ? rawThreshold : null;
        capDollars = settings.maxAutoSendCents != null ? settings.maxAutoSendCents / 100 : null;
      }
    }

    let created = 0;
    let sent = 0;
    let heldForReview = 0;
    let sendFailed = 0;
    let createFailed = 0;

    let skippedDuplicate = plan.skippedDuplicate;
    for (const group of plan.bySupplier) {
      // 5a. Create the draft. `draft` stays null when every line was already
      //     on order, or when no purchase order was made.
      let draft: { id: string; total: number } | null = null;
      try {
        // The database re-checks the open set under the per-org reorder lock,
        // so a manual run at the same moment cannot double-draft with this
        // one: lines it drafted first are left off here.
        const po = await this.createReorderDraft(group.supplierId, group.lines);
        skippedDuplicate += po.skippedItemIds.length;
        if (po.id !== null) {
          // The total of what was actually drafted (lines left off above are
          // not on this PO).
          const skipped = new Set(po.skippedItemIds);
          const total = po.skippedItemIds.length === 0
            ? group.total
            : group.lines
                .filter((l) => !skipped.has(l.itemId))
                .reduce((sum, l) => sum + l.quantityOrdered * l.unitCost, 0);
          draft = { id: po.id, total };
        }
      } catch (e) {
        // A save whose answer was lost or unreadable may have committed.
        // Read once for its draft; only a draft that is proven to exist is
        // counted as created.
        const found = await this.findDraftOfUnreadableSave(e, group.supplierId);
        if (found.outcome === 'found') {
          draft = { id: found.id, total: found.total ?? group.total };
          void audit(
            {
              event: 'purchase_order.created',
              entityType: 'purchase_order',
              entityId: found.id,
              extra: {
                po_number: found.poNumber,
                supplier_id: group.supplierId,
                found_after_unanswered_save: true,
              },
            },
            this.ctx,
          );
        } else {
          createFailed++;
          void reportError(e, {
            // 'unknown': the read for the draft failed too, so whether a
            // draft exists is not known.
            tag:
              found.outcome === 'unknown'
                ? 'auto_reorder.create_reread_failed'
                : 'auto_reorder.create_failed',
            organizationId: this.ctx.organizationId,
            extra: { supplierId: group.supplierId },
          });
        }
      }
      if (draft === null) continue;
      created++;
      if (settings.mode !== 'send') continue;

      // 5b. Mark it as ordered. A failure here leaves the draft: an open
      //     purchase order, so later runs leave its items out.
      try {
        // shouldAutoSend never sends unbounded: it requires a ceiling (cap or
        // threshold) and the total under it. sendBlocked (a failed settings
        // read) forces a hold.
        if (!sendBlocked && shouldAutoSend(draft.total, capDollars, threshold)) {
          await this.updateStatus(draft.id, 'ordered');
          sent++;
        } else {
          heldForReview++; // left as a draft for a human
        }
      } catch (e) {
        sendFailed++;
        void reportError(e, {
          tag: 'auto_reorder.auto_send_failed',
          organizationId: this.ctx.organizationId,
          extra: { poId: draft.id },
        });
      }
    }

    return {
      created,
      sent,
      heldForReview,
      skippedDuplicate,
      skippedNoSupplier: plan.skippedNoSupplier,
      supplierFailures: sendFailed + createFailed,
      sendFailed,
      createFailed,
    };
  }

  /**
   * After a reorder draft's create threw (runAutoReorder): was a draft made
   * all the same? Only asked of a save whose answer was lost or unreadable
   * (unreadableSaveNumber); any other failure wrote nothing ('none', no
   * read). ONE read, for this organization's draft with the number the save
   * was sent with, for this supplier, created by this run's actor. Exactly
   * one row proves it ('found'); no row, or more than one, proves nothing
   * ('none'); a failed read is 'unknown'.
   */
  private async findDraftOfUnreadableSave(
    e: unknown,
    supplierId: string | null,
  ): Promise<
    | { outcome: 'found'; id: string; poNumber: string; total: number | null }
    | { outcome: 'none' }
    | { outcome: 'unknown' }
  > {
    const poNumber = unreadableSaveNumber(e);
    if (poNumber === null || supplierId === null) return { outcome: 'none' };
    try {
      const { data, error } = await this.ctx.supabase
        .from('purchase_orders')
        .select('id, total')
        .eq('organization_id', this.ctx.organizationId)
        .eq('po_number', poNumber)
        .eq('supplier_id', supplierId)
        .eq('status', 'draft')
        .eq('created_by', this.ctx.userId)
        .limit(2);
      if (error) return { outcome: 'unknown' };
      const rows = (data ?? []) as Array<{ id?: string | null; total?: number | string | null }>;
      const row = rows.length === 1 ? rows[0] : undefined;
      if (!row?.id) return { outcome: 'none' };
      const total = row.total == null ? NaN : Number(row.total);
      return {
        outcome: 'found',
        id: row.id,
        poNumber,
        total: Number.isFinite(total) ? total : null,
      };
    } catch {
      return { outcome: 'unknown' };
    }
  }
}

/**
 * A draft run's failed suppliers (S31). supplierFailures reaches the person
 * (the Server Actions return it, the reorder toast shows it), so a supplier's
 * words are a refusal the app wrote, else the fixed sentence; the unexpected
 * failures are reported once for the run.
 */
function draftFailures(tag: string, organizationId: string): RowFailures {
  return new RowFailures(tag, {
    organizationId,
    message: 'Could not create the draft for this supplier.',
  });
}
