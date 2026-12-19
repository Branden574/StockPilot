import 'server-only';

import {
  can,
  DELETED_REQUESTER_LABEL,
  formatOrderNumber,
  formatWallClock,
  HOLD_BUSY_COPY,
  HOLD_FAILED_COPY,
  HOLD_MODULE_OFF_COPY,
  HOLD_NO_WAREHOUSE_ACCESS_COPY,
  HOLD_NOT_APPLICABLE_COPY,
  parsePickRackRefusalDetail,
  parsePickShortInWarehouseDetail,
  PICK_RACK_REFUSAL_CODES,
  PICK_SHORT_IN_WAREHOUSE,
  pickRackRefusalSentence,
  pickShortInWarehouseSentence,
  HOLD_NOT_APPROVER_COPY,
  HOLD_ORDER_NOT_FOUND_COPY,
  holdAddedAny,
  INSUFFICIENT_PLACED_STOCK_COPY,
  isDeletedRequester,
  isManagerOrAbove,
  isNeededByWithinReach,
  lineOwedUnits,
  NEEDED_BY_BUSY_COPY,
  ORDER_CANCEL_REQUESTER_PENDING_ONLY_COPY,
  ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY,
  ORDER_WAREHOUSE_WRITE_REFUSED_COPY,
  orderItemHiddenCopy,
  NEEDED_BY_CLOSED_COPY,
  NEEDED_BY_IN_PAST_COPY,
  NEEDED_BY_MODULE_OFF_COPY,
  NEEDED_BY_NO_WAREHOUSE_ACCESS_COPY,
  NEEDED_BY_NOT_APPROVER_COPY,
  NEEDED_BY_NOT_FOUND_COPY,
  NEEDED_BY_NOT_PENDING_COPY,
  NEEDED_BY_OUT_OF_RANGE_COPY,
  NEEDED_BY_REASON_REQUIRED_COPY,
  NEEDED_BY_RELOAD_COPY,
  NEEDED_BY_SIGN_IN_COPY,
  NEEDED_BY_TIMEZONE_UNREADABLE_COPY,
  ORDER_MAX_UNITS_PER_LINE,
  ORDER_MODULE_DISABLED_COPY,
  ORDER_NEEDED_BY_INVALID_TIME_COPY,
  ORDER_ORGANIZATION_CHANGED_COPY,
  ORDER_ORGANIZATION_CHANGED_UNCONFIRMED_COPY,
  ORDER_PERMISSION_COPY,
  ORDER_PLACER_MISMATCH_UNCONFIRMED_COPY,
  ORDER_TIMEZONE_UNREADABLE_COPY,
  neededByChangedCopy,
  neededByInvalidTimeCopy,
  normalizeNeededByReason,
  orderBelongsOnSchedule,
  orderScheduleEventDetails,
  parseHoldOrderStockResult,
  parseNeededByRevisionResult,
  parseOrderCreateRequest,
  parseWallClock,
  partialActionMovedOnCopy,
  prepareStepRefusalWords,
  resolveOrgTimezone,
  resolveRequesterIdentity,
  RETURN_ERROR_WORDS,
  shouldTopUpHolds,
  wallClockString,
  wallClockToInstant,
  withOrderScheduleSentence,
  type HoldFailureReason,
  type HoldOrderStockResult,
  type HoldOutcome,
  type NeededByFailureReason,
  type NeededByRevisionOutcome,
  type NeededByRevisionResult,
  type NeededBySchedule,
  type OrderPlaceAnswer,
  type OrderSubmissionStatus,
  type OrderSummary,
  type PickRackLineChoice,
  type PickRackOption,
} from '@stockpilot/core';

import { assertWarehouseAccess, ForbiddenError, getWarehouseAccess, roleSeesEveryWarehouse, type WarehouseAccess } from '@/lib/auth/warehouse';
import { createAdminClient } from '@/lib/supabase/admin';
import { sha256Hex } from '@/lib/token-hash';
import { reportError as reportSrvError } from '@/lib/error-reporter';
import { maybeSendReturnPrompt } from '@/server/email/return-prompt';
import {
  notifyRequesterBackordered,
  notifyRequesterBackorderShipped,
} from '@/server/lib/order-handover-notify';
import { ownAddressVerdict } from '@/server/lib/current-member';
import { publishOutboxEvent } from '@/server/lib/outbox-events';
import { requesterEmailOptedOut, resolveRequesterContact } from '@/server/lib/requester-contact';

import { audit } from './audit';
import { createNotification } from './notifications';
import { dispatchEvent } from './integration-events';
import {
  assertModuleEnabled,
  assertPermission,
  isModuleEnabled,
  mfaGateError,
  moduleTurnedOffMessage,
  ServiceError,
  withContext,
  type ServiceContext,
  permissionRefusal,
} from './context';
import { aal2DatabaseRefusal } from './lib/aal2-database-refusal';
import { dbGuardRefusal } from './lib/db-guard-refusal';
import { defer } from './lib/defer';
import {
  orderOrganizationChangedError,
  orderRecordedRefusalError,
  orderSubmissionRpcError,
  orderSubmissionWithdrawnError,
  orderSummaryFromRpc,
  submissionStatusFromRpc,
} from './order-submission';
import { fetchAllRowsByIds } from './lib/fetch-by-ids';
import { readInActiveOrg } from './lib/in-active-org';
import { isOrderBusyError, orderBusyRefusal } from './lib/order-busy';
import { invalidateInventoryListAfterWrite } from './lib/inventory-list-cache';
import {
  assertCanEditOrganizationSetup,
  PUBLIC_REQUEST_SETTINGS_OWNER_ADMIN_ONLY_COPY,
  setupNothingSaved,
} from './lib/organization-setup-gate';
import {
  loadOrderExchangeChips,
  loadReplacementInfo,
  replacementRefusal,
  withReplacementHeld,
  type OrderExchangeChip,
  type OrderReplacementInfo,
} from './order-replacement';
import { cleanItemName, orderRentalHint, orderRentalItemId, orderRentalRefusal } from './order-rental-refusal';

import { sendOrderRequestEmail } from '@/lib/email/order-requests';

export type OrderRequestStatus =
  | 'pending_confirmation'
  | 'pending_approval'
  | 'approved'
  | 'pick_slip_generated'
  | 'picking_in_progress'
  | 'picking_complete'
  | 'packing_slip_generated'
  | 'staged_for_pickup'
  | 'staged_for_delivery'
  | 'in_transit'
  | 'backordered'
  | 'completed'
  | 'denied'
  | 'cancelled';

export type OrderRequestSource = 'internal' | 'public_link' | 'portal';

export interface OrderRequestRow {
  id: string;
  /** Per-org sequential order number (mig 0254). */
  order_number: number | null;
  /** Structured needed-by datetime (mig 0255) — drives the auto schedule event. */
  needed_by: string | null;
  organization_id: string;
  warehouse_id: string;
  status: OrderRequestStatus;
  requester_user_id: string | null;
  requester_email: string | null;
  requester_name: string | null;
  /** When the requester's account was deleted (0388); a deleted requester is
   *  never emailed again (A3). Absent when the row came from a narrow select. */
  requester_deleted_at?: string | null;
  requester_org_label: string | null;
  approved_by: string | null;
  approved_at: string | null;
  denied_reason: string | null;
  packaging_at: string | null;
  ready_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
  cancelled_by: string | null;
  notes: string | null;
  internal_notes: string | null;
  source: OrderRequestSource;
  created_at: string;
  updated_at: string;
  // Migration 0109 columns. Most are forward-looking — phases 3-5 will
  // populate them as the order moves through pick / pack / stage /
  // deliver / sign workflows. Listing them on the type now means
  // downstream code (email branching, detail pages, audit consumers)
  // can read them without further refactors.
  fulfillment_type: 'pickup' | 'delivery';
  delivery_charter_id: string | null;
  pickup_location_notes: string | null;
  requester_phone: string | null;
  assigned_picker_id: string | null;
  pick_slip_generated_at: string | null;
  pick_slip_generated_by: string | null;
  picking_completed_at: string | null;
  picking_completed_by: string | null;
  packing_slip_generated_at: string | null;
  packing_slip_generated_by: string | null;
  staged_at: string | null;
  staged_by: string | null;
  assigned_delivery_user_id: string | null;
  assigned_delivery_by: string | null;
  assigned_delivery_at: string | null;
  in_transit_at: string | null;
  in_transit_by: string | null;
  /** sha256 hex of the raw token (the raw token is in order_request_secrets,
   *  admin-only): every mint since migration 0389, and every older token since
   *  0392 hashed it in place. Never put this value in a link or a QR:
   *  server/lib/order-secrets signatureLinkToken reads the raw one. */
  signature_token: string | null;
  signature_token_expires_at: string | null;
  signed_by_name: string | null;
  signed_by_email: string | null;
  signature_data_url: string | null;
  /** 'digital' (confirm_order_signature) or 'physical' (confirm_physical_signature, 0248). */
  signature_method: string | null;
  signed_at: string | null;
  completed_at: string | null;
  completed_by: string | null;
  /** Always NULL since migration 0392: the requester return token (mig 0156)
   *  lives in order_request_secrets (server/lib/order-secrets). */
  return_token: string | null;
  /** One-time return-prompt email marker (mig 0278). NULL = never sent. */
  return_prompt_sent_at: string | null;
  /** Always NULL since migration 0392: the per-request public tracking token
   *  (mig 0330; the /r/track `&t=` scope status emails embed) lives in
   *  order_request_secrets (server/lib/order-secrets resolveTrackToken). */
  public_track_token: string | null;
  /** Returns RX-2 (0396): the RMA this order is the exchange replacement for.
   *  Set only by the RMA's functions, never changed. Absent from a narrow
   *  select. */
  replacement_for_return_id?: string | null;
}

export interface OrderRequestLineRow {
  id: string;
  order_request_id: string;
  item_id: string;
  quantity_requested: number;
  quantity_fulfilled: number;
  /** Migration 0109: per-line picked qty, populated by partial_pick_line
   * RPC during the digital pick flow. Null = not yet touched. */
  quantity_picked: number | null;
  /** Migration 0153: units applied against CLOSED returns on this line — the
   * durable per-line returned budget, bumped only inside
   * process_return_disposition in the same transaction that latches
   * return_lines.applied. Read-side only here: rendered BESIDE
   * quantity_fulfilled ("1 / 1 returned"), never subtracted from it — the
   * shipped count is history and a return is a later event. */
  returned_quantity: number;
  unit_cost_at_request: number;
  notes: string | null;
  /** When the line was added. Optional because only get() reads it back —
   *  it is what makes `pickSlipStale` able to tell "this line arrived after
   *  the picker printed their sheet" from "this line was always here". */
  created_at?: string | null;
}

export interface OrderRequestLineWithItem extends OrderRequestLineRow {
  item: {
    id: string;
    name: string;
    sku: string;
    quantity_on_hand: number;
    barcode: string | null;
    /** Manufacturer's per-SKU code (e.g. "MX432LL/A"). Surfaces in
     *  the pick-slip "Item" cell so the picker can verify they're
     *  pulling the right product variant. */
    model_number: string | null;
    /** "product" | "book" | "asset" | "consumable" — drives the
     *  pick-slip PDF's rack vs rack+crate column rendering. */
    item_type: string | null;
    /** Holds rack_number / rack_row for items and the parallel
     *  book_rack_* / book_crate_* keys for books. Pick-slip and
     *  packing-slip renderers read this. */
    custom_fields: Record<string, unknown> | null;
    /** Phase 5 (lot_serial): "none" | "lot" | "serial" | "serial_optional"
     *  (the last added by migration 0295) — drives the advisory FEFO picking
     *  hint on the pick surface, which keys on "lot" only. */
    tracking_type: string | null;
    /** Item-ownership charter (inventory_items.charter_id) — the site this
     *  stock is earmarked for. null = generic/shared stock. Distinct from the
     *  order's delivery_charter_id (destination). Surfaced per-line so a
     *  viewer/picker knows which site each item belongs to. */
    charter_id: string | null;
    charter_name: string | null;
    charter_code: string | null;
  } | null;
}

export interface ActiveReservation {
  id: string;
  item_id: string;
  warehouse_id: string;
  quantity: number;
  created_at: string;
}

export interface OrderRequestSummary {
  id: string;
  /** Per-org sequential order number (mig 0254) — the human handle ("#12"). */
  orderNumber: number;
  status: OrderRequestStatus;
  warehouseId: string;
  warehouseName: string | null;
  requesterUserId: string | null;
  requesterEmail: string | null;
  requesterName: string | null;
  requesterOrgLabel: string | null;
  /**
   * True when the requester deleted their account (migration 0388): the ROW
   * has no requester id and no requester email (core `isDeletedRequester`,
   * strict null on the raw columns, never the profile-resolved ones).
   */
  requesterDeleted: boolean;
  source: OrderRequestSource;
  lineCount: number;
  totalQuantity: number;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  approvedAt: string | null;
  deliveredAt: string | null;
  /**
   * When the order went out (in_transit_at), null until then. B23: with no
   * driver on a delivery that went out, the driver deleted their account
   * (core deliveryDriverLabel says "Deleted user").
   */
  inTransitAt: string | null;
  // Phase-2 list-page surface: passed through from list() so future
  // list-page enhancements (driver column, fulfillment-type filter)
  // don't require another schema sweep.
  fulfillmentType: 'pickup' | 'delivery';
  assignedPickerId: string | null;
  assignedPickerName: string | null;
  assignedDeliveryUserId: string | null;
  assignedDeliveryUserName: string | null;
  /** Returns RX-2: the RMA this order replaces items for (the "Exchange" chip). */
  replacementForReturnId?: string | null;
  /** The chip's RMA number and gate words, from one batched read per page. */
  exchange?: OrderExchangeChip | null;
}

/** One flattened order-history row for CSV export (see exportRows). */
export interface OrderExportRow {
  id: string;
  status: OrderRequestStatus;
  requesterName: string | null;
  requesterEmail: string | null;
  requesterOrgLabel: string | null;
  /** The requester deleted their account (0388); see OrderRequestSummary. */
  requesterDeleted: boolean;
  warehouseName: string | null;
  /** Delivery charter "Name (CODE)" when set; null for pickup orders. */
  charterLabel: string | null;
  fulfillmentType: 'pickup' | 'delivery';
  source: OrderRequestSource;
  lineCount: number;
  totalQuantity: number;
  /** Sum of quantity_requested × unit_cost_at_request across the lines. */
  totalCost: number;
  notes: string | null;
  createdAt: string;
  approvedAt: string | null;
  /** completed_at, falling back to delivered_at for older rows. */
  completedAt: string | null;
  /** Returns RX-2: the RMA number an exchange replacement order belongs to. */
  replacementForReturnNumber?: string | null;
}

export interface OrderRequestDetail {
  request: OrderRequestRow;
  lines: OrderRequestLineWithItem[];
  reservations: ActiveReservation[];
  warehouseName: string | null;
  requesterDisplay: string;
  /**
   * Resolved requester name — the free-text `requester_name` (set for
   * on-behalf-of + public-link orders) when present, else the joined
   * user_profiles.full_name for the `requester_user_id` (internal
   * self-submit orders, where `requester_name` is NULL). Null only when
   * neither source has a value. Unlike `requesterDisplay` this carries
   * NO " · org_label" suffix, so it's safe to render in a name cell.
   * Mirrors the same fallback the list() path uses.
   */
  requesterName: string | null;
  /** Resolved requester email — `requester_email` else the joined
   *  user_profiles.email. Same fallback shape as `requesterName`. */
  requesterEmail: string | null;
  /**
   * Display name of the picker who CLAIMED this order (`assigned_picker_id`),
   * resolved from user_profiles (full_name, else email). NULL when nobody has
   * claimed picking yet.
   *
   * Drives the pre-printed PICKER NAME on the printable pick slip + print view
   * so a picker only signs and dates by hand. Deliberately null-when-unclaimed
   * (owner decision 2026-07-22): these are SIGNED sheets, so printing a guessed
   * name (e.g. whoever hit print, who may be a manager printing for the crew)
   * is worse than leaving the line blank to fill in.
   */
  assignedPickerName: string | null;
  /**
   * True when a pick slip was generated and a line has been added SINCE —
   * i.e. the printed sheet no longer matches the order and needs a reprint.
   * Derived (line.created_at > pick_slip_generated_at) rather than stored, so
   * it can never drift out of sync with reality.
   */
  pickSlipStale: boolean;
  /**
   * Returns RX-2: the exchange replacement block (banner, return-first gate,
   * early release, fixed lines, the slips' and the driver's lines). Null for
   * an ordinary order.
   */
  replacement?: OrderReplacementInfo | null;
}

/** Returns RX-2: one step of the prepare chain (plan 3.3.8). */
export type PrepareStep = 'pick_slip' | 'claim' | 'pick' | 'packing_slips' | 'stage';

export interface PrepareStepResult {
  step: PrepareStep;
  /** done (this call did it), already (it was done), refused (the chain stopped here). */
  outcome: 'done' | 'already' | 'refused';
  reason?: string;
  message?: string;
}

export interface PrepareForHandoverResult {
  ran: PrepareStepResult[];
  /** The order's status after the chain (staged_for_pickup or _delivery when it got there). */
  status: OrderRequestStatus;
  fulfillmentType: 'pickup' | 'delivery';
}

/**
 * OrderRequestsService.create's input (phone ordering PO-2). `body` is the
 * create body as the client sent it (core orderCreateRequestSchema(), read in
 * create()); `surface` is where it came from (recorded on the submission and
 * the audit entry).
 */
export interface PlaceOrderInput {
  body: unknown;
  surface: 'web' | 'app';
  /**
   * The organization the page was opened in (the web action passes it; a
   * route answers for the X-Organization-Id it was sent, so it passes none).
   * The web's organization is the account's default one, which a workspace
   * switch in another tab changes for every open tab: a resend from a tab
   * left in another organization is refused organization_changed BEFORE any
   * gate or key work, never recorded under this organization (review round 1).
   */
  expectedOrganizationId?: string;
}

/** Who a status read or a withdraw was sent for: the organization the page
 *  was opened in and the account that sent the key. Each, when given, must
 *  be the session's, or the call is refused before the function runs (never
 *  settled): a tab left open in another workspace or under another account
 *  never settles a key it does not hold (review round 1). */
export interface OrderSubmissionScope {
  organizationId?: string;
  placerUserId?: string;
}

/**
 * Orders → Schedule cleanup: when a linked order reaches a terminal state,
 * close its auto-created calendar event so the Schedule tidies itself
 * (owner ask 2026-07-10: "no Start button babysitting"). completed-order →
 * event completed; cancelled/denied order → event cancelled. Only touches
 * events still open (scheduled/in_progress); manual terminal states win.
 * Admin client + fire-and-forget: never blocks or fails the order flow.
 *
 * `organizationId` is the order's organization, which every caller has from
 * the order it read. The admin client is held by no row rule, so the update
 * names the organization itself, as bringOrderEventInStep's reads of the same
 * entry do: an entry is closed only in the organization its order is in.
 */
export async function syncOrderScheduleEvent(
  orderId: string,
  outcome: 'completed' | 'cancelled',
  organizationId: string,
): Promise<void> {
  try {
    const admin = createAdminClient();
    const { error } = await admin
      .from('schedule_events')
      .update({ status: outcome })
      .eq('organization_id', organizationId)
      .eq('order_request_id', orderId)
      .in('status', ['scheduled', 'in_progress']);
    // supabase-js answers a failed UPDATE with { error }; it does not throw.
    // Reported like a throw, or a refused close went unseen and the entry
    // stayed scheduled on a closed order.
    if (error) throw new Error(`schedule_events update: ${error.message}`);
  } catch (e) {
    void reportSrvError(e, {
      tag: 'orders.auto-schedule.sync',
      organizationId,
      extra: { orderId, outcome },
    });
  }
}

/**
 * Rental items circulate through Rentals (a hold on the item, returned later),
 * never through an order, which ships stock out. Every order picker already
 * leaves them out; this is the server's own refusal for create() and
 * addLines(), which used to accept whatever item id a client sent. The New
 * rental page once shared its saved cart with the Orders page, so a rental
 * line could reach an order unseen.
 */
function rentalItemNotOrderable(name: string): ServiceError {
  return new ServiceError(
    'validation_error',
    `${name} is a rental item. Check it out from Rentals instead of ordering it.`,
  );
}

/**
 * A kit's pre-assembled stock (inventory_items.is_bundle) is a container built
 * and handed out through Bundles, not stock an order can pick: picking draws
 * placed stock and assembled kits sit in Staging. Every order picker already
 * leaves it out; this is the server's own refusal, in words, so a crafted
 * payload or an old saved cart cannot put one on an order. The database
 * refuses it too: place_order_request (0391) when an order is placed, and
 * since 0395 (L11) the order_request_lines insert policy on a member's own
 * client, which addLines writes through.
 */
function kitStockNotOrderable(name: string): ServiceError {
  return new ServiceError(
    'validation_error',
    `${name} is a pre-assembled kit and can't be put on an order. Order the kit's items instead.`,
  );
}

/**
 * An item hidden from new ordering (0413, Manage order items). Named from the
 * caller's own read; the reason lets a screen mark the line. The database
 * gate refuses the same item inside every write (order_item_hidden).
 */
function itemHiddenFromOrders(itemId: string | null, name: string): ServiceError {
  return new ServiceError('validation_error', orderItemHiddenCopy(name), {
    reason: 'hidden_from_orders',
    ...(itemId ? { itemId } : {}),
  });
}

/**
 * The refusals the order guards raise (0365) as whole sentences: the
 * order_requests insert guard (42501) and the order_request_lines guard
 * (42501 / 23514). They are written for the person placing the order, so they
 * are passed through as validation errors. Mapped by the code alone, the
 * 42501 ones read "not allowed" and the 23514 one "internal error".
 */
const ORDER_GUARD_SENTENCES: ReadonlySet<string> = new Set([
  'That item cannot be ordered: it is deleted, a rental item, or not received yet.',
  'A line needs a real quantity.',
  'A new order request starts pending approval.',
  'A new order request cannot carry approval, picking, delivery or signature details.',
]);

/** The guard's sentence as a validation_error, or null for any other error. */
function orderGuardRefusal(err: { message?: string | null }): ServiceError | null {
  const message = err.message ?? '';
  return ORDER_GUARD_SENTENCES.has(message) ? new ServiceError('validation_error', message) : null;
}

/**
 * Add items in one change (0413, add_order_request_lines): at most this many
 * entries per call. Both callers' schemas cap there (the web action and POST
 * /api/v1/orders/[id]/lines), and so does the database function.
 */
const ADD_LINES_MAX = 200;

/** add_order_request_lines' answer: the item ids it inserted and topped up.
 *  Anything else is not a confirmed change (never reported as one). */
function parseAddLinesAnswer(data: unknown): { added: string[]; merged: string[] } | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as { added?: unknown; merged?: unknown };
  const ids = (v: unknown): string[] | null =>
    Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null;
  const added = ids(d.added);
  const merged = ids(d.merged);
  return added && merged ? { added, merged } : null;
}

/** order_item_not_addable's detail ({"itemId", "reason"}), or null. */
function notAddableDetail(details: string | null | undefined): { itemId: string; reason: string } | null {
  try {
    const d = JSON.parse(details ?? '') as { itemId?: unknown; reason?: unknown };
    return typeof d?.itemId === 'string' && typeof d?.reason === 'string'
      ? { itemId: d.itemId, reason: d.reason }
      : null;
  } catch {
    return null;
  }
}

/** What started a hold (F2-2), recorded on its audit entry. */
export type HoldTrigger = 'manual' | 'lines_added' | 'line_raised';

/**
 * hold_order_stock's refusals (0378) as ServiceErrors, each in the words both
 * platforms show (core HOLD_* copy). `details.reason` is the HoldFailureReason
 * a line edit reports when its automatic top-up fails. Matched on the
 * function's own messages and codes only: any other error (a revoked grant's
 * "permission denied for function", a network fault) is internal_error, whose
 * public message is the generic sentence; the Postgres code and text stay on
 * `internalDetail` for the error report (holdFailureCause), never on screen.
 * A lock wait, a timeout and a deadlock the database resolved (40P01: a
 * writer that locks the same items in another order, an RMA create with an
 * exchange among them, RX-2 review S4) are busy (isOrderBusyError).
 */
function holdStockError(error: {
  message?: string | null;
  code?: string | null;
  hint?: string | null;
}): ServiceError {
  const msg = error.message ?? '';
  const reason = (r: HoldFailureReason) => ({ reason: r });
  if (msg === 'order_request_not_found') {
    return new ServiceError('not_found', HOLD_ORDER_NOT_FOUND_COPY, reason('not_found'));
  }
  if (msg === 'module_disabled') {
    return new ServiceError('module_disabled', HOLD_MODULE_OFF_COPY, reason('module_disabled'));
  }
  if (msg === 'hold_not_applicable') {
    return new ServiceError('conflict', HOLD_NOT_APPLICABLE_COPY, reason('not_applicable'));
  }
  if (error.code === '42501' && msg === 'forbidden') {
    return new ServiceError(
      'forbidden',
      error.hint === 'warehouse_write' ? HOLD_NO_WAREHOUSE_ACCESS_COPY : HOLD_NOT_APPROVER_COPY,
      reason('forbidden'),
    );
  }
  if (error.code === '42501' && msg === 'unauthenticated') {
    return new ServiceError('unauthenticated', 'Sign in again to hold stock.', reason('forbidden'));
  }
  // lock_timeout (5 s) on the order or one of its items: someone else is
  // changing it. The authenticated role's statement_timeout (8 s) can end a
  // call that waited on the order row and then an item first (57014), and the
  // database can resolve a deadlock by rolling this call back (40P01, RX-2
  // review S4): the same situation, so the same answer. Never 40001/40P01
  // RAISED by the function (0367): PostgREST would retry 40001 forever.
  if (isOrderBusyError(error)) {
    return new ServiceError('conflict', HOLD_BUSY_COPY, reason('busy'));
  }
  return new ServiceError(
    'internal_error',
    `hold_order_stock failed: ${error.code ?? 'no code'}: ${msg || 'no message'}`,
    reason('failed'),
  );
}

/** What an error report of a failed hold carries: the raw cause (Postgres
 *  code and text, or the unreadable answer) that an internal_error keeps off
 *  its public message. */
function holdFailureCause(e: unknown): unknown {
  return e instanceof ServiceError && e.internalDetail ? new Error(e.internalDetail) : e;
}

/** Who may mark a delivery in transit since 0390: anyone holding orders:approve
 *  (owner decision O3, default). An assigned driver without it is refused, as
 *  the database's update policy already refused them before 0390. */
export const IN_TRANSIT_NOT_APPROVER_COPY =
  'Only someone who can approve orders can mark a delivery in transit.';
const DELIVERY_NO_WAREHOUSE_ACCESS_COPY = "You don't have write access to this order's warehouse.";
const DELIVERY_BUSY_COPY = 'Someone else is changing this order right now. Try again.';

/**
 * assign_order_delivery's and mark_order_in_transit's refusals (0390) as
 * ServiceErrors, in the words assignDelivery and markInTransit already used
 * for the same cases. Matched on the functions' own messages (every `raise`
 * in 0390) and, for their 42501s, the code and hint. lock_timeout (55P03, 5 s
 * on the order row) and the role's statement_timeout (57014) are "busy, try
 * again"; the functions never raise 40001/40P01. Anything else (a revoked
 * grant, a network fault) is internal_error, whose public message is generic.
 */
function deliveryWriteError(
  error: {
    message?: string | null;
    code?: string | null;
    hint?: string | null;
  },
  action: 'assign' | 'in_transit',
): ServiceError {
  const msg = error.message ?? '';
  if (msg === 'order_request_not_found') return new ServiceError('not_found', 'Order not found');
  if (msg === 'module_disabled') {
    return new ServiceError('module_disabled', moduleTurnedOffMessage('orders'));
  }
  if (error.code === '42501' && msg === 'unauthenticated') {
    return new ServiceError('unauthenticated', 'Sign in again to change this order.');
  }
  if (error.code === '42501' && msg === 'forbidden') {
    if (error.hint === 'warehouse_write') {
      return new ServiceError('forbidden', DELIVERY_NO_WAREHOUSE_ACCESS_COPY);
    }
    if (error.hint === 'orders_assign_delivery') {
      return permissionRefusal('orders:assign_delivery');
    }
    if (error.hint === 'orders_approve') {
      return action === 'assign'
        ? permissionRefusal('orders:approve')
        : new ServiceError('forbidden', IN_TRANSIT_NOT_APPROVER_COPY);
    }
  }
  if (msg === 'delivery_not_assignable') {
    return new ServiceError(
      'validation_error',
      'Delivery can only be assigned to staged-for-delivery orders.',
    );
  }
  if (msg === 'driver_not_member') {
    return new ServiceError(
      'validation_error',
      'That user is not an active member of this organization.',
    );
  }
  if (msg === 'not_a_delivery') {
    return new ServiceError('validation_error', 'Only delivery orders can be marked in transit.');
  }
  if (msg === 'no_driver') {
    return new ServiceError('validation_error', 'Assign a driver before marking in transit.');
  }
  if (msg === 'order_status_changed') {
    return new ServiceError('conflict', 'Order status changed — refresh and try again.');
  }
  if (isOrderBusyError(error)) {
    return new ServiceError('conflict', DELIVERY_BUSY_COPY);
  }
  return new ServiceError('internal_error', `${error.code ?? 'no code'}: ${msg || 'no message'}`);
}

/** assertWarehouseAccess's refusal (ForbiddenError, lib/auth/warehouse). Read
 *  by name so the service does not depend on that class at runtime. */
function isWarehouseForbidden(e: unknown): boolean {
  return e instanceof Error && e.name === 'ForbiddenError';
}

/** That refusal came from a failed read of the caller's own access (the
 *  ForbiddenError's accessUnreadable), not from where they work. */
function isWarehouseAccessUnreadable(e: unknown): boolean {
  return isWarehouseForbidden(e) && (e as { accessUnreadable?: unknown }).accessUnreadable === true;
}

/**
 * Security slice E (0416): approve_order_request, approve_partial,
 * close_partial, resume_fulfillment, reopen_picking and an approver's
 * cancel_order_request refuse a caller without write access to the order's
 * warehouse themselves (42501 forbidden, hint warehouse_write). The service
 * asks the same first (requireWarehouseAccess 'write'), so this reaches it
 * only when the two disagree for a moment: the caller's assignment removed
 * between that check and the call, or a cancel of the approver's own order
 * that left pending approval after the service read it (its own check then
 * skipped the warehouse). Said in the one sentence every order action uses,
 * the one requireWarehouseAccess throws, never as a missing permission or as
 * "You can only cancel your own requests". Checked before each method's
 * `includes('forbidden')` arm, which would otherwise answer it.
 */
function orderWarehouseRefusal(
  error: { code?: string | null; hint?: string | null } | null | undefined,
): ForbiddenError | null {
  return error?.code === '42501' && error.hint === 'warehouse_write'
    ? new ForbiddenError(ORDER_WAREHOUSE_WRITE_REFUSED_COPY)
    : null;
}

const HOLD_FAILURE_REASONS: ReadonlySet<string> = new Set<HoldFailureReason>([
  'forbidden',
  'not_applicable',
  'busy',
  'not_found',
  'module_disabled',
  'failed',
]);

/** Why a top-up failed, for the line edit's `hold` (never swallowed). A
 *  `details.reason` is used only when it is one of ours (the MFA gate sets
 *  its own, aal2_required: that is a forbidden). */
function holdFailureOutcome(e: unknown): Extract<HoldOutcome, { ok: false }> {
  if (e instanceof ServiceError && e.code !== 'internal_error') {
    const detail = e.details?.reason;
    const given =
      typeof detail === 'string' && HOLD_FAILURE_REASONS.has(detail) ? (detail as HoldFailureReason) : undefined;
    const reason: HoldFailureReason =
      given ??
      (e.code === 'forbidden' || e.code === 'unauthenticated'
        ? 'forbidden'
        : e.code === 'not_found'
          ? 'not_found'
          : e.code === 'module_disabled'
            ? 'module_disabled'
            : 'failed');
    return { ok: false, reason, message: reason === 'failed' ? HOLD_FAILED_COPY : e.message };
  }
  return { ok: false, reason: 'failed', message: HOLD_FAILED_COPY };
}

/** What reviseNeededBy takes (F2-4). Exactly one of neededByLocal and neededByAt. */
export interface ReviseNeededByInput {
  id: string;
  /** The new needed-by as a WALL CLOCK in the ORGANIZATION's zone,
   *  "YYYY-MM-DDTHH:mm" (the web datetime-local, the phone sheet). Converted
   *  here, never in the device's or the server's zone. */
  neededByLocal?: string;
  /** Or an absolute instant (ISO 8601 with an offset): only the AI
   *  suggestion's Apply, which already read the note in the org zone. */
  neededByAt?: string;
  /** The needed-by the caller saw (an ISO instant), or null when the order had
   *  none. A different current value is refused (needed_by_changed). */
  expectedNeededBy: string | null;
  /** Why the date changes: 1 to 500 characters after trimming. */
  reason: string;
  /** The AI suggestion's Apply (setOrderNeededByAction): refuse unless the
   *  order is still pending approval, as that action always has. */
  onlyWhenPending?: boolean;
}

/** The order columns a revision reads: the gates, the Schedule text, and a
 *  missing event (autoScheduleFromOrder). */
const NEEDED_BY_ORDER_COLUMNS =
  'id, organization_id, warehouse_id, status, needed_by, order_number, fulfillment_type, requester_name, assigned_delivery_user_id';

function neededByRefusal(
  code: ServiceError['code'],
  message: string,
  reason: NeededByFailureReason,
  extra: Record<string, unknown> = {},
): ServiceError {
  return new ServiceError(code, message, { reason, ...extra });
}

/** Whether a stored instant reads, in the org's zone, as exactly the minute
 *  wall clock a screen sent ("YYYY-MM-DDTHH:mm"). */
function sameWallClock(stored: string, local: string, timeZone: string): boolean {
  const at = Date.parse(stored);
  const wall = parseWallClock(local);
  if (!Number.isFinite(at) || !wall) return false;
  try {
    return formatWallClock(at, timeZone) === wallClockString(wall);
  } catch {
    return false;
  }
}

/** An instant as ISO 8601 in UTC, or null when it is empty or unreadable. */
function isoOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/**
 * generate_order_packing_slips (0389) refusals as the service has always
 * worded them. The function restates the service's own gates in SQL, so the
 * permission and warehouse refusals are reached only by a direct call or a
 * change between the two checks.
 */
function packingSlipMintError(error: {
  message?: string | null;
  code?: string | null;
  hint?: string | null;
}): ServiceError {
  const msg = error.message ?? '';
  if (msg === 'packing_slips_not_ready') {
    return new ServiceError(
      'validation_error',
      'Packing slips can only be generated after picking is complete.',
    );
  }
  if (msg === 'order_already_signed') {
    return new ServiceError(
      'validation_error',
      'This order has already been signed and completed. Re-generating packing slips would invalidate the signed record.',
    );
  }
  if (msg === 'order_request_not_found') return new ServiceError('not_found', 'Order not found');
  if (msg === 'module_disabled') {
    return new ServiceError('module_disabled', moduleTurnedOffMessage('orders'));
  }
  if (error.code === '42501' && msg === 'unauthenticated') {
    return new ServiceError('unauthenticated', 'Sign in again to generate packing slips.');
  }
  if (error.code === '42501' && msg === 'forbidden') {
    return error.hint === 'warehouse_write'
      ? new ServiceError('forbidden', 'You do not have write access to this order\'s warehouse.')
      : permissionRefusal('orders:approve');
  }
  // lock_timeout (5 s) on the order row, or the role's statement_timeout:
  // someone else is changing the order. Never 40001/40P01 from the function.
  if (isOrderBusyError(error)) {
    return new ServiceError('conflict', NEEDED_BY_BUSY_COPY, { reason: 'busy', retryable: true });
  }
  return new ServiceError(
    'internal_error',
    `generate_order_packing_slips failed: ${error.code ?? 'no code'}: ${msg || 'no message'}`,
  );
}

/**
 * revise_order_needed_by's refusals (0383) as ServiceErrors in core's words,
 * with `details.reason` a NeededByFailureReason both platforms switch on.
 * Matched on the function's own messages (every `raise` in 0383, pattern #28)
 * and, for its 42501s, the code and hint; anything else (a revoked grant, a
 * network fault) is internal_error, whose public message is generic.
 * needed_by_changed carries the order's current value (`details.current`, the
 * function's own ISO text, microseconds included, or null) so a screen can
 * load it, say so, and send it back as the next expected value exactly. lock_timeout (55P03, 5 s on
 * the order or its event) and the role's statement_timeout (57014) are "busy,
 * try again" (`retryable: true`); the function never raises 40001/40P01.
 */
function neededByRevisionError(
  error: { message?: string | null; code?: string | null; hint?: string | null; details?: string | null },
  timeZone: string,
): ServiceError {
  const msg = error.message ?? '';
  if (msg === 'order_request_not_found') {
    return neededByRefusal('not_found', NEEDED_BY_NOT_FOUND_COPY, 'not_found');
  }
  if (msg === 'module_disabled') {
    return neededByRefusal('module_disabled', NEEDED_BY_MODULE_OFF_COPY, 'module_disabled');
  }
  if (error.code === '42501' && msg === 'forbidden') {
    return neededByRefusal(
      'forbidden',
      error.hint === 'warehouse_write' ? NEEDED_BY_NO_WAREHOUSE_ACCESS_COPY : NEEDED_BY_NOT_APPROVER_COPY,
      'forbidden',
    );
  }
  if (error.code === '42501' && msg === 'unauthenticated') {
    return neededByRefusal('unauthenticated', NEEDED_BY_SIGN_IN_COPY, 'forbidden');
  }
  if (msg === 'order_closed') {
    return neededByRefusal('conflict', NEEDED_BY_CLOSED_COPY, 'order_closed', {
      status: error.details || null,
    });
  }
  if (msg === 'needed_by_in_past') {
    return neededByRefusal('validation_error', NEEDED_BY_IN_PAST_COPY, 'needed_by_in_past');
  }
  if (msg === 'needed_by_out_of_range') {
    return neededByRefusal('validation_error', NEEDED_BY_OUT_OF_RANGE_COPY, 'needed_by_out_of_range');
  }
  if (msg === 'needed_by_required') {
    return neededByRefusal('validation_error', neededByInvalidTimeCopy(timeZone), 'invalid_time');
  }
  if (msg === 'reason_required') {
    return neededByRefusal('validation_error', NEEDED_BY_REASON_REQUIRED_COPY, 'reason_required');
  }
  if (msg === 'needed_by_changed') {
    // The function's text as it is (to_jsonb of the stored timestamptz): a JS
    // Date would drop the microseconds some rows carry, and the stale check
    // compares the next expected value exactly.
    const detail = (error.details ?? '').trim();
    const current = isoOrNull(detail) === null ? null : detail;
    return neededByRefusal('conflict', neededByChangedCopy(current, timeZone), 'needed_by_changed', {
      current,
    });
  }
  if (isOrderBusyError(error)) {
    return neededByRefusal('conflict', NEEDED_BY_BUSY_COPY, 'busy', { retryable: true });
  }
  return neededByRefusal(
    'internal_error',
    `revise_order_needed_by failed: ${error.code ?? 'no code'}: ${msg || 'no message'}`,
    'failed',
  );
}

/** A Schedule entry that is still open (the ones that move with the order). */
const OPEN_EVENT_STATUSES = ['scheduled', 'in_progress'];

/** What a closed order's entry becomes (syncOrderScheduleEvent). */
const CLOSED_ORDER_EVENT_OUTCOME: Readonly<Record<string, 'completed' | 'cancelled'>> = {
  completed: 'completed',
  cancelled: 'cancelled',
  denied: 'cancelled',
};

/** Where an order's Schedule entry stands against the order as it is now
 *  (bringOrderEventInStep). `eventStatus` is the entry's status after it. */
type OrderEventStep =
  | { state: 'in_step' | 'moved' | 'closed'; eventStatus: string }
  | { state: 'drift' | 'unknown'; eventStatus: string | null };

/** What autoScheduleFromOrder did: 'created' (in step with the order),
 *  'closed' (created, then closed because the order closed meanwhile),
 *  'unsettled' (created, but it could not be brought in step with the order
 *  or that could not be confirmed; reported), 'exists' (23505: the order
 *  already has its entry), 'skipped' (no needed-by), 'failed' (reported). */
type OrderEventWrite = {
  made: 'created' | 'closed' | 'unsettled' | 'exists' | 'skipped' | 'failed';
  eventStatus: string | null;
};

/**
 * A public request setting whose update changed no row after the row was read:
 * the row policy refused it. Only admins and owners may write organizations
 * and warehouses, while `organization:update` can be granted lower through
 * permission overrides, so such a member passes the app's check and is
 * refused by the database. Nothing is saved or audited, and the message box's
 * auto-save stops sending (public-requests-global-settings.tsx).
 */
export const PUBLIC_REQUEST_MESSAGE_OWNER_ADMIN_ONLY_COPY =
  'Only owners and admins can change the request page message.';
export const PUBLIC_ORDERABLE_WAREHOUSES_OWNER_ADMIN_ONLY_COPY =
  'Only owners and admins can change which warehouses take requests.';

export class OrderRequestsService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new OrderRequestsService(await withContext());
  }

  // ── Read ────────────────────────────────────────────────────────

  async list(
    filters: {
      status?: OrderRequestStatus | OrderRequestStatus[];
      requesterUserId?: string;
      requesterEmail?: string;
      warehouseId?: string;
      limit?: number;
      offset?: number;
      /** ISO timestamps. Filter on `created_at`. Used by AI tools for
        "orders submitted yesterday / this week / between X and Y". */
      since?: string;
      until?: string;
    } = {},
  ): Promise<OrderRequestSummary[]> {
    assertModuleEnabled(this.ctx, 'orders');
    let q = this.ctx.supabase
      .from('order_requests')
      .select(
        // requester:user_profiles join resolves the actual member name
        // when requester_name was never written to the row (always the
        // case for internal in-app requests — only public-link external
        // requesters populate the requester_name / requester_email cols
        // at create time). RLS on user_profiles already lets org members
        // read each other, so this join is safe and cheap.
        //
        // picker + driver names are resolved in a separate batch query
        // below — PostgREST embeds become LATERAL joins, which multiply
        // cost per row even when assigned_picker_id / assigned_delivery_user_id
        // are NULL (the common case for not-yet-picked orders). Splitting
        // those two joins out and batching the lookup keeps the main
        // query lean.
        `id, order_number, status, warehouse_id, requester_user_id, requester_email,
         requester_name, requester_org_label, source, notes,
         created_at, updated_at, approved_at, delivered_at, in_transit_at,
         fulfillment_type, assigned_picker_id, assigned_delivery_user_id,
         replacement_for_return_id,
         warehouse:warehouses!warehouse_id (name),
         lines:order_request_lines (quantity_requested),
         requester:user_profiles!requester_user_id (full_name, email)`,
      )
      .eq('organization_id', this.ctx.organizationId)
      // M1: secondary `id desc` sort gives a stable order when two rows
      // share the same `created_at` (rare but possible under bulk inserts).
      .order('created_at', { ascending: false })
      .order('id', { ascending: false });

    if (filters.status) {
      const arr = Array.isArray(filters.status) ? filters.status : [filters.status];
      // in-list-bound: order statuses are a fixed enum of a dozen values
      q = q.in('status', arr);
    } else {
      // Anti-spam: pending_confirmation rows are public-submit limbo —
      // the requester hasn't clicked the confirmation email yet, so
      // managers should never see them in the inbox. Callers can
      // still opt-in by passing `status: 'pending_confirmation'`
      // explicitly.
      q = q.neq('status', 'pending_confirmation');
    }
    if (filters.requesterUserId) q = q.eq('requester_user_id', filters.requesterUserId);
    if (filters.requesterEmail) q = q.eq('requester_email', filters.requesterEmail);
    if (filters.warehouseId) q = q.eq('warehouse_id', filters.warehouseId);
    if (filters.since) q = q.gte('created_at', filters.since);
    if (filters.until) q = q.lt('created_at', filters.until);

    const limit = Math.min(filters.limit ?? 50, 200);
    // M3: cap the maximum offset so callers can't punch through enormous
    // page numbers and force the DB into a deep-offset scan.
    const MAX_OFFSET = 10_000;
    const offset = Math.min(MAX_OFFSET, Math.max(0, filters.offset ?? 0));
    q = q.range(offset, offset + limit - 1);

    const { data, error } = await q;
    if (error) throw new ServiceError('internal_error', error.message);

    // Batch-fetch picker + driver display names for the IDs that
    // actually appear on this page. PostgREST embeds (`picker:...`,
    // `driver:...`) generate LATERAL joins that cost a lookup PER ROW
    // even when the FK is NULL — most order rows have NO picker yet
    // and NO driver, so the join cost was pure waste. One indexed
    // batch query on user_profiles.id is faster than 100 LATERAL hits.
    const rows = data ?? [];
    const assignedIds = new Set<string>();
    for (const row of rows) {
      const r = row as Record<string, unknown>;
      const pid = r.assigned_picker_id as string | null | undefined;
      const did = r.assigned_delivery_user_id as string | null | undefined;
      if (pid) assignedIds.add(pid);
      if (did) assignedIds.add(did);
    }
    type ProfileRow = { id: string; full_name: string | null; email: string | null };
    const profilesById = new Map<string, ProfileRow>();
    if (assignedIds.size > 0) {
      // Batched: a page with no `limit` carries every order, so two ids per
      // row have no ceiling.
      const ctx = this.ctx;
      const profs = await fetchAllRowsByIds<ProfileRow>(
        [...assignedIds],
        (batch) => (from, to) =>
          ctx.supabase
            .from('user_profiles')
            .select('id, full_name, email')
            .in('id', batch)
            .order('id')
            .range(from, to),
      );
      for (const p of profs) {
        profilesById.set(p.id, p);
      }
    }

    // Returns RX-2: the Exchange chip's RMA number and gate words, ONE batched
    // return_overview read for the page's replacement rows (none when the page
    // has no replacement), never one read per row.
    const chips = await loadOrderExchangeChips(
      this.ctx,
      rows.map((row) => {
        const r = row as Record<string, unknown>;
        return {
          id: r.id as string,
          replacementForReturnId: (r.replacement_for_return_id as string | null | undefined) ?? null,
        };
      }),
    );

    return rows.map((row) => {
      const r = row as Record<string, unknown>;
      const wh = r.warehouse as { name?: string } | { name?: string }[] | null;
      const warehouseName = Array.isArray(wh) ? (wh[0]?.name ?? null) : (wh?.name ?? null);
      const lines = (r.lines as Array<{ quantity_requested: number }> | null) ?? [];

      // Resolve the requester display from the embedded user_profiles
      // join when the row's own requester_name / requester_email cols
      // are null — internal in-app requests don't populate those at
      // create time (only public-link external requesters do).
      type ProfileShape = {
        full_name?: string | null;
        email?: string | null;
      };
      const flattenProfile = (field: unknown): ProfileShape | null => {
        if (!field) return null;
        return Array.isArray(field)
          ? ((field[0] as ProfileShape | undefined) ?? null)
          : (field as ProfileShape);
      };
      const reqProfile = flattenProfile(r.requester);
      const pickerId = (r.assigned_picker_id as string | null) ?? null;
      const driverId = (r.assigned_delivery_user_id as string | null) ?? null;
      const pickerProfile = pickerId ? (profilesById.get(pickerId) ?? null) : null;
      const driverProfile = driverId ? (profilesById.get(driverId) ?? null) : null;
      const requesterName =
        ((r.requester_name as string | null) ?? null) || reqProfile?.full_name?.trim() || null;
      const requesterEmail =
        ((r.requester_email as string | null) ?? null) || reqProfile?.email?.trim() || null;
      const displayProfile = (p: ProfileShape | null): string | null => {
        if (!p) return null;
        return p.full_name?.trim() || p.email?.trim() || null;
      };

      return {
        id: r.id as string,
        orderNumber: Number(r.order_number) || 0,
        status: r.status as OrderRequestStatus,
        warehouseId: r.warehouse_id as string,
        warehouseName,
        requesterUserId: (r.requester_user_id as string | null) ?? null,
        requesterEmail,
        requesterName,
        requesterOrgLabel: (r.requester_org_label as string | null) ?? null,
        requesterDeleted: isDeletedRequester({
          requesterUserId: (r.requester_user_id as string | null) ?? null,
          requesterEmail: (r.requester_email as string | null) ?? null,
        }),
        source: r.source as OrderRequestSource,
        lineCount: lines.length,
        totalQuantity: lines.reduce((s, l) => s + (Number(l.quantity_requested) || 0), 0),
        notes: (r.notes as string | null) ?? null,
        createdAt: r.created_at as string,
        updatedAt: r.updated_at as string,
        approvedAt: (r.approved_at as string | null) ?? null,
        deliveredAt: (r.delivered_at as string | null) ?? null,
        inTransitAt: (r.in_transit_at as string | null | undefined) ?? null,
        fulfillmentType: (r.fulfillment_type as 'pickup' | 'delivery' | null) ?? 'pickup',
        assignedPickerId: (r.assigned_picker_id as string | null) ?? null,
        assignedPickerName: displayProfile(pickerProfile),
        assignedDeliveryUserId: (r.assigned_delivery_user_id as string | null) ?? null,
        assignedDeliveryUserName: displayProfile(driverProfile),
        replacementForReturnId: (r.replacement_for_return_id as string | null | undefined) ?? null,
        exchange: chips.get(r.id as string) ?? null,
      } satisfies OrderRequestSummary;
    });
  }

  async myRequests(): Promise<OrderRequestSummary[]> {
    return this.list({ requesterUserId: this.ctx.userId });
  }

  /**
   * Flattened order-history rows for CSV export. Org-scoped (via the
   * RLS-bound client + the explicit organization_id filter) and honoring
   * the same dimensions the orders list filters on: status, created-at
   * date range, delivery charter, and fulfillment type.
   *
   * Unlike list() this is NOT paginated for the UI — it pulls up to
   * `cap` rows so a single export captures the whole filtered set. The
   * caller (the export.csv route) clamps `cap` and signals truncation in
   * the body when the cap is hit.
   *
   * Computes line count, total requested qty, and total cost (sum of
   * quantity_requested × unit_cost_at_request across the order's lines)
   * so the CSV can carry order-level totals without a second round trip.
   */
  async exportRows(
    filters: {
      status?: OrderRequestStatus | OrderRequestStatus[];
      requesterUserId?: string;
      warehouseId?: string;
      deliveryCharterId?: string;
      fulfillmentType?: 'pickup' | 'delivery';
      since?: string;
      until?: string;
      cap?: number;
    } = {},
  ): Promise<{ rows: OrderExportRow[]; total: number }> {
    assertModuleEnabled(this.ctx, 'orders');

    const cap = Math.min(Math.max(1, filters.cap ?? 10_000), 50_000);

    // PostgREST clamps any single response to `[api] max_rows` (1000;
    // supabase/config.toml:10, also the hosted default). A naive
    // `.range(0, cap-1)` therefore SILENTLY returns only the newest 1000
    // rows for any org with >1000 matching orders — the same head-of-line
    // truncation class migration 0148 fixed for the connector drainer.
    // So we paginate in <=PAGE_SIZE batches with .range(), looping until
    // we've assembled every filtered row up to `cap`. The first page
    // carries the exact `count`, which we use both to size the loop and
    // to report the true total back to the caller (for the truncation
    // sentinel). PAGE_SIZE is kept <= the Data-API max_rows so each page
    // is returned in full.
    const PAGE_SIZE = 1000;

    const rawRows: Record<string, unknown>[] = [];
    let total = 0;
    let offset = 0;
    while (offset < cap) {
      const pageEnd = Math.min(offset + PAGE_SIZE, cap) - 1;
      let q = this.ctx.supabase
        .from('order_requests')
        .select(
          `id, status, warehouse_id, requester_user_id, requester_email,
           requester_name, requester_org_label, source, notes,
           created_at, updated_at, approved_at, delivered_at, completed_at,
           fulfillment_type, delivery_charter_id,
           warehouse:warehouses!warehouse_id (name),
           charter:charters!delivery_charter_id (name, code),
           lines:order_request_lines (quantity_requested, unit_cost_at_request),
           requester:user_profiles!requester_user_id (full_name, email),
           replacement_return:returns!order_requests_replacement_return_fkey (return_number)`,
          // Only the first page needs the exact count — it's stable across
          // the loop and re-counting each page would be wasted work.
          offset === 0 ? { count: 'exact' } : undefined,
        )
        .eq('organization_id', this.ctx.organizationId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false });

      if (filters.status) {
        const arr = Array.isArray(filters.status) ? filters.status : [filters.status];
        // in-list-bound: order statuses are a fixed enum of a dozen values
        q = q.in('status', arr);
      } else {
        // Same anti-spam exclusion as list(): hide public-submit limbo rows
        // unless a caller explicitly asks for them.
        q = q.neq('status', 'pending_confirmation');
      }
      if (filters.requesterUserId) q = q.eq('requester_user_id', filters.requesterUserId);
      if (filters.warehouseId) q = q.eq('warehouse_id', filters.warehouseId);
      if (filters.deliveryCharterId) q = q.eq('delivery_charter_id', filters.deliveryCharterId);
      if (filters.fulfillmentType) q = q.eq('fulfillment_type', filters.fulfillmentType);
      if (filters.since) q = q.gte('created_at', filters.since);
      if (filters.until) q = q.lt('created_at', filters.until);

      q = q.range(offset, pageEnd);

      const { data, error, count } = await q;
      if (error) throw new ServiceError('internal_error', error.message);
      if (offset === 0) total = count ?? 0;

      const page = (data ?? []) as Record<string, unknown>[];
      for (const r of page) rawRows.push(r);

      // Stop when the DB returned a short page (no more rows) or we've
      // pulled everything the exact count promised. Without the short-page
      // guard a count that lags behind a concurrent delete could loop us
      // into an empty fetch.
      if (page.length < pageEnd - offset + 1) break;
      if (total > 0 && rawRows.length >= Math.min(total, cap)) break;
      offset += PAGE_SIZE;
    }

    const rows = rawRows.map((r): OrderExportRow => {
      const flatten = <T>(field: unknown): T | null =>
        Array.isArray(field) ? ((field[0] as T | undefined) ?? null) : ((field as T) ?? null);
      const wh = flatten<{ name?: string | null }>(r.warehouse);
      const ch = flatten<{ name?: string | null; code?: string | null }>(r.charter);
      const reqProfile = flatten<{ full_name?: string | null; email?: string | null }>(r.requester);
      const replacementReturn = flatten<{ return_number?: string | null }>(r.replacement_return);
      const lines =
        (r.lines as Array<{ quantity_requested: number; unit_cost_at_request: number }> | null) ??
        [];

      const requesterName =
        ((r.requester_name as string | null) ?? null) || reqProfile?.full_name?.trim() || null;
      const requesterEmail =
        ((r.requester_email as string | null) ?? null) || reqProfile?.email?.trim() || null;
      // Charter/destination: real charter when set, otherwise the warehouse
      // (pickup orders have no charter — they're collected at the warehouse).
      const charterName = ch?.name ?? null;
      const charterLabel = charterName
        ? ch?.code
          ? `${charterName} (${ch.code})`
          : charterName
        : null;

      return {
        id: r.id as string,
        status: r.status as OrderRequestStatus,
        requesterName,
        requesterEmail,
        requesterOrgLabel: (r.requester_org_label as string | null) ?? null,
        requesterDeleted: isDeletedRequester({
          requesterUserId: (r.requester_user_id as string | null) ?? null,
          requesterEmail: (r.requester_email as string | null) ?? null,
        }),
        warehouseName: wh?.name ?? null,
        charterLabel,
        fulfillmentType: (r.fulfillment_type as 'pickup' | 'delivery' | null) ?? 'pickup',
        source: r.source as OrderRequestSource,
        lineCount: lines.length,
        totalQuantity: lines.reduce((s, l) => s + (Number(l.quantity_requested) || 0), 0),
        totalCost: lines.reduce(
          (s, l) => s + (Number(l.quantity_requested) || 0) * (Number(l.unit_cost_at_request) || 0),
          0,
        ),
        notes: (r.notes as string | null) ?? null,
        createdAt: r.created_at as string,
        approvedAt: (r.approved_at as string | null) ?? null,
        completedAt:
          ((r.completed_at as string | null) ?? null) ||
          ((r.delivered_at as string | null) ?? null),
        replacementForReturnNumber: replacementReturn?.return_number ?? null,
      };
    });

    // `total` is the EXACT count from the first page (the real number of
    // matching rows, which may exceed `cap`). The route uses
    // `total > rows.length` to decide whether to print a truncation
    // sentinel; with batching, rows.length now reaches min(total, cap)
    // rather than being silently clipped to 1000.
    return { rows, total: total || rows.length };
  }

  /**
   * The pending requests this caller could approve or deny: the Overview's
   * "N order requests awaiting your approval" (B11), and the briefing's
   * approvals line (docket S36). approve() and deny() ask orders:approve,
   * then write access to the request's warehouse (requireWarehouseAccess
   * 'write', assertWarehouseAccess's rule), so this counts by the same two:
   *   - without orders:approve, or a viewer (the app refuses every write for a
   *     viewer, whatever their warehouses): none, and nothing is read;
   *   - an owner, admin or manager (every warehouse by role, so no access is
   *     read), or a member with the all-warehouses flag: every pending request
   *     in the organization;
   *   - anyone else: those in the warehouses they are assigned to. None when
   *     they have none, or when their access could not be read (that answer
   *     lists no warehouse, and approve() then refuses too).
   * The daily briefing's owner-role system context gets the organization's
   * count. getWarehouseAccess is request-cached, so on the Overview this
   * shares the read the overdue purchase order count makes. The Orders module
   * and the MFA step-up are the caller's to ask. A failed count read throws.
   */
  async approvablePendingCount(): Promise<number> {
    if (this.ctx.role === 'viewer' || !can(this.ctx, 'orders:approve')) return 0;
    let warehouseIds: string[] | null = null;
    if (!roleSeesEveryWarehouse(this.ctx.role)) {
      const access = await getWarehouseAccess(this.ctx);
      if (!access.hasAllAccess) {
        if (access.writableIds.length === 0) return 0;
        warehouseIds = access.writableIds;
      }
    }
    let query = this.ctx.supabase
      .from('order_requests')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', this.ctx.organizationId)
      .eq('status', 'pending_approval');
    if (warehouseIds) {
      // in-list-bound: the caller's assigned warehouses (an org's handful of sites)
      query = query.in('warehouse_id', warehouseIds);
    }
    const { count, error } = await query;
    if (error) throw new ServiceError('internal_error', error.message);
    return count ?? 0;
  }

  /**
   * Orders that have reached the signable stage but not yet been signed, that
   * this caller could hand over. Powers the dashboard "N orders waiting for
   * signature" attention card.
   *
   * staged_for_pickup → waiting on the customer to come in and sign.
   * in_transit         → out for delivery, waiting for sign-on-arrival.
   *
   * Counted by the hand-over rule (server/lib/order-secrets handOverAllowed,
   * the sign route's member path), so the card never counts an order its
   * reader cannot complete (B72):
   *   - an approver (orders:approve) of manager rank: the organization's,
   *     and no access is read;
   *   - any other approver who is not a viewer: those in the warehouses they
   *     can write to (every warehouse with the all-warehouses flag; an order
   *     with no warehouse is in none), and those they are the assigned driver
   *     of;
   *   - anyone else, a viewer granted orders:approve included: only those
   *     they are the assigned driver of.
   * Access that could not be read lists no warehouse (getWarehouseAccess), so
   * that caller is counted only what they drive, as the rule then allows. The
   * Orders module is the caller's to ask. A failed count read throws, as
   * approvablePendingCount()'s does.
   */
  async awaitingSignatureCount(): Promise<number> {
    const approves = can(this.ctx, 'orders:approve') && this.ctx.role !== 'viewer';
    // null: every waiting order; 'any': every one with a warehouse; else these.
    let warehouses: readonly string[] | 'any' | null = null;
    if (!approves) {
      warehouses = [];
    } else if (!isManagerOrAbove(this.ctx.role)) {
      const access = await getWarehouseAccess(this.ctx);
      warehouses = access.hasAllAccess ? 'any' : access.writableIds;
    }
    let query = this.ctx.supabase
      .from('order_requests')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', this.ctx.organizationId)
      .in('status', ['staged_for_pickup', 'in_transit']);
    // The caller's own id and assigned warehouses (uuids), never typed input.
    const driver = `assigned_delivery_user_id.eq.${this.ctx.userId}`;
    if (warehouses === 'any') {
      query = query.or(`${driver},warehouse_id.not.is.null`);
    } else if (warehouses && warehouses.length === 0) {
      query = query.eq('assigned_delivery_user_id', this.ctx.userId);
    } else if (warehouses) {
      // in-list-bound: the caller's assigned warehouses (an org's handful of sites)
      query = query.or(`${driver},warehouse_id.in.(${warehouses.join(',')})`);
    }
    const { count, error } = await query;
    if (error) throw new ServiceError('internal_error', error.message);
    return count ?? 0;
  }

  /**
   * An order's number, for a link back to it (F2-3: the chip over a Staging
   * list filtered to an order's items, "Showing items from SO-000123 · Show
   * all · Back to the order"). One narrow read as the viewer (every member can
   * read the org's orders), org-filtered, run beside the worklist read so the
   * page gains no serial round trip.
   *
   * Also answers the order's warehouse: the list is narrowed to it (core
   * stagingRowsForOrderWarehouse), since only that warehouse's Staging (and
   * warehouse-less locations) can unblock the order's pick.
   *
   * NEVER THROWS (pattern #1, a chip must not take the page down):
   *   ok         the order, its number (null for an order without one) and
   *              its warehouse;
   *   not_found  no such order here, the orders module is off, or the id is
   *              not a uuid: nothing to go back to, so no link;
   *   failed     the read failed (reported): the order likely exists, so the
   *              link stays and only its number is unknown.
   */
  async orderLinkLabel(
    id: string,
  ): Promise<
    | { state: 'ok'; id: string; orderNumber: string | null; warehouseId: string | null }
    | { state: 'not_found' }
    | { state: 'failed' }
  > {
    if (!isModuleEnabled(this.ctx, 'orders')) return { state: 'not_found' };
    const orderId = typeof id === 'string' ? id.trim().toLowerCase() : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(orderId)) {
      return { state: 'not_found' };
    }
    try {
      const { data, error } = await this.ctx.supabase
        .from('order_requests')
        .select('id, order_number, warehouse_id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', orderId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) return { state: 'not_found' };
      const row = data as { id: string; order_number: number | null; warehouse_id: string | null };
      return {
        state: 'ok',
        id: row.id,
        orderNumber: formatOrderNumber(row.order_number),
        warehouseId: row.warehouse_id ?? null,
      };
    } catch (e) {
      void reportSrvError(e, { tag: 'orders.link_label_failed', level: 'warning' });
      return { state: 'failed' };
    }
  }

  async get(id: string): Promise<OrderRequestDetail> {
    assertModuleEnabled(this.ctx, 'orders');
    const { data: header, error: hErr } = await this.ctx.supabase
      .from('order_requests')
      .select('*')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (hErr) throw new ServiceError('internal_error', hErr.message);
    if (!header) throw new ServiceError('not_found', 'Order request not found');

    // M6: lines, reservations, and warehouse name are independent reads —
    // fan them out concurrently to shave a round-trip off the detail page.
    //
    // The requester and picker profiles join them: they need only the header
    // (requester_user_id, assigned_picker_id), but were read after this batch
    // had answered, one more Supabase level on every open of an order (lab
    // trace 2026-09-22: 7 serial waves on the order page). Started here, a
    // rejection is observed at once and surfaced where it is awaited below.
    const hdr = header as OrderRequestRow;
    const profilesRead = Promise.all([
      // Resolve the requester identity ONCE from user_profiles (only for
      // internal self-submit orders, which carry a `requester_user_id` and
      // NULL name/email columns). On-behalf-of + public-link orders instead
      // carry the free-text name/email and no `requester_user_id`.
      hdr.requester_user_id ? this.lookupUserProfile(hdr.requester_user_id) : Promise.resolve(null),
      // Picker who CLAIMED this order — pre-printed on the pick slip's
      // PICKER NAME line. Null when unclaimed (see OrderRequestDetail doc).
      hdr.assigned_picker_id ? this.lookupUserProfile(hdr.assigned_picker_id) : Promise.resolve(null),
    ]);
    profilesRead.catch(() => {});
    // Returns RX-2: an exchange replacement's block (banner, gate, release,
    // the slips' and the driver's lines), read beside the lines. The database
    // enforces every rule it words, so a failed read only loses the words.
    const replacementRead: Promise<OrderReplacementInfo | null> = hdr.replacement_for_return_id
      ? loadReplacementInfo(this.ctx, hdr).catch((err: unknown) => {
          void reportSrvError(err instanceof Error ? err : new Error(String(err)), {
            tag: 'order-requests.get.replacement',
            level: 'warning',
            extra: { orderId: id },
          });
          return null;
        })
      : Promise.resolve(null);
    const [linesRes, rsRes, whRes] = await Promise.all([
      this.ctx.supabase
        .from('order_request_lines')
        .select(
          // `created_at` is NOT decoration: pickSlipStale below compares it
          // against pick_slip_generated_at. It used to be missing from this
          // select (and from the flattening step), so the predicate read
          // `undefined` on every line and the "items were added after the pick
          // slip was printed" banner never rendered for anyone — bug-pattern #5,
          // filtering on a column the query did not ask for.
          `id, order_request_id, item_id, quantity_requested,
           quantity_fulfilled, quantity_picked, returned_quantity, unit_cost_at_request, notes,
           created_at,
           item:inventory_items!item_id (
             id, name, sku, quantity_on_hand, barcode, model_number, item_type, custom_fields, tracking_type,
             charter_id, charter:charters!charter_id ( name, code )
           )`,
        )
        .eq('order_request_id', id)
        // (created_at, id): the order readiness numbers the lines in and the
        // phone lists them in. Unordered, Postgres returned an edited line
        // after its siblings, so the page's rows moved after a pick save and
        // no longer matched the phone (or the pick slip from a moment before).
        .order('created_at', { ascending: true })
        .order('id', { ascending: true }),
      this.ctx.supabase
        .from('stock_reservations')
        .select('id, item_id, warehouse_id, quantity, created_at')
        .eq('order_request_id', id)
        .is('released_at', null),
      this.ctx.supabase
        .from('warehouses')
        .select('name')
        .eq('id', (header as OrderRequestRow).warehouse_id)
        .maybeSingle(),
    ]);
    const { data: lines, error: lErr } = linesRes;
    if (lErr) throw new ServiceError('internal_error', lErr.message);

    type RawCharter = { name: string | null; code: string | null };
    type RawItem = {
      id: string;
      name: string;
      sku: string;
      quantity_on_hand: number;
      barcode: string | null;
      model_number: string | null;
      item_type: string | null;
      custom_fields: Record<string, unknown> | null;
      tracking_type: string | null;
      charter_id: string | null;
      charter: RawCharter | RawCharter[] | null;
    };
    const flatLines: OrderRequestLineWithItem[] = (lines ?? []).map((row) => {
      const r = row as Record<string, unknown>;
      const itemField = r.item as RawItem | RawItem[] | null;
      const rawItem = Array.isArray(itemField) ? (itemField[0] ?? null) : (itemField ?? null);
      // Flatten the charter embed (object-or-array from PostgREST) onto the item.
      const item = rawItem
        ? (() => {
            const c = Array.isArray(rawItem.charter)
              ? (rawItem.charter[0] ?? null)
              : (rawItem.charter ?? null);
            const { charter: _charter, ...rest } = rawItem;
            return {
              ...rest,
              charter_id: rawItem.charter_id ?? null,
              charter_name: c?.name ?? null,
              charter_code: c?.code ?? null,
            };
          })()
        : null;
      const rawPicked = r.quantity_picked as number | null | undefined;
      return {
        id: r.id as string,
        order_request_id: r.order_request_id as string,
        item_id: r.item_id as string,
        quantity_requested: Number(r.quantity_requested) || 0,
        quantity_fulfilled: Number(r.quantity_fulfilled) || 0,
        quantity_picked: rawPicked === null || rawPicked === undefined ? null : Number(rawPicked),
        returned_quantity: Number(r.returned_quantity) || 0,
        unit_cost_at_request: Number(r.unit_cost_at_request) || 0,
        notes: (r.notes as string | null) ?? null,
        created_at: (r.created_at as string | null) ?? null,
        item,
      };
    });

    // A failed reservations read used to render as "nothing reserved" (and a
    // failed warehouse read as no warehouse name) on the detail page a manager
    // decides from. Fail the read instead of showing a wrong picture.
    const { data: rs, error: rsErr } = rsRes;
    if (rsErr) throw new ServiceError('internal_error', rsErr.message);
    const { data: wh, error: whErr } = whRes;
    if (whErr) throw new ServiceError('internal_error', whErr.message);

    const h = header as OrderRequestRow;

    // Requester and picker profiles: started with the batch above.
    const [profile, pickerProfile] = await profilesRead;
    const replacement = await replacementRead;

    // Resolved name/email safe for a name cell — SAME fallback the list()
    // path uses: free-text column wins, else the joined profile, else null.
    //
    // Through core's `resolveRequesterIdentity` rather than spelled out here,
    // because mobile's delivery-request mapping had to make the same choice and
    // spelled it `??`, where an EMPTY-STRING column counts as present and wins.
    // The same order then named a reachable contact in web's delivery request
    // and no contact at all in the phone's. One function, one operator, both
    // surfaces. (Core additionally trims the column side, which web did not;
    // 0 of 103 prod rows are affected, and the draft builder already collapsed
    // whitespace downstream.)
    const requesterName = resolveRequesterIdentity(
      h.requester_name as string | null,
      profile?.fullName,
    );
    const requesterEmail = resolveRequesterIdentity(
      h.requester_email as string | null,
      profile?.email,
    );

    // requesterDisplay is the on-screen label WITH the " · org_label"
    // suffix for external requesters — unchanged behavior, just now
    // derived from the single profile lookup above.
    const profileDisplay = profile
      ? profile.fullName?.trim() || profile.email?.trim() || null
      : null;
    // A requester who deleted their account (0388) leaves no requester id and,
    // on the rows that never held one, no email: "Deleted user" rather than
    // "External requester", inferred from the raw columns (core).
    const requesterDisplay = h.requester_user_id
      ? (profileDisplay ?? '(team member)')
      : `${
          h.requester_name ??
          (isDeletedRequester({
            requesterUserId: (h.requester_user_id as string | null) ?? null,
            requesterEmail: (h.requester_email as string | null) ?? null,
          })
            ? DELETED_REQUESTER_LABEL
            : 'External requester')
        }${h.requester_org_label ? ' · ' + h.requester_org_label : ''}`;

    return {
      request: h,
      lines: flatLines,
      reservations: (rs ?? []) as ActiveReservation[],
      warehouseName: (wh?.name as string | null) ?? null,
      requesterDisplay,
      requesterName,
      requesterEmail,
      assignedPickerName: pickerProfile
        ? pickerProfile.fullName?.trim() || pickerProfile.email?.trim() || null
        : null,
      // Any line created after the slip was printed makes that slip stale.
      // Compared as instants, not strings: PostgREST can hand back either
      // "+00:00" or "Z" offsets and a lexicographic ">" would mis-order the
      // two spellings of the same moment.
      pickSlipStale: (() => {
        const printedAt = h.pick_slip_generated_at as string | null;
        if (printedAt == null) return false;
        const printed = Date.parse(printedAt);
        if (Number.isNaN(printed)) return false;
        return flatLines.some((l) => {
          if (l.created_at == null) return false;
          const created = Date.parse(l.created_at);
          return !Number.isNaN(created) && created > printed;
        });
      })(),
      // Returns RX-2 review fix P5: what the replacement holds decides its
      // gate words (the reservations read above, no second read).
      replacement: replacement ? withReplacementHeld(replacement, (rs ?? []) as Array<{ quantity: number }>) : null,
    };
  }

  private async lookupUserProfile(
    userId: string,
  ): Promise<{ fullName: string | null; email: string | null } | null> {
    const { data } = await this.ctx.supabase
      .from('user_profiles')
      .select('full_name, email')
      .eq('id', userId)
      .maybeSingle();
    if (!data) return null;
    return {
      fullName: (data.full_name as string | null) ?? null,
      email: (data.email as string | null) ?? null,
    };
  }

  // ── Write — requester actions ───────────────────────────────────

  /**
   * The items an order's lines name, for create() and addLines() to validate
   * (in-org, in the order's warehouse, received, not a rental item, not a
   * kit's pre-assembled stock). Batched through
   * fetchAllRowsByIds: an order's lines have no cap, and one `.in()` past
   * ~215 ids fails (414 locally, "fetch failed" in production). Throws on a
   * failed batch, so a line is never rejected as "not found" because its
   * read failed.
   */
  private readOrderItems(itemIds: string[]): Promise<
    Array<{
      id: string;
      name: string;
      warehouse_id: string | null;
      unit_cost: number;
      awaiting_first_receipt: boolean;
      is_rental: boolean;
      is_bundle: boolean | null;
      /** 0413: false = hidden from new ordering (Manage order items). */
      order_catalog_visible: boolean;
    }>
  > {
    const ctx = this.ctx;
    return fetchAllRowsByIds(
      itemIds,
      (batch) => (from, to) =>
        ctx.supabase
          .from('inventory_items')
          .select(
            'id, name, warehouse_id, unit_cost, awaiting_first_receipt, is_rental, is_bundle, order_catalog_visible',
          )
          .eq('organization_id', ctx.organizationId)
          .in('id', batch)
          .order('id')
          .range(from, to),
    );
  }

  /**
   * Place an order request: the one create path, for the web action and the
   * phone's POST /api/v1/orders alike (phone ordering PO-2, migration 0391).
   *
   * Order: the Orders module, orders:request (with the MFA step-up), the body
   * read with core's schema (`.strict()`, core's words), the needed-by wall
   * clock converted to an instant in the ORGANIZATION's zone (a failed zone
   * read is refused before the call: converting in a guessed zone would store
   * a wrong instant), then place_order_request. The body's placerUserId is
   * passed through unchanged, never replaced by the session's: the database
   * compares it with auth.uid() before it looks at the key, so a pending send
   * another account left on a shared browser is never placed under this one.
   *
   * The database decides the rest under the key's lock, and answers a resend
   * from the record before any rule that changes with time: a replay returns
   * the first order, a recorded refusal is thrown as a final refusal
   * (details.settled), a withdrawn key is submission_withdrawn. The tail (the
   * audit entry with the surface and the kits, the "received" email, the
   * order.created event) runs only for a NEW order, never for a replay; the
   * in-app "New order request" notification is the insert trigger's.
   */
  async create(input: PlaceOrderInput): Promise<OrderPlaceAnswer> {
    // First: every gate below is this organization's, so none of them speaks
    // for a page opened in another one.
    if (
      input.expectedOrganizationId !== undefined &&
      !this.isOwnOrganization(input.expectedOrganizationId)
    ) {
      throw orderOrganizationChangedError(ORDER_ORGANIZATION_CHANGED_COPY);
    }
    if (!isModuleEnabled(this.ctx, 'orders')) {
      throw new ServiceError('module_disabled', ORDER_MODULE_DISABLED_COPY, { reason: 'module_disabled' });
    }
    // Refused in core's words with a reason the screens switch on, not the
    // generic "Missing permission". The MFA step-up stays assertPermission's,
    // which words it for the step-up prompt (reason aal2_required or
    // mfa_required); it runs first, as everywhere.
    if (!(this.ctx.mfaRequired && !this.ctx.mfaSatisfied) && !can(this.ctx, 'orders:request')) {
      throw new ServiceError('forbidden', ORDER_PERMISSION_COPY, { reason: 'permission' });
    }
    assertPermission(this.ctx, 'orders:request');

    const parsed = parseOrderCreateRequest(input.body);
    if (!parsed.ok) {
      const { reason, field, message } = parsed.refusal;
      throw new ServiceError('validation_error', message, { reason, ...(field ? { field } : {}) });
    }
    const body = parsed.value;

    let neededBy: string | null = null;
    if (body.neededByLocal !== null) {
      const timeZone = await this.readOrgTimeZoneForOrder();
      const ms = wallClockToInstant(body.neededByLocal, timeZone);
      if (ms === null) {
        throw new ServiceError('validation_error', ORDER_NEEDED_BY_INVALID_TIME_COPY, {
          reason: 'needed_by_invalid_time',
        });
      }
      neededBy = new Date(ms).toISOString();
    }

    const { data, error } = await this.ctx.supabase.rpc('place_order_request', {
      p_request: {
        organization_id: this.ctx.organizationId,
        placer_user_id: body.placerUserId,
        surface: input.surface,
        warehouse_id: body.warehouseId,
        fulfillment_type: body.fulfillmentType,
        delivery_charter_id: body.deliveryCharterId,
        on_behalf_name: body.onBehalfOf?.name ?? null,
        on_behalf_email: body.onBehalfOf?.email ?? null,
        notes: body.notes,
        needed_by: neededBy,
        lines: body.lines.map((l) => ({ item_id: l.itemId, quantity: l.quantity })),
      },
      p_key: body.idempotencyKey,
    });
    if (error) throw orderSubmissionRpcError('place_order_request', error);

    const answer = (data && typeof data === 'object' && !Array.isArray(data) ? data : {}) as Record<
      string,
      unknown
    >;
    if (answer.outcome === 'withdrawn') throw orderSubmissionWithdrawnError();
    if (answer.outcome === 'refused') {
      throw orderRecordedRefusalError(
        answer.refusal as { reason?: unknown; detail?: unknown } | null,
        answer.replay === true,
      );
    }
    if (answer.outcome !== 'placed' || typeof answer.replay !== 'boolean') {
      throw new ServiceError('internal_error', 'place_order_request returned an unknown answer', {
        reason: 'failed',
      });
    }
    let order: OrderSummary;
    try {
      order = orderSummaryFromRpc(answer.order);
    } catch (e) {
      throw new ServiceError(
        'internal_error',
        `place_order_request returned an unreadable order: ${e instanceof Error ? e.message : String(e)}`,
        { reason: 'failed' },
      );
    }
    const replay = answer.replay;

    if (!replay) {
      await audit(
        {
          event: 'order_request.created',
          entityType: 'order_request',
          entityId: order.id,
          after: {
            lineCount: order.lineCount,
            warehouseId: order.warehouseId,
            surface: input.surface,
            ...(body.kits && body.kits.length > 0 ? { kits: body.kits } : {}),
          },
        },
        this.ctx,
      );
      // The email needs the whole row; it is read after the answer, as tail
      // work (the answer itself carries only the summary).
      const orderId = order.id;
      defer(async () => {
        const { data: row } = await this.ctx.supabase
          .from('order_requests')
          .select('*')
          .eq('organization_id', this.ctx.organizationId)
          .eq('id', orderId)
          .maybeSingle();
        if (row) await this.notifyEmail(row as OrderRequestRow, 'submitted');
      });
      // Fan out to configured webhooks / Slack / Teams (best-effort, no-op when
      // the org has no endpoints; cron backstops delivery).
      defer(() =>
        dispatchEvent(this.ctx.organizationId, 'order.created', {
          id: order.id,
          orderNumber: formatOrderNumber(order.orderNumber) ?? order.id.slice(0, 8).toUpperCase(),
          requester: order.requestedFor.self ? null : order.requestedFor.name,
          lineCount: order.lineCount,
        }),
      );
    }
    return { organizationId: this.ctx.organizationId, replay, order };
  }

  /**
   * The organization's zone for a needed-by. A member can always read their
   * own organization's row; a failed or empty read is refused as
   * timezone_unreadable (retryable), never converted in a guessed zone.
   */
  private async readOrgTimeZoneForOrder(): Promise<string> {
    const { data, error } = await this.ctx.supabase
      .from('organizations')
      .select('timezone')
      .eq('id', this.ctx.organizationId)
      .maybeSingle();
    if (error || !data) {
      if (error) {
        void reportSrvError(new Error(error.message), {
          tag: 'orders.place_timezone',
          organizationId: this.ctx.organizationId,
        });
      }
      throw new ServiceError('conflict', ORDER_TIMEZONE_UNREADABLE_COPY, {
        reason: 'timezone_unreadable',
        retryable: true,
      });
    }
    return resolveOrgTimezone((data as { timezone: string | null }).timezone);
  }

  /** The organization this service answers for (the web action and the
   *  routes stamp it on every refusal they return, so a client drops an
   *  answer for a workspace it has left). */
  get organizationId(): string {
    return this.ctx.organizationId;
  }

  private isOwnOrganization(organizationId: string): boolean {
    return organizationId.toLowerCase() === this.ctx.organizationId.toLowerCase();
  }

  /** OrderSubmissionScope's check: the organization first, then the account. */
  private assertSubmissionScope(scope: OrderSubmissionScope): void {
    if (scope.organizationId !== undefined && !this.isOwnOrganization(scope.organizationId)) {
      throw orderOrganizationChangedError(ORDER_ORGANIZATION_CHANGED_UNCONFIRMED_COPY);
    }
    if (
      scope.placerUserId !== undefined &&
      scope.placerUserId.toLowerCase() !== this.ctx.userId.toLowerCase()
    ) {
      throw new ServiceError('forbidden', ORDER_PLACER_MISMATCH_UNCONFIRMED_COPY, {
        reason: 'placer_mismatch',
      });
    }
  }

  /**
   * What happened to the caller's own submission key: none, placed (with the
   * order), refused (with the recorded refusal) or withdrawn. A read, no
   * lock: `none` means only that nothing has committed under the key yet,
   * never "not placed". Membership only (no module, permission or MFA gate:
   * settling your own key never depends on them; the function checks it).
   */
  async submissionStatus(
    key: string,
    scope: OrderSubmissionScope = {},
  ): Promise<OrderSubmissionStatus> {
    this.assertSubmissionScope(scope);
    const { data, error } = await this.ctx.supabase.rpc('order_submission_status', {
      p_org: this.ctx.organizationId,
      p_key: key,
    });
    if (error) throw orderSubmissionRpcError('order_submission_status', error);
    return submissionStatusFromRpc(this.ctx.organizationId, data);
  }

  /**
   * "Don't send it": settle the caller's own key for good, under the same
   * lock a placement takes, so the answer is final: withdrawn (the key can
   * never place), or the outcome already recorded (placed with the order,
   * refused). Membership only.
   */
  async withdrawSubmission(
    key: string,
    surface: 'web' | 'app',
    scope: OrderSubmissionScope = {},
  ): Promise<OrderSubmissionStatus> {
    this.assertSubmissionScope(scope);
    const { data, error } = await this.ctx.supabase.rpc('withdraw_order_submission', {
      p_org: this.ctx.organizationId,
      p_key: key,
      p_surface: surface,
    });
    if (error) throw orderSubmissionRpcError('withdraw_order_submission', error);
    return submissionStatusFromRpc(this.ctx.organizationId, data);
  }

  /**
   * The gate every LINE-LEVEL edit shares: add, change quantity, remove.
   *
   * It lives in one place on purpose. Add and edit diverging — e.g. an order you
   * can still add to but can't correct — is itself the bug the owner hit, so
   * all three callers load the header the same way, refuse on the same
   * shipped/closed statuses, and answer "who may touch this order?" identically.
   * Only the two user-facing sentences differ, because "add" and "remove" want
   * different next steps.
   *
   * Scoping the header read by organization_id is also what makes a foreign
   * line id a clean not_found instead of a cross-org read: callers look the
   * line up by (id, order_request_id) against THIS header.
   */
  private async loadEditableOrderHeader(
    id: string,
    copy: { inTransit: string; forbidden: string },
  ): Promise<{
    id: string;
    status: OrderRequestStatus;
    warehouse_id: string;
    requester_user_id: string | null;
    pick_slip_generated_at: string | null;
    order_number: number | null;
  }> {
    const { data: header, error: hErr } = await this.ctx.supabase
      .from('order_requests')
      .select('id, status, warehouse_id, requester_user_id, pick_slip_generated_at, order_number, replacement_for_return_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (hErr) throw new ServiceError('internal_error', hErr.message);
    if (!header) throw new ServiceError('not_found', 'Order not found');
    const h = header as {
      id: string;
      status: OrderRequestStatus;
      warehouse_id: string;
      requester_user_id: string | null;
      pick_slip_generated_at: string | null;
      order_number: number | null;
      replacement_for_return_id?: string | null;
    };

    // Returns RX-2: an exchange replacement's lines are fixed (0396's lines
    // guard refuses them for every API role); its items change only through
    // its RMA ("Change or cancel in RMA-..."). Refused here first, in core's
    // words, before any other rule.
    if (h.replacement_for_return_id) {
      throw new ServiceError('forbidden', RETURN_ERROR_WORDS.replacementLinesFixed, {
        reason: 'replacement_lines_fixed',
      });
    }

    // Ship gate — once it's out the door (or dead) the contents are final.
    const SHIPPED_OR_CLOSED: OrderRequestStatus[] = [
      'in_transit',
      'completed',
      'denied',
      'cancelled',
    ];
    if (SHIPPED_OR_CLOSED.includes(h.status)) {
      throw new ServiceError(
        'conflict',
        h.status === 'in_transit'
          ? copy.inTransit
          : `This order is ${h.status} and can no longer be changed.`,
      );
    }

    // Requester-or-approver. `orders:request` alone is NOT enough to change
    // someone else's order.
    const isRequester = h.requester_user_id != null && h.requester_user_id === this.ctx.userId;
    if (!isRequester && !can(this.ctx, 'orders:approve')) {
      throw new ServiceError('forbidden', copy.forbidden);
    }
    // Same warehouse gate create() applies, refused in the words every order
    // action uses (small fixes slice 2 review: this answered "User does not
    // have read access to warehouse <uuid>.").
    await this.assertOrderWarehouseAccess(h.warehouse_id, 'read');
    return h;
  }

  /**
   * Add line items to an EXISTING order — the "customer called back and wants
   * more" case (owner request 2026-07-22). Previously the only option was a
   * second order, because lines were frozen at create().
   *
   * Owner decisions:
   *  • Allowed ANY TIME BEFORE THE ORDER SHIPS — i.e. every status except
   *    in_transit / completed / denied / cancelled. Adding during
   *    picking/packing/staging is deliberately permitted; the already-printed
   *    pick slip is then stale, which `pickSlipStale` on the detail surfaces
   *    (derived from line.created_at > pick_slip_generated_at — no column
   *    needed, and it can never drift out of sync).
   *  • Allowed for the REQUESTER of the order, or anyone with orders:approve.
   *
   * Adding an item already on the order INCREMENTS that line rather than
   * creating a confusing duplicate row.
   *
   * HOLDS (F2-2). Holds are minted by approval (approve_order_request,
   * approve_partial) and resume only; generating or printing a pick slip
   * holds nothing. This comment used to say the slip "reserves" an added
   * line, and nothing did: ACE SO-60 and SO-77 and Demo Co SO-4 carried lines
   * added after approval that were never held, so the same units read as free
   * to every other order. Now, once the lines are written, an approver's add
   * at a hold status (approved, pick slip generated, picking) tops the order's
   * holds up (holdStock, hold_order_stock 0378) as far as free stock allows.
   * A requester who may not approve never creates a commitment: their line
   * stays "Not held" until an approver uses Hold available stock. The top-up
   * never fails the add: its outcome is returned as `hold` (null when none was
   * attempted) and a failure is reported.
   */
  async addLines(
    id: string,
    lines: Array<{ itemId: string; quantity: number }>,
  ): Promise<{ added: number; merged: number; pickSlipStale: boolean; hold: HoldOutcome | null }> {
    assertModuleEnabled(this.ctx, 'orders');
    // The authenticator answer first (mfaGateError, as assertPermission gives
    // it), for the requester and for an approver alike.
    if (this.ctx.mfaRequired && !this.ctx.mfaSatisfied) throw mfaGateError(this.ctx);
    if (lines.length === 0) {
      throw new ServiceError('validation_error', 'Pick at least one item to add.');
    }
    if (lines.length > ADD_LINES_MAX) {
      throw new ServiceError('validation_error', `Add up to ${ADD_LINES_MAX} items at a time.`);
    }
    for (const l of lines) {
      if (!Number.isFinite(l.quantity) || l.quantity <= 0) {
        throw new ServiceError('validation_error', 'Every added line needs a quantity above zero.');
      }
    }

    const copy = {
      inTransit: 'This order is already out for delivery — create a new order for the extra items.',
      forbidden: 'Only the requester or someone who can approve orders may add items to it.',
    };
    const h = await this.loadEditableOrderHeader(id, copy);

    // The friendly pre-check, exactly like create(): each item must exist
    // in-org, sit in THIS order's warehouse, not be an unreceived (expected)
    // phantom, a rental or a kit, and not be hidden from new ordering (0413).
    // It names the item in the person's own words; the database repeats every
    // check inside the write (add_order_request_lines), so nothing here is the
    // last word.
    const itemIds = [...new Set(lines.map((l) => l.itemId))];
    const items = await this.readOrderItems(itemIds);
    const itemMap = new Map(items.map((r) => [r.id, r]));
    for (const l of lines) {
      const it = itemMap.get(l.itemId);
      if (!it) throw new ServiceError('validation_error', `Item ${l.itemId} not found`);
      if (it.warehouse_id !== h.warehouse_id) {
        throw new ServiceError(
          'validation_error',
          `${it.name} isn't stocked at this order's warehouse.`,
        );
      }
      if (it.awaiting_first_receipt === true) {
        throw new ServiceError(
          'validation_error',
          `This item hasn't been received yet: ${it.name}. It can be ordered once its first stock arrives.`,
        );
      }
      if (it.is_rental === true) throw rentalItemNotOrderable(it.name);
      if (it.is_bundle === true) throw kitStockNotOrderable(it.name);
      if (it.order_catalog_visible === false) throw itemHiddenFromOrders(it.id, it.name);
    }

    // ONE TRANSACTION (0413). add_order_request_lines tops up the lines
    // already on the order (through _order_request_line_top_up) and inserts
    // the new ones as the caller, one item at a time in item-id order, with
    // the insert policy, both line guards and the ordering-visibility gate
    // firing inside each write. Any refusal rolls the whole change back, so a
    // refused or busy answer always means nothing was written. It used to be
    // separately committed service-role top-ups followed by an insert, which
    // could save part of a change and then refuse the rest (returns RX-3 fix
    // round 1 named this function as the later fix). Entries of one item are
    // summed by the database, as this method used to sum them.
    const { data, error } = await this.ctx.supabase.rpc('add_order_request_lines', {
      p_order_id: h.id,
      p_lines: lines.map((l) => ({ itemId: l.itemId, quantity: l.quantity })),
    });
    if (error) throw this.addLinesRefusal(error, itemMap, copy);
    const answer = parseAddLinesAnswer(data);
    // Fail CLOSED: an answer that does not say what was written is never
    // reported as a change.
    if (!answer) {
      throw new ServiceError('internal_error', 'add_order_request_lines answered an unexpected shape');
    }
    const added = answer.added.length;
    const merged = answer.merged.length;

    // A slip printed BEFORE this change no longer matches the order.
    const pickSlipStale = h.pick_slip_generated_at != null;

    const wanted = new Map<string, number>();
    for (const l of lines) wanted.set(l.itemId, (wanted.get(l.itemId) ?? 0) + l.quantity);
    await this.auditLinesAdded(h, itemMap, [...wanted.entries()], { added, merged });

    // After the lines are written (and audited): hold them, when an approver
    // added them at a hold status. Never undoes the add.
    const hold = await this.topUpHolds(h, 'lines_added');
    return { added, merged, pickSlipStale, hold };
  }

  /**
   * add_order_request_lines' refusal as the ServiceError Add items shows,
   * matched by the function's hint (never its message text), in the words of
   * the pre-checks above. The line guards' own sentences (0365) pass through;
   * a lock wait, timeout or deadlock is busy (nothing was written, so sending
   * again is safe); anything else is internal_error.
   */
  private addLinesRefusal(
    error: { message?: string | null; code?: string | null; hint?: string | null; details?: string | null },
    itemMap: Map<string, { name: string }>,
    copy: { inTransit: string; forbidden: string },
  ): ServiceError | ForbiddenError {
    const nameOf = (itemId: string | null | undefined) => (itemId ? itemMap.get(itemId)?.name : undefined);
    switch (error.hint) {
      case 'order_item_hidden': {
        const itemId = typeof error.details === 'string' ? error.details : null;
        return itemHiddenFromOrders(itemId, nameOf(itemId) ?? '');
      }
      case 'order_item_not_addable': {
        const d = notAddableDetail(error.details);
        const name = nameOf(d?.itemId);
        if (d && name) {
          switch (d.reason) {
            case 'other_warehouse':
              return new ServiceError('validation_error', `${name} isn't stocked at this order's warehouse.`);
            case 'awaiting_first_receipt':
              return new ServiceError(
                'validation_error',
                `This item hasn't been received yet: ${name}. It can be ordered once its first stock arrives.`,
              );
            case 'rental':
              return rentalItemNotOrderable(name);
            case 'kit':
              return kitStockNotOrderable(name);
            default:
              break;
          }
        }
        // Not found, deleted, or an item this caller did not read: the line
        // guard's own sentence, which names no item.
        return new ServiceError(
          'validation_error',
          'That item cannot be ordered: it is deleted, a rental item, or not received yet.',
        );
      }
      case 'order_lines_invalid':
        return new ServiceError(
          'validation_error',
          error.details === 'quantity'
            ? 'Every added line needs a whole quantity, and a line can have at most 10,000 units.'
            : `Pick between 1 and ${ADD_LINES_MAX} items to add.`,
        );
      case 'order_not_found':
        return new ServiceError('not_found', 'Order not found');
      case 'replacement_lines_fixed':
        return new ServiceError('forbidden', RETURN_ERROR_WORDS.replacementLinesFixed, {
          reason: 'replacement_lines_fixed',
        });
      case 'order_closed':
        return new ServiceError(
          'conflict',
          error.details === 'in_transit'
            ? copy.inTransit
            : `This order is ${error.details ?? 'closed'} and can no longer be changed.`,
        );
      case 'order_edit_forbidden':
        return new ServiceError('forbidden', copy.forbidden);
      case 'warehouse_read':
        return new ForbiddenError(ORDER_WAREHOUSE_WRITE_REFUSED_COPY);
      case 'module_disabled':
        return new ServiceError('module_disabled', moduleTurnedOffMessage('orders'));
      case 'unauthenticated':
        return new ServiceError('unauthenticated', 'Sign in again to change this order.');
      default:
        break;
    }
    return (
      orderGuardRefusal(error) ??
      orderBusyRefusal(error) ??
      new ServiceError('internal_error', error.message ?? 'add lines failed')
    );
  }

  /** The order's history row for Add items: what was added and topped up. */
  private async auditLinesAdded(
    h: { id: string; status: OrderRequestStatus; pick_slip_generated_at: string | null },
    itemMap: Map<string, { name: string }>,
    items: Array<[string, number]>,
    counts: { added: number; merged: number },
  ): Promise<void> {
    await audit(
      {
        event: 'order_request.lines_added',
        entityType: 'order_request',
        entityId: h.id,
        after: {
          added: counts.added,
          merged: counts.merged,
          items: items.map(([itemId, qty]) => ({
            itemId,
            name: itemMap.get(itemId)?.name ?? null,
            quantity: qty,
          })),
          statusWhenAdded: h.status,
          pickSlipStale: h.pick_slip_generated_at != null,
        },
      },
      this.ctx,
    );
  }

  /**
   * A rental line's refusal (order_line_rental, order_hold_rental) in its own
   * sentence, or null for any other error. Reads only when the hint matched,
   * as the caller (their own client, so their own visibility), and never
   * changes the refusal: a read that fails or finds nothing leaves the
   * sentence unnamed. The item is named only when its id is a line of THIS
   * order, with the name the order screen shows for that line; a replacement
   * order's lines come from its return, so its sentence says where to change
   * them.
   */
  private async rentalLineRefusal(
    orderId: string,
    error: { hint?: string | null; details?: string | null } | null | undefined,
  ): Promise<ServiceError | null> {
    if (!orderRentalHint(error)) return null;
    let replacement = false;
    let name: string | null = null;
    try {
      const { data } = await this.ctx.supabase
        .from('order_requests')
        .select('replacement_for_return_id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', orderId)
        .maybeSingle();
      replacement = !!(data as { replacement_for_return_id?: string | null } | null)?.replacement_for_return_id;
    } catch {
      replacement = false;
    }
    const itemId = orderRentalItemId(error);
    if (itemId) {
      try {
        const { data } = await this.ctx.supabase
          .from('order_request_lines')
          .select('item:inventory_items!item_id (name)')
          .eq('order_request_id', orderId)
          .eq('item_id', itemId)
          .limit(1)
          .maybeSingle();
        const item = (data as { item?: { name?: unknown } | { name?: unknown }[] | null } | null)?.item;
        name = cleanItemName((Array.isArray(item) ? item[0] : item)?.name);
      } catch {
        name = null;
      }
    }
    return orderRentalRefusal(error, replacement ? 'replacement' : 'order', name);
  }

  /**
   * Hold available stock for an order (F2-2): tops its holds up to what its
   * lines still owe, as far as free stock allows (hold_order_stock, 0378).
   * The manual "Hold available stock" (web and phone), and the automatic
   * top-up after an approver adds or raises a line.
   *
   * Gates: the orders module, orders:approve (the approve gate, MFA step-up
   * included), write access to the order's warehouse; the function repeats
   * all of them in its own body and adds the hold statuses. It never refuses
   * for want of stock: what it could not hold comes back in `stillShort`.
   * Quantities only for items the caller can read; any other item is held
   * the same and only counted (hiddenHeldItems, hiddenShortItems).
   * Audited (order.stock_held: what was held per item, no costs) and
   * broadcast only when it held something; a call that holds nothing changed
   * nothing. A fault (internal_error) on this manual path is reported with
   * its cause; the automatic top-up reports its own failures (topUpHolds).
   */
  async holdStock(id: string, trigger: HoldTrigger = 'manual'): Promise<HoldOrderStockResult> {
    try {
      return await this.holdStockIn(id, null, trigger);
    } catch (e) {
      // A refusal is the caller's answer. Anything else is a fault nobody
      // would otherwise hear of (the action and the route show only core's
      // "couldn't be held" sentence): report it with its cause.
      if (e instanceof ServiceError && e.code === 'internal_error') {
        void reportSrvError(holdFailureCause(e), {
          tag: 'orders.hold_failed',
          organizationId: this.ctx.organizationId,
          extra: { orderId: id, trigger, reason: 'failed', detail: e.internalDetail ?? null },
        });
      }
      throw e;
    }
  }

  /**
   * holdStock's body. `warehouseId` is the order's warehouse when the caller
   * has just read the order (a line edit), so the warehouse check needs no
   * second read of it; null reads it. The function re-checks write access to
   * the order's warehouse under its lock either way.
   */
  private async holdStockIn(
    id: string,
    warehouseId: string | null,
    trigger: HoldTrigger,
  ): Promise<HoldOrderStockResult> {
    assertModuleEnabled(this.ctx, 'orders');
    // Someone who may not approve orders is refused in core's words (the
    // sentence the function's own orders_approve refusal gets), not the
    // generic "Missing permission": both platforms show a hold refusal as it
    // comes. The MFA step-up is left to assertPermission, which checks it
    // first and words it for the step-up prompt; assertPermission still runs
    // below either way, so this only re-words a refusal, it never admits.
    if (!(this.ctx.mfaRequired && !this.ctx.mfaSatisfied) && !can(this.ctx, 'orders:approve')) {
      throw new ServiceError('forbidden', HOLD_NOT_APPROVER_COPY, { reason: 'forbidden' });
    }
    assertPermission(this.ctx, 'orders:approve');
    try {
      if (warehouseId) await this.assertOrderWarehouseAccess(warehouseId, 'write');
      else await this.requireWarehouseAccess(id, 'write');
    } catch (e) {
      if (isWarehouseForbidden(e)) {
        // Outside the order's warehouse: the sentence every order action says
        // (small fixes slice 2 review). A viewer works there read-only, so
        // they keep the hold's own "needs write access" sentence. A failed
        // access read is not a ForbiddenError here: it passes through as the
        // retryable answer.
        throw new ServiceError(
          'forbidden',
          this.ctx.role === 'viewer' ? HOLD_NO_WAREHOUSE_ACCESS_COPY : ORDER_WAREHOUSE_WRITE_REFUSED_COPY,
          { reason: 'forbidden' },
        );
      }
      throw e;
    }
    const { data, error } = await this.ctx.supabase.rpc('hold_order_stock', { p_order_id: id });
    if (error) throw (await this.rentalLineRefusal(id, error)) ?? holdStockError(error);
    let result: HoldOrderStockResult;
    try {
      result = parseHoldOrderStockResult(data);
    } catch (e) {
      throw new ServiceError(
        'internal_error',
        `hold_order_stock answered a shape it should not: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    // An item the caller cannot read that was held counts too (0378 gives it
    // as a count only): the order's holds changed either way.
    if (holdAddedAny(result)) {
      await audit(
        {
          event: 'order.stock_held',
          entityType: 'order_request',
          entityId: id,
          after: {
            trigger,
            held: result.held,
            stillShort: result.stillShort,
            hiddenHeldItems: result.hiddenHeldItems,
            hiddenShortItems: result.hiddenShortItems,
          },
        },
        this.ctx,
      );
    }
    return result;
  }

  /**
   * The automatic top-up after a line is added or raised (F2 decision D15):
   * only at a hold status and only when the editor holds orders:approve
   * (core shouldTopUpHolds). Null when not attempted. A failure never undoes
   * the line edit: it is returned as `{ ok: false, reason, message }` and
   * reported (pattern #28: never a silent swallow), and the screens say
   * "Stock was not held for it; use Hold available stock."
   */
  private async topUpHolds(
    order: { id: string; status: OrderRequestStatus; warehouse_id: string },
    trigger: Exclude<HoldTrigger, 'manual'>,
  ): Promise<HoldOutcome | null> {
    const orderId = order.id;
    if (!shouldTopUpHolds({ status: order.status, canApproveOrders: can(this.ctx, 'orders:approve') })) {
      return null;
    }
    try {
      const result = await this.holdStockIn(orderId, order.warehouse_id, trigger);
      return { ok: true, ...result };
    } catch (e) {
      const outcome = holdFailureOutcome(e);
      void reportSrvError(holdFailureCause(e), {
        tag: 'orders.hold_failed',
        organizationId: this.ctx.organizationId,
        extra: {
          orderId,
          trigger,
          reason: outcome.reason,
          detail: e instanceof ServiceError ? e.internalDetail ?? null : null,
        },
      });
      return outcome;
    }
  }

  /**
   * Load ONE line of an order for editing, having already cleared the shared
   * order-level gate. The line is fetched by (id, order_request_id) against a
   * header that was itself scoped to the caller's organization, so a line id
   * belonging to another order — or another org — comes back empty and is
   * reported as not_found rather than silently editing nothing.
   */
  private async loadOwnLine(
    orderId: string,
    lineId: string,
  ): Promise<{
    id: string;
    item_id: string;
    quantity_requested: number;
    quantity_fulfilled: number;
    quantity_picked: number | null;
    returned_quantity: number;
  }> {
    const { data, error } = await this.ctx.supabase
      .from('order_request_lines')
      .select(
        'id, item_id, quantity_requested, quantity_fulfilled, quantity_picked, returned_quantity',
      )
      .eq('id', lineId)
      .eq('order_request_id', orderId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'That line is not on this order.');
    return data as {
      id: string;
      item_id: string;
      quantity_requested: number;
      quantity_fulfilled: number;
      quantity_picked: number | null;
      returned_quantity: number;
    };
  }

  /** Item display name for audit payloads — best-effort, never blocks the edit. */
  /**
   * Two things every committed line edit owes the rest of the system.
   *
   * 1. TOUCH THE HEADER. The order detail page live-refreshes through
   *    OrderRealtimeRefresh, which subscribes to postgres_changes on the
   *    order_requests ROW. Line edits write only to order_request_lines, and
   *    that table has no trigger touching its parent (verified in prod), so
   *    without this the requester's open page sits on stale quantities until
   *    they navigate. Bumping updated_at makes the existing subscription fire.
   *
   * 2. TELL THE REQUESTER. Someone else changing what you asked for is worth
   *    knowing about (owner decision 2026-07-22). Skipped when the actor IS the
   *    requester — nobody needs a notification about their own action. Insert
   *    only; the AFTER INSERT trigger (mig 0028) owns push fan-out, so calling
   *    a push helper here would double-banner.
   *
   * Both are best-effort: the line change is already committed and durable, and
   * failing the request now would tell the user their edit did not happen when
   * it did.
   */
  private async announceLineChange(args: {
    orderId: string;
    orderNumber: number | null;
    requesterUserId: string | null;
    type: 'order_request.line_removed' | 'order_request.line_quantity_changed';
    title: string;
    body: string;
  }): Promise<void> {
    try {
      const admin = createAdminClient();
      await admin
        .from('order_requests')
        .update({ updated_at: new Date().toISOString() })
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', args.orderId);

      if (args.requesterUserId && args.requesterUserId !== this.ctx.userId) {
        await createNotification({
          organizationId: this.ctx.organizationId,
          userId: args.requesterUserId,
          type: args.type,
          title: args.title,
          body: args.body,
          // web-path-rewrite.ts maps /dashboard/orders/<uuid> to /order/<uuid>,
          // so this resolves on the phone as well as the browser.
          link: `/dashboard/orders/${args.orderId}`,
          metadata: { orderId: args.orderId, orderNumber: args.orderNumber },
        });
      }
    } catch (e) {
      void reportSrvError(e, { tag: 'orders.announce_line_change' });
    }
  }

  private async lineItemName(itemId: string): Promise<string | null> {
    const { data } = await this.ctx.supabase
      .from('inventory_items')
      .select('id, name')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', itemId)
      .maybeSingle();
    return (data as { name?: string | null } | null)?.name ?? null;
  }

  /**
   * Sum of quantity_requested still outstanding for one item across the order's
   * lines, EXCLUDING one line (the one being removed or rewritten) and with an
   * optional replacement figure for it. This is the target the item's active
   * reservation has to match after the edit.
   */
  private async remainingRequestedForItem(
    orderId: string,
    itemId: string,
    excludeLineId: string,
    replacementQuantity: number,
  ): Promise<number> {
    const { data, error } = await this.ctx.supabase
      .from('order_request_lines')
      .select('id, item_id, quantity_requested, quantity_fulfilled')
      .eq('order_request_id', orderId)
      .eq('item_id', itemId);
    if (error) throw new ServiceError('internal_error', error.message);
    const others = (data ?? []) as Array<{
      id: string;
      item_id: string;
      quantity_requested: number | null;
      quantity_fulfilled: number | null;
    }>;
    // The invariant is requested-and-UNFULFILLED, not requested. Units already
    // handed over are no longer promised — they left the building — so counting
    // them keeps a hold alive for stock the order no longer owes. On a
    // partially-fulfilled or resumed backordered line that is precisely the
    // over-hold this sync exists to eliminate, so it must be subtracted per
    // line and floored at zero (an over-receipt can leave fulfilled above
    // requested, and a negative would silently shrink a sibling's share).
    // Core lineOwedUnits is the one definition (pattern #26).
    const owed = (l: { quantity_requested: number | null; quantity_fulfilled: number | null }) =>
      lineOwedUnits({ quantityRequested: l.quantity_requested, quantityFulfilled: l.quantity_fulfilled });
    // Re-assert the item match in JS: the reservation invariant is per item,
    // and summing a row for a different item would hold stock for the wrong one.
    return others
      .filter((l) => l.id !== excludeLineId && l.item_id === itemId)
      .reduce((sum, l) => sum + owed(l), replacementQuantity);
  }

  /**
   * Re-point an item's SOFT HOLD at what the order still asks for.
   *
   * A stock_reservations row is a commitment record, not staged stock: it is
   * minted for every line at APPROVAL (approve_order_request, mig 0044/0045)
   * and withdrawn by stamping released_at + released_reason. Nothing physical
   * moves either way. Treating its mere existence as "stock is staged" is the
   * bug this replaces — it made removal impossible from approval onward, on
   * orders where nothing had been picked.
   *
   * INVARIANT: after any line edit, the item's ACTIVE reservation total equals
   * the quantity still requested-and-unfulfilled for that item on this order.
   * The table has CHECK (quantity > 0), so a row that would fall to zero is
   * RELEASED rather than written down to zero.
   *
   * Approval inserts one row PER LINE, so an item on two lines has two active
   * rows; the target is spread across them oldest-first and any row left with
   * no share is released.
   *
   * This only ever SHRINKS holds. Growing them is hold_order_stock's job
   * (holdStock, F2-2), which checks free stock under the item lock; see the
   * note at the raise branch in updateLineQuantity.
   */
  private async syncItemReservation(
    orderId: string,
    itemId: string,
    remaining: number,
    releaseReason: 'line_removed' | 'line_quantity_lowered',
  ): Promise<{ from: number; to: number; released: boolean } | null> {
    // RLS grants SELECT on stock_reservations to members (0044/0140) — only the
    // writes need the service role, so the read stays on the user client.
    const { data, error } = await this.ctx.supabase
      .from('stock_reservations')
      .select('id, quantity, created_at')
      .eq('organization_id', this.ctx.organizationId)
      .eq('order_request_id', orderId)
      .eq('item_id', itemId)
      .is('released_at', null)
      .order('created_at', { ascending: true });
    if (error) throw new ServiceError('internal_error', error.message);
    const rows = ((data ?? []) as Array<{ id: string; quantity: number | null }>).map((r) => ({
      id: r.id,
      quantity: Number(r.quantity) || 0,
    }));
    if (rows.length === 0) return null;
    const total = rows.reduce((sum, r) => sum + r.quantity, 0);
    const target = Math.max(0, remaining);
    // Already at or below what the order wants: leave it alone. This sync
    // never grows a hold: a raise is held by holdStock (hold_order_stock),
    // which checks free stock under the item lock.
    if (target >= total) return null;

    const admin = createAdminClient();
    let budget = target;
    for (const row of rows) {
      const keep = Math.min(row.quantity, budget);
      budget -= keep;
      if (keep === row.quantity) continue;
      const patch =
        keep > 0
          ? { quantity: keep }
          : { released_at: new Date().toISOString(), released_reason: releaseReason };
      // PRIVILEGED and fail CLOSED, exactly as the line writes above:
      // stock_reservations carries no INSERT/UPDATE/DELETE policy at all
      // (mig 0044) and 0119 pinned explicit USING/WITH CHECK false ones, so the
      // user client would match zero rows and report success. Scoped by org +
      // order + item + still-active so a stale read can never release someone
      // else's hold, and a write that touches no row is surfaced.
      const { data: written, error: wErr } = await admin
        .from('stock_reservations')
        .update(patch)
        .eq('id', row.id)
        .eq('organization_id', this.ctx.organizationId)
        .eq('order_request_id', orderId)
        .eq('item_id', itemId)
        .is('released_at', null)
        .select('id')
        .maybeSingle();
      if (wErr) throw new ServiceError('internal_error', wErr.message);
      if (!written) {
        throw new ServiceError(
          'conflict',
          'The stock reserved for this item changed while you were editing. Refresh and check the order before trying again.',
        );
      }
    }
    return { from: total, to: target, released: target === 0 };
  }

  /**
   * ORDERING: the line write lands FIRST, then the reservation is re-synced.
   *
   * If the second write fails we are left OVER-HOLDING — a hold with no line
   * behind it. That is the self-correcting direction: cancel/deliver release
   * every active row for the order by order_request_id (mig 0044/0045), so the
   * stray hold clears on its own when the order closes, and until then it only
   * makes us conservative about availability. The reverse order would leave us
   * OVER-RELEASED — an approved line with no hold at all, which nothing later
   * repairs and which lets the same units be promised twice.
   *
   * The failure is still surfaced rather than swallowed, and the audit row is
   * written first so the trail records what actually happened.
   */
  private async syncReservationAfterLineWrite(
    orderId: string,
    itemId: string,
    remaining: number,
    releaseReason: 'line_removed' | 'line_quantity_lowered',
  ): Promise<{
    effect: { from: number; to: number; released: boolean } | null;
    failure: ServiceError | null;
  }> {
    try {
      return { effect: await this.syncItemReservation(orderId, itemId, remaining, releaseReason), failure: null };
    } catch (err) {
      if (err instanceof ServiceError) return { effect: null, failure: err };
      throw err;
    }
  }

  /**
   * Correct the quantity on an existing line — the other half of addLines
   * (owner request 2026-07-22: "theres no way to ... edit the amount").
   *
   * Raising is just adding more, so it needs nothing beyond the shared gate.
   * LOWERING is where the real-world constraints bite, and both are hard floors
   * rather than warnings:
   *  • never below quantity_fulfilled — those units were physically handed over
   *    at pickup/delivery, and the record of what left the building must stand.
   *  • never below quantity_picked — those units are STAGED on a cart or shelf
   *    right now. Shrinking the request beneath them would strand physical
   *    stock nobody is accountable for putting back.
   */
  async updateLineQuantity(
    orderId: string,
    lineId: string,
    quantity: number,
  ): Promise<{ pickSlipStale: boolean; quantity: number; hold: HoldOutcome | null }> {
    assertModuleEnabled(this.ctx, 'orders');
    // The authenticator answer first, as in addLines.
    if (this.ctx.mfaRequired && !this.ctx.mfaSatisfied) throw mfaGateError(this.ctx);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new ServiceError(
        'validation_error',
        'Enter a quantity above zero, or remove the line instead.',
      );
    }

    const h = await this.loadEditableOrderHeader(orderId, {
      inTransit:
        'This order is already out for delivery — its quantities are final. Record a return instead.',
      forbidden:
        'Only the requester or someone who can approve orders may change quantities on it.',
    });
    const line = await this.loadOwnLine(h.id, lineId);

    const prior = Number(line.quantity_requested);
    // A slip printed BEFORE this change no longer matches the order.
    const pickSlipStale = h.pick_slip_generated_at != null;
    // No-op: succeed quietly. Writing an audit row saying nothing changed only
    // makes the order's history harder to read.
    if (prior === quantity) return { pickSlipStale, quantity: prior, hold: null };

    if (quantity < prior) {
      const fulfilled = Number(line.quantity_fulfilled ?? 0);
      if (quantity < fulfilled) {
        throw new ServiceError(
          'conflict',
          `${fulfilled} of these have already been handed over — the quantity can't go below ${fulfilled}.`,
        );
      }
      const picked = Number(line.quantity_picked ?? 0);
      if (quantity < picked) {
        throw new ServiceError(
          'conflict',
          `${picked} of these are already picked and staged — unstage them or finish fulfilling this line before lowering the quantity below ${picked}.`,
        );
      }
    }

    // One ceiling per line (0413 review fix round): 10,000 units, the New
    // order cap, which Add items' database write applies to the resulting
    // line too. Only a raise is refused; a line already above it (an older
    // order) may still be lowered.
    if (quantity > prior && quantity > ORDER_MAX_UNITS_PER_LINE) {
      throw new ServiceError('validation_error', 'A line can have at most 10,000 units.');
    }

    // RAISING is new demand (0413): an item hidden from new ordering (Manage
    // order items) cannot be raised, named from the caller's own read. The
    // database gate refuses the same raise inside the write (order_item_hidden,
    // mapped below), so a hide after this read is still refused. Lowering is
    // never checked: existing demand may always shrink.
    let raisedItemName: string | null = null;
    if (quantity > prior) {
      const { data: itemRow, error: itemErr } = await this.ctx.supabase
        .from('inventory_items')
        .select('id, name, order_catalog_visible')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', line.item_id)
        .maybeSingle();
      if (itemErr) throw new ServiceError('internal_error', itemErr.message);
      const it = itemRow as { name?: string | null; order_catalog_visible?: boolean | null } | null;
      raisedItemName = it?.name ?? null;
      if (it?.order_catalog_visible === false) {
        throw itemHiddenFromOrders(line.item_id, raisedItemName ?? '');
      }
    }

    // PRIVILEGED, and fail CLOSED. RLS forbids end-user UPDATE on this table
    // by design (order_request_lines_no_update, USING false), so the user
    // client would match zero rows and report success.
    const admin = createAdminClient();
    const { data: changed, error: uErr } = await admin
      .from('order_request_lines')
      .update({ quantity_requested: quantity })
      .eq('id', line.id)
      .eq('order_request_id', h.id)
      .select('id')
      .maybeSingle();
    // One statement, nothing written before it: busy is safe to send again.
    if (uErr) {
      if (uErr.hint === 'order_item_hidden') throw itemHiddenFromOrders(line.item_id, raisedItemName ?? '');
      throw orderBusyRefusal(uErr) ?? new ServiceError('internal_error', uErr.message);
    }
    if (!changed) {
      throw new ServiceError(
        'conflict',
        'That line changed while you were editing it. Refresh and try again.',
      );
    }

    // LOWERING shrinks the hold: units the order no longer wants must go back
    // into everyone else's availability. RAISING grows it, but not here: this
    // comment used to say "the approval/pick-slip path owns minting", and no
    // pick-slip path mints anything, so a raise after approval was never held
    // (F2-2). Once the line and its audit row are written, an approver's raise
    // at a hold status is topped up by holdStock (hold_order_stock, 0378), which
    // checks free stock under the item lock; a requester's raise stays unheld
    // until an approver holds it.
    let reservation: { from: number; to: number; released: boolean } | null = null;
    let reservationFailure: ServiceError | null = null;
    if (quantity < prior) {
      // The edited line's own contribution is its NEW quantity minus what it
      // has already fulfilled — same requested-and-unfulfilled rule the sibling
      // lines get. U2 guarantees quantity >= quantity_fulfilled, so this is
      // never negative, but it is floored anyway rather than relying on a
      // guard several branches away.
      const ownRemaining = lineOwedUnits({
        quantityRequested: quantity,
        quantityFulfilled: line.quantity_fulfilled,
      });
      const remaining = await this.remainingRequestedForItem(
        h.id,
        line.item_id,
        line.id,
        ownRemaining,
      );
      const synced = await this.syncReservationAfterLineWrite(
        h.id,
        line.item_id,
        remaining,
        'line_quantity_lowered',
      );
      reservation = synced.effect;
      reservationFailure = synced.failure;
    }

    // One lookup, shared by the audit payload and the requester notification
    // (a raise already read the name in its pre-check).
    const itemName = raisedItemName ?? (await this.lineItemName(line.item_id));
    await audit(
      {
        event: 'order_request.line_quantity_changed',
        entityType: 'order_request',
        entityId: h.id,
        before: { lineId: line.id, itemId: line.item_id, quantity: prior },
        after: {
          lineId: line.id,
          itemId: line.item_id,
          itemName,
          quantity,
          statusWhenChanged: h.status,
          pickSlipStale,
          reservation: reservationFailure
            ? { synced: false, error: reservationFailure.message }
            : reservation
              ? {
                  synced: true,
                  action: reservation.released ? 'released' : 'reduced',
                  from: reservation.from,
                  to: reservation.to,
                }
              : { synced: true, action: 'unchanged' },
        },
      },
      this.ctx,
    );

    if (reservationFailure) throw reservationFailure;

    // After the line and its audit row: hold a raise, when an approver made it
    // at a hold status. Never undoes the change.
    const hold = quantity > prior ? await this.topUpHolds(h, 'line_raised') : null;

    await this.announceLineChange({
      orderId: h.id,
      orderNumber: h.order_number,
      requesterUserId: h.requester_user_id,
      type: 'order_request.line_quantity_changed',
      title: `Order ${h.order_number != null ? `SO-${String(h.order_number).padStart(6, '0')}` : ''} was updated`.trim(),
      body: `${itemName ?? 'An item'} changed from ${prior} to ${quantity}.`,
    });

    return { pickSlipStale, quantity, hold };
  }

  /**
   * Remove a line added in error. Deliberately narrower than a quantity change:
   * a line that has ANY history against it — handed over, staged, or returned —
   * is a record of something that physically happened and is never deleted.
   *
   * A reservation is NOT such a record and never blocks removal. It is a soft
   * hold minted at approval, so refusing on its existence made every approved
   * order un-editable (owner, production, 2026-07-22: "her order hasnt even
   * been picked yet"). Instead the hold follows the line: it is released, or
   * reduced to what the remaining lines for that item still ask for.
   *
   * Removing the LAST line is refused too: an order with no lines isn't a
   * meaningful record, and cancel() is the operation that actually means "this
   * order is not happening".
   */
  async removeLine(
    orderId: string,
    lineId: string,
  ): Promise<{ pickSlipStale: boolean; removedItemId: string }> {
    assertModuleEnabled(this.ctx, 'orders');
    // The authenticator answer first, as in addLines.
    if (this.ctx.mfaRequired && !this.ctx.mfaSatisfied) throw mfaGateError(this.ctx);

    const h = await this.loadEditableOrderHeader(orderId, {
      inTransit:
        'This order is already out for delivery — its contents are final. Record a return instead.',
      forbidden: 'Only the requester or someone who can approve orders may remove items from it.',
    });
    const line = await this.loadOwnLine(h.id, lineId);

    const fulfilled = Number(line.quantity_fulfilled ?? 0);
    if (fulfilled > 0) {
      throw new ServiceError(
        'conflict',
        `${fulfilled} of these have already been handed over — this line can't be removed. Lower the quantity instead, or record a return.`,
      );
    }
    const picked = Number(line.quantity_picked ?? 0);
    if (picked > 0) {
      throw new ServiceError(
        'conflict',
        `${picked} of these are already picked and staged — unstage them first, then remove the line.`,
      );
    }
    const returned = Number(line.returned_quantity ?? 0);
    if (returned > 0) {
      throw new ServiceError(
        'conflict',
        'This line has returns recorded against it and has to stay on the order for the history to make sense.',
      );
    }

    // Last line standing: an empty order is not a record anyone can act on.
    const { data: siblings, error: sErr } = await this.ctx.supabase
      .from('order_request_lines')
      .select('id, item_id, quantity_requested, quantity_fulfilled')
      .eq('order_request_id', h.id);
    if (sErr) throw new ServiceError('internal_error', sErr.message);
    if ((siblings ?? []).length <= 1) {
      throw new ServiceError(
        'conflict',
        'This is the only item on the order — cancel the order instead of emptying it.',
      );
    }

    const admin = createAdminClient();
    // PRIVILEGED, and fail CLOSED — RLS forbids end-user DELETE here by design
    // (mig 0049), so the user client would delete nothing and report success.
    const { data: deleted, error: dErr } = await admin
      .from('order_request_lines')
      .delete()
      .eq('id', line.id)
      .eq('order_request_id', h.id)
      .select('id')
      .maybeSingle();
    // One statement, nothing written before it: busy is safe to send again.
    if (dErr) throw orderBusyRefusal(dErr) ?? new ServiceError('internal_error', dErr.message);
    if (!deleted) {
      throw new ServiceError(
        'conflict',
        'That line was already removed. Refresh to see the current order.',
      );
    }

    // What the order still asks for of this item once the line is gone. The
    // same item can sit on more than one line, so removal is not automatically
    // a full release. Computed from the sibling read above — those rows were
    // fetched before the delete, and this line is excluded by id.
    // Requested-and-UNFULFILLED, not requested: units already handed over are
    // no longer promised, so counting them would keep a hold alive for stock
    // the order no longer owes (the over-hold this sync exists to remove).
    // Floored per line because an over-receipt can push fulfilled past
    // requested, and a negative would eat into a sibling's legitimate share.
    const remaining = ((siblings ?? []) as Array<
      { id: string; item_id: string; quantity_requested: number | null; quantity_fulfilled: number | null }
    >)
      .filter((l) => l.id !== line.id && l.item_id === line.item_id)
      .reduce(
        (sum, l) =>
          sum +
          lineOwedUnits({ quantityRequested: l.quantity_requested, quantityFulfilled: l.quantity_fulfilled }),
        0,
      );
    const { effect: reservation, failure: reservationFailure } =
      await this.syncReservationAfterLineWrite(h.id, line.item_id, remaining, 'line_removed');

    const pickSlipStale = h.pick_slip_generated_at != null;
    // One lookup, shared by the audit payload and the requester notification.
    const itemName = await this.lineItemName(line.item_id);
    await audit(
      {
        event: 'order_request.line_removed',
        entityType: 'order_request',
        entityId: h.id,
        before: {
          lineId: line.id,
          itemId: line.item_id,
          itemName,
          quantity: Number(line.quantity_requested),
        },
        after: {
          lineId: line.id,
          itemId: line.item_id,
          quantity: 0,
          statusWhenRemoved: h.status,
          pickSlipStale,
          reservation: reservationFailure
            ? { synced: false, error: reservationFailure.message }
            : reservation
              ? {
                  synced: true,
                  action: reservation.released ? 'released' : 'reduced',
                  from: reservation.from,
                  to: reservation.to,
                  ...(reservation.released ? { reason: 'line_removed' } : {}),
                }
              : { synced: true, action: 'unchanged' },
        },
      },
      this.ctx,
    );

    if (reservationFailure) throw reservationFailure;

    await this.announceLineChange({
      orderId: h.id,
      orderNumber: h.order_number,
      requesterUserId: h.requester_user_id,
      type: 'order_request.line_removed',
      title: `Order ${h.order_number != null ? `SO-${String(h.order_number).padStart(6, '0')}` : ''} was updated`.trim(),
      body: `${itemName ?? 'An item'} was removed from this order.`,
    });

    return { pickSlipStale, removedItemId: line.item_id };
  }

  async cancel(id: string, reason?: string | null): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    // C2: gate on the same permission used to create a request, so a
    // forbidden caller gets a clean ServiceError before any round trip.
    // cancel_order_request (SECURITY DEFINER) decides on its own as well:
    // someone with orders:approve cancels any open order in a warehouse they
    // may write to, and the person who placed the order cancels it while it
    // is pending approval only if they still hold orders:request there
    // (has_permission: an accepted membership of an account that is not
    // disabled; security slice E, 0416). Asking orders:request of an
    // approver too is this service's rule alone.
    assertPermission(this.ctx, 'orders:request');
    // S39: the order is read in THIS organization, for every caller (managers
    // included), and a miss refuses before anything runs. cancel_order_request
    // decides on the ORDER's own organization (0395), so for a member of two
    // organizations a page left open after a switch, a phone screen or the AI
    // cancelOrder tool on such a page cancelled the other organization's order
    // while the audit row, the order.cancelled webhook and the cache
    // invalidation below went to this one. The same read DECIDES the
    // requester's rules below; a failed read throws, so they are never skipped
    // on a read that did not happen (a requester cancelling after approval
    // released reservations or restocked units under the picker).
    const order = await readInActiveOrg<{
      status: OrderRequestStatus;
      requester_user_id: string | null;
      replacement_for_return_id: string | null;
      warehouse_id: string;
    }>(
      this.ctx,
      'order_requests',
      id,
      'Order request not found',
      'status, requester_user_id, replacement_for_return_id, warehouse_id',
    );
    // M7: requesters can only self-cancel a request that is still
    // pending approval. Once it has been approved (and stock has been
    // reserved) or moved into packing-slip/staged, a self-serve cancel could
    // orphan downstream work — an approver must take that path explicitly.
    // Approvers are unaffected by the window: cancel_order_request lets anyone
    // holding orders:approve cancel any open order, and the service also asks
    // an approver below manager rank for write access to the order's
    // warehouse (the else-branch below). Since 0390 "approver" is the
    // effective orders:approve permission on both sides (the database had no
    // manager-by-role exception left to mirror), so a manager whose
    // orders:approve was revoked gets the requester's rule, and a staff member
    // granted it does not.
    if (!can(this.ctx, 'orders:approve')) {
      // Returns RX-2: an exchange replacement is cancelled only through its
      // RMA (0396's cancel guard refuses everyone else, the requester too).
      // The requester who cannot open the RMA is told who to ask (review fix
      // P9, core's banner rule); anyone else reads where it is changed.
      if (order.replacement_for_return_id) {
        const canOpenRma =
          this.ctx.enabledModules.has('returns') && (can(this.ctx, 'returns:read') || can(this.ctx, 'returns:manage'));
        const isRequester = order.requester_user_id === this.ctx.userId;
        throw new ServiceError(
          'forbidden',
          isRequester && !canOpenRma
            ? RETURN_ERROR_WORDS.replacementCancelViaReturnRequester
            : RETURN_ERROR_WORDS.replacementCancelViaReturn,
          { reason: 'replacement_cancel_via_return' },
        );
      }
      if (order.requester_user_id === this.ctx.userId && order.status !== 'pending_approval') {
        // 0395: the same answer cancel_order_request's own refusal maps to
        // (hint requester_pending_only, below): 403 forbidden with the core
        // sentence, so the refusal reads the same whichever layer answers.
        throw new ServiceError('forbidden', ORDER_CANCEL_REQUESTER_PENDING_ONLY_COPY);
      }
    } else if (!isManagerOrAbove(this.ctx.role)) {
      // An approver's cancel asks write access to the order's warehouse, as
      // approve, deny, the pick slip, picking, staging, delivery and notes all
      // do (requireWarehouseAccess 'write'). It did not (small fixes slice 2
      // review): a staff member who approves orders in warehouse A could
      // cancel a warehouse B order from the order page, releasing its holds
      // or restocking its picked batch, on the page where every other action
      // already refused. Since security slice E (0416) cancel_order_request
      // asks the same itself, on the order row it locks (so an order read
      // here as the approver's own pending request that was approved before
      // the call is refused there: orderWarehouseRefusal below). Owners,
      // admins and managers work in every warehouse by role
      // (isManagerOrAbove, roleSeesEveryWarehouse's rule in
      // lib/auth/warehouse), so their warehouse is not checked.
      //
      // The person who placed the order still cancels it while it waits for
      // approval with no warehouse check: that is the requester's cancel (the
      // rule above, which a viewer may use), whatever else they may do.
      const ownPending =
        order.requester_user_id === this.ctx.userId && order.status === 'pending_approval';
      if (!ownPending) await this.assertOrderWarehouseAccess(order.warehouse_id, 'write');
    }
    // I2: NB — the *public-link* cancel path (anonymous external
    // requester) does NOT pass through this service. There is no
    // public cancel endpoint today; external requesters who need to
    // cancel must contact the org admin, who cancels on their behalf.
    // Surface this here so anyone hunting for a public cancel route
    // knows it is intentional, not an oversight.
    const { data, error } = await this.ctx.supabase.rpc('cancel_order_request', {
      p_id: id,
      p_reason: reason ?? null,
    });
    if (error) {
      // 0395: the function now refuses a requester's cancel past pending
      // approval itself (42501 forbidden, hint requester_pending_only). The
      // read above normally stops it first; this is the status changing in
      // between, or that read and the function disagreeing. Checked before
      // the 'forbidden' arm, which would call it someone else's order.
      const guard = dbGuardRefusal(error);
      if (guard) throw guard;
      // Returns RX-2: the cancel guard on a replacement, by its hint.
      const refusal = replacementRefusal(error);
      if (refusal) throw refusal;
      // Slice E (0416): an approver's cancel outside their warehouses. Also
      // the race the requester branch above leaves: their own order read as
      // pending (no warehouse asked) and approved before this call, which the
      // function now decides on the row it locks.
      const outside = orderWarehouseRefusal(error);
      if (outside) throw outside;
      const msg = error.message ?? '';
      if (msg.includes('order_request_not_found'))
        throw new ServiceError('not_found', 'Order request not found');
      if (msg.includes('forbidden'))
        throw new ServiceError('forbidden', 'You can only cancel your own requests');
      if (msg.includes('invalid_status_transition'))
        throw new ServiceError('validation_error', 'This request can no longer be cancelled');
      const busy = orderBusyRefusal(error);
      if (busy) throw busy;
      throw new ServiceError('internal_error', msg);
    }
    // cancel_order_request restocks a picked-but-undelivered batch through
    // adjust_stock. The AI cancelOrder tool reaches this method with no
    // invalidation of its own, so the Items list kept the drawn-down quantity.
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'order.cancel');
    const row = data as OrderRequestRow;
    // Live tracking: drop any driver GPS point once the order is cancelled
    // (best-effort — the public endpoint already gates on in_transit).
    try {
      await this.ctx.supabase.from('delivery_locations').delete().eq('order_request_id', id);
    } catch {
      /* non-fatal: no live point, or the table predates this org */
    }
    await audit(
      {
        event: 'order_request.cancelled',
        entityType: 'order_request',
        entityId: id,
        reason: reason ?? undefined,
      },
      this.ctx,
    );
    defer(() => this.notifyEmail(row, 'cancelled'));
    void dispatchEvent(this.ctx.organizationId, 'order.cancelled', {
      id,
      orderNumber: formatOrderNumber(row.order_number) ?? id.slice(0, 8).toUpperCase(),
      cancelledBy: this.ctx.userId,
    });
    defer(() => syncOrderScheduleEvent(id, 'cancelled', this.ctx.organizationId));
    return row;
  }

  // ── Write — manager actions ─────────────────────────────────────

  async approve(id: string, internalNotes?: string | null): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'orders:approve');
    // C3: warehouse-scoped managers must have write access to the
    // request's warehouse before flipping its status. The RPC's
    // has_org_role check covers role; this covers scope.
    await this.requireWarehouseAccess(id, 'write');
    // SP-130 — internal notes were being ERASED by every ordinary approval.
    //
    // Both callers spell this optional argument `internalNotes ?? null` (the
    // server action at actions/order-requests.ts and the /api/v1 transition
    // route), so "the manager just clicked Approve" arrived here as `null`,
    // not `undefined`. The old `!== undefined` gate treated that as "clear the
    // notes" and wrote NULL — so notes a manager had saved on a pending order
    // (the panel's own notes box + "Save notes" button) vanished the moment
    // anyone approved it. Only an actual string is a note to write now;
    // clearing notes is what setInternalNotes() is for, and no caller asks
    // approve() to clear.
    //
    // Row-proof (bug-pattern #2): a bare `.update().eq()` reports success on a
    // 0-row RLS miss, so the action would toast "saved" with nothing written.
    // Kept BEFORE the RPC on purpose: a fail-closed throw here happens before
    // anything has been mutated, whereas throwing after a committed approval
    // would report failure for an order that IS approved. The cost is that a
    // note typed alongside an approval that the RPC then refuses (short stock)
    // survives — which is the same thing "Save notes" would have done, and
    // means the manager does not retype it before their second attempt.
    if (typeof internalNotes === 'string') {
      const { data: noted, error } = await this.ctx.supabase
        .from('order_requests')
        .update({ internal_notes: internalNotes })
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', id)
        .select('id')
        .maybeSingle();
      if (error) throw new ServiceError('internal_error', error.message);
      if (!noted) throw new ServiceError('internal_error', 'Could not save the internal notes.');
    }
    const { data, error } = await this.ctx.supabase.rpc('approve_order_request', {
      p_id: id,
    });
    if (error) {
      // A session that owes its authenticator code: the step-up refusal.
      const owesCode = aal2DatabaseRefusal(error);
      if (owesCode) throw owesCode;
      const rental = await this.rentalLineRefusal(id, error);
      if (rental) throw rental;
      const msg = error.message ?? '';
      if (msg.includes('order_request_not_found'))
        throw new ServiceError('not_found', 'Order request not found');
      // 0390: the database asks orders:approve alone, as assertPermission did.
      // Slice E (0416): the function's own warehouse refusal, before the
      // 'forbidden' arm below reads it as a missing permission.
      const outside = orderWarehouseRefusal(error);
      if (outside) throw outside;
      if (msg.includes('forbidden'))
        throw permissionRefusal('orders:approve');
      if (msg.includes('invalid_status_transition'))
        throw new ServiceError('validation_error', 'This request is no longer pending approval');
      // 0365: an order with no lines would approve into an empty pick slip.
      if (msg.includes('order_has_no_lines'))
        throw new ServiceError(
          'validation_error',
          'This order has no items. Add at least one before approving.',
        );
      if (msg.includes('insufficient_stock'))
        throw new ServiceError(
          'validation_error',
          'Not enough stock to approve. Reduce quantities or top up the short items.',
        );
      if (msg.includes('item_warehouse_mismatch'))
        throw new ServiceError(
          'validation_error',
          'A line references an item from a different warehouse than the request.',
        );
      const busy = orderBusyRefusal(error);
      if (busy) throw busy;
      throw new ServiceError('internal_error', msg);
    }
    const row = data as OrderRequestRow;
    await audit(
      {
        event: 'order_request.approved',
        entityType: 'order_request',
        entityId: id,
      },
      this.ctx,
    );
    defer(() => this.notifyEmail(row, 'approved'));
    void dispatchEvent(this.ctx.organizationId, 'order.approved', {
      id,
      orderNumber: formatOrderNumber(row.order_number) ?? id.slice(0, 8).toUpperCase(),
      approvedBy: this.ctx.userId,
    });
    defer(() => this.autoScheduleFromOrder(row));
    return row;
  }

  /**
   * Orders → Schedule: when an approved order carries a needed_by datetime,
   * auto-create a linked calendar event so the team sees the deadline without
   * anyone hand-copying it (mig 0255). Admin client because the approver may
   * lack schedule:manage / the schedule module — the event is a system
   * artifact of approval, not a user calendar write. created_by = the
   * approving user (column is NOT NULL and RLS update rights key off it).
   * The partial unique index makes re-approval after resume idempotent
   * (23505 → ignore). Fire-and-forget from approval: never blocks or fails
   * an approval.
   *
   * THE ONE WRITER OF NEW ORDER EVENTS. A needed-by revision (reviseNeededBy)
   * of an order that is past approval but has no event (it had no needed-by
   * when it was approved) creates it here too, awaiting the outcome, and
   * passes the org zone it already read (`knownTimeZone`) so no second read
   * is made. The description comes from core orderScheduleEventDetails, the
   * text the revision writes when it moves an event, so the date in the text
   * always matches the event's start.
   *
   * The insert runs after the approval's (or the revision's) transaction,
   * outside the order's lock, with the needed-by read then. So once it lands,
   * the entry is brought in step with the order as it is NOW
   * (bringOrderEventInStep): an order cancelled, denied or completed meanwhile
   * has its new entry closed (its own close found none, and the reminder cron
   * reminds any scheduled entry, whatever its order), and a needed-by changed
   * meanwhile moves it. Deferred after an approval, so it costs the approver
   * nothing.
   *
   * Outcome (OrderEventWrite): 'created'; 'closed' (created, then closed
   * with its order); 'unsettled' (created, but not brought in step, or not
   * confirmed; reported); 'exists' (23505: the order already has its event,
   * made by a concurrent approval or revision); 'skipped' (no needed-by);
   * 'failed' (reported).
   */
  private async autoScheduleFromOrder(
    row: OrderRequestRow,
    knownTimeZone?: string,
  ): Promise<OrderEventWrite> {
    try {
      if (!row.needed_by) return { made: 'skipped', eventStatus: null };
      const admin = createAdminClient();
      const so = formatOrderNumber(row.order_number) ?? row.id.slice(0, 8).toUpperCase();
      const requester = (row.requester_name as string | null) ?? null;
      // SP-043: the "Needed by …" sentence used to be built with a bare
      // `toLocaleString('en-US')`, i.e. the SERVER's zone — and Vercel Node
      // functions run in UTC. A 2026-09-10 19:00 Pacific deadline printed as
      // "9/11/2026, 2:00:00 AM": a different clock AND a different calendar
      // day from the event's own start time, which the schedule page and the
      // T-24h/T-1h reminder emails render in the org zone right beside this
      // string. Read the org's zone and format through core's one formatter so
      // both halves of the reminder agree. Admin client because the approver
      // may not be able to read the organizations row; a missing/failed read
      // degrades through resolveOrgTimezone's default rather than throwing out
      // of this best-effort tail.
      let tz = knownTimeZone;
      if (!tz) {
        const { data: orgRow } = await admin
          .from('organizations')
          .select('timezone')
          .eq('id', row.organization_id)
          .maybeSingle();
        tz = resolveOrgTimezone((orgRow as { timezone?: string | null } | null)?.timezone);
      }
      const { error } = await admin.from('schedule_events').insert({
        organization_id: row.organization_id,
        title: `${so} ${row.fulfillment_type === 'delivery' ? 'delivery' : 'pickup'}${requester ? ` — ${requester}` : ''}`,
        starts_at: row.needed_by,
        warehouse_id: row.warehouse_id,
        requester_name: requester,
        details: orderScheduleEventDetails(
          { id: row.id, orderNumber: row.order_number, neededBy: row.needed_by },
          tz,
        ),
        status: 'scheduled',
        order_request_id: row.id,
        assigned_user_id:
          (row as unknown as { assigned_delivery_user_id?: string | null })
            .assigned_delivery_user_id ?? null,
        created_by: this.ctx.userId,
      });
      if (!error) {
        const step = await this.bringOrderEventInStep(row.id, tz);
        if (step.state === 'closed') return { made: 'closed', eventStatus: step.eventStatus };
        if (step.state === 'drift' || step.state === 'unknown') {
          return { made: 'unsettled', eventStatus: step.eventStatus };
        }
        return { made: 'created', eventStatus: step.eventStatus };
      }
      if (error.code === '23505') return { made: 'exists', eventStatus: null };
      void reportSrvError(new Error(error.message), {
        tag: 'orders.auto-schedule',
        organizationId: this.ctx.organizationId,
        extra: { orderId: row.id },
      });
      return { made: 'failed', eventStatus: null };
    } catch (e) {
      void reportSrvError(e, {
        tag: 'orders.auto-schedule',
        organizationId: this.ctx.organizationId,
      });
      return { made: 'failed', eventStatus: null };
    }
  }

  /**
   * Brings an order's Schedule entry in step with the order as it is NOW,
   * after the entry was written outside the order's lock (autoScheduleFromOrder's
   * insert, or a concurrent one a revision met as 23505). The order row is the
   * source of truth:
   *   - the order closed (completed, cancelled, denied): the entry is closed
   *     the way syncOrderScheduleEvent closes it ('closed');
   *   - the entry is completed or cancelled already: left as it is ('closed');
   *   - the entry starts at the order's needed-by: nothing to do ('in_step');
   *   - otherwise it moves to the order's needed-by, as revise_order_needed_by
   *     moves one (its end shifted, its date sentence replaced and what a
   *     person wrote around it kept: core withOrderScheduleSentence, 0383's
   *     rule; both reminder stamps cleared), guarded on the start and status
   *     it was read at, so a newer write wins ('moved'); when the guard finds
   *     it changed, it is read again ('in_step' when it now matches, else
   *     'drift', reported).
   * Admin client: the entry is a system artifact of the order (the approval's
   * and the revision's callers were gated). Never throws; a failed read is
   * 'unknown', reported.
   */
  private async bringOrderEventInStep(orderId: string, timeZone: string): Promise<OrderEventStep> {
    const orgId = this.ctx.organizationId;
    const report = (state: string, extra: Record<string, unknown>) =>
      void reportSrvError(new Error(`order event not in step with its order (${state})`), {
        tag: 'orders.needed_by_event_drift',
        organizationId: orgId,
        extra: { orderId, state, ...extra },
      });
    try {
      const admin = createAdminClient();
      const [orderRes, eventRes] = await Promise.all([
        admin
          .from('order_requests')
          .select('id, status, needed_by, order_number')
          .eq('organization_id', orgId)
          .eq('id', orderId)
          .maybeSingle(),
        admin
          .from('schedule_events')
          .select('id, status, starts_at, ends_at, details')
          .eq('organization_id', orgId)
          .eq('order_request_id', orderId)
          .maybeSingle(),
      ]);
      const order = orderRes.data as
        | { id: string; status: string; needed_by: string | null; order_number: number | null }
        | null;
      const ev = eventRes.data as
        | { id: string; status: string; starts_at: string; ends_at: string | null; details: string | null }
        | null;
      if (orderRes.error || eventRes.error || !order || !ev) {
        report('unknown', { orderError: orderRes.error?.message ?? null, eventError: eventRes.error?.message ?? null });
        return { state: 'unknown', eventStatus: ev?.status ?? null };
      }
      const closeAs = CLOSED_ORDER_EVENT_OUTCOME[order.status];
      if (closeAs) {
        if (!OPEN_EVENT_STATUSES.includes(ev.status)) return { state: 'closed', eventStatus: ev.status };
        await syncOrderScheduleEvent(orderId, closeAs, orgId);
        // Confirmed, never assumed (pattern #2): the sync swallows its own
        // errors, and an entry left scheduled on a closed order is reminded.
        const { data: after } = await admin
          .from('schedule_events')
          .select('status')
          .eq('organization_id', orgId)
          .eq('order_request_id', orderId)
          .maybeSingle();
        const closedNow = (after as { status?: string } | null)?.status;
        if (closedNow && !OPEN_EVENT_STATUSES.includes(closedNow)) return { state: 'closed', eventStatus: closedNow };
        report('unknown', { orderStatus: order.status, eventStatus: closedNow ?? null, closing: closeAs });
        return { state: 'unknown', eventStatus: closedNow ?? null };
      }
      if (!OPEN_EVENT_STATUSES.includes(ev.status)) return { state: 'closed', eventStatus: ev.status };
      if (!order.needed_by || Date.parse(order.needed_by) === Date.parse(ev.starts_at)) {
        return { state: 'in_step', eventStatus: ev.status };
      }
      const endsAt =
        ev.ends_at === null
          ? null
          : new Date(Date.parse(order.needed_by) + (Date.parse(ev.ends_at) - Date.parse(ev.starts_at))).toISOString();
      const { data: moved, error: moveErr } = await admin
        .from('schedule_events')
        .update({
          starts_at: order.needed_by,
          ends_at: endsAt,
          details: withOrderScheduleSentence(
            ev.details,
            orderScheduleEventDetails({ id: order.id, orderNumber: order.order_number, neededBy: order.needed_by }, timeZone),
          ),
          reminded_24h_at: null,
          reminded_1h_at: null,
          updated_by: this.ctx.userId,
        })
        .eq('organization_id', orgId)
        .eq('id', ev.id)
        .eq('starts_at', ev.starts_at)
        .in('status', OPEN_EVENT_STATUSES)
        .select('id')
        .maybeSingle();
      if (!moveErr && moved) return { state: 'moved', eventStatus: ev.status };
      const { data: again } = await admin
        .from('schedule_events')
        .select('status, starts_at')
        .eq('id', ev.id)
        .maybeSingle();
      const now = again as { status: string; starts_at: string } | null;
      if (now && Date.parse(now.starts_at) === Date.parse(order.needed_by)) {
        return { state: 'in_step', eventStatus: now.status };
      }
      report('drift', { neededBy: order.needed_by, eventStartsAt: now?.starts_at ?? ev.starts_at, moveError: moveErr?.message ?? null });
      return { state: 'drift', eventStatus: now?.status ?? ev.status };
    } catch (e) {
      report('unknown', { error: e instanceof Error ? e.message : String(e) });
      return { state: 'unknown', eventStatus: null };
    }
  }

  /**
   * A revision's order is past approval and has no Schedule entry (it had no
   * needed-by when it was approved, or an earlier insert failed): the one
   * writer of new order events adds it at the order's needed-by, and what
   * happened is said as the screens say it. Met as 23505 (an approval's
   * deferred insert or another revision won), the entry found is brought in
   * step with the order.
   */
  private async addMissingOrderEvent(
    row: OrderRequestRow,
    timeZone: string,
  ): Promise<{ schedule: NeededBySchedule; eventStatus: string | null }> {
    const write = await this.autoScheduleFromOrder(row, timeZone);
    switch (write.made) {
      case 'created':
        return { schedule: 'created', eventStatus: write.eventStatus };
      case 'closed':
        return { schedule: 'left_closed', eventStatus: write.eventStatus };
      case 'unsettled':
        return { schedule: 'not_moved', eventStatus: write.eventStatus };
      case 'exists': {
        const step = await this.bringOrderEventInStep(row.id, timeZone);
        if (step.state === 'in_step') return { schedule: 'created', eventStatus: step.eventStatus };
        if (step.state === 'moved') return { schedule: 'moved', eventStatus: step.eventStatus };
        if (step.state === 'closed') return { schedule: 'left_closed', eventStatus: step.eventStatus };
        return { schedule: 'not_moved', eventStatus: step.eventStatus };
      }
      default:
        return { schedule: 'not_added', eventStatus: null };
    }
  }

  /**
   * Change an open order's needed-by, with a reason (F2-4, plan D21). The
   * order's Schedule entry moves with it in the same transaction
   * (revise_order_needed_by, 0383): its start, its description and its
   * reminders, armed again for the new time. Nothing is emailed or notified:
   * the requester's delivery-request draft is unchanged and opens only on
   * their tap (Outlook rule 1).
   *
   * Gates, as the function's own: the orders module, orders:approve (the
   * approve gate, MFA step-up included; a manager passes by role), write
   * access to the order's warehouse. The function repeats every one in its
   * body, and adds the closed statuses, the arguments and the stale-version
   * check under the order's lock.
   *
   * The wall clock is converted in the ORGANIZATION's zone (strictly: a time
   * that does not exist there, the spring-forward hour or Feb 30, is refused,
   * never shifted). The zone is read here, and a failed read refuses rather
   * than guess one: a wrong zone writes a wrong instant.
   *
   * One serial chain: the order, the org's zone and the caller's warehouse
   * access are read in parallel, then the function. An order past approval
   * that has no Schedule entry (it had no needed-by when approved) gets one
   * from autoScheduleFromOrder, the one writer of new order events, awaited.
   * Audited (order_request.needed_by_revised: from, to, reason) and broadcast
   * only when the date changed; an equal value changed nothing.
   */
  async reviseNeededBy(input: ReviseNeededByInput): Promise<NeededByRevisionOutcome> {
    try {
      return await this.reviseNeededByIn(input);
    } catch (e) {
      // A refusal is the caller's answer. A fault is reported with its cause
      // (the action and the route show only core's generic sentence).
      if (e instanceof ServiceError && e.code === 'internal_error') {
        void reportSrvError(e.internalDetail ? new Error(e.internalDetail) : e, {
          tag: 'orders.needed_by_failed',
          organizationId: this.ctx.organizationId,
          extra: { orderId: input.id, detail: e.internalDetail ?? null },
        });
      }
      throw e;
    }
  }

  private async reviseNeededByIn(input: ReviseNeededByInput): Promise<NeededByRevisionOutcome> {
    if (!isModuleEnabled(this.ctx, 'orders')) {
      throw neededByRefusal('module_disabled', NEEDED_BY_MODULE_OFF_COPY, 'module_disabled');
    }
    // Refused in core's words, not the generic "Missing permission". The MFA
    // step-up is left to assertPermission, which words it for the step-up
    // prompt; it still runs below, so this only re-words a refusal.
    if (!(this.ctx.mfaRequired && !this.ctx.mfaSatisfied) && !can(this.ctx, 'orders:approve')) {
      throw neededByRefusal('forbidden', NEEDED_BY_NOT_APPROVER_COPY, 'forbidden');
    }
    assertPermission(this.ctx, 'orders:approve');

    const reason = normalizeNeededByReason(input.reason);
    if (!reason) {
      throw neededByRefusal('validation_error', NEEDED_BY_REASON_REQUIRED_COPY, 'reason_required');
    }
    // The value the caller saw goes to the function as it was read (a
    // PostgREST timestamp can carry microseconds a JS Date would drop, and
    // the stale check compares it exactly); it only has to be an instant.
    const expected = input.expectedNeededBy;
    if (expected !== null && isoOrNull(expected) === null) {
      throw neededByRefusal('validation_error', NEEDED_BY_RELOAD_COPY, 'failed');
    }
    const hasLocal = typeof input.neededByLocal === 'string';
    const hasAt = typeof input.neededByAt === 'string';
    if (hasLocal === hasAt) {
      // Both entry points validate this first; reaching it is a caller's bug.
      throw new ServiceError('internal_error', 'reviseNeededBy takes exactly one of neededByLocal and neededByAt');
    }

    const orgId = this.ctx.organizationId;
    // The caller's warehouse access starts with the reads (it may read the
    // caller's assignments); abandoned unawaited when the order is missing,
    // so its rejection is marked observed.
    const accessRead = getWarehouseAccess(this.ctx);
    accessRead.catch(() => {});
    const [orderRes, orgRes] = await Promise.all([
      this.ctx.supabase
        .from('order_requests')
        .select(NEEDED_BY_ORDER_COLUMNS)
        .eq('organization_id', orgId)
        .eq('id', input.id)
        .maybeSingle(),
      this.ctx.supabase.from('organizations').select('timezone').eq('id', orgId).maybeSingle(),
    ]);
    if (orderRes.error) throw new ServiceError('internal_error', orderRes.error.message);
    const order = orderRes.data as
      | (Pick<
          OrderRequestRow,
          | 'id'
          | 'organization_id'
          | 'warehouse_id'
          | 'status'
          | 'needed_by'
          | 'order_number'
          | 'fulfillment_type'
          | 'requester_name'
          | 'assigned_delivery_user_id'
        >)
      | null;
    if (!order) throw neededByRefusal('not_found', NEEDED_BY_NOT_FOUND_COPY, 'not_found');
    try {
      await this.assertOrderWarehouseAccess(order.warehouse_id, 'write', accessRead);
    } catch (e) {
      if (isWarehouseForbidden(e)) {
        // As Hold (small fixes slice 2 review): the one sentence for an order
        // outside the caller's warehouses; a viewer keeps the date's own.
        throw neededByRefusal(
          'forbidden',
          this.ctx.role === 'viewer' ? NEEDED_BY_NO_WAREHOUSE_ACCESS_COPY : ORDER_WAREHOUSE_WRITE_REFUSED_COPY,
          'forbidden',
        );
      }
      // A failed access read arrives already as the date's retryable shape
      // (conflict, reason 'failed', retryable): see assertOrderWarehouseAccess.
      throw e;
    }
    // A member can always read their own org's row; a failed or empty read is
    // a fault, and converting in a guessed zone would write a wrong instant.
    if (orgRes.error || !orgRes.data) {
      if (orgRes.error) {
        void reportSrvError(new Error(orgRes.error.message), {
          tag: 'orders.needed_by_timezone',
          organizationId: orgId,
          extra: { orderId: input.id },
        });
      }
      throw neededByRefusal('conflict', NEEDED_BY_TIMEZONE_UNREADABLE_COPY, 'timezone_unreadable', {
        retryable: true,
      });
    }
    const timeZone = resolveOrgTimezone((orgRes.data as { timezone: string | null }).timezone);

    if (input.onlyWhenPending && order.status !== 'pending_approval') {
      throw neededByRefusal('conflict', NEEDED_BY_NOT_PENDING_COPY, 'not_pending');
    }

    const neededByMs = hasLocal
      ? wallClockToInstant(input.neededByLocal as string, timeZone)
      : (() => {
          const t = Date.parse(input.neededByAt as string);
          return Number.isFinite(t) ? t : null;
        })();
    if (neededByMs === null) {
      throw neededByRefusal('validation_error', neededByInvalidTimeCopy(timeZone), 'invalid_time');
    }
    // The function refuses the same (needed_by_out_of_range); said here before
    // anything is sent.
    if (!isNeededByWithinReach(neededByMs, Date.now())) {
      throw neededByRefusal('validation_error', NEEDED_BY_OUT_OF_RANGE_COPY, 'needed_by_out_of_range');
    }
    // A wall clock equal to the stored needed-by's (the dialog and the sheet
    // start from it) names the STORED instant: converting it back could land
    // on the other occurrence of a repeated fall-back hour, or drop the
    // seconds a stored value carries, and turn a save of only a reason into a
    // move of the Schedule entry that clears its reminder stamps.
    const neededBy =
      hasLocal && order.needed_by && sameWallClock(order.needed_by, input.neededByLocal as string, timeZone)
        ? order.needed_by
        : new Date(neededByMs).toISOString();

    const { data, error } = await this.ctx.supabase.rpc('revise_order_needed_by', {
      p_id: input.id,
      p_needed_by: neededBy,
      p_expected_needed_by: expected,
      p_reason: reason,
      p_event_details: orderScheduleEventDetails(
        { id: order.id, orderNumber: order.order_number, neededBy },
        timeZone,
      ),
    });
    if (error) throw neededByRevisionError(error, timeZone);
    let result: NeededByRevisionResult;
    try {
      result = parseNeededByRevisionResult(data);
    } catch (e) {
      throw new ServiceError(
        'internal_error',
        `revise_order_needed_by answered a shape it should not: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    let schedule: NeededBySchedule;
    let eventStatus = result.eventStatus;
    const missingEvent = result.eventId === null && orderBelongsOnSchedule(result.status);
    if (missingEvent) {
      // Past approval with no Schedule entry: the approval found no needed-by
      // and so made none, or an earlier insert failed. The one writer of new
      // order events makes it now at the order's needed-by, with the same
      // description. On an unchanged save too: that is how a person adds an
      // entry the screens said "couldn't be added just now".
      ({ schedule, eventStatus } = await this.addMissingOrderEvent(
        { ...order, status: result.status, needed_by: result.neededBy } as unknown as OrderRequestRow,
        timeZone,
      ));
    } else if (!result.changed) schedule = 'unchanged';
    else if (result.eventUpdated) schedule = 'moved';
    else if (result.eventId !== null) {
      // An open entry the database left alone belongs to a warehouse the member
      // may not write: the order moved, the entry did not (a closed entry is
      // left as it was).
      schedule = result.eventStatus && OPEN_EVENT_STATUSES.includes(result.eventStatus) ? 'not_moved' : 'left_closed';
    } else schedule = 'none_yet';

    if (result.changed) {
      await audit(
        {
          event: 'order_request.needed_by_revised',
          entityType: 'order_request',
          entityId: input.id,
          warehouseId: order.warehouse_id,
          before: { needed_by: result.previous },
          after: { needed_by: result.neededBy },
          reason,
          extra: { from: result.previous, to: result.neededBy, schedule, event_id: result.eventId },
        },
        this.ctx,
      );
    }
    return { ...result, eventStatus, schedule, timeZone };
  }

  /**
   * Approve a knowingly-short order: reserve what's available now and let the
   * unreservable remainder backorder at hand-over. The permissive sibling of
   * approve() — the strict path still refuses short orders. Manager+ only.
   */
  async approvePartial(id: string): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'orders:approve');
    await this.requireWarehouseAccess(id, 'write');
    const { data, error } = await this.ctx.supabase.rpc('approve_partial', { p_id: id });
    if (error) {
      // A session that owes its authenticator code: the step-up refusal.
      const owesCode = aal2DatabaseRefusal(error);
      if (owesCode) throw owesCode;
      const rental = await this.rentalLineRefusal(id, error);
      if (rental) throw rental;
      const msg = error.message ?? '';
      if (msg.includes('order_request_not_found'))
        throw new ServiceError('not_found', 'Order request not found');
      // 0390: the database asks orders:approve alone, as assertPermission did.
      // Slice E (0416): the function's own warehouse refusal, before the
      // 'forbidden' arm below reads it as a missing permission.
      const outside = orderWarehouseRefusal(error);
      if (outside) throw outside;
      if (msg.includes('forbidden'))
        throw permissionRefusal('orders:approve');
      // Core's words, the ones the approve-partial dialog (web) and sheet
      // (phone) show when they see the order move on before Confirm: the same
      // state reads the same whichever side notices it first (F2-3 walk D1).
      if (msg.includes('invalid_status_transition'))
        throw new ServiceError('validation_error', partialActionMovedOnCopy('approve_partial'));
      // 0365: approve_partial refuses a line-less order too, as approve does.
      if (msg.includes('order_has_no_lines'))
        throw new ServiceError(
          'validation_error',
          'This order has no items. Add at least one before approving.',
        );
      if (msg.includes('item_warehouse_mismatch'))
        throw new ServiceError(
          'validation_error',
          'A line references an item from a different warehouse than the request.',
        );
      const busy = orderBusyRefusal(error);
      if (busy) throw busy;
      throw new ServiceError('internal_error', msg);
    }
    const row = data as OrderRequestRow;
    await audit(
      { event: 'order_request.approved', entityType: 'order_request', entityId: id },
      this.ctx,
    );
    defer(() => this.notifyEmail(row, 'approved'));
    void dispatchEvent(this.ctx.organizationId, 'order.approved', {
      id,
      orderNumber: formatOrderNumber(row.order_number) ?? id.slice(0, 8).toUpperCase(),
      approvedBy: this.ctx.userId,
    });
    defer(() => this.autoScheduleFromOrder(row));
    return row;
  }

  async generatePickSlip(id: string): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'orders:approve');
    await this.requireWarehouseAccess(id, 'write');
    const { data: row, error } = await this.ctx.supabase
      .from('order_requests')
      .select('*')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('not_found', 'Order not found');
    if ((row as OrderRequestRow).status !== 'approved') {
      throw new ServiceError(
        'validation_error',
        'Pick slip can only be generated from an approved order.',
      );
    }
    // Compare-and-set (SP-069). The status check above ran in a SEPARATE
    // SELECT, and the transition trigger short-circuits a same-status write
    // (0289: `if v_old is not distinct from v_new then return new`), so two
    // overlapping requests both passed the check and both writes landed —
    // re-stamping pick_slip_generated_at, which silently un-stales an
    // already-stale slip. Pin the expected status ON the write and refuse when
    // it matched no row; `deny()` has used this shape all along.
    const { data: updated, error: updErr } = await this.ctx.supabase
      .from('order_requests')
      .update({
        status: 'pick_slip_generated',
        pick_slip_generated_at: new Date().toISOString(),
        pick_slip_generated_by: this.ctx.userId,
      })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .eq('status', 'approved')
      .select('*')
      .maybeSingle();
    if (updErr) {
      // Returns RX-2: the return-first gate (0396) holds an exchange
      // replacement until its RMA has the returned item or a manager
      // released it early; refused by its hint in core's words.
      const refusal = replacementRefusal(updErr);
      if (refusal) throw refusal;
      const rental = await this.rentalLineRefusal(id, updErr);
      if (rental) throw rental;
      // RX-2 review S4: a lock wait, a timeout or a deadlock is busy, not a fault.
      const busy = orderBusyRefusal(updErr);
      if (busy) throw busy;
      throw new ServiceError('internal_error', updErr.message);
    }
    if (!updated)
      throw new ServiceError('conflict', 'Order status changed — refresh and try again.');
    await audit(
      { event: 'order.pick_slip_generated', entityType: 'order_request', entityId: id },
      this.ctx,
    );
    return updated as OrderRequestRow;
  }

  async recordPickedLine(orderId: string, lineId: string, qty: number): Promise<void> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'items:update');
    // Warehouse-scope gate: the caller must be able to write to THIS order's
    // warehouse. The order id is the canonical entity we permission-check.
    await this.requireWarehouseAccess(orderId, 'write');
    // CRITICAL: the RPC picks by lineId and derives the order FROM the line,
    // checking only an org-level staff role — it does NOT verify the line
    // belongs to `orderId`. So without this check a warehouse-A picker could
    // pass a lineId from another warehouse's order (same org) and tamper with
    // its pick state, bypassing the warehouse gate above. Verify the line is on
    // the gated order before touching it. ctx.supabase is RLS-scoped, so the
    // line is also necessarily in the caller's org.
    const { data: lineRow, error: lineErr } = await this.ctx.supabase
      .from('order_request_lines')
      .select('id')
      .eq('id', lineId)
      .eq('order_request_id', orderId)
      .maybeSingle();
    if (lineErr) throw new ServiceError('internal_error', 'Could not verify the pick line.');
    if (!lineRow) throw new ServiceError('not_found', 'That line is not on this order.');

    const { error } = await this.ctx.supabase.rpc('partial_pick_line', {
      p_line_id: lineId,
      p_qty: qty,
    });
    if (error) {
      const msg = error.message ?? '';
      if (msg.includes('over_pick'))
        throw new ServiceError('validation_error', 'Picked quantity exceeds requested.');
      if (msg.includes('order_request_line_not_found'))
        throw new ServiceError('not_found', 'Line not found.');
      if (msg.includes('not_assigned_picker'))
        throw new ServiceError(
          'forbidden',
          'This order is assigned to another picker. Claim it or ask a manager to reassign it.',
        );
      if (msg.includes('forbidden'))
        throw new ServiceError('forbidden', 'Not allowed to pick on this order.');
      if (msg.includes('invalid_status_transition'))
        throw new ServiceError('validation_error', 'Order is not in a pickable status.');
      // Don't leak the raw Postgres/RPC text to a Bearer caller.
      const busy = orderBusyRefusal(error);
      if (busy) throw busy;
      throw new ServiceError('internal_error', 'Could not record the pick.');
    }
  }

  /**
   * The pick screen's racks (0495 pick_rack_options): per order line, the
   * places in the order's warehouse holding its item that the caller may see,
   * in the order the draw engine takes them, with the automatic split of the
   * line's owed quantity worked out by the database (what it takes from each
   * listed place, and one number a line for places not listed). Read-only.
   */
  async pickRackOptions(orderId: string): Promise<PickRackOption[]> {
    assertModuleEnabled(this.ctx, 'orders');
    await this.requireWarehouseAccess(orderId, 'read');
    const { data, error } = await this.ctx.supabase.rpc('pick_rack_options', {
      p_order_id: orderId,
    });
    if (error) {
      if ((error.message ?? '') === 'order_request_not_found')
        throw new ServiceError('not_found', 'Order request not found');
      if ((error.message ?? '') === 'module_disabled')
        throw new ServiceError('module_disabled', 'Orders module is not enabled');
      throw new ServiceError('internal_error', error.message);
    }
    type Row = {
      line_id: string;
      item_id: string;
      location_id: string;
      location_name: string;
      location_kind: string | null;
      parent_name: string | null;
      quantity: number | string;
      list_order: number;
      suggested_for: number | string;
      suggested_take: number | string;
      unlisted_take: number | string;
    };
    return ((data ?? []) as Row[]).map((r) => ({
      lineId: r.line_id,
      itemId: r.item_id,
      locationId: r.location_id,
      locationName: r.location_name,
      locationKind: r.location_kind,
      parentName: r.parent_name,
      quantity: Number(r.quantity),
      listOrder: Number(r.list_order),
      suggestedFor: Number(r.suggested_for),
      suggestedTake: Number(r.suggested_take),
      unlistedTake: Number(r.unlisted_take),
    }));
  }

  /**
   * Complete picking. `racks` (0495) names the racks the picker took a line
   * from: those lines are drawn from exactly those holdings, every other line
   * in the automatic order. No racks (or an empty list) is complete_picking
   * exactly. A refused choice answers its own sentence (core
   * PICK_RACK_REFUSAL_COPY) with details { reason: the code, lineId,
   * locationId }, and nothing is drawn. Since 0496 a pick takes stock only
   * from its order's warehouse (live places there or at organization level):
   * a line it cannot cover there answers core pickShortInWarehouseSentence
   * with details { reason: 'pick_short_in_warehouse', itemId, lineId,
   * available, picking, staging }, and nothing is drawn.
   */
  async completePicking(id: string, racks?: readonly PickRackLineChoice[] | null): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'items:update');
    await this.requireWarehouseAccess(id, 'write');
    const chosen = (racks ?? []).filter((l) => l.racks.length > 0);
    const { data, error } =
      chosen.length > 0
        ? await this.ctx.supabase.rpc('complete_picking_with_racks', {
            p_order_id: id,
            p_racks: chosen.map((l) => ({
              line_id: l.lineId,
              racks: l.racks.map((r) => ({ location_id: r.locationId, quantity: r.quantity })),
            })),
          })
        : await this.ctx.supabase.rpc('complete_picking', {
            p_order_id: id,
          });
    if (error) {
      // A session that owes its authenticator code: the step-up refusal.
      const owesCode = aal2DatabaseRefusal(error);
      if (owesCode) throw owesCode;
      const msg = error.message ?? '';
      // 0495's refusals: the code is our RAISE text, compared, never answered.
      const rackCode = PICK_RACK_REFUSAL_CODES.find((c) => c === msg) ?? null;
      if (rackCode) {
        const d = parsePickRackRefusalDetail(error.details);
        // A rack that holds less, or no longer holds the item, is stock that
        // moved since the screen was read: a conflict. The rest is the
        // choice itself.
        throw new ServiceError(
          rackCode === 'pick_rack_short' || rackCode === 'pick_rack_not_holding' ? 'conflict' : 'validation_error',
          pickRackRefusalSentence(rackCode, d),
          { reason: rackCode, lineId: d.lineId, locationId: d.locationId },
        );
      }
      if (msg === PICK_SHORT_IN_WAREHOUSE) {
        const d = parsePickShortInWarehouseDetail(error.details);
        // The line and its item's name, so the sentence names the item and
        // the screen lands on the line (two lines of one item: the first).
        let lineId: string | null = null;
        let itemName: string | null = null;
        if (d.itemId) {
          try {
            const { data: ln } = await this.ctx.supabase
              .from('order_request_lines')
              .select('id, item:inventory_items!item_id(name)')
              .eq('order_request_id', id)
              .eq('item_id', d.itemId)
              .order('created_at', { ascending: true })
              .limit(1);
            const row = ((ln ?? []) as {
              id: string;
              item: { name: string } | { name: string }[] | null;
            }[])[0];
            const it = row ? (Array.isArray(row.item) ? row.item[0] : row.item) : null;
            lineId = row?.id ?? null;
            itemName = it?.name ?? null;
          } catch {
            /* the sentence still says what to do without the name */
          }
        }
        throw new ServiceError('conflict', pickShortInWarehouseSentence(d, itemName), {
          reason: PICK_SHORT_IN_WAREHOUSE,
          itemId: d.itemId,
          lineId,
          available: d.available,
          picking: d.picking,
          staging: d.staging,
        });
      }
      if (msg.includes('insufficient_placed_stock')) {
        // Name the order's items so the picker knows exactly what to put away.
        let items = '';
        try {
          const { data: ln } = await this.ctx.supabase
            .from('order_request_lines')
            .select(
              'quantity_requested, quantity_fulfilled, item:inventory_items!item_id(name, sku)',
            )
            .eq('order_request_id', id);
          items = (
            (ln ?? []) as {
              quantity_requested: number;
              quantity_fulfilled: number;
              item: { name: string; sku: string } | { name: string; sku: string }[] | null;
            }[]
          )
            .map((l) => {
              const it = Array.isArray(l.item) ? l.item[0] : l.item;
              const owed = lineOwedUnits({
                quantityRequested: l.quantity_requested,
                quantityFulfilled: l.quantity_fulfilled,
              });
              return it ? `${it.name} (${it.sku}), ${owed} needed` : null;
            })
            .filter(Boolean)
            .join('; ');
        } catch {
          /* message still useful without the list */
        }
        // Core's sentence (F2-1): the draw engine (0373) takes racks,
        // crates, Sites and Unplaced, never Staging, and raises this when
        // they hold less than the batch: units in Staging, or stock on record
        // that no location holds. The sentence names both and claims neither
        // (the old text blamed Unplaced stock, which picking does take).
        throw new ServiceError(
          'validation_error',
          `${INSUFFICIENT_PLACED_STOCK_COPY}${items ? ` Lines on this order: ${items}.` : ''}`,
        );
      }
      if (msg.includes('insufficient_stock'))
        throw new ServiceError(
          'validation_error',
          'Not enough stock to complete picking. Reduce picked quantities or top up the short items.',
        );
      if (msg.includes('invalid_status_transition'))
        throw new ServiceError('validation_error', 'Order is no longer being picked.');
      // 0499: an order outside the caller's organizations (for example an
      // "act as" seat that expired after the read above) is not found.
      if (msg.includes('order_request_not_found'))
        throw new ServiceError('not_found', 'Order not found.');
      if (msg.includes('not_assigned_picker'))
        throw new ServiceError(
          'forbidden',
          'Only the assigned picker or a manager can complete picking for this order.',
        );
      if (msg.includes('forbidden'))
        throw new ServiceError('forbidden', 'Not allowed to complete picking on this order.');
      const busy = orderBusyRefusal(error);
      if (busy) throw busy;
      throw new ServiceError('internal_error', 'Could not complete picking.');
    }
    // complete_picking draws the picked batch off the shelf (adjust_stock).
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'order.complete_picking');
    const row = data as OrderRequestRow;
    await audit(
      {
        event: 'order.picking_complete',
        entityType: 'order_request',
        entityId: id,
        // The racks the picker chose (0495): ids and quantities only.
        ...(chosen.length > 0
          ? {
              extra: {
                racks: chosen.map((l) => ({
                  line_id: l.lineId,
                  racks: l.racks.map((r) => ({ location_id: r.locationId, quantity: r.quantity })),
                })),
              },
            }
          : {}),
      },
      this.ctx,
    );
    return row;
  }

  /**
   * Resume fulfillment of a backordered order — reserve newly-available stock
   * up to each line's owed and re-open the pick + signature cycle (→
   * pick_slip_generated). Manager+ only; the RPC enforces backordered-only and
   * refuses when nothing is fulfillable yet.
   */
  async resumeFulfillment(id: string): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'orders:approve');
    await this.requireWarehouseAccess(id, 'write');
    const { data, error } = await this.ctx.supabase.rpc('resume_fulfillment', { p_id: id });
    if (error) {
      // Returns RX-2: a backordered replacement resumes into picking only
      // once the return-first gate is open.
      const refusal = replacementRefusal(error);
      if (refusal) throw refusal;
      const rental = await this.rentalLineRefusal(id, error);
      if (rental) throw rental;
      const msg = error.message ?? '';
      if (msg.includes('order_request_not_found'))
        throw new ServiceError('not_found', 'Order not found.');
      if (msg.includes('no_fulfillable_stock'))
        throw new ServiceError(
          'validation_error',
          'No stock is available yet to fulfill the backordered items. Top up the short items first.',
        );
      // Slice E (0416): the function's own warehouse refusal, before the
      // 'forbidden' arm below reads it as a missing permission.
      const outside = orderWarehouseRefusal(error);
      if (outside) throw outside;
      if (msg.includes('forbidden'))
        throw permissionRefusal('orders:approve');
      // Core's words, as approvePartial's (the resume sheet and dialog say
      // them when the order moves on under the preview).
      if (msg.includes('invalid_status_transition'))
        throw new ServiceError('validation_error', partialActionMovedOnCopy('resume'));
      const busy = orderBusyRefusal(error);
      if (busy) throw busy;
      throw new ServiceError('internal_error', 'Could not resume fulfillment.');
    }
    const row = data as OrderRequestRow;
    await audit(
      { event: 'order.fulfillment_resumed', entityType: 'order_request', entityId: id },
      this.ctx,
    );
    return row;
  }

  /**
   * Reopen picking on a picked/packed (pre-signature) order — rewind to
   * picking_in_progress so a manager can fix a miscount. Reason-required +
   * audited; the RPC reverses complete_picking's stock draw, restores
   * reservations, preserves quantity_picked, and refuses once signed. Manager+
   * only (orders:approve, which also enforces the org MFA/AAL2 step-up). The
   * RPC only VALIDATES the reason — it does not persist it anywhere, so the
   * audit call below is the ONE place it is recorded.
   */
  async reopenPicking(id: string, reason: string): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'orders:approve');
    if (!reason || reason.trim() === '') {
      throw new ServiceError('validation_error', 'A reason is required to reopen picking.', {
        reason: 'reopen_reason_required',
      });
    }
    await this.requireWarehouseAccess(id, 'write');
    const { data, error } = await this.ctx.supabase.rpc('reopen_picking', {
      p_id: id,
      p_reason: reason.trim(),
    });
    if (error) {
      const msg = error.message ?? '';
      // The RPC checks auth before anything else; ctx.supabase is normally
      // already user-authenticated by the time a service method runs, so this
      // is defense-in-depth for a session that expired mid-request.
      if (msg.includes('unauthenticated'))
        throw new ServiceError('unauthenticated', 'You must be signed in to reopen picking.');
      if (msg.includes('order_request_not_found'))
        throw new ServiceError('not_found', 'Order not found.');
      if (msg.includes('reopen_reason_required'))
        throw new ServiceError('validation_error', 'A reason is required to reopen picking.', {
          reason: 'reopen_reason_required',
        });
      if (msg.includes('already_signed'))
        throw new ServiceError(
          'conflict',
          "This order has been signed for and can't be reopened.",
        );
      // Slice E (0416): the function's own warehouse refusal, before the
      // 'forbidden' arm below reads it as a missing permission.
      const outside = orderWarehouseRefusal(error);
      if (outside) throw outside;
      if (msg.includes('forbidden'))
        throw permissionRefusal('orders:approve');
      if (msg.includes('invalid_status_transition'))
        throw new ServiceError(
          'validation_error',
          "This order isn't at a stage that can be reopened.",
        );
      // Covers the RPC's defensive unplaced_location_not_found (P0002) too —
      // an internal-configuration failure, not something the caller can fix.
      const busy = orderBusyRefusal(error);
      if (busy) throw busy;
      throw new ServiceError('internal_error', 'Could not reopen picking.');
    }
    // reopen_picking gives complete_picking's draw back to the shelf through
    // adjust_stock. The web reopenPickingAction only revalidated the order
    // pages (the v1 transition route did invalidate), so after a manager
    // reopened an order on the web the Items list kept showing the picked
    // units as gone for up to the 60s TTL.
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'order.reopen_picking');
    const row = data as OrderRequestRow;
    await audit(
      {
        event: 'order.picking_reopened',
        entityType: 'order_request',
        entityId: id,
        reason: reason.trim(),
      },
      this.ctx,
    );
    return row;
  }

  /**
   * Close a backordered order as delivered-partial (→ completed). Keeps
   * quantity_fulfilled as the record of what was provided and releases the hold
   * on the un-shipped remainder; no stock moves. Manager+ only.
   */
  async closePartial(id: string): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'orders:approve');
    await this.requireWarehouseAccess(id, 'write');
    const { data, error } = await this.ctx.supabase.rpc('close_partial', { p_id: id });
    if (error) {
      // Returns RX-2 (0396 security F-1): the header guard refuses a
      // replacement's close-partial from anywhere but its RMA, by the cancel
      // guard's hint; mapped before the message checks below.
      const refusal = replacementRefusal(error);
      if (refusal) throw refusal;
      const msg = error.message ?? '';
      if (msg.includes('order_request_not_found'))
        throw new ServiceError('not_found', 'Order not found.');
      // Slice E (0416): the function's own warehouse refusal, before the
      // 'forbidden' arm below reads it as a missing permission.
      const outside = orderWarehouseRefusal(error);
      if (outside) throw outside;
      if (msg.includes('forbidden'))
        throw permissionRefusal('orders:approve');
      if (msg.includes('invalid_status_transition'))
        throw new ServiceError(
          'validation_error',
          'Only a backordered order can be closed as delivered-partial.',
        );
      const busy = orderBusyRefusal(error);
      if (busy) throw busy;
      throw new ServiceError('internal_error', 'Could not close the order.');
    }
    const row = data as OrderRequestRow;
    await audit(
      { event: 'order.closed_partial', entityType: 'order_request', entityId: id },
      this.ctx,
    );
    // close_partial drives the order to the terminal 'completed' state, so
    // downstream order.completed consumers (accounting export, webhooks) must
    // see it too — otherwise the order shows open/backordered there forever.
    // The sign-route completion fires this; the manager close path must match.
    void dispatchEvent(this.ctx.organizationId, 'order.completed', {
      id,
      orderNumber: formatOrderNumber(row.order_number) ?? id.slice(0, 8).toUpperCase(),
      closedPartial: true,
    });
    // Return-prompt email (returns-access Unit A): close-partial reaches the
    // terminal 'completed' state WITHOUT any signature, so the requester
    // would otherwise never get the self-service return link the sign route
    // sends. The units from the earlier partial hand-over are returnable.
    // Best-effort + marker-deduped (0278) — never fails the close.
    try {
      await maybeSendReturnPrompt(createAdminClient(), id, {
        appUrl: process.env.NEXT_PUBLIC_APP_URL ?? 'https://stockpilotusa.com',
      });
    } catch {
      /* best-effort — the order is closed regardless */
    }
    return row;
  }

  /**
   * Record a PHYSICAL (paper) signature at hand-over — the in-app sibling of
   * the public sign page. The confirm_physical_signature RPC (0248) enforces
   * authorization (manager+ OR the assigned delivery driver), the unsigned +
   * hand-over-status guards, and runs the exact same partial-fulfillment fork
   * as the digital path (owed > 0 → backordered, else completed). This method
   * then fires the same requester notifications/events the sign route does,
   * so the customer experience is identical however the pen met paper —
   * including (returns-access Unit A) the one-time self-service return-link
   * email, deduped against the digital path via the 0278 marker.
   */
  async confirmPhysicalSignature(id: string, signerName: string): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    // The authenticator answer first (mfaGateError, as assertPermission gives
    // it), for a manager and for the assigned driver alike. No permission is
    // asserted here: the RPC's own gate admits the assigned delivery driver,
    // who may legitimately lack orders:approve.
    if (this.ctx.mfaRequired && !this.ctx.mfaSatisfied) throw mfaGateError(this.ctx);
    const trimmed = signerName.trim();
    if (!trimmed) throw new ServiceError('validation_error', 'Signer name is required.');

    // S39: the order is read in THIS organization first, and a miss refuses
    // before the function. confirm_physical_signature decides on the ORDER's
    // own organization (a manager there, or the assigned driver), so for a
    // member of two organizations a page left open after a switch recorded the
    // other organization's signature while the audit row (with the signer's
    // name), the requester notices, the webhooks and the live update below
    // went to this one. It runs beside the prior-shipped read; a miss rejects
    // the pair, so not_found is decided before anything else.
    //
    // Prior-shipped total BEFORE the hand-over — >0 means this completion is a
    // backorder remainder arriving, which gets its own requester notice.
    const [, { data: priorLines }] = await Promise.all([
      readInActiveOrg(this.ctx, 'order_requests', id, 'Order not found.'),
      this.ctx.supabase
        .from('order_request_lines')
        .select('quantity_fulfilled')
        .eq('order_request_id', id),
    ]);
    const priorFulfilled = ((priorLines ?? []) as { quantity_fulfilled: number | null }[]).reduce(
      (s, l) => s + (Number(l.quantity_fulfilled) || 0),
      0,
    );

    const { data, error } = await this.ctx.supabase.rpc('confirm_physical_signature', {
      p_id: id,
      p_signer_name: trimmed,
    });
    if (error) {
      const msg = error.message ?? '';
      if (msg.includes('order_request_not_found'))
        throw new ServiceError('not_found', 'Order not found.');
      if (msg.includes('forbidden'))
        throw new ServiceError(
          'forbidden',
          'Only a manager or the assigned driver can record a physical signature.',
        );
      if (msg.includes('already_signed'))
        throw new ServiceError('conflict', 'This order already has a signature.');
      if (msg.includes('invalid_status_transition'))
        throw new ServiceError(
          'validation_error',
          'A signature can only be recorded once the order is staged or in transit.',
        );
      if (msg.includes('signer_name_required'))
        throw new ServiceError('validation_error', 'Signer name is required.');
      const busy = orderBusyRefusal(error);
      if (busy) throw busy;
      throw new ServiceError('internal_error', 'Could not record the signature.');
    }
    const row = data as OrderRequestRow;

    await audit(
      {
        event: 'order_request.status_changed',
        entityType: 'order_request',
        entityId: id,
        extra: { signatureMethod: 'physical', signerName: trimmed, status: row.status },
      },
      this.ctx,
    );

    // Post-hand-over notifications — identical outcomes to the sign route.
    try {
      const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'https://stockpilotusa.com';
      // WHO the requester is and whether they muted order emails, resolved
      // as the sign route resolves them (L94, server/lib/requester-contact):
      // a member who placed their own order has an empty requester_email
      // column, so their address is their user_profiles row, and their
      // opt-out is read on their id alone (a failed read counts as opted out).
      // A3 unchanged: a requester who deleted their account is never emailed
      // again, not even at the address the order kept. The RPC returns the
      // whole row, so the marker is on it (requesterAccountDeleted reads it
      // only for a narrow row). Docket S36: a member's own address only while
      // they are a current member of the order's organization.
      const admin = createAdminClient();
      const requesterGone = await this.requesterAccountDeleted(row);
      const contact = requesterGone
        ? { email: null, name: null }
        : await resolveRequesterContact(
            admin,
            {
              organization_id: row.organization_id ?? this.ctx.organizationId,
              requester_user_id: row.requester_user_id ?? null,
              requester_name: row.requester_name ?? null,
              requester_email: row.requester_email ?? null,
              requester_deleted_at: row.requester_deleted_at ?? null,
            },
            { tag: 'orders.physical_signature.requester_member_check', orderId: id },
          );
      const noticeEmail = contact.email;
      const noticeName = contact.name;
      const emailOptedOut = await requesterEmailOptedOut(admin, row.requester_user_id ?? null, {
        tag: 'orders.physical_signature.pref_read',
        orderId: id,
      });

      const { data: aggLines } = await this.ctx.supabase
        .from('order_request_lines')
        .select('quantity_requested, quantity_fulfilled')
        .eq('order_request_id', id);
      const aggRows = (aggLines ?? []) as {
        quantity_requested: number | null;
        quantity_fulfilled: number | null;
      }[];
      const totalRequested = aggRows.reduce((s, l) => s + (Number(l.quantity_requested) || 0), 0);
      const totalFulfilled = aggRows.reduce((s, l) => s + (Number(l.quantity_fulfilled) || 0), 0);

      if (row.status === 'backordered') {
        await notifyRequesterBackordered({
          organizationId: this.ctx.organizationId,
          orderId: id,
          requesterUserId: row.requester_user_id ?? null,
          requesterEmail: noticeEmail,
          requesterName: noticeName,
          appUrl,
          provided: totalFulfilled,
          requested: totalRequested,
          owed: Math.max(0, totalRequested - totalFulfilled),
          emailOptedOut,
          // The number the app shows (L91); null falls back to the short id.
          orderNumber: formatOrderNumber(row.order_number),
          // Returns RX-2: an exchange replacement's notices are reworded.
          replacementForReturnId: row.replacement_for_return_id ?? null,
          orderSource: row.source,
        });
        void dispatchEvent(this.ctx.organizationId, 'order.status_changed', {
          id,
          orderNumber: formatOrderNumber(row.order_number) ?? id.slice(0, 8).toUpperCase(),
          status: 'backordered',
        });
      } else if (row.status === 'completed') {
        defer(() => syncOrderScheduleEvent(id, 'completed', this.ctx.organizationId));
        if (priorFulfilled > 0) {
          await notifyRequesterBackorderShipped({
            organizationId: this.ctx.organizationId,
            orderId: id,
            requesterUserId: row.requester_user_id ?? null,
            requesterEmail: noticeEmail,
            requesterName: noticeName,
            appUrl,
            emailOptedOut,
            // Display-only: how many units the remainder batch carried.
            unitsShipped: Math.max(0, totalFulfilled - priorFulfilled),
            orderNumber: formatOrderNumber(row.order_number),
            replacementForReturnId: row.replacement_for_return_id ?? null,
            orderSource: row.source,
          });
        }
        // Completion receipt to the requester (notifyEmail honors prefs +
        // public-link tokens itself).
        defer(() => this.notifyEmail(row, 'completed'));
        // Return-prompt email (returns-access Unit A): a paper hand-over
        // completes the order without the sign route, so send the same
        // one-time self-service return link from here. Marker-deduped
        // (0278) + best-effort inside this try — never fails the signature.
        await maybeSendReturnPrompt(createAdminClient(), id, { appUrl });
        void dispatchEvent(this.ctx.organizationId, 'order.completed', {
          id,
          orderNumber: formatOrderNumber(row.order_number) ?? id.slice(0, 8).toUpperCase(),
          signerName: trimmed,
          signatureMethod: 'physical',
        });
      }
    } catch {
      /* notifications are best-effort — the signature is recorded regardless */
    }

    return row;
  }

  /**
   * Claim an unassigned picking order for the current user — the race-safe
   * self-assign. The claim_picking RPC does a locked, unassigned-only write, so
   * two simultaneous claims cannot both win: the loser gets `conflict`.
   */
  async claimPicking(id: string): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'items:update');
    await this.requireWarehouseAccess(id, 'write');
    const { data, error } = await this.ctx.supabase.rpc('claim_picking', { p_order_id: id });
    if (error) {
      const msg = error.message ?? '';
      if (msg.includes('already_claimed'))
        throw new ServiceError('conflict', 'This order has already been claimed by someone else.');
      if (msg.includes('invalid_status_transition'))
        throw new ServiceError(
          'validation_error',
          'This order is not in a claimable picking state.',
        );
      if (msg.includes('order_request_not_found'))
        throw new ServiceError('not_found', 'Order not found.');
      if (msg.includes('forbidden'))
        throw new ServiceError('forbidden', 'You do not have access to this order.');
      const busy = orderBusyRefusal(error);
      if (busy) throw busy;
      throw new ServiceError('internal_error', 'Could not claim picking.');
    }
    await audit(
      { event: 'order.picking_claimed', entityType: 'order_request', entityId: id },
      this.ctx,
    );
    return data as OrderRequestRow;
  }

  /**
   * Assign OR reassign the picker to a specific member (orders:approve, checked
   * by assign_picking since 0390 with no manager-by-role exception, plus write
   * access to the order's warehouse). Pushes an assignment notification to the
   * new picker (mirrors delivery assignment).
   */
  async assignPicking(id: string, pickerUserId: string): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    // The authenticator answer first (mfaGateError, as assertPermission gives
    // it). Authorization (orders:approve, has_permission alone since 0390) is
    // enforced inside the RPC; the module and warehouse gates stay here.
    if (this.ctx.mfaRequired && !this.ctx.mfaSatisfied) throw mfaGateError(this.ctx);
    await this.requireWarehouseAccess(id, 'write');
    const { data, error } = await this.ctx.supabase.rpc('assign_picking', {
      p_order_id: id,
      p_user_id: pickerUserId,
    });
    if (error) {
      const msg = error.message ?? '';
      if (msg.includes('invalid_picker'))
        throw new ServiceError(
          'validation_error',
          'That user is not an active member of this organization.',
        );
      if (msg.includes('invalid_status_transition'))
        throw new ServiceError(
          'validation_error',
          'A picker can only be assigned while the order is being picked.',
        );
      if (msg.includes('order_request_not_found'))
        throw new ServiceError('not_found', 'Order not found.');
      if (msg.includes('forbidden'))
        // 0390: orders:approve (has_permission alone) plus write access to the
        // order's warehouse, which requireWarehouseAccess checked above.
        throw permissionRefusal('orders:approve');
      const busy = orderBusyRefusal(error);
      if (busy) throw busy;
      throw new ServiceError('internal_error', 'Could not assign the picker.');
    }
    const row = data as OrderRequestRow;
    await audit(
      {
        event: 'order.picker_assigned',
        entityType: 'order_request',
        entityId: id,
        extra: { assigned_picker_id: pickerUserId },
      },
      this.ctx,
    );
    // Notify the newly-assigned picker (push + bell), unless they assigned
    // themselves.
    if (pickerUserId !== this.ctx.userId) {
      defer(() => this.notifyPickerAssignment(pickerUserId, id, row.requester_name));
    }
    return row;
  }

  /**
   * Release a picking claim: the assigned picker (self-release) or a manager+.
   * Authorization is enforced in the RPC. Picked quantities are preserved.
   */
  async releasePicking(id: string): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'items:update');
    await this.requireWarehouseAccess(id, 'write');
    const { data, error } = await this.ctx.supabase.rpc('release_picking', { p_order_id: id });
    if (error) {
      const msg = error.message ?? '';
      if (msg.includes('order_request_not_found'))
        throw new ServiceError('not_found', 'Order not found.');
      if (msg.includes('forbidden'))
        throw new ServiceError(
          'forbidden',
          'Only the assigned picker or a manager can release this claim.',
        );
      const busy = orderBusyRefusal(error);
      if (busy) throw busy;
      throw new ServiceError('internal_error', 'Could not release the claim.');
    }
    await audit(
      { event: 'order.picking_released', entityType: 'order_request', entityId: id },
      this.ctx,
    );
    return data as OrderRequestRow;
  }

  async generatePackingSlips(id: string): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'orders:approve');
    await this.requireWarehouseAccess(id, 'write');

    // The mint is one SECURITY DEFINER call since migration 0389
    // (generate_order_packing_slips): under the order's row lock it accepts
    // BOTH first-time generation (picking_complete) AND re-generation
    // (packing_slip_generated; a new token voids any QR already printed),
    // refuses a signed order (re-generating would orphan the signed record:
    // the signed copy is the audit anchor), and writes the raw token to the
    // service-only order_request_secrets and only its sha256 to the order
    // row every member reads. The returned row carries the digest; nothing
    // here reads the token from it.
    const { data: updated, error: mintErr } = await this.ctx.supabase.rpc(
      'generate_order_packing_slips',
      { p_id: id },
    );
    if (mintErr) throw packingSlipMintError(mintErr);
    if (!updated || (updated as OrderRequestRow).id !== id) {
      throw new ServiceError('internal_error', 'generate_order_packing_slips returned no order row');
    }
    await audit(
      { event: 'order.packing_slip_generated', entityType: 'order_request', entityId: id },
      this.ctx,
    );
    // Generic lifecycle webhook for stages without a dedicated topic (the
    // created/approved/denied/in_transit/completed/cancelled events have their
    // own). Lets a subscriber follow the full order lifecycle via one stream.
    void dispatchEvent(this.ctx.organizationId, 'order.status_changed', {
      id,
      orderNumber:
        formatOrderNumber((updated as OrderRequestRow).order_number) ??
        id.slice(0, 8).toUpperCase(),
      status: 'packing_slip_generated',
    });
    // Owner decision 2026-07-20: the formerly-latent "being packaged" email
    // is live (requires ES_LATENT_ORDER_EMAILS=1 — sendOrderRequestEmail
    // fails closed without it). Honors email_order_status_changed prefs.
    defer(() => this.notifyEmail(updated as OrderRequestRow, 'packing_slip_generated'));
    return updated as OrderRequestRow;
  }

  /**
   * Returns RX-2, "Get replacement ready" (plan 3.3.8): run the existing
   * order steps in order, each with its OWN gates and transaction, skipping
   * the ones already done: the pick slip (the return-first gate applies), a
   * claim when the viewer is not a manager and nobody claimed it, the
   * one-click pick (the draw is recorded, as on the pick screen), the packing
   * slips, staging. It stops at the first refusal (earlier steps stay done)
   * and at staged for pickup or delivery: the signature is a person's
   * moment, never taken here. No gate is bypassed.
   *
   * Known limit (B 5.4): the one-click pick takes placed holdings in the
   * engine's order; the digital pick screen stays for exact per-rack picks.
   */
  async prepareForHandover(
    id: string,
    opts: { stopAt?: 'staged' } = {},
  ): Promise<PrepareForHandoverResult> {
    assertModuleEnabled(this.ctx, 'orders');
    void opts; // 'staged' is the only stop: the chain never signs.
    const read = async () => {
      const { data, error } = await this.ctx.supabase
        .from('order_requests')
        .select('status, fulfillment_type, assigned_picker_id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', id)
        .maybeSingle();
      if (error) throw new ServiceError('internal_error', error.message);
      if (!data) throw new ServiceError('not_found', 'Order not found');
      return data as {
        status: OrderRequestStatus;
        fulfillment_type: 'pickup' | 'delivery';
        assigned_picker_id: string | null;
      };
    };
    const ran: PrepareStepResult[] = [];
    const run = async (step: PrepareStep, fn: () => Promise<unknown>): Promise<boolean> => {
      try {
        await fn();
        ran.push({ step, outcome: 'done' });
        return true;
      } catch (e) {
        if (!(e instanceof ServiceError)) throw e;
        const reason = typeof e.details?.reason === 'string' ? (e.details.reason as string) : e.code;
        ran.push({
          step,
          outcome: 'refused',
          reason,
          // Returns RX-2 review fix P24: a plain permission refusal (no
          // reason of its own) says the step in words, never the permission
          // key; a refusal with its own reason (an MFA step-up, a gate)
          // keeps its words (core prepareStepRefusalWords).
          message: prepareStepRefusalWords(step, { code: reason, message: e.message }),
        });
        return false;
      }
    };
    const finish = (cur: { status: OrderRequestStatus; fulfillment_type: 'pickup' | 'delivery' }) => ({
      ran,
      status: cur.status,
      fulfillmentType: cur.fulfillment_type,
    });

    let cur = await read();
    const PICKING: OrderRequestStatus[] = ['pick_slip_generated', 'picking_in_progress'];
    const AFTER_SLIP: OrderRequestStatus[] = [
      ...PICKING,
      'picking_complete',
      'packing_slip_generated',
      'staged_for_pickup',
      'staged_for_delivery',
    ];

    if (cur.status === 'approved') {
      if (!(await run('pick_slip', () => this.generatePickSlip(id)))) return finish(cur);
      cur = await read();
    } else if (AFTER_SLIP.includes(cur.status)) {
      ran.push({ step: 'pick_slip', outcome: 'already' });
    } else {
      // Backordered, in transit, completed, cancelled: nothing to prepare.
      return finish(cur);
    }

    if (PICKING.includes(cur.status)) {
      const isManager = this.ctx.role === 'owner' || this.ctx.role === 'admin' || this.ctx.role === 'manager';
      if (!isManager && !cur.assigned_picker_id) {
        if (!(await run('claim', () => this.claimPicking(id)))) return finish(cur);
      }
      if (!(await run('pick', () => this.completePicking(id)))) return finish(await read());
      cur = await read();
    } else {
      ran.push({ step: 'pick', outcome: 'already' });
    }

    if (cur.status === 'picking_complete') {
      if (!(await run('packing_slips', () => this.generatePackingSlips(id)))) return finish(cur);
      cur = await read();
    } else {
      ran.push({ step: 'packing_slips', outcome: 'already' });
    }

    if (cur.status === 'packing_slip_generated') {
      const target = cur.fulfillment_type === 'delivery' ? 'staged_for_delivery' : 'staged_for_pickup';
      if (!(await run('stage', () => this.stageOrder(id, target)))) return finish(cur);
      cur = await read();
    } else {
      ran.push({ step: 'stage', outcome: 'already' });
    }
    return finish(cur);
  }

  async stageOrder(
    id: string,
    target: 'staged_for_pickup' | 'staged_for_delivery',
  ): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'orders:approve');
    await this.requireWarehouseAccess(id, 'write');

    const { data: row, error } = await this.ctx.supabase
      .from('order_requests')
      // picking_completed_at scopes the NULL-picked guard below — see the long
      // note there. Selecting it is load-bearing (bug-pattern #5).
      .select('status, fulfillment_type, picking_completed_at')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('not_found', 'Order not found');
    const r = row as { status: OrderRequestStatus; fulfillment_type: 'pickup' | 'delivery' };
    if (r.status !== 'packing_slip_generated') {
      throw new ServiceError(
        'validation_error',
        'Order must be packing-slip-generated before staging.',
      );
    }
    if (target === 'staged_for_pickup' && r.fulfillment_type !== 'pickup') {
      throw new ServiceError('validation_error', 'Only pickup orders can be staged for pickup.');
    }
    if (target === 'staged_for_delivery' && r.fulfillment_type !== 'delivery') {
      throw new ServiceError(
        'validation_error',
        'Only delivery orders can be staged for delivery.',
      );
    }

    // Defense-in-depth: complete_picking (after 0121) codifies any
    // remaining NULL quantity_picked lines to 0, so staging should
    // never see ambiguous state. Guard here anyway — orders predating
    // 0121 may still have NULL lines, and a fresh service-layer check
    // gives a clearer error than letting a downstream consumer crash.
    //
    // SCOPED TO LINES THAT PREDATE THE PICK (SP-082). addLines is allowed all
    // the way up to shipping (SHIPPED_OR_CLOSED is only in_transit / completed
    // / denied / cancelled) and inserts rows with no quantity_picked, so an
    // item added at picking_complete or packing_slip_generated left a NULL
    // line behind and this guard then refused to stage the order AT ALL. The
    // only escape was reopen_picking, which reverses every picked line's stock
    // draw and forces a re-pick — an expensive recovery for adding one item.
    // A line created after picking finished is 0-picked by construction, which
    // is exactly how confirm_signature (coalesce(quantity_picked,0)), the
    // cancel restock and reopen already treat it, and identical to what adding
    // the same item one status later already does. So only lines that existed
    // when picking completed can make an order unstageable. When
    // picking_completed_at is null (the pre-0121 orders this guard was written
    // for) the count stays unscoped and the original protection is unchanged.
    const pickingCompletedAt =
      (row as { picking_completed_at?: string | null }).picking_completed_at ?? null;
    let unpickedQuery = this.ctx.supabase
      .from('order_request_lines')
      .select('id', { count: 'exact', head: true })
      .eq('order_request_id', id)
      .is('quantity_picked', null);
    if (pickingCompletedAt) {
      unpickedQuery = unpickedQuery.lte('created_at', pickingCompletedAt);
    }
    const { count: unpickedCount, error: unpickedErr } = await unpickedQuery;
    if (unpickedErr) throw new ServiceError('internal_error', unpickedErr.message);
    if ((unpickedCount ?? 0) > 0) {
      throw new ServiceError(
        'validation_error',
        'Some lines were never resolved during picking. Re-open picking and complete it before staging.',
      );
    }

    // Compare-and-set (SP-069) — pin the status the SELECT above validated,
    // not the target, so a second overlapping stage cannot re-fire the
    // "your order is ready" email and the order.status_changed webhook.
    const { data: updated, error: updErr } = await this.ctx.supabase
      .from('order_requests')
      .update({
        status: target,
        staged_at: new Date().toISOString(),
        staged_by: this.ctx.userId,
      })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .eq('status', 'packing_slip_generated')
      .select('*')
      .maybeSingle();
    // One statement, nothing written before it: busy is safe to send again.
    if (updErr) throw orderBusyRefusal(updErr) ?? new ServiceError('internal_error', updErr.message);
    if (!updated)
      throw new ServiceError('conflict', 'Order status changed — refresh and try again.');
    await audit(
      {
        event:
          target === 'staged_for_pickup' ? 'order.staged_for_pickup' : 'order.staged_for_delivery',
        entityType: 'order_request',
        entityId: id,
      },
      this.ctx,
    );
    // Generic lifecycle webhook (no dedicated topic for staging).
    void dispatchEvent(this.ctx.organizationId, 'order.status_changed', {
      id,
      orderNumber:
        formatOrderNumber((updated as OrderRequestRow).order_number) ??
        id.slice(0, 8).toUpperCase(),
      status: target,
    });
    // Owner decision 2026-07-20: the formerly-latent "is ready" email is
    // live for DELIVERY staging (the template's pin-on-the-dock-line design
    // is delivery-shaped; pickup staging stays email-free). Fails closed
    // without ES_LATENT_ORDER_EMAILS=1.
    if (target === 'staged_for_delivery') {
      defer(() => this.notifyEmail(updated as OrderRequestRow, 'staged_for_delivery'));
    }
    return updated as OrderRequestRow;
  }

  async assignDelivery(id: string, deliveryUserId: string): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'orders:assign_delivery');
    // And orders:approve (0390): before 0390 the write also needed the order
    // update policy (a manager by role or orders:approve); with the role term
    // gone that is orders:approve, which assign_order_delivery now asks too.
    // A manager whose orders:approve was revoked therefore cannot make
    // themself the driver and hand the order over as the driver. Both web and
    // phone already offered Assign delivery to approvers only. can() here:
    // the assertPermission above has already given the authenticator answer.
    if (!can(this.ctx, 'orders:approve')) {
      throw permissionRefusal('orders:approve');
    }
    await this.requireWarehouseAccess(id, 'write');

    // Defense-in-depth: assignee must be an active org member.
    const { data: member } = await this.ctx.supabase
      .from('organization_members')
      .select('user_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('user_id', deliveryUserId)
      .not('accepted_at', 'is', null)
      .maybeSingle();
    if (!member) {
      throw new ServiceError(
        'validation_error',
        'That user is not an active member of this organization.',
      );
    }

    const { data: row } = await this.ctx.supabase
      .from('order_requests')
      .select('status')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (!row) throw new ServiceError('not_found', 'Order not found');
    if ((row as { status: OrderRequestStatus }).status !== 'staged_for_delivery') {
      throw new ServiceError(
        'validation_error',
        'Delivery can only be assigned to staged-for-delivery orders.',
      );
    }

    // The write goes through assign_order_delivery (0390, SECURITY DEFINER):
    // since 0390 the order update policy admits orders:approve holders only,
    // so the delivery stamps are no longer written through the user client.
    // The function re-checks every gate above (both permissions, write
    // access, staged_for_delivery under the order's row lock) and stamps
    // assigned_delivery_by itself. Its driver rule is stricter than the read
    // above: a member as is_org_member counts one (accepted, no expired
    // impersonation, not disabled); a driver it refuses comes back as
    // driver_not_member, worded as the read's own refusal.
    const { data: updated, error } = await this.ctx.supabase.rpc('assign_order_delivery', {
      p_id: id,
      p_driver: deliveryUserId,
    });
    if (error) throw deliveryWriteError(error, 'assign');
    if (!updated) throw new ServiceError('internal_error', 'assign_order_delivery returned no row');
    await audit(
      {
        event: 'order.delivery_assigned',
        entityType: 'order_request',
        entityId: id,
        extra: { assigned_delivery_user_id: deliveryUserId },
      },
      this.ctx,
    );
    // Bell/toast for the assignee (gated by their push pref).
    defer(() =>
      this.notifyAssignment(deliveryUserId, id, (updated as OrderRequestRow).requester_name),
    );
    // Keep the auto-created schedule event pointed at the current driver so
    // reminder pushes/emails reach the right person. Fire-and-forget; awaited
    // internally (bug-pattern #22: a bare void on a BUILDER is a no-op, so
    // this wraps the builder in a real async fn).
    defer(async () => {
      try {
        // The service client is held by no row rule, so the update names the
        // organization it acts in. supabase-js answers a failed UPDATE with
        // { error } and does not throw: it is raised here so the catch
        // reports it, and the assignment itself is never failed by it.
        const { error: scheduleError } = await createAdminClient()
          .from('schedule_events')
          .update({ assigned_user_id: deliveryUserId })
          .eq('organization_id', this.ctx.organizationId)
          .eq('order_request_id', id);
        if (scheduleError) throw new Error(`schedule_events update: ${scheduleError.message}`);
      } catch (e) {
        void reportSrvError(e, {
          tag: 'orders.auto-schedule.assign',
          organizationId: this.ctx.organizationId,
        });
      }
    });
    return updated as OrderRequestRow;
  }

  async markInTransit(id: string): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    // The authenticator answer first (mfaGateError, as assertPermission gives it).
    if (this.ctx.mfaRequired && !this.ctx.mfaSatisfied) throw mfaGateError(this.ctx);
    // Authorization: orders:approve (the effective permission), checked below
    // after the row loads so the validation messages come first, and again by
    // mark_order_in_transit. This used to read "the assigned driver OR a
    // manager", but the database never let a driver without orders:approve
    // through (the update policy admitted managers and approvers only, so a
    // staff driver got 0 rows and "Order status changed"; production: no order
    // has ever had a staff driver). 0390 keeps that rule (owner decision O3,
    // default) and says so instead. requireWarehouseAccess('write') stays.
    await this.requireWarehouseAccess(id, 'write');

    const { data: row } = await this.ctx.supabase
      .from('order_requests')
      .select('status, assigned_delivery_user_id, fulfillment_type')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .maybeSingle();
    if (!row) throw new ServiceError('not_found', 'Order not found');
    const r = row as {
      status: string;
      assigned_delivery_user_id: string | null;
      fulfillment_type: 'pickup' | 'delivery';
    };
    if (r.fulfillment_type !== 'delivery') {
      throw new ServiceError('validation_error', 'Only delivery orders can be marked in transit.');
    }
    if (r.status !== 'staged_for_delivery') {
      throw new ServiceError('validation_error', 'Order must be staged for delivery first.');
    }
    if (!r.assigned_delivery_user_id) {
      throw new ServiceError('validation_error', 'Assign a driver before marking in transit.');
    }

    // Owner decision O3 (default): orders:approve, the assigned driver
    // included. On the owner's yes, an assigned driver passes too (here and in
    // mark_order_in_transit).
    if (!can(this.ctx, 'orders:approve')) {
      throw new ServiceError('forbidden', IN_TRANSIT_NOT_APPROVER_COPY);
    }

    // Compare-and-set (SP-069), now under the order's row lock inside
    // mark_order_in_transit (0390, SECURITY DEFINER). The driver's phone
    // retrying a timed-out mark_in_transit, or a second approver clicking
    // within the same second, used to write in_transit twice: two "on its way"
    // emails to the requester, two order.in_transit deliveries to every
    // webhook endpoint, and in_transit_at re-stamped to the later time.
    // Nothing downstream dedupes (integration_deliveries has no at-most-once
    // key, and the email has no sent marker), so the function refuses a
    // second mark (order_status_changed -> the conflict below) before any of
    // it happens.
    const { data: updated, error } = await this.ctx.supabase.rpc('mark_order_in_transit', {
      p_id: id,
    });
    if (error) throw deliveryWriteError(error, 'in_transit');
    if (!updated)
      throw new ServiceError('conflict', 'Order status changed — refresh and try again.');
    const finalRow = updated as OrderRequestRow;
    await audit({ event: 'order.in_transit', entityType: 'order_request', entityId: id }, this.ctx);
    // Best-effort: notify requester the order is on the way.
    defer(() => this.notifyEmail(finalRow, 'in_transit'));
    void dispatchEvent(this.ctx.organizationId, 'order.in_transit', {
      id,
      orderNumber: formatOrderNumber(finalRow.order_number) ?? id.slice(0, 8).toUpperCase(),
      markedBy: this.ctx.userId,
    });
    return finalRow;
  }

  async deny(id: string, reason: string): Promise<OrderRequestRow> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'orders:approve');
    // C3: warehouse-scope gate before any mutation.
    await this.requireWarehouseAccess(id, 'write');
    const { data, error } = await this.ctx.supabase
      .from('order_requests')
      .update({
        status: 'denied' as OrderRequestStatus,
        denied_reason: reason,
      })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .eq('status', 'pending_approval')
      .select('*')
      .maybeSingle();
    // One statement, nothing written before it: busy is safe to send again.
    if (error) throw orderBusyRefusal(error) ?? new ServiceError('internal_error', error.message);
    if (!data)
      throw new ServiceError(
        'validation_error',
        'Request not found or no longer pending approval.',
      );
    const row = data as OrderRequestRow;
    await audit(
      {
        event: 'order_request.denied',
        entityType: 'order_request',
        entityId: id,
        reason,
      },
      this.ctx,
    );
    defer(() => this.notifyEmail(row, 'denied'));
    void dispatchEvent(this.ctx.organizationId, 'order.denied', {
      id,
      orderNumber: formatOrderNumber(row.order_number) ?? id.slice(0, 8).toUpperCase(),
      reason,
      deniedBy: this.ctx.userId,
    });
    defer(() => syncOrderScheduleEvent(id, 'cancelled', this.ctx.organizationId));

    // Zendesk shell: a denied order is an "order problem" ticket (best-effort).
    // The connector makes requesterEmail the ticket's requester, and Zendesk
    // emails a ticket's requester, so a requester who deleted their account
    // (A3: never emailed again) is left off the ticket.
    // Recorded through the service client by the one export-event helper
    // (server/lib/outbox-events.ts); it never throws and reports a failed
    // write.
    try {
      const requesterGone = await this.requesterAccountDeleted(row);
      await publishOutboxEvent(this.ctx, {
        topic: 'order.problem',
        aggregateId: id,
        payload: {
          orderRequestId: id,
          requesterEmail: requesterGone ? null : row.requester_email,
          requesterName: requesterGone ? null : row.requester_name,
          reason,
        },
      });
    } catch {
      /* best-effort */
    }

    return row;
  }

  async setInternalNotes(id: string, notes: string | null): Promise<void> {
    assertModuleEnabled(this.ctx, 'orders');
    assertPermission(this.ctx, 'orders:approve');
    // 'write', as every other user-client write to the order (0395, L129a):
    // order_requests_update now requires write access to the order's
    // warehouse (user_can_access_warehouse 'write'), so this gate says the
    // same thing the policy enforces. Owners, admins and
    // managers write every warehouse and staff write exactly the warehouses
    // they read, so the only member this moves is a viewer granted
    // orders:approve, who now gets the read-only refusal instead of a notes
    // save the database would match to no row (production 2026-10-05: none).
    await this.requireWarehouseAccess(id, 'write');
    // Row-proof (bug-pattern #2): without `.select().maybeSingle()` a 0-row
    // update — RLS miss, or the order deleted mid-request — returns HTTP 204
    // with error === null and the UI happily shows notes that were never
    // stored. Here an explicit null IS a clear: this is the dedicated
    // notes editor, unlike approve()'s optional argument above.
    const { data: updated, error } = await this.ctx.supabase
      .from('order_requests')
      .update({ internal_notes: notes })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('id')
      .maybeSingle();
    // One statement, nothing written before it: busy is safe to send again.
    if (error) throw orderBusyRefusal(error) ?? new ServiceError('internal_error', error.message);
    if (!updated) throw new ServiceError('not_found', 'Order request not found');
  }

  // ── Helper ──────────────────────────────────────────────────────

  /**
   * Loads the request's warehouse_id and asserts the caller can access
   * it for the requested op. Throws `not_found` when the row doesn't
   * exist or isn't in the caller's org. Returns the warehouse_id so
   * callers can reuse it (e.g. setStatus → warehouse-status lookup).
   */
  private async requireWarehouseAccess(requestId: string, op: 'read' | 'write'): Promise<string> {
    const { data, error } = await this.ctx.supabase
      .from('order_requests')
      .select('warehouse_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', requestId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'Order request not found');
    const warehouseId = (data as { warehouse_id: string }).warehouse_id;
    await this.assertOrderWarehouseAccess(warehouseId, op);
    return warehouseId;
  }

  /**
   * assertWarehouseAccess on an order's warehouse, refused in the words every
   * order action uses (L129a, 0395: the order update policy refuses the same
   * caller, so a raw write matches no row; small fixes slice 2 review):
   *
   *   - outside the warehouse: a ForbiddenError with core
   *     ORDER_WAREHOUSE_WRITE_REFUSED_COPY, never the warehouse's id. Still a
   *     ForbiddenError, so every route answers 403, and Hold and the needed-by
   *     date re-word it in their own error shapes;
   *   - the caller's own access could not be read (staff or viewer: the
   *     ForbiddenError's accessUnreadable): a retryable conflict with
   *     ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY, which claims no scope. Its
   *     details are { reason: 'failed', retryable: true }, the shape the
   *     needed-by date and a hold top-up already read as "try again";
   *   - a viewer writing: the app's read-only refusal, unchanged (they work in
   *     the warehouse, read-only, so "you don't work in" would be false).
   *
   * `started` is getWarehouseAccess for this ctx, begun by a caller that
   * reads it beside other reads (reviseNeededBy), as assertWarehouseAccess
   * takes it.
   */
  private async assertOrderWarehouseAccess(
    warehouseId: string,
    op: 'read' | 'write',
    started?: Promise<WarehouseAccess>,
  ): Promise<void> {
    try {
      if (started) await assertWarehouseAccess(warehouseId, op, this.ctx, started);
      else await assertWarehouseAccess(warehouseId, op, this.ctx);
    } catch (e) {
      if (!isWarehouseForbidden(e)) throw e;
      if (op === 'write' && this.ctx.role === 'viewer') throw e;
      if (isWarehouseAccessUnreadable(e)) {
        throw new ServiceError('conflict', ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY, {
          reason: 'failed',
          retryable: true,
        });
      }
      throw new ForbiddenError(ORDER_WAREHOUSE_WRITE_REFUSED_COPY);
    }
  }

  // ── Public link admin ───────────────────────────────────────────

  async rotatePublicToken(): Promise<{ token: string }> {
    assertModuleEnabled(this.ctx, 'public_requests');
    // C1: org-level public-link admin (token rotation, blurb, per-warehouse
    // public_orderable toggle) writes to the `organizations` / `warehouses`
    // tables whose UPDATE RLS policies require admin+. Previously gated on
    // `orders:approve` (manager+), so a warehouse-scoped manager would pass
    // the service gate and then hit a confusing RLS denial at the DB. Align
    // service gate with RLS: admin+ only. organization:update alone did not
    // do that: it can be given to a member below admin, whose UPDATE then
    // changed no row with no error (B99). The gate asks the role too.
    assertCanEditOrganizationSetup(this.ctx, PUBLIC_REQUEST_SETTINGS_OWNER_ADMIN_ONLY_COPY);
    const token = generateToken();
    const tokenHash = sha256Hex(token);
    // Load the CURRENT token hash first: since migration 0261 the /r/<token>
    // read path resolves public_request_links FIRST, and the org's legacy
    // token lives on its migrated "General request link". Rotating only the
    // organizations column would leave the old token alive in the links
    // table — rotation would silently stop invalidating the old URL. So the
    // matching link row (same hash — mig 0330 stores only sha256(token)) is
    // rotated in the same operation. The plaintext is returned ONCE; it is
    // never retrievable after this call.
    const { data: orgRow, error: readErr } = await this.ctx.supabase
      .from('organizations')
      .select('public_request_token_hash')
      .eq('id', this.ctx.organizationId)
      .maybeSingle();
    if (readErr) throw new ServiceError('internal_error', readErr.message);
    const oldTokenHash =
      (orgRow as { public_request_token_hash: string | null } | null)
        ?.public_request_token_hash ?? null;
    // Its row comes back, so an UPDATE that changed nothing refuses before
    // the link row is touched (B99).
    const { data: rotatedOrg, error } = await this.ctx.supabase
      .from('organizations')
      .update({
        public_request_token_hash: tokenHash,
        public_request_token_rotated_at: new Date().toISOString(),
      })
      .eq('id', this.ctx.organizationId)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!rotatedOrg) throw setupNothingSaved();
    let linkSynced = false;
    if (oldTokenHash) {
      const { data: updatedLinks, error: linkErr } = await this.ctx.supabase
        .from('public_request_links')
        .update({ token_hash: tokenHash })
        .eq('organization_id', this.ctx.organizationId)
        .eq('token_hash', oldTokenHash)
        .select('id');
      if (linkErr) throw new ServiceError('internal_error', linkErr.message);
      linkSynced = (updatedLinks ?? []).length > 0;
    }
    if (!linkSynced) {
      // First-time enablement (or pre-0261 drift): no link row carries the
      // old token, so mint the org's "General request link" now with the
      // same frozen-behavior defaults as the 0261 backfill — exact counts,
      // books only, no public pool — and seed explicit entries for every
      // currently-eligible book so the page shows exactly what the legacy
      // flow would have shown. Without this, a fresh enablement between P1
      // and the P2 catalog editor would land on an empty catalog with no
      // way to fix it.
      const { data: newLink, error: insErr } = await this.ctx.supabase
        .from('public_request_links')
        .insert({
          organization_id: this.ctx.organizationId,
          name: 'General request link',
          token_hash: tokenHash,
          active: true,
          availability_display: 'exact',
          books_enabled: true,
          items_enabled: false,
          include_public_pool: false,
          created_by: this.ctx.userId,
        })
        .select('id')
        .single();
      if (insErr || !newLink) {
        throw new ServiceError('internal_error', insErr?.message ?? 'link_create_failed');
      }
      const linkId = (newLink as { id: string }).id;
      await this.seedGeneralLinkEntries(linkId);
    }
    await audit(
      {
        event: 'order_request.public_link_rotated',
        entityType: 'organization',
        entityId: this.ctx.organizationId,
      },
      this.ctx,
    );
    return { token };
  }

  /**
   * Seeds a freshly-minted General request link with an explicit catalog
   * entry for every currently-eligible book (active, not deleted, in a
   * publicly-orderable warehouse) — the same freeze semantics as the 0261
   * backfill. Paginates the id scan (PostgREST caps a select at 1000 rows)
   * and chunk-inserts the entries.
   */
  private async seedGeneralLinkEntries(linkId: string): Promise<void> {
    const { data: whs, error: whErr } = await this.ctx.supabase
      .from('warehouses')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('is_public_orderable', true);
    if (whErr) throw new ServiceError('internal_error', whErr.message);
    const whIds = ((whs ?? []) as Array<{ id: string }>).map((w) => w.id);
    if (whIds.length === 0) return;

    const PAGE = 1000;
    let from = 0;
    for (;;) {
      const { data: items, error: itemsErr } = await this.ctx.supabase
        .from('inventory_items')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        // in-list-bound: the org's publicly-orderable warehouses (a handful of sites)
        .in('warehouse_id', whIds)
        .eq('item_type', 'book')
        .eq('status', 'active')
        .is('deleted_at', null)
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1);
      if (itemsErr) throw new ServiceError('internal_error', itemsErr.message);
      const ids = ((items ?? []) as Array<{ id: string }>).map((i) => i.id);
      if (ids.length === 0) break;
      for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500);
        const { error: entryErr } = await this.ctx.supabase
          .from('public_link_catalog_entries')
          .upsert(
            chunk.map((itemId) => ({ link_id: linkId, item_id: itemId })),
            { onConflict: 'link_id,item_id' },
          );
        if (entryErr) throw new ServiceError('internal_error', entryErr.message);
      }
      if (ids.length < PAGE) break;
      from += PAGE;
    }
  }

  async setBlurb(blurb: string | null): Promise<void> {
    assertModuleEnabled(this.ctx, 'public_requests');
    // C1: writes `organizations.public_request_blurb`; RLS requires admin+.
    // The gate asks the role as well as organization:update, before any read (B99).
    assertCanEditOrganizationSetup(this.ctx, PUBLIC_REQUEST_SETTINGS_OWNER_ADMIN_ONLY_COPY);
    // The message it had is read first, to tell whether it changed. The UPDATE asks
    // for its row back: an update the row policy refused changes no row and
    // raises no error, so only the returned row proves the message was saved,
    // and a refused save writes no audit row. The organization was just read,
    // so no row back is the row policy's admin-and-owner rule.
    const { data: current, error: readErr } = await this.ctx.supabase
      .from('organizations')
      .select('public_request_blurb')
      .eq('id', this.ctx.organizationId)
      .maybeSingle();
    if (readErr) throw new ServiceError('internal_error', readErr.message);
    const before =
      (current as { public_request_blurb: string | null } | null)?.public_request_blurb ?? null;
    const { data: row, error } = await this.ctx.supabase
      .from('organizations')
      .update({ public_request_blurb: blurb })
      .eq('id', this.ctx.organizationId)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) throw new ServiceError('forbidden', PUBLIC_REQUEST_MESSAGE_OWNER_ADMIN_ONLY_COPY);
    if (before === blurb) return;
    // The message is free text: the row records that it changed and whether
    // there is one now, never its words (as maintenance_request.resolved
    // records has_note).
    await audit(
      {
        event: 'organization.updated',
        entityType: 'organization',
        entityId: this.ctx.organizationId,
        extra: {
          changed_keys: ['public_request_blurb'],
          had_blurb: before !== null && before !== '',
          has_blurb: blurb !== null && blurb !== '',
        },
      },
      this.ctx,
    );
  }

  async setWarehousePublicOrderable(warehouseId: string, on: boolean): Promise<void> {
    assertModuleEnabled(this.ctx, 'public_requests');
    // C1: writes `warehouses.is_public_orderable`; `warehouses_admin_write`
    // RLS requires admin+. Was previously `orders:approve` (manager+) which
    // let a manager-scoped session through the service gate and then trip
    // an RLS denial — confusing for the user.
    // organization:update alone let a member below admin through too, so the
    // gate asks the role as well, before any read (B99).
    assertCanEditOrganizationSetup(this.ctx, PUBLIC_REQUEST_SETTINGS_OWNER_ADMIN_ONLY_COPY);
    // The setting the warehouse had is read first, for the audit row; a
    // warehouse not in this organization is not found and nothing is written.
    const { data: current, error: readErr } = await this.ctx.supabase
      .from('warehouses')
      .select('is_public_orderable')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', warehouseId)
      .maybeSingle();
    if (readErr) throw new ServiceError('internal_error', readErr.message);
    if (!current) throw new ServiceError('not_found', 'Warehouse not found.');
    const before = Boolean(
      (current as { is_public_orderable: boolean | null }).is_public_orderable,
    );
    // The changed row is asked back (S41): a filtered update that matches no
    // row is not an error, so only the returned row proves a warehouse of
    // this organization changed, and only then is the change audited. The
    // warehouse was just read, so no row back is an update the row policy
    // refused (its admin-and-owner rule): nothing was saved.
    const { data: row, error } = await this.ctx.supabase
      .from('warehouses')
      .update({ is_public_orderable: on })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', warehouseId)
      .select('id')
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!row) {
      throw new ServiceError('forbidden', PUBLIC_ORDERABLE_WAREHOUSES_OWNER_ADMIN_ONLY_COPY);
    }
    if (before === on) return;
    await audit(
      {
        event: 'warehouse.updated',
        entityType: 'warehouse',
        entityId: warehouseId,
        warehouseId,
        before: { is_public_orderable: before },
        after: { is_public_orderable: on },
      },
      this.ctx,
    );
  }

  async getPublicSettings(): Promise<{
    /** Whether an org-level public token exists at all — the plaintext is
     *  hashed at rest (mig 0330) and never re-displayable; rotation is the
     *  only way to obtain a URL, and it returns the plaintext once. */
    hasToken: boolean;
    rotatedAt: string | null;
    blurb: string | null;
    publicOrderableWarehouseIds: string[];
  }> {
    assertModuleEnabled(this.ctx, 'public_requests');
    const { data: org, error: oErr } = await this.ctx.supabase
      .from('organizations')
      .select('public_request_token_hash, public_request_token_rotated_at, public_request_blurb')
      .eq('id', this.ctx.organizationId)
      .maybeSingle();
    if (oErr) throw new ServiceError('internal_error', oErr.message);
    const { data: whs } = await this.ctx.supabase
      .from('warehouses')
      .select('id, is_public_orderable')
      .eq('organization_id', this.ctx.organizationId);
    return {
      hasToken: Boolean(org?.public_request_token_hash),
      rotatedAt: (org?.public_request_token_rotated_at as string | null) ?? null,
      blurb: (org?.public_request_blurb as string | null) ?? null,
      publicOrderableWarehouseIds: (whs ?? [])
        .filter((w) => Boolean((w as { is_public_orderable: boolean }).is_public_orderable))
        .map((w) => (w as { id: string }).id),
    };
  }

  // ── Private email helper ────────────────────────────────────────

  private async notifyEmail(
    row: OrderRequestRow,
    kind:
      | 'submitted'
      | 'approved'
      | 'denied'
      | 'packing_slip_generated'
      | 'staged_for_delivery'
      | 'in_transit'
      | 'completed'
      | 'cancelled',
  ): Promise<void> {
    try {
      const { recipientEmail, recipientName } = await this.resolveRecipient(row);
      if (!recipientEmail) return;
      // Phase 6 prefs (migration 0113): internal requesters can opt out
      // per-event. Public-link requesters (no requester_user_id) are
      // treated as transactional and always emailed.
      if (!(await this.wantsEmail(kind, row))) return;
      // M3 (reshaped by mig 0330): public-link requesters (no
      // requester_user_id) get a /r/track link in the email — the `&t=`
      // scope is now the request's OWN public_track_token (already on the
      // row; the builder reads it directly), minted at public submit. The
      // org/link catalog tokens are hashed at rest and cannot be read back
      // at send time; the per-request token also survives a catalog-token
      // rotation, which used to kill every previously-emailed track link.
      // Authenticated requesters link to the dashboard and need no token.
      await sendOrderRequestEmail({
        kind,
        request: row,
        recipientEmail,
        recipientName,
        appUrl: process.env.NEXT_PUBLIC_APP_URL ?? 'https://stockpilotusa.com',
      });
    } catch (e) {
      console.warn('[order-requests] email send failed', e);
    }
  }

  /**
   * Returns true if we should send the given email kind to the
   * order's requester. Public-link requesters (no requester_user_id)
   * always get the email — they're transactional and have no profile
   * row to read a preference from. Internal requesters can opt out
   * per-event via notification_preferences (migration 0113).
   *
   * Reads the prefs row via the admin client because RLS on
   * notification_preferences restricts to `user_id = auth.uid()` and
   * the order's actor is usually a different user than the requester.
   * Fail-open on any infra error: dropping a notification silently is
   * worse than sending one the user opted out of.
   */
  private async wantsEmail(
    kind:
      | 'submitted'
      | 'approved'
      | 'denied'
      | 'packing_slip_generated'
      | 'staged_for_delivery'
      | 'in_transit'
      | 'completed'
      | 'cancelled',
    row: OrderRequestRow,
  ): Promise<boolean> {
    // A requester who deleted their account opted out of everything: their
    // preferences went with the account, and the order's null requester id
    // must not read as "public, always email" (A3).
    if (row.requester_deleted_at) return false;
    if (!row.requester_user_id) return true;

    const col = (() => {
      switch (kind) {
        case 'submitted':
          return 'email_order_received';
        case 'in_transit':
          return 'email_order_in_transit';
        case 'completed':
          return 'email_order_completed';
        case 'approved':
        case 'denied':
        case 'packing_slip_generated':
        case 'staged_for_delivery':
        case 'cancelled':
          return 'email_order_status_changed';
      }
    })();

    try {
      const admin = createAdminClient();
      const { data } = await admin
        .from('notification_preferences')
        .select(col)
        .eq('user_id', row.requester_user_id)
        .maybeSingle();
      const val = (data as Record<string, boolean | null> | null)?.[col];
      return val !== false;
    } catch (e) {
      console.warn('[order-requests] wantsEmail pref lookup failed', e);
      return true;
    }
  }

  /**
   * Bell + live-toast notification for a user just assigned to a
   * delivery. Gated by their push_order_assigned_to_me pref (0113).
   * Uses the admin client because the RLS policy on the
   * notifications table only permits inserts via service role
   * (per 0003_rls.sql:225). Fire-and-forget; the assignment itself
   * has already committed.
   */
  private async notifyAssignment(
    assigneeUserId: string,
    orderId: string,
    requesterName: string | null,
  ): Promise<void> {
    try {
      const admin = createAdminClient();
      const { data: pref } = await admin
        .from('notification_preferences')
        .select('push_order_assigned_to_me')
        .eq('user_id', assigneeUserId)
        .maybeSingle();
      const wantsPush =
        (pref as { push_order_assigned_to_me?: boolean | null } | null)
          ?.push_order_assigned_to_me !== false;
      if (!wantsPush) return;
      const body = requesterName
        ? `Delivery for ${requesterName} is assigned to you.`
        : 'A delivery has been assigned to you.';
      // Funnel through createNotification so the row insert AND the
      // Expo push to the user's mobile devices happen together.
      await createNotification({
        organizationId: this.ctx.organizationId,
        userId: assigneeUserId,
        type: 'order_request.delivery_assigned',
        title: 'New delivery assignment',
        body,
        link: `/dashboard/orders/${orderId}`,
        metadata: { order_request_id: orderId },
      });
    } catch (e) {
      console.warn('[order-requests] assignment notification failed', e);
    }
  }

  /**
   * Push + in-app bell to a picker a manager just assigned to an order.
   * Mirrors notifyAssignment; gated by the same push preference.
   */
  private async notifyPickerAssignment(
    pickerUserId: string,
    orderId: string,
    requesterName: string | null,
  ): Promise<void> {
    try {
      const admin = createAdminClient();
      const { data: pref } = await admin
        .from('notification_preferences')
        .select('push_order_assigned_to_me')
        .eq('user_id', pickerUserId)
        .maybeSingle();
      const wantsPush =
        (pref as { push_order_assigned_to_me?: boolean | null } | null)
          ?.push_order_assigned_to_me !== false;
      if (!wantsPush) return;
      const body = requesterName
        ? `You're assigned to pick the order for ${requesterName}.`
        : "You've been assigned to pick an order.";
      await createNotification({
        organizationId: this.ctx.organizationId,
        userId: pickerUserId,
        type: 'order_request.picker_assigned',
        title: 'New picking assignment',
        body,
        link: `/dashboard/orders/${orderId}`,
        metadata: { order_request_id: orderId },
      });
    } catch (e) {
      console.warn('[order-requests] picker assignment notification failed', e);
    }
  }

  /**
   * Whether the order's requester deleted their account (0388:
   * requester_deleted_at). A deleted requester is never emailed again, not
   * even at an address the order recorded (the copy itself is kept, O-A3-6).
   * Only an order with no requester id can be in that state, and it matters
   * only when the order kept an address (otherwise nothing is sent anyway).
   * When the row came from a select that did not carry the marker, it is read
   * (only then, and only for such an order); a failed read sends nothing (a
   * missed status email over mailing someone who deleted their account) and is
   * reported.
   */
  private async requesterAccountDeleted(row: OrderRequestRow): Promise<boolean> {
    if (row.requester_user_id) return false;
    if (row.requester_deleted_at !== undefined) return row.requester_deleted_at !== null;
    if (!row.requester_email) return false;
    const { data, error } = await this.ctx.supabase
      .from('order_requests')
      .select('requester_deleted_at')
      .eq('id', row.id)
      .maybeSingle();
    if (error) {
      void reportSrvError(new Error(error.message), {
        tag: 'order-requests.email.requester_deleted_read',
        level: 'warning',
        extra: { orderId: row.id },
      });
      return true;
    }
    return ((data as { requester_deleted_at?: string | null } | null)?.requester_deleted_at ?? null) !== null;
  }

  /**
   * Who a status email goes to. An address the order recorded (on-behalf-of,
   * the public request link, a portal buyer), whoever placed the order. A
   * member's own address (the order kept none: their profile's) only while
   * they are a current member of the order's organization (docket S36:
   * readCurrentMember, the rule of 0422 and createNotification); a read that
   * fails (the membership's or the address's) sends nothing and is reported.
   */
  private async resolveRecipient(
    row: OrderRequestRow,
  ): Promise<{ recipientEmail: string | null; recipientName: string | null }> {
    if (await this.requesterAccountDeleted(row)) {
      return { recipientEmail: null, recipientName: null };
    }
    if (row.requester_email) {
      return { recipientEmail: row.requester_email, recipientName: row.requester_name ?? null };
    }
    if (row.requester_user_id) {
      const [verdict, { data, error }] = await Promise.all([
        ownAddressVerdict(
          createAdminClient(),
          {
            organizationId: row.organization_id ?? this.ctx.organizationId,
            userId: row.requester_user_id,
          },
          { tag: 'order-requests.email.requester_member_check', extra: { orderId: row.id } },
        ),
        this.ctx.supabase
          .from('user_profiles')
          .select('email, full_name')
          .eq('id', row.requester_user_id)
          .maybeSingle(),
      ]);
      // B98 (E-3): the address read failed, so no email goes out (below: no
      // data, no recipient). Say so, as the membership read beside it does.
      if (error) {
        void reportSrvError(new Error(`requester profile read: ${error.message}`), {
          tag: 'order-requests.email.requester_profile_read',
          level: 'warning',
          extra: { orderId: row.id },
        });
        return { recipientEmail: null, recipientName: null };
      }
      if (verdict !== 'current') return { recipientEmail: null, recipientName: null };
      return {
        recipientEmail: (data?.email as string | null) ?? null,
        recipientName: (data?.full_name as string | null) ?? null,
      };
    }
    return { recipientEmail: null, recipientName: null };
  }
}

function generateToken(): string {
  // Hex 64 chars; collision rate is irrelevant given the unique
  // partial index will catch the astronomically improbable clash.
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
