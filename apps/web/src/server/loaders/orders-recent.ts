import 'server-only';

import type { RecentOrder } from '@stockpilot/core';

import { createClient } from '@/lib/supabase/server';

/**
 * The person's own recent orders in one warehouse (F6-6), for the storefront's
 * "Recent items" strip and "Order again" list. The same three reads the phone
 * makes (apps/mobile/src/lib/order-storefront/recent.ts), through the
 * VISITOR'S OWN session client so row level security decides what is read:
 *   - order_submissions: the visitor's own rows only (its select policy),
 *     placed ones: the orders they placed, for themselves or someone else;
 *   - order_requests where they are the requester: orders placed for them;
 *   - the lines of those orders.
 * Which items can be ordered now is decided by the caller's catalog, never
 * here. NEVER REJECTS: a failed read is an empty answer (both parts of the
 * page simply stay out), logged with a short label only.
 */

const READ = 20;

export interface RecentOrdersScope {
  organizationId: string;
  userId: string;
  warehouseId: string;
}

interface OrderRow {
  id: string;
  order_number: number | null;
  created_at: string;
  warehouse_id: string | null;
}

class RecentReadError extends Error {}

function rowsOf<T>(res: { data: unknown[] | null; error: { message: string } | null }): T[] {
  if (res.error) throw new RecentReadError('read failed');
  return (res.data ?? []) as T[];
}

export async function loadRecentOrders(scope: RecentOrdersScope): Promise<RecentOrder[]> {
  try {
    const supabase = await createClient();
    const { organizationId, userId, warehouseId } = scope;
    const [submissionsRes, mineRes] = await Promise.all([
      supabase
        .from('order_submissions')
        .select('order_request_id')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('outcome', 'placed')
        .order('created_at', { ascending: false })
        .limit(READ),
      supabase
        .from('order_requests')
        .select('id, order_number, created_at, warehouse_id')
        .eq('organization_id', organizationId)
        .eq('requester_user_id', userId)
        .eq('warehouse_id', warehouseId)
        .order('created_at', { ascending: false })
        .limit(READ),
    ]);
    const submissions = rowsOf<{ order_request_id: string | null }>(submissionsRes);
    const mine = rowsOf<OrderRow>(mineRes);
    const placedIds = submissions.map((s) => s.order_request_id).filter((v): v is string => typeof v === 'string');
    const placed =
      placedIds.length === 0
        ? []
        : rowsOf<OrderRow>(
            await supabase
              .from('order_requests')
              .select('id, order_number, created_at, warehouse_id')
              .eq('organization_id', organizationId)
              // in-list-bound: the person's own last 20 submissions (limit above)
              .in('id', placedIds)
              .order('created_at', { ascending: false })
              .limit(READ),
          );
    const byId = new Map<string, OrderRow>();
    for (const o of [...mine, ...placed]) if (o.warehouse_id === warehouseId) byId.set(o.id, o);
    const orders = [...byId.values()]
      .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
      .slice(0, READ);
    if (orders.length === 0) return [];
    const lines = rowsOf<{ order_request_id: string; item_id: string; quantity_requested: number | string | null }>(
      await supabase
        .from('order_request_lines')
        .select('order_request_id, item_id, quantity_requested')
        // in-list-bound: at most 20 orders (slice above); a line count is bounded by the order's own cap
        .in('order_request_id', orders.map((o) => o.id))
        .order('created_at', { ascending: true })
        .limit(1000),
    );
    const byOrder = new Map<string, RecentOrder['lines'][number][]>();
    for (const l of lines) {
      const q = Number(l.quantity_requested);
      if (!Number.isFinite(q) || q <= 0) continue;
      const list = byOrder.get(l.order_request_id) ?? [];
      list.push({ itemId: l.item_id, quantity: q });
      byOrder.set(l.order_request_id, list);
    }
    return orders.map((o) => ({
      id: o.id,
      orderNumber: o.order_number ?? null,
      createdAt: o.created_at,
      lines: byOrder.get(o.id) ?? [],
    }));
  } catch {
    // A SHORT LABEL ONLY: a message can quote request details.
    console.warn('[recent-orders] read failed');
    return [];
  }
}
