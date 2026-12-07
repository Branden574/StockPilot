import {
  NeededByResultShapeError,
  parseHoldOrderStockResult,
  parseNeededByRevisionResult,
  parseShortfallPoResult,
  ShortfallPoResultShapeError,
  type HoldOrderStockResult,
  type NeededByRevisionOutcome,
  type NeededBySchedule,
  type PartialAction,
  type PickRackLineChoice,
  type PickRackOption,
  type ShortfallPoResult,
} from '@stockpilot/core';

import { api } from './api';
import type { ReviseNeededByBody } from './order-needed-by';
import type { DraftShortfallPoBody } from './order-shortfall-po';
import type { CreateReturnBody } from './order-returns';
import { parsePickRackOptions } from './pick-racks';

/**
 * Typed wrapper over the mobile `api()` client for ADVANCING an order through
 * the fulfillment pipeline — the mobile parity for the web ManagerActionsPanel.
 *
 * Every action POSTs to /api/v1/orders/<id>/transition, which dispatches to the
 * OrderRequestsService method. Each method self-gates module + permission +
 * status server-side, so a member without the right role gets a 403 (no client
 * trust). The screen just shows the contextual buttons and reloads after.
 */

export interface OrderDriver {
  id: string;
  name: string;
  email: string;
}

export type OrderAction =
  | { action: 'approve'; internalNotes?: string }
  // Paper signature at hand-over (manager+ or assigned driver): completes the
  // order (or backorders the remainder) recording signature_method='physical'.
  | { action: 'confirm_physical_signature'; signerName: string }
  // Approve a knowingly-short order (manager+): reserve what's available, the
  // rest backorders at hand-over.
  | { action: 'approve_partial' }
  | { action: 'deny'; reason: string }
  | { action: 'generate_pick_slip' }
  // Picking claim/lock (owner decisions, enforced server-side): a staffer must
  // claim before picking; a manager may assign/reassign; the picker or a manager
  // may release. The server returns 409 (already claimed) / 403 (forbidden).
  | { action: 'claim_picking' }
  | { action: 'assign_picking'; pickerUserId: string }
  | { action: 'release_picking' }
  // `racks` (0495): the racks the picker took each changed line from (core
  // pickRacksChoiceSchema); left out, every line is drawn in the automatic
  // order. Built by lib/pick-racks.ts pickCompleteBody.
  | { action: 'complete_picking'; racks?: PickRackLineChoice[] }
  // Manager override: rewind a picked/packed (pre-signature) order to picking
  // so a miscount can be fixed. Reason required; the server refuses once signed.
  | { action: 'reopen_picking'; reason: string }
  | { action: 'generate_packing_slips' }
  | { action: 'stage'; target: 'staged_for_pickup' | 'staged_for_delivery' }
  | { action: 'assign_delivery'; deliveryUserId: string }
  | { action: 'mark_in_transit' }
  // Backorder exits from `backordered` (manager+): resume the still-owed
  // remainder, or close as delivered-partial keeping what shipped.
  | { action: 'resume_fulfillment' }
  | { action: 'close_partial' }
  | { action: 'cancel'; reason?: string }
  // F2-2 "Hold available stock" (approvers, at approved / pick slip generated
  // / picking): answers { hold } instead of { order }; see holdOrderStock.
  | { action: 'hold_stock' };

/** Advance an order. Throws (with the server's message) on a non-2xx. */
export async function transitionOrder(orderId: string, body: OrderAction): Promise<void> {
  await api(`/api/v1/orders/${orderId}/transition`, { method: 'POST', body });
}

/**
 * The transition behind the approve-partial sheet's confirm (F2-3), core's
 * PartialAction to the route's action: 'approve_partial' as it is, 'resume'
 * as 'resume_fulfillment'. The EXISTING actions, unchanged: no new write path.
 */
export function partialFulfilmentAction(action: PartialAction): OrderAction {
  return action === 'approve_partial'
    ? { action: 'approve_partial' }
    : { action: 'resume_fulfillment' };
}

/**
 * Approve partial or resume, from the sheet's confirm. Throws the server's
 * refusal (403 not an approver, 409 the order moved on, stock refused), which
 * the sheet shows in place.
 */
export async function commitPartialFulfilment(
  orderId: string,
  action: PartialAction,
): Promise<void> {
  await transitionOrder(orderId, partialFulfilmentAction(action));
}

/**
 * "Hold available stock" (F2-2): tops the order's holds up to what its lines
 * still owe, as far as free stock allows (hold_order_stock, 0378). Answers
 * what was held and what is still short; core describeHoldResult words it.
 * Throws the server's message on a refusal (403 not an approver or no write
 * access to the warehouse, 409 not approved or being picked, or busy), and on
 * an answer it cannot read (never a guessed number).
 */
export async function holdOrderStock(orderId: string): Promise<HoldOrderStockResult> {
  const res = await api<{ hold: unknown }>(`/api/v1/orders/${orderId}/transition`, {
    method: 'POST',
    body: { action: 'hold_stock' } satisfies OrderAction,
  });
  return parseHoldOrderStockResult(res.hold);
}

const NEEDED_BY_SCHEDULES: ReadonlySet<string> = new Set<NeededBySchedule>([
  'moved',
  'created',
  'none_yet',
  'left_closed',
  'not_added',
  'not_moved',
  'unchanged',
]);

/**
 * Reads POST /api/v1/orders/[id]/needed-by's `revision`: the function's
 * answer through core's parser (parseNeededByRevisionResult), plus what
 * happened to the Schedule entry and the zone the wall clock was read in.
 * Throws NeededByResultShapeError on anything else (never a guessed
 * outcome); keys it does not know are ignored, so a later additive change on
 * the server never breaks this build.
 */
export function parseNeededByRevisionOutcome(raw: unknown): NeededByRevisionOutcome {
  const result = parseNeededByRevisionResult(raw);
  const rec = raw as Record<string, unknown>;
  const schedule = rec.schedule;
  const timeZone = rec.timeZone;
  if (typeof schedule !== 'string' || !NEEDED_BY_SCHEDULES.has(schedule)) {
    throw new NeededByResultShapeError('schedule is not one of the known outcomes');
  }
  if (typeof timeZone !== 'string' || timeZone.trim() === '') {
    throw new NeededByResultShapeError('timeZone is missing');
  }
  return { ...result, schedule: schedule as NeededBySchedule, timeZone };
}

/**
 * Change an open order's needed-by date (F2-4): POST
 * /api/v1/orders/[id]/needed-by, the REST twin of the web's
 * reviseOrderNeededByAction. The body carries a WALL CLOCK in the org's zone
 * ("YYYY-MM-DDTHH:mm"), which the server converts (never the device's zone),
 * the needed-by the sheet started from exactly as read, and the reason. The
 * server moves the order's Schedule entry with it and emails no one.
 * Throws an ApiError carrying `details.reason` on a refusal (409
 * needed_by_changed with `details.current`, 409 order_closed or busy, 400
 * needed_by_in_past, invalid_time or reason_required, 403 forbidden), and
 * NeededByResultShapeError on an answer it cannot read.
 */
export async function reviseOrderNeededBy(
  orderId: string,
  body: ReviseNeededByBody,
): Promise<NeededByRevisionOutcome> {
  const res = await api<{ revision?: unknown }>(`/api/v1/orders/${orderId}/needed-by`, {
    method: 'POST',
    body,
  });
  return parseNeededByRevisionOutcome(res?.revision);
}

/**
 * Draft purchase orders for what an order is short (F2-5): POST
 * /api/v1/orders/[id]/shortfall-po, the REST twin of the web's
 * draftShortfallPosAction. The body is the chosen lines (1 to 200, one per
 * item, each above 0) and the request's idempotency key (core
 * shortfallIdempotencyKey: the same request keeps its key, so a retry after a
 * lost answer gets the first answer and never a second draft). The server
 * drafts one PO per supplier plus one for the items with no supplier, all or
 * nothing, emails no one and writes no notification (the organization's
 * configured integrations receive po.created per new draft, as for every
 * draft PO).
 * Answers core's ShortfallPoResult (parseShortfallPoResult; `replay` true for
 * a repeated key). Throws an ApiError carrying `details.reason` on a refusal
 * (409 shortfall_changed with `details.current`, idempotency_conflict,
 * not_applicable or busy; 400 invalid, item_not_draftable or
 * line_not_on_order; 403 forbidden or module_disabled; 404 not_found), and
 * ShortfallPoResultShapeError on an answer it cannot read, or one about
 * another order (never a guessed result).
 */
export async function draftOrderShortfallPos(
  orderId: string,
  body: DraftShortfallPoBody,
): Promise<ShortfallPoResult> {
  const res = await api<{ result?: unknown }>(`/api/v1/orders/${orderId}/shortfall-po`, {
    method: 'POST',
    body,
  });
  const result = parseShortfallPoResult(res?.result);
  if (result.orderId.toLowerCase() !== orderId.toLowerCase()) {
    throw new ShortfallPoResultShapeError('the answer is about another order');
  }
  return result;
}

/**
 * Picking claim/lock wrappers (native parity for the web ManagerActionsPanel).
 * Each POSTs the matching transition action; the server self-gates role/status
 * and throws the server message on conflict (409) or forbidden (403).
 */
/** Staff self-claim of an unassigned order in the picking phase. */
export async function claimPicking(orderId: string): Promise<void> {
  await transitionOrder(orderId, { action: 'claim_picking' });
}

/** Release the current claim (self-release by the picker, or a manager override). */
export async function releasePicking(orderId: string): Promise<void> {
  await transitionOrder(orderId, { action: 'release_picking' });
}

/** Manager assign/reassign of the picker to a specific org member. */
export async function assignPicking(orderId: string, pickerUserId: string): Promise<void> {
  await transitionOrder(orderId, { action: 'assign_picking', pickerUserId });
}

/**
 * Staff "Create return" on a completed/delivered order (mobile parity for the
 * web CreateReturnDialog → createReturnFromOrderAction). The server reuses
 * RMAService.createFromOrder verbatim: returns module + returns:manage gates,
 * durable per-line budget, status gate — a 4xx throws with the server message.
 * The created return lands in the web approval queue (no inventory movement
 * until approve → receive → close).
 */
export async function createOrderReturn(
  orderId: string,
  body: CreateReturnBody,
): Promise<{ id: string }> {
  const res = await api<{ ok: true; return: { id: string } }>(
    `/api/v1/orders/${orderId}/returns`,
    { method: 'POST', body },
  );
  return { id: res.return.id };
}

/** Candidate drivers for the assign-delivery step. Requires orders:assign_delivery. */
export async function listOrderDrivers(orderId: string): Promise<OrderDriver[]> {
  const { drivers } = await api<{ drivers: OrderDriver[] }>(
    `/api/v1/orders/${orderId}/drivers`,
  );
  return drivers;
}

/** One order line as returned by GET /api/v1/orders/<id>, for digital picking. */
export interface OrderDetailLine {
  id: string;
  /**
   * order_request_lines.item_id. Present even when the item itself is not
   * readable (item null); the digital pick's same-item rule reads it, as the
   * web does.
   */
  item_id?: string | null;
  quantity_requested: number;
  quantity_picked: number | null;
  quantity_fulfilled: number | null;
  notes: string | null;
  item: {
    id: string;
    name: string;
    sku: string | null;
    /** Item-ownership charter — which site this stock is earmarked for.
     *  Populated by OrderRequestsService.get() (charter_name/charter_code). */
    charter_name?: string | null;
    charter_code?: string | null;
  } | null;
}

export interface OrderDetail {
  order: {
    id: string;
    status: string;
    /** The locked-in picker (null when unclaimed). Drives the picker chip. */
    assigned_picker_id: string | null;
    /** When the current picker claimed/was assigned (added in mig 0237). */
    picking_claimed_at?: string | null;
    [k: string]: unknown;
  };
  lines: OrderDetailLine[];
  warehouseName: string | null;
  requesterName: string | null;
  requesterEmail: string | null;
}

/** Fetch an order's header + per-line items so the app can pick line-by-line. */
export async function getOrderDetail(orderId: string): Promise<OrderDetail> {
  return api<OrderDetail>(`/api/v1/orders/${orderId}`);
}

/**
 * The racks for a pick (0495, GET /api/v1/orders/<id>/pick-racks, the web
 * pick screen's read): per order line, the places in the order's warehouse
 * holding its item that the caller may see, in the order the pick takes them,
 * with the database's automatic split. The route gates it as the web does
 * (orders module, read access to the order's warehouse; 404 an order the
 * caller cannot open). Throws on a refusal, no answer, or an answer this build
 * cannot read (lib/pick-racks.ts parsePickRackOptions): the pick then goes on
 * with no rack choice.
 */
export async function getPickRackOptions(orderId: string): Promise<PickRackOption[]> {
  return parsePickRackOptions(await api<unknown>(`/api/v1/orders/${orderId}/pick-racks`));
}

/**
 * Record a per-line picked quantity (native parity for the web DigitalPick card).
 * Does NOT decrement stock — that happens at complete_picking. The server caps
 * qty at the line's requested amount (over_pick → thrown with the server msg).
 */
export async function recordPickedLine(
  orderId: string,
  lineId: string,
  quantity: number,
): Promise<void> {
  await api(`/api/v1/orders/${orderId}/pick-line`, {
    method: 'POST',
    body: { lineId, quantity },
  });
}
