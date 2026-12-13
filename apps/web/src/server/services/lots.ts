import 'server-only';

import {
  computeLotExpiry,
  expiryBucket,
  sortLotsFefo,
  type ExpiryBucket,
} from '@stockpilot/core';

import { getWarehouseAccess } from '@/lib/auth/warehouse';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';

import { assertModuleEnabled, assertPermission, ServiceError, withContext, type ServiceContext } from './context';
import { fetchAllRowsByIds } from './lib/fetch-by-ids';
import { fetchAllRows } from './lib/paginate';

/**
 * Escape LIKE metacharacters so a user's needle is matched LITERALLY by
 * PostgREST `.ilike()` (recurring pattern #16). PostgREST hands the pattern
 * to Postgres unmodified, so `_` stays "any single char" and `%` stays "any
 * run" unless escaped here — tracing lot `LOT_1` used to also report the
 * receipts and order picks of `LOT11` and `LOT-1` as consumption of LOT_1,
 * and a needle ending in `\` left the pattern ending in the escape char
 * (Postgres error -> internal_error). Lot numbers may legally contain all
 * three (core/schemas/receipts.ts allows any string up to 120 chars).
 *
 * Byte-identical siblings live in procedures.ts, vendor-item-mappings.ts,
 * po-imports.ts and movements.ts. Extracting the one shared helper touches
 * files owned elsewhere in this wave, so it stays a follow-up (pattern #26):
 * when that lands, delete this copy and import it instead.
 */
function escapeIlike(q: string): string {
  return q.replace(/[\\%_]/g, (m) => `\\${m}`);
}

export interface AgingLotRow {
  itemId: string;
  itemName: string;
  sku: string | null;
  lotNumber: string;
  expirationDate: string | null;
  /** Effective expiry (explicit date or received + shelf life), ISO or null. */
  effectiveExpiry: string | null;
  bucket: ExpiryBucket;
  receivedQty: number;
  pickedQty: number;
  /** receivedQty - pickedQty, floored at 0. Approximate unless picks recorded. */
  remaining: number;
}

export interface FefoSuggestion {
  lotNumber: string;
  expirationDate: string | null;
  effectiveExpiry: string | null;
  bucket: ExpiryBucket;
  remaining: number;
  expired: boolean;
  nearExpiry: boolean;
}

export interface LotTraceResult {
  lotNumber: string;
  /** True when the reader is limited by warehouse: the result covers only the
   *  warehouses they work in. */
  limitedToYourWarehouses: boolean;
  receipts: Array<{
    receiptNumber: string | null;
    receivedAt: string;
    itemId: string;
    itemName: string;
    qty: number;
    expirationDate: string | null;
  }>;
  picks: Array<{
    orderRequestId: string | null;
    /** The picking order's number (drives the SO- handle); null on legacy
     *  orders that predate order_number, and when the pick has no order. */
    orderNumber: number | null;
    qty: number;
    pickedAt: string;
    pickedBy: string | null;
  }>;
}

interface RawLotRow {
  lot_number: string;
  expiration_date: string | null;
  qty_base: number;
  created_at: string;
  receipt_lines: {
    item_id: string;
    receipts: { organization_id: string; receipt_number?: string | null; status?: string | null } | null;
    inventory_items: { name: string; sku: string | null; shelf_life_days: number | null } | null;
  } | null;
}

/**
 * LotsService — food vertical lot/expiry/FEFO read + audit. LIGHT model: NO
 * per-lot stock. `remaining` = received − recorded picks (floored at 0), exact
 * only when picks are recorded via the FEFO action. Gated on `lot_serial`.
 */
export class LotsService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new LotsService(await withContext());
  }

  /** Effective "now" — single source so tests/usage stay consistent. */
  private now(): Date {
    return new Date();
  }

  /**
   * The warehouses a reader of the reports is limited to, or null when the
   * reader reads every warehouse. Receipts, receipt lines and lots follow the
   * member's warehouses; picks do not, so a limited reader's received and
   * picked quantities must be put on the same basis (see pickTotals).
   */
  private async limitedWarehouseIds(): Promise<string[] | null> {
    const access = await getWarehouseAccess(this.ctx);
    return access.hasAllAccess ? null : access.readableIds;
  }

  /** Whether the reader of the lot reports is limited to some warehouses. */
  async limitedByWarehouse(): Promise<boolean> {
    return (await this.limitedWarehouseIds()) !== null;
  }

  /**
   * Sum recorded picks keyed by `${itemId}::${lotNumber}`.
   *
   * `scope.client` is the client the lots were read with, so received and
   * picked come from the same side of row level security. `itemIds` limits the
   * read to those items. `warehouseIds` (a reader limited by warehouse) counts
   * only the picks of orders in those warehouses: a lot pick draws only its
   * order's warehouse, so that is the warehouse the pick belongs to, and a pick
   * with no order belongs to none of them.
   */
  private async pickTotals(scope: {
    client: ServiceContext['supabase'];
    itemIds?: string[];
    warehouseIds?: string[] | null;
  }): Promise<Map<string, number>> {
    // PostgREST clamps any single response to `[api] max_rows = 1000`, so an
    // un-paginated scan would SILENTLY drop pick events past the first 1000 —
    // under-counting picked qty and over-stating the remaining-on-hand used for
    // aging/FEFO (a food-safety hazard: the soonest-expiring lot could look
    // healthier than it is). Paginate in 1000-row `.range()` windows with a
    // stable `.order('id')` and accumulate the full set.
    type PickRow = {
      item_id: string;
      lot_number: string;
      qty: number;
      order_request?: { warehouse_id: string | null } | { warehouse_id: string | null }[] | null;
    };
    const columns = scope.warehouseIds
      ? 'item_id, lot_number, qty, order_request:order_requests!order_request_id (warehouse_id)'
      : 'item_id, lot_number, qty';
    const base = () =>
      scope.client
        .from('lot_pick_events')
        .select(columns)
        .eq('organization_id', this.ctx.organizationId);
    const window = (q: ReturnType<typeof base>, from: number, to: number) =>
      q.order('id', { ascending: true }).range(from, to) as unknown as PromiseLike<{
        data: PickRow[] | null;
        error: { message: string } | null;
      }>;
    const rows = scope.itemIds
      ? await fetchAllRowsByIds<PickRow>(scope.itemIds, (batch) => (from, to) =>
          window(base().in('item_id', batch), from, to),
        )
      : await fetchAllRows<PickRow>((from, to) => window(base(), from, to));
    const mine = scope.warehouseIds ? new Set(scope.warehouseIds) : null;
    const totals = new Map<string, number>();
    for (const r of rows) {
      if (mine) {
        const order = Array.isArray(r.order_request) ? (r.order_request[0] ?? null) : (r.order_request ?? null);
        if (!order?.warehouse_id || !mine.has(order.warehouse_id)) continue;
      }
      const key = `${r.item_id}::${r.lot_number}`;
      totals.set(key, (totals.get(key) ?? 0) + Number(r.qty));
    }
    return totals;
  }

  /**
   * The Aging & expiry REPORT: reports:read (the MFA step-up first) and the
   * lot module, then the aging scan over lots of items the READER can read,
   * on the reader's own client. The report page's data path checks for
   * itself; getAgingInventory stays ungated for picking's FEFO suggestions.
   *
   * Receipts, receipt lines and lots follow the member's warehouses, so a
   * reader limited by warehouse sees only the lots received in them; the item
   * is what carries category scope, so the report inner-joins it (see
   * agingScan). For a limited reader the picks netted out are the picks of
   * orders in the same warehouses, so received and picked share one basis.
   */
  async agingReport(): Promise<AgingLotRow[]> {
    assertPermission(this.ctx, 'reports:read');
    return this.agingScan({ readableItemsOnly: true });
  }

  /**
   * The aging scan behind picking's FEFO suggestions: every lot of the given
   * items, received and picked on the same whole-organization basis, so a
   * picker limited by warehouse gets the hint a manager gets. Picking is not a
   * report. The read uses the service role and is bounded two ways: by the
   * workspace (an organization filter on the read, and every row returned is
   * checked against the workspace again) and by item ids the member can read
   * (the requested ids are first intersected with the items the member's own
   * client can see). An item the member cannot read yields nothing. The
   * picking page checks the member's access to the order before it asks.
   * A non-empty id list is required: there is no whole-workspace scan on the
   * service role.
   */
  async getAgingInventory(itemIds: readonly [string, ...string[]]): Promise<AgingLotRow[]> {
    assertModuleEnabled(this.ctx, 'lot_serial');
    const readable = await this.readableItemIds(itemIds);
    if (readable.length === 0) return [];
    return this.agingScan({ readableItemsOnly: false, itemIds: readable });
  }

  /** The given ids that the member's own client can read (row security decides). */
  private async readableItemIds(itemIds: readonly string[]): Promise<string[]> {
    const rows = await fetchAllRowsByIds<{ id: string }>(itemIds, (batch) => (from, to) =>
      this.ctx.supabase
        .from('inventory_items')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .in('id', batch)
        .order('id', { ascending: true })
        .range(from, to) as unknown as PromiseLike<{ data: { id: string }[] | null; error: { message: string } | null }>,
    );
    return rows.map((r) => r.id);
  }

  /**
   * `readableItemsOnly` (the report): the item embed is an INNER join, so
   * PostgREST drops a lot whose item row level security hides from the
   * caller, before the page window; any row whose item still comes back null
   * is dropped here as well. Recorded picks need no filter by item: they are
   * only looked up by the (item, lot) keys of the lots that remain.
   */
  private async agingScan(
    opts: { readableItemsOnly: true } | { readableItemsOnly: false; itemIds: string[] },
  ): Promise<AgingLotRow[]> {
    assertModuleEnabled(this.ctx, 'lot_serial');
    const itemIds = opts.readableItemsOnly ? undefined : opts.itemIds;
    if (itemIds && itemIds.length === 0) return [];
    const wholeOrg = !opts.readableItemsOnly;
    const client = wholeOrg ? createAdminClient() : this.ctx.supabase;
    const limitedTo = wholeOrg ? null : await this.limitedWarehouseIds();
    const itemEmbed = opts.readableItemsOnly
      ? 'inventory_items:item_id!inner ( name, sku, shelf_life_days )'
      : 'inventory_items:item_id ( name, sku, shelf_life_days )';
    // `!inner` on the embeds is REQUIRED for the nested org filter to actually
    // constrain top-level rows (a PostgREST gotcha — without it the filter on an
    // embedded column is a no-op). On the member's client, row level security
    // also scopes receipt_line_lots (to the member's warehouses), so the org
    // filter is belt-and-suspenders; on the service role it is the first of
    // two walls (the rows are checked against the workspace again below). The
    // nested filters were exercised against a real PostgREST with two
    // workspaces sharing a lot number: with and without the item list, no row
    // of the other workspace came back.
    // PostgREST clamps any single response to `[api] max_rows = 1000`, so an
    // un-paginated scan SILENTLY drops lot rows past the first 1000 — and a
    // truncated scan can omit the soonest-expiring lot entirely, corrupting the
    // aging buckets + FEFO suggestion (food-safety hazard). Paginate in 1000-row
    // `.range()` windows with a stable `.order('id')` (orders by the top-level
    // receipt_line_lots.id) and accumulate the full rowset before aggregating.
    const base = () =>
      client
        .from('receipt_line_lots')
        .select(
          `lot_number, expiration_date, qty_base, created_at,
           receipt_lines:receipt_line_id!inner (
             item_id,
             receipts:receipt_id!inner ( organization_id, receipt_number, status ),
             ${itemEmbed}
           )`,
        )
        .eq('receipt_lines.receipts.organization_id', this.ctx.organizationId)
        // Exclude reversed/canceled/draft receipts — only posted receipts
        // represent real on-hand stock. (receipt_line_lots rows are NOT
        // removed on reversal, so without this they'd inflate aging.)
        .eq('receipt_lines.receipts.status', 'posted');
    // PostgREST types nested embeds as arrays; the runtime shape is the
    // single related row we expect, hence the same `unknown` cast the
    // pre-pagination code used.
    const window = (q: ReturnType<typeof base>, from: number, to: number) =>
      q.order('id', { ascending: true }).range(from, to) as unknown as PromiseLike<{
        data: RawLotRow[] | null;
        error: { message: string } | null;
      }>;
    const fetched = itemIds
      ? await fetchAllRowsByIds<RawLotRow>(itemIds, (batch) => (from, to) =>
          window(base().in('receipt_lines.item_id', batch), from, to),
        )
      : await fetchAllRows<RawLotRow>((from, to) => window(base(), from, to));
    // Second wall: whatever the read returned, only rows of this workspace are
    // counted. On the service role the nested organization filter is the only
    // other scope, so a row of another workspace is dropped here and reported.
    const data = fetched.filter((r) => r.receipt_lines?.receipts?.organization_id === this.ctx.organizationId);
    if (data.length !== fetched.length) {
      void reportError(new Error('A lot read returned rows of another workspace'), {
        tag: 'lots.aging_scan.foreign_rows',
        organizationId: this.ctx.organizationId,
        extra: { dropped: fetched.length - data.length },
      });
    }

    const picks = await this.pickTotals({ client, itemIds, warehouseIds: limitedTo });
    const now = this.now();

    // Aggregate received qty per (item, lot); keep latest item meta, min
    // received date, and the EARLIEST non-null explicit expiration date across
    // merged rows (FEFO is only safe if we treat the soonest-expiring sibling
    // as the lot's expiry — keeping the first-seen row's date arbitrarily could
    // under-state urgency).
    const agg = new Map<
      string,
      { row: RawLotRow; received: number; receivedAt: string; expirationDate: string | null }
    >();
    for (const raw of data) {
      const itemId = raw.receipt_lines?.item_id;
      if (!itemId) continue;
      // The report shows only lots of items the reader can read.
      if (opts.readableItemsOnly && !raw.receipt_lines?.inventory_items) continue;
      const key = `${itemId}::${raw.lot_number}`;
      const prev = agg.get(key);
      const received = Number(raw.qty_base);
      if (prev) {
        prev.received += received;
        if (raw.created_at < prev.receivedAt) prev.receivedAt = raw.created_at;
        // Keep the earliest non-null expiration date.
        if (
          raw.expiration_date &&
          (prev.expirationDate === null || raw.expiration_date < prev.expirationDate)
        ) {
          prev.expirationDate = raw.expiration_date;
        }
      } else {
        agg.set(key, {
          row: raw,
          received,
          receivedAt: raw.created_at,
          expirationDate: raw.expiration_date,
        });
      }
    }

    const rows: Array<AgingLotRow & { expiry: Date | null }> = [];
    for (const [key, { row, received, receivedAt, expirationDate }] of agg) {
      const itemId = row.receipt_lines!.item_id;
      const item = row.receipt_lines!.inventory_items;
      const pickedQty = picks.get(key) ?? 0;
      const remaining = Math.max(0, received - pickedQty);
      if (remaining <= 0) continue;
      const expiry = computeLotExpiry(
        { expirationDate, receivedAt },
        { shelfLifeDays: item?.shelf_life_days ?? null },
      );
      rows.push({
        itemId,
        itemName: item?.name ?? '—',
        sku: item?.sku ?? null,
        lotNumber: row.lot_number,
        expirationDate,
        effectiveExpiry: expiry ? expiry.toISOString() : null,
        bucket: expiryBucket(expiry, now),
        receivedQty: received,
        pickedQty,
        remaining,
        expiry,
      });
    }
    return sortLotsFefo(rows).map(({ expiry: _expiry, ...rest }) => rest);
  }

  /**
   * Batch FEFO suggestions for many items in ONE aging scan (avoids the
   * pick-page N+1 of calling getAgingInventory once per item). Returns a map
   * keyed by itemId; items with no remaining lots are simply absent. The same
   * answer for a picker limited by warehouse as for a manager.
   */
  async getFefoSuggestionsByItems(itemIds: string[]): Promise<Record<string, FefoSuggestion[]>> {
    assertModuleEnabled(this.ctx, 'lot_serial');
    const wanted = new Set(itemIds);
    const [first, ...rest] = [...wanted];
    if (first === undefined) return {};
    // Only the items on the order are read, on the whole-organization basis.
    const all = await this.getAgingInventory([first, ...rest]);
    const out: Record<string, FefoSuggestion[]> = {};
    for (const r of all) {
      if (!wanted.has(r.itemId)) continue;
      const expired = r.bucket === 'expired';
      (out[r.itemId] ??= []).push({
        lotNumber: r.lotNumber,
        expirationDate: r.expirationDate,
        effectiveExpiry: r.effectiveExpiry,
        bucket: r.bucket,
        remaining: r.remaining,
        expired,
        nearExpiry: expired || r.bucket === 'le7',
      });
    }
    return out;
  }

  async getFefoSuggestion(itemId: string): Promise<FefoSuggestion[]> {
    return (await this.getFefoSuggestionsByItems([itemId]))[itemId] ?? [];
  }

  /** The Recall / lot trace REPORT (its only caller): reports:read (the MFA
   *  step-up first) and the lot module, checked here, not only by the reports
   *  layout, because a server action is reachable without the page.
   *
   *  Only lots of items the reader can read: both reads inner-join the item
   *  (PostgREST drops the row when row level security hides the item) and drop
   *  any row whose item still comes back null. Receipts follow the member's
   *  warehouses; picks are read by every member, so a reader limited by
   *  warehouse is shown only the picks of orders in those warehouses and the
   *  result says so (`limitedToYourWarehouses`). */
  async traceLot(lotNumber: string): Promise<LotTraceResult> {
    assertPermission(this.ctx, 'reports:read');
    assertModuleEnabled(this.ctx, 'lot_serial');
    const term = lotNumber.trim();
    if (!term) throw new ServiceError('validation_error', 'Enter a lot number to trace.');
    const limitedTo = await this.limitedWarehouseIds();
    // Search literally: `term` is raw operator input from the lot-trace box.
    const needle = `%${escapeIlike(term)}%`;

    const { data: lotRows, error: lotErr } = await this.ctx.supabase
      .from('receipt_line_lots')
      .select(
        `lot_number, expiration_date, qty_base, created_at,
         receipt_lines:receipt_line_id!inner (
           item_id,
           receipts:receipt_id!inner ( organization_id, receipt_number, status ),
           inventory_items:item_id!inner ( name )
         )`,
      )
      .eq('receipt_lines.receipts.organization_id', this.ctx.organizationId)
      // Only trace through posted receipts — reversed/canceled receipts leave
      // their receipt_line_lots rows behind and would otherwise show as live.
      .eq('receipt_lines.receipts.status', 'posted')
      .ilike('lot_number', needle);
    if (lotErr) throw new ServiceError('internal_error', lotErr.message);

    // The parent order's number rides along: lot_pick_events snapshots no order
    // handle, and the trace report shows WHICH order consumed the lot — it must
    // print the same SO- number the order page does, not an id prefix.
    // order_requests is readable by every accepted org member under RLS; its
    // warehouse says which warehouse a pick belongs to.
    const { data: pickRows, error: pickErr } = await this.ctx.supabase
      .from('lot_pick_events')
      .select(
        `order_request_id, qty, picked_at, picked_by, lot_number,
         order_request:order_requests!order_request_id (order_number, warehouse_id),
         item:inventory_items!item_id!inner (id)`,
      )
      .eq('organization_id', this.ctx.organizationId)
      .ilike('lot_number', needle);
    if (pickErr) throw new ServiceError('internal_error', pickErr.message);

    const mine = limitedTo ? new Set(limitedTo) : null;
    return {
      lotNumber: term,
      limitedToYourWarehouses: mine !== null,
      receipts: ((lotRows ?? []) as unknown as RawLotRow[])
        .filter((r) => r.receipt_lines?.inventory_items != null)
        .map((r) => ({
          receiptNumber: r.receipt_lines?.receipts?.receipt_number ?? null,
          receivedAt: r.created_at,
          itemId: r.receipt_lines?.item_id ?? '',
          itemName: (r.receipt_lines?.inventory_items as { name?: string } | null)?.name ?? '—',
          qty: Number(r.qty_base),
          expirationDate: r.expiration_date,
        })),
      picks: ((pickRows ?? []) as unknown as Array<{
        order_request_id: string | null; qty: number; picked_at: string; picked_by: string | null;
        order_request:
          | { order_number: number | null; warehouse_id: string | null }
          | { order_number: number | null; warehouse_id: string | null }[]
          | null;
        item: { id: string } | { id: string }[] | null;
      }>)
        .filter((p) => (Array.isArray(p.item) ? p.item.length > 0 : p.item != null))
        .filter((p) => {
          if (!mine) return true;
          const order = Array.isArray(p.order_request) ? (p.order_request[0] ?? null) : (p.order_request ?? null);
          return !!order?.warehouse_id && mine.has(order.warehouse_id);
        })
        .map((p) => {
          const order = Array.isArray(p.order_request)
            ? (p.order_request[0] ?? null)
            : (p.order_request ?? null);
          return {
            orderRequestId: p.order_request_id,
            orderNumber: order?.order_number ?? null,
            qty: Number(p.qty),
            pickedAt: p.picked_at,
            pickedBy: p.picked_by,
          };
        }),
    };
  }

  async recordLotPicks(input: {
    orderRequestId: string | null;
    orderRequestLineId: string | null;
    itemId: string;
    picks: Array<{ lotNumber: string; qty: number; expirationDate: string | null }>;
  }): Promise<void> {
    assertModuleEnabled(this.ctx, 'lot_serial');
    // Recording a lot pick is part of the picking activity — mirror the pick
    // flow's permission (OrderRequestsService.recordPickedLine uses
    // 'items:update', which staff can perform). Migration 0162's
    // lot_pick_events_write RLS floor is set to 'staff' to match.
    assertPermission(this.ctx, 'items:update');
    const picks = input.picks.filter((p) => p.lotNumber.trim() && p.qty > 0);
    if (picks.length === 0) throw new ServiceError('validation_error', 'No lot picks to record.');

    const { data: item, error: itemErr } = await this.ctx.supabase
      .from('inventory_items')
      .select('expiry_policy, shelf_life_days')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', input.itemId)
      .maybeSingle();
    if (itemErr) throw new ServiceError('internal_error', itemErr.message);
    if (!item) throw new ServiceError('not_found', 'Item not found.');
    const policy = (item as { expiry_policy?: string } | null)?.expiry_policy ?? 'warn';
    const shelfLifeDays = (item as { shelf_life_days?: number | null } | null)?.shelf_life_days ?? null;

    if (policy === 'block') {
      const now = this.now();
      for (const p of picks) {
        const expiry = computeLotExpiry(
          { expirationDate: p.expirationDate, receivedAt: now.toISOString() },
          { shelfLifeDays },
        );
        if (expiry && expiry.getTime() <= now.getTime()) {
          throw new ServiceError(
            'validation_error',
            `Lot ${p.lotNumber} is expired and this item blocks picking expired stock.`,
          );
        }
      }
    }

    const { error: insErr } = await this.ctx.supabase.from('lot_pick_events').insert(
      picks.map((p) => ({
        organization_id: this.ctx.organizationId,
        order_request_id: input.orderRequestId,
        order_request_line_id: input.orderRequestLineId,
        item_id: input.itemId,
        lot_number: p.lotNumber.trim(),
        expiration_date: p.expirationDate,
        qty: p.qty,
        picked_by: this.ctx.userId,
      })),
    );
    if (insErr) throw new ServiceError('internal_error', insErr.message);
  }
}
