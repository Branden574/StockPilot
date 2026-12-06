/**
 * The stock-dependent actions on an order: "Approve partial" (pending) and
 * "Resume fulfillment" (backordered), and the note under Approve.
 *
 * MOVED FROM THE PHONE (apps/mobile/src/lib/order-stock-check.ts) so the web
 * order page and the phone order screen gate the same way from the same
 * check. The check itself now comes from readiness (`readinessStockFlags`,
 * readiness.ts), which reads the facts the frozen RPCs decide on, instead of
 * two separate on-hand and reservation reads per platform.
 *
 * A failed check is never a check with zeros in it: a failed read, an item the
 * viewer cannot read, or an order past the line cap DISABLES the action and
 * says why. (Before: a failed on-hand read counted every item as 0 on hand, so
 * a fully stocked order offered "Approve partial"; a failed reservations read
 * counted 0 reserved and offered a Resume the server then refused.)
 */

import type { PartialAction } from './partial-fulfilment';
import type { OrderReadinessResult, OrderStockCheck, ReadinessItemAssessment } from './readiness';

/** What the order screen renders for the stock-dependent actions. */
export interface OrderStockGates {
  /** pending_approval only. Plain Approve is never gated here: the server's
   *  strict approve refuses such an order with its own clear message (and
   *  `approveShortNotice` says so beforehand). */
  approvePartial: 'hidden' | 'enabled' | 'disabled';
  /** backordered only. `waiting` keeps the existing "Resume unlocks…" line. */
  resume: 'enabled' | 'disabled' | 'waiting';
  /** Why an action is disabled, shown under the actions. */
  notice: string | null;
  /** Whether a "Try again" can help (a read failed, not a hidden item). */
  canRetry: boolean;
}

const HIDDEN_ITEMS_PREFIX =
  'Some items on this order are not visible to you, so stock could not be checked.';

const LINES_CAPPED_PREFIX =
  'This order has more than 200 lines, so stock is not checked here.';

const ITEM_MOVED_PREFIX =
  'An item on this order now belongs to another warehouse, so this will be refused. Remove that line first.';

export function orderStockGates(status: string, check: OrderStockCheck): OrderStockGates {
  const failedRead = check.state === 'failed' && check.reason === 'read';
  const notice = (action: string): string => {
    if (check.state === 'failed' && check.reason === 'lines_capped') {
      return `${LINES_CAPPED_PREFIX} ${action} is unavailable.`;
    }
    return failedRead
      ? `Could not check stock for this order. ${action} is unavailable until it loads.`
      : `${HIDDEN_ITEMS_PREFIX} ${action} is unavailable.`;
  };
  if (status === 'pending_approval') {
    if (check.state === 'failed') {
      return {
        approvePartial: 'disabled',
        resume: 'waiting',
        notice: notice('Approve partial'),
        canRetry: failedRead,
      };
    }
    if (check.state === 'ok' && check.itemMoved) {
      // approve_partial raises item_warehouse_mismatch for the whole order.
      return {
        approvePartial: 'disabled',
        resume: 'waiting',
        notice: `${ITEM_MOVED_PREFIX} Approve partial is unavailable.`,
        canRetry: false,
      };
    }
    return {
      approvePartial: check.state === 'ok' && check.isShortStock ? 'enabled' : 'hidden',
      resume: 'waiting',
      notice: null,
      canRetry: false,
    };
  }
  if (status === 'backordered') {
    if (check.state === 'failed') {
      return {
        approvePartial: 'hidden',
        resume: 'disabled',
        notice: notice('Resume fulfillment'),
        canRetry: failedRead,
      };
    }
    if (check.state === 'ok' && check.itemMoved) {
      // resume_fulfillment raises item_warehouse_mismatch too.
      return {
        approvePartial: 'hidden',
        resume: 'disabled',
        notice: `${ITEM_MOVED_PREFIX} Resume fulfillment is unavailable.`,
        canRetry: false,
      };
    }
    return {
      approvePartial: 'hidden',
      resume: check.state === 'ok' && check.hasFulfillableStock ? 'enabled' : 'waiting',
      notice: null,
      canRetry: false,
    };
  }
  return { approvePartial: 'hidden', resume: 'waiting', notice: null, canRetry: false };
}

/**
 * The note under Approve on a pending order a strict Approve would refuse:
 * "2 lines ask for more than is available now, so Approve will be refused. Use
 * Approve partial or change the lines." Null otherwise (including a failed
 * check: the gates' own notice speaks then).
 *
 * NOT "short": the count is approve_order_request's own (lines whose item asks
 * for more than on hand less every hold), which also takes in lines readiness
 * calls "Waiting on a PO" or "Can't confirm". The readiness strip counts
 * "short" lines by readiness state; the two numbers answer different
 * questions, so they must not share a word.
 *
 * An item that moved warehouse keeps Approve partial off (orderStockGates), so
 * the note never suggests it then.
 */
export function approveShortNotice(check: OrderStockCheck): string | null {
  if (check.state !== 'ok' || !check.isShortStock) return null;
  const n = Math.max(1, check.shortLineCount ?? 1);
  const refused = `${n} ${n === 1 ? 'line asks' : 'lines ask'} for more than is available now, so Approve will be refused.`;
  return check.itemMoved ? `${refused} Change the lines.` : `${refused} Use Approve partial or change the lines.`;
}

// ── Approving an order its own warehouse cannot pick (0496) ─────────────────

/** The approval steps the warning speaks for: Approve and Approve partial on
 *  a pending order, Resume fulfillment on a backordered one. */
export type LocalPickAction = 'approve' | PartialAction;

const LOCAL_PICK_FROM_STATUS: Readonly<Record<LocalPickAction, string>> = {
  approve: 'pending_approval',
  approve_partial: 'pending_approval',
  resume: 'backordered',
};

/** One item the order's own warehouse cannot pick in full. */
export interface LocalPickShortItem {
  itemId: string;
  itemName: string;
  /** What a pick can draw for this order now (readiness `pickable`: live
   *  places in the order's warehouse or at organization level, never Staging,
   *  another warehouse or an archived place; 0496's draw). */
  pickable: number;
  /** What the order asks of the item (requested; Resume: still owed). */
  needed: number;
  /** Stock waiting in Staging here would cover it: put it away, no transfer. */
  inStaging: boolean;
  /** "Graph paper pad: this warehouse has 2 to pick and this order needs 5. You can
   *  still approve; transfer stock in before picking." */
  message: string;
}

function lq(n: number): string {
  return (Number.isFinite(n) ? n : 0).toLocaleString('en-US', { maximumFractionDigits: 4 });
}

function lq4(x: number): number {
  return Math.round(x * 10_000) / 10_000;
}

const LOCAL_EPS = 0.00005;

/**
 * The warning before an approval when the order's own warehouse does not hold
 * enough to pick: one line per item, the approval itself unchanged (the RPCs
 * decide on stock on record across the organization, as before 0496; a pick
 * since 0496 draws only live places in the order's warehouse or at
 * organization level, and one-click picks what is there and backorders the
 * rest).
 *
 * The rule is readiness's own `pickable`, which order_readiness_facts counts
 * over exactly the places complete_picking draws (0496 restates the facts so
 * an archived place counts nowhere; pgTAP 0496 K1/K2 and the parity cases hold
 * the two together), so the warning and the pick cannot disagree. An item is
 * named when what is pickable here is less than what the step would hold now
 * (min(asked, on hand less every hold), the RPCs' own number): a shortfall
 * that is not on record anywhere is the backorder's business, not this note's.
 *
 * Only two numbers per item, both about this order and its own warehouse:
 * what is pickable here and what the order asks. Never another warehouse's
 * stock or its name.
 *
 * Nothing (an empty list) when the step would be refused anyway (an item
 * short on record for a strict Approve, an item that moved warehouse,
 * nothing free to resume) or cannot be checked (a failed read, an item the
 * viewer cannot see, an order past the line cap): the stock notices speak
 * then.
 */
export function localPickShortItems(
  result: OrderReadinessResult | null | undefined,
  action: LocalPickAction,
): LocalPickShortItem[] {
  if (!result || result.state === 'failed') return [];
  const a = result.assessment;
  if (a.phase !== 'to_pick' || a.order.status !== LOCAL_PICK_FROM_STATUS[action]) return [];
  if (a.linesCapped) return [];
  if (a.items.some((it) => !it.visible || !it.quantities || !it.facts)) return [];
  // approve, approve_partial and resume_fulfillment all refuse a moved item.
  if (a.items.some((it) => it.facts?.itemWarehouseId !== a.order.warehouseId)) return [];

  const rows: Array<{ it: ReadinessItemAssessment; asked: number; hold: number }> = [];
  for (const it of a.items) {
    const qn = it.quantities!;
    const asked = action === 'resume' ? qn.demand : qn.requested;
    if (asked <= LOCAL_EPS) continue;
    // A strict Approve refuses an item asking more than is free on record.
    if (action === 'approve' && asked > qn.approveAvailable + LOCAL_EPS) return [];
    rows.push({ it, asked, hold: Math.min(asked, qn.approveAvailable) });
  }
  // resume_fulfillment refuses when it would hold nothing at all.
  if (action === 'resume' && rows.every((r) => r.hold <= LOCAL_EPS)) return [];

  const verb = action === 'resume' ? 'resume' : 'approve';
  const out: LocalPickShortItem[] = [];
  for (const { it, asked, hold } of rows) {
    const qn = it.quantities!;
    if (hold <= LOCAL_EPS || qn.pickable + LOCAL_EPS >= hold) continue;
    const inStaging = qn.pickable + qn.staging + LOCAL_EPS >= hold;
    const next = inStaging
      ? 'put away what is waiting in Staging before picking'
      : 'transfer stock in before picking';
    out.push({
      itemId: it.itemId,
      itemName: it.facts!.name,
      pickable: lq4(qn.pickable),
      needed: lq4(asked),
      inStaging,
      message: `${it.facts!.name}: this warehouse has ${lq(qn.pickable)} to pick and this order needs ${lq(asked)}. You can still ${verb}; ${next}.`,
    });
  }
  return out;
}
