import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';

import {
  can,
  exchangeStatusStaffLabel,
  formatOrderNumber,
  mapReturnError,
  originalExchangeLineFor,
  parseExchangeCandidates,
  parseExchangeStatus,
  returnLineLabel,
  RETURN_ERROR_WORDS,
  variantLabel,
  parseReturnBody,
  parseRestockOptions,
  randomRequestUuid,
  type ExchangeCandidatesAnswer,
  type OrderReturnView,
  type RestockOptions,
  type ReturnApproveDecision,
  type ReturnLineDecision,
  type ReturnRefusalAction,
  type ReturnStatus as CoreReturnStatus,
  type ReturnStepsRequest,
} from '@stockpilot/core';

import { reportError } from '@/lib/error-reporter';
import { exchangeCreateEnabled } from '@/lib/returns/exchange-switch';
import { createAdminClient } from '@/lib/supabase/admin';
import { maybeSendReturnPrompt } from '@/server/email/return-prompt';
import {
  RETURN_CLOSED_LINE_COLUMNS,
  returnClosedPayload,
  returnCreatedPayload,
  type ReturnClosedLine,
} from '@/server/lib/export-event-payloads';
import { orderIdForReturnToken } from '@/server/lib/order-secrets';
import {
  publishOutboxEvent,
  publishOutboxEventForResolvedOrganization,
  type OutboxEventInput,
} from '@/server/lib/outbox-events';

import { audit, insertAuditRowReported } from './audit';
import {
  assertModuleEnabled,
  assertPermission,
  ServiceError,
  withContext,
  type ServiceContext,
} from './context';
import { dispatchEvent } from './integration-events';
import { fetchAllRowsByIds, reportDegradedRead } from './lib/fetch-by-ids';
import { invalidateInventoryListAfterWrite } from './lib/inventory-list-cache';
import type { PrepareForHandoverResult } from './order-requests';
import { notifyRequesterReturnEvent, notifyStaffNewReturnRequest, type RequesterReturnEvent } from './returns-notify';
import {
  buildReturnListPage,
  buildReturnWorkbench,
  type ReturnListPage,
  type ReturnListQuery,
  type ReturnWorkbench,
} from './returns-workbench';
import { aal2DatabaseRefusal } from './lib/aal2-database-refusal';
import { cleanItemName, orderRentalHint, orderRentalItemId, orderRentalRefusal } from './order-rental-refusal';

/**
 * Returns / RMA service (returns RX-1, migration 0394).
 *
 *   requested ──approve──▶ approved ──receive──▶ received ──close──▶ closed
 *       │                     │
 *       ├──deny──▶ denied     └──cancel──▶ cancelled
 *       └──cancel──▶ cancelled
 *
 * EVERY TRANSITION IS A DATABASE FUNCTION (0394). create_return_request,
 * approve_return (optionally receiving at the counter), deny_return,
 * receive_return, cancel_return, plan_return_dispositions and close_return
 * gate in their own bodies (signed in; a member; the returns module;
 * returns:manage; write access to the order's warehouse) and take the RMA
 * row lock, so this service never writes a return table itself. The checks
 * here (module, permission, MFA) are the friendly early refusal and the MFA
 * floor, which the functions do not hold.
 *
 * INVENTORY CORRECTNESS. Stock moves only in close_return, through the frozen
 * public.process_return_disposition wrapper and the restated ledger body: per
 * line, Staging (today's leg), the original rack proven by draw provenance
 * and revalidated under lock, or scrap (net zero). On hand, holdings,
 * movements, the durable budget, the applied latch and the header close
 * commit together or not at all. Approval and receipt move nothing.
 *
 * SIDE EFFECTS ONLY ON `changed: true`. Audit, the integration event, the
 * outbox and every notification are emitted by the call that changed state;
 * a replay (same key, same body) or an "already" answer emits nothing.
 *
 * ERRORS. A refusal is mapped by its database hint through core's
 * return-error-map (never by message text): the ServiceError carries the
 * plan's words and `details.reason` (and `details.detail` for structured
 * refusals such as a failed revalidation).
 *
 * Reads (list, workbench, get) accept returns:read or returns:manage.
 */

/** Return lifecycle status (core `order-returns-view.ts`), re-exported unchanged. */
export type ReturnStatus = CoreReturnStatus;

export type ReturnReasonCode = 'damaged' | 'wrong_item' | 'end_of_year' | 'overage' | 'other';

export type ReturnDisposition = 'restock' | 'scrap';

/** Legal `from → to` edges (mirrors the 0154 matrix; documentation for callers). */
export const ALLOWED_RETURN_TRANSITIONS: Record<ReturnStatus, readonly ReturnStatus[]> = {
  requested: ['approved', 'denied', 'cancelled'],
  approved: ['received', 'cancelled'],
  received: ['closed'],
  closed: [],
  denied: [],
  cancelled: [],
};

/** A `returns` row as the service hands it back. */
export interface ReturnRow {
  id: string;
  organization_id: string;
  order_request_id: string;
  return_number: string | null;
  status: ReturnStatus;
  source: 'internal' | 'requester';
  reason_code: ReturnReasonCode | null;
  notes: string | null;
  denial_reason: string | null;
  requested_by: string | null;
  requester_email: string | null;
  requester_name: string | null;
  approved_by: string | null;
  approved_at: string | null;
  received_by: string | null;
  received_at: string | null;
  closed_by: string | null;
  closed_at: string | null;
  denied_by: string | null;
  denied_at: string | null;
  /** 0393: {requested_by|approved_by|received_by|closed_by|denied_by: when}
   *  for people who deleted their account ('*' selects carry it). */
  deleted_users?: unknown;
  created_at: string;
  updated_at: string;
}

/** A `returns` row plus the parent order's number (SO- handle). */
export interface ReturnRowWithOrder extends ReturnRow {
  order_number: number | null;
}

export interface ReturnLineRow {
  id: string;
  return_id: string;
  organization_id: string;
  order_request_line_id: string;
  item_id: string;
  quantity: number;
  disposition: ReturnDisposition;
  applied: boolean;
  created_at: string;
}

export interface ReturnWithLines extends ReturnRowWithOrder {
  lines: ReturnLineRow[];
}

export interface ListReturnsFilters {
  status?: ReturnStatus | ReturnStatus[];
  orderRequestId?: string;
}

/** A still-returnable source line on a fulfilled order (drives the create dialog). */
export interface ReturnableLine {
  orderRequestLineId: string;
  itemId: string;
  itemName: string | null;
  itemSku: string | null;
  quantityFulfilled: number;
  /** Durable budget minus live pending demand (the number the cap trigger uses). */
  quantityRemaining: number;
}

export interface CreateFromOrderInput {
  reasonCode?: ReturnReasonCode | null;
  notes?: string | null;
  lines: Array<{
    orderRequestLineId: string;
    quantity: number;
    disposition?: ReturnDisposition;
    itemId?: string;
    exchange?: unknown;
  }>;
  /** "The item is here" (off by default): the counter channel; the
   *  workbench then offers "Approve and receive". Never a silent receipt. */
  itemIsHere?: boolean;
}

/** Returnable order statuses: 'completed', or the legacy 'delivered'. */
const RETURNABLE_ORDER_STATUSES = new Set<string>(['completed', 'delivered']);

/**
 * The read projection for a `returns` row plus the parent order's number.
 * The constraint is named: RX-2 adds a second relationship between the two
 * tables (the replacement link), so every embed between them is hinted.
 */
const RETURN_SELECT_WITH_ORDER = '*, order_request:order_requests!order_request_id (order_number)';

type ReturnRowEmbed = ReturnRow & {
  order_request?: { order_number: number | null } | { order_number: number | null }[] | null;
};

function withOrderNumber(row: ReturnRowEmbed): ReturnRowWithOrder {
  const { order_request: embed, ...rest } = row;
  const order = Array.isArray(embed) ? (embed[0] ?? null) : (embed ?? null);
  return { ...rest, order_number: order?.order_number ?? null };
}

/**
 * Live PENDING return demand per source line (unapplied lines on live
 * headers), exactly what the 0153 cap trigger counts. The header-status
 * filter runs in JS (pattern #23). Batched and paged (no cap on order lines).
 */
export async function pendingReturnQuantitiesByLine(
  client: SupabaseClient,
  organizationId: string,
  orderRequestLineIds: string[],
): Promise<Map<string, number>> {
  const pending = new Map<string, number>();
  if (orderRequestLineIds.length === 0) return pending;

  const data = await fetchAllRowsByIds<{
    order_request_line_id: string;
    quantity: number | null;
    applied: boolean;
    return: { status: string } | { status: string }[] | null;
  }>(
    orderRequestLineIds,
    (batch) => (from, to) =>
      client
        .from('return_lines')
        .select('order_request_line_id, quantity, applied, return:returns!return_id (status)')
        .eq('organization_id', organizationId)
        .in('order_request_line_id', batch)
        .eq('applied', false)
        .order('id')
        .range(from, to),
  );

  for (const row of data) {
    const header = Array.isArray(row.return) ? (row.return[0] ?? null) : (row.return ?? null);
    const status = header?.status;
    if (status === 'cancelled' || status === 'denied') continue;
    const qty = Number(row.quantity) || 0;
    if (qty <= 0) continue;
    pending.set(row.order_request_line_id, (pending.get(row.order_request_line_id) ?? 0) + qty);
  }
  return pending;
}

/** The order-side view of its returns (core `order-returns-view.ts`). */
export type OrderReturnWithLines = OrderReturnView;

/**
 * The order page's returns read: every return against an order with its
 * lines, oldest first. Ungated on purpose (RLS: every member reads returns);
 * a return that happened stays visible on the order page. Flat select (no
 * embed to order_requests), so RX-2's second relationship cannot make it
 * ambiguous.
 */
export async function loadOrderReturns(
  client: SupabaseClient,
  organizationId: string,
  orderRequestId: string,
): Promise<OrderReturnWithLines[]> {
  const { data, error } = await client
    .from('returns')
    .select(
      `id, return_number, status, reason_code, notes, created_at, closed_at,
       lines:return_lines (id, order_request_line_id, item_id, quantity, disposition, applied)`,
    )
    .eq('organization_id', organizationId)
    .eq('order_request_id', orderRequestId)
    .order('created_at', { ascending: true });
  if (error) throw new ServiceError('internal_error', error.message);

  type RawLine = {
    id: string;
    order_request_line_id: string;
    item_id: string;
    quantity: number | string | null;
    disposition: string;
    applied: boolean | null;
  };
  type Raw = {
    id: string;
    return_number: string | null;
    status: string;
    reason_code: string | null;
    notes: string | null;
    created_at: string;
    closed_at: string | null;
    lines: RawLine[] | RawLine | null;
  };
  const rows = (data as Raw[] | null) ?? [];
  const exchangeLines = await loadOriginalExchangeLines(client, organizationId, rows.map((r) => r.id));
  return rows.map((r) => {
    const rawLines = Array.isArray(r.lines) ? r.lines : r.lines ? [r.lines] : [];
    return {
      id: r.id,
      returnNumber: r.return_number ?? null,
      status: r.status,
      reasonCode: r.reason_code ?? null,
      notes: r.notes ?? null,
      createdAt: r.created_at,
      closedAt: r.closed_at ?? null,
      lines: rawLines.map((l) => ({
        orderRequestLineId: l.order_request_line_id,
        itemId: l.item_id,
        quantity: Number(l.quantity) || 0,
        disposition: l.disposition,
        applied: l.applied === true,
      })),
      exchangeLines: exchangeLines.get(r.id) ?? [],
    };
  });
}

/**
 * Returns RX-2 (plan 3.6.9): the original order's returns section names each
 * RMA's exchange, "Exchange: Large ×1 → SO-000103 (Waiting for returned
 * item)", from ONE batched return_overview read for the order's RMAs (none
 * when the order has none) and one item read for the labels. A failed read
 * leaves the lines out (reported); the RMA rows still show.
 */
async function loadOriginalExchangeLines(
  client: SupabaseClient,
  organizationId: string,
  returnIds: string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (returnIds.length === 0) return out;
  type Ov = {
    id: string;
    status: string;
    kind: string | null;
    exchange_status: string | null;
    replacement_order_number: number | null;
    replacement_status?: string | null;
    replacement_owed?: number | string | null;
    exchange_lines: Array<{
      status: string;
      requested_item_id: string | null;
      requested_quantity: number | string | null;
      approved_item_id: string | null;
      approved_quantity: number | string | null;
    }> | null;
  };
  try {
    const rows = await fetchAllRowsByIds<Ov>(returnIds, (batch) => (from, to) =>
      client
        .from('return_overview')
        .select('id, status, kind, exchange_status, replacement_order_number, replacement_status, replacement_owed, exchange_lines')
        .eq('organization_id', organizationId)
        .eq('kind', 'exchange')
        .in('id', batch)
        .order('id')
        .range(from, to),
    );
    if (rows.length === 0) return out;
    const itemIds = new Set<string>();
    for (const r of rows) {
      for (const x of r.exchange_lines ?? []) {
        const id = x.approved_item_id ?? x.requested_item_id;
        if (id) itemIds.add(id);
      }
    }
    const items = itemIds.size
      ? await fetchAllRowsByIds<{ id: string; name: string | null; variant_size: string | null; variant_width: string | null; variant_color: string | null; jersey_number: string | null }>(
          [...itemIds],
          (batch) => (from, to) =>
            client
              .from('inventory_items')
              .select('id, name, variant_size, variant_width, variant_color, jersey_number')
              .eq('organization_id', organizationId)
              .in('id', batch)
              .order('id')
              .range(from, to),
        )
      : [];
    const label = new Map(
      items.map((i) => [
        i.id,
        returnLineLabel(
          i.name,
          variantLabel({ size: i.variant_size, width: i.variant_width, color: i.variant_color, jerseyNumber: i.jersey_number }),
        ),
      ]),
    );
    for (const r of rows) {
      const status = parseExchangeStatus(r.exchange_status);
      // Desk check F9: a replacement closed with part never sent says so.
      const words = exchangeStatusStaffLabel(status, {
        returnStatus: r.status,
        replacementStatus: r.replacement_status ?? null,
        replacementOwed: r.replacement_owed === undefined || r.replacement_owed === null ? null : Number(r.replacement_owed),
      });
      // Returns RX-3 PR stage, polish (d): declined and cancelled lines are
      // listed too, each in its own words (core originalExchangeLineFor).
      const sentences: string[] = [];
      for (const x of r.exchange_lines ?? []) {
        const id = x.approved_item_id ?? x.requested_item_id;
        sentences.push(
          originalExchangeLineFor({
            status: x.status,
            itemLabel: id ? (label.get(id) ?? 'Item') : null,
            quantity: Number(x.approved_quantity ?? x.requested_quantity) || 0,
            replacementOrderNumber: r.replacement_order_number,
            exchangeStatus: status,
            statusWords: words,
          }),
        );
      }
      if (sentences.length > 0) out.set(r.id, sentences);
    }
  } catch (err) {
    reportDegradedRead('orders.returns.exchange_lines', err, { returns: returnIds.length });
  }
  return out;
}

// ── Database refusals ─────────────────────────────────────────────────────

/**
 * A PostgREST error -> the ServiceError the plan's contract names. `action`
 * (B21, 13.16) names the replacement action a function call can be refused
 * orders_approve for, so the words say what needs order approval; every call
 * of such a function passes it (a guard in returns-exchange.test.ts).
 */
export function returnRpcError(
  error: { code?: string | null; hint?: string | null; message?: string | null; details?: string | null },
  opts: { action?: ReturnRefusalAction | null } = {},
): ServiceError {
  // A session that owes its authenticator code: the step-up refusal.
  const owesCode = aal2DatabaseRefusal(error);
  if (owesCode) return owesCode;
  // A replacement order cannot carry a rental line: its own sentence, where
  // the exchange line can be changed or declined.
  const rental = orderRentalRefusal(error, 'return');
  if (rental) return rental;
  const mapped = mapReturnError(error, opts);
  if (mapped.code === 'internal_error') {
    return new ServiceError('internal_error', error.message ?? 'return rpc failed', { reason: 'failed' });
  }
  const details: Record<string, unknown> = { reason: mapped.reason };
  if (mapped.retryable) details.retryable = true;
  if (mapped.detail) details.detail = mapped.detail;
  // RX-2: replacement_unavailable's [{itemId, needed, available}] (the numbers first, D19).
  else if (mapped.detailList) details.detail = mapped.detailList;
  else if (error.details && /^[a-z_]+$/.test(error.details.trim())) details.detail = error.details.trim();
  return new ServiceError(mapped.code, mapped.message, details);
}

/** Every `itemId` string in a request body (lowercased), however deep. */
function collectItemIds(value: unknown, into: Set<string>, depth = 0): void {
  if (depth > 6 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const v of value) collectItemIds(v, into, depth + 1);
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k === 'itemId' && typeof v === 'string') into.add(v.toLowerCase());
    else collectItemIds(v, into, depth + 1);
  }
}

function asObject(data: unknown): Record<string, unknown> {
  return data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// ── Answers ───────────────────────────────────────────────────────────────

export interface ReturnTransitionAnswer {
  /** True only for the call that changed state. */
  changed: boolean;
  status: ReturnStatus;
  /** Who and when, for "Already marked received by …" (changed false). */
  by: string | null;
  byName: string | null;
  at: string | null;
}

export interface ReturnApproveAnswer {
  changed: boolean;
  replay: boolean;
  status: ReturnStatus;
  revision: number;
  /** RX-2: the linked replacement order the approval created (null for a return only). */
  replacement: ReturnReplacementSummary | null;
}

/** RX-2: a replacement order as the RMA functions answer it (_return_replacement_summary). */
export interface ReturnReplacementSummary {
  orderId: string;
  orderNumber: number | null;
  status: string | null;
  /** Something owed is not held (approved "on backorder", or short since). */
  short: boolean;
  revision: number | null;
  lines: Array<{ itemId: string; orderLineId: string | null; requested: number; held: number }>;
}

/** RX-2: change_return_replacement's answer (substitution or a re-issue after a cancel). */
export interface ReturnReplacementChangeAnswer {
  changed: boolean;
  replay: boolean;
  status: ReturnStatus;
  revision: number;
  /** 'substitute' (the live replacement was swapped) or 'reissue' (a new one after a cancel). */
  mode: 'substitute' | 'reissue' | null;
  cancelledOrderId: string | null;
  replacement: ReturnReplacementSummary | null;
}

/** RX-2: cancel_return_replacement's answer. */
export interface ReturnReplacementCancelAnswer {
  changed: boolean;
  status: ReturnStatus;
  revision: number | null;
  cancelledOrderId: string | null;
  /** The picked batch went back to Staging on record (X-1). */
  drawn: boolean;
  /** It was out for delivery: ask the driver to bring it back. */
  inTransit: boolean;
}

/** RX-2: decline_return_replacement's answer ("Close as return only", desk check F9). */
export interface ReturnDeclineReplacementAnswer {
  changed: boolean;
  status: ReturnStatus;
  revision: number | null;
  /** How many exchange lines were closed as return only. */
  declined: number;
}

/** RX-4: close_return_replacement_rest's answer ("Close the rest", 0397). */
export interface ReturnCloseReplacementRestAnswer {
  changed: boolean;
  /** An earlier "Close the rest" already closed it: nothing was written. */
  replay: boolean;
  status: ReturnStatus;
  /** The RMA's revision, unchanged by the close (a non-head decision). */
  revision: number | null;
  closedOrderId: string | null;
}

/** RX-2: release_return_replacement_early's answer. */
export interface ReturnReleaseEarlyAnswer {
  changed: boolean;
  replay: boolean;
  status: ReturnStatus;
  orderId: string | null;
  releasedAt: string | null;
  /** The return was already received: nothing to release. */
  notNeeded: boolean;
}

/** RX-2: the prepare chain's answer (plan 3.3.8). */
export interface ReturnPrepareAnswer extends PrepareForHandoverResult {
  orderId: string;
}

/** The replacement summary in an RMA function's answer, read defensively. */
export function parseReplacementSummary(raw: unknown): ReturnReplacementSummary | null {
  const r = asObject(raw);
  const orderId = str(r.orderId);
  if (!orderId) return null;
  return {
    orderId,
    orderNumber: num(r.orderNumber),
    status: str(r.status),
    short: r.short === true,
    revision: num(r.revision),
    lines: (Array.isArray(r.lines) ? r.lines : []).map((raw2) => {
      const l = asObject(raw2);
      return {
        itemId: str(l.itemId) ?? '',
        orderLineId: str(l.orderLineId),
        requested: Number(l.requested) || 0,
        held: Number(l.held) || 0,
      };
    }),
  };
}

/** One exchange line's state and who asked for it (the approval event). */
export interface ExchangeLineKind {
  status?: string | null;
  requested_by_kind?: string | null;
}

/**
 * The requester's message for an approval (plan 3.6.8; review fix P28;
 * RX-3): a replacement issued is "exchange approved" (reserved, or not in
 * stock yet), or, when staff added every exchange line to a return the
 * requester asked for, "the warehouse added a replacement for you"; no
 * replacement issued is "approved", or, when the requester asked for an
 * exchange and every line of it was declined, "Exchange declined. Your
 * return was approved." Unread lines (null) give the plain words.
 */
export function requesterApprovalEvent(
  replacement: { short: boolean } | null,
  lines: readonly ExchangeLineKind[] | null,
): RequesterReturnEvent {
  const rows = lines ?? [];
  if (replacement) {
    const staffAdded = rows.length > 0 && rows.every((r) => r.requested_by_kind === 'staff');
    if (staffAdded) return replacement.short ? 'return_approved_replacement_added_short' : 'return_approved_replacement_added';
    return replacement.short ? 'exchange_approved_short' : 'exchange_approved';
  }
  const askedByRequester = rows.some((r) => r.requested_by_kind === 'requester' || r.requested_by_kind === 'portal_customer');
  return askedByRequester && rows.every((r) => r.status !== 'approved') ? 'exchange_declined' : 'approved';
}

export interface ReturnPlanAnswer {
  changed: boolean;
  appended: number;
  planSeq: number;
}

export interface ReturnCloseLine {
  returnLineId: string;
  itemId: string;
  quantity: number;
  disposition: ReturnDisposition;
  target: 'staging' | 'original' | 'source' | null;
  locationId: string | null;
  legs: Array<{ locationId: string | null; quantity: number; destination: 'rack' | 'staging' }>;
}

export interface ReturnCloseAnswer extends ReturnTransitionAnswer {
  lines: ReturnCloseLine[];
}

export type ReturnStepOutcome = 'done' | 'already' | 'refused';

export interface ReturnStepResult {
  step: 'approve' | 'receive' | 'process';
  outcome: ReturnStepOutcome;
  reason?: string;
  message?: string;
  /** RX-2: a refusal's structured detail (replacement_unavailable's
   *  [{itemId, needed, available}]: the numbers first, D19). */
  detail?: unknown;
  /** RX-2 review fix P23: what a done approval created (the RMA's status and
   *  the replacement order), for core's approvalOutcomeLine on both screens. */
  approval?: { status: ReturnStatus; replacement: ReturnReplacementSummary | null };
}

/** The header facts the side effects need, read once after a change. */
interface ReturnFacts {
  id: string;
  returnNumber: string | null;
  source: string;
  orderRequestId: string;
  warehouseId: string | null;
  orderNumber: number | null;
}

export class RMAService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new RMAService(await withContext());
  }

  /** Build from a ServiceContext resolved by `withApiContext` in an API route. */
  static forApiContext(ctx: ServiceContext) {
    return new RMAService(ctx);
  }

  /** Writes: module on, returns:manage, and the MFA floor. */
  /**
   * A rental line's refusal from an RMA action that issues or changes a
   * replacement, named. Null for any other error (the caller maps it as
   * before). The name is read as the caller, only when the id is an item this
   * return's exchange asks for (its own exchange lines, or the items in the
   * body just sent), and a read that fails or finds nothing leaves the
   * sentence unnamed: the refusal itself is never changed.
   */
  private async rentalExchangeRefusal(
    returnId: string | null,
    error: { hint?: string | null; details?: string | null },
    sent: unknown,
  ): Promise<ServiceError | null> {
    if (!orderRentalHint(error)) return null;
    let name: string | null = null;
    const itemId = orderRentalItemId(error);
    if (itemId) {
      try {
        const ids = new Set<string>();
        collectItemIds(sent, ids);
        if (!ids.has(itemId) && returnId) {
          const { data } = await this.ctx.supabase
            .from('return_exchange_lines')
            .select('requested_item_id, approved_item_id')
            .eq('organization_id', this.ctx.organizationId)
            .eq('return_id', returnId);
          for (const r of (data as Array<Record<string, unknown>> | null) ?? []) {
            for (const k of ['requested_item_id', 'approved_item_id']) {
              if (typeof r[k] === 'string') ids.add((r[k] as string).toLowerCase());
            }
          }
        }
        if (ids.has(itemId)) {
          const { data } = await this.ctx.supabase
            .from('inventory_items')
            .select('name')
            .eq('organization_id', this.ctx.organizationId)
            .eq('id', itemId)
            .is('deleted_at', null)
            .maybeSingle();
          name = cleanItemName((data as { name?: unknown } | null)?.name);
        }
      } catch {
        name = null;
      }
    }
    return orderRentalRefusal(error, 'return', name);
  }

  private gate() {
    assertModuleEnabled(this.ctx, 'returns');
    assertPermission(this.ctx, 'returns:manage');
  }

  /** Reads: module on, returns:read or returns:manage (manage implies read). */
  private gateRead() {
    assertModuleEnabled(this.ctx, 'returns');
    assertPermission(this.ctx, can(this.ctx, 'returns:manage') ? 'returns:manage' : 'returns:read');
  }

  // ── Reads ────────────────────────────────────────────────────────────

  async list(filters: ListReturnsFilters = {}): Promise<ReturnRowWithOrder[]> {
    this.gateRead();
    let query = this.ctx.supabase
      .from('returns')
      .select(RETURN_SELECT_WITH_ORDER)
      .eq('organization_id', this.ctx.organizationId)
      .order('created_at', { ascending: false });
    if (filters.orderRequestId) query = query.eq('order_request_id', filters.orderRequestId);
    if (filters.status) {
      const statuses = Array.isArray(filters.status) ? filters.status : [filters.status];
      // in-list-bound: return statuses are a fixed enum of a few values
      query = query.in('status', statuses);
    }
    const { data, error } = await query;
    if (error) throw new ServiceError('internal_error', error.message);
    return ((data as ReturnRowEmbed[] | null) ?? []).map(withOrderNumber);
  }

  /** The list page: filters, search, keyset paging at 25 (plan 3.10). */
  async listPage(query: ReturnListQuery): Promise<ReturnListPage> {
    this.gateRead();
    return buildReturnListPage(this.ctx, query);
  }

  async get(id: string): Promise<ReturnWithLines> {
    this.gateRead();
    const { data: header, error: headerError } = await this.ctx.supabase
      .from('returns')
      .select(RETURN_SELECT_WITH_ORDER)
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (headerError) throw new ServiceError('internal_error', headerError.message);
    if (!header) throw new ServiceError('not_found', 'Return not found.');

    const { data: lines, error: linesError } = await this.ctx.supabase
      .from('return_lines')
      .select('*')
      .eq('organization_id', this.ctx.organizationId)
      .eq('return_id', id)
      .order('created_at', { ascending: true });
    if (linesError) throw new ServiceError('internal_error', linesError.message);

    return { ...withOrderNumber(header as ReturnRowEmbed), lines: (lines as ReturnLineRow[] | null) ?? [] };
  }

  /** Everything the workbench shows, in one call (plan 4 RX-1). */
  async workbench(id: string): Promise<ReturnWorkbench> {
    this.gateRead();
    return buildReturnWorkbench(this.ctx, id);
  }

  /** The destination read (return_restock_options): staff only. */
  async restockOptions(id: string): Promise<RestockOptions> {
    this.gateRead();
    await this.factsInActiveOrg(id);
    const { data, error } = await this.ctx.supabase.rpc('return_restock_options', { p_return_id: id });
    if (error) throw returnRpcError(error);
    return parseRestockOptions(data);
  }

  /**
   * The returnable lines of a fulfilled order with what remains per line
   * (durable budget minus live pending demand), for the create dialog.
   * Empty when the order is not returnable.
   */
  async returnableLinesForOrder(orderRequestId: string): Promise<ReturnableLine[]> {
    this.gate();
    const { data: order, error: orderError } = await this.ctx.supabase
      .from('order_requests')
      .select('id, status')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', orderRequestId)
      .maybeSingle();
    if (orderError) throw new ServiceError('internal_error', orderError.message);
    if (!order) return [];
    if (!RETURNABLE_ORDER_STATUSES.has((order as { status: string }).status)) return [];

    const { data: orderLines, error: linesError } = await this.ctx.supabase
      .from('order_request_lines')
      .select(
        `id, item_id, quantity_fulfilled, returned_quantity,
         item:inventory_items!item_id (id, name, sku)`,
      )
      .eq('order_request_id', orderRequestId);
    if (linesError) throw new ServiceError('internal_error', linesError.message);
    return returnableLinesFrom(this.ctx.supabase, this.ctx.organizationId, orderLines as RawOrderLine[] | null);
  }

  // ── Create ───────────────────────────────────────────────────────────

  /**
   * Create a 'requested' return from a fulfilled order: header, lines and the
   * created decision in ONE transaction (create_return_request). Idempotent on
   * (caller, key): the same key and body replays the RMA; another body under
   * the key is refused. A body without a key (installed phones before RX-1)
   * gets a fresh key per request, exactly as safe as before (plan A-4).
   */
  async createFromOrder(
    orderRequestId: string,
    input: CreateFromOrderInput,
    opts: { idempotencyKey?: string | null } = {},
  ): Promise<ReturnWithLines & { replay: boolean; channel: 'staff' | 'counter' }> {
    this.gate();
    const parsed = parseReturnBody('create', { ...input, idempotencyKey: opts.idempotencyKey ?? undefined });
    if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'return_invalid' });
    const body = parsed.value;
    // RX-2 kill switch (plan 10.2): with RETURNS_EXCHANGE_CREATE=off a new
    // exchange is refused before anything runs; returns go through.
    if (!exchangeCreateEnabled() && body.lines.some((l) => l.exchange)) {
      throw returnRpcError({ hint: 'exchange_not_available' });
    }

    await this.assertOrderInActiveOrg(orderRequestId);

    // The item identity assertion is kept: the database stamps the item from
    // the source line, and a client that names another item is refused.
    if (body.lines.some((l) => l.itemId)) {
      await this.assertLineItems(orderRequestId, body.lines);
    }

    const key = body.idempotencyKey ?? randomRequestUuid();
    const request = {
      reasonCode: body.reasonCode ?? null,
      notes: body.notes ?? null,
      itemIsHere: body.itemIsHere === true,
      lines: body.lines.map((l) => ({
        orderRequestLineId: l.orderRequestLineId,
        quantity: l.quantity,
        disposition: l.disposition ?? 'restock',
        ...(l.exchange !== undefined ? { exchange: l.exchange } : {}),
      })),
    };
    const { data, error } = await this.ctx.supabase.rpc('create_return_request', {
      p_order_id: orderRequestId,
      p_request: request,
      p_key: key,
    });
    if (error) throw (await this.rentalExchangeRefusal(null, error, request)) ?? returnRpcError(error);
    const answer = asObject(data);
    const returnId = str(answer.returnId);
    if (!returnId) throw new ServiceError('internal_error', 'create_return_request returned no id', { reason: 'failed' });
    const replay = answer.replay === true;
    const channel = answer.channel === 'counter' ? 'counter' : 'staff';

    const created = await this.get(returnId);

    if (answer.changed === true) {
      await audit(
        {
          event: 'return.created',
          entityType: 'return',
          entityId: returnId,
          extra: {
            orderRequestId,
            returnNumber: created.return_number,
            lineCount: created.lines.length,
            source: 'internal',
            channel,
            exchangeLines: request.lines.filter((l) => l.exchange).length,
          },
        },
        this.ctx,
      );
      void dispatchEvent(this.ctx.organizationId, 'return.created', {
        id: returnId,
        returnNumber: created.return_number,
        orderNumber: formatOrderNumber(created.order_number) ?? orderRequestId.slice(0, 8).toUpperCase(),
      });
      await publishOutboxEvent(
        this.ctx,
        returnCreatedEvent(returnId, created.return_number, orderRequestId),
      );
    }

    return { ...created, replay, channel };
  }

  private async assertLineItems(
    orderRequestId: string,
    lines: Array<{ orderRequestLineId: string; itemId?: string }>,
  ): Promise<void> {
    const ids = lines.map((l) => l.orderRequestLineId);
    const ctx = this.ctx;
    const rows = await fetchAllRowsByIds<{ id: string; item_id: string }>(
      ids,
      (batch) => (from, to) =>
        ctx.supabase
          .from('order_request_lines')
          .select('id, item_id')
          .eq('order_request_id', orderRequestId)
          .in('id', batch)
          .order('id')
          .range(from, to),
    );
    const byId = new Map(rows.map((r) => [r.id, r.item_id]));
    for (const l of lines) {
      if (l.itemId && byId.get(l.orderRequestLineId) !== l.itemId) {
        throw new ServiceError(
          'validation_error',
          'A return line item must match the item fulfilled on that order line.',
          { reason: 'return_invalid', orderRequestLineId: l.orderRequestLineId },
        );
      }
    }
  }

  // ── Lifecycle ────────────────────────────────────────────────────────

  /**
   * requested → approved with every line's disposition and destination
   * (approve_return). With `receiveNow` (the counter, off by default) it is
   * received in the same transaction. Moves no stock. Idempotent on
   * (RMA, expected revision).
   */
  async approve(
    id: string,
    input: { expectedRevision: number; decision: ReturnApproveDecision; receiveNow?: boolean },
  ): Promise<ReturnApproveAnswer> {
    this.gate();
    const parsed = parseReturnBody('approve', input.decision);
    if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'return_invalid' });
    // RX-2 kill switch: adding a replacement to a return-only line is a new
    // exchange (G9); approving a requested one is the lifecycle and stays on.
    if (!exchangeCreateEnabled() && (parsed.value.exchange ?? []).some((x) => x.action === 'add')) {
      throw returnRpcError({ hint: 'exchange_not_available' });
    }
    const facts = await this.factsInActiveOrg(id);
    const { data, error } = await this.ctx.supabase.rpc('approve_return', {
      p_return_id: id,
      p_expected_revision: input.expectedRevision,
      p_decision: parsed.value,
      p_receive_now: input.receiveNow === true,
    });
    if (error) {
      throw (
        (await this.rentalExchangeRefusal(id, error, parsed.value)) ?? returnRpcError(error, { action: 'approve' })
      );
    }
    const answer = asObject(data);
    const status = (str(answer.status) ?? 'approved') as ReturnStatus;
    const result: ReturnApproveAnswer = {
      changed: answer.changed === true,
      replay: answer.replay === true,
      status,
      revision: num(answer.revision) ?? input.expectedRevision + 1,
      replacement: parseReplacementSummary(answer.replacement),
    };

    if (result.changed) {
      const channel = input.receiveNow ? 'counter' : 'staff';
      const plan = parsed.value.lines.map((l) => ({
        returnLineId: l.returnLineId,
        disposition: l.disposition,
        target: l.disposition === 'restock' ? (l.restock?.target ?? 'staging') : null,
        locationId: l.restock?.locationId ?? null,
      }));
      await audit(
        {
          event: 'return.approved',
          entityType: 'return',
          entityId: id,
          warehouseId: facts.warehouseId,
          extra: { revision: result.revision, channel, plan },
        },
        this.ctx,
      );
      await audit(
        { event: 'return.disposition_planned', entityType: 'return', entityId: id, extra: { channel, plan } },
        this.ctx,
      );
      void dispatchEvent(this.ctx.organizationId, 'return.approved', {
        id,
        returnNumber: facts.returnNumber,
        actorId: this.ctx.userId,
      });
      if (input.receiveNow) {
        await audit(
          { event: 'return.received', entityType: 'return', entityId: id, extra: { channel: 'counter' } },
          this.ctx,
        );
        if (result.replacement) {
          await audit(
            {
              event: 'order_request.return_received',
              entityType: 'order_request',
              entityId: result.replacement.orderId,
              warehouseId: facts.warehouseId,
              extra: { replacementForReturnId: id, returnNumber: facts.returnNumber, channel: 'counter' },
            },
            this.ctx,
          );
        }
        void dispatchEvent(this.ctx.organizationId, 'return.received', {
          id,
          returnNumber: facts.returnNumber,
          actorId: this.ctx.userId,
        });
      }
      // RX-2: the exchange approved with its linked replacement order.
      if (result.replacement) {
        const exchangeLines = await this.approvedExchangeLines(id);
        await audit(
          {
            event: 'return.exchange_approved',
            entityType: 'return',
            entityId: id,
            warehouseId: facts.warehouseId,
            extra: {
              revision: result.revision,
              channel,
              replacementOrderId: result.replacement.orderId,
              replacementOrderNumber: result.replacement.orderNumber,
              short: result.replacement.short,
              exchangeLines,
            },
          },
          this.ctx,
        );
        void dispatchEvent(this.ctx.organizationId, 'return.exchange_approved', {
          returnId: id,
          returnNumber: facts.returnNumber,
          originalOrderId: facts.orderRequestId,
          exchangeLines,
          replacementOrderId: result.replacement.orderId,
          replacementOrderNumber: formatOrderNumber(result.replacement.orderNumber),
        });
        await this.recordReplacementIssued(id, facts, result.replacement, result.revision);
      }
      // Review fix P28: a return the requester asked for, whose every
      // exchange line staff added at approval, is not "your exchange": the
      // warehouse added a replacement for them. RX-3: an exchange the
      // requester asked for, every line of it declined, is "Exchange
      // declined. Your return was approved.", never a bare "approved".
      const exchangeLines = facts.source === 'requester' ? await this.exchangeLineKinds(id) : null;
      await notifyRequesterReturnEvent({
        organizationId: this.ctx.organizationId,
        returnId: id,
        returnNumber: facts.returnNumber,
        orderId: facts.orderRequestId,
        event: requesterApprovalEvent(result.replacement, exchangeLines),
        source: facts.source,
        channel,
        linkOrderId: result.replacement?.orderId ?? null,
      });
    }
    return result;
  }

  /** Who asked for each exchange line of the RMA, and its state (one read).
   *  Null when unread: requesterApprovalEvent then falls back to the plain
   *  words (an exchange's when a replacement was issued). */
  private async exchangeLineKinds(id: string): Promise<ExchangeLineKind[] | null> {
    try {
      const { data, error } = await this.ctx.supabase
        .from('return_exchange_lines')
        .select('status, requested_by_kind')
        .eq('organization_id', this.ctx.organizationId)
        .eq('return_id', id);
      if (error) return null;
      return (data as ExchangeLineKind[] | null) ?? [];
    } catch {
      return null;
    }
  }

  /** requested → denied with a reason (1 to 1,000 characters). */
  async deny(id: string, reason: string): Promise<ReturnTransitionAnswer> {
    this.gate();
    const parsed = parseReturnBody('deny', { reason });
    if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'reason_required' });
    const facts = await this.factsInActiveOrg(id);
    const { data, error } = await this.ctx.supabase.rpc('deny_return', {
      p_return_id: id,
      p_reason: parsed.value.reason,
    });
    if (error) throw returnRpcError(error);
    const answer = await this.transitionAnswer(data, 'denied', 'deniedBy', 'deniedAt');
    if (answer.changed) {
      await audit(
        { event: 'return.denied', entityType: 'return', entityId: id, reason: parsed.value.reason },
        this.ctx,
      );
      void dispatchEvent(this.ctx.organizationId, 'return.denied', {
        id,
        returnNumber: facts.returnNumber,
        reason: parsed.value.reason,
        actorId: this.ctx.userId,
      });
      await notifyRequesterReturnEvent({
        organizationId: this.ctx.organizationId,
        returnId: id,
        returnNumber: facts.returnNumber,
        orderId: facts.orderRequestId,
        event: 'denied',
        source: facts.source,
      });
    }
    return answer;
  }

  /** approved → received. Moves no stock; already received answers changed false (P24). */
  async receive(id: string): Promise<ReturnTransitionAnswer> {
    this.gate();
    const facts = await this.factsInActiveOrg(id);
    const { data, error } = await this.ctx.supabase.rpc('receive_return', { p_return_id: id });
    if (error) throw returnRpcError(error);
    const answer = await this.transitionAnswer(data, 'received', 'receivedBy', 'receivedAt');
    if (answer.changed) {
      await audit({ event: 'return.received', entityType: 'return', entityId: id, extra: { channel: 'staff' } }, this.ctx);
      await this.recordReturnReceivedOnReplacement(id, facts);
      void dispatchEvent(this.ctx.organizationId, 'return.received', {
        id,
        returnNumber: facts.returnNumber,
        actorId: this.ctx.userId,
      });
      await notifyRequesterReturnEvent({
        organizationId: this.ctx.organizationId,
        returnId: id,
        returnNumber: facts.returnNumber,
        orderId: facts.orderRequestId,
        event: 'received',
        source: facts.source,
        channel: 'staff',
      });
    }
    return answer;
  }

  /** requested or approved → cancelled (reason optional for a return). */
  async cancel(
    id: string,
    input: { expectedRevision?: number | null; reason?: string | null } = {},
  ): Promise<ReturnTransitionAnswer> {
    this.gate();
    const parsed = parseReturnBody('cancel', input);
    if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'return_invalid' });
    const facts = await this.factsInActiveOrg(id);
    // RX-2: the live replacement before the cancel (cancel_return cancels an
    // undrawn one in the same transaction, X-2), for the order's own trail.
    const liveBefore = await this.liveReplacement(id);
    const { data, error } = await this.ctx.supabase.rpc('cancel_return', {
      p_return_id: id,
      p_expected_revision: parsed.value.expectedRevision ?? null,
      p_reason: parsed.value.reason ?? null,
    });
    if (error) throw returnRpcError(error, { action: 'cancel_return' });
    const answer = await this.transitionAnswer(data, 'cancelled', null, null);
    if (answer.changed) {
      if (liveBefore) {
        const after = await this.orderStatus(liveBefore.id);
        if (after === 'cancelled') {
          await this.recordReplacementCancelled(id, facts, liveBefore.id, liveBefore.orderNumber, 'return.cancelled');
          // A picked replacement went back to Staging (holds released either way).
          invalidateInventoryListAfterWrite(this.ctx.organizationId, 'return.cancel');
        } else if (after === 'completed' && liveBefore.status !== 'completed') {
          // 0396: the cancel closed a part-handed-over replacement as
          // delivered-partial (its rest is never sent). The order's own trail
          // is the order service's closePartial's for the same edge (RX-3 fix
          // round 1, F7), shared with "Close the rest" (RX-4).
          await this.recordClosedPartial(id, facts, liveBefore.id, liveBefore.orderNumber, 'return.cancelled');
        }
      }
      await audit(
        { event: 'return.cancelled', entityType: 'return', entityId: id, reason: parsed.value.reason ?? undefined },
        this.ctx,
      );
      void dispatchEvent(this.ctx.organizationId, 'return.cancelled', {
        id,
        returnNumber: facts.returnNumber,
        actorId: this.ctx.userId,
      });
      await notifyRequesterReturnEvent({
        organizationId: this.ctx.organizationId,
        returnId: id,
        returnNumber: facts.returnNumber,
        orderId: facts.orderRequestId,
        event: 'cancelled',
        source: facts.source,
      });
    }
    return answer;
  }

  /** While approved or received: change the destination of unapplied lines. */
  async planDispositions(id: string, lines: ReturnLineDecision[]): Promise<ReturnPlanAnswer> {
    this.gate();
    const parsed = parseReturnBody('dispositions', { lines });
    if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'return_invalid' });
    await this.factsInActiveOrg(id);
    const { data, error } = await this.ctx.supabase.rpc('plan_return_dispositions', {
      p_return_id: id,
      p_lines: parsed.value.lines,
    });
    if (error) throw returnRpcError(error);
    const answer = asObject(data);
    const result: ReturnPlanAnswer = {
      changed: answer.changed === true,
      appended: num(answer.appended) ?? 0,
      planSeq: num(answer.planSeq) ?? 0,
    };
    if (result.changed) {
      await audit(
        {
          event: 'return.disposition_planned',
          entityType: 'return',
          entityId: id,
          extra: {
            channel: 'staff',
            plan: parsed.value.lines.map((l) => ({
              returnLineId: l.returnLineId,
              disposition: l.disposition,
              target: l.disposition === 'restock' ? (l.restock?.target ?? 'staging') : null,
              locationId: l.restock?.locationId ?? null,
            })),
          },
        },
        this.ctx,
      );
    }
    return result;
  }

  /**
   * received → closed: optional changed plans and the stock move in ONE
   * transaction (close_return). A planned rack that failed revalidation
   * raises restock_location_unavailable: nothing moved, the RMA stays
   * received, and this records the refusal in the audit log.
   */
  async close(
    id: string,
    input: { lines?: ReturnLineDecision[] | null; expectedPlanSeq?: number | null } = {},
  ): Promise<ReturnCloseAnswer> {
    this.gate();
    let lines: ReturnLineDecision[] | null = null;
    if (input.lines && input.lines.length > 0) {
      const parsed = parseReturnBody('dispositions', { lines: input.lines });
      if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'return_invalid' });
      lines = parsed.value.lines;
    }
    const facts = await this.factsInActiveOrg(id);
    const { data, error } = await this.ctx.supabase.rpc('close_return', {
      p_return_id: id,
      p_lines: lines,
      p_expected_plan_seq: input.expectedPlanSeq ?? null,
    });
    if (error) {
      const refusal = returnRpcError(error);
      if (refusal.details?.reason === 'restock_location_unavailable') {
        await audit(
          {
            event: 'return.restock_location_unavailable',
            entityType: 'return',
            entityId: id,
            extra: { detail: refusal.details.detail ?? null },
          },
          this.ctx,
        );
      }
      throw refusal;
    }
    const base = await this.transitionAnswer(data, 'closed', 'closedBy', 'closedAt');
    const answer = asObject(data);
    const closeLines: ReturnCloseLine[] = (Array.isArray(answer.lines) ? answer.lines : []).map((raw) => {
      const l = asObject(raw);
      return {
        returnLineId: str(l.returnLineId) ?? '',
        itemId: str(l.itemId) ?? '',
        quantity: num(l.quantity) ?? 0,
        disposition: l.disposition === 'scrap' ? 'scrap' : 'restock',
        target: (str(l.target) as ReturnCloseLine['target']) ?? null,
        locationId: str(l.locationId),
        legs: (Array.isArray(l.legs) ? l.legs : []).map((g) => {
          const leg = asObject(g);
          return {
            locationId: str(leg.locationId),
            quantity: num(leg.quantity) ?? 0,
            destination: leg.destination === 'rack' ? ('rack' as const) : ('staging' as const),
          };
        }),
      };
    });
    const result: ReturnCloseAnswer = { ...base, lines: closeLines };

    if (result.changed) {
      invalidateInventoryListAfterWrite(this.ctx.organizationId, 'return.close');
      await audit(
        {
          event: 'return.closed',
          entityType: 'return',
          entityId: id,
          warehouseId: facts.warehouseId,
          extra: {
            lines: closeLines.map((l) => ({
              returnLineId: l.returnLineId,
              disposition: l.disposition,
              destination: l.disposition === 'scrap' ? 'scrap' : (l.target ?? 'staging'),
              locationIds: l.legs.map((g) => g.locationId).filter(Boolean),
            })),
          },
        },
        this.ctx,
      );
      await this.publishReturnClosed(id, facts);
      void dispatchEvent(this.ctx.organizationId, 'return.closed', {
        id,
        returnNumber: facts.returnNumber,
        actorId: this.ctx.userId,
      });
    }
    return result;
  }

  /**
   * The steps endpoint (plan 3.3.8, graft G2): approve, receive, process in
   * that order, each one RPC and one transaction. A step whose state is
   * already reached answers `already`; the first refusal stops the chain and
   * earlier steps stay committed. The answer always carries the whole
   * workbench, so the screen redraws from server truth, and a lost answer is
   * recovered by sending the same body again.
   */
  async runSteps(id: string, body: ReturnStepsRequest): Promise<{ ran: ReturnStepResult[]; workbench: ReturnWorkbench }> {
    this.gate();
    const ran: ReturnStepResult[] = [];
    for (const step of body.steps) {
      try {
        if (step === 'approve') {
          const r = await this.approve(id, {
            expectedRevision: body.expectedRevision ?? 0,
            decision: body.approve as ReturnApproveDecision,
            receiveNow: body.receiveNow === true,
          });
          ran.push(
            r.changed
              ? { step, outcome: 'done', approval: { status: r.status, replacement: r.replacement } }
              : { step, outcome: 'already' },
          );
        } else if (step === 'receive') {
          const r = await this.receive(id);
          ran.push({ step, outcome: r.changed ? 'done' : 'already' });
        } else {
          const r = await this.close(id, {
            lines: body.process?.lines ?? null,
            expectedPlanSeq: body.expectedPlanSeq ?? null,
          });
          ran.push({ step, outcome: r.changed ? 'done' : 'already' });
        }
      } catch (e) {
        if (!(e instanceof ServiceError)) throw e;
        ran.push({
          step,
          outcome: 'refused',
          reason: typeof e.details?.reason === 'string' ? (e.details.reason as string) : e.code,
          message: e.message,
          ...(e.code !== 'internal_error' && e.details?.detail !== undefined ? { detail: e.details.detail } : {}),
        });
        break;
      }
    }
    const workbench = await this.workbench(id);
    return { ran, workbench };
  }

  // ── The exchange (RX-2) ──────────────────────────────────────────────

  /**
   * Change the replacement (a substitution: the undrawn live replacement is
   * cancelled and a new one created and held in ONE transaction) or issue a
   * new one after a replacement cancel (C-1). Needs a reason; idempotent on
   * (RMA, expected revision). A picked or handed-over replacement is refused
   * (replacement_already_drawn, replacement_handed_over).
   */
  async changeReplacement(id: string, raw: unknown): Promise<ReturnReplacementChangeAnswer> {
    this.gate();
    const parsed = parseReturnBody('changeReplacement', raw);
    if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'return_invalid' });
    const body = parsed.value;
    const facts = await this.factsInActiveOrg(id);
    const { data, error } = await this.ctx.supabase.rpc('change_return_replacement', {
      p_return_id: id,
      p_expected_revision: body.expectedRevision,
      p_lines: body.lines,
      p_reason: body.reason,
      p_when_short: body.whenShort,
      p_replacement: body.replacement ?? null,
    });
    if (error) {
      throw (
        (await this.rentalExchangeRefusal(id, error, body)) ?? returnRpcError(error, { action: 'change' })
      );
    }
    const answer = asObject(data);
    const mode = answer.mode === 'substitute' || answer.mode === 'reissue' ? answer.mode : null;
    const result: ReturnReplacementChangeAnswer = {
      changed: answer.changed === true,
      replay: answer.replay === true,
      status: (str(answer.status) ?? 'approved') as ReturnStatus,
      revision: num(answer.revision) ?? body.expectedRevision + 1,
      mode,
      cancelledOrderId: str(answer.cancelledOrderId),
      replacement: parseReplacementSummary(answer.replacement),
    };
    if (result.changed) {
      // The substituted replacement's holds were released and the new one's
      // taken: the items' free counts on the lists.
      invalidateInventoryListAfterWrite(this.ctx.organizationId, 'return.replacement_change');
      if (result.cancelledOrderId) {
        await this.recordReplacementCancelled(id, facts, result.cancelledOrderId, null, 'return.replacement_changed');
      }
      await audit(
        {
          event: mode === 'reissue' ? 'return.replacement_issued' : 'return.replacement_changed',
          entityType: 'return',
          entityId: id,
          warehouseId: facts.warehouseId,
          reason: body.reason,
          extra: {
            revision: result.revision,
            mode,
            cancelledOrderId: result.cancelledOrderId,
            replacementOrderId: result.replacement?.orderId ?? null,
            replacementOrderNumber: result.replacement?.orderNumber ?? null,
            short: result.replacement?.short ?? false,
            lines: body.lines,
          },
        },
        this.ctx,
      );
      if (result.replacement) await this.recordReplacementIssued(id, facts, result.replacement, result.revision);
      await notifyRequesterReturnEvent({
        organizationId: this.ctx.organizationId,
        returnId: id,
        returnNumber: facts.returnNumber,
        orderId: facts.orderRequestId,
        event: 'replacement_changed',
        source: facts.source,
        linkOrderId: result.replacement?.orderId ?? null,
      });
    }
    return result;
  }

  /**
   * Keep the return, drop the replacement (X-1, X-2): undrawn, its holds are
   * released; picked or staged, the picked batch goes back to Staging on
   * record; handed over, refused. Needs a reason. Nothing live answers
   * changed false. shownStatus (the replacement status the caller's screen
   * showed): picked or sent since then is return_changed (verification V1).
   */
  async cancelReplacement(id: string, raw: unknown): Promise<ReturnReplacementCancelAnswer> {
    this.gate();
    const parsed = parseReturnBody('cancelReplacement', raw);
    if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'reason_required' });
    const facts = await this.factsInActiveOrg(id);
    const live = await this.liveReplacement(id);
    const { data, error } = await this.ctx.supabase.rpc('cancel_return_replacement', {
      p_return_id: id,
      p_expected_revision: parsed.value.expectedRevision,
      p_reason: parsed.value.reason,
      // Fix round 1 (verification V1): the status the screen showed; the
      // database refuses (return_changed) a replacement picked or sent since.
      p_shown_status: parsed.value.shownStatus ?? null,
    });
    if (error) throw returnRpcError(error, { action: 'cancel_replacement' });
    const answer = asObject(data);
    const result: ReturnReplacementCancelAnswer = {
      changed: answer.changed === true,
      status: (str(answer.status) ?? 'approved') as ReturnStatus,
      revision: num(answer.revision),
      cancelledOrderId: str(answer.cancelledOrderId),
      drawn: answer.drawn === true,
      inTransit: answer.inTransit === true,
    };
    if (result.changed && result.cancelledOrderId) {
      await this.recordReplacementCancelled(
        id,
        facts,
        result.cancelledOrderId,
        live?.id === result.cancelledOrderId ? live.orderNumber : null,
        'return.replacement_cancelled',
      );
      // A picked replacement went back to Staging; an undrawn one freed its holds.
      invalidateInventoryListAfterWrite(this.ctx.organizationId, 'return.replacement_cancel');
      if (result.inTransit) {
        // Drop the driver's live point, as an ordinary cancel does (best-effort).
        try {
          await this.ctx.supabase.from('delivery_locations').delete().eq('order_request_id', result.cancelledOrderId);
        } catch {
          /* non-fatal */
        }
      }
      await audit(
        {
          event: 'return.replacement_cancelled',
          entityType: 'return',
          entityId: id,
          warehouseId: facts.warehouseId,
          reason: parsed.value.reason,
          extra: {
            revision: result.revision,
            cancelledOrderId: result.cancelledOrderId,
            drawn: result.drawn,
            inTransit: result.inTransit,
          },
        },
        this.ctx,
      );
      await notifyRequesterReturnEvent({
        organizationId: this.ctx.organizationId,
        returnId: id,
        returnNumber: facts.returnNumber,
        orderId: facts.orderRequestId,
        event: 'replacement_cancelled',
        source: facts.source,
      });
    }
    return result;
  }

  /**
   * "Close as return only" after a replacement cancel (desk check F9): the
   * lines the cancel left cancelled are declined for good, so the RMA stops
   * inviting a new replacement. Needs a reason and the revision the caller
   * saw. No order is touched and nothing moves; no cancelled line answers
   * changed false.
   */
  async declineReplacement(id: string, raw: unknown): Promise<ReturnDeclineReplacementAnswer> {
    this.gate();
    const parsed = parseReturnBody('declineReplacement', raw);
    if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'reason_required' });
    const facts = await this.factsInActiveOrg(id);
    const { data, error } = await this.ctx.supabase.rpc('decline_return_replacement', {
      p_return_id: id,
      p_expected_revision: parsed.value.expectedRevision,
      p_reason: parsed.value.reason,
    });
    if (error) throw returnRpcError(error);
    const answer = asObject(data);
    const result: ReturnDeclineReplacementAnswer = {
      changed: answer.changed === true,
      status: (str(answer.status) ?? 'approved') as ReturnStatus,
      revision: num(answer.revision),
      declined: num(answer.declined) ?? 0,
    };
    if (result.changed) {
      await audit(
        {
          event: 'return.replacement_declined',
          entityType: 'return',
          entityId: id,
          warehouseId: facts.warehouseId,
          reason: parsed.value.reason,
          extra: { declined: result.declined },
        },
        this.ctx,
      );
      // Review fix P15: after "Your replacement was cancelled", the requester
      // of a requester-sourced RMA hears that none will be sent (in the app
      // or by email), never the reason. A staff (counter) RMA tells no one.
      await notifyRequesterReturnEvent({
        organizationId: this.ctx.organizationId,
        returnId: id,
        returnNumber: facts.returnNumber,
        orderId: facts.orderRequestId,
        event: 'replacement_closed_return_only',
        source: facts.source,
      });
    }
    return result;
  }

  /**
   * "Close the rest" (returns RX-4, migration 0397; RX-2 verification V3): a
   * replacement handed over in part whose rest is on backorder, under an RMA
   * already received or closed, is closed as delivered-partial from the RMA
   * (close_return_replacement_rest: the rest is never sent, what was handed
   * over stays, every hold on the rest is released, nothing moves). Needs a
   * reason, the revision the caller saw and, from a screen, the status it
   * showed. The replacement gets the order service's close-partial trail
   * (recordClosedPartial, shared with the RMA cancel's close); the RMA gets
   * return.replacement_closed. A replay (an earlier close of the same rest)
   * writes and sends nothing.
   */
  async closeReplacementRest(id: string, raw: unknown): Promise<ReturnCloseReplacementRestAnswer> {
    this.gate();
    const parsed = parseReturnBody('closeReplacementRest', raw);
    if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'reason_required' });
    const facts = await this.factsInActiveOrg(id);
    const { data, error } = await this.ctx.supabase.rpc('close_return_replacement_rest', {
      p_return_id: id,
      p_expected_revision: parsed.value.expectedRevision,
      p_reason: parsed.value.reason,
      p_shown_status: parsed.value.shownStatus ?? null,
    });
    if (error) throw returnRpcError(error, { action: 'close_rest' });
    const answer = asObject(data);
    const result: ReturnCloseReplacementRestAnswer = {
      changed: answer.changed === true,
      replay: answer.replay === true,
      status: (str(answer.status) ?? 'received') as ReturnStatus,
      revision: num(answer.revision),
      closedOrderId: str(answer.closedOrderId),
    };
    if (result.changed && result.closedOrderId) {
      await this.recordClosedPartial(id, facts, result.closedOrderId, num(answer.orderNumber), 'return.replacement_closed');
      // The rest's holds were released (what the lists show as reserved).
      invalidateInventoryListAfterWrite(this.ctx.organizationId, 'return.replacement_close_rest');
      await audit(
        {
          event: 'return.replacement_closed',
          entityType: 'return',
          entityId: id,
          warehouseId: facts.warehouseId,
          reason: parsed.value.reason,
          extra: { closedOrderId: result.closedOrderId },
        },
        this.ctx,
      );
    }
    return result;
  }

  /**
   * Release the live replacement for picking before the returned item
   * arrives (brief 24), with a reason (1 to 500 characters). Opens the gate
   * for that order only; idempotent; a received RMA answers not needed.
   */
  async releaseEarly(id: string, raw: unknown): Promise<ReturnReleaseEarlyAnswer> {
    this.gate();
    const parsed = parseReturnBody('releaseEarly', raw);
    if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'reason_required' });
    const facts = await this.factsInActiveOrg(id);
    const { data, error } = await this.ctx.supabase.rpc('release_return_replacement_early', {
      p_return_id: id,
      // The replacement the caller saw: another live one is return_changed (F7).
      p_order_id: parsed.value.orderId,
      p_reason: parsed.value.reason,
    });
    if (error) throw returnRpcError(error, { action: 'release' });
    const answer = asObject(data);
    const result: ReturnReleaseEarlyAnswer = {
      changed: answer.changed === true,
      replay: answer.replay === true,
      status: (str(answer.status) ?? 'approved') as ReturnStatus,
      orderId: str(answer.orderId),
      releasedAt: str(answer.releasedAt),
      notNeeded: answer.reason === 'not_needed',
    };
    if (result.changed) {
      await audit(
        {
          event: 'return.replacement_released',
          entityType: 'return',
          entityId: id,
          warehouseId: facts.warehouseId,
          reason: parsed.value.reason,
          extra: { replacementOrderId: result.orderId },
        },
        this.ctx,
      );
      if (result.orderId) {
        // The replacement order's own timeline names the release.
        await audit(
          {
            event: 'order_request.released_early',
            entityType: 'order_request',
            entityId: result.orderId,
            warehouseId: facts.warehouseId,
            reason: parsed.value.reason,
            extra: { replacementForReturnId: id, returnNumber: facts.returnNumber },
          },
          this.ctx,
        );
      }
    }
    return result;
  }

  /**
   * The replacement candidates for one returned line of this RMA (staff
   * tier): the returned item's size siblings first, then name and SKU
   * matches, free stock = on hand minus every active hold, under the
   * caller's item scope (return_exchange_candidates, security invoker).
   */
  async candidates(id: string, raw: unknown): Promise<ExchangeCandidatesAnswer> {
    this.gate();
    const parsed = parseReturnBody('candidates', raw);
    if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'return_invalid' });
    const facts = await this.factsInActiveOrg(id);
    return this.readCandidates(facts.orderRequestId, parsed.value.line, parsed.value.q);
  }

  /** The same before an RMA exists (the create dialog's Exchange choice). */
  async candidatesForOrder(orderRequestId: string, raw: unknown): Promise<ExchangeCandidatesAnswer> {
    this.gate();
    const parsed = parseReturnBody('candidates', raw);
    if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'return_invalid' });
    await this.assertOrderInActiveOrg(orderRequestId);
    return this.readCandidates(orderRequestId, parsed.value.line, parsed.value.q);
  }

  private async readCandidates(orderId: string, lineId: string, q: string): Promise<ExchangeCandidatesAnswer> {
    const { data, error } = await this.ctx.supabase.rpc('return_exchange_candidates', {
      p_order_id: orderId,
      p_order_request_line_id: lineId,
      p_query: q.length >= 2 ? q : null,
      p_limit: 30,
    });
    if (error) throw returnRpcError(error);
    return parseExchangeCandidates(data);
  }

  /**
   * "Get replacement ready" (plan 3.3.8): the live replacement through the
   * existing order steps, each with its own gates and transaction (pick slip,
   * a claim when the viewer is not a manager, the one-click pick, the packing
   * slips, staging), skipping what is done and stopping at the first refusal
   * and before the signature.
   */
  async prepareReplacement(id: string, raw: unknown = {}): Promise<ReturnPrepareAnswer> {
    this.gate();
    const parsed = parseReturnBody('prepare', raw ?? {});
    if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'return_invalid' });
    await this.factsInActiveOrg(id);
    const live = await this.liveReplacement(id);
    if (!live) {
      throw new ServiceError('conflict', 'This exchange has no replacement order to prepare.', {
        reason: 'replacement_not_live',
      });
    }
    const { OrderRequestsService } = await import('./order-requests');
    const prepared = await new OrderRequestsService(this.ctx).prepareForHandover(live.id, {
      stopAt: parsed.value.stopAt ?? 'staged',
    });
    return { ...prepared, orderId: live.id };
  }

  /** The approved exchange lines as the integration event names them. */
  private async approvedExchangeLines(id: string): Promise<
    Array<{ returnedItemId: string | null; quantity: number; replacementItemId: string | null; approvedQuantity: number }>
  > {
    try {
      const [xRes, lRes] = await Promise.all([
        this.ctx.supabase
          .from('return_exchange_lines')
          .select('return_line_id, approved_item_id, approved_quantity')
          .eq('organization_id', this.ctx.organizationId)
          .eq('return_id', id)
          .eq('status', 'approved'),
        this.ctx.supabase
          .from('return_lines')
          .select('id, item_id, quantity')
          .eq('organization_id', this.ctx.organizationId)
          .eq('return_id', id),
      ]);
      if (xRes.error || lRes.error) return [];
      const lines = new Map(
        ((lRes.data as Array<{ id: string; item_id: string; quantity: number | string }> | null) ?? []).map((l) => [l.id, l]),
      );
      return ((xRes.data as Array<{ return_line_id: string; approved_item_id: string | null; approved_quantity: number | string | null }> | null) ?? []).map(
        (x) => {
          const l = lines.get(x.return_line_id);
          return {
            returnedItemId: l?.item_id ?? null,
            quantity: Number(l?.quantity) || 0,
            replacementItemId: x.approved_item_id,
            approvedQuantity: Number(x.approved_quantity) || 0,
          };
        },
      );
    } catch {
      return [];
    }
  }

  /**
   * The replacement order's own trail (plan RX-2): the RPC path never calls
   * OrderRequestsService.create() or approve(), so their audit entries and
   * events are written here, carrying the link.
   */
  private async recordReplacementIssued(
    id: string,
    facts: ReturnFacts,
    repl: ReturnReplacementSummary,
    revision: number,
  ): Promise<void> {
    const extra = {
      replacementForReturnId: id,
      returnNumber: facts.returnNumber,
      originalOrderId: facts.orderRequestId,
      revision,
    };
    await audit(
      { event: 'order_request.created', entityType: 'order_request', entityId: repl.orderId, warehouseId: facts.warehouseId, extra },
      this.ctx,
    );
    await audit(
      { event: 'order_request.approved', entityType: 'order_request', entityId: repl.orderId, warehouseId: facts.warehouseId, extra },
      this.ctx,
    );
    const orderNumber = formatOrderNumber(repl.orderNumber) ?? repl.orderId.slice(0, 8).toUpperCase();
    void dispatchEvent(this.ctx.organizationId, 'order.created', {
      id: repl.orderId,
      orderNumber,
      replacementForReturnId: id,
      returnNumber: facts.returnNumber,
    });
    void dispatchEvent(this.ctx.organizationId, 'order.approved', {
      id: repl.orderId,
      orderNumber,
      approvedBy: this.ctx.userId,
      replacementForReturnId: id,
      returnNumber: facts.returnNumber,
    });
    // Holds changed: the items' free counts on the lists.
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'return.replacement');
  }

  /**
   * A replacement an RMA function closed as delivered-partial (its rest never
   * sent): the order's own trail, exactly what OrderRequestsService.closePartial
   * writes for the same database edge (RX-3 fix round 1, desk check F7):
   * order.closed_partial on the replacement, order.completed { closedPartial }
   * (accounting exports and webhooks otherwise show it open or backordered
   * forever), the order broadcast, and the completion email a close-partial
   * sends from the order page ("Your replacement order was closed", the
   * one-time return prompt: best-effort and marker-deduped, never failing the
   * call). Used by the RMA cancel's close and by "Close the rest" (RX-4).
   */
  private async recordClosedPartial(
    id: string,
    facts: ReturnFacts,
    orderId: string,
    orderNumber: number | null,
    via: 'return.cancelled' | 'return.replacement_closed',
  ): Promise<void> {
    await audit(
      {
        event: 'order.closed_partial',
        entityType: 'order_request',
        entityId: orderId,
        warehouseId: facts.warehouseId,
        extra: { replacementForReturnId: id, returnNumber: facts.returnNumber, via },
      },
      this.ctx,
    );
    void dispatchEvent(this.ctx.organizationId, 'order.completed', {
      id: orderId,
      orderNumber: formatOrderNumber(orderNumber) ?? orderId.slice(0, 8).toUpperCase(),
      closedPartial: true,
    });
    try {
      await maybeSendReturnPrompt(createAdminClient(), orderId, {
        appUrl: process.env.NEXT_PUBLIC_APP_URL ?? 'https://stockpilotusa.com',
      });
    } catch {
      /* best-effort: the close stands regardless */
    }
  }

  /** A replacement cancelled by its RMA: the order's own trail and event. */
  private async recordReplacementCancelled(
    id: string,
    facts: ReturnFacts,
    orderId: string,
    orderNumber: number | null,
    via: 'return.cancelled' | 'return.replacement_changed' | 'return.replacement_cancelled',
  ): Promise<void> {
    await audit(
      {
        event: 'order_request.cancelled',
        entityType: 'order_request',
        entityId: orderId,
        warehouseId: facts.warehouseId,
        extra: { replacementForReturnId: id, returnNumber: facts.returnNumber, originalOrderId: facts.orderRequestId, via },
      },
      this.ctx,
    );
    void dispatchEvent(this.ctx.organizationId, 'order.cancelled', {
      id: orderId,
      orderNumber: formatOrderNumber(orderNumber) ?? orderId.slice(0, 8).toUpperCase(),
      cancelledBy: this.ctx.userId,
      replacementForReturnId: id,
      returnNumber: facts.returnNumber,
    });
  }

  /** The returned item arrived: the live replacement's timeline says so (the gate opened). */
  private async recordReturnReceivedOnReplacement(id: string, facts: ReturnFacts): Promise<void> {
    try {
      const live = await this.liveReplacement(id);
      if (!live) return;
      await audit(
        {
          event: 'order_request.return_received',
          entityType: 'order_request',
          entityId: live.id,
          warehouseId: facts.warehouseId,
          extra: { replacementForReturnId: id, returnNumber: facts.returnNumber, channel: 'staff' },
        },
        this.ctx,
      );
    } catch {
      // A label on the order's timeline: never fails the receipt.
    }
  }

  /** The RMA's live replacement (not cancelled or denied), if any. */
  private async liveReplacement(id: string): Promise<{ id: string; status: string; orderNumber: number | null } | null> {
    const { data, error } = await this.ctx.supabase
      .from('order_requests')
      .select('id, status, order_number')
      .eq('organization_id', this.ctx.organizationId)
      .eq('replacement_for_return_id', id)
      // in-list-bound: the two dead order statuses
      .not('status', 'in', '(cancelled,denied)')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message, { reason: 'failed' });
    if (!data) return null;
    const row = data as { id: string; status: string; order_number: number | null };
    return { id: row.id, status: row.status, orderNumber: row.order_number };
  }

  private async orderStatus(orderId: string): Promise<string | null> {
    const { data } = await this.ctx.supabase
      .from('order_requests')
      .select('status')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', orderId)
      .maybeSingle();
    return (data as { status?: string } | null)?.status ?? null;
  }

  // ── Internals ──────────────────────────────────────────────────────────

  private async transitionAnswer(
    data: unknown,
    fallback: ReturnStatus,
    byKey: string | null,
    atKey: string | null,
  ): Promise<ReturnTransitionAnswer> {
    const answer = asObject(data);
    const by = byKey ? str(answer[byKey]) : null;
    const at = atKey ? str(answer[atKey]) : null;
    const changed = answer.changed === true;
    return {
      changed,
      status: (str(answer.status) ?? fallback) as ReturnStatus,
      by,
      byName: !changed && by ? await this.nameOf(by) : null,
      at,
    };
  }

  private async nameOf(userId: string): Promise<string | null> {
    try {
      const { data } = await this.ctx.supabase
        .from('user_profiles')
        .select('full_name, email')
        .eq('id', userId)
        .maybeSingle();
      const row = data as { full_name: string | null; email: string | null } | null;
      return row?.full_name?.trim() || row?.email || null;
    } catch {
      return null;
    }
  }

  /**
   * The RMA read in the ACTIVE organization, before any function runs (desk
   * check F4). The functions gate on membership of the RMA's own
   * organization, so for a member of two organizations (a stale screen after
   * an organization switch, or a Bearer call naming the other organization)
   * the call would act on the other organization's RMA while this service
   * wrote the audit row, the webhook, the notification and the inventory
   * invalidation into the active one. A miss answers like a missing RMA,
   * before anything runs. The header facts the side effects need do not
   * change across a transition, so this one read serves them too.
   */
  private async factsInActiveOrg(id: string): Promise<ReturnFacts> {
    const { data, error } = await this.ctx.supabase
      .from('returns')
      .select('id, return_number, source, order_request_id, order_request:order_requests!order_request_id (warehouse_id, order_number)')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message, { reason: 'failed' });
    if (!data) throw returnRpcError({ hint: 'return_not_found' });
    const row = data as {
      id: string;
      return_number: string | null;
      source: string;
      order_request_id: string;
      order_request?: { warehouse_id: string | null; order_number: number | null } | Array<{ warehouse_id: string | null; order_number: number | null }> | null;
    };
    const order = Array.isArray(row.order_request) ? (row.order_request[0] ?? null) : (row.order_request ?? null);
    return {
      id: row.id,
      returnNumber: row.return_number,
      source: row.source,
      orderRequestId: row.order_request_id,
      warehouseId: order?.warehouse_id ?? null,
      orderNumber: order?.order_number ?? null,
    };
  }

  /** The order read in the ACTIVE organization before a create (desk check F4). */
  private async assertOrderInActiveOrg(orderRequestId: string): Promise<void> {
    const { data, error } = await this.ctx.supabase
      .from('order_requests')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', orderRequestId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message, { reason: 'failed' });
    if (!data) throw returnRpcError({ hint: 'order_not_found' });
  }

  /**
   * Best-effort `return.closed` outbox event (the QuickBooks / Sage
   * connectors book the credit). The total is informational: each line's
   * quantity times its source order line's unit_cost_at_request.
   */
  private async publishReturnClosed(id: string, facts: ReturnFacts): Promise<void> {
    try {
      const { data: lines, error: linesError } = await this.ctx.supabase
        .from('return_lines')
        .select(RETURN_CLOSED_LINE_COLUMNS)
        .eq('organization_id', this.ctx.organizationId)
        .eq('return_id', id);
      if (linesError) {
        this.reportReturnClosedNotRecorded(id, linesError);
        return;
      }
      const rows = (lines as ReturnClosedLine[] | null) ?? [];
      // Recorded through the service client by the one export-event helper
      // (server/lib/outbox-events.ts); it never throws and reports a failed
      // write.
      await publishOutboxEvent(this.ctx, {
        topic: 'return.closed',
        aggregateId: id,
        payload: returnClosedPayload(facts, rows),
      });
    } catch (err) {
      // Best-effort: a publish failure must not fail an already-committed
      // close. It is still said: the helper never throws, so what threw is
      // the read of the lines.
      this.reportReturnClosedNotRecorded(id, err);
    }
  }

  /** The lines of a closed return could not be read, so its export event was not recorded: reported as a failed write is. */
  private reportReturnClosedNotRecorded(id: string, cause: unknown): void {
    void reportError(
      new Error('export event not recorded: the lines of the return could not be read', { cause }),
      {
        tag: 'outbox.publish',
        organizationId: this.ctx.organizationId,
        extra: { topic: 'return.closed', aggregateId: id, reason: 'lines_read_failed' },
      },
    );
  }
}

/**
 * The `return.created` export event (the Zendesk shell), the same for a
 * staff create and a requester create. It names no person.
 */
function returnCreatedEvent(
  returnId: string,
  returnNumber: string | null,
  orderRequestId: string,
): OutboxEventInput<'return.created'> {
  return {
    topic: 'return.created',
    aggregateId: returnId,
    payload: returnCreatedPayload(returnId, returnNumber, orderRequestId),
  };
}

type RawOrderLine = {
  id: string;
  item_id: string;
  quantity_fulfilled: number | null;
  returned_quantity: number | null;
  item: { id: string; name: string; sku: string | null } | { id: string; name: string; sku: string | null }[] | null;
};

async function returnableLinesFrom(
  client: SupabaseClient,
  organizationId: string,
  orderLines: RawOrderLine[] | null,
): Promise<ReturnableLine[]> {
  const lineRows = orderLines ?? [];
  const pending = await pendingReturnQuantitiesByLine(
    client,
    organizationId,
    lineRows.map((l) => l.id),
  );
  const out: ReturnableLine[] = [];
  for (const l of lineRows) {
    const fulfilled = Number(l.quantity_fulfilled) || 0;
    if (fulfilled <= 0) continue;
    const remaining = fulfilled - (Number(l.returned_quantity) || 0) - (pending.get(l.id) ?? 0);
    if (remaining <= 0) continue;
    const item = Array.isArray(l.item) ? (l.item[0] ?? null) : (l.item ?? null);
    out.push({
      orderRequestLineId: l.id,
      itemId: l.item_id,
      itemName: item?.name ?? null,
      itemSku: item?.sku ?? null,
      quantityFulfilled: fulfilled,
      quantityRemaining: remaining,
    });
  }
  return out;
}

// ── Requester-initiated returns (PUBLIC token page, B2B portal, member) ────

/** What the requester surfaces POST (the token is the only authorization on
 *  the public page). Disposition is never accepted from a requester. */
export interface RequesterReturnInput {
  reasonCode?: ReturnReasonCode | null;
  notes?: string | null;
  lines: Array<{ orderRequestLineId: string; quantity: number; exchange?: unknown }>;
}

/**
 * The order a requester surface resolved, before its lines: the order is
 * returnable (completed, or the legacy delivered) and its organization has
 * the returns module on. Every requester read and write starts here.
 */
export interface RequesterOrderRef {
  orderRequestId: string;
  organizationId: string;
  orderNumber: number | null;
  requesterEmail: string | null;
  requesterName: string | null;
}

/** The minimal, scoped order context the requester pages render. */
export interface RequesterReturnOrderContext extends RequesterOrderRef {
  lines: ReturnableLine[];
}

interface RequesterReturnOrderRow {
  id: string;
  organization_id: string;
  status: string;
  order_number?: number | null;
  requester_email: string | null;
  requester_name: string | null;
  source?: string | null;
}

const REQUESTER_ORDER_COLUMNS = 'id, organization_id, status, order_number, requester_email, requester_name';

/**
 * Shared first half of every requester loader: the order is returnable and
 * the org has the returns module on. Null on any closed door (the public
 * surfaces answer every one of them the same 404).
 */
async function openRequesterOrder(
  admin: SupabaseClient,
  order: RequesterReturnOrderRow,
): Promise<RequesterOrderRef | null> {
  if (!RETURNABLE_ORDER_STATUSES.has(order.status)) return null;
  const { data: modRow, error: modErr } = await admin
    .from('organization_modules')
    .select('module_id')
    .eq('organization_id', order.organization_id)
    .eq('module_id', 'returns')
    .eq('enabled', true)
    .maybeSingle();
  if (modErr || !modRow) return null;
  return {
    orderRequestId: order.id,
    organizationId: order.organization_id,
    orderNumber: typeof order.order_number === 'number' ? order.order_number : null,
    requesterEmail: order.requester_email,
    requesterName: order.requester_name,
  };
}

/** The second half: the still-returnable lines (durable budget less live
 *  pending demand). Null when they cannot be read. */
async function requesterOrderLines(
  admin: SupabaseClient,
  ref: RequesterOrderRef,
): Promise<RequesterReturnOrderContext | null> {
  const { data: orderLines, error: linesError } = await admin
    .from('order_request_lines')
    .select(
      `id, item_id, quantity_fulfilled, returned_quantity,
       item:inventory_items!item_id (id, name, sku)`,
    )
    .eq('order_request_id', ref.orderRequestId);
  if (linesError) return null;

  let lines: ReturnableLine[];
  try {
    lines = await returnableLinesFrom(admin, ref.organizationId, orderLines as RawOrderLine[] | null);
  } catch {
    return null;
  }
  return { ...ref, lines };
}

/**
 * Resolve a return token to its single order (the service-role client: the
 * requester has no JWT). The token lives only in order_request_secrets
 * (0392); it opens exactly one order, and the order row's own token column
 * is never asked.
 */
export async function resolveRequesterOrder(admin: SupabaseClient, token: string): Promise<RequesterOrderRef | null> {
  if (!token || !/^[0-9a-fA-F-]{36}$/.test(token)) return null;
  const orderId = await orderIdForReturnToken(admin, token);
  if (!orderId) return null;
  const { data: order, error: orderError } = await admin
    .from('order_requests')
    .select(REQUESTER_ORDER_COLUMNS)
    .eq('id', orderId)
    .maybeSingle();
  if (orderError || !order) return null;
  return openRequesterOrder(admin, order as RequesterReturnOrderRow);
}

/** A return token's order and its still-returnable lines (the token page
 *  and the public submit). */
export async function loadRequesterReturnContext(
  admin: SupabaseClient,
  token: string,
): Promise<RequesterReturnOrderContext | null> {
  const ref = await resolveRequesterOrder(admin, token);
  return ref ? requesterOrderLines(admin, ref) : null;
}

/**
 * Resolve a B2B portal customer's OWN order (scope from the server-resolved
 * portal context, never the client).
 */
export async function resolvePortalOrder(
  admin: SupabaseClient,
  scope: { organizationId: string; customerId: string; orderRequestId: string },
): Promise<RequesterOrderRef | null> {
  if (!scope.orderRequestId || !/^[0-9a-fA-F-]{36}$/.test(scope.orderRequestId)) return null;
  const { data: order, error: orderError } = await admin
    .from('order_requests')
    .select(REQUESTER_ORDER_COLUMNS)
    .eq('id', scope.orderRequestId)
    .eq('organization_id', scope.organizationId)
    .eq('customer_id', scope.customerId)
    .maybeSingle();
  if (orderError || !order) return null;
  return openRequesterOrder(admin, order as RequesterReturnOrderRow);
}

/** A portal customer's own order and its still-returnable lines. */
export async function loadPortalReturnContext(
  admin: SupabaseClient,
  scope: { organizationId: string; customerId: string; orderRequestId: string },
): Promise<RequesterReturnOrderContext | null> {
  const ref = await resolvePortalOrder(admin, scope);
  return ref ? requesterOrderLines(admin, ref) : null;
}

/**
 * Resolve a MEMBER requester's OWN order (returns RX-3): the order of the
 * caller's organization whose requester is the caller, never a B2B portal
 * order (the portal's own surface asks for those). The service-role client
 * reads it with exact filters; the caller's identity comes from the
 * server-built context, never the client.
 */
export async function resolveMemberOrder(
  admin: SupabaseClient,
  scope: { organizationId: string; userId: string; orderRequestId: string },
): Promise<RequesterOrderRef | null> {
  if (!scope.orderRequestId || !/^[0-9a-fA-F-]{36}$/.test(scope.orderRequestId) || !scope.userId) return null;
  const { data: order, error: orderError } = await admin
    .from('order_requests')
    .select(`${REQUESTER_ORDER_COLUMNS}, source`)
    .eq('id', scope.orderRequestId)
    .eq('organization_id', scope.organizationId)
    .eq('requester_user_id', scope.userId)
    .maybeSingle();
  if (orderError || !order) return null;
  if ((order as RequesterReturnOrderRow).source === 'portal') return null;
  return openRequesterOrder(admin, order as RequesterReturnOrderRow);
}

/** A member's own order and its still-returnable lines. */
export async function loadMemberReturnContext(
  admin: SupabaseClient,
  scope: { organizationId: string; userId: string; orderRequestId: string },
): Promise<RequesterReturnOrderContext | null> {
  const ref = await resolveMemberOrder(admin, scope);
  return ref ? requesterOrderLines(admin, ref) : null;
}

export interface RequesterReturnCreated {
  id: string;
  returnNumber: string | null;
  organizationId: string;
  replay: boolean;
}

/**
 * Create a requester return from the PUBLIC token page. The token resolves
 * the order server-side; every line is re-checked by
 * create_requester_return_request in one transaction (belonging, durable
 * budget less pending demand, the cap trigger), which stamps the item from
 * the source line, forces restock, and copies the requester's name and email
 * from the order. Idempotent on the request key.
 *
 * RX-3: a line may ask for an exchange ({ itemId?, quantity?, note? }). The
 * database re-checks it in the same transaction against the requester tier
 * (one of the line's own sizes, return_exchange_options' predicate, plan
 * 3.6.10), the quantity (whole, at most the line's return quantity, within
 * what the original line has left to exchange) and the note; any other item,
 * known or not, answers the one generic exchange_item_not_eligible, so the
 * answer is no oracle. With RETURNS_EXCHANGE_CREATE=off an exchange is
 * refused before anything runs; a return only goes through.
 */
export async function createRequesterReturn(
  admin: SupabaseClient,
  token: string,
  input: RequesterReturnInput,
  opts: { idempotencyKey?: string | null } = {},
): Promise<RequesterReturnCreated> {
  const parsed = parseReturnBody('requester', { ...input, idempotencyKey: opts.idempotencyKey ?? undefined });
  if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'return_invalid' });
  refuseExchangeWhenSwitchedOff(parsed.value.lines);
  const ctx = await resolveRequesterOrder(admin, token);
  if (!ctx) throw new ServiceError('not_found', TOKEN_CLOSED_DOOR);
  return createRequesterRpc(admin, ctx, parsed.value, { channel: 'token', userId: null }, TOKEN_CLOSED_DOOR);
}

/**
 * The B2B portal variant: the order resolved through the PORTAL principal
 * (server-resolved org and customer scope), the portal user recorded on the
 * created decision. Same database function as the token path; a portal
 * order's sizes are also limited to the customer's catalog (3.6.10).
 */
export async function createPortalReturn(
  admin: SupabaseClient,
  scope: { organizationId: string; customerId: string; orderRequestId: string; portalUserId: string },
  input: RequesterReturnInput,
  opts: { idempotencyKey?: string | null } = {},
): Promise<RequesterReturnCreated> {
  const parsed = parseReturnBody('requester', { ...input, idempotencyKey: opts.idempotencyKey ?? undefined });
  if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'return_invalid' });
  refuseExchangeWhenSwitchedOff(parsed.value.lines);
  const ctx = await resolvePortalOrder(admin, scope);
  if (!ctx) throw new ServiceError('not_found', PORTAL_CLOSED_DOOR);
  return createRequesterRpc(admin, ctx, parsed.value, { channel: 'portal', userId: scope.portalUserId }, PORTAL_CLOSED_DOOR);
}

/**
 * A member requester's own return or exchange (the phone's "Return or
 * exchange" sheet, RX-3): the same database function as the token and
 * portal paths, channel member, the member recorded as the requester. The
 * route checked the account (a disabled one never gets here), the returns
 * module and the MFA floor; this resolves the order as the caller's own.
 */
export async function createMemberReturn(
  admin: SupabaseClient,
  scope: { organizationId: string; userId: string; orderRequestId: string },
  input: RequesterReturnInput,
  opts: { idempotencyKey?: string | null } = {},
): Promise<RequesterReturnCreated> {
  const parsed = parseReturnBody('requester', { ...input, idempotencyKey: opts.idempotencyKey ?? undefined });
  if (!parsed.ok) throw new ServiceError('validation_error', parsed.message, { reason: 'return_invalid' });
  refuseExchangeWhenSwitchedOff(parsed.value.lines);
  const ctx = await resolveMemberOrder(admin, scope);
  if (!ctx) throw new ServiceError('not_found', MEMBER_CLOSED_DOOR);
  return createRequesterRpc(admin, ctx, parsed.value, { channel: 'member', userId: scope.userId }, MEMBER_CLOSED_DOOR);
}

/** The one answer each requester surface gives for every closed door. */
const TOKEN_CLOSED_DOOR = 'This return link is invalid or has expired.';
const PORTAL_CLOSED_DOOR = 'This order could not be found.';
const MEMBER_CLOSED_DOOR = RETURN_ERROR_WORDS.orderNotFound;

/**
 * The kill switch (plan 10.2) on every requester create: with
 * RETURNS_EXCHANGE_CREATE=off a body that names an exchange is refused
 * before anything runs, in the switch's words; a return only goes through.
 * (RX-2 held every requester exchange back here "until RX-3".)
 */
function refuseExchangeWhenSwitchedOff(lines: Array<{ exchange?: unknown }>): void {
  if (!exchangeCreateEnabled() && lines.some((l) => l.exchange !== undefined && l.exchange !== null)) {
    throw returnRpcError({ hint: 'exchange_not_available' });
  }
}

async function createRequesterRpc(
  admin: SupabaseClient,
  ctx: RequesterOrderRef,
  body: { reasonCode?: ReturnReasonCode | null; notes?: string; lines: Array<{ orderRequestLineId: string; quantity: number; exchange?: unknown }>; idempotencyKey?: string },
  actor: { channel: 'token' | 'portal' | 'member'; userId: string | null },
  closedDoor: string,
): Promise<RequesterReturnCreated> {
  const key = body.idempotencyKey ?? randomRequestUuid();
  const { data, error } = await admin.rpc('create_requester_return_request', {
    p_order_id: ctx.orderRequestId,
    p_request: {
      reasonCode: body.reasonCode ?? null,
      notes: body.notes ?? null,
      lines: body.lines.map((l) => ({
        orderRequestLineId: l.orderRequestLineId,
        quantity: l.quantity,
        ...(l.exchange !== undefined && l.exchange !== null ? { exchange: l.exchange } : {}),
      })),
    },
    p_key: key,
    p_actor: { channel: actor.channel, userId: actor.userId },
  });
  if (error) {
    const refusal = returnRpcError(error);
    // Every requester-facing refusal that is not the requester's own input is
    // one closed door: the order went away or the module was switched off.
    if (refusal.code === 'not_found' || refusal.code === 'module_disabled') {
      throw new ServiceError('not_found', closedDoor);
    }
    throw refusal;
  }
  const answer = asObject(data);
  const id = str(answer.returnId);
  if (!id) throw new ServiceError('internal_error', 'create_requester_return_request returned no id', { reason: 'failed' });
  const returnNumber = str(answer.returnNumber);
  const result: RequesterReturnCreated = {
    id,
    returnNumber,
    organizationId: str(answer.organizationId) ?? ctx.organizationId,
    replay: answer.replay === true,
  };

  if (answer.changed === true) {
    // RX-3: one message, worded by kind (plan 3.6.8): an exchange when any
    // line asks for one.
    const exchangeLines = body.lines.filter((l) => l.exchange !== undefined && l.exchange !== null).length;
    const kind = exchangeLines > 0 ? 'exchange' : 'return';
    await insertAuditRowReported({
      organization_id: result.organizationId,
      user_id: actor.userId,
      event: 'return.created',
      metadata: {
        entity_type: 'return',
        entity_id: id,
        source: 'requester',
        channel: actor.channel,
        orderRequestId: ctx.orderRequestId,
        returnNumber,
        lineCount: body.lines.length,
        exchangeLines,
      },
    });
    await publishOutboxEventForResolvedOrganization(
      { organizationId: result.organizationId, resolvedBy: 'requester_return' },
      returnCreatedEvent(id, returnNumber, ctx.orderRequestId),
    );
    void dispatchEvent(result.organizationId, 'return.created', { id, returnNumber, source: 'requester' });
    await notifyStaffNewReturnRequest({
      organizationId: result.organizationId,
      returnId: id,
      returnNumber,
      orderId: ctx.orderRequestId,
      actorUserId: actor.userId,
      kind,
    });
    await notifyRequesterReturnEvent({
      organizationId: result.organizationId,
      returnId: id,
      returnNumber,
      orderId: ctx.orderRequestId,
      event: kind === 'exchange' ? 'exchange_request_received' : 'request_received',
      source: 'requester',
      channel: actor.channel,
    });
  }
  return result;
}
