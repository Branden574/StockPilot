import 'server-only';

import { reportModules, type ReportSlug } from '@/lib/reports/report-access';
import {
  compareBundleActivity,
  compareCategoryRollups,
  compareMovementTypes,
  compareWarehouseRollups,
} from '@/lib/reports/row-order';

import { isPastExpectedDay, isUuid, resolveOrgTimezone } from '@stockpilot/core';
import { orgDayOf } from '@/lib/reports/org-day';
import type { CostHistoryReadCut, ReportReadCut } from '@/lib/reports/read-cut-copy';

import {
  assertModuleEnabled,
  assertPermission,
  ServiceError,
  withContext,
  type ServiceContext,
  permissionRefusal,
} from './context';
import { fetchAllRowsByIds } from './lib/fetch-by-ids';
import { orgTimeZoneFor } from './lib/org-time-zone';
import { whereReorderCandidate } from './lib/orderable-items';
import { fetchAllRows, PAGE_SIZE } from './lib/paginate';

export interface ValuationRow {
  itemId: string;
  sku: string;
  name: string;
  warehouseName: string | null;
  categoryName: string | null;
  quantityOnHand: number;
  unitCost: number;
  value: number;
  /** Only with `withLocations`: the item's bin label (rack picker). */
  binLocation?: string | null;
  /** Only with `withLocations`: the item's primary location name. */
  primaryLocationName?: string | null;
}

export interface ValuationReport {
  rows: ValuationRow[];
  totalValue: number;
  totalUnits: number;
  itemCount: number;
  byWarehouse: Array<{ warehouseId: string | null; warehouseName: string; value: number; units: number }>;
  byCategory: Array<{ categoryId: string | null; categoryName: string; value: number; units: number }>;
}

export interface MovementSummaryRow {
  itemId: string;
  sku: string;
  name: string;
  totalIn: number;
  totalOut: number;
  netChange: number;
  movementCount: number;
}

export interface MovementSummary {
  rangeDays: number;
  byType: Array<{ movementType: string; count: number; totalQty: number }>;
  topMovers: MovementSummaryRow[];
  totalMovements: number;
}

export interface ReorderRow {
  itemId: string;
  sku: string;
  name: string;
  warehouseName: string | null;
  quantityOnHand: number;
  reorderPoint: number;
  reorderQuantity: number;
  deficit: number;
  unitCost: number;
  estimatedReorderCost: number;
}

export interface ReorderForecast {
  rows: ReorderRow[];
  totalItems: number;
  totalDeficit: number;
  totalEstimatedCost: number;
}

export interface ShrinkageRow {
  movementId: string;
  createdAt: string;
  itemId: string;
  sku: string;
  itemName: string;
  quantityChange: number;
  unitCost: number;
  costImpact: number;
  reason: string | null;
  notes: string | null;
}

export interface ShrinkageReport {
  rangeDays: number;
  rows: ShrinkageRow[];
  totalUnits: number;
  totalCost: number;
}

export interface SupplierScorecardRow {
  supplierId: string;
  supplierName: string;
  totalPos: number;
  receivedPos: number;
  openPos: number;
  totalSpend: number;
  openValue: number;
  onTimeRate: number | null; // 0..1, null when no comparable POs
  avgLeadDays: number | null; // null when nothing fully received
  fillRate: number | null; // 0..1, null when nothing ordered
  lastReceivedAt: string | null;
}

export interface VelocityClassRow {
  itemId: string;
  sku: string;
  name: string;
  warehouseName: string | null;
  categoryName: string | null;
  quantityOnHand: number;
  unitCost: number;
  /** Total units leaving this item (movements with quantity_change < 0) in window. */
  unitsOut: number;
  /** unitsOut × unit_cost — the metric ABC ranks by. */
  valueOut: number;
  /** Most recent out-movement in window. Null = no movements. */
  lastOutAt: string | null;
  /** A = top 80% of value, B = next 15%, C = bottom 5%, D = no movement (dead). */
  velocityClass: 'A' | 'B' | 'C' | 'D';
}

export interface VelocityClassReport {
  rangeDays: number;
  rows: VelocityClassRow[];
  summary: { A: number; B: number; C: number; D: number };
  totalValueOut: number;
}

export interface DeadStockRow {
  itemId: string;
  sku: string;
  name: string;
  warehouseName: string | null;
  categoryName: string | null;
  quantityOnHand: number;
  unitCost: number;
  /** Carrying cost: qty × unit_cost. The dollars sitting on the shelf. */
  carryingValue: number;
  /** Days since the item was created in the system. */
  ageDays: number;
  /** Days the item has been stagnant in the dead-stock window — capped
   *  to the window length since older history isn't queried. */
  stagnantDays: number;
}

export interface DeadStockReport {
  rangeDays: number;
  rows: DeadStockRow[];
  totalCarryingValue: number;
  itemCount: number;
}

export interface SupplierScorecardReport {
  rangeDays: number;
  rows: SupplierScorecardRow[];
  totalPos: number;
  totalSpend: number;
  totalOpenValue: number;
  /** Null when every purchase order of the period was counted; else how many of how many. */
  readCut: ReportReadCut | null;
}

export interface CostHistoryPoint {
  /** ISO timestamp this unit cost was committed/observed. */
  date: string;
  /** Unit cost we paid (or committed to pay), in org currency. */
  unitCost: number;
  /** Where the price came from: a PO line we ordered, or a posted receipt. */
  source: 'purchase_order' | 'receipt';
}

export interface SupplierCostSeries {
  /** Supplier id, or '__none' when a PO/receipt carried no supplier. */
  supplierId: string;
  supplierName: string;
  /** Chronological (oldest → newest) unit-cost observations. */
  points: CostHistoryPoint[];
}

export interface ItemCostHistory {
  itemId: string;
  series: SupplierCostSeries[];
  /** Most recent unit cost across all suppliers (null when no history). */
  lastUnitCost: number | null;
  /** Simple mean of every observed unit cost (null when no history). */
  avgUnitCost: number | null;
  /** Total number of price observations across all suppliers. */
  pointCount: number;
  /** The organization's zone the range days were read in. Set by the report read
   *  (itemCostHistoryReport) so the printed Date column uses the same zone (N90). */
  timeZone?: string;
  /** Null when every line of both sources was counted; else, per source, how many of how many. */
  readCut: CostHistoryReadCut | null;
}

/**
 * A report aggregate's error, mapped. The six report_* functions (0380) gate
 * themselves: 42501 with hint `unauthenticated` or `forbidden`, P0001 with
 * hint `module_disabled`. Those become the matching ServiceError, so a route
 * answers 401/403 and never 500. Anything else (a missing grant during a
 * rollout, a timeout) is an internal error: its raw text stays server-side.
 */
function reportRpcError(error: {
  message: string;
  code?: string | null;
  hint?: string | null;
}): ServiceError {
  if (error.code === '42501' && error.hint === 'unauthenticated') {
    return new ServiceError('unauthenticated', 'Sign in to see this report.');
  }
  if (error.code === '42501' && error.hint === 'forbidden') {
    return permissionRefusal('reports:read');
  }
  if (error.code === 'P0001' && error.hint === 'module_disabled') {
    return new ServiceError('module_disabled', 'A module this report needs is not enabled.');
  }
  return new ServiceError('internal_error', error.message);
}

/** The most pages of PAGE_SIZE rows one report aggregate is read in (100,000
 *  items or bundles, twice the 50,000-item scale the app is load-tested at).
 *  Past it the report fails rather than reading on without end. */
const AGGREGATE_MAX_PAGES = 100;

/**
 * Every row of a report aggregate that returns one row per item or bundle
 * (report_item_out_movements, report_bundle_activity,
 * report_bundle_component_value). PostgREST answers any request with at most
 * 1000 rows and no error, so one unpaged call dropped every row past the
 * 1000th: items that moved were classed dead, and bundles were left out of the
 * totals. `page(from, to)` is the call ordered by the function's key (a stable
 * order is required, as in fetchAllRows) and windowed to those rows. A failed
 * page throws the same mapped refusal an unpaged call did (reportRpcError):
 * never the pages before it standing in for the whole.
 */
async function allAggregateRows<Row>(
  fn: string,
  page: (from: number, to: number) => PromiseLike<{
    data: unknown;
    error: { message: string; code?: string | null; hint?: string | null } | null;
  }>,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let n = 0; n < AGGREGATE_MAX_PAGES; n += 1) {
    const from = n * PAGE_SIZE;
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) throw reportRpcError(error);
    const window = (data ?? []) as Row[];
    for (const row of window) rows.push(row);
    if (window.length < PAGE_SIZE) return rows;
  }
  throw new ServiceError(
    'internal_error',
    `${fn} returned more than ${AGGREGATE_MAX_PAGES * PAGE_SIZE} rows`,
  );
}

export class ReportsService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new ReportsService(await withContext());
  }

  /**
   * THE REPORT GATE. reports:read (the MFA step-up first, as every
   * assertPermission) and the modules this report reads (lib/reports/
   * report-access). Every report method below calls it before its first
   * read, so a page, a CSV, a PDF, an XLSX or a server action that reaches
   * the data is checked by the data path itself, never only by the reports
   * layout. The export routes also call it BEFORE their rate limit, so a
   * refused caller never spends the shared export budget.
   *
   * inventoryValuationSummary (the dashboard donut) and itemCostHistory (the
   * item page's cost card) are not reports and are not gated here; the
   * report form of the cost history is itemCostHistoryReport.
   */
  gate(report: ReportSlug): void {
    assertPermission(this.ctx, 'reports:read');
    for (const moduleId of reportModules(report)) assertModuleEnabled(this.ctx, moduleId);
  }

  /**
   * Inventory valuation: per-item cost basis, plus rollups by warehouse
   * and category. All non-deleted, active, non-rental items count.
   *
   * TOTALS (totalValue / totalUnits / itemCount / byWarehouse / byCategory)
   * come from the SQL rollup views via inventoryValuationSummary() — the
   * SAME trusted source the dashboard uses. They GROUP BY in Postgres, so
   * they can NEVER truncate. (Was: summed a 10k-CAPPED item rowset in JS,
   * which silently UNDER-REPORTED a >10k-SKU org's total inventory value.)
   *
   * The per-item DETAIL rows (for the table + CSV/PDF) still stream, but now
   * with NO hard cap — fetchAllRows pages the COMPLETE set. The display needs
   * every row, and the totals above are authoritative regardless of how many
   * rows there are.
   *
   * OPTIONAL `charterId` (Model B, task 8): the owner's decision is that
   * inventory VALUE stays WHOLE (per-org) by default — this param is purely
   * additive. A placement in the "grouped, non-destructive" Model B IS an
   * `inventory_items` row (see docs/superpowers/specs/2026-07-08-model-b-
   * one-item-per-sku-holdings-design.md §8b) — charter stays a column on
   * that row, so "by charter" means `.eq('charter_id', charterId)` on the
   * same table, nothing moves to holdings/RLS. When `opts.charterId` is
   * omitted/null, this method is BYTE-FOR-BYTE the pre-existing whole-org
   * path below (doesn't even query `charters`). When supplied, it is
   * validated against the caller's org first — a foreign or nonexistent
   * charterId returns an EMPTY report (zero totals), never an error and
   * never another org's numbers (see inventoryValuationByCharter()).
   */
  async inventoryValuation(opts?: {
    charterId?: string | null;
    /**
     * Also return each row's `binLocation` and `primaryLocationName`, read in
     * the SAME paged stream as an embed. The inventory-snapshot PDF used to
     * re-read every active item's location with one unpaged, unbatched
     * `.in()` of the whole org's ids, which failed on URL length (and its
     * error was ignored, leaving the Location column blank).
     */
    withLocations?: boolean;
  }): Promise<ValuationReport> {
    this.gate('inventory-valuation');
    const charterId = opts?.charterId?.trim() || null;
    const withLocations = opts?.withLocations === true;
    if (charterId) {
      return this.inventoryValuationByCharter(charterId);
    }

    // Totals + rollups from the vw_inventory_valuation_* views (migration
    // 0179). Filter parity: non-deleted, active, non-rental — identical to
    // the detail-row stream below.
    const summary = await this.inventoryValuationSummary();

    // PostgREST hard-caps every response at `[api] max_rows` (1000). Page
    // through the FULL set (no cap) so the detail table/exports list every
    // item — the totals no longer depend on this rowset.
    type ValuationItemRow = {
      id: string;
      sku: string;
      name: string;
      quantity_on_hand: number;
      unit_cost: number;
      warehouse: { name: string } | { name: string }[] | null;
      category: { name: string } | { name: string }[] | null;
      bin_location?: string | null;
      location?: { name: string } | { name: string }[] | null;
    };
    // A plain string, not a literal union: the typed select parser rejects a
    // union of two column lists, and the row shape is declared above.
    const columns: string = withLocations
      ? `id, sku, name, quantity_on_hand, unit_cost,
         warehouse:warehouses!warehouse_id (name),
         category:categories!category_id (name),
         bin_location, location:locations!primary_location_id (name)`
      : `id, sku, name, quantity_on_hand, unit_cost,
         warehouse:warehouses!warehouse_id (name),
         category:categories!category_id (name)`;
    const data = await fetchAllRows<ValuationItemRow>(
      (from, to) =>
        this.ctx.supabase
          .from('inventory_items')
          .select(columns)
          .eq('organization_id', this.ctx.organizationId)
          .is('deleted_at', null)
          .eq('status', 'active')
          // Rentals (canopies, supplies) circulate rather than sell —
          // excluded from every report so valuations and forecasts
          // reflect only sellable inventory.
          .eq('is_rental', false)
          // Stable order for range pagination; the report re-sorts by
          // quantity_on_hand below.
          .order('id', { ascending: true })
          .range(from, to) as unknown as PromiseLike<{
          data: ValuationItemRow[] | null;
          error: { message: string } | null;
        }>,
      // NO cap — stream every item row for the detail list.
      {},
    );

    const rows: ValuationRow[] = data
      // Preserve the original quantity_on_hand-descending row order.
      .sort((a, b) => (Number(b.quantity_on_hand) || 0) - (Number(a.quantity_on_hand) || 0))
      .map((rec) => {
        const wh = Array.isArray(rec.warehouse) ? rec.warehouse[0] : rec.warehouse;
        const cat = Array.isArray(rec.category) ? rec.category[0] : rec.category;
        const qty = Number(rec.quantity_on_hand) || 0;
        const cost = Number(rec.unit_cost) || 0;
        const row: ValuationRow = {
          itemId: rec.id,
          sku: rec.sku,
          name: rec.name,
          warehouseName: wh?.name ?? null,
          categoryName: cat?.name ?? null,
          quantityOnHand: qty,
          unitCost: cost,
          value: qty * cost,
        };
        if (withLocations) {
          const loc = Array.isArray(rec.location) ? rec.location[0] : rec.location;
          row.binLocation = rec.bin_location ?? null;
          row.primaryLocationName = loc?.name ?? null;
        }
        return row;
      });

    return {
      rows,
      totalValue: summary.totalValue,
      totalUnits: summary.totalUnits,
      itemCount: summary.itemCount,
      byWarehouse: summary.byWarehouse,
      byCategory: summary.byCategory,
    };
  }

  /**
   * Charter-scoped valuation (Model B, task 8) — value/units summed ONLY
   * over `inventory_items` rows with `charter_id = charterId`. Reporting-only:
   * does not touch the default whole-org path, no on-hand write, no schema
   * change (charter is already a column on `inventory_items`).
   *
   * Two-step, fail-closed:
   *   1. Confirm `charterId` belongs to the CALLER'S org
   *      (`charters.organization_id = ctx.organizationId`). A row that
   *      belongs to a different org resolves to `null` exactly like a
   *      nonexistent id — the two cases are indistinguishable on purpose,
   *      so a caller can never use this to probe whether a charter id exists
   *      in someone else's org.
   *   2. Stream every matching item (same predicate as the whole-org path —
   *      non-deleted, active, non-rental — plus `charter_id = charterId`,
   *      NO cap) and aggregate totals/byWarehouse/byCategory in JS. This
   *      mirrors vw_inventory_valuation_by_warehouse/_by_category's GROUP BY
   *      exactly (sum qty×cost, sum qty, count(*), grouped by warehouse/
   *      category id+name) — just pre-filtered to one charter instead of the
   *      whole org, so a per-charter dataset can't hit the truncation
   *      failure mode 0179/0227 fixed for whole-org sums.
   */
  private async inventoryValuationByCharter(charterId: string): Promise<ValuationReport> {
    // A charter id is always a uuid, so anything else matches no charter: the
    // same empty report as a foreign id, without a query. (Handed to
    // PostgREST, it answered 22P02 and the report failed with a 500.)
    if (!isUuid(charterId)) {
      return { rows: [], totalValue: 0, totalUnits: 0, itemCount: 0, byWarehouse: [], byCategory: [] };
    }
    const { data: charterRow, error: charterErr } = await this.ctx.supabase
      .from('charters')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', charterId)
      .maybeSingle();
    if (charterErr) throw new ServiceError('internal_error', charterErr.message);
    if (!charterRow) {
      // Foreign or nonexistent charterId: empty report, not an error — the
      // caller learns nothing about whether the id exists elsewhere.
      return { rows: [], totalValue: 0, totalUnits: 0, itemCount: 0, byWarehouse: [], byCategory: [] };
    }

    type ValuationItemRow = {
      id: string;
      sku: string;
      name: string;
      quantity_on_hand: number;
      unit_cost: number;
      warehouse_id: string | null;
      category_id: string | null;
      warehouse: { name: string } | { name: string }[] | null;
      category: { name: string } | { name: string }[] | null;
    };
    const data = await fetchAllRows<ValuationItemRow>(
      (from, to) =>
        this.ctx.supabase
          .from('inventory_items')
          .select(
            `id, sku, name, quantity_on_hand, unit_cost, warehouse_id, category_id,
         warehouse:warehouses!warehouse_id (name),
         category:categories!category_id (name)`,
          )
          .eq('organization_id', this.ctx.organizationId)
          .is('deleted_at', null)
          .eq('status', 'active')
          .eq('is_rental', false)
          .eq('charter_id', charterId)
          .order('id', { ascending: true })
          .range(from, to),
      // NO cap — same untruncated guarantee as the whole-org detail stream.
      {},
    );

    const byWarehouse = new Map<
      string,
      { warehouseId: string | null; warehouseName: string; value: number; units: number }
    >();
    const byCategory = new Map<
      string,
      { categoryId: string | null; categoryName: string; value: number; units: number }
    >();

    const rows: ValuationRow[] = data
      .sort((a, b) => (Number(b.quantity_on_hand) || 0) - (Number(a.quantity_on_hand) || 0))
      .map((rec) => {
        const wh = Array.isArray(rec.warehouse) ? rec.warehouse[0] : rec.warehouse;
        const cat = Array.isArray(rec.category) ? rec.category[0] : rec.category;
        const qty = Number(rec.quantity_on_hand) || 0;
        const cost = Number(rec.unit_cost) || 0;
        const value = qty * cost;

        const whKey = rec.warehouse_id ?? '__none';
        const whEntry = byWarehouse.get(whKey) ?? {
          warehouseId: rec.warehouse_id ?? null,
          warehouseName: wh?.name ?? 'Unassigned',
          value: 0,
          units: 0,
        };
        whEntry.value += value;
        whEntry.units += qty;
        byWarehouse.set(whKey, whEntry);

        const catKey = rec.category_id ?? '__none';
        const catEntry = byCategory.get(catKey) ?? {
          categoryId: rec.category_id ?? null,
          categoryName: cat?.name ?? 'Uncategorized',
          value: 0,
          units: 0,
        };
        catEntry.value += value;
        catEntry.units += qty;
        byCategory.set(catKey, catEntry);

        return {
          itemId: rec.id,
          sku: rec.sku,
          name: rec.name,
          warehouseName: wh?.name ?? null,
          categoryName: cat?.name ?? null,
          quantityOnHand: qty,
          unitCost: cost,
          value,
        };
      });

    return {
      rows,
      totalValue: rows.reduce((s, r) => s + r.value, 0),
      totalUnits: rows.reduce((s, r) => s + r.quantityOnHand, 0),
      itemCount: rows.length,
      // The same order as the whole-org rollups (value, then name, then id),
      // so the two paths list tied rows alike on the same page.
      byWarehouse: [...byWarehouse.values()].sort(compareWarehouseRollups),
      byCategory: [...byCategory.values()].sort(compareCategoryRollups),
    };
  }

  /**
   * Lightweight valuation rollups for the DASHBOARD — the by-warehouse and
   * by-category breakdowns + totals, aggregated in Postgres via the
   * vw_inventory_valuation_* views (migration 0179; security_invoker → RLS
   * scopes each view to the caller's org). Unlike inventoryValuation(), this
   * does NOT pull per-item rows into Node, so its cost is flat regardless of
   * item count (the dashboard donut only needs the rollups). Use the full
   * inventoryValuation() for the report page + CSV/PDF export.
   */
  async inventoryValuationSummary(): Promise<
    Pick<ValuationReport, 'totalValue' | 'totalUnits' | 'itemCount' | 'byWarehouse' | 'byCategory'>
  > {
    const orgId = this.ctx.organizationId;
    type CategoryViewRow = {
      category_id: string | null;
      category_name: string | null;
      value: number;
      units: number;
    };
    type WarehouseViewRow = {
      warehouse_id: string | null;
      warehouse_name: string | null;
      value: number;
      units: number;
      item_count: number;
    };
    // One row per warehouse, and one per category, with active items: each
    // read page by page in id order, so an organization past PostgREST's
    // 1000-row max_rows keeps every row (one read answered an arbitrary
    // 1000, and the totals below sum the warehouse rows). Under 1000 rows
    // each is the same single read.
    const [whRows, catRows] = await Promise.all([
      fetchAllRows<WarehouseViewRow>((from, to) =>
        this.ctx.supabase
          .from('vw_inventory_valuation_by_warehouse')
          .select('warehouse_id, warehouse_name, value, units, item_count')
          .eq('organization_id', orgId)
          .order('warehouse_id', { ascending: true, nullsFirst: true })
          .range(from, to),
      ),
      fetchAllRows<CategoryViewRow>((from, to) =>
        this.ctx.supabase
          .from('vw_inventory_valuation_by_category')
          .select('category_id, category_name, value, units, item_count')
          .eq('organization_id', orgId)
          .order('category_id', { ascending: true, nullsFirst: true })
          .range(from, to),
      ),
    ]);

    const byWarehouse = whRows
      .map((r) => ({
        warehouseId: r.warehouse_id ?? null,
        warehouseName: r.warehouse_name ?? 'Unassigned',
        value: Number(r.value) || 0,
        units: Number(r.units) || 0,
      }))
      // A view has no row order: ties on value break by name, then id, so
      // tied warehouses keep their places from one load to the next.
      .sort(compareWarehouseRollups);

    const byCategory = catRows
      .map((r) => ({
        categoryId: r.category_id ?? null,
        categoryName: r.category_name ?? 'Uncategorized',
        value: Number(r.value) || 0,
        units: Number(r.units) || 0,
      }))
      .sort(compareCategoryRollups);

    // Every active item has exactly one warehouse bucket (null → Unassigned),
    // so the warehouse rollup sums to the grand total.
    const totalValue = byWarehouse.reduce((s, w) => s + w.value, 0);
    const totalUnits = byWarehouse.reduce((s, w) => s + w.units, 0);
    const itemCount = whRows.reduce((s, r) => s + (Number(r.item_count) || 0), 0);

    return { totalValue, totalUnits, itemCount, byWarehouse, byCategory };
  }

  /**
   * Stock movement summary over the last `days` days. Aggregates by
   * movement_type and identifies the top items by gross qty moved.
   */
  async movementSummary(days = 30): Promise<MovementSummary> {
    this.gate('stock-movements');
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    // The by-type rollup and the top-mover ranking are computed DB-side
    // (0225). (Was: paged up to a 50k-row cap and aggregated in JS — past the
    // cap the byType counts / totalMovements silently truncated, since the
    // raw movements were an id-ordered SUBSET.) The raw movements are never
    // displayed (only byType + top-N), so nothing streams here. `since` is
    // passed as the exact instant the JS computed so the window boundary is
    // identical to the old path.
    //
    // THE CALLER'S CLIENT, never the service role (0380): the functions are
    // SECURITY INVOKER, so the caller's RLS decides which movements and items
    // count. The service role read the whole organization and handed a
    // warehouse- or category-scoped reader other warehouses' SKUs and names.
    const orgId = this.ctx.organizationId;
    const [byTypeRes, topRes] = await Promise.all([
      this.ctx.supabase.rpc('report_movement_type_summary', {
        p_organization_id: orgId,
        p_since: since,
      }),
      this.ctx.supabase.rpc('report_top_movers', {
        p_organization_id: orgId,
        p_since: since,
        p_limit: 50,
      }),
    ]);
    if (byTypeRes.error) throw reportRpcError(byTypeRes.error);
    if (topRes.error) throw reportRpcError(topRes.error);

    const byType = (
      (byTypeRes.data ?? []) as Array<{
        movement_type: string;
        movement_count: number;
        total_qty: number;
      }>
    )
      .map((r) => ({
        movementType: r.movement_type,
        count: Number(r.movement_count) || 0,
        totalQty: Number(r.total_qty) || 0,
      }))
      // The function groups with no ORDER BY, so its rows come back in
      // whatever order the plan produces. Ties on count break by the type's
      // code: two types at 3 (initial, bundle_distribution) swapped places
      // between two CSVs of the same data.
      .sort(compareMovementTypes);

    // totalMovements = every movement in the window = the sum of the by-type
    // counts (movement_type is NOT NULL, so every row lands in exactly one
    // bucket — same identity the old `data.length` relied on).
    const totalMovements = byType.reduce((s, t) => s + t.count, 0);

    const topMovers: MovementSummaryRow[] = (
      (topRes.data ?? []) as Array<{
        item_id: string;
        sku: string;
        name: string;
        total_in: number;
        total_out: number;
        movement_count: number;
      }>
    ).map((r) => {
      const totalIn = Number(r.total_in) || 0;
      const totalOut = Number(r.total_out) || 0;
      return {
        itemId: r.item_id,
        sku: r.sku,
        name: r.name,
        totalIn,
        totalOut,
        netChange: totalIn - totalOut,
        movementCount: Number(r.movement_count) || 0,
      };
    });

    return {
      rangeDays: days,
      byType,
      topMovers,
      totalMovements,
    };
  }

  /**
   * Items at or below their reorder_point. Includes the deficit (how many
   * units to bring back to the reorder quantity) and an estimated cost
   * to do so.
   */
  async reorderForecast(): Promise<ReorderForecast> {
    this.gate('reorder-forecast');
    // PostgREST caps responses at 1000 rows; page the full set so the
    // forecast covers every below-reorder-point item, not just the first
    // 1000. The final rows are re-sorted by deficit, so fetch order is
    // irrelevant — page by id.
    //
    // UNCAPPED, like the "Draft PO from suggestions" action this report
    // mirrors (its button count is this report's totalItems). A cap here
    // (it was 5,000) silently dropped every below-par item past it from the
    // page, the CSV and the PDF and understated the totals, with no notice.
    // Candidates: the shared reorder-candidate predicate (lib/orderable-items),
    // so the report lists exactly what the draft action and the daily
    // auto-reorder consider — never a kit's pre-assembled stock.
    type ReorderItemRow = {
      id: string;
      sku: string;
      name: string;
      quantity_on_hand: number;
      reorder_point: number;
      reorder_quantity: number;
      unit_cost: number;
      warehouse_id: string | null;
      warehouse: { name: string } | { name: string }[] | null;
    };
    const data = await fetchAllRows<ReorderItemRow>((from, to) =>
      whereReorderCandidate(
        this.ctx.supabase
          .from('inventory_items')
          .select(
            `id, sku, name, quantity_on_hand, reorder_point, reorder_quantity, unit_cost, warehouse_id,
         warehouse:warehouses!warehouse_id (name)`,
          ),
        this.ctx.organizationId,
        { withReorderPoint: true },
      )
        .order('id', { ascending: true })
        .range(from, to),
    );

    const rows: ReorderRow[] = [];
    let totalDeficit = 0;
    let totalEstimatedCost = 0;
    for (const r of data) {
      const qty = Number(r.quantity_on_hand) || 0;
      const reorderPoint = Number(r.reorder_point) || 0;
      if (qty > reorderPoint) continue;
      const reorderQty = Number(r.reorder_quantity) || 0;
      const unitCost = Number(r.unit_cost) || 0;
      const targetQty = Math.max(reorderQty, reorderPoint);
      const deficit = Math.max(0, targetQty - qty);
      const estimatedCost = deficit * unitCost;
      totalDeficit += deficit;
      totalEstimatedCost += estimatedCost;
      const wh = Array.isArray(r.warehouse) ? r.warehouse[0] : r.warehouse;
      rows.push({
        itemId: r.id,
        sku: r.sku,
        name: r.name,
        warehouseName: wh?.name ?? null,
        quantityOnHand: qty,
        reorderPoint,
        reorderQuantity: reorderQty,
        deficit,
        unitCost,
        estimatedReorderCost: estimatedCost,
      });
    }

    return {
      rows: rows.sort((a, b) => b.deficit - a.deficit),
      totalItems: rows.length,
      totalDeficit,
      totalEstimatedCost,
    };
  }

  /**
   * Shrinkage report: negative adjustments over the last `days` days.
   * "Adjust" type movements with quantity_change < 0 are losses; we sum
   * the implied cost using the item's current unit_cost.
   */
  async shrinkage(days = 30): Promise<ShrinkageReport> {
    this.gate('shrinkage');
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    // Totals (units + cost) computed DB-side (0225) so they can NEVER
    // truncate. (Was: summed over a 50k-capped rowset — past the cap
    // totalUnits/totalCost silently understated the loss.) With the CALLER'S
    // client (0380), so the totals cover exactly the movements and items the
    // caller can read, the same set as the detail rows below.
    const totalsRes = await this.ctx.supabase.rpc('report_shrinkage_totals', {
      p_organization_id: this.ctx.organizationId,
      p_since: since,
    });
    if (totalsRes.error) throw reportRpcError(totalsRes.error);
    const totalsRow = (
      (totalsRes.data ?? []) as Array<{ total_units: number; total_cost: number }>
    )[0];
    const totalUnits = Number(totalsRow?.total_units) || 0;
    const totalCost = Number(totalsRow?.total_cost) || 0;

    // Per-event DETAIL rows for the table/exports. Stream the COMPLETE set
    // (no cap) ordered by id; re-sorted by created_at desc below to preserve
    // the original newest-first display order. Identical predicate to the
    // totals RPC, so the streamed rows sum to exactly the totals above.
    type ShrinkageMoveRow = {
      id: string;
      item_id: string;
      quantity_change: number;
      reason: string | null;
      notes: string | null;
      created_at: string;
      item:
        | { id: string; sku: string; name: string; unit_cost: number }
        | { id: string; sku: string; name: string; unit_cost: number }[]
        | null;
    };
    const data = await fetchAllRows<ShrinkageMoveRow>(
      (from, to) =>
        this.ctx.supabase
          .from('stock_movements')
          .select(
            `id, item_id, movement_type, quantity_change, reason, notes, created_at,
         item:inventory_items!item_id (id, sku, name, unit_cost)`,
          )
          .eq('organization_id', this.ctx.organizationId)
          .eq('movement_type', 'adjust')
          .lt('quantity_change', 0)
          .gte('created_at', since)
          .order('id', { ascending: true })
          .range(from, to),
      // NO cap — stream every shrinkage event for the detail list.
      {},
    );

    const rows: ShrinkageRow[] = [];
    for (const r of data) {
      const item = Array.isArray(r.item) ? r.item[0] : r.item;
      if (!item) continue;
      const change = Number(r.quantity_change) || 0;
      const unitCost = Number(item.unit_cost) || 0;
      const lostUnits = Math.abs(change);
      const cost = lostUnits * unitCost;
      rows.push({
        movementId: r.id,
        createdAt: r.created_at,
        itemId: item.id,
        sku: item.sku,
        itemName: item.name,
        quantityChange: change,
        unitCost,
        costImpact: cost,
        reason: r.reason,
        notes: r.notes,
      });
    }

    // Preserve the original newest-first display order (the query used to
    // order by created_at desc before paginating by id).
    rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

    return { rangeDays: days, rows, totalUnits, totalCost };
  }

  /**
   * Per-supplier performance over the last `days` days. Aggregates
   * purchase_orders + purchase_order_items into:
   *   - PO count (total, received, still open)
   *   - Spend (committed total + open dollar value)
   *   - On-time rate: received on or before the expected DAY, the day it
   *     was received read in the org's zone (core isPastExpectedDay; owner
   *     rule 2026-10-06), only POs where both are set. It compared
   *     received_at <= expected_at, the stored midnight UTC, so a delivery
   *     received on its expected day counted as late.
   *   - Avg lead time in days (ordered_at → received_at, full receipts)
   *   - Fill rate (sum quantity_received / sum quantity_ordered) across
   *     all PO items, weighted by qty
   *   - Last received_at
   *
   * Only includes suppliers that had at least one PO in the window.
   *
   * Every purchase order of the period is read, page by page, newest first
   * with the id breaking ties (a total order), up to `ceiling` orders
   * (SUPPLIER_SCORECARD_PO_CEILING). When more exist the scorecard counts the
   * most recent `ceiling` and says so in `readCut`: how many it counted and
   * how many the period holds (null when that count could not be read). A page
   * that fails fails the report. The period ends at a time fixed before the
   * first page (also on the count), so an order written during the read cannot
   * shift later pages; an id already read is dropped as a second guard.
   */
  async supplierScorecard(
    days = 90,
    opts: { ceiling?: number } = {},
  ): Promise<SupplierScorecardReport> {
    this.gate('supplier-scorecard');
    const ceiling = opts.ceiling ?? SUPPLIER_SCORECARD_PO_CEILING;
    const now = Date.now();
    const since = new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
    const until = new Date(now).toISOString();

    // PostgREST caps every response at 1000 rows, so the period is paged. One
    // row past the ceiling is asked for, to know whether the ceiling cut
    // anything. Final rows are re-sorted by totalSpend.
    type ScorecardPoRow = {
      id: string;
      supplier_id: string;
      status: string;
      ordered_at: string | null;
      expected_at: string | null;
      received_at: string | null;
      total: number;
      created_at: string;
      supplier:
        | { name: string }
        | { name: string }[]
        | null;
    };
    // The org's zone decides on which day a delivery was received; read
    // alongside the purchase orders.
    const [read, timeZone] = await Promise.all([
      fetchAllRows<ScorecardPoRow>(
        (from, to) =>
          this.ctx.supabase
            .from('purchase_orders')
            .select(
              `id, supplier_id, status, ordered_at, expected_at, received_at,
         total, created_at,
         supplier:suppliers!supplier_id (name)`,
            )
            .eq('organization_id', this.ctx.organizationId)
            .not('supplier_id', 'is', null)
            .gte('created_at', since)
            .lte('created_at', until)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to),
        { cap: ceiling + 1 },
      ),
      orgTimeZoneFor(this.ctx, 'reports.supplier_scorecard.org_timezone'),
    ]);
    // The cut is judged on the rows as read (the probe row past the ceiling),
    // before repeated ids are dropped, so a repeat can never hide a cut.
    const cutShort = read.length > ceiling;
    const seenPo = new Set<string>();
    const poList = (cutShort ? read.slice(0, ceiling) : read).filter((p) => {
      if (seenPo.has(p.id)) return false;
      seenPo.add(p.id);
      return true;
    });

    let readCut: ReportReadCut | null = null;
    if (cutShort) {
      // The period holds more than the ceiling: count them, to say how many.
      const { count, error } = await this.ctx.supabase
        .from('purchase_orders')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', this.ctx.organizationId)
        .not('supplier_id', 'is', null)
        .gte('created_at', since)
        .lte('created_at', until);
      readCut = {
        counted: poList.length,
        total: error || typeof count !== 'number' ? null : Math.max(count, poList.length + 1),
      };
    }

    const poIds = poList.map((p) => p.id);
    let poItems: Array<{
      purchase_order_id: string;
      quantity_ordered: number;
      quantity_received: number;
    }> = [];
    if (poIds.length > 0) {
      // The `.in(poIds)` aggregate is likewise capped at 1000 rows by
      // PostgREST; page it so fill-rate sums cover every PO line. Batch the
      // poIds (URL length: 100 per request) and page each batch; the batches
      // run a few at a time instead of one after another.
      const ctx = this.ctx;
      const batchItems = await fetchAllRowsByIds<{
        id: string;
        purchase_order_id: string;
        quantity_ordered: number;
        quantity_received: number;
      }>(
        poIds,
        (batch) => (from, to) =>
          ctx.supabase
            .from('purchase_order_items')
            .select('id, purchase_order_id, quantity_ordered, quantity_received')
            .in('purchase_order_id', batch)
            .order('id', { ascending: true })
            .range(from, to),
      );
      poItems = batchItems.map((it) => ({
        purchase_order_id: it.purchase_order_id,
        quantity_ordered: it.quantity_ordered,
        quantity_received: it.quantity_received,
      }));
    }
    const itemsByPo = new Map<
      string,
      { qtyOrdered: number; qtyReceived: number }
    >();
    for (const it of poItems) {
      const cur = itemsByPo.get(it.purchase_order_id) ?? { qtyOrdered: 0, qtyReceived: 0 };
      cur.qtyOrdered += Number(it.quantity_ordered) || 0;
      cur.qtyReceived += Number(it.quantity_received) || 0;
      itemsByPo.set(it.purchase_order_id, cur);
    }

    interface Bucket {
      supplierId: string;
      supplierName: string;
      totalPos: number;
      receivedPos: number;
      openPos: number;
      totalSpend: number;
      openValue: number;
      onTimeMatched: number;
      onTimeHits: number;
      leadDaysSum: number;
      leadDaysCount: number;
      qtyOrdered: number;
      qtyReceived: number;
      lastReceivedAt: string | null;
    }
    const byId = new Map<string, Bucket>();

    const RECEIVABLE = new Set([
      'expected_inbound',
      'ordered',
      'partially_received',
    ]);

    for (const po of poList) {
      const supplierObj = Array.isArray(po.supplier) ? po.supplier[0] : po.supplier;
      const name = supplierObj?.name ?? 'Unknown supplier';
      const b: Bucket =
        byId.get(po.supplier_id) ?? {
          supplierId: po.supplier_id,
          supplierName: name,
          totalPos: 0,
          receivedPos: 0,
          openPos: 0,
          totalSpend: 0,
          openValue: 0,
          onTimeMatched: 0,
          onTimeHits: 0,
          leadDaysSum: 0,
          leadDaysCount: 0,
          qtyOrdered: 0,
          qtyReceived: 0,
          lastReceivedAt: null,
        };
      b.totalPos++;
      const total = Number(po.total) || 0;
      b.totalSpend += total;
      const isOpen = RECEIVABLE.has(po.status);
      if (isOpen) {
        b.openPos++;
        b.openValue += total;
      }
      if (po.status === 'received') b.receivedPos++;

      if (po.received_at && po.expected_at) {
        b.onTimeMatched++;
        // Late only when received on a day after the expected day, in the
        // org's zone: the expected day itself is on time.
        if (!isPastExpectedDay(po.expected_at, po.received_at, timeZone)) {
          b.onTimeHits++;
        }
      }
      const startedAt = po.ordered_at ?? po.created_at;
      if (po.received_at && startedAt && po.status === 'received') {
        const ms = new Date(po.received_at).getTime() - new Date(startedAt).getTime();
        if (ms > 0) {
          b.leadDaysSum += ms / (1000 * 60 * 60 * 24);
          b.leadDaysCount++;
        }
      }
      if (po.received_at) {
        if (!b.lastReceivedAt || po.received_at > b.lastReceivedAt) {
          b.lastReceivedAt = po.received_at;
        }
      }
      const qty = itemsByPo.get(po.id);
      if (qty) {
        b.qtyOrdered += qty.qtyOrdered;
        b.qtyReceived += qty.qtyReceived;
      }
      byId.set(po.supplier_id, b);
    }

    const rows: SupplierScorecardRow[] = [...byId.values()]
      .map((b) => ({
        supplierId: b.supplierId,
        supplierName: b.supplierName,
        totalPos: b.totalPos,
        receivedPos: b.receivedPos,
        openPos: b.openPos,
        totalSpend: b.totalSpend,
        openValue: b.openValue,
        onTimeRate:
          b.onTimeMatched > 0 ? b.onTimeHits / b.onTimeMatched : null,
        avgLeadDays:
          b.leadDaysCount > 0 ? b.leadDaysSum / b.leadDaysCount : null,
        fillRate: b.qtyOrdered > 0 ? b.qtyReceived / b.qtyOrdered : null,
        lastReceivedAt: b.lastReceivedAt,
      }))
      .sort((a, b) => b.totalSpend - a.totalSpend);

    return {
      rangeDays: days,
      rows,
      totalPos: rows.reduce((s, r) => s + r.totalPos, 0),
      totalSpend: rows.reduce((s, r) => s + r.totalSpend, 0),
      totalOpenValue: rows.reduce((s, r) => s + r.openValue, 0),
      readCut,
    };
  }

  /**
   * Cost history for a single item — the chronological unit_cost we have
   * committed to (PO lines) and actually paid (posted receipt lines) over
   * time, grouped per supplier. This is "what we've paid for this item",
   * built only from our OWN data; no scraping, no migration.
   *
   * Two sources are merged:
   *   - purchase_order_items.unit_cost, dated by the parent PO's
   *     ordered_at (fallback created_at) and attributed to the PO's
   *     supplier_id.
   *   - receipt_lines.unit_cost, dated by the parent receipt's received_at
   *     and attributed to the receipt's PO supplier_id.
   *
   * Org-scoping: purchase_order_items rows carry organization_id directly.
   * receipt_lines do NOT, so we org-scope them via their parent receipt
   * (and RLS enforces the same boundary regardless). We only consider
   * receipts in the 'posted' state — drafts/reversals aren't money we paid.
   */
  async itemCostHistory(
    itemId: string,
    opts?: { since?: string; until?: string; ceiling?: number },
  ): Promise<ItemCostHistory> {
    return this.costHistory(itemId, opts, false);
  }

  /** `alwaysZone`: read the zone even with no bound (the report read, which prints days in it). */
  private async costHistory(
    itemId: string,
    opts: { since?: string; until?: string; ceiling?: number } | undefined,
    alwaysZone: boolean,
  ): Promise<ItemCostHistory> {
    // Each source reads up to this many lines (ITEM_COST_HISTORY_LINE_CEILING);
    // one more is asked for, to know whether the ceiling cut anything.
    const ceiling = opts?.ceiling ?? ITEM_COST_HISTORY_LINE_CEILING;
    // N90: a bound is a calendar day in the ORGANIZATION'S zone (the zone the
    // report rows print in), so the zone is read, concurrently with the data,
    // only when a bound was given. orgTimeZoneFor never throws.
    const isoDay = /^\d{4}-\d{2}-\d{2}/;
    const sinceDay = opts?.since && isoDay.test(opts.since) ? opts.since.slice(0, 10) : null;
    const untilDay = opts?.until && isoDay.test(opts.until) ? opts.until.slice(0, 10) : null;
    const zonePromise =
      alwaysZone || sinceDay || untilDay
        ? orgTimeZoneFor(this.ctx, 'reports.item_cost_history.org_timezone')
        : null;
    // ── 1. PO lines: unit_cost committed at order time ──────────────────
    // purchase_order_items.organization_id is the authoritative org scope;
    // we embed the parent PO purely for its date + supplier attribution.
    // PostgREST caps responses at 1000 rows; page the full set (order/date
    // is applied in JS afterward, so fetch order is irrelevant — page by id).
    type PoLine = {
      id: string;
      unit_cost: number;
      purchase_order_id: string;
      po:
        | {
            id: string;
            supplier_id: string | null;
            ordered_at: string | null;
            created_at: string;
            supplier: { name: string } | { name: string }[] | null;
          }
        | {
            id: string;
            supplier_id: string | null;
            ordered_at: string | null;
            created_at: string;
            supplier: { name: string } | { name: string }[] | null;
          }[]
        | null;
    };
    // Started now, awaited with the receipt lines below: the two reads need
    // nothing from each other, and awaiting this one first put a whole
    // Supabase round trip (and another chance at a gateway stall) in front of
    // the second on every item page open (the cost trend card is on Overview).
    const poRowsRead = fetchAllRows<PoLine>(
      (from, to) => {
        // Date-window filtering happens in JS (see `observe` below): filtering
        // on the embedded `po.ordered_at` here would NOT restrict the top-level
        // purchase_order_items rows (PostgREST embed-filter semantics), and the
        // per-item row count is tiny, so we fetch all and window in memory.
        const q = this.ctx.supabase
          .from('purchase_order_items')
          .select(
            `id, unit_cost, purchase_order_id,
         po:purchase_orders!purchase_order_id (
           id, supplier_id, ordered_at, created_at,
           supplier:suppliers!supplier_id (name)
         )`,
          )
          .eq('organization_id', this.ctx.organizationId)
          .eq('item_id', itemId);
        return q.order('id', { ascending: true }).range(from, to);
      },
      { cap: ceiling + 1 },
    );

    // ── 2. Receipt lines: unit_cost actually paid at receive time ───────
    // receipt_lines carry no organization_id, so scope through the parent
    // receipt's organization_id (RLS enforces this too). The supplier is
    // resolved off the receipt's PO.
    // PostgREST caps responses at 1000 rows; page the full set (no ordering
    // requirement — points are sorted by date in JS afterward — so page by id).
    type ReceiptLine = {
      id: string;
      unit_cost: number;
      item_id: string;
      receipt:
        | {
            id: string;
            organization_id: string;
            status: string;
            received_at: string;
            po:
              | { supplier_id: string | null; supplier: { name: string } | { name: string }[] | null }
              | { supplier_id: string | null; supplier: { name: string } | { name: string }[] | null }[]
              | null;
          }
        | {
            id: string;
            organization_id: string;
            status: string;
            received_at: string;
            po:
              | { supplier_id: string | null; supplier: { name: string } | { name: string }[] | null }
              | { supplier_id: string | null; supplier: { name: string } | { name: string }[] | null }[]
              | null;
          }[]
        | null;
    };
    const rcRowsRead = fetchAllRows<ReceiptLine>(
      (from, to) => {
        // Date window applied in JS (see `observe`); same embed-filter caveat
        // as the PO query above.
        const q = this.ctx.supabase
          .from('receipt_lines')
          .select(
            `id, unit_cost, item_id,
         receipt:receipts!receipt_id (
           id, organization_id, status, received_at,
           po:purchase_orders!purchase_order_id (
             supplier_id,
             supplier:suppliers!supplier_id (name)
           )
         )`,
          )
          .eq('item_id', itemId)
          .eq('receipt.organization_id', this.ctx.organizationId)
          .eq('receipt.status', 'posted');
        return q.order('id', { ascending: true }).range(from, to);
      },
      { cap: ceiling + 1 },
    );
    // Either failing fails the history, as before: allSettled is not used, so a
    // rejected read is never read as "no history".
    const [poRead, rcRead] = await Promise.all([poRowsRead, rcRowsRead]);

    // A source whose read reached the ceiling is counted up to it and says so:
    // how many lines it counted and how many the item has (null when that
    // count could not be read). The count uses the filters of its own read.
    const poCutShort = poRead.length > ceiling;
    const rcCutShort = rcRead.length > ceiling;
    const poRows = poCutShort ? poRead.slice(0, ceiling) : poRead;
    const rcRows = rcCutShort ? rcRead.slice(0, ceiling) : rcRead;
    const cutOf = (
      counted: number,
      answer: PromiseLike<{ count: number | null; error: unknown }>,
    ): Promise<ReportReadCut> =>
      Promise.resolve(answer).then(({ count, error }) => ({
        counted,
        total: error || typeof count !== 'number' ? null : Math.max(count, counted + 1),
      }));
    const [orderLinesCut, receiptLinesCut] = await Promise.all([
      poCutShort
        ? cutOf(
            poRows.length,
            this.ctx.supabase
              .from('purchase_order_items')
              .select('id', { count: 'exact', head: true })
              .eq('organization_id', this.ctx.organizationId)
              .eq('item_id', itemId),
          )
        : null,
      rcCutShort
        ? cutOf(
            rcRows.length,
            this.ctx.supabase
              .from('receipt_lines')
              .select('id, receipt:receipts!receipt_id (id)', { count: 'exact', head: true })
              .eq('item_id', itemId)
              .eq('receipt.organization_id', this.ctx.organizationId)
              .eq('receipt.status', 'posted'),
          )
        : null,
    ]);
    const readCut: CostHistoryReadCut | null =
      orderLinesCut || receiptLinesCut
        ? { orderLines: orderLinesCut, receiptLines: receiptLinesCut }
        : null;

    const NO_SUPPLIER = '__none';
    // Per-supplier accumulator: keep the display name + the raw points.
    const bySupplier = new Map<
      string,
      { supplierId: string; supplierName: string; points: CostHistoryPoint[] }
    >();
    const ensure = (id: string | null, name: string | null) => {
      const key = id ?? NO_SUPPLIER;
      let entry = bySupplier.get(key);
      if (!entry) {
        entry = {
          supplierId: key,
          supplierName: name?.trim() || 'No supplier',
          points: [],
        };
        bySupplier.set(key, entry);
      } else if ((!entry.supplierName || entry.supplierName === 'No supplier') && name?.trim()) {
        // Backfill a name if a later row carried one the first didn't.
        entry.supplierName = name.trim();
      }
      return entry;
    };

    // Inclusive calendar-day window (since/until are YYYY-MM-DD days in the
    // organization's zone, N90). Applied in JS so it works uniformly for both
    // sources (PO ordered_at / receipt received_at) and so the running stats
    // below reflect the window. Only well-formed bounds are honored (above);
    // garbage degrades to "no filter" rather than an empty report.
    const zone = zonePromise ? await zonePromise : null;
    const dayOf = (iso: string): string => orgDayOf(iso, zone);
    let sum = 0;
    let count = 0;
    let lastDate: string | null = null;
    let lastUnitCost: number | null = null;
    const observe = (point: CostHistoryPoint, supplierId: string | null, supplierName: string | null) => {
      if (!Number.isFinite(point.unitCost)) return;
      const day = dayOf(point.date ?? '');
      if (sinceDay && day < sinceDay) return;
      if (untilDay && day > untilDay) return;
      ensure(supplierId, supplierName).points.push(point);
      sum += point.unitCost;
      count += 1;
      if (!lastDate || point.date > lastDate) {
        lastDate = point.date;
        lastUnitCost = point.unitCost;
      }
    };

    for (const r of poRows) {
      const po = Array.isArray(r.po) ? r.po[0] : r.po;
      if (!po) continue; // orphaned line (shouldn't happen with the NOT NULL FK)
      const supplier = Array.isArray(po.supplier) ? po.supplier[0] : po.supplier;
      const date = po.ordered_at ?? po.created_at;
      observe(
        { date, unitCost: Number(r.unit_cost) || 0, source: 'purchase_order' },
        po.supplier_id ?? null,
        supplier?.name ?? null,
      );
    }

    for (const r of rcRows) {
      const receipt = Array.isArray(r.receipt) ? r.receipt[0] : r.receipt;
      // Defensive: the .eq('receipt.organization_id', …) filter only
      // restricts the embedded join, so a row whose receipt was filtered
      // out comes back with receipt === null. Skip those.
      if (!receipt) continue;
      const po = Array.isArray(receipt.po) ? receipt.po[0] : receipt.po;
      const supplier = po ? (Array.isArray(po.supplier) ? po.supplier[0] : po.supplier) : null;
      observe(
        { date: receipt.received_at, unitCost: Number(r.unit_cost) || 0, source: 'receipt' },
        po?.supplier_id ?? null,
        supplier?.name ?? null,
      );
    }

    // Sort each supplier's points chronologically, then order suppliers by
    // their most-recent observation so the legend leads with the supplier
    // we bought from last.
    const series: SupplierCostSeries[] = [...bySupplier.values()]
      .map((s) => ({
        supplierId: s.supplierId,
        supplierName: s.supplierName,
        points: s.points.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
      }))
      .filter((s) => s.points.length > 0)
      .sort((a, b) => {
        const al = a.points[a.points.length - 1]!.date;
        const bl = b.points[b.points.length - 1]!.date;
        return al < bl ? 1 : al > bl ? -1 : 0;
      });

    return {
      itemId,
      series,
      lastUnitCost,
      avgUnitCost: count > 0 ? sum / count : null,
      pointCount: count,
      readCut,
      ...(zone ? { timeZone: resolveOrgTimezone(zone) } : {}),
    };
  }

  /**
   * Item cost history as a REPORT: the report page and its CSV, PDF and XLSX.
   * The report gate, then the item itself, read with the caller's client.
   * Receipt lines follow the member's warehouses and PO lines follow their
   * purchase order, but neither follows the item's category scope, so
   * without this read an export by id answered for an item outside the
   * caller's warehouses or categories (its suppliers and unit costs). A
   * malformed id is a validation error; an item the caller cannot read,
   * another org's item and a missing id are the same not_found.
   * (itemCostHistory itself stays ungated: the item page's cost card reads it
   * after that page has already read the item.)
   */
  async itemCostHistoryReport(
    itemId: string,
    opts?: { since?: string; until?: string; ceiling?: number },
  ): Promise<ItemCostHistory> {
    this.gate('item-cost-history');
    if (!isUuid(itemId)) throw new ServiceError('validation_error', 'Choose an item.');
    const { data, error } = await this.ctx.supabase
      .from('inventory_items')
      .select('id')
      .eq('id', itemId)
      .eq('organization_id', this.ctx.organizationId)
      .maybeSingle();
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'Item not found.');
    return this.costHistory(itemId, opts, true);
  }

  /** Every row of the out-movement aggregate (one per item), all pages. */
  private itemOutMovements(
    since: string,
  ): Promise<Array<{ item_id: string; units_out: number; last_out_at: string | null }>> {
    return allAggregateRows('report_item_out_movements', (from, to) =>
      this.ctx.supabase
        .rpc('report_item_out_movements', {
          p_organization_id: this.ctx.organizationId,
          p_since: since,
        })
        .order('item_id', { ascending: true })
        .range(from, to),
    );
  }

  /**
   * ABC velocity classification — ranks items by total dollars-out
   * (sales + transfers + adjustments-down) over the last `days` days
   * and partitions them into A/B/C buckets:
   *   A = top 80% of total value moved (typically ~20% of items)
   *   B = next 15%
   *   C = bottom 5%
   * Items with no out-movement in the window are tagged 'D' (dead).
   *
   * Used to focus stocking effort on what's actually selling and to
   * surface inventory you're carrying for nothing.
   */
  async velocityClass(days = 90): Promise<VelocityClassReport> {
    this.gate('velocity-class');
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    type ItemRow = {
      id: string;
      sku: string;
      name: string;
      quantity_on_hand: number;
      unit_cost: number;
      warehouse: { name: string } | { name: string }[] | null;
      category: { name: string } | { name: string }[] | null;
    };

    // Out-movement aggregate (units-out + last-out per item) computed DB-side
    // (0225) so it can NEVER truncate. (Was: a 100k-capped raw movement fetch
    // summed in JS — past the cap unitsOut and thus valueOut / totalValueOut
    // and the ABC classification were silently wrong.) The item list still
    // streams (it IS the display) but now with NO cap. `since` is the exact
    // instant the JS computed. The CALLER'S client (0380): only movements the
    // caller can read.
    const [outRows, itemRows] = await Promise.all([
      this.itemOutMovements(since),
      fetchAllRows<ItemRow>(
        (from, to) =>
          this.ctx.supabase
            .from('inventory_items')
            .select(
              `id, sku, name, quantity_on_hand, unit_cost,
           warehouse:warehouses!warehouse_id (name),
           category:categories!category_id (name)`,
            )
            .eq('organization_id', this.ctx.organizationId)
            .is('deleted_at', null)
            .eq('status', 'active')
            .eq('is_rental', false)
            .or('is_bundle.is.null,is_bundle.eq.false')
            .order('id', { ascending: true })
            .range(from, to),
        // NO cap — stream every item for the classification + display.
        {},
      ),
    ]);

    // Per-item units-out and last-out from the aggregate.
    const unitsOutById = new Map<string, number>();
    const lastOutById = new Map<string, string>();
    for (const m of outRows) {
      unitsOutById.set(m.item_id, Number(m.units_out) || 0);
      if (m.last_out_at) lastOutById.set(m.item_id, m.last_out_at);
    }

    const rawRows = itemRows.map((r) => {
      const wh = Array.isArray(r.warehouse) ? r.warehouse[0] : r.warehouse;
      const cat = Array.isArray(r.category) ? r.category[0] : r.category;
      const unitsOut = unitsOutById.get(r.id) ?? 0;
      const cost = Number(r.unit_cost) || 0;
      return {
        itemId: r.id,
        sku: r.sku,
        name: r.name,
        warehouseName: wh?.name ?? null,
        categoryName: cat?.name ?? null,
        quantityOnHand: Number(r.quantity_on_hand) || 0,
        unitCost: cost,
        unitsOut,
        valueOut: unitsOut * cost,
        lastOutAt: lastOutById.get(r.id) ?? null,
      };
    });

    // Sort by valueOut descending so A items come first.
    rawRows.sort((a, b) => b.valueOut - a.valueOut);

    const totalValue = rawRows.reduce((s, r) => s + r.valueOut, 0);
    let runningValue = 0;

    const rows: VelocityClassRow[] = rawRows.map((r) => {
      let velocityClass: 'A' | 'B' | 'C' | 'D';
      if (r.valueOut === 0) {
        velocityClass = 'D';
      } else {
        runningValue += r.valueOut;
        const pct = totalValue > 0 ? runningValue / totalValue : 0;
        if (pct <= 0.8) velocityClass = 'A';
        else if (pct <= 0.95) velocityClass = 'B';
        else velocityClass = 'C';
      }
      return { ...r, velocityClass };
    });

    const summary = {
      A: rows.filter((r) => r.velocityClass === 'A').length,
      B: rows.filter((r) => r.velocityClass === 'B').length,
      C: rows.filter((r) => r.velocityClass === 'C').length,
      D: rows.filter((r) => r.velocityClass === 'D').length,
    };

    return {
      rangeDays: days,
      rows,
      summary,
      totalValueOut: totalValue,
    };
  }

  /**
   * Dead-stock report — items that haven't moved out in `days` days,
   * ranked by carrying cost (qty × unit_cost). The biggest dollar
   * targets to clear, donate, or write down. Mirrors what NetSuite +
   * Cin7 expose as "stale inventory" / "dead stock."
   */
  async deadStock(days = 90): Promise<DeadStockReport> {
    this.gate('dead-stock');
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    type ItemRow = {
      id: string;
      sku: string;
      name: string;
      quantity_on_hand: number;
      unit_cost: number;
      created_at: string;
      warehouse: { name: string } | { name: string }[] | null;
      category: { name: string } | { name: string }[] | null;
    };

    // Items that had ANY out-movement in the window — these are NOT dead.
    // Computed DB-side (0225, shared with velocityClass) so the dedup set can
    // NEVER truncate. (Was: a per-item-batch fetch under a 100k cap, which
    // silently missed out-movements and wrongly flagged active items as
    // dead.) With the CALLER'S client (0380) the set holds the movements the
    // caller can read, which include every movement of every item in
    // `itemList` (a readable item's movements are readable), so the
    // intersection below is unchanged. `since` is the exact instant the JS
    // computed. It does not depend on the item list, so it runs alongside
    // the item stream (as in velocityClass), not after it.
    const outRead = this.itemOutMovements(since);

    // Every item with on-hand > 0 in the org. Stream the FULL set (no cap) —
    // this IS the display, and an org with >1000 (or >50k) stocked items must
    // not silently see only a prefix.
    const itemListRead = fetchAllRows<ItemRow>(
      (from, to) =>
        this.ctx.supabase
          .from('inventory_items')
          .select(
            `id, sku, name, quantity_on_hand, unit_cost, created_at,
         warehouse:warehouses!warehouse_id (name),
         category:categories!category_id (name)`,
          )
          .eq('organization_id', this.ctx.organizationId)
          .is('deleted_at', null)
          .eq('status', 'active')
          .eq('is_rental', false)
          .gt('quantity_on_hand', 0)
          .or('is_bundle.is.null,is_bundle.eq.false')
          .order('id', { ascending: true })
          .range(from, to),
      // NO cap — stream every stocked item.
      {},
    );

    const [itemList, outRows] = await Promise.all([itemListRead, outRead]);
    const recentOut = new Set<string>();
    for (const m of outRows) {
      recentOut.add(m.item_id);
    }

    const now = Date.now();
    const sinceMs = new Date(since).getTime();

    const rows: DeadStockRow[] = itemList
      .filter((r) => !recentOut.has(r.id))
      .map((r) => {
        const wh = Array.isArray(r.warehouse) ? r.warehouse[0] : r.warehouse;
        const cat = Array.isArray(r.category) ? r.category[0] : r.category;
        const qty = Number(r.quantity_on_hand) || 0;
        const cost = Number(r.unit_cost) || 0;
        const createdMs = new Date(r.created_at).getTime();
        const ageDays = Math.floor((now - createdMs) / (24 * 60 * 60 * 1000));
        // Days since last out — but we only know if it's older than the
        // window. Capped to "≥ days" to be honest about what we measured.
        const stagnantDays = Math.max(
          days,
          Math.floor((now - sinceMs) / (24 * 60 * 60 * 1000)),
        );
        return {
          itemId: r.id,
          sku: r.sku,
          name: r.name,
          warehouseName: wh?.name ?? null,
          categoryName: cat?.name ?? null,
          quantityOnHand: qty,
          unitCost: cost,
          carryingValue: qty * cost,
          ageDays,
          stagnantDays,
        };
      })
      .sort((a, b) => b.carryingValue - a.carryingValue);

    return {
      rangeDays: days,
      rows,
      totalCarryingValue: rows.reduce((s, r) => s + r.carryingValue, 0),
      itemCount: rows.length,
    };
  }

  /**
   * Bundle activity report — distributions over a date range, grouped
   * by bundle. Highlights what kits are actually moving and at what
   * cost (from the component side of the ledger).
   */
  async bundleActivity(days = 90): Promise<BundleActivityReport> {
    this.gate('bundle-activity');
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

    // Both halves of the report — the per-bundle distribution rollup (runs,
    // kits out, last run, top warehouse) and the component-cost rollup — are
    // computed DB-side (0225) so the totals (totalRuns / totalKits /
    // totalValueOut) can NEVER truncate. (Was: paged distributions under a
    // 10k cap and component-draw movements under a 50k cap, summed in JS —
    // past those caps every total silently understated.) The report body is a
    // per-bundle rollup (bounded by bundle count), so nothing streams.
    // `since` is the exact instant the JS computed. The CALLER'S client
    // (0380): component value counts only items the caller can read, and a
    // top warehouse the caller cannot read comes back without a name.
    const orgId = this.ctx.organizationId;
    type ActivityRow = {
      bundle_id: string;
      bundle_name: string | null;
      bundle_sku: string | null;
      runs: number;
      kits_out: number;
      last_run_at: string | null;
      top_warehouse_name: string | null;
    };
    const [actRows, valRows] = await Promise.all([
      allAggregateRows<ActivityRow>('report_bundle_activity', (from, to) =>
        this.ctx.supabase
          .rpc('report_bundle_activity', { p_organization_id: orgId, p_since: since })
          .order('bundle_id', { ascending: true })
          .range(from, to),
      ),
      allAggregateRows<{ bundle_id: string | null; component_value_out: number }>(
        'report_bundle_component_value',
        (from, to) =>
          this.ctx.supabase
            .rpc('report_bundle_component_value', { p_organization_id: orgId, p_since: since })
            .order('bundle_id', { ascending: true })
            .range(from, to),
      ),
    ]);

    // Component cost keyed by bundle id (RPC groups movements by reference_id,
    // which is the bundle id for bundle_distribution draws).
    const valueByBundle = new Map<string, number>();
    for (const r of valRows) {
      if (r.bundle_id) valueByBundle.set(r.bundle_id, Number(r.component_value_out) || 0);
    }

    const rows: BundleActivityRow[] = actRows
      .map(
        (b): BundleActivityRow => ({
          bundleId: b.bundle_id,
          bundleName: b.bundle_name ?? 'Unknown bundle',
          bundleSku: b.bundle_sku ?? null,
          runs: Number(b.runs) || 0,
          kitsOut: Number(b.kits_out) || 0,
          componentValueOut: valueByBundle.get(b.bundle_id) ?? 0,
          topWarehouseName: b.top_warehouse_name ?? null,
          lastRunAt: b.last_run_at ?? null,
        }),
      )
      // Grouped with no ORDER BY in the function: ties on kits out break by
      // bundle name, then SKU, then id, not by the plan's row order.
      .sort(compareBundleActivity);

    return {
      rangeDays: days,
      rows,
      totalRuns: rows.reduce((s, r) => s + r.runs, 0),
      totalKits: rows.reduce((s, r) => s + r.kitsOut, 0),
      totalValueOut: rows.reduce((s, r) => s + r.componentValueOut, 0),
    };
  }

  /**
   * Bundle shortages report — every component that ran short during a
   * bundle distribution in the window, grouped by item. Surfaces the
   * "we keep running out of X during distributions" pattern.
   *
   * Every event of the period is read, page by page, newest first with the id
   * breaking ties (a total order), up to `ceiling` events (BUNDLE_SHORTAGE_EVENT_CEILING). When more
   * exist the report counts the most recent `ceiling` and says so in
   * `readCut`: how many it counted and how many the period holds (null when
   * that count could not be read). A page that fails fails the report. The
   * period ends at a time fixed before the first page (also on the count), so
   * events written during the read cannot shift later pages; an id already
   * read is dropped as a second guard.
   */
  async bundleShortages(
    days = 90,
    opts: { ceiling?: number } = {},
  ): Promise<BundleShortagesReport> {
    this.gate('bundle-shortages');
    const ceiling = opts.ceiling ?? BUNDLE_SHORTAGE_EVENT_CEILING;
    const now = Date.now();
    const since = new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
    // The period's upper edge, fixed before the first page and put on every page
    // and on the exact count: an event written while the report is read falls
    // outside the set, so the offsets of later pages cannot shift under it.
    const until = new Date(now).toISOString();

    type MoveRow = {
      id: string;
      item_id: string;
      notes: string | null;
      created_at: string;
      item: { id: string; name: string; sku: string } | { id: string; name: string; sku: string }[] | null;
    };

    // PostgREST caps responses at 1000 rows, so the window is paged. One row
    // past the ceiling is asked for, to know whether the ceiling cut anything.
    const read = await fetchAllRows<MoveRow>(
      (from, to) =>
        this.ctx.supabase
          .from('stock_movements')
          .select(
            `id, item_id, notes, created_at,
         item:inventory_items!item_id (id, name, sku)`,
          )
          .eq('organization_id', this.ctx.organizationId)
          .eq('movement_type', 'bundle_shortage')
          .gte('created_at', since)
          .lte('created_at', until)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { cap: ceiling + 1 },
    );
    // The cut is judged on the rows as read (the probe row past the ceiling),
    // before repeated ids are dropped, so a repeat can never hide a cut. The
    // fixed upper edge keeps repeats from happening; dropping an id already
    // seen is the second guard (fetchAllRows keeps every row it is given).
    const cutShort = read.length > ceiling;
    const seen = new Set<string>();
    const moves = (cutShort ? read.slice(0, ceiling) : read).filter((m) => {
      if (seen.has(m.id)) return false;
      seen.add(m.id);
      return true;
    });

    let readCut: ReportReadCut | null = null;
    if (cutShort) {
      // The period holds more than the ceiling: count them, to say how many.
      const { count, error } = await this.ctx.supabase
        .from('stock_movements')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', this.ctx.organizationId)
        .eq('movement_type', 'bundle_shortage')
        .gte('created_at', since)
        .lte('created_at', until);
      readCut = {
        counted: moves.length,
        total: error || typeof count !== 'number' ? null : Math.max(count, moves.length + 1),
      };
    }

    const byItem = new Map<
      string,
      {
        itemId: string;
        itemName: string;
        itemSku: string;
        events: number;
        unitsShort: number;
        lastShortAt: string | null;
      }
    >();

    for (const m of moves) {
      const itemField = Array.isArray(m.item) ? m.item[0] : m.item;
      // Notes encode "short N units during bundle distribution" — grab
      // the leading number for the unitsShort count. Defensive: defaults
      // to 0 if notes were trimmed/absent.
      const num = m.notes ? Number(m.notes.match(/short\s+([\d.]+)/i)?.[1] ?? 0) : 0;
      const acc = byItem.get(m.item_id) ?? {
        itemId: m.item_id,
        itemName: itemField?.name ?? 'Unknown item',
        itemSku: itemField?.sku ?? '',
        events: 0,
        unitsShort: 0,
        lastShortAt: null as string | null,
      };
      acc.events += 1;
      acc.unitsShort += num;
      if (!acc.lastShortAt || m.created_at > acc.lastShortAt) {
        acc.lastShortAt = m.created_at;
      }
      byItem.set(m.item_id, acc);
    }

    const rows: BundleShortageRow[] = Array.from(byItem.values()).sort(
      (a, b) => b.unitsShort - a.unitsShort,
    );

    return {
      rangeDays: days,
      rows,
      totalEvents: rows.reduce((s, r) => s + r.events, 0),
      totalUnitsShort: rows.reduce((s, r) => s + r.unitsShort, 0),
      readCut,
    };
  }
}

export interface BundleActivityRow {
  bundleId: string;
  bundleName: string;
  bundleSku: string | null;
  runs: number;
  kitsOut: number;
  componentValueOut: number;
  topWarehouseName: string | null;
  lastRunAt: string | null;
}

export interface BundleActivityReport {
  rangeDays: number;
  rows: BundleActivityRow[];
  totalRuns: number;
  totalKits: number;
  totalValueOut: number;
}

export interface BundleShortageRow {
  itemId: string;
  itemName: string;
  itemSku: string;
  events: number;
  unitsShort: number;
  lastShortAt: string | null;
}

export interface BundleShortagesReport {
  rangeDays: number;
  rows: BundleShortageRow[];
  totalEvents: number;
  totalUnitsShort: number;
  /** Null when every event of the period was counted; else how many of how many. */
  readCut: ReportReadCut | null;
}

/**
 * The most shortage events the report counts for one period (the lab's seeded
 * mix had shortage events at 2.5 percent of movements, so about two million
 * movements in the period). Past it the page and every download say how many
 * of how many were counted (readCut).
 */
export const BUNDLE_SHORTAGE_EVENT_CEILING = 50_000;

/**
 * The most purchase orders the supplier scorecard counts for one period (the
 * value its read has always had; it was never shown). Past it the page
 * and every download say how many of how many were counted (readCut).
 */
export const SUPPLIER_SCORECARD_PO_CEILING = 50_000;

/**
 * The most lines the item cost history counts from EACH of its two sources (an
 * item's purchase order lines, and its receipt lines). Past it the page and
 * every download say how many of how many were counted (readCut).
 */
export const ITEM_COST_HISTORY_LINE_CEILING = 10_000;
