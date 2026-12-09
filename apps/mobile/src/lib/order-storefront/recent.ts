import type { RecentOrder } from '@stockpilot/core';

import {
  IdBatchReadError,
  fetchAllRowsByIds,
  idReadSelect,
  readErrorMessage,
  type IdReadClient,
  type PageResult,
} from '../id-batches';

/**
 * THE PERSON'S RECENT ORDERS (phone ordering phase 2, F6-1): what "Recent
 * items" and "Order again" are built from. Three reads the person already
 * makes today, each through their own session and each narrowed to them:
 *   - order_submissions: the person's OWN submission records (its select
 *     policy lets a member read only their own rows), placed ones only: the
 *     orders they placed, for themselves or for someone else;
 *   - order_requests where they are the requester: the orders placed for them;
 *   - order_request_lines of those orders.
 * Only this warehouse's orders count, because only this warehouse's items are
 * in the storefront. A failed read THROWS (IdBatchReadError); it is never
 * "no orders". Pure apart from the injected client.
 */

/** How many earlier orders are read. */
export const RECENT_ORDERS_READ = 20;

export interface RecentOrdersScope {
  orgId: string;
  userId: string;
  warehouseId: string;
}

interface OrderRow {
  id: string;
  order_number: number | null;
  created_at: string;
  warehouse_id: string | null;
  fulfillment_type?: string | null;
}

/** The newest rows of one read, never the whole table. */
async function newest<Row>(query: PromiseLike<PageResult<Row>>): Promise<Row[]> {
  let res: PageResult<Row>;
  try {
    res = await query;
  } catch (err) {
    throw new IdBatchReadError(err instanceof Error ? err.message : String(err), null);
  }
  if (res.error) throw new IdBatchReadError(readErrorMessage(res.error, res.status, res.statusText), res.status ?? null);
  return res.data ?? [];
}

export async function readRecentOrders(client: IdReadClient, scope: RecentOrdersScope): Promise<RecentOrder[]> {
  const { orgId, userId, warehouseId } = scope;
  const [submissions, mine] = await Promise.all([
    newest(
      idReadSelect(client, 'order_submissions', 'order_request_id')
        .eq('organization_id', orgId)
        .eq('user_id', userId)
        .eq('outcome', 'placed')
        .order('created_at', { ascending: false })
        .range(0, RECENT_ORDERS_READ - 1) as PromiseLike<PageResult<{ order_request_id: string | null }>>,
    ),
    newest(
      idReadSelect(client, 'order_requests', 'id, order_number, created_at, warehouse_id, fulfillment_type')
        .eq('organization_id', orgId)
        .eq('requester_user_id', userId)
        .eq('warehouse_id', warehouseId)
        .order('created_at', { ascending: false })
        .range(0, RECENT_ORDERS_READ - 1) as PromiseLike<PageResult<OrderRow>>,
    ),
  ]);

  const placedIds = submissions.map((s) => s.order_request_id).filter((v): v is string => typeof v === 'string');
  const placed = await fetchAllRowsByIds<OrderRow>(placedIds, (batch) => (from, to) =>
    idReadSelect(client, 'order_requests', 'id, order_number, created_at, warehouse_id, fulfillment_type')
      .eq('organization_id', orgId)
      .in('id', batch)
      .order('id', { ascending: true })
      .range(from, to) as PromiseLike<PageResult<OrderRow>>,
  );

  const placedSet = new Set(placedIds);
  const byId = new Map<string, OrderRow>();
  for (const o of [...mine, ...placed]) if (o.warehouse_id === warehouseId) byId.set(o.id, o);
  const orders = [...byId.values()]
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
    .slice(0, RECENT_ORDERS_READ);

  const lines = await fetchAllRowsByIds<{ order_request_id: string; item_id: string; quantity_requested: number | string | null }>(
    orders.map((o) => o.id),
    (batch) => (from, to) =>
      idReadSelect(client, 'order_request_lines', 'order_request_id, item_id, quantity_requested')
        .in('order_request_id', batch)
        .order('order_request_id', { ascending: true })
        .order('created_at', { ascending: true })
        .range(from, to) as PromiseLike<
        PageResult<{ order_request_id: string; item_id: string; quantity_requested: number | string | null }>
      >,
  );
  const linesByOrder = new Map<string, RecentOrder['lines'][number][]>();
  for (const l of lines) {
    const q = Number(l.quantity_requested);
    if (!Number.isFinite(q) || q <= 0) continue;
    const list = linesByOrder.get(l.order_request_id) ?? [];
    list.push({ itemId: l.item_id, quantity: q });
    linesByOrder.set(l.order_request_id, list);
  }
  return orders.map((o) => ({
    id: o.id,
    orderNumber: o.order_number ?? null,
    createdAt: o.created_at,
    placedByMe: placedSet.has(o.id),
    fulfillmentType: o.fulfillment_type === 'delivery' || o.fulfillment_type === 'pickup' ? o.fulfillment_type : null,
    lines: linesByOrder.get(o.id) ?? [],
  }));
}
