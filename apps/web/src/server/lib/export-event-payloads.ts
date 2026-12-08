/**
 * The payload of each connector export event a member's action records, in
 * one place, so the action that records the event and the later run that
 * records a missed one (server/services/missed-export-events.ts, docket B85)
 * build the same object from the same fields.
 *
 * Pure: nothing here reads or writes. Each caller brings the facts, the
 * action from what it just did, the later run from the stored record.
 */

/** purchase_order.ordered: the connectors read the order by its id. */
export function purchaseOrderOrderedPayload(purchaseOrderId: string): Record<string, unknown> {
  return { poId: purchaseOrderId };
}

export interface ReceiptPostedFacts {
  purchaseOrderId: string;
  warehouseId: string;
  receiptNumber: string;
  lineCount: number;
  totalAccepted: number;
  totalRejected: number;
}

/** receipt.posted: the connectors read the receipt and its lines by its id. */
export function receiptPostedPayload(facts: ReceiptPostedFacts): Record<string, unknown> {
  return {
    purchaseOrderId: facts.purchaseOrderId,
    warehouseId: facts.warehouseId,
    receiptNumber: facts.receiptNumber,
    lineCount: facts.lineCount,
    totalAccepted: facts.totalAccepted,
    totalRejected: facts.totalRejected,
  };
}

/** return.created: it names no person. */
export function returnCreatedPayload(
  returnId: string,
  returnNumber: string | null,
  orderRequestId: string,
): Record<string, unknown> {
  return { returnId, returnNumber, orderRequestId };
}

/** One return line as both readers select it: its quantity and its order line's unit cost. */
export interface ReturnClosedLine {
  quantity: number | null;
  order_request_line:
    | { unit_cost_at_request: number | null }
    | { unit_cost_at_request: number | null }[]
    | null;
}

/** The columns of return_lines the return.closed payload is built from. */
export const RETURN_CLOSED_LINE_COLUMNS =
  'quantity, order_request_line:order_request_lines!order_request_line_id (unit_cost_at_request)';

/**
 * return.closed. The total is informational: each line's quantity times its
 * source order line's unit_cost_at_request, to the cent.
 */
export function returnClosedPayload(
  facts: { orderRequestId: string; returnNumber: string | null },
  lines: ReturnClosedLine[],
): Record<string, unknown> {
  let total = 0;
  for (const row of lines) {
    const ol = Array.isArray(row.order_request_line)
      ? (row.order_request_line[0] ?? null)
      : (row.order_request_line ?? null);
    total += (Number(row.quantity) || 0) * (Number(ol?.unit_cost_at_request) || 0);
  }
  return {
    orderRequestId: facts.orderRequestId,
    returnNumber: facts.returnNumber,
    lineCount: lines.length,
    total: Math.round((total + Number.EPSILON) * 100) / 100,
  };
}
