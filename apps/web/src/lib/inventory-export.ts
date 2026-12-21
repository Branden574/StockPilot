import 'server-only';

import type { ServiceContext } from '@/server/services/context';
import { CategoriesService } from '@/server/services/categories';
import { ChartersService } from '@/server/services/charters';
import { LocationsService } from '@/server/services/locations';
import { SuppliersService } from '@/server/services/suppliers';
import { WarehousesService } from '@/server/services/warehouses';
import {
  InventoryService,
  type InventoryExportItemRow,
  type ItemListFilters,
  type ItemListSort,
} from '@/server/services/inventory';
import { formatCharterCell } from '@/lib/charter-display';
import { readBookStorage } from '@/lib/book-storage';

import type { CsvPage } from './exports/csv-stream';
import {
  EXPORT_FILE_ROW_LIMIT,
  EXPORT_PAGE_SIZE,
  EXPORT_SORTED_ROW_LIMIT,
} from './exports/export-limits';
import { orderByPlan } from './exports/order-plan';
import type { ExportCell, InventoryExportSourceRow } from './exports/source-row';

export const INVENTORY_EXPORT_HEADERS = [
  'name',
  'sku',
  'barcode',
  'item_type',
  'status',
  'quantity_on_hand',
  'reorder_point',
  'reorder_quantity',
  'unit_cost',
  'retail_price',
  'category',
  'primary_location',
  'supplier',
  'warehouse',
  'charter',
  'tracking_type',
  'author',
  'isbn',
  'grade',
  'rack_number',
  'rack_row',
  'crate_color',
  'crate_number',
  'created_at',
  'updated_at',
] as const;

export interface InventoryExportFilters {
  q?: string;
  status?: 'active' | 'archived' | 'discontinued' | 'all';
  stock?: 'low' | 'out' | null;
  sort?: ItemListSort;
  categoryIds?: string[];
  locationIds?: string[];
  charterIds?: string[];
  warehouseId?: string | null;
  /** True when the page's "Expected" chip view (?expected=1, mig 0277) is
   *  active — the filtered export then returns ONLY items awaiting their
   *  first receipt, matching what the user sees. Default (absent/false)
   *  excludes them, exactly like the default list views. */
  expected?: boolean;
}

export interface BuildExportArgs {
  scope: 'selected' | 'filtered' | 'all';
  itemType: 'product' | 'book' | 'asset' | 'consumable' | 'all';
  ids?: string[]; // required when scope === 'selected'
  filters?: InventoryExportFilters; // used when scope === 'filtered'
}

/** A single export cell — exactly what toCsv()/exceljs/react-pdf accept.
 *  Defined in ./exports/source-row (which the browser can import too) and
 *  re-exported here because inventory-export-xlsx.ts has always imported it
 *  from this module. */
export type { ExportCell } from './exports/source-row';

export interface InventoryExportResult {
  headers: string[];
  rows: Array<Record<string, ExportCell>>; // keyed by header
  total: number;
  truncated: boolean;
  slug: 'books' | 'inventory';
}

export interface InventoryExportSourceResult {
  rows: InventoryExportSourceRow[];
  total: number;
  truncated: boolean;
  slug: 'books' | 'inventory';
}

/**
 * The list's own filters for an export of this scope, without any paging. One
 * place, so the Excel/PDF read, the streamed CSV read and the sample cannot
 * drift apart.
 */
function exportListFilters(args: BuildExportArgs): ItemListFilters {
  return {
    itemType: args.itemType,
    ...(args.scope === 'filtered'
      ? {
          q: args.filters?.q,
          // The Expected view spans lifecycles (the pages pass
          // status:'all' to list() when ?expected=1), so its export
          // does too — otherwise an archived flagged row shows in the
          // view but vanishes from its export.
          status: args.filters?.expected
            ? ('all' as const)
            : (args.filters?.status ?? 'active'),
          lowStock: args.filters?.stock === 'low',
          outOfStock: args.filters?.stock === 'out',
          expected: args.filters?.expected === true,
          sort: args.filters?.sort ?? 'updated_desc',
          categoryIds: args.filters?.categoryIds ?? [],
          locationIds: args.filters?.locationIds ?? [],
          charterIds: args.filters?.charterIds ?? [],
          warehouseId: args.filters?.warehouseId ?? null,
        }
      : args.scope === 'selected'
        ? { status: 'all' as const, sort: args.filters?.sort ?? 'updated_desc' }
        : { status: 'active' as const }),
  };
}

type ExportListItem = Omit<InventoryExportItemRow, 'is_rental' | 'created_by' | 'updated_by'>;

/**
 * The id-to-name lookups, FAIL-CLOSED: a lookup that throws (disabled module,
 * read error) must NOT 500 the whole export — we just leave that column
 * blank. Read once per export, whatever the number of pages.
 */
async function readLookups(ctx: ServiceContext) {
  const safe = async <T>(p: Promise<T[]>): Promise<T[]> => {
    try {
      return await p;
    } catch {
      return [];
    }
  };
  const [categories, locations, suppliers, warehouses, charters] = await Promise.all([
    safe(new CategoriesService(ctx).list()),
    safe(new LocationsService(ctx).list()),
    safe(new SuppliersService(ctx).list()),
    safe(new WarehousesService(ctx).list()),
    safe(new ChartersService(ctx).list()),
  ]);
  return {
    catMap: new Map(categories.map((c) => [c.id, c.name])),
    locMap: new Map(locations.map((l) => [l.id, l.name])),
    supMap: new Map(suppliers.map((s) => [s.id, s.name])),
    whMap: new Map(warehouses.map((w) => [w.id, w.name])),
    chMap: new Map(charters.map((c) => [c.id, c.name])),
  };
}

type Lookups = Awaited<ReturnType<typeof readLookups>>;

function toSourceRow(i: ExportListItem, maps: Lookups): InventoryExportSourceRow {
  const { catMap, locMap, supMap, whMap, chMap } = maps;
  const cf = (i.custom_fields ?? {}) as Record<string, unknown>;
  const str = (k: string) => {
    const v = cf[k];
    return v == null ? '' : String(v);
  };
  // The same reader the books list page uses, so "38-A" and "Blue 12" mean
  // exactly what they mean on screen. Never re-derives or rewrites storage.
  const storage = readBookStorage(cf);
  return {
    id: i.id,
    itemType: i.item_type,
    name: i.name,
    sku: i.sku,
    barcode: i.barcode ?? '',
    status: i.status,
    quantityOnHand: i.quantity_on_hand,
    reorderPoint: i.reorder_point,
    // Both columns are `numeric not null default 0` — never SQL NULL — so
    // read straight through like reorder_point. 0 is a real configured
    // value here, not "unset"; it must print, not blank out.
    reorderQuantity: i.reorder_quantity,
    unitCost: i.unit_cost ?? null,
    retailPrice: i.retail_price ?? null,
    category: i.category_id ? (catMap.get(i.category_id) ?? '') : '',
    primaryLocation: i.primary_location_id ? (locMap.get(i.primary_location_id) ?? '') : '',
    supplier: i.supplier_id ? (supMap.get(i.supplier_id) ?? '') : '',
    warehouse: i.warehouse_id ? (whMap.get(i.warehouse_id) ?? '') : '',
    charter: formatCharterCell(i.charter_id, chMap),
    trackingType: i.tracking_type,
    author: str('author'),
    // For books, ISBN is the barcode — the form labels the same column
    // "ISBN" for books and "Barcode" otherwise, and bulk imports store the
    // ISBN at inventory_items.barcode. The custom_fields keys are legacy
    // fallbacks from older imports.
    isbn:
      i.item_type === 'book'
        ? (i.barcode ?? '') || str('isbn') || str('isbn13') || str('isbn10')
        : '',
    // TRIMMED, for the new builder pipeline (field-registry.ts → CSV/XLSX/
    // PDF field exports + the dialog's live preview). readBookStorage's
    // strOrNull trims and collapses whitespace-only to null on purpose —
    // rackLabel/crateLabel composition below depends on it. The legacy flat
    // CSV does NOT read these; see legacyRawBookFields below.
    grade: storage.grade ?? '',
    rackNumber: storage.rackNumber ?? '',
    rackRow: storage.rackRow ?? '',
    crateColor: storage.crateColor ?? '',
    crateNumber: storage.crateNumber ?? '',
    rackLabel: storage.rackLabel ?? '',
    crateLabel: storage.crateLabel ?? '',
    createdAt: i.created_at,
    updatedAt: i.updated_at,
    image: null,
    // UNTRIMMED, LEGACY-ONLY (Global Constraint 2 / R1). Read with the same
    // local str() the pre-Task-6 flat builder used, not readBookStorage —
    // /api/inventory/export.csv is contractually byte-identical forever, so
    // a stored ' College ' must still export ' College ', not 'College'.
    // Only buildInventoryExportRows's projection below may read this; see
    // this property's doc in source-row.ts.
    legacyRawBookFields: {
      grade: str('book_grade'),
      rackNumber: str('book_rack_number'),
      rackRow: str('book_rack_row'),
      crateColor: str('book_crate_color'),
      crateNumber: str('book_crate_number'),
    },
  };
}

/**
 * Build RAW export rows for the formats that are built whole (Excel, PDF) and
 * for the dialog's sample: at most EXPORT_FILE_ROW_LIMIT rows, with `total`
 * the true size of the view (`truncated` says the rows are fewer than it).
 * A CSV does not come through here: it is read page by page
 * (openInventoryExportCsvRead).
 *
 * Images are NOT resolved here. A plain CSV must issue zero image queries
 * (Brief section 18), so the caller opts in by calling the export image
 * resolver and attaching the result.
 */
export async function buildInventoryExportSourceRows(
  ctx: ServiceContext,
  args: BuildExportArgs,
): Promise<InventoryExportSourceResult> {
  const inv = new InventoryService(ctx);
  // A selection can be up to 10,000 ids (the export routes' schema), far past
  // what one `.in()` can carry in a URL: list() refuses more than 100 ids, so
  // the selected scope reads through listByIdsForExport, which batches them.
  // It keeps list()'s posture for this scope: every lifecycle and expected
  // row (the ids ARE the user's filter, so the default flagged-row exclusion
  // would drop rows they checked), newest first, and `total` counts
  // every selected row so `truncated` says when some were left out.
  const list: { items: ExportListItem[]; total: number } =
    args.scope === 'selected'
      ? await readSelection(inv, args, EXPORT_FILE_ROW_LIMIT)
      : await inv.list({ ...exportListFilters(args), limit: EXPORT_FILE_ROW_LIMIT });

  const maps = await readLookups(ctx);
  const rows = list.items.map((i) => toSourceRow(i, maps));

  return {
    rows,
    total: list.total,
    truncated: list.total > rows.length,
    slug: args.itemType === 'book' ? 'books' : 'inventory',
  };
}

/**
 * A selection (at most 10,000 ids) read completely, in the list's order: the
 * rows come from the id read, the order from a plan of the list's own sort
 * restricted to the selected ids. A selected row the plan does not reach
 * follows the planned ones. `limit` cuts the ordered rows; `total` counts
 * every selected row the member can read.
 */
async function readSelection(
  inv: InventoryService,
  args: BuildExportArgs,
  limit?: number,
): Promise<{ items: ExportListItem[]; total: number }> {
  const picked = await inv.listByIdsForExport(args.ids ?? [], { itemType: args.itemType });
  let items: ExportListItem[] = picked.items;
  if (items.length > 1) {
    const reader = await inv.exportReader(exportListFilters(args));
    const plan = await reader.orderPlan({ onlyIds: new Set(items.map((i) => i.id)) });
    items = orderByPlan(plan, items);
  }
  return { items: limit === undefined ? items : items.slice(0, limit), total: picked.total };
}

export interface InventoryExportCsvRead<Row = InventoryExportSourceRow> {
  slug: 'books' | 'inventory';
  /** Rows the view had when the read started. */
  total: number;
  /** The first page, already read. */
  firstPage: CsvPage<Row>;
  /** The page after the one whose `next` is `cursor`. */
  readPage: (cursor: string) => Promise<CsvPage<Row>>;
}

/**
 * The reads of a streamed CSV, in the order the person gets them.
 *
 *  - A selection (at most 10,000 ids) is read in full, in its order
 *    (newest change first), and handed over in pages of 1,000.
 *  - A view that fits one page is written in the list's own order, as
 *    it always was.
 *  - A bigger view is read in id order, page by page: the one key no edit
 *    changes, so a row that exists for the whole export is written once.
 *
 * The first page is read here, before any byte is sent, so a failure on it is
 * an ordinary answer with a status.
 */
async function openCsvRead<Row>(
  ctx: ServiceContext,
  args: BuildExportArgs,
  project: (row: InventoryExportSourceRow) => Row,
): Promise<InventoryExportCsvRead<Row>> {
  const inv = new InventoryService(ctx);
  const maps = await readLookups(ctx);
  const rowsOf = (items: ExportListItem[]) => items.map((i) => project(toSourceRow(i, maps)));
  const slug = args.itemType === 'book' ? ('books' as const) : ('inventory' as const);

  /** Rows already in the order they are written, handed out in pages of EXPORT_PAGE_SIZE. */
  const sliced = (ordered: ExportListItem[], total: number) => {
    const all = rowsOf(ordered);
    const slice = (from: number): CsvPage<Row> => ({
      rows: all.slice(from, from + EXPORT_PAGE_SIZE),
      next: from + EXPORT_PAGE_SIZE < all.length ? String(from + EXPORT_PAGE_SIZE) : null,
    });
    return {
      slug,
      total,
      firstPage: slice(0),
      readPage: async (cursor: string) => slice(Number(cursor)),
    };
  };

  if (args.scope === 'selected') {
    const picked = await readSelection(inv, args);
    return sliced(picked.items, picked.total);
  }

  const reader = await inv.exportReader(exportListFilters(args));
  const first = await reader.firstInSortOrder();
  if (first.total <= EXPORT_PAGE_SIZE) {
    return {
      slug,
      total: first.total,
      firstPage: { rows: rowsOf(first.items), next: null },
      readPage: async () => ({ rows: [], next: null }),
    };
  }
  if (first.total <= EXPORT_SORTED_ROW_LIMIT) {
    // Order planned first (ids only), rows then read completely by id: each
    // row once from the id read, the list's order from the plan.
    const plan = await reader.orderPlan();
    const read: ExportListItem[] = [];
    let after: string | null = null;
    do {
      const page = await reader.pageById(after);
      read.push(...page.items);
      after = page.next;
    } while (after !== null);
    return sliced(orderByPlan(plan, read), first.total);
  }
  const byId = async (after: string | null): Promise<CsvPage<Row>> => {
    const page = await reader.pageById(after);
    return { rows: rowsOf(page.items), next: page.next };
  };
  return { slug, total: first.total, firstPage: await byId(null), readPage: byId };
}

export function openInventoryExportCsvRead(
  ctx: ServiceContext,
  args: BuildExportArgs,
): Promise<InventoryExportCsvRead<InventoryExportSourceRow>> {
  return openCsvRead(ctx, args, (row) => row);
}

/** The streamed read of the legacy flat CSV: the same pages, each row as its 25 frozen columns. */
export async function openLegacyInventoryCsvRead(
  ctx: ServiceContext,
  args: BuildExportArgs,
): Promise<InventoryExportCsvRead<Record<string, ExportCell>> & { headers: string[] }> {
  const read = await openCsvRead(ctx, args, legacyInventoryRecord);
  return { ...read, headers: [...INVENTORY_EXPORT_HEADERS] };
}

/**
 * The legacy flat 25-column record, keyed by INVENTORY_EXPORT_HEADERS.
 *
 * Kept EXACTLY as it was — /api/inventory/export.csv, its consumers and its
 * bookmarked links depend on these header names and this order. It is now a
 * projection of the source rows so there is one query path and one ISBN /
 * charter rule, not two that can drift.
 */
export async function buildInventoryExportRows(
  ctx: ServiceContext,
  args: BuildExportArgs,
): Promise<InventoryExportResult> {
  const source = await buildInventoryExportSourceRows(ctx, args);
  const rows = source.rows.map(legacyInventoryRecord);
  return {
    headers: [...INVENTORY_EXPORT_HEADERS],
    rows,
    total: source.total,
    truncated: source.truncated,
    slug: source.slug,
  };
}

/** One source row as the legacy flat record, keyed by INVENTORY_EXPORT_HEADERS. */
export function legacyInventoryRecord(r: InventoryExportSourceRow): Record<string, ExportCell> {
  return {
    name: r.name,
    sku: r.sku,
    barcode: r.barcode,
    item_type: r.itemType,
    status: r.status,
    quantity_on_hand: r.quantityOnHand,
    reorder_point: r.reorderPoint,
    reorder_quantity: r.reorderQuantity,
    unit_cost: r.unitCost,
    retail_price: r.retailPrice,
    category: r.category,
    primary_location: r.primaryLocation,
    supplier: r.supplier,
    warehouse: r.warehouse,
    charter: r.charter,
    tracking_type: r.trackingType,
    author: r.author,
    isbn: r.isbn,
    // R1 (Global Constraint 2, review finding 1): read the UNTRIMMED
    // legacyRawBookFields here, not r.grade/r.rackNumber/etc. — those five
    // are readBookStorage's TRIMMED values for the new builder pipeline
    // (field-registry.ts). This projection is /api/inventory/export.csv's
    // contract and must stay byte-identical to what it emitted before Task
    // 6's refactor, whitespace and all. Do not "helpfully" switch these back
    // to the trimmed fields — that reintroduces the exact regression this
    // comment is guarding against.
    //
    // These are RAW STORED KEYS and stay that way. Post-0335 `rack_number` can
    // name a rack the stock has left, and this projection deliberately does NOT
    // consult holdings the way every walk-to label now does (see
    // placement-resolution.ts): the header contract above is byte-frozen, so
    // changing what `rack_number` MEANS here is a breaking change to a
    // published CSV, not a bug fix. Classified as RAW_FIELD_PROJECTIONS in
    // lib/placement-label.guard.test.ts.
    grade: r.legacyRawBookFields.grade,
    rack_number: r.legacyRawBookFields.rackNumber,
    rack_row: r.legacyRawBookFields.rackRow,
    crate_color: r.legacyRawBookFields.crateColor,
    crate_number: r.legacyRawBookFields.crateNumber,
    created_at: r.createdAt,
    updated_at: r.updatedAt,
  };
}
