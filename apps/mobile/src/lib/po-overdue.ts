import { pastExpectedDayTest, resolveOrgTimezone } from '@stockpilot/core';

/**
 * The Purchase orders list's Overdue view, and its "created <date>" line in
 * the ORGANIZATION's time zone (docket B35).
 *
 * Overdue is the web's rule (purchase-orders/page.tsx, ?status=overdue;
 * PurchaseOrdersService.listOverdue and OVERDUE_PO_STATUSES): a receivable
 * purchase order (expected, ordered or partly received) whose expected day is
 * before the organization's today. The day is worked out the way the Receive
 * screen does (receive-overdue.ts): core's pastExpectedDayTest, with
 * organizations.timezone as the screen read it (`null`: not read, unset or
 * unreadable, which core reads as its documented default zone).
 *
 * Pure: no React Native import, so it is tested on its own.
 */

/** The statuses a purchase order can be overdue in (the web's list). */
export const OVERDUE_PO_STATUSES: readonly string[] = [
  'expected_inbound',
  'ordered',
  'partially_received',
];

/** The purchase orders the Overdue view lists, in the order given. */
export function overduePurchaseOrders<Row extends { status: string; expected_at: string | null }>(
  rows: readonly Row[],
  now: Date,
  timeZone: string | null,
): Row[] {
  // The organization's day once, not once per purchase order.
  const isPast = pastExpectedDayTest(now, timeZone);
  return rows.filter((r) => OVERDUE_PO_STATUSES.includes(r.status) && isPast(r.expected_at));
}

/**
 * The Overdue view's count line. When the read was cut at the list's page
 * size (`cut`), the rows shown are only the first of them, so the count is a
 * floor and the line says "At least" (the phone's own words for a count that
 * is not the whole, as in the Items list's "at least N on hand").
 */
export function overdueCountLine(count: number, cut = false): string {
  return `${cut ? 'At least ' : ''}${count} overdue`;
}

/**
 * The "created <date>" line: the day the purchase order was created on, in
 * the organization's zone. `zone` null means it has not been read yet: the
 * phone's own zone, as the line was before.
 */
export function poCreatedLabel(createdAt: string, zone: string | null, locale?: string): string {
  const day = new Date(createdAt).toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    ...(zone === null ? {} : { timeZone: resolveOrgTimezone(zone) }),
  });
  return `created ${day}`;
}
