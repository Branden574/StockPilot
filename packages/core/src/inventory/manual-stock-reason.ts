import { z } from 'zod';

import { uuidSchema } from '../schemas/common';
import { formatStockQuantity } from './stock-writeoff';

/**
 * BY-HAND STOCK CHANGES: THE REASON, AND THE OPEN PURCHASE ORDER WARNING.
 *
 * Owner request (2026-12): one item's history showed the same deliveries
 * entered once by hand and once through the purchase order, and adjustments
 * saved with no reason. So a person who adds or removes stock by hand (the web
 * item page's Adjust stock dialog, the phone item screen's buttons and sheet,
 * the phone scan tab's buttons) now:
 *
 *   1. picks a reason from one short list (with words of their own for
 *      Other), checked on the server, and
 *   2. on an ADD, is warned when the item is on an open purchase order they
 *      can see, with a way to receive on that order instead, and an "Add by
 *      hand anyway" that still needs the reason.
 *
 * This file is the ONE list and the ONE rule, used by the web action, the
 * phone route, the service and both apps' forms, so the choices, the limits
 * and the sentences cannot drift between them.
 *
 * Not by hand, so not covered: receiving, picking, transfers, put-away, cycle
 * counts, returns, kits, system jobs, the rack write-off (its reason was
 * already required) and an item's opening quantity (recorded as `initial`).
 */

/** The reasons, in the order they are offered. */
export const MANUAL_STOCK_REASON_CODES = [
  'delivery_without_po',
  'found_in_count',
  'returned_by_customer',
  'returned_from_event',
  'returned_from_rental',
  'damaged_or_lost',
  'correction',
  'other',
] as const;

export type ManualStockReasonCode = (typeof MANUAL_STOCK_REASON_CODES)[number];

/** Which way the quantity goes. */
export type StockDirection = 'add' | 'remove';

export interface ManualStockReason {
  code: ManualStockReasonCode;
  /** What the person picks, and the start of the text stored on the movement. */
  label: string;
  /** Which changes it is offered for. */
  directions: readonly StockDirection[];
  /**
   * Offered, and accepted, only for a change recorded as a Return. A Return is
   * offered these in place of the stock-in reasons (the owner's wording,
   * 2026-12-08).
   */
  returnOnly?: boolean;
}

export const MANUAL_STOCK_REASONS: readonly ManualStockReason[] = [
  {
    code: 'delivery_without_po',
    label: 'Delivery received without a purchase order',
    directions: ['add'],
  },
  { code: 'found_in_count', label: 'Found during a count', directions: ['add'] },
  {
    code: 'returned_by_customer',
    label: 'Returned by a customer',
    directions: ['add'],
    returnOnly: true,
  },
  {
    code: 'returned_from_event',
    label: 'Returned from an event',
    directions: ['add'],
    returnOnly: true,
  },
  {
    code: 'returned_from_rental',
    label: 'Returned from a rental',
    directions: ['add'],
    returnOnly: true,
  },
  { code: 'damaged_or_lost', label: 'Damaged or lost', directions: ['remove'] },
  { code: 'correction', label: 'Correction of an earlier entry', directions: ['add', 'remove'] },
  { code: 'other', label: 'Other', directions: ['add', 'remove'] },
];

/**
 * Most characters a reason code may have on the wire (the web action and the
 * phone route alike). Every real code is far shorter; a longer one is refused
 * before it is even compared with the list.
 */
export const MANUAL_STOCK_REASON_CODE_MAX = 64;

/** Fewest characters of details "Other" needs (after trimming). */
export const MANUAL_STOCK_REASON_OTHER_MIN = 5;
/**
 * Most characters of details. The stored text is "Label: details", and
 * stock_movements.reason has always been capped at 500 by every route that
 * writes it, so the longest label plus ": " plus this stays inside it.
 */
export const MANUAL_STOCK_REASON_DETAILS_MAX = 400;

export const MANUAL_STOCK_REASON_REQUIRED_COPY = 'Choose a reason for this stock change.';
export const MANUAL_STOCK_REASON_OTHER_COPY = `For Other, say what happened in at least ${MANUAL_STOCK_REASON_OTHER_MIN} characters.`;
export const MANUAL_STOCK_REASON_TOO_LONG_COPY = `Keep the details to ${MANUAL_STOCK_REASON_DETAILS_MAX} characters or fewer.`;
export const MANUAL_STOCK_REASON_ADD_ONLY_COPY =
  'That reason is for stock being added. Choose another reason.';
export const MANUAL_STOCK_REASON_REMOVE_ONLY_COPY =
  'That reason is for stock being removed. Choose another reason.';

/**
 * The smallest change a by-hand entry may record. stock_movements keeps four
 * decimals (numeric(14,4)), so anything smaller would be stored as a change
 * of 0: a movement row that moves nothing.
 */
export const MANUAL_STOCK_QUANTITY_MIN = 0.0001;
export const MANUAL_STOCK_QUANTITY_TOO_SMALL_COPY = `Enter a quantity of at least ${MANUAL_STOCK_QUANTITY_MIN}.`;

export const MANUAL_MOVEMENT_TYPE_ADD_ONLY_COPY =
  'That type of change is for stock being added. Choose another type of change.';
export const MANUAL_MOVEMENT_TYPE_REMOVE_ONLY_COPY =
  'That type of change is for stock being removed. Choose another type of change.';

/** details.reason on the refusal of a by-hand change with no usable reason. */
export const STOCK_REASON_REQUIRED = 'stock_reason_required';
/** details.reason on the refusal of a by-hand change whose type goes the other way. */
export const STOCK_MOVEMENT_TYPE_WRONG_DIRECTION = 'stock_movement_type_wrong_direction';

export function isManualStockReasonCode(value: unknown): value is ManualStockReasonCode {
  return (
    typeof value === 'string' && (MANUAL_STOCK_REASON_CODES as readonly string[]).includes(value)
  );
}

export function stockDirectionOf(quantityChange: number): StockDirection {
  return quantityChange < 0 ? 'remove' : 'add';
}

/**
 * The reasons offered for a change in this direction, in order. A Return
 * (`movementType` 'return') is offered its own reasons, plus the two that go
 * either way, in place of the stock-in ones; every other type of change, and a
 * caller that names none (the phone's sheet), is never offered the return
 * reasons.
 */
export function manualStockReasonsFor(
  direction: StockDirection,
  movementType?: unknown,
): readonly ManualStockReason[] {
  const isReturn = movementType === 'return';
  return MANUAL_STOCK_REASONS.filter((r) => {
    if (!r.directions.includes(direction)) return false;
    if (isReturn) return r.returnOnly === true || r.directions.length === 2;
    return !r.returnOnly;
  });
}

export function manualStockReasonLabel(code: ManualStockReasonCode): string {
  return MANUAL_STOCK_REASONS.find((r) => r.code === code)?.label ?? 'Other';
}

/** Whether "Other" (or any reason) still needs details typed before it can be saved. */
export function manualStockReasonNeedsDetails(
  code: ManualStockReasonCode | null | undefined,
): boolean {
  return code === 'other';
}

/** The text stored on the movement: the label, then the person's own words if any. */
export function composeManualStockReason(
  code: ManualStockReasonCode,
  details?: string | null,
): string {
  const label = manualStockReasonLabel(code);
  const words = (details ?? '').trim();
  return words ? `${label}: ${words}` : label;
}

export type ManualStockReasonCheck =
  | { ok: true; code: ManualStockReasonCode; details: string | null; reason: string }
  /** `field` is set only when the type of change is what was refused. */
  | { ok: false; message: string; field?: 'movementType' };

/**
 * THE rule, everywhere: the type of change goes the same way as the quantity,
 * and a known reason, offered for this direction, with details where the
 * reason needs them and never too many. Returns the text to store. Every form
 * disables its save until this says ok; the server asks it again and refuses
 * with the sentence when it does not.
 *
 * `movementType` is optional so a caller that has none (the phone's sheet,
 * whose type always follows the sign) can still ask about the reason; when it
 * is given, an "in" type with a minus or an "out" type with a plus is refused
 * (MANUAL_MOVEMENT_DIRECTION).
 */
export function checkManualStockReason(input: {
  quantityChange: number;
  reasonCode?: unknown;
  reasonText?: unknown;
  movementType?: unknown;
}): ManualStockReasonCheck {
  const typeDirection = manualMovementDirection(input.movementType);
  if (typeDirection && typeDirection !== stockDirectionOf(input.quantityChange)) {
    return {
      ok: false,
      message:
        typeDirection === 'add'
          ? MANUAL_MOVEMENT_TYPE_ADD_ONLY_COPY
          : MANUAL_MOVEMENT_TYPE_REMOVE_ONLY_COPY,
      field: 'movementType',
    };
  }
  if (!isManualStockReasonCode(input.reasonCode)) {
    return { ok: false, message: MANUAL_STOCK_REASON_REQUIRED_COPY };
  }
  const code = input.reasonCode;
  const reason = MANUAL_STOCK_REASONS.find((r) => r.code === code)!;
  // A return reason belongs to a Return only. (A Return is not held to the
  // return list: an older open dialog may still send a stock-in reason.)
  if (reason.returnOnly && input.movementType !== 'return') {
    return { ok: false, message: MANUAL_STOCK_REASON_REQUIRED_COPY };
  }
  const direction = stockDirectionOf(input.quantityChange);
  if (!reason.directions.includes(direction)) {
    return {
      ok: false,
      message:
        direction === 'add'
          ? MANUAL_STOCK_REASON_REMOVE_ONLY_COPY
          : MANUAL_STOCK_REASON_ADD_ONLY_COPY,
    };
  }
  const details = typeof input.reasonText === 'string' ? input.reasonText.trim() : '';
  if (details.length > MANUAL_STOCK_REASON_DETAILS_MAX) {
    return { ok: false, message: MANUAL_STOCK_REASON_TOO_LONG_COPY };
  }
  if (manualStockReasonNeedsDetails(code) && details.length < MANUAL_STOCK_REASON_OTHER_MIN) {
    return { ok: false, message: MANUAL_STOCK_REASON_OTHER_COPY };
  }
  return {
    ok: true,
    code,
    details: details || null,
    reason: composeManualStockReason(code, details),
  };
}

/** The kinds a by-hand change may be recorded as (never receive_po, transfer or initial). */
export const MANUAL_MOVEMENT_TYPES = [
  'add',
  'remove',
  'adjust',
  'damage',
  'loss',
  'return',
  'correction',
] as const;

export type ManualMovementType = (typeof MANUAL_MOVEMENT_TYPES)[number];

/**
 * Which way each by-hand type of change goes: an "in" type only adds, an
 * "out" type only removes, and null goes either way. Typed over the whole
 * list, so a new type cannot be added without saying which.
 */
export const MANUAL_MOVEMENT_DIRECTION: Readonly<
  Record<ManualMovementType, StockDirection | null>
> = {
  add: 'add',
  return: 'add',
  remove: 'remove',
  damage: 'remove',
  loss: 'remove',
  adjust: null,
  correction: null,
};

/** The direction a by-hand type of change requires; null for either way or an unknown type. */
export function manualMovementDirection(movementType: unknown): StockDirection | null {
  if (
    typeof movementType !== 'string' ||
    !(MANUAL_MOVEMENT_TYPES as readonly string[]).includes(movementType)
  ) {
    return null;
  }
  return MANUAL_MOVEMENT_DIRECTION[movementType as ManualMovementType];
}

// ─── The open purchase order warning ─────────────────────────────────────────

/** details.reason on the 409 that carries the warning. */
export const OPEN_PURCHASE_ORDER_WARNING = 'open_purchase_order';

/** Purchase orders named in one warning, at most. */
export const OPEN_PURCHASE_ORDER_WARNING_MAX = 5;

/** One open purchase order for the item, as the warning shows it. */
export interface OpenPurchaseOrderForItem {
  id: string;
  poNumber: string;
  supplierName: string | null;
  /** Ordered minus received, across the order's open lines for this item. */
  quantityExpected: number;
}

export interface OpenPurchaseOrderWarning {
  purchaseOrders: OpenPurchaseOrderForItem[];
  /** Whether this person may post a receipt (core canPostReceipt). */
  canReceive: boolean;
}

/** The sentence: shown by the phone's Unsent work for a queued add, and as the 409's message. */
export function openPurchaseOrderWarningMessage(
  purchaseOrders: readonly OpenPurchaseOrderForItem[],
): string {
  const numbers = purchaseOrders.map((p) => p.poNumber).join(', ');
  const which = purchaseOrders.length === 1 ? 'an open purchase order' : 'open purchase orders';
  return (
    `This item is on ${which} (${numbers}). If this stock came in on ${purchaseOrders.length === 1 ? 'that order' : 'one of them'}, ` +
    'receive it on the purchase order instead, so it is not counted twice. To add it by hand anyway, ' +
    'make the change again from the item.'
  );
}

/** "PO-1001 · Acme Supply · 12 still expected" (the supplier left out when not known). */
export function describeOpenPurchaseOrder(po: OpenPurchaseOrderForItem): string {
  return [
    po.poNumber,
    po.supplierName,
    `${formatStockQuantity(po.quantityExpected)} still expected`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/**
 * The warning a refusal carries, or null. Reads `details` defensively: it
 * arrives over the wire, and a client must never render a shape it did not
 * check.
 */
export function readOpenPurchaseOrderWarning(details: unknown): OpenPurchaseOrderWarning | null {
  if (!details || typeof details !== 'object') return null;
  const d = details as { reason?: unknown; purchaseOrders?: unknown; canReceive?: unknown };
  if (d.reason !== OPEN_PURCHASE_ORDER_WARNING || !Array.isArray(d.purchaseOrders)) return null;
  const purchaseOrders: OpenPurchaseOrderForItem[] = [];
  for (const raw of d.purchaseOrders) {
    if (!raw || typeof raw !== 'object') continue;
    const p = raw as Record<string, unknown>;
    if (typeof p.id !== 'string' || typeof p.poNumber !== 'string') continue;
    const qty = Number(p.quantityExpected);
    purchaseOrders.push({
      id: p.id,
      poNumber: p.poNumber,
      supplierName:
        typeof p.supplierName === 'string' && p.supplierName.trim() ? p.supplierName : null,
      quantityExpected: Number.isFinite(qty) ? qty : 0,
    });
  }
  if (purchaseOrders.length === 0) return null;
  return { purchaseOrders, canReceive: d.canReceive === true };
}

/**
 * THE ACKNOWLEDGEMENT IS THE LIST THAT WAS SHOWN. "Add by hand anyway" sends
 * back the ids of the orders the warning named (this, from the warning the
 * client was given), never a bare yes. So a request that never met the
 * warning cannot claim it did, and an add queued offline after a warning is
 * held to the orders the person saw, not to whatever is open when it is sent.
 * Empty when there is no warning.
 */
export function purchaseOrderIdsShown(warning: OpenPurchaseOrderWarning | null): string[] {
  if (!warning) return [];
  return warning.purchaseOrders.slice(0, OPEN_PURCHASE_ORDER_WARNING_MAX).map((p) => p.id);
}

/**
 * The server's side of it: whether every order the warning would name NOW is
 * one the person was shown. A pure comparison with what the caller's own read
 * found (only orders that member may open); the ids sent are never looked up,
 * so an id the member cannot see, or one that does not exist, changes nothing
 * and costs nothing. Ids sent for orders no longer open are simply unused.
 */
export function everyOpenPurchaseOrderAcknowledged(
  purchaseOrders: readonly OpenPurchaseOrderForItem[],
  acknowledgedIds: readonly string[] | null | undefined,
): boolean {
  const acknowledged = new Set((acknowledgedIds ?? []).map((id) => id.toLowerCase()));
  return purchaseOrders.every((p) => acknowledged.has(p.id.toLowerCase()));
}

// ─── The web action's request ────────────────────────────────────────────────

/**
 * The web Adjust stock dialog's request (adjustStockAction). The type of
 * change and the reason are checked by checkManualStockReason.
 * `acknowledgedPurchaseOrderIds` is sent only after the person saw the open
 * purchase order warning and chose "Add by hand anyway": the ids of the orders
 * it named (purchaseOrderIdsShown), at most as many as one warning names.
 */
export const manualAdjustStockSchema = z
  .object({
    itemId: uuidSchema,
    // The same ±1,000,000 bound as adjustStockSchema (the numeric(14,4) column).
    quantityChange: z.coerce
      .number()
      .finite()
      .min(-1_000_000)
      .max(1_000_000)
      .refine((v) => v !== 0, 'Enter a quantity other than 0.')
      .refine(
        (v) => v === 0 || Math.abs(v) >= MANUAL_STOCK_QUANTITY_MIN,
        MANUAL_STOCK_QUANTITY_TOO_SMALL_COPY,
      ),
    movementType: z.enum(MANUAL_MOVEMENT_TYPES),
    reasonCode: z
      .string()
      .max(MANUAL_STOCK_REASON_CODE_MAX, MANUAL_STOCK_REASON_REQUIRED_COPY)
      .optional(),
    reasonText: z.string().max(2000).optional(),
    notes: z.string().max(2000).optional(),
    acknowledgedPurchaseOrderIds: z
      .array(uuidSchema)
      .max(OPEN_PURCHASE_ORDER_WARNING_MAX)
      .optional(),
  })
  .superRefine((v, ctx) => {
    const check = checkManualStockReason(v);
    if (!check.ok)
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: check.message,
        path: [check.field ?? 'reasonCode'],
      });
  });
export type ManualAdjustStockInput = z.infer<typeof manualAdjustStockSchema>;
