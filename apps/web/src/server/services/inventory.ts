import 'server-only';

import { generateSku } from '@/lib/utils';
import {
  assertWarehouseAccess,
  forcedWarehouseId,
  getWarehouseAccess,
  ForbiddenError,
  roleSeesEveryWarehouse,
  WAREHOUSE_ACCESS_NOT_CHECKED_MESSAGE,
} from '@/lib/auth/warehouse';
import { isIsbnSearch } from '@/lib/books/isbn-variants';
import { rankItemMatches, type ItemMatchTier } from '@/lib/inventory/rank-item-matches';
import type { PlaceDest } from '@/lib/locations/destination-option';
import { isRackShelfLocation, isSystemLocation } from '@/lib/locations/groups';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { INSTANT_MODE_MAX_ROWS } from '@/lib/inventory/instant-mode';
import {
  isKeysetSort,
  isMissingFunctionError,
  KEYSET_CURSOR_MAX_CHARS,
  KEYSET_PAGE_ROWS,
  KEYSET_PAGE_UNITS,
  KEYSET_UNIT_CEILING,
  KeysetCursorRefusedError,
  KeysetUnavailableError,
  parseKeysetAnswer,
  type KeysetAnswer,
  type KeysetSort,
  type KeysetView,
} from '@/lib/inventory/keyset-read';
import { encodedInValueLength, IN_FILTER_MAX_VALUES } from '@/lib/supabase/in-filter';

import type {
  AdjustStockInput,
  ManualAdjustStockInput,
  CreateItemInput,
  CreateProductGroupInput,
  DuplicateItemInput,
  MovementType,
  TrackingMode,
  TrackingTypeValue,
  TransferStockInput,
  UpdateItemInput,
} from '@stockpilot/core';
import type { ItemHistoryMovement, ItemHistoryPage } from '@stockpilot/core';
import type { RemoveStockFromLocationInput } from '@stockpilot/core';
import type { CountingUnit } from '@stockpilot/core';
import type { RackHoldingLike } from '@stockpilot/core';
import type { PlacementFailure } from '@stockpilot/core';
import { crateOnRackHolding, ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY } from '@stockpilot/core';
import type { HoldingsElsewhere, ItemElsewhere } from '@stockpilot/core';
import type {
  BookCrateAcknowledgedChange,
  BookCrateChangeItem,
  BookRackAcknowledgedChange,
  BookRackChangeItem,
  BookStorageInfo,
} from '@stockpilot/core';
import {
  DELETED_USER_LABEL,
  isDeletedPerson,
  BOOK_CRATE_CHANGE_REQUIRES_CONFIRMATION,
  BOOK_RACK_CLEAR_REQUIRES_CONFIRMATION,
  checkManualStockReason,
  STOCK_MOVEMENT_TYPE_WRONG_DIRECTION,
  STOCK_REASON_REQUIRED,
  bookCrateAcknowledgementIndex,
  bookCrateFingerprint,
  bookCratePlacementWillSync,
  bookRackAcknowledgementIndex,
  buildVariantKey,
  normalizeCrateColorForWrite,
  describeBookCrateConflict,
  describeBookRackClear,
  describeRackChange,
  rackOutcomeBasis,
  isBookCrateChangeAcknowledged,
  isBookRackChangeAcknowledged,
  isAtLeast,
  isCrateDestination,
  chunkHoldingsElsewhereIds,
  formatArchiveStockBlockMessage,
  formatBulkArchiveStockBlockMessage,
  formatHoldingLabel,
  holdingsElsewhereTotal,
  isManagerOrAbove,
  itemElsewhereFrom,
  parseHoldingsElsewhereRows,
  formatRackLabel,
  formatRackPosition,
  formatStockQuantity,
  hasRackPosition,
  historyNote,
  isbnSearchKeys,
  asSizeSystem,
  collectLegacyRefIdsByKind,
  INVALID_ATTRIBUTE_VALUE_REASON,
  introducedRequiredAttributeProblems,
  newRackBlockerFor,
  newRackConfirmationDetail,
  normalizeJerseyNumber,
  normalizeRackFields,
  normalizeSizeValue,
  orderNumberLabels,
  returnNumberLabels,
  parseRackLabel,
  readBookStorage,
  RACK_WRITE_OFF_MOVEMENT_TYPE,
  RECEIPT_NOTE_SENTINEL_RE,
  requiredAttributeProblems,
  RESERVED_CUSTOM_FIELD_KEYS,
  roundQuantity,
  STAGING_FILTER_MAX_ITEMS,
  trackingTypeForMode,
  validateCustomFields,
  type RequiredAttributeProblem,
} from '@stockpilot/core';

import {
  assertModuleEnabled,
  assertPermission,
  assertPlanLimit,
  ServiceError,
  withContext,
  type PlanLimitSlot,
  type ServiceContext,
} from './context';
import {
  fetchAllRowsByIds,
  mapIdBatches,
  rawErrorText,
  reportDegradedRead,
  writeInIdBatches,
} from './lib/fetch-by-ids';
import { dbGuardRefusal } from './lib/db-guard-refusal';
import { keyedCallFailure, readOnceAnswer, type StockOperationReplay } from './stock-operations';
import { invalidateInventoryListAfterWrite } from './lib/inventory-list-cache';
import { checkOpenPurchaseOrdersBeforeAdd } from './lib/open-purchase-order-check';
import {
  openItemStockOrThrow,
  openingRefusedForStockPermission,
  openingUnconfirmedError,
  withSavedIds,
} from './opening-stock';
import { fetchAllRows, PAGE_SIZE } from './lib/paginate';
import { postgrestErrorText } from './lib/postgrest-error';
import { audit, auditMany, type AuditEvent, type AuditPayload } from './audit';
import { dispatchEvent } from './integration-events';
import { CustomFieldsService } from './custom-fields';
import { ProductGroupsService } from './product-groups';
import {
  assertJerseyNumberAllowed,
  assertVariantAttributesValid,
  requiredAttributeRefusal,
  resolveModeOverride,
  resolveTrackingProfile,
  type ResolvedTrackingProfile,
  type TrackingProfileCache,
} from './sports-profiles';
import { LocationsService } from './locations';
import { TagsService } from './tags';
import { UserCategoriesService } from './user-categories';
import { embedInBackground } from './lib/embed-in-background';
import { assertCanWorkInCharters } from './lib/charter-scope';

/**
 * Whole days between an ISO timestamp and `nowMs` (floor). Null if no timestamp.
 * Pure helper — exported so tests can import it directly.
 */
export function deriveAgeDays(receivedAtIso: string | null, nowMs: number): number | null {
  if (!receivedAtIso) return null;
  const then = new Date(receivedAtIso).getTime();
  if (Number.isNaN(then)) return null;
  return Math.max(0, Math.floor((nowMs - then) / 86_400_000));
}

/**
 * The searchable barcode for a staging row: `inventory_items.barcode` (where a
 * book's ISBN is stored), falling back to the legacy isbn/isbn13/isbn10
 * custom-field keys exactly as the inventory export does. Pure + exported for
 * tests. Returns null when nothing is recorded.
 */
export function readStagingBarcode(item: {
  barcode?: string | null;
  custom_fields?: Record<string, unknown> | null;
}): string | null {
  const direct = typeof item.barcode === 'string' ? item.barcode.trim() : '';
  if (direct) return direct;
  const cf = item.custom_fields;
  if (!cf || typeof cf !== 'object') return null;
  for (const key of ['isbn', 'isbn13', 'isbn10'] as const) {
    const v = cf[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

/**
 * Builds the PostgREST predicate for the Items rack filter.
 *
 * Pure + exported so both filter call sites (list() and the expected-count
 * builder) share ONE definition and tests can assert the emitted clause
 * without a live query.
 *
 * LEGACY TOLERANCE (incident 2026-07-23): a rack is *supposed* to be stored
 * decomposed — custom_fields.rack_number "22" + rack_row "B" — but a composite
 * row (the whole label "22-B" parked in the number key, row NULL) can reappear
 * from an import, a restored backup, or a writer that skips the parser. The
 * old filter required the decomposed pair and matched nothing against such a
 * row, so the rack went blind while the Rack COLUMN still printed "22-B". We
 * now match EITHER shape, so the filter degrades to "still finds the items"
 * rather than "returns No items yet".
 *
 * SANITIZE: `num`/`row`/`label` are interpolated into PostgREST's .or() string.
 * The allow-list keeps alphanumerics and the single dash a label legitimately
 * contains — never a comma, paren, dot or percent, which is what would let a
 * hostile value escape the and(...) clause and inject a sibling predicate.
 */
export function buildRackFilterClause(
  rawRack: string,
  itemType: string | undefined,
):
  | { kind: 'none' }
  | { kind: 'eq'; column: string; value: string }
  | { kind: 'or'; expr: string } {
  const parts = rackFilterParts(rawRack, itemType);
  if (!parts) return { kind: 'none' };
  const { number: num, label } = parts;
  const row = parts.row ?? '';

  const isBook = itemType === 'book';
  const numKey = isBook ? 'custom_fields->>book_rack_number' : 'custom_fields->>rack_number';
  const rowKey = isBook ? 'custom_fields->>book_rack_row' : 'custom_fields->>rack_row';

  // One rack, either shape: (number AND row) OR the whole label in the number.
  const tolerant = (nk: string, rk: string): string =>
    row ? `or(and(${nk}.eq.${num},${rk}.eq.${row}),${nk}.eq.${label})` : `${nk}.eq.${num}`;

  if (itemType === 'all') {
    // OR-of-ANDs: (item is a book AND book keys match) OR (item is not a book
    // AND rack keys match) — so each row matches against its OWN type's keys.
    const bookClause = `and(item_type.eq.book,${tolerant('custom_fields->>book_rack_number', 'custom_fields->>book_rack_row')})`;
    const itemClause = `and(item_type.neq.book,${tolerant('custom_fields->>rack_number', 'custom_fields->>rack_row')})`;
    return { kind: 'or', expr: `${bookClause},${itemClause}` };
  }
  if (!row) return { kind: 'eq', column: numKey, value: num };
  return {
    kind: 'or',
    expr: `and(${numKey}.eq.${num},${rowKey}.eq.${row}),${numKey}.eq.${label}`,
  };
}

/**
 * The sanitized parts of a rack filter, and which custom_fields keys it reads
 * ('book': book_rack_*, 'by_type': each record its own type's keys for
 * itemType 'all', 'item': rack_*). null when the sanitized number is empty
 * (no filter). buildRackFilterClause builds the request's clause from these
 * and buildItemListValueFilters sends them to inventory_list_value, so the
 * two can never sanitize or split a rack differently.
 */
export function rackFilterParts(
  rawRack: string,
  itemType: string | undefined,
): { number: string; row: string | null; label: string; keys: 'item' | 'book' | 'by_type' } | null {
  const sanitize = (s: string | null | undefined): string =>
    (s ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 40);

  const label = sanitize(rawRack.trim());
  const parts = parseRackLabel(label);
  const num = sanitize(parts.number);
  const row = sanitize(parts.row);
  if (!num) return null;
  return {
    number: num,
    row: row || null,
    label,
    keys: itemType === 'all' ? 'by_type' : itemType === 'book' ? 'book' : 'item',
  };
}

/** stock_movements.notes carries a receipts.id as TEXT for receipt-written rows
 *  (post_receipt_v2 / adjust_stock p_notes). Only a well-formed uuid is treated
 *  as a receipt reference — anything else is an operator's typed note. That is
 *  the same judgement the display surfaces make, so it uses the same regex:
 *  @stockpilot/core `movement-note-sentinel`, the one definition in the repo. */
const UUID_RE = RECEIPT_NOTE_SENTINEL_RE;

/**
 * The Staging worklist's item filter (F2-3), checked before any read: each a
 * uuid (one malformed value would fail the whole batch with 22P02), lower
 * case, deduped, at most STAGING_FILTER_MAX_ITEMS. Too many or a bad id is a
 * `validation_error`, never a silently shorter or wider list. The page and
 * GET /api/v1/inventory/staging parse their params first (core
 * parseStagingItemFilter / the route's zod), so this is the service's own
 * floor for any other caller.
 */
export function stagingItemIdsOrThrow(ids: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ids) {
    const id = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    if (!UUID_RE.test(id)) {
      throw new ServiceError('validation_error', 'An item in the Staging filter is not a valid id.');
    }
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  if (out.length > STAGING_FILTER_MAX_ITEMS) {
    throw new ServiceError(
      'validation_error',
      `The Staging filter can name at most ${STAGING_FILTER_MAX_ITEMS} items.`,
    );
  }
  return out;
}

/**
 * Maps an adjustStock movement_type to the closest existing AuditEvent so
 * the resulting audit row groups sensibly on the global audit page. Only
 * ever returns members of the AuditEvent union (audit.ts) — no new event
 * strings are introduced here (would require a migration-free but still
 * out-of-scope union change). Exported so tests can assert the mapping
 * directly without exercising the whole adjustStock RPC path.
 */
/** What a caller may add to InventoryService.adjustStock (adjustStockByHand uses both). */
export interface AdjustStockOptions {
  /**
   * Run after the permission, archived and warehouse refusals and before the
   * write, alongside the location lookup. Throw to stop the write.
   */
  beforeWrite?: () => Promise<void>;
  /** More fields for the audit row's `extra`, read once the write is done. */
  auditExtra?: () => Record<string, unknown>;
  /**
   * F11-4: apply this adjustment once per operation id, through
   * adjust_stock_once (migration 0630), which runs the unchanged adjust_stock
   * and records the id in the same transaction. Absent: today's call, byte for
   * byte. With it, a repeat of an id the database has already applied returns a
   * StockOperationReplay (isStockOperationReplay) and runs NONE of the work
   * after the write (no cache expiry, no audit row, no webhook); a function the
   * database does not have throws StockOperationUnavailableError and NEVER falls
   * back to the unkeyed call; the same id with another request throws
   * StockOperationConflictError; a busy lock throws StockOperationBusyError.
   */
  operationId?: string;
}

export function mapMovementTypeToAuditEvent(movementType: MovementType): AuditEvent {
  switch (movementType) {
    case 'receive_po':
      return 'stock.received';
    case 'remove':
    case 'damage':
      return 'stock.removed';
    default:
      return 'stock.adjusted';
  }
}

// Charter ids arrive from a user-controlled URL param (?charter=) via
// parseIdList, which does NOT validate them, and get interpolated into a raw
// `.or(charter_id.in.("…"))` PostgREST filter string — so a crafted value could
// inject filter syntax (within-org only: RLS + the org-eq bound it, no
// cross-tenant escape). Drop anything that isn't a clean UUID before it reaches
// the filter string. Security audit 2026-06-09.
const CHARTER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The free-text `q` OR-clause, built once and reused by BOTH the main list
 * query and the parallel value-footer sum query so the two can never disagree
 * about which rows the search matched.
 *
 * `isbnVariants` (opt-in, see ItemListFilters) appends the equivalent ISBN
 * forms as an exact `barcode.in.(…)` disjunct INSIDE the same clause — a
 * second `.or()` call would AND against the first and match nothing. Absent
 * it, the returned string is byte-for-byte the four-field clause this has
 * always produced.
 *
 * Returns null when the sanitized term is empty (nothing to filter on).
 *
 * Exported (unchanged) for Manage order items (ordering visibility, 0413),
 * which searches its list with exactly this clause.
 */
export function buildItemSearchClause(rawQ: string, isbnVariants?: string[]): string | null {
  const term = itemSearchTerm(rawQ);
  if (!term) return null;
  const clause =
    `name.ilike.%${term}%,sku.ilike.%${term}%,barcode.ilike.%${term}%,model_number.ilike.%${term}%`;
  const variants = itemSearchIsbnVariants(isbnVariants);
  if (variants.length === 0) return clause;
  // in-list-bound: the ISBN-10 and ISBN-13 forms of one search term
  return `${clause},barcode.in.(${variants.map((v) => `"${v}"`).join(',')})`;
}

/** A UTF-16 surrogate half with no partner. */
const LONE_SURROGATE_RE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * The search term as the `q` clause matches it ('%term%' on each field), or
 * null when nothing is left to search for. PostgREST's .or() takes a raw
 * filter string, so the characters that would let a term escape its clause
 * and fan out the filter tree (commas, parens, asterisks, percent signs)
 * become spaces, and the term is capped at 120 characters (code points).
 * Shared by buildItemSearchClause and buildItemListValueFilters.
 */
function itemSearchTerm(rawQ: string): string | null {
  // Cut on whole characters (code points), never between the two halves of
  // one (an emoji), and turn any half left alone in the input into U+FFFD, as
  // URLSearchParams does for the page request. A lone half would fail the
  // value total's JSON body while the page request still searched.
  const term = Array.from(rawQ.trim())
    .slice(0, 120)
    .join('')
    .replace(LONE_SURROGATE_RE, '\uFFFD')
    .replace(/[,()%*]/g, ' ');
  return term ? term : null;
}

/** The ISBN forms the `q` clause also accepts as an exact barcode. ISBNs are
 *  digits plus a trailing 'X' check character; anything else is not an ISBN
 *  and must never reach the filter string. */
function itemSearchIsbnVariants(isbnVariants: string[] | undefined): string[] {
  return (isbnVariants ?? [])
    .map((v) => v.replace(/[^0-9Xx]/g, '').toUpperCase())
    .filter((v) => v.length === 10 || v.length === 13);
}

// How many items' rack transfers may be in flight at once during a create-time
// auto-place (placeManualCreateOnRack). Deliberately the SAME cap
// placeItemsOntoRackByName picked for bulk "Set rack" (its local CONCURRENCY),
// for the same two reasons stated there: sequential RPC round trips are what
// made a 13-item place "take forever", and a cap keeps the connection pool sane
// at the ceiling (60 sizes for a size run, 500 items for bulk Set rack). Kept
// as one named constant so the create path cannot silently drift to a different
// number than the bulk path.
const RACK_PLACE_CONCURRENCY = 20;

/**
 * adjustStock's refusal when the item sits in a warehouse the caller cannot
 * write to. Shown verbatim on the phone (the /api/v1 adjust route forwards
 * ServiceError messages), so it is a sentence, not the ForbiddenError text,
 * which carries the warehouse uuid.
 */
export const ADJUST_WAREHOUSE_WRITE_REFUSED =
  "You do not have write access to this item's warehouse.";

/**
 * transferStock's refusal when either end of the move is in a warehouse the
 * caller (below manager) cannot write to. A sentence for the same reason as
 * ADJUST_WAREHOUSE_WRITE_REFUSED: the phone shows it verbatim.
 */
export const TRANSFER_WAREHOUSE_WRITE_REFUSED =
  'You can only move stock between warehouses you work in.';

/**
 * adjustStock's refusal when the adjustment names a location in a warehouse
 * the caller (below manager) cannot write to. adjust_stock (0365) checks the
 * LOCATION, which can sit in a different warehouse from the item row, so this
 * is not ADJUST_WAREHOUSE_WRITE_REFUSED.
 */
export const ADJUST_LOCATION_WRITE_REFUSED =
  'You can only adjust stock at locations in warehouses you work in.';

// Model B — "one product = one SKU": these are the SHARED product columns.
// Editing any of them on ONE placement (inventory_items row) of a SKU must
// fan out the same value to every OTHER non-deleted row sharing that item's
// (organization_id, sku) — see InventoryService.update(). Everything else
// (charter_id, warehouse_id, primary_location_id, bin_location,
// quantity_on_hand, status, rack custom_fields) is PER-PLACEMENT and must
// never be propagated. Names match the snake_case columns already used as
// keys in update()'s `updates` object, so building the propagated subset is
// a plain key pick — no camelCase→column mapping needed here.
const SHARED_ITEM_FIELDS = [
  'name',
  'sku',
  'unit_cost',
  'retail_price',
  'description',
  'category_id',
  'barcode',
  'reorder_point',
  'reorder_quantity',
  'item_type',
  // SPORTS VARIANT IDENTITY (0298/0303). "Size 10 Wide, number 7" answers WHICH
  // PRODUCT this is, exactly like the sku does — it is not a property of the
  // rack the row happens to sit on. Leaving these out meant a size corrected on
  // the placement a counter was standing at FORKED that sku's identity: the
  // other bins kept the old size and the old (derived) variant_key, so
  // product_group_rollups counted two variants for one physical size and the
  // import matcher, finding no key match for the corrected size, created a
  // third row for it. `variant_key` travels WITH them for the same reason it is
  // recomputed at all — a key that describes a size the row no longer has is
  // worse than no key. `player_name` is deliberately NOT here (and is not in
  // any variant key): a name is an assignment, not identity.
  'variant_size',
  'variant_size_original',
  'variant_size_system',
  'variant_width',
  'variant_fit',
  'variant_color',
  'jersey_number',
  'variant_key',
  'group_id',
] as const;

/**
 * The words for a SKU that is already taken where a record is going: the 0234
 * index allows one record per (organization, SKU, charter, rack label). They
 * say what collided and NEVER advise changing the charter or the rack to get
 * around the rule. The old words did ("change the SKU, the charter, or the
 * rack/location"), and the owner changed charters to force records to group
 * (2026-10-05); Ungroup and, later, Group selected are the honest ways. With
 * `conflictName` (the record the caller can read) they name it; a hidden one
 * is never described.
 */
export function skuTakenMessage(
  sku: string,
  conflictName: string | null,
  kind: 'edit' | 'duplicate' = 'edit',
): string {
  if (kind === 'duplicate') {
    return conflictName
      ? `“${conflictName}” already has SKU ${sku} at that spot, so there is nothing to duplicate there. To add stock there, adjust “${conflictName}” instead.`
      : `A record with SKU ${sku} is already at that spot, so there is nothing to duplicate there.`;
  }
  return conflictName
    ? `SKU ${sku} is already used by “${conflictName}” in the same charter and rack, and two records can't share a SKU there. Use a different SKU, or open “${conflictName}” instead.`
    : `SKU ${sku} is already used by another record in the same charter and rack, and two records can't share a SKU there. Use a different SKU.`;
}

export type ItemListSort =
  | 'updated_desc'
  | 'updated_asc'
  | 'name_asc'
  | 'name_desc'
  | 'sku_asc'
  | 'sku_desc'
  | 'qty_desc'
  | 'qty_asc'
  | 'cost_asc'
  | 'cost_desc'
  | 'created_desc'
  | 'created_asc';

export interface ItemListFilters {
  /**
   * Phase 2 of the grouping brief: the totals of the WHOLE filtered view,
   * already read by listPlanRows for a group-aware page (planGroupAwarePage).
   * list() then reads only the planned page (`ids`) and runs no value scan of
   * its own; `total` and `valueOnHand` are these.
   */
  plannedTotals?: { total: number; valueOnHand: number };
  q?: string;
  /**
   * Exact-match filter on inventory_items.barcode. Used by the
   * scan-to-search flow on /dashboard/books — the scanner emits the
   * ISBN and we want a single deterministic match, not the prefix
   * ilike that `q` would do.
   */
  barcode?: string;
  /**
   * Rack / bin filter. Dispatched per item-type:
   *   - itemType === 'book'  → custom_fields.book_rack_number / _row
   *                            (legacy keys, kept so book data keeps
   *                            matching without re-saving).
   *   - itemType === 'all'   → OR-of-ANDs: book-row matches book keys,
   *                            non-book matches the neutral rack_* keys.
   *   - otherwise            → custom_fields.rack_number / rack_row
   *                            (neutral keys, used by items).
   * "Any rack" is signaled by omitting the filter entirely. "{number}-
   * {row}" is split on the first dash; "{number}" alone matches just
   * the number.
   */
  rack?: string;
  status?: 'active' | 'archived' | 'discontinued' | 'all';
  /** Legacy single-select. New callers should prefer categoryIds. */
  categoryId?: string | null;
  /** Multi-select. When non-empty, takes precedence over categoryId. */
  categoryIds?: string[];
  /** Legacy single-select. New callers should prefer locationIds. */
  locationId?: string | null;
  locationIds?: string[];
  /** Legacy single-select. New callers should prefer supplierIds. */
  supplierId?: string | null;
  supplierIds?: string[];
  /**
   * Charter multi-select. Pass the special string 'generic' (NOT a UUID)
   * to match items with charter_id IS NULL (generic stock that any
   * charter the warehouse services can use). Mix freely with UUIDs.
   */
  charterIds?: string[];
  /** Optional filter for managers/admins. Ignored for warehouse-scoped users (forced). */
  warehouseId?: string | null;
  /** Restrict to these item ids — used by 'export selected'. */
  ids?: string[];
  /**
   * STOCK IN OTHER WAREHOUSES (0371). OPT-IN: pass true from a screen that
   * adds an item's holdings up or shows where its stock is (the Items, Books
   * and Rentals item lists). For a staff member or viewer the list then asks
   * item_holdings_elsewhere, alongside its holdings read, and folds the answer
   * into `staged_quantity` / `unplaced_quantity` / `placed_quantity`,
   * `rackHoldingsCount` and `elsewhere_quantity`, and reports a failed read
   * as `elsewhereUnavailable`. Managers and above never make the call.
   *
   * Off (every other caller: search-as-you-type, pickers, exports, AI tools),
   * no extra request is made, `elsewhere_quantity` is 0 and
   * `elsewhereUnavailable` false, and for a staff member or viewer the
   * placement fields describe THEIR OWN warehouses only (`placed_quantity`
   * then counts the hidden stock as placed). A caller that starts showing
   * those fields must pass true.
   */
  withElsewhere?: boolean;
  /**
   * Filter by item_type. Common values:
   *   - 'product' (default for the inventory tab)
   *   - 'book' (books tab)
   *   - 'all' (no filter — used by reports / dashboard rollups)
   */
  itemType?: 'product' | 'book' | 'asset' | 'consumable' | 'all';
  /**
   * Restrict to a SET of item types (`.in('item_type', …)`). Takes precedence
   * over `itemType` when non-empty.
   *
   * Exists because a picker can legitimately span several types on ONE
   * paginated list: the order add-items dialog's "Inventory" tab has to cover
   * product + asset + consumable, because the order-creation catalog applies no
   * item_type filter at all and a consumable ordered at creation must stay
   * top-uppable afterwards. Splitting the types client-side instead would make
   * `total` (and therefore the Load-more affordance) describe a different set
   * than the one being rendered.
   */
  itemTypes?: Array<'product' | 'book' | 'asset' | 'consumable'>;
  /**
   * Drop bundle (kit) SKUs. Mirrors the order-creation catalog's
   * `.or('is_bundle.is.null,is_bundle.eq.false')` — a bundle is a container,
   * not pickable stock, so it must never reach an order. Opt-in so every other
   * caller keeps its current result set.
   */
  excludeBundles?: boolean;
  /**
   * Only records shown in Orders (order_catalog_visible = true, migration
   * 0413): the order Add items picker, matching the order-creation catalog.
   * Opt-in, like excludeBundles: Items, Books, counts, the PO form, the bundle
   * picker and rentals keep listing hidden records.
   */
  orderCatalogVisibleOnly?: boolean;
  lowStock?: boolean;
  outOfStock?: boolean;
  /**
   * When true, only return rows with `unit_cost > 0`. Used by the AI
   * "cheapest item" path to skip rows with no cost recorded (NULL or
   * 0) — those almost always represent items where the user hasn't
   * filled in the cost yet, so surfacing them as the "cheapest"
   * answer is misleading. Defaults false so existing callers see no
   * change.
   */
  hasUnitCost?: boolean;
  cursor?: string | null;
  limit?: number;
  /** Zero-based offset for page-based pagination. Combined with `limit`. */
  offset?: number;
  /** Sort order. Defaults to 'updated_desc' to keep recently-edited rows on top. */
  sort?: ItemListSort;
  /**
   * Time-window filters. Used by AI tools for "what was added/updated
   * yesterday/this week" questions. `createdSince` / `createdUntil`
   * match `inventory_items.created_at`; `updatedSince` / `updatedUntil`
   * match `inventory_items.updated_at`. All ISO timestamps.
   */
  createdSince?: string;
  createdUntil?: string;
  updatedSince?: string;
  updatedUntil?: string;
  /**
   * List ONLY rental items (`is_rental = true`). Default false, which lists
   * only non-rentals — every regular inventory surface (/dashboard/inventory,
   * /dashboard/books, the order picker, AI search, reports) leaves this off so
   * circulating assets (canopies, supplies) don't show up alongside sellable
   * items. /dashboard/rentals/items passes true.
   *
   * It is a filter IN THE QUERY, not an opt-out of one. Until 2026-09-22 this
   * was `includeRentals`, which only dropped the `is_rental = false` filter:
   * the rentals page then fetched the first 50 of EVERY item and kept the
   * rentals among them. In an organization with 404 active items and two
   * rentals, updated 76th and 160th most recently, page one held neither, so
   * the page said "No rental items yet" and drew no page links — the rentals
   * could not be reached on web at all.
   */
  rentalsOnly?: boolean;
  /**
   * When true, restricts to rows the system auto-archived on zero stock
   * (`inventory_items.auto_archived = true`, migration 0266) — backs the
   * Archived view's "Auto-archived only" filter chip. Meaningless
   * combined with an active-only status filter (auto_archived is always
   * cleared on restore), so callers only ever pass this alongside
   * status='archived'.
   */
  autoArchived?: boolean;
  /**
   * Expected-items visibility (migration 0277). `inventory_items.
   * awaiting_first_receipt` marks items auto-created from an inbound PO
   * that have never received any stock — "phantoms" that must not look
   * like real out-of-stock inventory.
   *
   *   - undefined / false (EVERY existing caller): the list EXCLUDES
   *     flagged rows — the default-hidden behavior for the Items/Books
   *     lists, order pickers, exports, /api/items/search.
   *   - true: the list returns ONLY flagged rows — backs the Items/Books
   *     pages' "Expected" chip view (`?expected=1`).
   *   - 'any': NO predicate — both populations. For surfaces that must
   *     be able to reference a not-yet-received item: the PO create/edit/
   *     recurring item pickers (re-ordering an expected SKU must reuse
   *     the row, not invite a duplicate), vendor-mapping targets, the
   *     ids-narrowed "export selected" path, and AI item search (which
   *     annotates flagged rows). Ordering surfaces (orders catalog,
   *     storefront) STAY on the default exclusion.
   *
   * The column is NOT NULL DEFAULT false and is cleared by a DB trigger
   * the moment any stock arrives, so `.eq()` on it is total. Established
   * zero-stock items are never flagged and stay visible by default.
   */
  expected?: boolean | 'any';
  /**
   * Equivalent ISBN forms to ALSO accept as a barcode match, folded into
   * the same `q` OR-clause (never a separate `.or()`, which would AND
   * against it and return nothing). Build them with
   * `isbnVariants()` — a book is stocked under whichever of its ISBN-10 /
   * ISBN-13 forms was captured at creation (barcode = ISBN), so typing the
   * other form finds nothing without this.
   *
   * Opt-in and only consulted alongside `q`: absent (EVERY existing caller)
   * the OR clause is byte-identical to what it has always been. Values are
   * sanitized to [0-9X] here, so nothing a user types can escape the clause.
   */
  isbnVariants?: string[];
}

const SORT_MAP: Record<ItemListSort, { col: string; asc: boolean }> = {
  updated_desc: { col: 'updated_at', asc: false },
  updated_asc: { col: 'updated_at', asc: true },
  name_asc: { col: 'name', asc: true },
  name_desc: { col: 'name', asc: false },
  sku_asc: { col: 'sku', asc: true },
  sku_desc: { col: 'sku', asc: false },
  qty_desc: { col: 'quantity_on_hand', asc: false },
  qty_asc: { col: 'quantity_on_hand', asc: true },
  cost_desc: { col: 'unit_cost', asc: false },
  cost_asc: { col: 'unit_cost', asc: true },
  created_desc: { col: 'created_at', asc: false },
  created_asc: { col: 'created_at', asc: true },
};

/**
 * Numeric-aware rack comparator. Rack labels come in two shapes:
 *   "NUM" (e.g. "38") and "NUM-ROW" (e.g. "38-A"). Lex-sorting puts
 * "10" before "2" which is wrong for any user reading a stockroom map
 * top-to-bottom. Parse the leading int, compare numerically, then fall
 * back to lex order for the row segment. Exported only for tests.
 */
export function rackCmp(a: string, b: string): number {
  const [aNum, aRow] = a.split('-', 2);
  const [bNum, bRow] = b.split('-', 2);
  const aN = parseInt(aNum ?? '0', 10);
  const bN = parseInt(bNum ?? '0', 10);
  const aFinite = Number.isFinite(aN);
  const bFinite = Number.isFinite(bN);
  if (aFinite && bFinite && aN !== bN) return aN - bN;
  if (!aFinite || !bFinite) {
    const cmp = (aNum ?? '').localeCompare(bNum ?? '');
    if (cmp !== 0) return cmp;
  }
  return (aRow ?? '').localeCompare(bRow ?? '');
}

/**
 * Split total on-hand into placed vs staged. staged = qty in Staging locations.
 *
 * Phase 1 caveat: this is accurate AT REST and after receiving (which writes the
 * Staging item_stock_levels row) and after a receipt reversal (mig 0193 keeps it
 * symmetric). It is NOT yet maintained by other on-hand mutators — picking,
 * shipping, cycle count, returns, cancel-restore, bundles, manual adjust all
 * change quantity_on_hand without touching item_stock_levels. So an item that
 * holds Staging stock and is then decremented by one of those paths will show a
 * stale (inflated) `staged`. Phase 2 ("Place from Staging") makes every mutator
 * location-aware; until then treat staged as an at-rest figure. See the spec's
 * "Phase 1 shipped state + Phase 2 follow-ups" section.
 */
export function derivePlacement(
  quantityOnHand: number,
  stagedQuantity: number,
  unplacedQuantity = 0,
): { staged_quantity: number; unplaced_quantity: number; placed_quantity: number } {
  const staged = stagedQuantity || 0;
  const unplaced = unplacedQuantity || 0;
  // PLACED = on-hand that lives in a real rack/crate. Staging AND Unplaced are
  // both "not yet put away" buckets, so neither counts as placed — otherwise an
  // item whose stock sits entirely in Unplaced shows as "in stock / placed" in
  // the table while the Transfer tool (which only moves placed stock) refuses it.
  return {
    staged_quantity: staged,
    unplaced_quantity: unplaced,
    placed_quantity: Math.max(0, quantityOnHand - staged - unplaced),
  };
}

/**
 * A placed location as the book crate split rule reads it: its kind (to drop
 * the system buckets) and its own crate and rack columns (the summary the
 * reconciliation writes when a book resolves to exactly this location).
 */
type CrateRuleLocation = {
  id: string;
  kind: string | null;
  type: string | null;
  crate_color: string | null;
  crate_number: string | null;
  rack_number: string | null;
  rack_row: string | null;
};

/**
 * The answer of `InventoryService.hiddenHoldingsFor`: what each item holds in
 * warehouses the caller cannot see (item_holdings_elsewhere, 0371), or
 * `ok: false` when that could not be read. A failed read is NEVER an empty
 * map: guards refuse on it and displays say they could not load it.
 */
export type HiddenHoldingsRead =
  | { ok: true; byItem: ReadonlyMap<string, HoldingsElsewhere> }
  | { ok: false };

/**
 * Whether the caller's own holdings read is already complete: managers and
 * above pass 0331's manager disjunct and see every holding, so there is
 * nothing hidden to ask about. Decided by ROLE, not by getWarehouseAccess's
 * hasAllAccess: that flag is also true for a staff member with the 0280
 * all-warehouses setting, whose holdings visibility is decided by their
 * assignment ROWS, and asking the database is the only way to be sure those
 * rows cover everything. An unknown role asks too.
 */
function seesEveryHolding(ctx: ServiceContext): boolean {
  try {
    return isManagerOrAbove(ctx.role);
  } catch {
    return false;
  }
}

/**
 * Why a book duplicate's holdings reads do not account for all of the copy's
 * stock (B28, see InventoryService.moveSeededStockToUnplaced), or null when
 * they do. `rows` are the caller's own read of the copy's holdings (a left
 * embed: `locations` is null when the location row cannot be read),
 * `elsewhere` its hiddenHoldingsFor answer, `quantity` the copy's
 * quantity_on_hand. The answer goes to Sentry: numbers only, no names.
 *
 *   • A holding at a location the caller cannot read: its place is unknown.
 *   • The visible holdings add up to the quantity: all accounted for (an
 *     item's holdings add up to its on-hand, so nothing can be out of view).
 *   • Otherwise the stock out of view must make up the rest, and only in
 *     Staging or Unplaced. Placed stock out of view, a failed read of it, or a
 *     total that still differs (no holding at all, when the seed failed) is
 *     not accounted for.
 */
function unaccountedCopyStock(
  rows: ReadonlyArray<{ quantity: number | string; locations: unknown }>,
  elsewhere: HiddenHoldingsRead,
  itemId: string,
  quantity: number,
): string | null {
  if (rows.some((r) => !r.locations)) return 'a holding at a location the caller cannot read';
  const expected = roundQuantity(quantity);
  const visible = roundQuantity(rows.reduce((sum, r) => sum + Number(r.quantity), 0));
  if (visible === expected) return null;
  if (!elsewhere.ok) {
    return `holdings add up to ${visible} of ${expected}; stock in other warehouses could not be read`;
  }
  const hidden = elsewhere.byItem.get(itemId);
  if (hidden && hidden.placed > 0) {
    return `${hidden.placed} placed in warehouses the caller cannot see`;
  }
  const total = roundQuantity(visible + holdingsElsewhereTotal(hidden));
  return total === expected ? null : `holdings add up to ${total} of ${expected}`;
}

/**
 * A put-away destination. Defined in `@/lib/locations/destination-option`
 * beside its client-facing twin (both describe the same `locations` row, fed
 * by the same column list) and re-exported here because this service's
 * placement methods are its main consumer.
 */
export type { PlaceDest } from '@/lib/locations/destination-option';

/**
 * Thrown when a placement would OVERWRITE a book's recorded crate and the
 * caller has not acknowledged THAT change. Carried on ServiceError.details so
 * the action layer can forward it verbatim; the client retries the SAME
 * request with `acknowledgedCrateChanges` built from this payload — id plus
 * crate fingerprint per line, never a blanket boolean.
 *
 * Every field here is safe to show a user: two rendered labels, the item's own
 * name, and a fingerprint of the crate that name is recorded in. No raw DB
 * text.
 *
 * DECLARED IN @stockpilot/core, re-exported here. The client component that
 * renders this refusal cannot import a `server-only` service, and a second
 * copy of the reason string would drift the moment one side was edited — so
 * both halves of the contract read the same declaration
 * (packages/core/src/inventory/book-crate-placement.ts). Existing importers of
 * these names from this module keep working.
 */
export { BOOK_CRATE_CHANGE_REQUIRES_CONFIRMATION } from '@stockpilot/core';
export type { BookCrateChangeDetail } from '@stockpilot/core';

/**
 * The RACK half of the same refusal — see
 * packages/core/src/inventory/book-rack-placement.ts for why it is its own
 * channel rather than a wider crate fingerprint.
 */
export { BOOK_RACK_CLEAR_REQUIRES_CONFIRMATION } from '@stockpilot/core';
export type { BookRackChangeDetail } from '@stockpilot/core';

/**
 * ═══ ONE PAYLOAD, TWO QUESTIONS — NEVER TWO STACKED REFUSALS ═══
 *
 * A placement can change the crate, erase the rack, or both, and the operator
 * must read that as ONE confirmation. So the gate throws ONE `details` blob:
 * `items` carries the crate lines and `rackItems` the rack ones.
 *
 * `reason` KEEPS NAMING THE CRATE CONSTANT whenever there is at least one crate
 * line. That is the compatibility hinge: every already-shipped client matches on
 * that string, and `parseBookCrateChangeDetail` ignores keys it does not know,
 * so a combined payload reads to an old client exactly as it always did. A
 * rack-ONLY refusal is the one shape that carries the rack reason — and it can
 * only ever be sent to a caller that declared it can answer one (see
 * `assertBookCratePlacementAllowed`), so no shipped client can receive a payload
 * it cannot act on.
 */
interface BookPlacementChangeDetail {
  reason:
    | typeof BOOK_CRATE_CHANGE_REQUIRES_CONFIRMATION
    | typeof BOOK_RACK_CLEAR_REQUIRES_CONFIRMATION;
  items: BookCrateChangeItem[];
  rackItems?: BookRackChangeItem[];
}

/**
 * A book's crate SUMMARY as read from `inventory_items` at one instant.
 *
 * The gate reads one of these per book BEFORE the stock moves and the
 * reconciliation reads a fresh one AFTER, and the pair is what proves nobody
 * re-crated the book in between — see `syncBookCratePlacement`.
 */
export interface BookCrateSummary {
  name: string;
  crateColor: string | null;
  crateNumber: string | null;
  /**
   * The rack this book is recorded on today (book_rack_number / book_rack_row).
   *
   * NOT COMPARED AND NOT FINGERPRINTED — but it IS synchronised. The pair is a
   * projection of the same fact as the crate pair (which single location the
   * book's stock resolves to), so `syncBookCratePlacement` rewrites it from the
   * live holdings alongside the crate. What it is not is part of the
   * ACKNOWLEDGEMENT: the operator is asked about a crate, `changed` is decided
   * on the crate pair alone, and the rack is its own non-blocking sentence
   * (`describeRackChange`). Fingerprinting it here would refuse a placement
   * because someone edited a key nobody was asked about.
   *
   * Its job on THIS type is still label-only: it lets the gate's refusal say
   * "recorded in Blue 4 on rack 40-B" instead of naming a crate that exists five
   * times over, and it gives the audit trail a real `before` for the pair.
   *
   * OPTIONAL for that reason: a caller that hands `syncBookCratePlacement` a
   * freshness proof it built by hand is attesting to the CRATE it showed, and
   * the rack is no part of that attestation.
   */
  rackNumber?: string | null;
  rackRow?: string | null;
}

/**
 * What the GATE cleared, per book: the summary it verified, plus the one
 * authorisation it can grant.
 *
 * ═══ WHY AN AUTHORISATION TRAVELS WITH THE FRESHNESS PROOF ═══
 *
 * The reconciliation runs after the stock has moved and derives both pairs from
 * the location the live holdings resolve to. Three of its four outcomes replace
 * a value with another TRUE value the operator could read off the destination
 * they picked. The fourth — CLEARING a rack a human typed, because the
 * destination states no position — is the one write that destroys a fact and
 * leaves nothing behind that remembers it. So the sync is allowed to perform it
 * only for a book whose erasure the operator was actually shown, and this flag
 * is how the gate says which. Everything else about the placement is unchanged.
 *
 * It rides on the verified map rather than in a second argument for the same
 * reason `verified` exists at all: the gate's read and the gate's verdict are
 * one fact about one book at one instant, and a caller that could pass one
 * without the other would eventually pass a mismatched pair.
 */
export interface BookPlacementVerdict extends BookCrateSummary {
  /**
   * The operator was SHOWN this book's rack pair being erased by this
   * placement, and agreed to it. FALSE is the safe answer and the default:
   * absent authorisation the sync keeps the recorded pair and reports it,
   * because a stale rack label is recoverable and a wiped one is not.
   */
  rackClearAcknowledged: boolean;
  /**
   * The operator was SHOWN this book's CRATE pair being CLEARED by this
   * placement — a rack-only destination for a book that records a crate — and
   * agreed to it. Its twin above; same FALSE default, same reason.
   *
   * ═══ WHY THE CRATE HALF NEEDS THIS TOO — MAUS I, 2026-08-17 ═══
   *
   * The reconciliation derives the crate half from the destination row. A plain
   * rack row has no crate columns, so a put-away onto a bare rack derives
   * (null, null) — and for a book whose crate is LABEL-ONLY (113 of ACE's 124
   * books: the crate exists as the item's summary and has no locations row at
   * all) writing that null pair destroys the only record of the crate there is.
   * Maus I went from {yellow, 6, 38, B} to {NULL, NULL, 38, B} on a ten-unit
   * put-away and had to be re-typed by hand. The rack half already refused to
   * do this unasked; the crate half had no twin, so it did.
   *
   * GRANTED by the gate only for a conflict that IS a clear (`nextLabel` null —
   * the destination names no crate) and that the caller acknowledged with the
   * matching crate fingerprint. An acknowledged crate CHANGE (Blue 4 → Green 2)
   * grants nothing here: that write replaces a value with a true value and no
   * clear was ever shown. Fingerprint shapes are unchanged — the existing
   * acknowledgement channel already carries "the operator chose no crate".
   */
  crateClearAcknowledged: boolean;
}

/**
 * What the create-time auto-place actually managed to do.
 *
 * The whole point of returning this is that the create SUCCEEDS regardless —
 * placement is deliberately fail-soft, because a placement hiccup must never
 * undo an item the operator already made. That fail-soft design is correct and
 * is NOT what changed; what changed is that it used to be fail-soft AND
 * silent, so the item was created carrying a rack label whose stock sat
 * somewhere else and nobody was told. A picker then walks to the rack the
 * label names and finds nothing.
 *
 * `rackName` is the NORMALISED label (what `formatRackLabel` produced), so the
 * sentence an operator reads names the same rack the label writes rather than
 * whatever casing they typed.
 */
export interface ManualPlacementOutcome {
  rackName: string;
  /** Items whose stock demonstrably did NOT reach the rack. */
  failedItemIds: string[];
}

/**
 * A duplicated book whose stock could not be moved to Unplaced (B28): it is
 * still where the seed trigger put it. `locationName` names that place (a site
 * such as "Warehouse A"); null when where the stock is is not known: the holdings read
 * failed, or the caller's reads do not account for all of it (stock out of
 * the caller's view, see moveSeededStockToUnplaced).
 */
export interface StockLeftAtSite {
  locationName: string | null;
}

/**
 * What a reconciliation did, per bucket. Every caller must surface every one of
 * them: the stock moved in every case, so a silent bucket is a placement the
 * operator believes relabelled something it did not.
 */
export interface BookCrateSyncResult {
  /**
   * The summary was rewritten to match the holdings — BOTH pairs, in one
   * statement. A plain rack CLEARS the crate; a crate that states no position
   * CLEARS the rack pair; a positioned crate writes both.
   */
  syncedItemIds: string[];
  /** The write was attempted and FAILED — the printed label may now be stale. */
  failedItemIds: string[];
  /**
   * Deliberately left alone: this title now holds stock in more than one place.
   * NEITHER pair is written — the rack pair a partial put-away leaves behind is
   * still TRUE of the copies that stayed put, and the crate cannot be stamped
   * over a split for the same reason.
   */
  skippedItemIds: string[];
  /**
   * The row CHANGED between the gate and the write — someone re-crated the book
   * (or deleted it, or flipped it out of `item_type='book'`) while the stock was
   * moving. Left alone rather than overwritten: the acknowledgement the operator
   * gave was about a different crate.
   */
  staleItemIds: string[];
  /**
   * NO PLACED HOLDING LEFT — every unit this book still has sits in a
   * staging/unplaced system bucket, or it has no positive holding at all.
   *
   * There is nothing authoritative to synchronize to (the honest value would be
   * "no crate", but a book with zero stock anywhere is a book whose recorded
   * crate is a human's restocking intent, and wiping that on a read that came
   * back empty is a data-loss bug wearing a tidy-up costume). So the summary is
   * left alone — and REPORTED, because the label may now name a crate that
   * holds none of it.
   *
   * This bucket used to be a bare `continue`: the operator was shown a plain
   * success, the crate still read "Blue 4", and a picker walked to an empty
   * crate. That is the one outcome this module exists to prevent, so it is
   * never silent again — for any entry point.
   */
  unplacedItemIds: string[];
  /**
   * The crate half was written and the RACK half was deliberately NOT — the
   * derivation would have CLEARED a rack a human recorded, and nobody was shown
   * that erasure, so the recorded pair was kept exactly as it stood.
   *
   * ═══ THIS IS THE "FAIL SAFE, NOT FAIL CLOSED" BUCKET ═══
   *
   * It is reached by a caller that could not be asked the rack question (an old
   * client that predates the channel, or a forged request that omitted it), and
   * by a placement whose rack outcome the gate could not predict in time to ask.
   * Refusing those would recreate the exact Critical the first review of this
   * feature found — a gate with no client able to answer it, which made put-away
   * impossible. So the placement SUCCEEDS, the stock is where the operator put
   * it, the crate label follows it, and the rack label stays as it was.
   *
   * WHICH MEANS THE LABEL MAY NOW BE STALE, and every caller must say so. That
   * is the whole trade: a stale rack label is visibly wrong, the reader guards
   * downrank it, and the audit row records what it was — a wiped one is gone,
   * the count still reads healthy, and nobody on the floor knows where to stand.
   * Reporting is what makes "recoverable" true rather than aspirational.
   *
   * NOT mutually exclusive with `syncedItemIds`: the item IS in both, because
   * the write happened and only the rack half was held back.
   */
  rackPreservedItemIds: string[];
  /**
   * The rack half was written and the CRATE half was deliberately NOT — the
   * derivation would have CLEARED a crate a human recorded, and nobody was
   * shown that erasure, so the recorded pair was kept exactly as it stood.
   *
   * ═══ THE OTHER FAIL-SAFE BUCKET — MAUS I, 2026-08-17 ═══
   *
   * Reached by every caller that cannot put the crate question in front of a
   * human — bulk Set rack, a write-off drain, an old client, a forged body —
   * and by a race where the gate predicted a split (and so asked nothing) and
   * the stock then resolved to one plain rack anyway. For a label-only crate
   * (the common case in this warehouse: 113 of 124 books, one crate row) the
   * label IS the crate, so clearing it unasked is not tidying, it is data loss.
   *
   * WHICH MEANS THE LABEL MAY NOW BE STALE, and every caller must say so —
   * the same trade as `rackPreservedItemIds`, for the same reason. A caller
   * that CAN ask (the placement dialogs, the mobile sheet) will have asked, the
   * gate will have granted `crateClearAcknowledged`, and the clear happens; this
   * bucket is for everyone else.
   *
   * NOT mutually exclusive with `syncedItemIds`, and never for a book that
   * recorded no crate (nothing was withheld).
   */
  cratePreservedItemIds: string[];
}

/** The columns list() and listByIdsForExport read. One constant, so the two
 *  cannot drift (loaders/inventory-list.ts keeps its own verbatim copy). */
const INVENTORY_LIST_COLUMNS =
  'id, sku, barcode, model_number, name, description, status, quantity_on_hand, reorder_point, reorder_quantity, unit_cost, retail_price, category_id, supplier_id, primary_location_id, warehouse_id, charter_id, tracking_type, item_type, is_rental, auto_archived, awaiting_first_receipt, custom_fields, group_id, variant_size, variant_size_system, jersey_number, variant_key, created_at, updated_at, created_by, updated_by';

/** One row of lineLabelsByIds: what a form needs to label a line that
 *  already points at an item, and what became of that item. */
export interface ItemLineLabelRow {
  id: string;
  sku: string;
  name: string;
  barcode: string | null;
  item_type: 'product' | 'book' | 'asset' | 'consumable';
  unit_cost: number | null;
  group_id: string | null;
  variant_size: string | null;
  category_id: string | null;
  status: 'active' | 'archived' | 'discontinued';
  /** Set when the item was deleted (it can no longer go on a PO). */
  deleted_at: string | null;
  is_rental: boolean;
  /** A kit's pre-assembled stock (it can never go on a PO). */
  is_bundle: boolean;
}

/** searchForPicker: the most rows each of its reads returns (the matches, the
 *  name/SKU prefix read, the word read) for one search. */
export const PICKER_RANK_WINDOW = 200;
/** searchForPicker: rows returned when the caller names no limit. */
export const PICKER_DEFAULT_LIMIT = 20;
/** searchForPicker: the most words of one search matched separately. */
const PICKER_MAX_WORDS = 6;
/** searchForPicker: the most rows the exact SKU/barcode lookup reads. */
const PICKER_EXACT_LIMIT = 10;

/** What a picker row renders, plus what ranking reads (model_number) and what
 *  the viewer-grant filter reads (category_id). The warehouse name is a join
 *  in the same request, not another round trip. */
const ITEM_PICKER_COLUMNS =
  'id, sku, name, barcode, model_number, item_type, quantity_on_hand, awaiting_first_receipt, category_id, warehouse:warehouses!warehouse_id (name)';

/** Filters searchForPicker honours. Each means what it means in list(). */
export interface ItemPickerSearchFilters {
  q: string;
  itemType?: ItemListFilters['itemType'];
  itemTypes?: ItemListFilters['itemTypes'];
  excludeBundles?: boolean;
  orderCatalogVisibleOnly?: boolean;
  status?: ItemListFilters['status'];
  expected?: ItemListFilters['expected'];
  isbnVariants?: string[];
  warehouseId?: string | null;
  /** Rows returned, 1 to PICKER_RANK_WINDOW. Default PICKER_DEFAULT_LIMIT. */
  limit?: number;
}

/** One row of searchForPicker, best match first. */
export interface ItemPickerRow {
  id: string;
  sku: string;
  name: string;
  barcode: string | null;
  item_type: 'product' | 'book' | 'asset' | 'consumable';
  quantity_on_hand: number;
  /** Created from a purchase order and never received (0277). */
  awaiting_first_receipt: boolean;
  /** The warehouse this item row belongs to (null for an org-level item), so
   *  two rows of one SKU in different warehouses can be told apart. */
  warehouse_name: string | null;
  /** Why it ranked where it did (see rankItemMatches). */
  match: ItemMatchTier;
}

/**
 * The codes an exact SKU/barcode lookup asks for: the search as typed, upper
 * and lower case (SKUs are usually stored in one case and typed in the
 * other), plus `extra` (the other ISBN form of a typed ISBN, which is only
 * ever a barcode). Double quotes and backslashes are dropped because each
 * value is quoted inside the filter string.
 */
function exactCodeCandidates(term: string, extra: readonly string[] = []): string[] {
  const values = [term, term.toUpperCase(), term.toLowerCase(), ...extra]
    .map((v) => v.replace(/["\\]/g, '').trim())
    .filter((v) => v.length > 0);
  return [...new Set(values)];
}

/**
 * The search as the body of a LIKE pattern for searchForPicker's prefix and
 * word reads: whitespace collapsed, and every character the filter string
 * cannot carry unquoted or LIKE would read as its own syntax (, ( ) % * " \)
 * turned into `_`, which matches any one character. So "Pen (blue)" still
 * reads the item named exactly that, and a leading double quote cannot open a
 * quoted filter value. A wildcard only widens the read; the ranker compares
 * the literal text, and the reads also carry every word's clause, so they
 * never return a row the matches would not.
 */
function pickerLikeBody(search: string): string {
  return search
    .trim()
    .slice(0, 120)
    .replace(/\s+/g, ' ')
    .replace(/[,()%*"\\]/g, '_');
}

/** One row of listByIdsForExport: list()'s item row without the placement
 *  columns list() derives from holdings. */
export interface InventoryExportItemRow {
  id: string;
  sku: string;
  barcode: string | null;
  model_number: string | null;
  name: string;
  description: string | null;
  status: 'active' | 'archived' | 'discontinued';
  quantity_on_hand: number;
  reorder_point: number;
  reorder_quantity: number;
  unit_cost: number;
  retail_price: number;
  category_id: string | null;
  supplier_id: string | null;
  primary_location_id: string | null;
  warehouse_id: string | null;
  charter_id: string | null;
  tracking_type: 'none' | 'lot' | 'serial' | 'serial_optional';
  item_type: 'product' | 'book' | 'asset' | 'consumable';
  is_rental: boolean;
  auto_archived: boolean;
  awaiting_first_receipt: boolean;
  custom_fields: Record<string, unknown>;
  group_id: string | null;
  variant_size: string | null;
  variant_size_system: string | null;
  jersey_number: string | null;
  variant_key: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

/** The reads of an items export: see InventoryService.exportReader. */
export interface InventoryExportReader {
  /** Up to one page in the list's own order, with the exact size of the view. */
  firstInSortOrder(): Promise<{ items: InventoryExportItemRow[]; total: number }>;
  /** One page in id order after `after` (null: from the start); `next` is null on the last page. */
  pageById(after: string | null): Promise<{ items: InventoryExportItemRow[]; next: string | null }>;
  /**
   * The ids of the view in the list's own order (the caller's sort, then id),
   * read as light pages with the caller's own client. It plans an ORDER only:
   * which rows the file holds is decided by the id walk, never by this list.
   * `onlyIds` keeps just those ids and stops once all are found; the walk
   * never reads past `maxPages` pages.
   */
  orderPlan(opts?: { onlyIds?: ReadonlySet<string>; maxPages?: number }): Promise<string[]>;
}

/**
 * A viewer's category grants (up to 10,000; B90) are a DEFENSIVE filter: RLS already
 * enforces them. In a URL they stack onto everything else the query carries
 * (the warehouse list, chip filters, an id batch), so they only go in the URL
 * while they are this short (~30 uuids); past that the rows are filtered
 * after the read instead, which keeps the same defence without the length.
 */
const GRANTS_IN_URL_MAX_CHARS = 1_200;

function grantsFitInUrl(grants: ReadonlySet<string>): boolean {
  let chars = 0;
  for (const id of grants) {
    chars += encodedInValueLength(id) + 3;
    if (chars > GRANTS_IN_URL_MAX_CHARS) return false;
  }
  return true;
}

/** Keep only rows in a granted category (a null category is not granted),
 *  exactly what `.in('category_id', grants)` keeps. */
function keepGranted<Row extends { category_id: string | null }>(
  rows: Row[],
  grants: ReadonlySet<string> | null,
): Row[] {
  if (grants === null) return rows;
  return rows.filter((r) => r.category_id !== null && grants.has(r.category_id));
}

/** The light columns a group-aware page is planned from (listPlanRows):
 *  what sortInstantRows and runAwarePages read, the value footer, a
 *  viewer's grants, and the reorder point PlanRow has always carried (the
 *  low-stock rule itself runs in the database: is_low_stock, 0470). */
const PLAN_ROW_COLUMNS =
  'id, sku, name, group_id, quantity_on_hand, unit_cost, reorder_point, category_id, status, created_at, updated_at';

/**
 * Every key of ItemListFilters, sorted into the ones that choose which
 * records a list shows ('row_filter': applyContentFilters or the list's
 * scope reads it, and buildItemListValueFilters hands it to the value total)
 * and the ones that do not ('not_a_row_filter': paging, sorting, the planned
 * totals a caller already has, the opt-in holdings read). `satisfies` makes a
 * key added to ItemListFilters a type error until it is sorted here, and
 * inventory.list-value-filters.test.ts holds every 'row_filter' key to
 * changing what the builder sends, so a filter cannot silently be left out of
 * the value footer.
 */
export const ITEM_LIST_FILTER_KEYS = {
  plannedTotals: 'not_a_row_filter',
  q: 'row_filter',
  barcode: 'row_filter',
  rack: 'row_filter',
  status: 'row_filter',
  categoryId: 'row_filter',
  categoryIds: 'row_filter',
  locationId: 'row_filter',
  locationIds: 'row_filter',
  supplierId: 'row_filter',
  supplierIds: 'row_filter',
  charterIds: 'row_filter',
  warehouseId: 'row_filter',
  ids: 'row_filter',
  withElsewhere: 'not_a_row_filter',
  itemType: 'row_filter',
  itemTypes: 'row_filter',
  excludeBundles: 'row_filter',
  orderCatalogVisibleOnly: 'row_filter',
  lowStock: 'row_filter',
  outOfStock: 'row_filter',
  hasUnitCost: 'row_filter',
  cursor: 'not_a_row_filter',
  limit: 'not_a_row_filter',
  offset: 'not_a_row_filter',
  sort: 'not_a_row_filter',
  createdSince: 'row_filter',
  createdUntil: 'row_filter',
  updatedSince: 'row_filter',
  updatedUntil: 'row_filter',
  rentalsOnly: 'row_filter',
  autoArchived: 'row_filter',
  expected: 'row_filter',
  isbnVariants: 'row_filter',
} as const satisfies Record<keyof ItemListFilters, 'row_filter' | 'not_a_row_filter'>;

/**
 * What inventory_list_value (migration 0470) reads: the list's filters,
 * normalized, with the caller's scope. An absent key adds no condition; the
 * migration's header says what each key means in SQL.
 */
export interface ItemListValueFilters {
  warehouse_ids?: string[];
  category_grants?: string[];
  status?: string;
  auto_archived?: boolean;
  awaiting_first_receipt?: boolean;
  search?: string;
  search_isbn_variants?: string[];
  barcode?: string;
  rack?: { number: string; row: string | null; label: string; keys: 'item' | 'book' | 'by_type' };
  category_ids?: string[];
  location_ids?: string[];
  supplier_ids?: string[];
  charter_ids?: string[];
  charter_generic?: boolean;
  out_of_stock?: boolean;
  has_unit_cost?: boolean;
  low_stock?: boolean;
  item_types?: string[];
  exclude_bundles?: boolean;
  order_catalog_visible?: boolean;
  is_rental?: boolean;
  created_since?: string;
  created_until?: string;
  updated_since?: string;
  updated_until?: string;
  ids?: string[];
}

/** inventory_list_value's limits, checked here first so a filter past them
 *  is a validation error before any request, never a failed total. */
const VALUE_FILTER_MAX_IDS = 1000;
const VALUE_FILTER_MAX_ITEM_TYPES = 10;
const VALUE_FILTER_MAX_ISBN_VARIANTS = 20;
const VALUE_FILTER_MAX_BARCODE_CHARS = 4096;

function valueFilterIds(ids: readonly string[]): string[] {
  if (ids.length > VALUE_FILTER_MAX_IDS) {
    throw new ServiceError(
      'validation_error',
      `Filter by at most ${VALUE_FILTER_MAX_IDS} values of one kind at once.`,
    );
  }
  return [...ids];
}

/**
 * The value footer's filters: the same normalized filters, from the same
 * helpers, as the page request applyContentFilters builds, plus the list's
 * scope (the caller's readable warehouses, or the warehouse a manager chose,
 * and a viewer's category grants). Pure: one line here per line there, in
 * the same order, so a reader can hold the two side by side.
 */
export function buildItemListValueFilters(
  filters: ItemListFilters,
  scope: {
    access: { hasAllAccess: boolean; readableIds: readonly string[] };
    categoryGrants: readonly string[] | null;
  },
): ItemListValueFilters {
  const out: ItemListValueFilters = {};
  if (!scope.access.hasAllAccess) {
    out.warehouse_ids = valueFilterIds(scope.access.readableIds);
  } else if (filters.warehouseId) {
    out.warehouse_ids = [filters.warehouseId];
  }
  if (scope.categoryGrants !== null) {
    out.category_grants = valueFilterIds(scope.categoryGrants);
  }

  if (!filters.status || filters.status === 'active') {
    out.status = 'active';
  } else if (filters.status !== 'all') {
    out.status = filters.status;
  }
  if (filters.autoArchived) out.auto_archived = true;
  if (filters.expected !== 'any') out.awaiting_first_receipt = filters.expected === true;

  if (filters.q && filters.q.trim()) {
    const term = itemSearchTerm(filters.q);
    if (term) {
      out.search = term;
      const variants = itemSearchIsbnVariants(filters.isbnVariants);
      if (variants.length > VALUE_FILTER_MAX_ISBN_VARIANTS) {
        throw new ServiceError(
          'validation_error',
          `Search at most ${VALUE_FILTER_MAX_ISBN_VARIANTS} ISBN forms at once.`,
        );
      }
      if (variants.length > 0) out.search_isbn_variants = variants;
    }
  }
  if (filters.barcode && filters.barcode.trim()) {
    const barcode = filters.barcode.trim();
    if (barcode.length > VALUE_FILTER_MAX_BARCODE_CHARS) {
      throw new ServiceError('validation_error', 'That barcode is too long to search for.');
    }
    out.barcode = barcode;
  }
  if (filters.rack && filters.rack.trim()) {
    const rack = rackFilterParts(filters.rack, filters.itemType);
    if (rack) out.rack = rack;
  }
  if (filters.categoryIds && filters.categoryIds.length > 0) {
    out.category_ids = valueFilterIds(filters.categoryIds);
  } else if (filters.categoryId) {
    out.category_ids = [filters.categoryId];
  }
  if (filters.locationIds && filters.locationIds.length > 0) {
    out.location_ids = valueFilterIds(filters.locationIds);
  } else if (filters.locationId) {
    out.location_ids = [filters.locationId];
  }
  if (filters.supplierIds && filters.supplierIds.length > 0) {
    out.supplier_ids = valueFilterIds(filters.supplierIds);
  } else if (filters.supplierId) {
    out.supplier_ids = [filters.supplierId];
  }
  if (filters.charterIds && filters.charterIds.length > 0) {
    const includesGeneric = filters.charterIds.includes('generic');
    const realIds = filters.charterIds.filter((id) => id !== 'generic' && CHARTER_ID_RE.test(id));
    if (includesGeneric) out.charter_generic = true;
    if (realIds.length > 0) out.charter_ids = valueFilterIds(realIds);
  }
  if (filters.outOfStock) out.out_of_stock = true;
  if (filters.hasUnitCost) out.has_unit_cost = true;
  if (filters.lowStock) out.low_stock = true;

  if (filters.itemTypes && filters.itemTypes.length > 0) {
    if (filters.itemTypes.length > VALUE_FILTER_MAX_ITEM_TYPES) {
      throw new ServiceError(
        'validation_error',
        `Filter by at most ${VALUE_FILTER_MAX_ITEM_TYPES} item types.`,
      );
    }
    out.item_types = [...filters.itemTypes];
  } else if (filters.itemType === undefined) {
    out.item_types = ['product'];
  } else if (filters.itemType !== 'all') {
    // String(): applyContentFilters sends the value as text whatever it is
    // (a null arrives as the text 'null' and matches nothing).
    out.item_types = [String(filters.itemType)];
  }

  if (filters.excludeBundles) out.exclude_bundles = true;
  if (filters.orderCatalogVisibleOnly) out.order_catalog_visible = true;
  out.is_rental = filters.rentalsOnly === true;

  if (filters.createdSince) out.created_since = filters.createdSince;
  if (filters.createdUntil) out.created_until = filters.createdUntil;
  if (filters.updatedSince) out.updated_since = filters.updatedSince;
  if (filters.updatedUntil) out.updated_until = filters.updatedUntil;

  if (filters.ids && filters.ids.length > 0) {
    out.ids = valueFilterIds(filters.ids);
  }
  return out;
}

export interface PlanRow {
  id: string;
  sku: string;
  name: string;
  group_id: string | null;
  quantity_on_hand: number;
  unit_cost: number;
  reorder_point: number;
  category_id: string | null;
  status: 'active' | 'archived' | 'discontinued';
  created_at: string;
  updated_at: string;
}

/**
 * The inserted rows whose SKU matches no requested one, when a requested
 * quantity above 0 found no row: those rows may carry that quantity, which
 * cannot be matched, so they are reported as not opened. Empty when every
 * stocked SKU came back (a row that matches nothing then asked for nothing).
 */
function unmatchedRowIds(
  inserted: ReadonlyArray<{ id: string; sku: string }>,
  requestedBySku: ReadonlyMap<string, number>,
): string[] {
  const returned = new Set(inserted.map((r) => r.sku));
  const lost = [...requestedBySku].some(([sku, q]) => q > 0 && !returned.has(sku));
  return lost ? inserted.filter((r) => !requestedBySku.has(r.sku)).map((r) => r.id) : [];
}

/**
 * True when the rows an insert handed back cannot account for the quantities
 * asked for: a different number of rows than were sent, or a stocked SKU with
 * no row and no unmatched row left to count it. Only when some quantity is
 * above 0; the caller then opens nothing and says the quantities could not be
 * confirmed (openingUnconfirmedError).
 */
function openingRowsUnaccounted(
  inserted: ReadonlyArray<{ id: string; sku: string }>,
  sent: number,
  requestedBySku: ReadonlyMap<string, number>,
): boolean {
  if (![...requestedBySku.values()].some((q) => q > 0)) return false;
  if (inserted.length !== sent) return true;
  const returned = new Set(inserted.map((r) => r.sku));
  const lost = [...requestedBySku].some(([sku, q]) => q > 0 && !returned.has(sku));
  return lost && unmatchedRowIds(inserted, requestedBySku).length === 0;
}

/** A row's variant values as the Sports rules read them (assertVariantChangeAllowed). */
interface VariantRuleValues {
  size: string | null;
  sizeSystem: string | null;
  jerseyNumber: string | null;
}

export class InventoryService {
  constructor(private readonly ctx: ServiceContext) {}

  /**
   * Per-INSTANCE memo for `resolveTrackingProfile`. A service instance is built
   * per request (`forCurrentUser()`), and `po-imports` deliberately builds ONE
   * and loops `create()` over every import line — without this each line paid
   * one or two `categories` reads for the same handful of category ids. A
   * category's tracking policy cannot change inside a request, so a hit is
   * always sound. Never share an instance across requests.
   */
  private readonly trackingProfiles: TrackingProfileCache = new Map();

  static async forCurrentUser() {
    return new InventoryService(await withContext());
  }

  /**
   * Validate the item's custom_fields against the org's ACTIVE custom field
   * definitions (the per-org registry from migration 0159). Authoritative
   * server-side gate — the item form runs the same pure validator for instant
   * feedback, but a crafted payload can't store a value that violates a
   * definition. Only DEFINED keys are checked; reserved/hardcoded keys
   * (rack number/row, size, author, etc.) and any stray keys are left untouched, so this
   * never breaks existing data. A no-definitions org is a cheap no-op (one
   * RLS-scoped read returning zero rows).
   */
  private async assertCustomFieldsValid(
    customFields: Record<string, unknown> | null | undefined,
  ): Promise<void> {
    if (!customFields || Object.keys(customFields).length === 0) return;
    const defs = await new CustomFieldsService(this.ctx).listDefinitions('item');
    if (defs.length === 0) return;
    const result = validateCustomFields(defs, customFields);
    if (!result.ok) throw new ServiceError('validation_error', result.error);
  }

  /**
   * The viewer's category grants for the defensive list filter, started early
   * by its callers. null for every other role (no read) and for a viewer with
   * no grants (unrestricted). A failed read rejects; callers catch it and
   * leave visibility to RLS, as before. The rejection is marked observed here
   * because a caller may return (no warehouse access) before awaiting it.
   */
  private viewerCategoryGrants(): Promise<Set<string> | null> {
    if (this.ctx.role !== 'viewer') return Promise.resolve(null);
    const read = new UserCategoriesService(this.ctx).getGrantedCategoryIdsForViewer(this.ctx.userId);
    read.catch(() => {});
    return read;
  }

  /**
   * Every filter of a list() view except its scope: status, auto-archived,
   * expected, search, barcode, rack, category, location, supplier, charter,
   * stock, unit cost, item type, bundles, rentals, dates and ids. list()'s
   * main query and the skinny scans of the whole view (its value footer, and
   * the plan of a staff member's group-aware page) all take them from here, so
   * the three can never disagree (PR #364 review: the scans had missed rack,
   * unit cost and ids). The scope (the caller's warehouses, a viewer's grants)
   * is each caller's; PostgREST ANDs every filter, so the order is free.
   */
  private applyContentFilters(query: any, filters: ItemListFilters): any {
    if (!filters.status || filters.status === 'active') {
      query = query.eq('status', 'active');
    } else if (filters.status !== 'all') {
      query = query.eq('status', filters.status);
    }
    if (filters.autoArchived) {
      query = query.eq('auto_archived', true);
    }
    // Expected-items visibility (mig 0277): default = hide phantoms
    // awaiting their first receipt; expected=true = ONLY them (the
    // "Expected" chip view); expected='any' = no predicate (PO pickers /
    // ids-narrowed exports / AI search — see the ItemListFilters doc).
    // Column is NOT NULL so eq() is total.
    if (filters.expected !== 'any') {
      query = query.eq('awaiting_first_receipt', filters.expected === true);
    }

    if (filters.q && filters.q.trim()) {
      const clause = buildItemSearchClause(filters.q, filters.isbnVariants);
      if (clause) query = query.or(clause);
    }
    if (filters.barcode && filters.barcode.trim()) {
      query = query.eq('barcode', filters.barcode.trim());
    }
    if (filters.rack && filters.rack.trim()) {
      // Books use the legacy book_rack_* keys; everything else the neutral
      // rack_* keys. buildRackFilterClause owns the split, the sanitization and
      // the legacy-composite tolerance — see its doc comment.
      const clause = buildRackFilterClause(filters.rack, filters.itemType);
      if (clause.kind === 'eq') query = query.filter(clause.column, 'eq', clause.value);
      else if (clause.kind === 'or') query = query.or(clause.expr);
    }
    // Multi-select takes precedence; fall back to legacy single-id when
    // the array is empty/missing so AI tools and any prior caller keep
    // working unchanged.
    if (filters.categoryIds && filters.categoryIds.length > 0) {
      query = query.in('category_id', filters.categoryIds);
    } else if (filters.categoryId) {
      query = query.eq('category_id', filters.categoryId);
    }
    if (filters.locationIds && filters.locationIds.length > 0) {
      query = query.in('primary_location_id', filters.locationIds);
    } else if (filters.locationId) {
      query = query.eq('primary_location_id', filters.locationId);
    }
    if (filters.supplierIds && filters.supplierIds.length > 0) {
      query = query.in('supplier_id', filters.supplierIds);
    } else if (filters.supplierId) {
      query = query.eq('supplier_id', filters.supplierId);
    }
    // Charter filter — UUID list filters charter_id IN (...) and the
    // sentinel 'generic' translates to charter_id IS NULL (items that
    // any charter can pull from). When BOTH are present we OR them so
    // a user can pick "Generic + Acme" together.
    if (filters.charterIds && filters.charterIds.length > 0) {
      const includesGeneric = filters.charterIds.includes('generic');
      const realIds = filters.charterIds.filter((id) => id !== 'generic' && CHARTER_ID_RE.test(id));
      if (includesGeneric && realIds.length > 0) {
        const list = realIds.map((id) => `"${id}"`).join(',');
        query = query.or(`charter_id.is.null,charter_id.in.(${list})`);
      } else if (includesGeneric) {
        query = query.is('charter_id', null);
      } else if (realIds.length > 0) {
        query = query.in('charter_id', realIds);
      }
    }
    if (filters.outOfStock) query = query.lte('quantity_on_hand', 0);
    if (filters.hasUnitCost) {
      // Exclude rows where unit_cost is NULL or 0. Used by AI cost-
      // ranking so "cheapest" doesn't surface the (typically large)
      // pool of items whose cost just hasn't been recorded yet.
      query = query.gt('unit_cost', 0);
    }
    // Low stock is the computed field is_low_stock (migration 0470), so the
    // database applies the whole rule and the page, its exact count and every
    // scan of the view describe the same set:
    //   - qty <= 0                          → critical whatever the reorder point
    //   - reorder_point > 0 and qty <= it   → at or under the reorder line
    // Out counts as low so ?stock=low matches the dashboard's low-stock alert
    // (lowStock + outOfStock).
    if (filters.lowStock) {
      query = query.eq('is_low_stock', true);
    }

    // item_type defaults to 'product' so the legacy /dashboard/inventory tab
    // doesn't accidentally show books/assets. Pass 'all' to disable, or
    // itemTypes for a multi-type set (which wins when present).
    if (filters.itemTypes && filters.itemTypes.length > 0) {
      // in-list-bound: item types are a fixed enum of four values
      query = query.in('item_type', filters.itemTypes);
    } else if (filters.itemType === undefined) {
      query = query.eq('item_type', 'product');
    } else if (filters.itemType !== 'all') {
      query = query.eq('item_type', filters.itemType);
    }

    // Bundles are containers, not pickable stock. Only callers that say so
    // (the order add-items picker, matching loadCatalogItems) drop them.
    if (filters.excludeBundles) {
      query = query.or('is_bundle.is.null,is_bundle.eq.false');
    }
    // Ordering visibility (0413): only the records Place an Order offers.
    if (filters.orderCatalogVisibleOnly) {
      query = query.eq('order_catalog_visible', true);
    }

    // Rentals (circulating assets like canopies) are a separate
    // inventory class. Every regular surface (this list method is
    // used by /dashboard/inventory, /dashboard/books, the orders
    // picker, AI search, etc.) leaves rentalsOnly undefined, which
    // means is_rental=false — rental items never leak in. Only
    // /dashboard/rentals/items passes rentalsOnly: true, and gets
    // ONLY rentals, so its page size and total count rentals.
    // `is_rental` is NOT NULL (0131), so the equality is total.
    query = query.eq('is_rental', filters.rentalsOnly === true);

    if (filters.createdSince) query = query.gte('created_at', filters.createdSince);
    if (filters.createdUntil) query = query.lt('created_at', filters.createdUntil);
    if (filters.updatedSince) query = query.gte('updated_at', filters.updatedSince);
    if (filters.updatedUntil) query = query.lt('updated_at', filters.updatedUntil);

    // Narrowing to given records (a planned page, an 'export selected'). It
    // sits ON TOP of the caller's warehouse scope, so ids only ever subtract.
    if (filters.ids && filters.ids.length > 0) {
      // in-list-bound: list() and listPlanRows refuse past IN_FILTER_MAX_VALUES ids
      query = query.in('id', filters.ids);
    }
    return query;
  }

  /**
   * One window of the skinny scan of the WHOLE filtered view: list()'s
   * warehouse scope and every one of its filters (applyContentFilters),
   * selecting only `columns`, ordered by id so the windows never overlap.
   * listPlanRows plans a group-aware page from it (list() asks the database
   * for its value total instead: inventory_list_value). `narrow` adds a
   * filter the caller needs (a viewer's category grants); `count` asks for
   * the view's size with the window.
   */
  private filteredScanPage(
    filters: ItemListFilters,
    access: { hasAllAccess: boolean; readableIds: string[] },
    columns: string,
    from: number,
    to: number,
    opts: {
      narrow?: (q: any) => any;
      count?: 'exact';
      /** Read in this column's order first (the list's own sort), id breaking ties. */
      sort?: { col: string; asc: boolean };
      /** Only rows whose id is after this one (the export's keyset pages). */
      afterId?: string;
    } = {},
  ) {
    let sumQuery = this.ctx.supabase
      .from('inventory_items')
      .select(columns, ...(opts.count ? [{ count: opts.count }] : []))
      .eq('organization_id', this.ctx.organizationId)
      .is('deleted_at', null);
    if (!access.hasAllAccess) {
      if (access.readableIds.length === 0) {
        // Same early-return logic as the main query path above. We
        // already returned earlier in this case; keep this guard for
        // safety if the access guard moves.
      } else {
        // in-list-bound: the caller's readable warehouses (an org's handful of sites)
        sumQuery = sumQuery.in('warehouse_id', access.readableIds);
      }
    } else if (filters.warehouseId) {
      sumQuery = sumQuery.eq('warehouse_id', filters.warehouseId);
    }
    sumQuery = this.applyContentFilters(sumQuery, filters);
    if (opts.narrow) sumQuery = opts.narrow(sumQuery);
    if (opts.afterId !== undefined) sumQuery = sumQuery.gt('id', opts.afterId);
    if (opts.sort) sumQuery = sumQuery.order(opts.sort.col, { ascending: opts.sort.asc });
    // Stable sort keeps each row on exactly one page across the loop.
    return sumQuery.order('id', { ascending: true }).range(from, to);
  }

  /**
   * THE PAGED READ PAST THE WEB CAP (F11-6 step b): one page of the Items or Books list read by the database
   * function inventory_list_page (migration 0631), as the CALLER (their own client: row level security decides
   * what is counted and returned; the function is SECURITY INVOKER and only ever sees the filters built here).
   * Returns the ids of the page in order, each row's unit key, the exact row total, the mode the function
   * answered in ('units' up to its ceiling, 'plain' above) and the opaque cursor for the next page.
   *
   * The filters are the list's own, normalized by buildItemListValueFilters (the same helper the value footer
   * uses) with the caller's scope: the readable warehouses and a viewer's category grants. Nothing of the
   * cursor widens anything: scope and filters come from this call every time.
   *
   * Throws KeysetUnavailableError when the function is not in the database (the caller keeps today's fixed
   * slices) and KeysetCursorRefusedError when it refused the cursor (22023: start again from the top). NOT A
   * SNAPSHOT: a row edited between two pages can move across the cursor.
   */
  async listKeysetPage(
    filters: ItemListFilters,
    args: {
      view: KeysetView;
      sort: KeysetSort;
      cursor: string | null;
      units?: number;
      rows?: number;
    },
  ): Promise<KeysetAnswer> {
    if (!isKeysetSort(args.sort)) {
      throw new ServiceError('validation_error', 'That sort is not offered for a list this long.');
    }
    if (args.cursor !== null && (typeof args.cursor !== 'string' || args.cursor.length === 0 || args.cursor.length > KEYSET_CURSOR_MAX_CHARS)) {
      throw new KeysetCursorRefusedError('the cursor is not one this list made');
    }
    const units = Math.min(Math.max(1, Math.floor(args.units ?? KEYSET_PAGE_UNITS)), 500);
    const rows = Math.min(Math.max(1, Math.floor(args.rows ?? KEYSET_PAGE_ROWS)), 1000);
    const viewerGrantsRead = this.viewerCategoryGrants();
    const access = await getWarehouseAccess(this.ctx);
    const emptyAnswer: KeysetAnswer = { mode: 'units', ceiling: KEYSET_UNIT_CEILING, total: 0, next: null, rows: [] };
    // As listPlanRows: a member with no readable warehouse reads nothing, so the function is not asked.
    if (!access.hasAllAccess && access.readableIds.length === 0) return emptyAnswer;
    let grants: Set<string> | null = null;
    try {
      grants = await viewerGrantsRead;
    } catch {
      // As list(): the row level security policy still enforces the same visibility.
    }
    // As listPlanRows and the other reads: a non-null EMPTY grant set reads nothing (getGrantedCategoryIdsForViewer
    // answers null for a viewer with no grants at all, which is not narrowed).
    if (grants !== null && grants.size === 0) return emptyAnswer;
    const pFilters = buildItemListValueFilters(filters, { access, categoryGrants: grants ? [...grants] : null });
    const { data, error } = await (
      this.ctx.supabase as unknown as {
        rpc: (
          fn: string,
          args: Record<string, unknown>,
        ) => PromiseLike<{ data: unknown; error: { code?: string; message?: string; hint?: string } | null }>;
      }
    ).rpc('inventory_list_page', {
      p_organization_id: this.ctx.organizationId,
      p_view: args.view,
      p_filters: pFilters,
      p_sort: args.sort,
      p_cursor: args.cursor,
      p_units: units,
      p_rows: rows,
    });
    if (error) {
      if (isMissingFunctionError(error)) throw new KeysetUnavailableError();
      if (error.code === '22023') throw new KeysetCursorRefusedError();
      throw new ServiceError('internal_error', postgrestErrorText(error));
    }
    const answer = parseKeysetAnswer(data);
    if (!answer) {
      throw new ServiceError('internal_error', 'The paged list read came back in a shape that was not expected.');
    }
    return answer;
  }

  /**
   * The reads of an items export, in the caller's own view: list()'s
   * warehouse scope, a viewer's category grants and every filter of the view
   * (filteredScanPage), read with the caller's own client so the row rules
   * apply to every page. No placement, no value total: the export uses none.
   *
   *  - firstInSortOrder(): up to one page in the list's own order (the
   *    caller's sort, then id), with the exact size of the view. A view that
   *    fits one page is written in this order, as it always was.
   *  - pageById(after): one page in id order after `after`. An id is the one
   *    key no edit changes, so a record that exists for the whole walk is
   *    read exactly once whatever is edited meanwhile; a record added during
   *    the walk is in the file only if its id sorts after where the walk is.
   *    `next` is set when the DATABASE returned a full page (before a viewer's
   *    grants drop rows), which is when there may be more.
   */
  async exportReader(filters: ItemListFilters = {}): Promise<InventoryExportReader> {
    const viewerGrantsRead = this.viewerCategoryGrants();
    const access = await getWarehouseAccess(this.ctx);
    const none = !access.hasAllAccess && access.readableIds.length === 0;
    let grantsInUrl: string[] | null = null;
    let granted: Set<string> | null = null;
    let noGrants = false;
    if (!none && this.ctx.role === 'viewer') {
      try {
        const cats = await viewerGrantsRead;
        if (cats !== null) {
          if (cats.size === 0) noGrants = true;
          else {
            if (grantsFitInUrl(cats)) grantsInUrl = [...cats];
            granted = cats;
          }
        }
      } catch {
        // As list(): the DB RLS policy still enforces the same visibility.
      }
    }
    const empty = none || noGrants;
    const sort = SORT_MAP[filters.sort ?? 'updated_desc'] ?? SORT_MAP.updated_desc;
    const narrow = (q: any) =>
      grantsInUrl
        ? // in-list-bound: grantsFitInUrl keeps this under GRANTS_IN_URL_MAX_CHARS
          q.in('category_id', grantsInUrl)
        : q;
    type Page = {
      data: InventoryExportItemRow[] | null;
      error: { message: string } | null;
      count?: number | null;
      status?: number;
    };
    return {
      firstInSortOrder: async () => {
        if (empty) return { items: [], total: 0 };
        const res = (await this.filteredScanPage(
          filters,
          access,
          INVENTORY_LIST_COLUMNS,
          0,
          PAGE_SIZE - 1,
          { narrow, count: 'exact', sort },
        )) as unknown as Page;
        if (res.error) throw new ServiceError('internal_error', postgrestErrorText(res.error, res));
        return { items: keepGranted(res.data ?? [], granted), total: res.count ?? 0 };
      },
      pageById: async (after) => {
        if (empty) return { items: [], next: null };
        const res = (await this.filteredScanPage(
          filters,
          access,
          INVENTORY_LIST_COLUMNS,
          0,
          PAGE_SIZE - 1,
          { narrow, ...(after === null ? {} : { afterId: after }) },
        )) as unknown as Page;
        if (res.error) throw new ServiceError('internal_error', postgrestErrorText(res.error, res));
        const raw = res.data ?? [];
        return {
          items: keepGranted(raw, granted),
          next: raw.length >= PAGE_SIZE ? (raw[raw.length - 1] as { id: string }).id : null,
        };
      },
      orderPlan: async (opts = {}) => {
        if (empty) return [];
        const maxPages = opts.maxPages ?? 100;
        const wanted = opts.onlyIds;
        const out: string[] = [];
        let found = 0;
        for (let page = 0; page < maxPages; page++) {
          const res = (await this.filteredScanPage(
            filters,
            access,
            'id, category_id',
            page * PAGE_SIZE,
            page * PAGE_SIZE + PAGE_SIZE - 1,
            { narrow, sort },
          )) as unknown as {
            data: Array<{ id: string; category_id: string | null }> | null;
            error: { message: string } | null;
            status?: number;
          };
          if (res.error) throw new ServiceError('internal_error', postgrestErrorText(res.error, res));
          const raw = res.data ?? [];
          for (const r of keepGranted(raw, granted)) {
            if (wanted === undefined) out.push(r.id);
            else if (wanted.has(r.id)) {
              out.push(r.id);
              found++;
            }
          }
          if (raw.length < PAGE_SIZE) break;
          if (wanted !== undefined && found >= wanted.size) break;
        }
        return out;
      },
    };
  }

  /**
   * Phase 2 of the grouping brief (owner 2026-10-11): the WHOLE filtered view
   * as light rows, for planning a staff member's or viewer's page group-aware
   * (planGroupAwarePage), so a size run, a SKU family or a display group whose
   * records sort far apart is never split across their pages (the reported XS
   * alone on page 2). Same scope as list(): the caller's own client and RLS,
   * their warehouses, a viewer's category grants, list()'s own filters
   * (applyContentFilters, low stock included). The first 1000-row window
   * brings the view's size: past INSTANT_MODE_MAX_ROWS records it answers
   * null after that one request (the caller keeps fixed pages, as managers'
   * instant mode does past the same cap); the rest of the view is read in
   * parallel windows.
   */
  async listPlanRows(filters: ItemListFilters = {}): Promise<{
    rows: PlanRow[];
    total: number;
    valueOnHand: number;
  } | null> {
    // As list(): past one batch the ids would overflow the URL.
    if (filters.ids && filters.ids.length > IN_FILTER_MAX_VALUES) {
      throw new ServiceError(
        'validation_error',
        `Narrow by at most ${IN_FILTER_MAX_VALUES} item ids here; use listByIdsForExport for a larger selection.`,
      );
    }
    const viewerGrantsRead = this.viewerCategoryGrants();
    const access = await getWarehouseAccess(this.ctx);
    const empty = { rows: [] as PlanRow[], total: 0, valueOnHand: 0 };
    if (!access.hasAllAccess && access.readableIds.length === 0) return empty;
    // A viewer's category grants, as list() applies them: in the request when
    // they fit the URL, else on the rows read.
    let grantsInUrl: string[] | null = null;
    let granted: Set<string> | null = null;
    if (this.ctx.role === 'viewer') {
      try {
        const cats = await viewerGrantsRead;
        if (cats !== null) {
          if (cats.size === 0) return empty;
          if (grantsFitInUrl(cats)) grantsInUrl = [...cats];
          // Checked on the rows too, whichever way they were read: a record
          // outside the grants never plans a page.
          granted = cats;
        }
      } catch {
        // As list(): the DB RLS policy still enforces the same visibility.
      }
    }
    const window = (from: number, to: number, count?: 'exact') =>
      this.filteredScanPage(filters, access, PLAN_ROW_COLUMNS, from, to, {
        narrow: (q) =>
          grantsInUrl
            ? // in-list-bound: grantsFitInUrl keeps this under GRANTS_IN_URL_MAX_CHARS
              q.in('category_id', grantsInUrl)
            : q,
        count,
      });
    // The column list is a constant the builder cannot parse as a type.
    type Window = { data: PlanRow[] | null; error: { message: string } | null };
    const first = (await window(0, 999, 'exact')) as unknown as Window & { count: number | null };
    if (first.error) throw new ServiceError('internal_error', first.error.message);
    if (typeof first.count !== 'number') {
      throw new ServiceError('internal_error', 'The filtered view came back without its size.');
    }
    // Bigger than a plan covers: give up before reading any more of it.
    if (first.count > INSTANT_MODE_MAX_ROWS) return null;
    const rest: Array<PromiseLike<Window>> = [];
    for (let from = 1000; from < first.count; from += 1000) {
      rest.push(
        window(
          from,
          Math.min(from + 999, INSTANT_MODE_MAX_ROWS - 1),
        ) as unknown as PromiseLike<Window>,
      );
    }
    let rows: PlanRow[] = [...(first.data ?? [])];
    for (const w of await Promise.all(rest)) {
      if (w.error) throw new ServiceError('internal_error', w.error.message);
      rows.push(...(w.data ?? []));
    }
    // A record that joins the view between two windows can shift one across
    // the boundary and be read twice; a page must never show it twice. One
    // that leaves the view shifts one the other way, unread by either window:
    // the plan leaves it out until the next load, which scans the view again.
    const seen = new Set<string>();
    rows = rows.filter((r) => {
      if (seen.has(r.id)) return false;
      seen.add(r.id);
      return true;
    });
    rows = keepGranted(rows, granted);
    const valueOnHand = rows.reduce(
      (acc, r) => acc + (Number(r.quantity_on_hand) || 0) * (Number(r.unit_cost) || 0),
      0,
    );
    return { rows, total: rows.length, valueOnHand };
  }

  async list(filters: ItemListFilters = {}) {
    // Default page is 50; the hard cap is 1000 (PostgREST's max_rows) so explicit
    // high-limit callers — chiefly the inventory export, which asks for the whole
    // filtered set — aren't silently truncated to 200. (>1000-item orgs still cap
    // at 1000 here and the export discloses "first N of M"; full pagination is a
    // follow-up.)
    const limit = Math.min(filters.limit ?? 50, 1000);
    const offset = Math.max(0, filters.offset ?? 0);
    // `ids` narrows a paged, counted query, so it cannot be split across
    // requests; past one batch it would overflow the URL (414 locally, "fetch
    // failed" in production after ~7 s of retries). A selection that large
    // reads through listByIdsForExport instead.
    if (filters.ids && filters.ids.length > IN_FILTER_MAX_VALUES) {
      throw new ServiceError(
        'validation_error',
        `Narrow by at most ${IN_FILTER_MAX_VALUES} item ids here; use listByIdsForExport for a larger selection.`,
      );
    }
    // A viewer's category grants are read ALONGSIDE the warehouse access, not
    // after it: they need nothing from it. They used to be two more reads in
    // series after it (the membership row again, then the grants), two
    // serial levels only viewers paid (lab 2026-09-22: a viewer's Books page
    // arrived ~100 ms after a staff member's). See viewerCategoryGrants.
    const viewerGrantsRead = this.viewerCategoryGrants();
    // Pass our ctx so getWarehouseAccess doesn't fall through to
    // requireOrgContext() — same NEXT_REDIRECT trap that broke
    // /api/v1/items/[id]/barcode when called from an API route.
    const access = await getWarehouseAccess(this.ctx);

    const sortKey = filters.sort ?? 'updated_desc';
    const sort = SORT_MAP[sortKey] ?? SORT_MAP.updated_desc;

    let query = this.ctx.supabase
      .from('inventory_items')
      .select(
        INVENTORY_LIST_COLUMNS,
        // Exact count: pagination needs precise totals so "Page X of Y"
        // math doesn't lie, and the empty-state heuristics
        // (`inventory.total === 0`) don't false-fire on stale
        // pg_class.reltuples after a fresh import. Sub-50ms even on
        // 50k+ row tables with the existing org_id index.
        { count: 'exact' },
      )
      .eq('organization_id', this.ctx.organizationId)
      .is('deleted_at', null)
      .order(sort.col, { ascending: sort.asc })
      // Stable secondary sort so paginated rows don't shuffle when the
      // primary key has duplicates (e.g. many items with qty_on_hand=0).
      .order('id', { ascending: true })
      .range(offset, offset + limit - 1);

    // Warehouse scoping: defense against URL/API tampering. Warehouse-scoped
    // users (staff/viewer) never see items outside their assignments — even
    // if the request omits or forges warehouseId. Managers/admins may pass
    // an optional warehouseId filter; otherwise see everything.
    if (!access.hasAllAccess) {
      if (access.readableIds.length === 0) {
        return { items: [], total: 0, valueOnHand: 0, elsewhereUnavailable: false };
      }
      // in-list-bound: the caller's readable warehouses (an org's handful of sites)
      query = query.in('warehouse_id', access.readableIds);
    } else if (filters.warehouseId) {
      query = query.eq('warehouse_id', filters.warehouseId);
    }

    // Category visibility for restricted viewers (migration 0128).
    // RLS already enforces this at the row level, but applying the
    // filter here means a future RLS misconfig can't silently leak.
    //
    // Short-circuit: only viewers can be category-restricted (all other
    // roles return `null` / unrestricted from the helper anyway). Skip
    // the organization_members + user_category_assignments round-trips
    // entirely when ctx.role isn't 'viewer' — that's ~99% of list calls.
    // Wrapped in try/catch so test stubs without these tables still
    // fall through to "no filter" — production always has them.
    // Grants that are too long for the URL (see GRANTS_IN_URL_MAX_CHARS) are
    // applied to the returned rows instead.
    let grantsAfterRead: Set<string> | null = null;
    // The same grants for the value total, which takes them in its body, so
    // their length never matters there.
    let valueGrants: string[] | null = null;
    if (this.ctx.role === 'viewer') {
      try {
        const accessibleCats = await viewerGrantsRead;
        if (accessibleCats !== null) {
          if (accessibleCats.size === 0) {
            return { items: [], total: 0, valueOnHand: 0, elsewhereUnavailable: false };
          }
          valueGrants = [...accessibleCats];
          if (grantsFitInUrl(accessibleCats)) {
            // in-list-bound: grantsFitInUrl keeps this under GRANTS_IN_URL_MAX_CHARS
            query = query.in('category_id', [...accessibleCats]);
          } else {
            grantsAfterRead = accessibleCats;
          }
        }
      } catch {
        // Defense in depth: if the lookup itself crashes, fall through.
        // The DB RLS policy still enforces the same visibility, so this
        // service-layer filter is belt-and-suspenders only.
      }
    }

    // Every filter of the view, from the one place the plan scan takes them
    // too (applyContentFilters). Low stock included: the database applies it
    // (is_low_stock), so the range, the exact count and the rows are all the
    // low-stock set, and every page is full.
    query = this.applyContentFilters(query, filters);

    // The "$N on hand" footer adds up the WHOLE filtered view, not just the
    // visible page: one aggregate in the database (inventory_list_value,
    // migration 0470), asked in parallel with the page. Its filters come from
    // buildItemListValueFilters, which normalizes the same filters with the
    // same helpers as applyContentFilters, and takes the same scope (the
    // caller's warehouses, a viewer's grants). It runs as the caller
    // (SECURITY INVOKER), so row level security bounds it exactly as it
    // bounds the page. Before, this paged the whole view through 1000-row
    // windows one after another and added up here: 51 requests at 50,000
    // records.
    //
    // A planned group-aware page (Phase 2) brings the whole view's totals from
    // listPlanRows: no second read of the view for the page it already planned.
    const planned = filters.plannedTotals ?? null;
    const valueRead = planned
      ? null
      : this.ctx.supabase.rpc('inventory_list_value', {
          p_organization_id: this.ctx.organizationId,
          p_filters: buildItemListValueFilters(filters, { access, categoryGrants: valueGrants }),
        });
    const [mainRes, valueRes] = await Promise.all([query, valueRead]);
    const { data, error, count } = mainRes;
    if (error) throw new ServiceError('internal_error', error.message);

    let valueOnHand: number;
    if (planned) {
      valueOnHand = planned.valueOnHand;
    } else {
      // A failed or empty answer fails the list, as a failed window of the old
      // scan did: never a footer of 0 that is not true. numeric may arrive as
      // a number or as a numeric string.
      if (!valueRes || valueRes.error) {
        throw new ServiceError(
          'internal_error',
          valueRes?.error ? postgrestErrorText(valueRes.error, valueRes) : 'No value total came back.',
        );
      }
      const value = valueRes.data == null ? Number.NaN : Number(valueRes.data);
      if (!Number.isFinite(value)) {
        throw new ServiceError('internal_error', 'The value total came back as a non-number.');
      }
      valueOnHand = value;
    }

    const rows = keepGranted(data ?? [], grantsAfterRead);
    const totalCount = planned ? planned.total : (count ?? 0);

    // Per-item placement, derived from the ACTUAL holdings (item_stock_levels),
    // NOT the free-text bin_location label (which can go stale — an item placed
    // into rack 1-A/2-C still shows a leftover "1-C" label otherwise). We sum
    // the staging + unplaced buckets AND collect the real rack/crate location
    // names the stock sits in, so the table's RACK column shows where the stock
    // truly is.
    const ids = (rows ?? []).map((r) => (r as { id: string }).id);
    const stagedByItem = new Map<string, number>();
    const unplacedByItem = new Map<string, number>();
    const placedRacksByItem = new Map<string, string[]>();
    // Distinct rack/crate HOLDINGS per item, keyed by location_id (never
    // name) — the same grouping placeItemsOntoRackByName's
    // rackHoldingsByItem uses to decide whether a bulk Set-rack may
    // physically move an item's stock. placed_racks dedupes by NAME, so a
    // rack called "1-A" in two different warehouses collapses to one
    // entry there but must still count as 2 holdings here — the client's
    // split warning reads THIS field, not placed_racks.length.
    const rackHoldingsByItem = new Map<string, Set<string>>();
    // The SAME rows, carrying `locations.kind`. This scan already had the kind
    // in hand and dropped it; without it no list-fed surface can tell "the
    // stock is in a crate" from "the stock is on a rack", and every one of them
    // keeps printing the rack an item's custom_fields still (deliberately) name
    // after a position-less put-away. See placement-resolution.ts. Keyed by
    // location_id so two same-named racks in different warehouses stay two
    // holdings, matching rackHoldingsCount rather than placed_racks.
    const placedHoldingsByItem = new Map<string, Map<string, RackHoldingLike>>();
    // STOCK IN OTHER WAREHOUSES (0371), for callers that opt in
    // (`withElsewhere`: the Items, Books and Rentals lists). A member below
    // manager reads holdings only in their own warehouses, so the loop below
    // sees part of each item's stock. Started here, ALONGSIDE the holdings
    // read (it needs only the ids), and folded in after it: staged/unplaced
    // include the hidden buckets (so `placed_quantity` is not overstated),
    // `rackHoldingsCount` counts the hidden fine-grained placements (so the
    // bulk Set-rack split warning agrees with the server, which counts them
    // the same way), and `elsewhere_quantity` carries the hidden total for the
    // "N in other warehouses" suffix. Managers and above make no call. A
    // failed read leaves the visible figures and says so
    // (`elsewhereUnavailable`), never "nothing elsewhere".
    //
    // Every other caller (search on each keystroke, pickers, exports, AI
    // tools) throws these fields away, so it does not pay for the request: an
    // extra call on a Promise.all level is one more chance of the gateway's
    // 1-8 s stall on the critical path.
    const elsewhereRead: Promise<HiddenHoldingsRead> =
      filters.withElsewhere && ids.length > 0
        ? this.hiddenHoldingsFor(ids)
        : Promise.resolve({ ok: true, byItem: new Map() });
    if (ids.length > 0) {
      // CHUNKED + PAGED (see holdingsForItemIds). `ids` is the whole page and
      // `limit` clamps at 1000, so a 1000-item export page with more than one
      // holding apiece used to blow straight through the PostgREST row cap and
      // report staged/unplaced/placed_racks as 0 for the overflow — silently.
      //
      // FAIL-CLOSED, NOT SILENT (pattern #1 + #28): a read error degrades the
      // placement columns rather than throwing the whole page, but it is now
      // LOGGED. The old `const { data: levels }` discarded the error, so a
      // failing read and an item with no stock were indistinguishable.
      let levels: unknown[] = [];
      try {
        levels = await this.holdingsForItemIds<unknown>(
          ids,
          'item_id, location_id, quantity, locations!inner(name, kind)',
        );
      } catch (e) {
        // `internalDetail` carries the raw PostgREST text; ServiceError's public
        // `message` is sanitized for internal_error (S13) and would log nothing
        // diagnosable.
        console.error('[inventory list] placement holdings read failed — rows degrade to no placement', {
          error: e instanceof ServiceError ? (e.internalDetail ?? e.message) : String(e),
        });
      }
      // `locations` is a to-one embed → a single object at runtime; the
      // generated PostgREST types model it as an array, so cast via unknown
      // (same convention as placements() below).
      for (const lvl of levels as unknown as Array<{
        item_id: string;
        location_id: string;
        quantity: number;
        locations: { name: string; kind: string };
      }>) {
        const kind = lvl.locations?.kind;
        if (kind === 'staging') {
          stagedByItem.set(lvl.item_id, (stagedByItem.get(lvl.item_id) ?? 0) + Number(lvl.quantity));
        } else if (kind === 'unplaced') {
          unplacedByItem.set(lvl.item_id, (unplacedByItem.get(lvl.item_id) ?? 0) + Number(lvl.quantity));
        } else if (kind === 'rack' || kind === 'crate') {
          // A real placement — record the location name (dedup, an item could
          // have two levels in the same rack via different code paths).
          const arr = placedRacksByItem.get(lvl.item_id) ?? [];
          if (lvl.locations.name && !arr.includes(lvl.locations.name)) arr.push(lvl.locations.name);
          placedRacksByItem.set(lvl.item_id, arr);

          const set = rackHoldingsByItem.get(lvl.item_id) ?? new Set<string>();
          set.add(lvl.location_id);
          rackHoldingsByItem.set(lvl.item_id, set);

          const byLoc = placedHoldingsByItem.get(lvl.item_id) ?? new Map<string, RackHoldingLike>();
          const prior = byLoc.get(lvl.location_id);
          byLoc.set(lvl.location_id, {
            name: lvl.locations.name,
            quantity: (prior?.quantity ?? 0) + Number(lvl.quantity),
            kind,
          });
          placedHoldingsByItem.set(lvl.item_id, byLoc);
        }
      }
    }
    const elsewhere = await elsewhereRead;
    const hiddenByItem = elsewhere.ok ? elsewhere.byItem : new Map<string, HoldingsElsewhere>();
    const rowsWithPlacement = (rows ?? []).map((r) => {
      const id = (r as { id: string }).id;
      const hidden = hiddenByItem.get(id);
      return {
        ...(r as object),
        ...derivePlacement(
          Number((r as { quantity_on_hand: number }).quantity_on_hand),
          (stagedByItem.get(id) ?? 0) + (hidden?.staged ?? 0),
          (unplacedByItem.get(id) ?? 0) + (hidden?.unplaced ?? 0),
        ),
        // Sorted for stable display ("1-A, 2-C" not "2-C, 1-A").
        placed_racks: (placedRacksByItem.get(id) ?? []).sort((a, b) => a.localeCompare(b)),
        // Hidden fine-grained placements only (a Site in another warehouse
        // is not a rack), matching the server's split rule in
        // placeItemsOntoRackByName.
        rackHoldingsCount:
          (rackHoldingsByItem.get(id)?.size ?? 0) + (hidden?.rackLocationCount ?? 0),
        placed_holdings: [...(placedHoldingsByItem.get(id)?.values() ?? [])].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
        elsewhere_quantity: holdingsElsewhereTotal(hidden),
      };
    });

    return {
      items: rowsWithPlacement as Array<{
        id: string;
        sku: string;
        barcode: string | null;
        model_number: string | null;
        name: string;
        description: string | null;
        status: 'active' | 'archived' | 'discontinued';
        quantity_on_hand: number;
        reorder_point: number;
        // inventory_items.reorder_quantity is numeric(14,4) not null default 0,
        // same as reorder_point — never SQL NULL, so 0 is a genuine configured
        // value and must be read straight through (no `?? 0` masking a
        // missing column, see lib/inventory-export.ts).
        reorder_quantity: number;
        unit_cost: number;
        retail_price: number;
        category_id: string | null;
        supplier_id: string | null;
        primary_location_id: string | null;
        warehouse_id: string | null;
        charter_id: string | null;
        tracking_type: 'none' | 'lot' | 'serial' | 'serial_optional';
        item_type: 'product' | 'book' | 'asset' | 'consumable';
        /** True only when the SYSTEM auto-archived this item on zero
         *  stock (migration 0266) — backs the Archived view's
         *  "Auto-archived" badge + filter chip. */
        auto_archived: boolean;
        /** True while an item auto-created from an inbound PO has never
         *  received any stock (migration 0277) — hidden from default
         *  lists/ordering; shown under the "Expected" chip with a pill. */
        awaiting_first_receipt: boolean;
        custom_fields: Record<string, unknown>;
        /** Sports variant identity (0298). NULL on every ungrouped item, which
         *  is every item in every org until an opt-in link is made. Kept in
         *  lockstep with ITEM_SELECT_COLUMNS in loaders/inventory-list.ts —
         *  that list is a verbatim copy of this select, so the cached and live
         *  paths must gain columns together or the two rows drift. */
        group_id: string | null;
        variant_size: string | null;
        variant_size_system: string | null;
        jersey_number: string | null;
        variant_key: string | null;
        created_at: string;
        updated_at: string;
        staged_quantity: number;
        unplaced_quantity: number;
        placed_quantity: number;
        /** Actual rack/crate location names this item's stock sits in (from
         *  holdings), sorted. Drives the table's RACK column so it reflects
         *  real placement, not the stale bin_location label. */
        placed_racks: string[];
        /** Distinct rack/crate holdings by location_id (NOT name) — see the
         *  rackHoldingsByItem comment above. Drives the bulk Set-rack split
         *  warning; must agree with the server's move/no-move gate. */
        rackHoldingsCount: number;
        /** The same holdings as `placed_racks`, but carrying QUANTITY and
         *  `locations.kind` and deduped by location_id like rackHoldingsCount.
         *  This is the input `resolvePlacement` needs: without `kind` no
         *  consumer can apply the crate rule, and `placed_racks` (names only,
         *  name-deduped) cannot supply it. */
        placed_holdings: RackHoldingLike[];
        /** Units this item holds in warehouses the caller cannot see
         *  (item_holdings_elsewhere, 0371). 0 for managers and above, and for
         *  an item with nothing out of view. Already folded into the staged/
         *  unplaced/placed figures and rackHoldingsCount above; carried so the
         *  RACK column can say "+N in other warehouses". */
        elsewhere_quantity: number;
      }>,
      total: totalCount,
      /** True when the stock-in-other-warehouses read failed: the placement
       *  figures above then cover the caller's own warehouses only, and the
       *  page must say so rather than present them as complete. */
      elsewhereUnavailable: !elsewhere.ok,
      /** Sum of (unit_cost × quantity_on_hand) over the FULL filtered
       *  rowset (across all pages), not just the current page. Backs
       *  the "$N on hand" footer on the inventory + books list pages
       *  so the figure stays consistent with `total` (which is also
       *  org-wide) instead of changing when the user paginates. */
      valueOnHand,
    };
  }

  /**
   * The rows `list()` would return for an explicit selection of item ids, for
   * the export's "selected" scope (up to 10,000 ids). list() narrows a paged,
   * counted query, so it cannot split its `ids` across requests, and one
   * `.in()` past ~215 ids fails (414 locally, "fetch failed" in production
   * after ~7 s of retries). This reads the selection in batches through
   * fetchAllRowsByIds instead.
   *
   * Same posture as list() with `{ ids, status: 'all', expected: 'any' }`:
   * org-scoped, not deleted, not a rental, list()'s item_type defaulting,
   * warehouse-scoped for non-all-access roles, and a viewer's category grants
   * (applied to the rows; RLS enforces them as well). No placement columns:
   * the export reads none. Rows come back in list()'s default order
   * (updated_at newest first, then id), all of them unless the caller states
   * a `limit`, with `total` counting every match.
   *
   * Throws on a failed batch: an export must not silently drop rows.
   */
  async listByIdsForExport(
    ids: string[],
    opts: { itemType?: ItemListFilters['itemType']; limit?: number } = {},
  ): Promise<{ items: InventoryExportItemRow[]; total: number }> {
    if (ids.length === 0) return { items: [], total: 0 };
    const viewerGrantsRead = this.viewerCategoryGrants();
    const access = await getWarehouseAccess(this.ctx);
    if (!access.hasAllAccess && access.readableIds.length === 0) return { items: [], total: 0 };

    let grants: Set<string> | null = null;
    if (this.ctx.role === 'viewer') {
      try {
        grants = await viewerGrantsRead;
        if (grants !== null && grants.size === 0) return { items: [], total: 0 };
      } catch {
        // Defense in depth, as in list(): RLS still enforces the grants.
      }
    }

    const ctx = this.ctx;
    const rows = await fetchAllRowsByIds<InventoryExportItemRow>(ids, (batch) => (from, to) => {
      let query = ctx.supabase
        .from('inventory_items')
        .select(INVENTORY_LIST_COLUMNS)
        .eq('organization_id', ctx.organizationId)
        .in('id', batch)
        .is('deleted_at', null)
        // Rentals never reach a regular list (see list()).
        .eq('is_rental', false);
      if (!access.hasAllAccess) {
        // in-list-bound: the caller's readable warehouses (an org's handful of sites)
        query = query.in('warehouse_id', access.readableIds);
      }
      // list()'s item_type defaulting: undefined means 'product', 'all' none.
      if (opts.itemType === undefined) query = query.eq('item_type', 'product');
      else if (opts.itemType !== 'all') query = query.eq('item_type', opts.itemType);
      return query.order('id').range(from, to) as unknown as PromiseLike<{
        data: InventoryExportItemRow[] | null;
        error: { message: string } | null;
      }>;
    });
    const visible = keepGranted(rows, grants).sort(
      (a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? '') || a.id.localeCompare(b.id),
    );
    // The whole selection unless the caller states a limit (a selection is at
    // most 10,000 ids); `total` counts every match either way.
    return { items: opts.limit === undefined ? visible : visible.slice(0, opts.limit), total: visible.length };
  }

  /**
   * LABELS FOR LINES THAT ALREADY POINT AT AN ITEM. A form reopened on a
   * saved record (a draft PO, a recurring template) has to show what each
   * line is, whatever became of the item since: archived, still awaiting its
   * first receipt, a rental bought from Rentals > Items, a kit's pre-assembled
   * stock drafted before kits were refused, or DELETED. list() hides deleted
   * items and rentals, so those lines used to render blank, while the save
   * refused them by name ("... was deleted, remove it") and the buyer had to
   * guess which blank line that was.
   *
   * No lifecycle, deleted, rental or kit filter on purpose: every row comes
   * back with the flags that say what it is, and the form decides how to
   * show it. Otherwise list()'s scoping: this organization, the caller's
   * warehouses for a non-all-access role (or the optional warehouseId for
   * one with all access), a viewer's category grants (RLS enforces those as
   * well), and item_type (undefined means 'product', 'all' none; itemTypes
   * wins). inventory_items RLS lets a member read a deleted row, so this
   * shows nothing a member could not already read. Batched past the URL
   * limit; throws on a failed batch.
   */
  async lineLabelsByIds(
    ids: string[],
    opts: {
      itemType?: ItemListFilters['itemType'];
      itemTypes?: ItemListFilters['itemTypes'];
      warehouseId?: string;
    } = {},
  ): Promise<ItemLineLabelRow[]> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return [];
    const viewerGrantsRead = this.viewerCategoryGrants();
    const access = await getWarehouseAccess(this.ctx);
    if (!access.hasAllAccess && access.readableIds.length === 0) return [];

    let grants: Set<string> | null = null;
    if (this.ctx.role === 'viewer') {
      try {
        grants = await viewerGrantsRead;
        if (grants !== null && grants.size === 0) return [];
      } catch {
        // Defense in depth, as in list(): RLS still enforces the grants.
      }
    }

    const ctx = this.ctx;
    const rows = await fetchAllRowsByIds<ItemLineLabelRow>(unique, (batch) => (from, to) => {
      let query = ctx.supabase
        .from('inventory_items')
        .select(
          'id, sku, name, barcode, item_type, unit_cost, group_id, variant_size, category_id, status, deleted_at, is_rental, is_bundle',
        )
        .eq('organization_id', ctx.organizationId)
        .in('id', batch);
      if (!access.hasAllAccess) {
        // in-list-bound: the caller's readable warehouses (an org's handful of sites)
        query = query.in('warehouse_id', access.readableIds);
      } else if (opts.warehouseId) {
        query = query.eq('warehouse_id', opts.warehouseId);
      }
      if (opts.itemTypes && opts.itemTypes.length > 0) {
        // in-list-bound: item types are a fixed enum of four values
        query = query.in('item_type', opts.itemTypes);
      } else if (opts.itemType === undefined) {
        query = query.eq('item_type', 'product');
      } else if (opts.itemType !== 'all') {
        query = query.eq('item_type', opts.itemType);
      }
      return query.order('id').range(from, to) as unknown as PromiseLike<{
        data: ItemLineLabelRow[] | null;
        error: { message: string } | null;
      }>;
    });
    return keepGranted(rows, grants);
  }

  /**
   * SEARCH-AS-YOU-TYPE FOR A PICKER, BEST MATCH FIRST. Backs
   * `/api/items/search?rank=relevance` (the bundle component picker).
   *
   * list() is a list page: it sorts by a column, counts the value of every
   * match, and reads every row's holdings for its placement columns, which a
   * picker throws away. Here, one level of requests after the access check:
   *
   *   - the matches, name order, at most PICKER_RANK_WINDOW, with the exact
   *     count (so the picker can say "20 of 143");
   *   - beside it, for a one-word search, an exact SKU/barcode lookup of at
   *     most PICKER_EXACT_LIMIT rows, so the item whose code was typed or
   *     scanned is found even when more than PICKER_RANK_WINDOW rows match;
   *   - and two reads of the next tiers, name order, at most
   *     PICKER_RANK_WINDOW each: a name or SKU that starts with the search,
   *     and a word in the name that does. The matches window is the first
   *     rows in NAME order, so for a broad search ("pen", "math") the items
   *     that start with it sort past it, behind "Appendix..." and "Everyday
   *     Mathematics"; these reads bring them anyway. Both carry every word's
   *     clause, so each is a subset of the matches and `total` still counts
   *     every row returned.
   *
   * Then rankItemMatches puts them in relevance order and the first `limit`
   * go back. No holdings, no value sum, no images. A manager or above skips
   * the warehouse read too (roleSeesEveryWarehouse): their access is decided
   * by role.
   *
   * Matching: each word of the search must match name, SKU, barcode or model
   * number (list()'s one-phrase clause per word, ANDed), so "red pen" finds
   * "Pen, red". A one-word search is exactly list()'s clause.
   *
   * Scoping mirrors list() line for line (the established pattern in this
   * file, like countExpected): organization, not deleted, the caller's
   * warehouses (or the optional warehouseId for all-access), a viewer's
   * category grants, status (default active), awaiting_first_receipt
   * (default excluded; 'any' = no predicate), item_type (undefined =
   * product, 'all' = none, itemTypes wins), kits when excludeBundles, and
   * never a rental. Every request carries the same scope, so no extra read
   * can widen what the caller sees.
   *
   * ISBN forms (`isbnVariants`, from the route's isbn=1) count only when the
   * search IS an ISBN (isIsbnSearch), and only as barcodes.
   */
  async searchForPicker(
    filters: ItemPickerSearchFilters,
  ): Promise<{ items: ItemPickerRow[]; total: number }> {
    const none = { items: [] as ItemPickerRow[], total: 0 };
    const limit = Math.min(
      PICKER_RANK_WINDOW,
      Math.max(1, Math.floor(filters.limit ?? PICKER_DEFAULT_LIMIT) || PICKER_DEFAULT_LIMIT),
    );
    // buildItemSearchClause's sanitizing, applied once up front so the words
    // and the exact codes are cut from the same text.
    const term = filters.q
      .trim()
      .slice(0, 120)
      .replace(/[,()%*]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (term.length < 2) return none;
    const words = [...new Set(term.split(' '))].slice(0, PICKER_MAX_WORDS);
    const oneWord = words.length === 1;
    // An ISBN is one word, and its other form only means something when the
    // search is an ISBN. isbnVariants() keeps the digits of whatever it is
    // given, so without isIsbnSearch the SKU "ABC1234567890" would bring in
    // the unrelated item whose barcode is "1234567890" and rank it exact.
    const isbnVariants = oneWord && isIsbnSearch(term) ? (filters.isbnVariants ?? []) : [];

    const viewerGrantsRead = this.viewerCategoryGrants();
    const access = roleSeesEveryWarehouse(this.ctx.role)
      ? null
      : await getWarehouseAccess(this.ctx);
    if (access?.unreadable) {
      // A failed assignments or membership read is not "no warehouses".
      // Answering it with an empty list made the picker say "No items match"
      // when the search had failed; this way it shows its error and Try
      // again. Access stays denied either way: nothing is read.
      throw new ServiceError('internal_error', 'Warehouse access could not be read');
    }
    if (access && !access.hasAllAccess && access.readableIds.length === 0) return none;

    let grantsInUrl: string[] | null = null;
    let grantsAfterRead: Set<string> | null = null;
    if (this.ctx.role === 'viewer') {
      try {
        const granted = await viewerGrantsRead;
        if (granted !== null) {
          if (granted.size === 0) return none;
          if (grantsFitInUrl(granted)) grantsInUrl = [...granted];
          else grantsAfterRead = granted;
        }
      } catch {
        // Defense in depth, as in list(): RLS still enforces the grants.
      }
    }

    const scoped = (withCount: boolean) => {
      let query = this.ctx.supabase
        .from('inventory_items')
        .select(ITEM_PICKER_COLUMNS, withCount ? { count: 'exact' } : undefined)
        .eq('organization_id', this.ctx.organizationId)
        .is('deleted_at', null);
      if (access && !access.hasAllAccess) {
        // in-list-bound: the caller's readable warehouses (an org's handful of sites)
        query = query.in('warehouse_id', access.readableIds);
      } else if (filters.warehouseId) {
        query = query.eq('warehouse_id', filters.warehouseId);
      }
      if (grantsInUrl) {
        // in-list-bound: grantsFitInUrl keeps this under GRANTS_IN_URL_MAX_CHARS
        query = query.in('category_id', grantsInUrl);
      }
      if (!filters.status || filters.status === 'active') {
        query = query.eq('status', 'active');
      } else if (filters.status !== 'all') {
        query = query.eq('status', filters.status);
      }
      if (filters.expected !== 'any') {
        query = query.eq('awaiting_first_receipt', filters.expected === true);
      }
      if (filters.itemTypes && filters.itemTypes.length > 0) {
        // in-list-bound: item types are a fixed enum of four values
        query = query.in('item_type', filters.itemTypes);
      } else if (filters.itemType === undefined) {
        query = query.eq('item_type', 'product');
      } else if (filters.itemType !== 'all') {
        query = query.eq('item_type', filters.itemType);
      }
      if (filters.excludeBundles) {
        query = query.or('is_bundle.is.null,is_bundle.eq.false');
      }
      if (filters.orderCatalogVisibleOnly) {
        query = query.eq('order_catalog_visible', true);
      }
      return query.eq('is_rental', false);
    };

    // The scope plus every word's clause: what "matches the search" means.
    const matching = (withCount: boolean) => {
      let query = scoped(withCount);
      for (const word of words) {
        const clause = buildItemSearchClause(word, isbnVariants);
        if (clause) query = query.or(clause);
      }
      return query;
    };

    const matchesRead = matching(true)
      .order('name', { ascending: true })
      .order('id', { ascending: true })
      .range(0, PICKER_RANK_WINDOW - 1);

    const skuCodes = oneWord ? exactCodeCandidates(term) : [];
    const barcodeCodes = oneWord ? exactCodeCandidates(term, isbnVariants) : [];
    const quoted = (codes: string[]) => codes.map((v) => `"${v}"`).join(',');
    const exactRead =
      skuCodes.length > 0
        ? scoped(false)
            // in-list-bound: the search in up to three cases (plus, for a
            // barcode, the two forms of a typed ISBN)
            .or(`sku.in.(${quoted(skuCodes)}),barcode.in.(${quoted(barcodeCodes)})`)
            .limit(PICKER_EXACT_LIMIT)
        : Promise.resolve({ data: [], error: null });

    const like = pickerLikeBody(filters.q);
    const prefixRead = matching(false)
      .or(`name.ilike.${like}%,sku.ilike.${like}%`)
      .order('name', { ascending: true })
      .order('id', { ascending: true })
      .limit(PICKER_RANK_WINDOW);
    const wordRead = matching(false)
      .ilike('name', `% ${like}%`)
      .order('name', { ascending: true })
      .order('id', { ascending: true })
      .limit(PICKER_RANK_WINDOW);

    const [matchesRes, exactRes, prefixRes, wordRes] = await Promise.all([
      matchesRead,
      exactRead,
      prefixRead,
      wordRead,
    ]);
    for (const res of [matchesRes, exactRes, prefixRes, wordRes]) {
      if (res.error) throw new ServiceError('internal_error', res.error.message);
    }

    type PickerDbRow = {
      id: string;
      sku: string;
      name: string;
      barcode: string | null;
      model_number: string | null;
      item_type: ItemPickerRow['item_type'];
      quantity_on_hand: number | string | null;
      awaiting_first_receipt: boolean | null;
      category_id: string | null;
      warehouse: { name: string | null } | Array<{ name: string | null }> | null;
    };
    const byId = new Map<string, PickerDbRow>();
    for (const res of [exactRes, prefixRes, wordRes, matchesRes]) {
      for (const row of (res.data ?? []) as unknown as PickerDbRow[]) byId.set(row.id, row);
    }
    const rows = keepGranted([...byId.values()], grantsAfterRead);
    // Ranked against the search as typed (not the sanitized words), so
    // "Pen (blue)" still ranks the item named exactly that as a prefix match.
    const ranked = rankItemMatches(rows, filters.q.trim().slice(0, 120), isbnVariants);
    return {
      items: ranked.slice(0, limit).map((r) => {
        const wh = Array.isArray(r.warehouse) ? r.warehouse[0] : r.warehouse;
        return {
          id: r.id,
          sku: r.sku,
          name: r.name,
          barcode: r.barcode ?? null,
          item_type: r.item_type,
          quantity_on_hand: Number(r.quantity_on_hand) || 0,
          awaiting_first_receipt: r.awaiting_first_receipt === true,
          warehouse_name: wh?.name ?? null,
          match: r.match,
        };
      }),
      // Every row of every read also matches the words, so the count covers
      // them.
      total: Math.max(matchesRes.count ?? 0, rows.length),
    };
  }

  /**
   * HEAD count of items awaiting their first receipt (migration 0277)
   * for one view — the badge on the Items/Books pages' "Expected" chip.
   * Mirrors the Expected view's own predicate (org, not deleted,
   * non-rental, item_type, optional warehouse, plus whatever q/category/
   * location/charter/rack filters are active on the page — the chip's
   * VIEW applies them, so the badge must too or the N lies about the
   * rows) and the same warehouse-access scoping list() applies for
   * staff/viewer, so the count always equals the rows the chip's view
   * would list. NO lifecycle filter: the Expected view spans lifecycles
   * (mobile's listStatusPredicate returns lifecycle:null) so a flagged
   * item someone manually archived is still reachable — and counted.
   * Cheap: rides the 0277 partial index (`where awaiting_first_receipt`)
   * over a tiny, transient row slice.
   */
  async countExpected(
    opts: {
      itemType?: 'product' | 'book' | 'asset' | 'consumable' | 'all';
      warehouseId?: string | null;
      q?: string;
      categoryIds?: string[];
      locationIds?: string[];
      charterIds?: string[];
      rack?: string;
    } = {},
  ): Promise<number> {
    const access = await getWarehouseAccess(this.ctx);
    let query = this.ctx.supabase
      .from('inventory_items')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', this.ctx.organizationId)
      .is('deleted_at', null)
      .eq('is_rental', false)
      .eq('awaiting_first_receipt', true);
    if (!access.hasAllAccess) {
      if (access.readableIds.length === 0) return 0;
      // in-list-bound: the caller's readable warehouses (an org's handful of sites)
      query = query.in('warehouse_id', access.readableIds);
    } else if (opts.warehouseId) {
      query = query.eq('warehouse_id', opts.warehouseId);
    }
    // Same item_type defaulting as list(): undefined → 'product'.
    if (opts.itemType === undefined) {
      query = query.eq('item_type', 'product');
    } else if (opts.itemType !== 'all') {
      query = query.eq('item_type', opts.itemType);
    }
    // The clauses below mirror list()'s q / rack / category / location /
    // charter filters verbatim (same sanitization, same fail-open
    // edges) — third copy alongside list()'s main + sum builders, the
    // established mirroring pattern in this file. `q` now goes through the
    // SAME builder both of those use, so the badge can never disagree with
    // the rows it counts. The Expected chip has no ISBN-variant caller, so
    // it passes none — the clause is the plain four-field one.
    if (opts.q && opts.q.trim()) {
      const qClause = buildItemSearchClause(opts.q);
      if (qClause) query = query.or(qClause);
    }
    if (opts.rack && opts.rack.trim()) {
      // Same shared clause builder as list() — including the legacy-composite
      // tolerance, so the expected-count never disagrees with the list itself.
      const clause = buildRackFilterClause(opts.rack, opts.itemType);
      if (clause.kind === 'eq') query = query.filter(clause.column, 'eq', clause.value);
      else if (clause.kind === 'or') query = query.or(clause.expr);
    }
    if (opts.categoryIds && opts.categoryIds.length > 0) {
      query = query.in('category_id', opts.categoryIds);
    }
    if (opts.locationIds && opts.locationIds.length > 0) {
      query = query.in('primary_location_id', opts.locationIds);
    }
    if (opts.charterIds && opts.charterIds.length > 0) {
      const includesGeneric = opts.charterIds.includes('generic');
      const realIds = opts.charterIds.filter((id) => id !== 'generic' && CHARTER_ID_RE.test(id));
      if (includesGeneric && realIds.length > 0) {
        const list = realIds.map((id) => `"${id}"`).join(',');
        query = query.or(`charter_id.is.null,charter_id.in.(${list})`);
      } else if (includesGeneric) {
        query = query.is('charter_id', null);
      } else if (realIds.length > 0) {
        query = query.in('charter_id', realIds);
      }
    }
    const { count, error } = await query;
    if (error) throw new ServiceError('internal_error', error.message);
    return count ?? 0;
  }

  /**
   * Loads only the identity tuple (id, sku, name, barcode, tracking_type) plus
   * the two sports variant columns for a list of item ids. Lets callers like
   * the PO detail page and the label printer render rows without over-fetching
   * the entire inventory just for name/sku lookups. Unlike list(), this does
   * NOT exclude rental items — a direct-id caller (labels, PO lines)
   * legitimately references them. Order is not guaranteed; callers should
   * index by id.
   *
   * `group_id` / `variant_size` (0298) are NULL for every item in every
   * non-sports org, so callers that ignore them are unaffected. The PO receive
   * dialog reads them to lay a size run out as one block (Task 16).
   */
  async byIds(
    ids: string[],
    opts: { includeDeleted?: boolean } = {},
  ): Promise<
    Array<{
      id: string;
      sku: string;
      name: string;
      barcode: string | null;
      tracking_type: 'none' | 'lot' | 'serial' | 'serial_optional';
      group_id: string | null;
      variant_size: string | null;
    }>
  > {
    if (ids.length === 0) return [];
    // Batched: labels, rentals and PO pages pass up to 500 ids, and one
    // `.in()` past ~215 fails (414 locally, "fetch failed" in production).
    const ctx = this.ctx;
    const data = await fetchAllRowsByIds(ids, (batch) => (from, to) => {
      let query = ctx.supabase
        .from('inventory_items')
        .select('id, sku, name, barcode, tracking_type, group_id, variant_size')
        .eq('organization_id', ctx.organizationId)
        .in('id', batch);
      // Live surfaces (lists, pickers) exclude soft-deleted items. Historical
      // read-only display (past POs/receipts) opts in to includeDeleted so an
      // item deleted AFTER the document was created still shows its real name
      // instead of "Unknown item" — keeps the auto-delete feature's promise that
      // history is preserved.
      if (!opts.includeDeleted) query = query.is('deleted_at', null);
      return query.order('id').range(from, to);
    });
    return data.map((r) => ({
      id: r.id as string,
      sku: r.sku as string,
      name: r.name as string,
      barcode: (r.barcode as string | null) ?? null,
      tracking_type: ((r.tracking_type as string | null) ?? 'none') as
        | 'none'
        | 'lot'
        | 'serial'
        | 'serial_optional',
      group_id: (r.group_id as string | null) ?? null,
      variant_size: (r.variant_size as string | null) ?? null,
    }));
  }

  /**
   * Lean, UNCAPPED listing for match pickers (PO-import line matching).
   *
   * list() serves paged tables — its limit tops out at 1000 (PostgREST
   * max_rows) and the imports page's `list({ limit: 500 })` call silently
   * truncated the match dropdown for >500-item orgs (recurring pattern #3:
   * disclose or paginate every silent cap). This variant selects only the
   * columns the matcher needs and paginates to exhaustion via fetchAllRows.
   *
   * Read posture mirrors the list() defaults the imports page relied on:
   * org-scoped, non-deleted, active, non-rental, warehouse-scoped for
   * non-all-access roles, viewer category restriction — but ALL item types
   * (a PO can restock books and products alike).
   */
  async listForMatching(): Promise<
    Array<{
      id: string;
      sku: string;
      name: string;
      quantity_on_hand: number;
      created_at: string;
    }>
  > {
    const viewerGrantsRead = this.viewerCategoryGrants();
    const access = await getWarehouseAccess(this.ctx);
    // Same fail-closed early return as list(): a warehouse-scoped user with
    // no assignments sees nothing.
    if (!access.hasAllAccess && access.readableIds.length === 0) return [];

    // Category visibility for restricted viewers — belt-and-suspenders on
    // top of RLS, mirroring list() (including its fall-through on error).
    let accessibleCats: Set<string> | null = null;
    if (this.ctx.role === 'viewer') {
      try {
        accessibleCats = await viewerGrantsRead;
        if (accessibleCats !== null && accessibleCats.size === 0) return [];
      } catch {
        // Defense in depth: the DB RLS policy still enforces visibility.
      }
    }

    // Build per page so each `.range()` applies to a fresh query; stable
    // `.order('id')` keeps every row on exactly one page across the loop
    // (fetchAllRows' documented contract).
    //
    // Grants too long for the URL (up to 10,000, see GRANTS_IN_URL_MAX_CHARS) are
    // applied to the rows instead, reading category_id only then; RLS already
    // enforces them, so the read returns the same rows either way.
    const grantsAfterRead =
      accessibleCats !== null && !grantsFitInUrl(accessibleCats) ? accessibleCats : null;
    type Row = {
      id: string;
      sku: string;
      name: string;
      quantity_on_hand: number;
      created_at: string;
      category_id?: string | null;
    };
    const columns: string = grantsAfterRead
      ? 'id, sku, name, quantity_on_hand, created_at, category_id'
      : 'id, sku, name, quantity_on_hand, created_at';
    const rows = await fetchAllRows<Row>((from, to) => {
      let query = this.ctx.supabase
        .from('inventory_items')
        .select(columns)
        .eq('organization_id', this.ctx.organizationId)
        .is('deleted_at', null)
        .eq('status', 'active')
        .eq('is_rental', false);
      if (!access.hasAllAccess) {
        // in-list-bound: the caller's readable warehouses (an org's handful of sites)
        query = query.in('warehouse_id', access.readableIds);
      }
      if (accessibleCats !== null && grantsAfterRead === null) {
        // in-list-bound: grantsFitInUrl keeps this under GRANTS_IN_URL_MAX_CHARS
        query = query.in('category_id', [...accessibleCats]);
      }
      return query.order('id', { ascending: true }).range(from, to) as unknown as PromiseLike<{
        data: Row[] | null;
        error: { message: string } | null;
      }>;
    });
    if (grantsAfterRead === null) return rows;
    return keepGranted(
      rows.map((r) => ({ ...r, category_id: r.category_id ?? null })),
      grantsAfterRead,
    ).map(({ id, sku, name, quantity_on_hand, created_at }) => ({
      id,
      sku,
      name,
      quantity_on_hand,
      created_at,
    }));
  }

  /**
   * Uncapped, group-scoped item read for the "Add size run" picker (Task 16
   * review fix).
   *
   * The PO create/edit pages built the picker's variant grouping out of
   * `list({ limit: 1000 })` — the SAME capped read used for the plain item
   * picker. In an org with more than 1000 items, a group whose 1001st+
   * variant fell past that cap simply never appeared, so the size run looked
   * complete but silently under-counted, and the buyer ordered an incomplete
   * run. This method takes the group ids the caller already resolved and
   * reads EVERY variant under them via `fetchAllRows`, so a group's size
   * count is correct no matter how large the rest of the catalog is.
   *
   * Read posture mirrors `listForMatching()`: org-scoped, non-deleted,
   * active, non-rental, warehouse-scoped for non-all-access roles, viewer
   * category restriction. `group_id` is sent in batches of 100 through
   * `fetchAllRowsByIds` rather than one `.in()`: a large sports catalog can
   * carry hundreds of product groups, and one `.in()` past ~215 ids fails on
   * URL length. The viewer's grants are applied to the rows, not the URL,
   * for the same reason (they stacked onto every batch).
   */
  async listGroupVariants(groupIds: string[]): Promise<
    Array<{
      id: string;
      sku: string;
      name: string;
      unit_cost: number;
      group_id: string | null;
      variant_size: string | null;
    }>
  > {
    const uniqueGroupIds = Array.from(new Set(groupIds.filter(Boolean)));
    if (uniqueGroupIds.length === 0) return [];

    const viewerGrantsRead = this.viewerCategoryGrants();
    const access = await getWarehouseAccess(this.ctx);
    if (!access.hasAllAccess && access.readableIds.length === 0) return [];

    let accessibleCats: Set<string> | null = null;
    if (this.ctx.role === 'viewer') {
      try {
        accessibleCats = await viewerGrantsRead;
        if (accessibleCats !== null && accessibleCats.size === 0) return [];
      } catch {
        // Defense in depth: the DB RLS policy still enforces visibility.
      }
    }

    type Row = {
      id: string;
      sku: string;
      name: string;
      unit_cost: number;
      group_id: string | null;
      variant_size: string | null;
      category_id?: string | null;
    };
    // Grants too long for the URL are applied to the rows (see listForMatching).
    const grantsAfterRead =
      accessibleCats !== null && !grantsFitInUrl(accessibleCats) ? accessibleCats : null;
    const columns: string = grantsAfterRead
      ? 'id, sku, name, unit_cost, group_id, variant_size, category_id'
      : 'id, sku, name, unit_cost, group_id, variant_size';
    const ctx = this.ctx;
    const rows = await fetchAllRowsByIds<Row>(uniqueGroupIds, (batch) => (from, to) => {
      let query = ctx.supabase
        .from('inventory_items')
        .select(columns)
        .eq('organization_id', ctx.organizationId)
        .in('group_id', batch)
        .is('deleted_at', null)
        .eq('status', 'active')
        .eq('is_rental', false);
      if (!access.hasAllAccess) {
        // in-list-bound: the caller's readable warehouses (an org's handful of sites)
        query = query.in('warehouse_id', access.readableIds);
      }
      if (accessibleCats !== null && grantsAfterRead === null) {
        // in-list-bound: grantsFitInUrl keeps this under GRANTS_IN_URL_MAX_CHARS
        query = query.in('category_id', [...accessibleCats]);
      }
      return query.order('id', { ascending: true }).range(from, to) as unknown as PromiseLike<{
        data: Row[] | null;
        error: { message: string } | null;
      }>;
    });
    if (grantsAfterRead === null) return rows.map(({ category_id: _drop, ...r }) => r);
    return keepGranted(
      rows.map((r) => ({ ...r, category_id: r.category_id ?? null })),
      grantsAfterRead,
    ).map(({ id, sku, name, unit_cost, group_id, variant_size }) => ({
      id,
      sku,
      name,
      unit_cost,
      group_id,
      variant_size,
    }));
  }

  /**
   * Distinct rack labels for the rack-filter dropdown. Reads JSONB
   * custom_fields directly (per-scope key set):
   *   - 'items' → {rack_number}{-rack_row?} from non-book items
   *   - 'books' → {book_rack_number}{-book_rack_row?} from books
   * Returns sorted, de-duplicated strings; empty when nothing has a
   * rack set yet. (Pre-existing items that only have bin_location set
   * are mirrored into custom_fields.rack_number by migration 0065 so
   * they surface here without the user re-saving.)
   */
  /**
   * One scope's racks, from inventory_distinct_racks_for_org (0357) when the
   * database has it. The app deploys when main is pushed and migrations are
   * applied separately, so this commit can be live before 0357 is: the racks
   * read sits in the Items and Books pages' Promise.all, and a missing function
   * (PGRST202 from PostgREST's schema cache, 42883 from Postgres) would take
   * both pages down. It falls back to the old one-argument function instead,
   * which is today's behaviour (RLS-bounded; a user in two organizations sees
   * both organizations' racks). Remove the fallback in the migration that drops
   * inventory_distinct_racks.
   */
  private async distinctRacksFor(scope: 'items' | 'books') {
    const res = await this.ctx.supabase.rpc('inventory_distinct_racks_for_org', {
      p_org: this.ctx.organizationId,
      p_scope: scope,
    });
    if (res.error?.code === 'PGRST202' || res.error?.code === '42883') {
      console.warn('[racks] migration 0357 not applied yet, using inventory_distinct_racks');
      return this.ctx.supabase.rpc('inventory_distinct_racks', { p_scope: scope });
    }
    return res;
  }

  async listDistinctRacks(opts: { scope: 'items' | 'books' | 'all' }): Promise<string[]> {
    // Server-side DISTINCT via public.inventory_distinct_racks_for_org
    // (migration 0357; the same body as 0066/0068's
    // inventory_distinct_racks). Returns a pre-sorted, deduped text[] so we
    // don't ship every row's custom_fields over the wire just to compute
    // the dropdown options.
    //
    // The organization is passed explicitly. RLS scopes by MEMBERSHIP, so
    // the old one-argument function gave a user in two organizations both
    // organizations' racks. RLS still applies on top of p_org.
    //
    // The RPC's ORDER BY is alphabetic ("10" < "2"), so we re-sort
    // numerically in JS regardless of scope. Keeps the dropdown
    // ordered top-to-bottom the way a user reads the stockroom map
    // without a new migration for a presentation-only fix.
    if (opts.scope !== 'all') {
      const { data, error } = await this.distinctRacksFor(opts.scope);
      if (error) throw new ServiceError('internal_error', error.message);
      return ((data ?? []) as string[]).slice().sort(rackCmp);
    }
    // 'all' — the RPC only knows the two scoped key-sets, so fetch
    // both and merge client-side. Dedupe + numeric-sort to keep the
    // dropdown identical in shape to the single-scope path.
    const [items, books] = await Promise.all([
      this.distinctRacksFor('items'),
      this.distinctRacksFor('books'),
    ]);
    if (items.error) throw new ServiceError('internal_error', items.error.message);
    if (books.error) throw new ServiceError('internal_error', books.error.message);
    const set = new Set<string>([
      ...((items.data ?? []) as string[]),
      ...((books.data ?? []) as string[]),
    ]);
    return Array.from(set).sort(rackCmp);
  }

  /**
   * Returns the warehouse + primary location of the most recent item
   * this user created — used to pre-fill the "new item" / "new book"
   * form so a user who's always adding to the same warehouse + bin
   * doesn't have to re-pick those fields every time.
   *
   * Filters:
   *   • created_by = current user — the defaults follow each person's
   *     habits, not the org's.
   *   • itemType — optional. The books form passes 'book' so the
   *     defaults don't bleed across the products / books tabs.
   *
   * Returns null when the user has never created an item (yet) so the
   * caller can fall back to the active-warehouse cookie or leave the
   * fields blank.
   */
  async getRecentDefaults(
    itemType?: 'product' | 'book' | 'asset' | 'consumable',
  ): Promise<{ warehouseId: string | null; primaryLocationId: string | null } | null> {
    let q = this.ctx.supabase
      .from('inventory_items')
      .select('warehouse_id, primary_location_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('created_by', this.ctx.userId)
      .is('deleted_at', null)
      .order('created_at', { ascending: false })
      .limit(1);
    if (itemType) q = q.eq('item_type', itemType);
    const { data, error } = await q.maybeSingle();
    if (error || !data) return null;
    return {
      warehouseId: (data.warehouse_id as string | null) ?? null,
      primaryLocationId: (data.primary_location_id as string | null) ?? null,
    };
  }

  /**
   * `withUpdater` embeds the profile of the user who last updated the row
   * (`updater: { full_name, email } | null`) in the SAME request, for the item
   * page's "last updated by" footer, which otherwise read it in a level of its
   * own after the row. Same RLS as that read: a profile the caller may not see
   * comes back null. The hint names the column because inventory_items has
   * three foreign keys to user_profiles (created_by, updated_by, deleted_by).
   */
  async get(id: string, opts: { withUpdater?: boolean; withElsewhere?: boolean } = {}) {
    // THREE reads, started together. They used to run one after another (the
    // item row, then the caller's warehouse access, then the Staging/Unplaced
    // holdings), and production logs of the item page (2026-09-22) showed what
    // that costs: 3-5% of calls from Vercel to Supabase stall 1-8 s at the
    // gateway, and in a chain each level adds its own round trip and every
    // stall delays everything queued behind it. None of the three needs
    // another's answer to be ASKED, only to be USED: the access list and the
    // holdings are consulted strictly after the row has been found and cleared
    // below, and are simply dropped when it is not.
    //
    // A PostgREST builder is lazy (the request leaves when `.then` is called),
    // so Promise.resolve is what actually starts the two table reads now.
    // Two literal selects, not one select with a conditional string: the typed
    // PostgREST parser cannot read a union of select strings (it types the row
    // as a ParserError).
    const rowRead = Promise.resolve(
      opts.withUpdater
        ? this.ctx.supabase
            .from('inventory_items')
            .select('*, updater:user_profiles!updated_by (full_name, email)')
            .eq('organization_id', this.ctx.organizationId)
            .eq('id', id)
            .is('deleted_at', null)
            .maybeSingle()
        : this.ctx.supabase
            .from('inventory_items')
            .select('*')
            .eq('organization_id', this.ctx.organizationId)
            .eq('id', id)
            .is('deleted_at', null)
            .maybeSingle(),
    );
    // Pass our own ctx so the helper doesn't fall back to
    // requireOrgContext() — that path redirects to /signin and inside an
    // API route the redirect throws NEXT_REDIRECT, surfacing as a 500
    // (which broke the Print Label endpoint until this was fixed).
    const accessRead = getWarehouseAccess(this.ctx);
    const holdingsRead = Promise.resolve(
      this.ctx.supabase
        .from('item_stock_levels')
        .select('quantity, locations!inner(kind)')
        .eq('organization_id', this.ctx.organizationId)
        .eq('item_id', id)
        .in('locations.kind', ['staging', 'unplaced']),
    );
    // `withElsewhere` (the item page): what the item holds in warehouses the
    // caller cannot see, asked in the SAME level as the holdings above (0371).
    // Without it a staff member's page read "12 placed + 20 awaiting put-away
    // = 32 on hand" for an item that has 7 placed in another warehouse and 25
    // awaiting put-away. Managers and above skip the call (hiddenHoldingsFor).
    // It never rejects, and the RPC only answers for items the caller can
    // read, so starting it before the row is cleared discloses nothing; its
    // answer is dropped with the rest when the row is not found.
    const elsewhereRead = opts.withElsewhere ? this.hiddenHoldingsFor([id]) : null;
    // Both are abandoned, unawaited, when the row is missing, unreadable or
    // forbidden: mark their rejections observed so one can never surface as
    // an unhandled rejection (which takes the whole function down).
    accessRead.catch(() => {});
    holdingsRead.catch(() => {});

    const { data, error } = await rowRead;
    if (error) throw new ServiceError('internal_error', error.message);
    if (!data) throw new ServiceError('not_found', 'Item not found');

    // Re-check warehouse access on the loaded row in case RLS was bypassed
    // (e.g. service-role contexts). For warehouse-scoped users this enforces
    // their assignment list. Same rule as always, applied to the access read
    // started above; a denial is reported as not_found, and nothing read in
    // parallel (the holdings) is returned.
    const wh = (data as { warehouse_id?: string | null }).warehouse_id ?? null;
    if (wh) {
      try {
        await assertWarehouseAccess(wh, 'read', this.ctx, accessRead);
      } catch (e) {
        if (e instanceof ForbiddenError) {
          // A failed read of the caller's own access says nothing about
          // whether the item exists for them (B96 site 1): tell them to try
          // again, as adjusting stock, orders and placement do. Only a read.
          if (e.accessUnreadable) {
            throw new ServiceError('conflict', ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY, {
              reason: 'failed',
              retryable: true,
            });
          }
          throw new ServiceError('not_found', 'Item not found');
        }
        throw e;
      }
    }
    const { data: holdingRows } = await holdingsRead;
    let staged = 0;
    let unplaced = 0;
    // `locations` is a to-one embed → object at runtime; cast via unknown
    // (the generated PostgREST types model it as an array).
    for (const r of (holdingRows ?? []) as unknown as Array<{
      quantity: number;
      locations: { kind: string };
    }>) {
      if (r.locations?.kind === 'unplaced') unplaced += Number(r.quantity);
      else staged += Number(r.quantity);
    }
    // FOLDED BEFORE derivePlacement, so `placed_quantity` counts only placed
    // stock (visible or not) instead of every hidden unit. `elsewhere` carries
    // the hidden totals themselves, so the page can say "N in other
    // warehouses" and split its own line; 'unavailable' when they could not
    // be read, and then the page must not print its sum as complete.
    let elsewhere: ItemElsewhere | null = null;
    if (elsewhereRead) {
      const read = await elsewhereRead;
      elsewhere = itemElsewhereFrom(read.ok ? read.byItem : null, id);
      if (elsewhere.status === 'some') {
        staged += elsewhere.staged;
        unplaced += elsewhere.unplaced;
      }
    }
    const placement = derivePlacement(
      Number((data as { quantity_on_hand: number }).quantity_on_hand),
      staged,
      unplaced,
    );
    return Object.assign(data, placement, elsewhere ? { elsewhere } : {});
  }

  /**
   * Returns every non-empty stock level for `itemId`, annotated with the
   * location's name, kind, and warehouse so callers can build per-location
   * transfer source lists.
   *
   * Fail-closed: returns [] on any Supabase error rather than throwing, so a
   * transient read failure degrades the transfer dialog (empty source list)
   * rather than breaking the whole item-detail page.
   *
   * Org-scoped: `.eq('organization_id', …)` is mandatory — belt-and-suspenders
   * on top of RLS so a service-role context can't accidentally leak rows.
   */
  async placements(itemId: string): Promise<Array<{
    locationId: string;
    name: string;
    kind: string | null;
    warehouseId: string | null;
    quantity: number;
  }>> {
    const { data, error } = await this.ctx.supabase
      .from('item_stock_levels')
      .select('location_id, quantity, locations!inner(id, name, kind, warehouse_id)')
      .eq('organization_id', this.ctx.organizationId)
      .eq('item_id', itemId)
      .gt('quantity', 0);

    if (error || !data) return [];

    return data.map((row) => {
      const loc = row.locations as unknown as {
        id: string; name: string; kind: string | null; warehouse_id: string | null;
      };
      return {
        locationId: row.location_id,
        name: loc.name,
        kind: loc.kind,
        warehouseId: loc.warehouse_id,
        quantity: Number(row.quantity),
      };
    });
  }

  /**
   * What each item holds in warehouses the CALLER CANNOT SEE — the other half
   * of every holdings read made through the caller's own client.
   *
   * Since 0371 a member below manager reads `item_stock_levels` only in their
   * assigned warehouses (plus locations with no warehouse), while the item's
   * `quantity_on_hand` stays the org-wide total. Every screen that adds up the
   * visible holdings, and every guard that decides from them, must fold this
   * in or it presents a partial view as complete. The gated SECURITY DEFINER
   * RPC `item_holdings_elsewhere` returns only totals (Staging, Unplaced,
   * placed, and the placed location ids), for items the caller can read.
   *
   *   • Managers and above: no call at all, an empty answer (they see every
   *     holding already). See seesEveryHolding for why the rule is the role.
   *   • Batches of at most 500 ids (the RPC's bound), all in parallel. The
   *     ids go in the POST body of the RPC, never in a URL (pattern #29).
   *   • Start it ALONGSIDE the caller's own holdings read, never after it: it
   *     needs only the item ids, and a serial chain is what stalls pages.
   *   • NEVER THROWS. A failed batch, a malformed answer or a missing function
   *     (the web deployed before the migration: PGRST202) resolves
   *     `{ ok: false }` for the whole call, logged. Guards then refuse (fail
   *     closed); displays say they could not load it. Never `[]`.
   */
  async hiddenHoldingsFor(itemIds: readonly string[]): Promise<HiddenHoldingsRead> {
    if (seesEveryHolding(this.ctx)) return { ok: true, byItem: new Map() };
    const batches = chunkHoldingsElsewhereIds(itemIds);
    if (batches.length === 0) return { ok: true, byItem: new Map() };
    try {
      const answers = await Promise.all(
        batches.map(async (batch) => {
          const { data, error } = await this.ctx.supabase.rpc('item_holdings_elsewhere', {
            p_item_ids: batch,
          });
          if (error) {
            throw new Error(
              `item_holdings_elsewhere failed (${(error as { code?: string }).code ?? 'no code'}): ${error.message}`,
            );
          }
          return parseHoldingsElsewhereRows(data);
        }),
      );
      const byItem = new Map<string, HoldingsElsewhere>();
      for (const answer of answers) for (const [id, h] of answer) byItem.set(id, h);
      return { ok: true, byItem };
    } catch (e) {
      console.error(
        '[inventory] stock in other warehouses could not be read; guards refuse and displays say so',
        { error: rawErrorText(e), items: itemIds.length },
      );
      return { ok: false };
    }
  }

  /**
   * Per-(item, location) placement breakdown for many items at once — backs the
   * inventory list's "one line per rack" expansion. For each item id, returns
   * every non-empty holding with a display label (the rack/crate name, or the
   * system-bucket words "Staging" / "Unplaced") and its kind, sorted so real
   * racks/crates come first (alphabetical), then Staging, then Unplaced.
   *
   * Org-scoped + RLS; returns an empty map for an empty id list (no round-trip).
   * Fail-closed: an empty map on any read error (the list degrades to no
   * placement lines rather than throwing the whole page).
   */
  async placementBreakdown(itemIds: string[]): Promise<
    Map<string, Array<{ locationId: string; label: string; kind: string; quantity: number }>>
  > {
    const out = new Map<
      string,
      Array<{ locationId: string; label: string; kind: string; quantity: number }>
    >();
    if (itemIds.length === 0) return out;

    // CHUNKED + PAGED through the same helper as list()'s placement read — the
    // two are siblings computing the same thing from the same table, and fixing
    // only one of a duplicated read is not a fix (pattern #26).
    let data: unknown[];
    try {
      data = await this.holdingsForItemIds<unknown>(
        itemIds,
        'item_id, location_id, quantity, locations!inner(name, kind, type)',
      );
    } catch (e) {
      // Fail-closed, as documented above: an empty map, so the list degrades to
      // no placement lines rather than throwing the whole page. Logged, because
      // the old `if (error || !data) return out` was indistinguishable from
      // "this item has no holdings".
      console.error('[placementBreakdown] holdings read failed — no placement lines rendered', {
        error: e instanceof ServiceError ? (e.internalDetail ?? e.message) : String(e),
      });
      return out;
    }

    for (const row of data as unknown as Array<{
      item_id: string;
      location_id: string;
      quantity: number;
      locations: { name: string; kind: string | null; type?: string | null };
    }>) {
      // A NULL `locations.kind` IS the Site encoding — 0292/0331 and
      // reference_locations_kind_null_is_a_site: Site rows are created without a
      // kind and are NEVER backfilled (ACE's Warehouse A holds hundreds of units that
      // way; most of Demo Co's active locations are NULL-kind). Coalescing NULL
      // to 'unplaced' here printed the word "Unplaced" for stock the SAME row's
      // summary counts as PLACED (derivePlacement subtracts only staged +
      // unplaced), and anything keyed on kind === 'unplaced' — the amber
      // "awaiting put-away" chip — fired on stock that was correctly recorded.
      // A manager then "fixes" it by moving stock that never needed moving.
      // 'site' is its own kind, labelled with the location's real name and
      // ranked with the racks below.
      // 2026-09-24, twin of the loader's rule (pattern #26): only the
      // warehouse's own BUILDING row (type 'warehouse', e.g. "Warehouse A") is 'site'
      // and reads "No rack"; other NULL-kind places (shelves, bins, rooms,
      // vehicles) are 'location' and keep printing their name.
      const kind =
        row.locations?.kind ?? (row.locations?.type === 'warehouse' ? 'site' : 'location');
      const label =
        kind === 'staging' ? 'Staging' : kind === 'unplaced' ? 'Unplaced' : row.locations.name;
      const arr = out.get(row.item_id) ?? [];
      arr.push({ locationId: row.location_id, label, kind, quantity: Number(row.quantity) });
      out.set(row.item_id, arr);
    }

    // racks/crates/sites first (A→Z), then Staging, then Unplaced.
    const rank = (k: string) => (k === 'staging' ? 1 : k === 'unplaced' ? 2 : 0);
    for (const arr of out.values()) {
      arr.sort((a, b) => rank(a.kind) - rank(b.kind) || a.label.localeCompare(b.label));
    }
    return out;
  }

  /**
   * Sum of ACTIVE (not-yet-released) stock_reservations per item, keyed by
   * item id. Mirrors the exact reservation math the /rentals/new catalog
   * uses (no reference_type filter — total active reservations across every
   * source so available-to-promise = quantity_on_hand − reserved). Items
   * with no active reservations are omitted from the map, so callers should
   * default a missing key to 0.
   *
   * RLS already scopes stock_reservations to the org; the explicit
   * organization_id filter is belt-and-suspenders. Returns an empty map for
   * an empty id list (no round-trip).
   */
  async reservedQuantityByItemIds(itemIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (itemIds.length === 0) return out;
    // Batched AND paged: the rentals catalog passes up to 500 ids (one `.in()`
    // past ~215 fails), and an unpaged read was cut at 1000 reservation rows,
    // which under-counted reservations and over-stated availability. A failed
    // batch THROWS: this map decides what is available to promise.
    const ctx = this.ctx;
    const rows = await fetchAllRowsByIds<{ item_id: string; quantity: number }>(
      itemIds,
      (batch) => (from, to) =>
        ctx.supabase
          .from('stock_reservations')
          .select('item_id, quantity')
          .eq('organization_id', ctx.organizationId)
          .in('item_id', batch)
          .is('released_at', null)
          .order('id')
          .range(from, to),
    );
    for (const r of rows) {
      out.set(r.item_id, (out.get(r.item_id) ?? 0) + Number(r.quantity));
    }
    return out;
  }

  /**
   * `opts.awaitingFirstReceipt` (migration 0277): PO-driven creation
   * paths — createItemsFromPoLines (PO-import approve) and the custom
   * `newItemName` lines on PurchaseOrdersService.create/update — pass
   * true so the new item is born hidden ("Expected") until its first
   * stock arrives (a DB trigger clears the flag the moment
   * quantity_on_hand rises above 0). It is deliberately a SEPARATE
   * options bag, NOT a CreateItemInput field: the item form / API
   * schemas parse user payloads into CreateItemInput, and manual item
   * creation (even at qty 0) and CSV import must never be able to set
   * the flag.
   */
  async create(
    input: CreateItemInput,
    opts: {
      awaitingFirstReceipt?: boolean;
      source?: 'import';
      /**
       * A plan slot the CALLER already reserved off a per-file
       * `planLimitBudget` (see `importItemsAction`). Its presence is proof the
       * plan check ran for this row — not a way to skip it — and it lets a
       * loop pay the plan's two reads once for the whole file instead of twice
       * per row. Server-only, like the rest of this bag: no request schema
       * parses into it, so a payload cannot conjure one.
       */
      planSlot?: PlanLimitSlot;
      /**
       * Create the rack the opening stock is typed onto even though the
       * request does not confirm it (`input.confirmNewRack`), as every create
       * did before 2026-10-24. Only for a caller nobody can ask through: a
       * restore putting a point's item back on its own rack, and a phone on
       * the build that asks "Create new rack?" on its own screen and sends no
       * answer (see POST /api/v1/items). Server-only, like the rest of this
       * bag.
       */
      allowUnconfirmedNewRack?: boolean;
      /**
       * Ordering visibility (migration 0413) for a record that is a COPY of an
       * existing one: a restore point re-creating a record it captured hidden,
       * and a PO-import charter sibling cloned from a hidden source. Only
       * `false` is written (born hidden from new ordering; the database stamps
       * order_catalog_visibility_changed_at); anything else leaves the column
       * default, shown. A new record typed by a person always starts shown.
       * Server-only, like the rest of this bag: no request schema parses into
       * it, so a payload cannot hide or show anything.
       */
      orderCatalogVisible?: boolean;
      /**
       * The warehouse forcing (forcedWarehouseId) may answer a failed read of
       * the caller's own access as the retryable "couldn't be checked"
       * refusal. Only for a caller whose request has written nothing before
       * this create: POST /api/v1/items and /api/v1/items/sized-variants. A
       * loop that has already created or changed records leaves it off.
       */
      retryableWhenAccessUnreadable?: boolean;
    } = {},
  ) {
    assertPermission(this.ctx, 'items:create');

    // Phase 5: lot/serial tracking + shelf-life/expiry are gated behind the
    // lot_serial module. Fail closed — a disabled org cannot make an item
    // lot/serial-tracked or set expiry config.
    //
    // SPORTS (Task 8): this gate reads `input.trackingType` — what the CALLER
    // asked for — and it is deliberately unchanged. The sports serial exception
    // is not a wider input contract, it is a CATEGORY-DRIVEN STAMP: a sports
    // category resolves its own tracking_type further down (see the profile
    // block) and is gated there against the `sports` module instead of
    // `lot_serial`, per the owner decision that `sports` carries no lot_serial
    // dependency. A caller posting `serial_optional` DIRECTLY still needs
    // lot_serial exactly as before, because at this point nothing has been
    // proven about the category and the form is never the authority.
    if (
      input.trackingType !== 'none' ||
      input.shelfLifeDays != null ||
      (input.expiryPolicy !== undefined && input.expiryPolicy !== 'warn')
    ) {
      assertModuleEnabled(this.ctx, 'lot_serial');
    }
    // Only WRITE the lot_serial columns (migration 0162) when the module is
    // enabled. With it off (prod default before 0162 is applied), the columns
    // may not exist, so normal item CRUD must never reference them. Enabling
    // the module is an operational opt-in that applies 0162 first.
    const lotSerialEnabled = this.ctx.enabledModules.has('lot_serial');

    // Two reads, and every caller but one still makes them per create. A caller
    // looping this method over a whole file reserves the row's slot itself off
    // one per-file budget and hands it in, which is the same check with the
    // reads amortised — see `opts.planSlot`.
    if (!opts.planSlot) await assertPlanLimit(this.ctx, 'items');

    // Reject any custom_fields value that violates the org's field definitions
    // before we touch the DB (mirrors the form's client-side check).
    await this.assertCustomFieldsValid(input.customFields);

    // The item is inserted at 0 and its stock opened afterwards (see the
    // opening below), so a negative opening quantity is refused here, before
    // anything is written: the schema's own sentence. Only callers that skip
    // createItemSchema (the Intacct import) can send one.
    if (input.quantityOnHand < 0) {
      throw new ServiceError('validation_error', 'Enter 0 or more.', { field: 'quantityOnHand' });
    }

    // ── Sports profile resolution (server-side; the form is never trusted) ──
    // For every category that has never been given a tracking_mode — which is
    // every category in every org today — this returns QUANTITY / 'none' /
    // 'unit' with `modeIsExplicit: false`, and the whole block below is inert.
    const profile = resolveModeOverride(
      this.ctx,
      await resolveTrackingProfile(this.ctx, input.categoryId ?? null, this.trackingProfiles),
      input.trackingModeOverride,
    );
    // A sports category is the `sports` entitlement: refuse it FIRST, before
    // the size scale is read or a required attribute is asked for, exactly as
    // bulkCreateSizedVariants does. This gate used to sit below the required
    // check, so an org without Sports was told "Size is required for Jerseys"
    // (with no Size box on its screen) instead of being refused the category.
    if (profile.isSports) assertModuleEnabled(this.ctx, 'sports');

    // ── Size normalization + the category's size scale ──────────────────────
    // IDENTICAL to what bulkCreateSizedVariants and the PO-import matcher have
    // always done. create() used to feed the RAW client string into the key AND
    // persist it raw, so '  xl  ' typed on the item form minted `size=  xl  `
    // while the same shirt arriving on a PO minted `size=xl`. Two keys for one
    // physical size means the import matcher finds no match and creates a
    // SECOND variant — which is precisely the duplicate the key exists to stop.
    //
    // The scale is only read when there IS a size, so a sizeless row (every
    // item in every non-sports org) pays for nothing.
    const rawVariantSize = input.variantSize ?? null;
    let normalizedVariantSize: string | null = null;
    let resolvedSizeSystem: string | null = input.variantSizeSystem ?? null;
    if (rawVariantSize && rawVariantSize.trim().length > 0) {
      const { sizeSystem: scaleSizeSystem, allowedSizes } = await this.loadSizeScale(
        profile.sizeScaleId,
      );
      // The caller's system wins; the scale fills an omission. Whatever is
      // chosen is ALSO what gets persisted below, because `recomputeVariantKey`
      // rebuilds the key from the COLUMNS — a key carrying a system the column
      // dropped would silently re-key the row on the next duplicate.
      resolvedSizeSystem = input.variantSizeSystem ?? scaleSizeSystem ?? null;
      normalizedVariantSize = normalizeSizeValue(rawVariantSize, resolvedSizeSystem);
      // inventory_items_variant_size_check (0298) caps this at 24 characters —
      // refuse it here so the caller gets a sentence, not a constraint name.
      // Both refusals name the Size field (details.field), so the item form
      // puts the sentence under the box that was typed into, not only in a
      // toast. Same shape as assertVariantAttributesValid's refusals.
      if (!normalizedVariantSize || normalizedVariantSize.length > 24) {
        throw new ServiceError(
          'validation_error',
          `"${rawVariantSize}" is not a usable size. Sizes are 1 to 24 characters.`,
          {
            code: 'SHOE_SIZE_REQUIRED',
            field: 'variantSize',
            reason: INVALID_ATTRIBUTE_VALUE_REASON,
          },
        );
      }
      if (allowedSizes && !allowedSizes.has(normalizedVariantSize.toUpperCase())) {
        throw new ServiceError(
          'validation_error',
          `"${rawVariantSize}" is not a size in this category's size scale.`,
          {
            code: 'SHOE_SIZE_REQUIRED',
            field: 'variantSize',
            reason: INVALID_ATTRIBUTE_VALUE_REASON,
          },
        );
      }
    }

    // ── Required attributes, on the RESOLVED values ─────────────────────────
    // After the scale has filled an omitted size system, never before. This
    // check used to read the RAW input, so a single shoe typed "10.5" on a
    // US Men's category was refused "a size system is required" although the
    // row below is stored with the scale's system, and the same size picked as
    // a run (bulkCreateSizedVariants, which checks after the scale) was
    // accepted. Still BEFORE the group find-or-create and every write, so a
    // refused create leaves nothing behind. The rule is shared with the item
    // form and the phone (@stockpilot/core requiredAttributeProblems).
    assertVariantAttributesValid(profile.profile, {
      variantSize: normalizedVariantSize,
      variantSizeSystem: resolvedSizeSystem,
      jerseyNumber: input.jerseyNumber,
    });

    // Resolve warehouse: warehouse-scoped users (staff/viewer) get their
    // assignment forced regardless of input. Managers/admins must specify
    // one (we can't pick "any" silently — items must belong to a warehouse).
    // Pass our ctx so the helpers don't fall back to requireOrgContext()
    // (NEXT_REDIRECT trap when called from /api/* routes).
    //
    // BEFORE the group find-or-create (2026-10-24, with the new-rack question
    // below): both are refusals, and a refusal must come before the first
    // write, or a refused create leaves an empty product group behind.
    const forced = await forcedWarehouseId(this.ctx, {
      retryableWhenUnreadable: opts.retryableWhenAccessUnreadable === true,
    });
    const resolvedWarehouseId = forced ?? input.warehouseId ?? null;
    if (!resolvedWarehouseId) {
      throw new ServiceError(
        'validation_error',
        'A warehouse must be selected before creating an item.',
      );
    }
    if (!forced) {
      // Manager/admin path: validate they have write access to the chosen warehouse.
      await assertWarehouseAccess(resolvedWarehouseId, 'write', this.ctx);
    }

    // Resolve charter: null = generic stock; otherwise (warehouse, charter)
    // must be a real pairing in warehouse_charters. The composite FK enforces
    // it on insert, but a friendlier error here saves a round trip.
    const resolvedCharterId = input.charterId ?? null;
    if (resolvedCharterId) {
      await this.assertWarehouseServesCharter(
        resolvedWarehouseId,
        resolvedCharterId,
        'This charter is not serviced by the chosen warehouse. Pick a different one or mark the item as Generic.',
      );
    }
    // Only a charter the person works in (assertCanWorkInCharters).
    await assertCanWorkInCharters(
      this.ctx,
      [{ warehouseId: resolvedWarehouseId, charterId: resolvedCharterId }],
      { retryableWhenUnreadable: opts.retryableWhenAccessUnreadable === true },
    );

    // MANUAL-create-only guards, computed here so the new-rack question, the
    // placement block below AND its doc comment can reference them.
    // `opts.awaitingFirstReceipt` marks the PO-driven creation paths
    // (createItemsFromPoLines / the PO custom-line branches in
    // PurchaseOrdersService), `opts.source === 'import'` marks the PO-import
    // approve path (po-imports-lines.ts, which also always sets
    // awaitingFirstReceipt), and `opts.planSlot` marks the CSV bulk importer
    // (server/actions/import.ts — it never sends `source`, so planSlot is its
    // only tell). None of those get auto-place: PO/receiving keep their
    // put-away step, and bulk/import paths are unchanged for now.
    const isManualCreatePath =
      !opts.awaitingFirstReceipt && opts.source !== 'import' && !opts.planSlot;
    const typedBinLabel = typeof input.binLocation === 'string' ? input.binLocation.trim() : '';
    // The auto-place further down moves the opening stock onto the typed rack.
    const placesOnTypedRack = isManualCreatePath && input.quantityOnHand > 0 && !!typedBinLabel;

    // ═══ A NEW RACK ONLY WHEN THE PERSON SAID SO (2026-10-24) ═══
    // The auto-place resolves-or-CREATES the typed rack. On 2026-09-24 that
    // turned a mistyped "1-B" into a brand-new rack holding 130 units, and the
    // web item form never asked. So a create whose rack does not exist is
    // refused here, before the first write, unless the request carries the
    // person's yes (`confirmNewRack`). The refusal names the rack, the units
    // and the near-matches, and the client asks and sends the request again.
    // An existing rack is never asked about.
    const mayCreateRack = input.confirmNewRack === true || opts.allowUnconfirmedNewRack === true;
    if (placesOnTypedRack && !mayCreateRack) {
      await this.refuseUnconfirmedNewRack(resolvedWarehouseId, typedBinLabel, input.quantityOnHand);
    }

    let resolvedGroupId: string | null = input.groupId ?? null;
    // Attaching to a group is the `sports` entitlement, whatever the category
    // says. RLS already pins the group to this org (product_group_in_org, 0298)
    // but says nothing about the module, so gate it here too.
    if (resolvedGroupId) assertModuleEnabled(this.ctx, 'sports');
    if (profile.isSports) {
      // (The `sports` gate for a sports category ran above, before the size
      // scale was read.)
      if (!resolvedGroupId && input.productGroup) {
        const groups = new ProductGroupsService(this.ctx);
        const { group } = await groups.findOrCreate({
          ...input.productGroup,
          subcategoryKey: profile.subcategoryKey ?? 'other_sports_equipment',
          categoryId: input.categoryId ?? null,
          defaultCountingUnit: (input.productGroup.defaultCountingUnit ??
            profile.countingUnit) as CountingUnit,
          // The group INHERITS the category's size scale, exactly as it inherits
          // the counting unit on the line above. No caller ever sent
          // `sizeScaleId`, so `product_groups.size_scale_id` was NULL on EVERY
          // group ever created — and a group-scoped size count with no scale
          // falls back to the built-in apparel letters, offering XS..5XL to
          // count a numeric shoe run (observed in prod 2026-07-28).
          // `profile.sizeScaleId` is the category's own scale with the parent's
          // inherited (resolveTrackingProfile) — the same scale the size
          // validation above runs against, so the group and its variants can
          // never disagree about the vocabulary.
          sizeScaleId: input.productGroup.sizeScaleId ?? profile.sizeScaleId ?? null,
        });
        resolvedGroupId = group.id;
      }
    }

    // variant_key is SERVER-COMPUTED identity, ALWAYS. `createItemSchema` does
    // not even carry the field (zod strips a client-supplied one), and it is
    // rebuilt here from the parsed attributes: the key decides which physical
    // stock an item merges with, so a caller choosing its own would be choosing
    // that merge.
    //
    // Computed whenever the row is SPORTS **or GROUPED** (review fix). It used
    // to be sports-only, but `groupId` is accepted independently of the
    // category: a caller could attach a variant to a group under a non-sports,
    // unresolvable or archived category and land a grouped row with
    // `variant_key = NULL`. That row is invisible to `product_group_rollups`
    // (which counts DISTINCT variant_key) and to the import matcher, so the
    // next import would create a second variant for the same physical size.
    const resolvedVariantKey =
      profile.isSports || resolvedGroupId
        ? buildVariantKey({
            size: normalizedVariantSize,
            sizeSystem: resolvedSizeSystem,
            width: input.variantWidth,
            fit: input.variantFit,
            color: input.variantColor,
            jerseyNumber: input.jerseyNumber,
          })
        : null;

    // The category mode STAMPS tracking_type. An explicit `input.trackingType`
    // still wins wherever the category expresses no policy, so every existing
    // caller is bit-for-bit unaffected; a category that DOES carry a mode (a
    // sports subcategory, or any category an admin gave an explicit
    // tracking_mode) overrides it, because the category is the authority
    // (requirement 11: server-side, never trust the form).
    const stampedTrackingType =
      profile.isSports || profile.modeIsExplicit ? profile.trackingType : input.trackingType;
    if (stampedTrackingType !== input.trackingType && stampedTrackingType !== 'none') {
      // The CATEGORY asked for this, not the caller, so the lot_serial gate at
      // the top of this method never saw it. 'serial' / 'serial_optional' on a
      // Sports subcategory are granted by the `sports` module itself (already
      // asserted above); every other case — 'lot' anywhere, a serial mode on a
      // non-sports category — still belongs to lot_serial, unchanged.
      const grantedBySports =
        profile.isSports &&
        (stampedTrackingType === 'serial' || stampedTrackingType === 'serial_optional');
      if (!grantedBySports) assertModuleEnabled(this.ctx, 'lot_serial');
    }

    const sku = (input.sku && input.sku.trim()) || generateSku();

    // (The warehouse, the charter and the manual-create guards are resolved
    // above, before the group find-or-create; see the new-rack question.)
    // ═══ THE PRIMARY LOCATION IS A LABEL ON A MANUAL CREATE (owner, 2026-09-24) ═══
    // The opening stock lands AT primary_location_id when one is set (the
    // rule tg_seed_initial_level had, which open_item_stock shares). The
    // pickers offer only SITES (the warehouse building, rooms,
    // vehicles), so an item added from the phone or web with PRIMARY LOCATION
    // "Warehouse A" and no rack had its stock recorded at the Warehouse A site: counted as
    // placed, missing from the put-away list, and printed in the Items Rack
    // column as if "Warehouse A" were a rack. 67 items at ACE on 2026-09-23/24.
    // The owner's rule: stock added without a rack lands in Unplaced, awaiting
    // put-away, and the primary location stays a label. So a manual create
    // inserts WITHOUT the primary location (the opening then lands in the
    // warehouse's Unplaced bucket, exactly as a create with no location always
    // has) and writes the label straight after. A typed rack still wins: the
    // auto-place below moves the stock from Unplaced onto it. Imports and the
    // PO paths keep their behaviour (they are not manual creates).
    // Only when there is opening stock: with none nothing is opened, and the
    // primary can ride the insert as it always has.
    const primaryIsLabelOnly =
      isManualCreatePath && !!input.primaryLocationId && input.quantityOnHand > 0;

    const { data, error } = await this.ctx.supabase
      .from('inventory_items')
      .insert({
        organization_id: this.ctx.organizationId,
        warehouse_id: resolvedWarehouseId,
        charter_id: resolvedCharterId,
        sku,
        barcode: input.barcode ?? null,
        model_number: input.modelNumber ?? null,
        name: input.name,
        description: input.description ?? null,
        category_id: input.categoryId ?? null,
        supplier_id: input.supplierId ?? null,
        // See primaryIsLabelOnly: written as a label after the opening.
        primary_location_id: primaryIsLabelOnly ? null : (input.primaryLocationId ?? null),
        unit_cost: input.unitCost,
        retail_price: input.retailPrice,
        // Inserted with nothing on hand; open_item_stock records the opening
        // quantity right after.
        quantity_on_hand: 0,
        reorder_point: input.reorderPoint,
        reorder_quantity: input.reorderQuantity,
        // Counting unit: an EXPLICIT input always wins, including an explicit
        // 'unit'; the category default (PAIR for shoes) applies only when the
        // caller omitted the field entirely. The old spelling compared against
        // 'unit' as a stand-in for "unset", which quietly re-wrote a sibling
        // copied off a real 'unit' row. DISPLAY convention only — there is no
        // conversion anywhere, and `profile.countingUnit` falls back to 'unit',
        // so a category with no default is byte-identical to before.
        unit_of_measure: input.unitOfMeasure ?? profile.countingUnit,
        bin_location: input.binLocation ?? null,
        tracking_type: stampedTrackingType,
        group_id: resolvedGroupId,
        // NORMALIZED for matching; the ORIGINAL keeps what was actually typed,
        // verbatim and never cleaned up (0298's contract, same as the bulk path).
        variant_size: normalizedVariantSize,
        variant_size_original: input.variantSizeOriginal ?? rawVariantSize,
        variant_size_system: resolvedSizeSystem,
        variant_width: input.variantWidth ?? null,
        variant_fit: input.variantFit ?? null,
        variant_color: input.variantColor ?? null,
        jersey_number: input.jerseyNumber ?? null,
        player_name: input.playerName ?? null,
        variant_key: resolvedVariantKey,
        ...(lotSerialEnabled
          ? {
              shelf_life_days: input.shelfLifeDays ?? null,
              expiry_policy: input.expiryPolicy ?? 'warn',
            }
          : {}),
        item_type: input.itemType,
        custom_fields: input.customFields,
        status: input.status,
        is_rental: input.isRental ?? false,
        // Only PO-driven creation paths pass this (see the method doc);
        // omit otherwise so the column's DB default (false) applies.
        // Guarded on qty <= 0: the clearing trigger fires on UPDATE only,
        // so an insert born WITH stock must never carry the flag.
        ...(opts.awaitingFirstReceipt && !(input.quantityOnHand > 0)
          ? { awaiting_first_receipt: true }
          : {}),
        // A copy of a record hidden from new ordering stays hidden (0413).
        ...(opts.orderCatalogVisible === false ? { order_catalog_visible: false } : {}),
        created_by: this.ctx.userId,
        updated_by: this.ctx.userId,
      })
      .select('*')
      .single();

    if (error) {
      if (error.code === '23505') {
        throw await this.skuTakenError(sku, resolvedCharterId ?? null, input.binLocation ?? null);
      }
      throw new ServiceError('internal_error', error.message);
    }
    // Right after the insert, before the opening movement and auto-place can
    // throw: the row exists from here on whatever happens next.
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'item.create');
    // Same reason: the row takes part in semantic search whatever happens
    // next. Held by keepAlive, never awaited (see embedInBackground).
    embedInBackground([data.id as string], this.ctx);

    // Audited before the opening, as the sized run is: the row exists from
    // here on whatever happens to the opening below, and an item that exists
    // with no 'created' event is a hole in the trail no later step can fill.
    void audit(
      {
        event: 'inventory.item.created',
        entityType: 'inventory_item',
        entityId: data.id as string,
        warehouseId: resolvedWarehouseId,
      },
      this.ctx,
    );

    // VARIANT PROVENANCE. 'sports.variant.created' / '.imported' were declared
    // in the audit union and emitted by nothing — vocabulary no reviewer could
    // ever see. A minted `variant_key` is exactly the moment a variant's
    // IDENTITY comes into existence, and "did a person add this size or did an
    // import invent it?" is the first question asked when a group later looks
    // wrong. `opts.source` is the only thing that separates the two, because
    // both surfaces reach this one method.
    if (resolvedVariantKey) {
      void audit(
        {
          event: opts.source === 'import' ? 'sports.variant.imported' : 'sports.variant.created',
          entityType: 'inventory_item',
          entityId: data.id as string,
          warehouseId: resolvedWarehouseId,
          extra: {
            group_id: resolvedGroupId,
            variant_key: resolvedVariantKey,
            variant_size: normalizedVariantSize,
          },
        },
        this.ctx,
      );
    }

    // The primary location as a label (see primaryIsLabelOnly), written by
    // the step after the opening, and by the opening's catch for a member
    // without stock rights. Never throws: the item is saved whatever happens
    // here, so a refusal costs the label, which is reported.
    const writePrimaryLabel = async (): Promise<void> => {
      try {
        const { data: labelled, error: labelErr } = await this.ctx.supabase
          .from('inventory_items')
          .update({ primary_location_id: input.primaryLocationId })
          .eq('organization_id', this.ctx.organizationId)
          .eq('id', data.id as string)
          .select('primary_location_id')
          .maybeSingle();
        if (labelErr || !labelled) {
          void reportError(new Error(labelErr ? rawErrorText(labelErr) : 'no row updated'), {
            tag: 'inventory.create.primary_location_label',
            level: 'warning',
            organizationId: this.ctx.organizationId,
          });
        } else {
          (data as { primary_location_id: string | null }).primary_location_id =
            (labelled as { primary_location_id: string | null }).primary_location_id;
        }
      } catch (labelThrew) {
        void reportError(labelThrew, {
          tag: 'inventory.create.primary_location_label',
          level: 'warning',
          organizationId: this.ctx.organizationId,
        });
      }
    };

    // Opening stock through the stock ledger: the holding,
    // on-hand and the 'initial' movement attributed to the creator, in one
    // transaction. With a primary that is only a label the insert carried no
    // primary, so the stock waits in Unplaced and the movement's destination
    // is null; otherwise it lands at a valid site primary, which the movement
    // names. On a failure the item stays at 0 with nothing written, and the
    // helper throws the "saved with zero on hand" sentence. BEFORE the
    // label write and the auto-place below: neither may run on stock that was
    // never recorded.
    if (input.quantityOnHand > 0) {
      let opened: Map<string, number>;
      try {
        opened = await openItemStockOrThrow(
          this.ctx,
          [{ itemId: data.id as string, quantity: input.quantityOnHand }],
          { tag: '[create]', subject: 'This item was', pronoun: 'its', invalidateLabel: 'item.open_stock' },
        );
      } catch (e) {
        // A member without stock rights: nothing was opened and nothing will
        // be, so the label that only waited for the opening is written and
        // the saved item is as one added with no quantity would be. Any other
        // failure (a lost answer among them) leaves the label unwritten: an
        // opening that still lands must find no primary on the row.
        if (primaryIsLabelOnly && openingRefusedForStockPermission(e)) await writePrimaryLabel();
        throw e;
      }
      // The helper throws unless this id was opened; set only what it answered.
      const q = opened.get(data.id as string);
      if (q !== undefined) (data as { quantity_on_hand: number }).quantity_on_hand = q;
    }

    // The primary location, as a label only (see primaryIsLabelOnly). The stock
    // is already opened in Unplaced; nothing reacts to this column changing.
    // AFTER the opening: written before it, the label would make
    // open_item_stock put the stock at the site instead of Unplaced (#253).
    // FAIL-SOFT: the item and its stock are saved whatever happens here, so a
    // refusal (a custom role with items:create but not items:update) costs the
    // label, which is reported, never the create.
    if (primaryIsLabelOnly) await writePrimaryLabel();

    // ── Manual auto-place (owner request 2026-08-04) ────────────────────────
    // "type a rack, enter a starting quantity, the stock lands on that rack"
    // — no Unplaced/awaiting-put-away chip for a hand-typed item.
    //
    // Never writes a RACK into `primary_location_id` (it stays the caller's
    // SITE, as a label since 2026-09-24; see primaryIsLabelOnly above, which is
    // also why the stock is seeded in Unplaced rather than at that site).
    // `primary_location_id` is read far beyond
    // the seeding trigger: the location FILTER (instant-mode.ts) checks it
    // against a SITES-ONLY set, exports resolve it unscoped into a "Primary
    // location" column, and pickers/forms all assume a site. Stamping a rack
    // id onto it made auto-placed items vanish from every location-filtered
    // view and leak a duplicate rack label into exports — caught in review.
    //
    // Instead: let the opening (open_item_stock, which writes
    // the item's first item_stock_levels row by 0199's rule) put the stock in
    // the warehouse's Unplaced bucket on this path, since the insert carries
    // no primary location when there is stock — and
    // THEN reuse the bulk "Set rack" placement path: resolve-or-create the
    // typed rack (findOrCreateRackLocation — the SAME helper, SAME dedup,
    // SAME 23505-race retry the bulk fix uses) and transferStock the
    // freshly-seeded holding onto it. One shared placement code path, a
    // truthful ledger ('initial' → 'transfer', exactly what a human put-away
    // writes), and zero change to what primary_location_id means anywhere
    // else in the app.
    //
    // FAIL-SOFT: awaited with a catch-all — any failure (rack resolve/create,
    // the holdings read, or the transfer itself) leaves the item created with
    // its stock exactly where the opening put it (today's behavior). A
    // placement hiccup must never undo or block a create that already
    // succeeded.
    //
    // `mayCreateRack` (2026-10-24): an unconfirmed create only ever FINDS the
    // rack. The question above already refused one that did not exist, so
    // this matters only when the rack disappears between that read and this
    // one: the stock then stays in Unplaced and the caller is told, rather
    // than a rack nobody confirmed being created after all.
    let placement: ManualPlacementOutcome | null = null;
    if (placesOnTypedRack) {
      placement = await this.placeManualCreateOnRack(
        [data.id as string],
        resolvedWarehouseId,
        typedBinLabel,
        { mayCreateRack },
      ).catch((e) => {
        console.error('[manual create] auto-place failed', {
          itemId: data.id,
          error: e instanceof Error ? e.message : String(e),
        });
        // The helper absorbs its own per-item failures, so reaching here means
        // the whole pass died and nothing about it can be claimed. Report the
        // item as not placed — erring toward the warning, since the silent
        // version of this is the defect.
        return {
          rackName: typedBinLabel,
          failedItemIds: [data.id as string],
        } satisfies ManualPlacementOutcome;
      });
    }

    // The row, PLUS what the auto-place managed — on one object rather than a
    // wrapper, because every consumer reads `.id` off this and a reshape would
    // ripple for no gain. `placementFailed` is a synthetic field and not a
    // column: it is named distinctly from anything `inventory_items` carries
    // so it cannot be mistaken for one if this object is ever spread.
    return {
      ...data,
      placementFailed:
        placement && placement.failedItemIds.length > 0
          ? { rackName: placement.rackName, count: placement.failedItemIds.length }
          : null,
    };
  }

  /**
   * Clone an existing item to a new physical location. Passes the
   * original SKU straight through — the (org, sku, bin_location)
   * partial unique index from migration 0126 lets the same SKU live
   * at multiple racks, so we don't need to mangle it with a suffix.
   * Same SKU at the SAME bin_location still 23505s (rendered to the
   * user as a friendly "already exists at this rack" error).
   *
   * Returns the copy's id and, like create(), whether its stock did NOT reach
   * the rack the dialog named (`placementFailed`, 2026-10-25), so the dialog
   * can say so instead of only "Duplicated". A book copy's stock waits in
   * Unplaced (see moveSeededStockToUnplaced); `stockLeftAt` is present only
   * when it could not be moved there, and names where it was left.
   */
  async duplicateItem(input: DuplicateItemInput): Promise<{
    id: string;
    placementFailed: PlacementFailure | null;
    stockLeftAt?: StockLeftAtSite;
  }> {
    assertPermission(this.ctx, 'items:create');

    // Load the original SKU so we can pass it through to the RPC.
    const { data: original, error: origErr } = await this.ctx.supabase
      .from('inventory_items')
      .select('sku, warehouse_id, charter_id, item_type')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', input.originalId)
      .maybeSingle();
    if (origErr || !original) {
      throw new ServiceError('not_found', 'Original item no longer exists.');
    }
    const sku = (original as { sku: string }).sku;
    const originalWarehouseId = (original as { warehouse_id: string | null }).warehouse_id;
    // The branch below follows the request's type, and duplicate_inventory_item
    // (0299) follows the ORIGINAL's: a book sent as a product would be placed
    // onto a bare rack with its crate fields dropped, a product sent as a book
    // would keep its stock off its rack. The dialog sends the record's own
    // type, so a mismatch is a stale tab or a hand-made request: refused
    // before anything is written.
    const originalType = (original as { item_type?: unknown }).item_type;
    if (
      typeof originalType === 'string' &&
      (originalType === 'book') !== (input.itemType === 'book')
    ) {
      throw new ServiceError(
        'validation_error',
        'This record is not the type this duplicate was opened for. Reload the page and try again.',
      );
    }

    // Compose bin_location label + RPC overrides per branch.
    const overrides: Record<string, unknown> = {
      sku,
      quantity: input.quantity,
    };
    // DECOMPOSE the duplicate dialog's rack fields — a user duplicating an item
    // onto "22-B" types the label they read off the shelf.
    const dupRack = normalizeRackFields({ number: input.rackNumber, row: input.rackRow });
    const rackLabel = formatRackLabel(dupRack);
    if (input.itemType === 'book') {
      overrides.book_rack_number = dupRack.number;
      overrides.book_rack_row = dupRack.row;
      // NORMALISE on write — the item summary's crate color is compared and
      // rendered through the CRATE_COLORS registry, so mixed case must not
      // enter it any more than it may enter locations.crate_color.
      overrides.book_crate_color = normalizeCrateColorForWrite(input.crateColor);
      overrides.book_crate_number = input.crateNumber;
      overrides.bin_location = `${rackLabel} · ${input.crateColor}${input.crateNumber}`;
    } else {
      overrides.rack_number = dupRack.number;
      overrides.rack_row = dupRack.row;
      overrides.bin_location = rackLabel;
    }

    // Variant overrides (migration 0299). The RPC distinguishes an ABSENT key
    // (inherit the original) from a key PRESENT WITH null (clear the field),
    // so only set one the caller actually supplied. `undefined` would be
    // dropped by JSON serialisation anyway, but leaving the key out keeps the
    // two states explicit at this seam.
    if (input.variantSize !== undefined) overrides.variant_size = input.variantSize;
    if (input.variantSizeOriginal !== undefined)
      overrides.variant_size_original = input.variantSizeOriginal;
    if (input.variantSizeSystem !== undefined)
      overrides.variant_size_system = input.variantSizeSystem;
    if (input.variantWidth !== undefined) overrides.variant_width = input.variantWidth;
    if (input.variantFit !== undefined) overrides.variant_fit = input.variantFit;
    if (input.variantColor !== undefined) overrides.variant_color = input.variantColor;
    if (input.jerseyNumber !== undefined) overrides.jersey_number = input.jerseyNumber;
    if (input.playerName !== undefined) overrides.player_name = input.playerName;
    // variant_key is SERVER-COMPUTED only (buildVariantKey) — never accepted
    // from the client, so the RPC deliberately ignores any variant_key in
    // p_overrides. When a variant attribute IS overridden the copied key would
    // be stale, so 0299 CLEARS it to NULL and leaves the recompute to this
    // service. Track whether that happened so we can do exactly that below.
    const variantOverrideKeys = [
      'variant_size',
      'variant_size_system',
      'variant_width',
      'variant_fit',
      'variant_color',
      'jersey_number',
    ] as const;
    const variantAttributesOverridden = variantOverrideKeys.some((k) => k in overrides);

    // A copy whose size, size system or number is overridden is judged as an
    // edit of those values in the original's category, which the copy keeps
    // (B27, integrator decision 2026-10-25): no number where the product type
    // has none, a size the scale holds, and no required value cleared. Before
    // the copy is made, so a refusal leaves nothing behind.
    if (
      input.variantSize !== undefined ||
      input.variantSizeSystem !== undefined ||
      input.jerseyNumber !== undefined
    ) {
      // Its own read, made only for an override (no screen sends one today):
      // a plain duplicate reads what it always read. Fail-closed.
      const { data: variantRow, error: variantErr } = await this.ctx.supabase
        .from('inventory_items')
        .select('category_id, variant_size, variant_size_system, jersey_number')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', input.originalId)
        .maybeSingle();
      if (variantErr) throw new ServiceError('internal_error', variantErr.message);
      if (!variantRow) throw new ServiceError('not_found', 'Original item no longer exists.');
      const row = variantRow as {
        category_id: string | null;
        variant_size: string | null;
        variant_size_system: string | null;
        jersey_number: string | null;
      };
      const stored: VariantRuleValues = {
        size: row.variant_size ?? null,
        sizeSystem: row.variant_size_system ?? null,
        jerseyNumber: row.jersey_number ?? null,
      };
      const copyProfile = await resolveTrackingProfile(
        this.ctx,
        row.category_id ?? null,
        this.trackingProfiles,
      );
      let copyScale: { sizeSystem: string | null; allowedSizes: Set<string> | null } | null = null;
      await this.assertVariantChangeAllowed({
        profile: copyProfile,
        categoryChanged: false,
        stored,
        next: {
          // The RPC stores '' as NULL (0299 nullif), so an empty override clears.
          size: input.variantSize !== undefined ? input.variantSize?.trim() || null : stored.size,
          sizeSystem:
            input.variantSizeSystem !== undefined ? input.variantSizeSystem : stored.sizeSystem,
          jerseyNumber:
            input.jerseyNumber !== undefined
              ? normalizeJerseyNumber(input.jerseyNumber)
              : stored.jerseyNumber,
        },
        loadScale: async () => (copyScale ??= await this.loadSizeScale(copyProfile.sizeScaleId)),
      });
    }

    // The new-rack question (2026-10-24), create()'s rule: the copy's stock is
    // about to be moved onto the rack the dialog names (the placement below),
    // so a rack that does not exist is refused BEFORE the copy is made, unless
    // the person confirmed it. Books are never placed by a duplicate.
    const placesCopyOnRack =
      input.itemType !== 'book' &&
      !!rackLabel &&
      !!originalWarehouseId &&
      Number(input.quantity) > 0;
    const mayCreateRack = input.itemType === 'product' && input.confirmNewRack === true;
    if (placesCopyOnRack && !mayCreateRack && originalWarehouseId) {
      await this.refuseUnconfirmedNewRack(originalWarehouseId, rackLabel, Number(input.quantity));
    }

    const { data: newId, error: rpcErr } = await this.ctx.supabase.rpc(
      'duplicate_inventory_item',
      { p_original_id: input.originalId, p_overrides: overrides },
    );
    if (rpcErr) {
      if (rpcErr.code === 'P0002') {
        throw new ServiceError('not_found', 'Original item no longer exists.');
      }
      // open_item_stock refuses a member who may not add stock: no copy
      // was made. Read by SQLSTATE and hint, never by message text.
      if (rpcErr.code === '42501' && (rpcErr as { hint?: string | null }).hint === 'stock:adjust') {
        throw new ServiceError(
          'forbidden',
          'You do not have permission to add stock, so the copy was not made. Set the quantity to 0 to copy it without stock.',
        );
      }
      if (rpcErr.code === '23505') {
        // The copy keeps the original's SKU and charter (0299); only its rack
        // label is new, so that is the slot that collided.
        throw await this.skuTakenError(
          sku,
          (original as { charter_id: string | null }).charter_id ?? null,
          (overrides.bin_location as string | null) ?? null,
          undefined,
          'duplicate',
        );
      }
      throw new ServiceError('internal_error', rpcErr.message);
    }
    // duplicate_inventory_item inserted the copy and opened its stock through
    // open_item_stock.
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'item.duplicate');
    // 0299 copies no embedding ("derived, rebuilt by their own paths"), and
    // until now no path rebuilt it: a duplicate was invisible to semantic
    // search. Embedded now, held by keepAlive, never awaited.
    embedInBackground([newId as string], this.ctx);

    // Recompute the identity 0299 cleared. `buildVariantKey` lives in
    // packages/core and is the ONE place a key is built, so the recompute reads
    // the row's FINAL column values back (the RPC merged overrides with the
    // original's) rather than re-deriving them from the request. Leaving the
    // key NULL would take the duplicate out of every variant lookup and let a
    // later import create a second row for the same physical variant.
    if (variantAttributesOverridden) {
      await this.recomputeVariantKey(newId as string);
    }

    // ═══ PUT THE COPY ON THE RACK THE DIALOG ASKED FOR (2026-09-24) ═══
    // duplicate_inventory_item (0299) copies the original's primary location
    // (a SITE such as "Warehouse A"), and tg_seed_initial_level seeds the copy's stock
    // AT that site: counted as placed, missing from the put-away list, and
    // shown as "No rack" — the owner's Warehouse A report, on the Duplicate button.
    // The dialog REQUIRES a rack, and nothing ever moved the stock onto it.
    // Same fix as a manual create: move whatever was seeded onto the typed
    // rack with the shared placement helper. Books keep their crate-aware
    // path unchanged. FAIL-SOFT: the copy already exists; a placement that
    // cannot run is reported, never fatal. Unconfirmed, it only FINDS the rack.
    //
    // Reported to the PERSON too (2026-10-25), not only to Sentry: the dialog
    // said "Duplicated" over a copy whose stock was still at the original's
    // site. A placement that died outright counts as not placed, as in
    // create(): the silent version is the defect.
    let placementFailed: PlacementFailure | null = null;
    if (placesCopyOnRack && originalWarehouseId) {
      const outcome = await this.placeManualCreateOnRack(
        [newId as string],
        originalWarehouseId,
        rackLabel,
        { mayCreateRack },
      ).catch((e: unknown): ManualPlacementOutcome => {
        void reportError(new Error(rawErrorText(e)), {
          tag: 'inventory.duplicate.place_on_rack',
          level: 'warning',
          organizationId: this.ctx.organizationId,
        });
        return { rackName: rackLabel, failedItemIds: [newId as string] };
      });
      if (outcome.failedItemIds.length > 0) {
        void reportError(new Error(`duplicate not placed on ${outcome.rackName}`), {
          tag: 'inventory.duplicate.place_on_rack',
          level: 'warning',
          organizationId: this.ctx.organizationId,
        });
        placementFailed = { rackName: outcome.rackName, count: outcome.failedItemIds.length };
      }
    }

    // ═══ A BOOK COPY'S STOCK WAITS IN UNPLACED (B28, 2026-10-25) ═══
    // A book is never placed by a duplicate (its crate is chosen at put-away),
    // so its copy kept the seed above: AT the original's site. The no-rack rule
    // (#253) puts stock nobody placed in Unplaced, awaiting put-away.
    let stockLeftAt: StockLeftAtSite | null = null;
    if (input.itemType === 'book' && Number(input.quantity) > 0) {
      // 0299 writes the requested quantity as the copy's quantity_on_hand.
      stockLeftAt = await this.moveSeededStockToUnplaced(
        newId as string,
        originalWarehouseId,
        Number(input.quantity),
      );
    }

    void audit(
      {
        event: 'inventory.item.duplicated',
        entityType: 'inventory_item',
        entityId: newId as string,
        extra: { source_item_id: input.originalId, sku },
      },
      this.ctx,
    );

    return { id: newId as string, placementFailed, ...(stockLeftAt ? { stockLeftAt } : {}) };
  }

  /**
   * THE NO-RACK RULE FOR A DUPLICATED BOOK (owner rule 2026-09-24, #253; the
   * book half B28, 2026-10-25).
   *
   * duplicate_inventory_item (0299) copies the original's primary location (a
   * SITE such as "Warehouse A", the only kind of place the primary-location picker
   * offers), and tg_seed_initial_level (0199) seeds the copy's opening stock AT
   * that site: counted as placed, never on the put-away list, and shown as "No
   * rack". A product copy is then moved onto the rack its dialog names. A book
   * copy is not (its crate is chosen at put-away, where the crate rules run:
   * placing a book onto a bare rack is what erased Maus I's crate), so its
   * stock stayed at the site. The rule a manual create follows since #253:
   * stock nobody placed waits in the warehouse's Unplaced bucket, awaiting
   * put-away, and the primary location stays a label. The copy keeps its
   * primary location, rack and crate labels; only the holding moves.
   *
   * Moves every holding of the copy that sits anywhere but a system bucket to
   * the warehouse's Unplaced bucket, through transferStock: the ledger reads
   * 'initial' at the site and then a 'transfer' to Unplaced, the same shape as
   * a product copy's move onto its rack. A holding the trigger already put in
   * Unplaced (an original with no primary location) stays.
   *
   * FAIL-SOFT, REPORTED: the copy exists whatever happens here. A move that
   * cannot run leaves the stock where it was seeded; the answer names that
   * place so the dialog can say so, and Sentry hears of it. Null: nothing was
   * left outside Unplaced.
   *
   * ONLY WHAT THE READS ACCOUNT FOR IS SUCCESS (integrator decision, B28
   * 2026-10-25). The holdings are read through the caller's own client: since
   * 0371 a member below manager reads them only in the warehouses they are
   * assigned to (staff with the 0280 all-warehouses setting too, see
   * seesEveryHolding), and the seed trigger can fail without failing the copy
   * (0199 swallows its error). An empty answer is therefore not "nothing left
   * outside Unplaced". `quantity` is the copy's quantity_on_hand (0299 writes
   * the request's quantity), and the holdings must add up to it: the visible
   * ones, and when they fall short, for a caller below manager, the totals out
   * of view (hiddenHoldingsFor, read alongside). Stock out of view counts only
   * when it is in Staging or Unplaced, which is where this move would put it
   * (unaccountedCopyStock has the rule). Placed stock out of view, a total
   * that still differs, a failed read the answer depends on, or a holding
   * whose location row the caller cannot read (a left embed, so it arrives
   * with `locations` null instead of vanishing from an inner join) answers
   * `{ locationName: null }` and is reported: the dialog then says the stock
   * may not have reached Unplaced. The holdings that can be seen are still
   * moved.
   */
  private async moveSeededStockToUnplaced(
    itemId: string,
    warehouseId: string | null,
    quantity: number,
  ): Promise<StockLeftAtSite | null> {
    const report = (detail: string) =>
      void reportError(new Error(detail), {
        tag: 'inventory.duplicate.book_to_unplaced',
        level: 'warning',
        organizationId: this.ctx.organizationId,
      });

    type SeededHolding = {
      item_id: string;
      location_id: string;
      quantity: number | string;
      locations: { name: string | null; kind: string | null; type: string | null } | null;
    };
    // Both reads at once; hiddenHoldingsFor never throws, and managers and
    // above skip its call (they read every holding).
    const [read, elsewhere] = await Promise.all([
      this.holdingsForItemIds<SeededHolding>(
        [itemId],
        'item_id, location_id, quantity, locations(name, kind, type)',
      ).then(
        (rows) => ({ ok: true as const, rows }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
      this.hiddenHoldingsFor([itemId]),
    ]);
    if (!read.ok) {
      report(rawErrorText(read.error));
      return { locationName: null };
    }
    // A row for another item is never trusted (placeManualCreateOnRack's rule).
    const rows = read.rows.filter((r) => r.item_id === itemId);

    const unaccounted = unaccountedCopyStock(rows, elsewhere, itemId, quantity);
    if (unaccounted) report(`book duplicate's stock not accounted for: ${unaccounted}`);
    const unknownPlace: StockLeftAtSite = { locationName: null };

    // Only a holding whose place is known and is not Staging or Unplaced.
    const seeded = rows.filter((r) => r.locations && !isSystemLocation(r.locations));
    if (seeded.length === 0) return unaccounted ? unknownPlace : null;
    const leftAt: StockLeftAtSite = unaccounted
      ? unknownPlace
      : { locationName: seeded[0]?.locations?.name ?? null };

    // The warehouse's own Unplaced bucket (every warehouse has one: 0188's
    // trigger and backfill), in this organization, never an archived one.
    if (!warehouseId) {
      report('book duplicate has no warehouse to hold its Unplaced stock');
      return leftAt;
    }
    const { data: bucket, error: bucketErr } = await this.ctx.supabase
      .from('locations')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('warehouse_id', warehouseId)
      .eq('kind', 'unplaced')
      .is('deleted_at', null)
      .limit(1)
      .maybeSingle();
    const bucketId = (bucket as { id?: string } | null)?.id ?? null;
    if (bucketErr || !bucketId) {
      report(bucketErr ? rawErrorText(bucketErr) : 'no Unplaced bucket in the warehouse');
      return leftAt;
    }

    let failed = false;
    const transferAudits: AuditPayload[] = [];
    try {
      for (const row of seeded) {
        try {
          await this.transferStock(
            {
              itemId,
              fromLocationId: row.location_id,
              toLocationId: bucketId,
              quantity: Number(row.quantity),
              notes: 'Duplicated without a placement: awaiting put-away',
            },
            { auditInto: transferAudits },
          );
        } catch (e) {
          report(rawErrorText(e));
          failed = true;
        }
      }
    } finally {
      if (transferAudits.length > 0) await auditMany(transferAudits, this.ctx);
    }
    if (failed) return leftAt;
    return unaccounted ? unknownPlace : null;
  }

  /**
   * Load a size scale's system and its legal values.
   *
   * Returns `allowedSizes: null` when the category has no scale — that is
   * every category in every org today, and it means "accept any size" rather
   * than "accept none". Both the printed `value` and the stored `normalized`
   * form are admitted, upper-cased, because `normalizeSizeValue` upper-cases
   * alpha sizes and leaves numerics alone.
   */
  private async loadSizeScale(
    sizeScaleId: string | null,
  ): Promise<{ sizeSystem: string | null; allowedSizes: Set<string> | null }> {
    if (!sizeScaleId) return { sizeSystem: null, allowedSizes: null };
    const { data: scale, error: scaleErr } = await this.ctx.supabase
      .from('size_scales')
      .select('id, size_system')
      .eq('id', sizeScaleId)
      .is('deleted_at', null)
      .maybeSingle();
    if (scaleErr) throw new ServiceError('internal_error', scaleErr.message);
    if (!scale) return { sizeSystem: null, allowedSizes: null };

    const { data: values, error: valErr } = await this.ctx.supabase
      .from('size_scale_values')
      .select('value, normalized')
      .eq('size_scale_id', sizeScaleId);
    if (valErr) throw new ServiceError('internal_error', valErr.message);
    const rows = (values ?? []) as Array<{ value: string; normalized: string }>;
    // A scale with no values yet must not lock the whole category out.
    if (rows.length === 0) {
      return { sizeSystem: (scale as { size_system: string | null }).size_system, allowedSizes: null };
    }
    const allowed = new Set<string>();
    for (const r of rows) {
      if (r.value) allowed.add(r.value.toUpperCase());
      if (r.normalized) allowed.add(r.normalized.toUpperCase());
    }
    return {
      sizeSystem: (scale as { size_system: string | null }).size_system,
      allowedSizes: allowed,
    };
  }

  /**
   * The required attributes `values` would be refused for under `resolved`'s
   * profile (core requiredAttributeProblems, the rule create() enforces), in
   * an edit's words: an edit has no size chips, so a missing size is "enter a
   * size" alone.
   *
   * The category's size scale fills an omitted size system once a size is
   * given, as create() stores it, so its system is read only when it can
   * decide the answer: a required size system, a size, and no system of the
   * row's own. `loadScale` reuses a scale the caller already read.
   */
  private async requiredAttributeProblemsFor(
    resolved: ResolvedTrackingProfile,
    values: {
      variantSize: string | null;
      variantSizeSystem: string | null;
      jerseyNumber: string | null;
    },
    loadScale?: () => Promise<{ sizeSystem: string | null }>,
  ): Promise<RequiredAttributeProblem[]> {
    const p = resolved.profile;
    if (!p) return [];
    const scaleDecides =
      p.requiredAttributes.includes('size_system') &&
      (values.variantSize ?? '').trim().length > 0 &&
      (values.variantSizeSystem ?? '').trim().length === 0;
    const scaleSizeSystem = scaleDecides
      ? (await (loadScale ? loadScale() : this.loadSizeScale(resolved.sizeScaleId))).sizeSystem
      : null;
    return requiredAttributeProblems(p, values, { scaleSizeSystem, sizeRunAvailable: false });
  }

  /**
   * The Sports rules a change to a row's variant values, or a move to another
   * category, must meet (B27; integrator decision 2026-10-25). They are
   * create()'s rules, applied to what the change touches: each value is
   * checked when it CHANGED or when the row MOVES to another category, so a
   * row that stays where it is keeps a value that predates a rule (an older
   * Jersey without a size still saves a price edit), and a move is judged as a
   * new item in the landing category would be.
   *
   *   - a jersey number on a product type that does not use numbers;
   *   - a size the landing category's size scale does not hold (normalized
   *     first, as create() compares it). `sizeChecked` says the caller already
   *     checked this exact size against that scale;
   *   - a required size, size system or number left missing, while the
   *     `sports` module is on (the item form asks for them only then). On a
   *     move every missing one is refused; in place, only one this change
   *     introduces (core introducedRequiredAttributeProblems).
   *
   * Throws the first refusal, before the caller writes anything. The
   * entitlement (a move INTO a Sports category needs the module) is the
   * caller's first check, as it is create()'s.
   */
  private async assertVariantChangeAllowed(input: {
    /** The category the row lands in. */
    profile: ResolvedTrackingProfile;
    categoryChanged: boolean;
    stored: VariantRuleValues;
    next: VariantRuleValues;
    /** The landing category's size scale, read at most once. */
    loadScale: () => Promise<{ sizeSystem: string | null; allowedSizes: Set<string> | null }>;
    sizeChecked?: boolean;
  }): Promise<void> {
    const { profile, categoryChanged, stored, next, loadScale } = input;

    if (next.jerseyNumber && (categoryChanged || next.jerseyNumber !== stored.jerseyNumber)) {
      assertJerseyNumberAllowed(profile.profile, next.jerseyNumber);
    }

    if (next.size && !input.sizeChecked && (categoryChanged || next.size !== stored.size)) {
      const { sizeSystem: scaleSizeSystem, allowedSizes } = await loadScale();
      if (allowedSizes) {
        // Read in the row's system when it is one of the vocabulary's, else
        // the scale's: a stored free-text system is no system at all.
        const normalized = normalizeSizeValue(
          next.size,
          asSizeSystem(next.sizeSystem) ?? scaleSizeSystem,
        );
        if (!normalized || !allowedSizes.has(normalized.toUpperCase())) {
          throw new ServiceError(
            'validation_error',
            `"${next.size}" is not a size in this category's size scale.`,
            {
              code: 'SHOE_SIZE_REQUIRED',
              field: 'variantSize',
              reason: INVALID_ATTRIBUTE_VALUE_REASON,
            },
          );
        }
      }
    }

    if (profile.profile && this.ctx.enabledModules.has('sports')) {
      const asValues = (v: VariantRuleValues) => ({
        variantSize: v.size,
        variantSizeSystem: v.sizeSystem,
        jerseyNumber: v.jerseyNumber,
      });
      const after = await this.requiredAttributeProblemsFor(profile, asValues(next), loadScale);
      if (after.length > 0) {
        const before = categoryChanged
          ? []
          : await this.requiredAttributeProblemsFor(profile, asValues(stored), loadScale);
        const [introduced] = introducedRequiredAttributeProblems(before, after);
        if (introduced) throw requiredAttributeRefusal(introduced);
      }
    }
  }

  /**
   * Rebuild `variant_key` for one item from its own persisted attributes.
   *
   * The single recompute seam. Called after `duplicate_inventory_item` clears
   * the key on an attribute override (0299); a variant with a NULL key is
   * invisible to the group roll-up's `count(distinct variant_key)` and to the
   * import matcher, so the row is repaired rather than left half-identified.
   *
   * Best-effort by design: the duplicate itself already exists and is correct
   * in every other respect, so a failure here is logged, not thrown — the same
   * posture as the movement-log writeback below.
   */
  private async recomputeVariantKey(itemId: string): Promise<void> {
    const { data, error } = await this.ctx.supabase
      .from('inventory_items')
      .select(
        'variant_size, variant_size_system, variant_width, variant_fit, variant_color, jersey_number, player_name',
      )
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', itemId)
      .maybeSingle();
    if (error || !data) {
      console.warn('[recomputeVariantKey] read failed', error?.message ?? 'row not found');
      return;
    }
    const row = data as Record<string, string | null>;
    const variantKey = buildVariantKey({
      size: row.variant_size,
      sizeSystem: row.variant_size_system,
      width: row.variant_width,
      fit: row.variant_fit,
      color: row.variant_color,
      jerseyNumber: row.jersey_number,
    });
    const { error: updErr } = await this.ctx.supabase
      .from('inventory_items')
      .update({ variant_key: variantKey })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', itemId);
    if (updErr) {
      console.warn('[recomputeVariantKey] update failed', updErr.message);
      return;
    }
    // variant_key is a list column and the write bumps updated_at.
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'item.recompute_variant_key');
  }

  /**
   * Batch-create N inventory items in one transaction-ish flow. Hoists the
   * permission / plan-limit / warehouse-access / charter-pair checks out of
   * the per-row loop and does ONE INSERT for inventory_items + ONE for
   * stock_movements.
   *
   * Compared to looping `create()` per book this drops ~5N round-trips down
   * to ~7 total for a 100-row import, which is the difference between
   * "Vercel 504 around row 50" and "comfortably under 60s." See
   * BooksImportService.execute for the AI-tools equivalent path.
   *
   * Collisions on barcode are detected via a pre-flight lookup and counted
   * as `skipped`, NOT thrown — matches the existing per-row action's
   * "conflict = skip" semantic. A Postgres-level 23505 still aborts the
   * whole batch (defensive), since the pre-flight is a snapshot read.
   */
  /**
   * Bulk-creates one inventory_items row per selected size in a single
   * insert. Used by the Items form when the selected category has
   * supports_sizes = true. Name + SKU + custom_fields.size are computed
   * per variant; all other fields are copied verbatim. Plan-limit check
   * runs once against the total variant count.
   *
   * Mirrors create()'s guards: warehouse resolution (forced for staff/
   * viewer, asserted for managers), charter-pair validation, and
   * stock_movements writeback after the insert so the audit trail +
   * dashboard sparklines stay accurate.
   */
  async bulkCreateSizedVariants(
    input: {
      baseName: string;
      baseSku: string | null;
      baseBarcode: string | null;
      description: string | null;
      categoryId: string;
      supplierId: string | null;
      warehouseId: string;
      charterId: string | null;
      primaryLocationId: string | null;
      binLocation: string | null;
      retailPrice: number;
      unitCost: number;
      reorderPoint: number;
      reorderQuantity: number;
      /** Omit to take the category's counting unit (PAIR for shoes); an explicit
       *  value — including 'unit' — always wins. Mirrors create(). */
      unitOfMeasure?: string;
      /** Structured rack stamp written to every variant's custom_fields.rack_number/rack_row. */
      rackNumber?: string | null;
      rackRow?: string | null;
      /**
       * Per-org custom field values applied to EVERY created variant. Reserved
       * keys (size, rack_number, rack_row, ...) are stripped — the variant
       * builder owns those.
       */
      customFields?: Record<string, unknown> | null;
      /**
       * The group these variants belong to. Optional and NULL by default: an
       * ungrouped size run behaves exactly as it did before the sports program.
       * Never inferred from the name (owner decision: no name-heuristic
       * grouping) — the caller either knows the group or there isn't one.
       */
      groupId?: string | null;
      /**
       * Sports (Task 11 review fix). The exact twin of `create()`'s field: when
       * the category resolves to a sports subcategory and no `groupId` was given,
       * the group is found-or-created from these attributes and its id stamped on
       * every row. `group_key` is computed by `ProductGroupsService`, never
       * accepted from a caller.
       */
      productGroup?: CreateProductGroupInput;
      /** An authorized mode override, gated by the same `resolveModeOverride`
       *  path `create()` uses (`sports:manage` + the subcategory's allowedModes). */
      trackingModeOverride?: TrackingMode;
      /**
       * Variant attributes SHARED by every row in the run. A jersey number is
       * worn in M and in XL (regression R3) and a colour is one colour across the
       * run, so these are per-RUN, unlike `size` which is per-row. All of them
       * feed the server-computed `variant_key` except `playerName`, which
       * `create()` also leaves out of variant identity.
       */
      variantWidth?: string | null;
      variantFit?: string | null;
      variantColor?: string | null;
      jerseyNumber?: string | null;
      playerName?: string | null;
      /**
       * A size is now free TEXT, not one of nine apparel letters. A shoe run is
       * '7'..'15' with halves and an apparel run is 'XS'..'5XL'; the authority is
       * the category's size scale (migration 0294), validated below.
       */
      variants: Array<{ size: string; quantity: number }>;
      /** The person's answer to "Create new rack?" — see create()'s question. */
      confirmNewRack?: boolean;
    },
    opts: {
      /** create()'s option of the same name: the phone build that asks on its own screen. */
      allowUnconfirmedNewRack?: boolean;
      /** create()'s option of the same name. */
      retryableWhenAccessUnreadable?: boolean;
    } = {},
  ): Promise<{
    rows: Array<{ id: string; name: string; sku: string }>;
    /**
     * Non-null ONLY when a typed rack was asked for and some of the run's
     * stock did not reach it. `null` covers both "everything placed" and "no
     * rack was typed", which are the same thing to a caller: nothing to warn
     * about.
     */
    placementFailed: { rackName: string; count: number } | null;
  }> {
    assertPermission(this.ctx, 'items:create');
    // Each size is inserted at 0 and its stock opened afterwards through
    // open_item_stock, so a negative quantity is refused before anything is written.
    if (input.variants.some((v) => v.quantity < 0)) {
      throw new ServiceError('validation_error', 'Enter 0 or more.', { field: 'variants' });
    }
    if (input.variants.length === 0) {
      throw new ServiceError(
        'validation_error',
        'Pick at least one size or change the category.',
      );
    }
    await assertPlanLimit(this.ctx, 'items', input.variants.length);

    // ── Size vocabulary + variant identity ──────────────────────────────────
    // The category decides the size system and, when it carries a size scale,
    // which sizes are legal at all. With no scale configured — every category
    // in every org today — any non-empty size is accepted and the behaviour is
    // unchanged apart from the nine-letter cap being gone.
    //
    // The mode override rides the SAME `resolveModeOverride` gate create()
    // uses — `sports:manage` plus the subcategory's own allowedModes — so the
    // sized path can never become the cheap way around a permission check.
    const profile = resolveModeOverride(
      this.ctx,
      await resolveTrackingProfile(this.ctx, input.categoryId, this.trackingProfiles),
      input.trackingModeOverride,
    );
    const { sizeSystem, allowedSizes } = await this.loadSizeScale(profile.sizeScaleId);

    // The category STAMPS tracking_type here exactly as it does in create().
    // This fan-out is sports-only sized apparel, so hardcoding 'none' meant a
    // SERIALIZED (or OPTIONAL_SERIALIZED) category produced untracked rows
    // through this path and tracked ones through create() — the same physical
    // product with two different receive-time contracts. There is no caller
    // trackingType on this path at all, so 'none' remains the answer for every
    // category that expresses no policy: unchanged for every org today.
    const stampedTrackingType =
      profile.isSports || profile.modeIsExplicit ? profile.trackingType : 'none';
    if (profile.isSports) assertModuleEnabled(this.ctx, 'sports');
    if (stampedTrackingType !== 'none') {
      // Same handoff as create(): a sports subcategory's serial modes are
      // granted by the `sports` module (asserted just above); everything else
      // — 'lot' anywhere, a serial mode from a non-sports category — is still
      // lot_serial's.
      const grantedBySports =
        profile.isSports &&
        (stampedTrackingType === 'serial' || stampedTrackingType === 'serial_optional');
      if (!grantedBySports) assertModuleEnabled(this.ctx, 'lot_serial');
    }

    let resolvedGroupId: string | null = input.groupId ?? null;
    if (resolvedGroupId) {
      // Attaching to a group is the `sports` entitlement — same gate create()
      // applies, so the two create paths cannot disagree.
      assertModuleEnabled(this.ctx, 'sports');
      // Confirm the group is ours BEFORE the insert. The RLS WITH CHECK arm
      // (product_group_in_org, 0298) would refuse a foreign group anyway, but
      // it surfaces as an opaque row-level-security error rather than a
      // sentence a user can act on.
      //
      // AN OWNERSHIP CHECK, NOT A STATUS CHECK — deliberately. The pickers that
      // offer a group to attach to (`candidates`, `listForPicker`) are active-
      // only, so an archived group id here was named by the caller; attaching to
      // one is the reversible state ProductGroupsService.archive() already
      // permits under acknowledgement, and restoring the group brings the whole
      // run back. Only `deleted_at` disqualifies a group from being written to.
      const { data: g, error: gErr } = await this.ctx.supabase
        .from('product_groups')
        .select('id')
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', resolvedGroupId)
        .is('deleted_at', null)
        .maybeSingle();
      if (gErr) throw new ServiceError('internal_error', gErr.message);
      if (!g) throw new ServiceError('not_found', 'That product group no longer exists.');
    }
    const seenVariantKeys = new Set<string>();
    /**
     * `variant_key` is SERVER-COMPUTED identity, always — the key decides which
     * physical stock a row merges with. Built ONCE here so the duplicate check
     * below and the insert further down can never disagree, and shaped exactly
     * like create()'s call: `playerName` is deliberately absent from both, or
     * the same jersey would land as two variants depending on which path
     * created it.
     */
    const variantKeyFor = (normalizedSize: string) =>
      buildVariantKey({
        size: normalizedSize,
        sizeSystem,
        width: input.variantWidth,
        fit: input.variantFit,
        color: input.variantColor,
        jerseyNumber: input.jerseyNumber,
      });

    for (const v of input.variants) {
      const raw = v.size?.trim() ?? '';
      if (raw.length === 0) {
        throw new ServiceError('validation_error', 'Every variant needs a size.', {
          code: 'SHOE_SIZE_REQUIRED',
        });
      }
      const normalized = normalizeSizeValue(raw, sizeSystem);
      // The inventory_items_variant_size_check constraint (0298) caps this at
      // 24 characters; refuse it here so the batch fails with a sentence
      // instead of a constraint name.
      if (!normalized || normalized.length > 24) {
        throw new ServiceError(
          'validation_error',
          `"${raw}" is not a usable size. Sizes are 1 to 24 characters.`,
          { code: 'SHOE_SIZE_REQUIRED' },
        );
      }
      if (allowedSizes && !allowedSizes.has(normalized.toUpperCase())) {
        throw new ServiceError(
          'validation_error',
          `"${raw}" is not a size in this category's size scale.`,
          { code: 'SHOE_SIZE_REQUIRED' },
        );
      }
      // The subcategory's own attribute rules, same helper create() calls. A
      // no-op for every non-sports category (it returns immediately on a null
      // profile), so nothing that exists today changes. `sizeRun` because a
      // run cannot carry a size system of its own: the refusal says the
      // category's scale sets none, instead of asking for a field the size
      // chips never offered.
      assertVariantAttributesValid(
        profile.profile,
        { variantSize: normalized, variantSizeSystem: sizeSystem, jerseyNumber: input.jerseyNumber },
        { sizeRun: true, scaleSizeSystem: sizeSystem },
      );
      const key = variantKeyFor(normalized);
      if (seenVariantKeys.has(key)) {
        throw new ServiceError('validation_error', `Size "${raw}" is listed twice.`, {
          code: 'VARIANT_ALREADY_EXISTS',
        });
      }
      seenVariantKeys.add(key);
    }

    // Per-org custom fields shared by every variant. Strip any reserved key the
    // variant builder owns (size/rack_*) so a stray payload can't clobber them,
    // then run the authoritative server-side gate so REQUIRED custom fields are
    // enforced on this write path too (parity with create/update). Validation
    // runs once against the merged-with-size shape so a required `size`-like
    // definition would also be checked — but `size` is reserved and never
    // definable, so in practice only the org's own keys are validated.
    const sharedCustomFields: Record<string, unknown> = {};
    if (input.customFields) {
      for (const [k, v] of Object.entries(input.customFields)) {
        if (RESERVED_CUSTOM_FIELD_KEYS.has(k)) continue;
        sharedCustomFields[k] = v;
      }
    }
    await this.assertCustomFieldsValid(sharedCustomFields);

    // Resolve warehouse: warehouse-scoped users get their assignment
    // forced; managers must specify a warehouse they can write to.
    // Mirrors create() exactly so the security gates are identical.
    const forced = await forcedWarehouseId(this.ctx, {
      retryableWhenUnreadable: opts.retryableWhenAccessUnreadable === true,
    });
    const resolvedWarehouseId = forced ?? input.warehouseId ?? null;
    if (!resolvedWarehouseId) {
      throw new ServiceError(
        'validation_error',
        'A warehouse must be selected before creating variants.',
      );
    }
    if (!forced) {
      await assertWarehouseAccess(resolvedWarehouseId, 'write', this.ctx);
    }

    // Validate (warehouse, charter) pair when a charter is set.
    const resolvedCharterId = input.charterId ?? null;
    if (resolvedCharterId) {
      await this.assertWarehouseServesCharter(
        resolvedWarehouseId,
        resolvedCharterId,
        'This charter is not serviced by the chosen warehouse. Pick a different one or mark the variants as Generic.',
      );
    }
    // Only a charter the person works in (assertCanWorkInCharters).
    await assertCanWorkInCharters(
      this.ctx,
      [{ warehouseId: resolvedWarehouseId, charterId: resolvedCharterId }],
      { retryableWhenUnreadable: opts.retryableWhenAccessUnreadable === true },
    );

    // The new-rack question, create()'s rule for the whole run: the stocked
    // sizes are about to be moved onto the typed rack (the auto-place below),
    // so a rack that does not exist is refused here, before the first write,
    // unless the request carries the person's yes.
    const typedBinLabel = typeof input.binLocation === 'string' ? input.binLocation.trim() : '';
    const runUnits = input.variants.reduce((sum, v) => sum + (v.quantity > 0 ? v.quantity : 0), 0);
    const mayCreateRack = input.confirmNewRack === true || opts.allowUnconfirmedNewRack === true;
    if (typedBinLabel && runUnits > 0 && !mayCreateRack) {
      await this.refuseUnconfirmedNewRack(resolvedWarehouseId, typedBinLabel, runUnits);
    }

    // Inline new-group creation, byte-for-byte the branch create() runs, and
    // AFTER every check on the run (the scale, the required attributes,
    // duplicates, the custom fields, the warehouse and charter, the new-rack
    // question), as in create(). It used to run before them, so a refused run
    // left an empty product group behind. Add Item shows a "this will be saved
    // as / Product group" preview BEFORE the user picks sizes, and a sized
    // sports category (shoes) leaves through this method — without this the
    // preview promised a group that was never saved. Only for a SPORTS
    // category, and only when no group was chosen already.
    if (profile.isSports && !resolvedGroupId && input.productGroup) {
      const groups = new ProductGroupsService(this.ctx);
      const { group } = await groups.findOrCreate({
        ...input.productGroup,
        subcategoryKey: profile.subcategoryKey ?? 'other_sports_equipment',
        categoryId: input.categoryId,
        defaultCountingUnit: (input.productGroup.defaultCountingUnit ??
          profile.countingUnit) as CountingUnit,
        // Same inheritance create() applies — see the comment there. This is the
        // path a SHOE run takes, which is exactly the group whose size count was
        // rendering XS..5XL instead of 9 / 9.5 / 10.
        sizeScaleId: input.productGroup.sizeScaleId ?? profile.sizeScaleId ?? null,
      });
      resolvedGroupId = group.id;
    }

    // Auto-generate ONE shared base when the user didn't type a SKU
    // (matches the spec: "auto-gen base, then suffix per size"). Skipping
    // this would NOT-NULL-violate the inventory_items.sku constraint.
    const sharedBase = (input.baseSku && input.baseSku.trim()) || generateSku();

    // Rack stamp shared by every variant. DECOMPOSE first (so "22-B" typed in
    // the number box becomes ("22","B") instead of being reduced to "22" with
    // the row silently dropped), THEN strip to the shapes the form input
    // enforces (digits-only number, A-Z0-9 row uppercase).
    const parsedVariantRack = normalizeRackFields({
      number: input.rackNumber,
      row: input.rackRow,
    });
    const rackNum = parsedVariantRack.number.replace(/[^0-9]/g, '') || null;
    const rackRow =
      (rackNum && parsedVariantRack.row?.toUpperCase().replace(/[^A-Z0-9]/g, '')) || null;
    const variantCustomFields = (size: string) => {
      // Org custom fields first; the reserved variant keys (size/rack_*) are
      // applied last so they always win even if a stray key slipped through.
      const cf: Record<string, unknown> = { ...sharedCustomFields, size };
      if (rackNum) cf.rack_number = rackNum;
      if (rackRow) cf.rack_row = rackRow;
      return cf;
    };

    // The quantity each SKU asked for. Every row is inserted at 0 and opened
    // afterwards, so the opening, the label write and the auto-place below
    // read THIS, never the inserted row's quantity_on_hand. A SKU is unique
    // within one insert: every row of a run shares the charter and the bin,
    // and inventory_items_org_sku_charter_bin_unique (0234, NULLS NOT
    // DISTINCT) covers exactly that.
    const requestedBySku = new Map<string, number>();
    const rows = input.variants.map((v) => {
      const normalizedSize = normalizeSizeValue(v.size, sizeSystem) as string;
      requestedBySku.set(`${sharedBase}-${v.size}`, v.quantity);
      return {
      organization_id: this.ctx.organizationId,
      name: `${input.baseName} - ${v.size}`,
      sku: `${sharedBase}-${v.size}`,
      barcode: input.baseBarcode,
      description: input.description,
      category_id: input.categoryId,
      supplier_id: input.supplierId,
      warehouse_id: resolvedWarehouseId,
      charter_id: resolvedCharterId,
      // A size run is always a manual create: for a STOCKED size the primary
      // location is a label, written after the opening, so the stock opens in
      // Unplaced (see primaryIsLabelOnly in create()). A size left at 0 opens
      // nothing, so it keeps the primary on the insert.
      primary_location_id: v.quantity > 0 ? null : input.primaryLocationId,
      bin_location: input.binLocation,
      retail_price: input.retailPrice,
      unit_cost: input.unitCost,
      reorder_point: input.reorderPoint,
      reorder_quantity: input.reorderQuantity,
      // Inserted at 0; opened below through open_item_stock.
      quantity_on_hand: 0,
      // Explicit caller value wins; the category default fills an omission.
      // Same rule as create() so the two create paths cannot disagree.
      unit_of_measure: input.unitOfMeasure ?? profile.countingUnit,
      item_type: 'product',
      status: 'active',
      tracking_type: stampedTrackingType,
      // First-class variant columns (0298). custom_fields.size is STILL
      // written above: the legacy size readers (display heuristics, the
      // existing filters) have not moved yet, and Task 19 owns the dual-write
      // backfill that retires them. Writing both keeps this path consistent
      // with every row those readers already depend on.
      group_id: resolvedGroupId,
      variant_size: normalizedSize,
      variant_size_original: v.size,
      variant_size_system: sizeSystem,
      // Shared across the whole run: a jersey number is worn in M and in XL
      // (regression R3), and a colour/width/fit is one value for the run.
      variant_width: input.variantWidth ?? null,
      variant_fit: input.variantFit ?? null,
      variant_color: input.variantColor ?? null,
      jersey_number: input.jerseyNumber ?? null,
      player_name: input.playerName ?? null,
      variant_key: variantKeyFor(normalizedSize),
      custom_fields: variantCustomFields(v.size),
      created_by: this.ctx.userId,
      updated_by: this.ctx.userId,
      };
    });

    const { data, error } = await this.ctx.supabase
      .from('inventory_items')
      .insert(rows)
      .select('id, name, sku, quantity_on_hand, primary_location_id');
    if (error) {
      // 23505 = unique_violation — typically SKU collision.
      if ((error as { code?: string }).code === '23505') {
        throw new ServiceError(
          'conflict',
          'One or more variant SKUs already exist. Pick a different base SKU.',
        );
      }
      throw new ServiceError('internal_error', error.message);
    }
    // Before the opening movements and the size-run auto-place, either of
    // which can throw after the variants already exist.
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'item.bulk_create_sized');

    const inserted = (data ?? []) as Array<{
      id: string;
      name: string;
      sku: string;
      quantity_on_hand: number;
      primary_location_id: string | null;
    }>;

    // Every size of the run takes part in semantic search. This path never
    // embedded at all, which is why the 12 Brightpath items found without an
    // embedding on 2026-10-13 were all size runs. One loop for the whole run,
    // held by keepAlive, never awaited, started before the opening movements
    // can throw (see embedInBackground).
    embedInBackground(
      inserted.map((r) => r.id),
      this.ctx,
    );

    // Audited FIRST: the rows exist from here on whatever happens to the
    // movement write below, and an item that exists with no 'created' event is
    // a hole in the trail no later step can fill. One batched write for the
    // whole run (auditMany), not one request per variant.
    await auditMany(
      inserted.map((r) => ({
        event: 'inventory.item.created' as const,
        entityType: 'inventory_item',
        entityId: r.id as string,
        warehouseId: resolvedWarehouseId,
        extra: { bulk_op: 'sized_variants' },
      })),
      this.ctx,
    );

    // Opening stock for the stocked sizes, through the stock ledger
    // (open_item_stock): one open_item_stock call writes each size's holding
    // (Unplaced: the insert carried no primary), on-hand and its 'initial'
    // movement, all or nothing. On a failure every size stays at 0 with nothing
    // written and the helper throws the "saved with zero on hand" sentence;
    // the label write and the auto-place below never run on stock that was
    // not recorded. When a size that asked for stock comes back under a SKU
    // this run did not send, its quantity cannot be matched: the rows that
    // match no requested SKU are never opened, and the helper counts them as
    // not opened, so the person is told instead of left with a silent 0.
    // When the rows cannot account for what was sent (fewer rows, or a
    // stocked SKU with nothing left to count it), nothing is opened and the
    // person is told the quantities could not be confirmed, with the ids that
    // came back.
    const sizedWording = {
      tag: '[bulkCreateSizedVariants]',
      subject: 'These variants were',
      pronoun: 'their' as const,
      invalidateLabel: 'item.open_stock',
    };
    if (openingRowsUnaccounted(inserted, rows.length, requestedBySku)) {
      throw withSavedIds(
        openingUnconfirmedError(
          this.ctx,
          sizedWording,
          inserted.map((r) => r.id),
          { sent: rows.length, returned: inserted.length },
        ),
        inserted.map((r) => r.id),
      );
    }
    const requestedOf = (r: { sku: string }) => requestedBySku.get(r.sku) ?? 0;
    const unmatchedIds = unmatchedRowIds(inserted, requestedBySku);
    const openingLines = inserted
      .filter((r) => requestedOf(r) > 0)
      .map((r) => ({ itemId: r.id, quantity: requestedOf(r) }));
    const stockedIds = inserted.filter((r) => requestedOf(r) > 0).map((r) => r.id);
    // The label write described below, as one step: run after the opening,
    // and by the opening's catch for a member without stock rights (nothing
    // was opened and nothing will be, so the sizes are left as a run added
    // with no quantity would be). Never throws.
    const writePrimaryLabels = async (): Promise<void> => {
      try {
        if (input.primaryLocationId && stockedIds.length > 0) {
          const { data: labelled, error: labelErr } = await this.ctx.supabase
            .from('inventory_items')
            .update({ primary_location_id: input.primaryLocationId })
            .eq('organization_id', this.ctx.organizationId)
            // in-list-bound: the ids this call just inserted, at most 60 (schema max)
            .in('id', stockedIds)
            .select('id');
          const labelledIds = new Set(((labelled ?? []) as Array<{ id: string }>).map((r) => r.id));
          if (labelErr || labelledIds.size !== stockedIds.length) {
            void reportError(
              new Error(
                labelErr
                  ? rawErrorText(labelErr)
                  : `labelled ${labelledIds.size} of ${stockedIds.length} variants`,
              ),
              {
                tag: 'inventory.bulk_create_sized.primary_location_label',
                level: 'warning',
                organizationId: this.ctx.organizationId,
              },
            );
          }
          for (const r of inserted) {
            if (labelledIds.has(r.id)) r.primary_location_id = input.primaryLocationId;
          }
        }
      } catch (labelThrew) {
        void reportError(labelThrew, {
          tag: 'inventory.bulk_create_sized.primary_location_label',
          level: 'warning',
          organizationId: this.ctx.organizationId,
        });
      }
    };
    if (openingLines.length > 0 || unmatchedIds.length > 0) {
      let opened: Map<string, number>;
      try {
        opened = await openItemStockOrThrow(this.ctx, openingLines, sizedWording, unmatchedIds);
      } catch (e) {
        if (openingRefusedForStockPermission(e)) await writePrimaryLabels();
        // Every row of the run was saved: the answer names them all.
        throw withSavedIds(e, inserted.map((r) => r.id));
      }
      for (const r of inserted) {
        const q = opened.get(r.id);
        if (q !== undefined) r.quantity_on_hand = q;
      }
    }

    // The primary location as a LABEL for the stocked sizes (owner, 2026-09-24;
    // see create()). One write for the whole run (at most 60 variants), AFTER
    // the opening, for the same reason as create(): written first, it would put
    // the stock at the site instead of Unplaced. FAIL-SOFT: the variants and their stock are saved; a refused
    // label is reported, never fatal. `.select('id')` so an update that RLS
    // filtered to zero rows (no error) is reported too, not assumed.
    await writePrimaryLabels();

    // ── Size-run auto-place (owner report 2026-08-10) ────────────────────────
    // "type a rack, enter quantities per size, the stock lands on that rack" —
    // the exact promise create() has kept since 2026-08-04, which this path
    // never implemented. PR #69 wired auto-place into manual SINGLE create and
    // bulk "Set rack" and skipped the size run entirely, so a 13-size shoe run
    // typed onto rack 28-A produced 13 variants all reading "Unplaced /
    // awaiting put-away": the rows carried `bin_location` (the text LABEL) and
    // nothing ever moved the holding `tg_seed_initial_level` (0199) seeded at
    // `primary_location_id` / the warehouse's Unplaced bucket. A GAP, not a
    // regression.
    //
    // Same helper, same semantics as create()'s call site — read the long
    // comment there for the full rationale. The three that matter most:
    //
    //  1. `primary_location_id` is the caller's SITE, written as a label after
    //     the movements (2026-09-24), and the 'initial' movements record
    //     Unplaced, where the stock really seeded. A rack id must never be written into
    //     `primary_location_id`: the location FILTER (instant-mode.ts) tests it
    //     against a SITES-ONLY set and exports resolve it into a "Primary
    //     location" column, so stamping a rack there makes auto-placed rows
    //     vanish from location-filtered views and duplicates the rack label
    //     into exports. Let the opening put the stock where it puts it, then
    //     MOVE the holding with transferStock.
    //  2. AFTER the opening, never before. The opening can throw and leave
    //     every size at 0; placing first would write 'transfer' rows describing
    //     stock that was never recorded. This ordering also matches create()'s
    //     (insert → 'initial' → place), so the ledger reads as a human put-away
    //     on both paths.
    //  3. Only the STOCKED variants. A size the user left at 0 has no holding
    //     at all (nothing is opened for it), so including it would buy a
    //     wider read for nothing.
    //
    // `typedBinLabel` (computed with the new-rack question, above) is derived
    // by the SAME expression create() uses, off the SAME field:
    // `input.binLocation` is what the Add Item form composes with
    // `formatRackLabel(rackNumber, rackRow)` for a size run and with the
    // identical `num`/`num-row` composition for a single item, so the two
    // paths cannot disagree about what counts as a typed rack. There is no
    // `isManualCreatePath` twin to check: every caller of this method — the
    // web Add Item form, Expo's Add Item screen and POST
    // /api/v1/items/sized-variants — is a hand-typed create. PO, receiving and
    // CSV import never reach it.
    //
    // FAIL-SOFT, and per-variant inside the helper: the variants and their
    // ledger are already committed, so no placement failure may undo or block
    // them, and one variant's failed transfer must not cost the others theirs.
    // `mayCreateRack` as in create(): an unconfirmed run only FINDS the rack.
    const stockedForPlacement = inserted.filter((r) => requestedOf(r) > 0).map((r) => r.id);
    let placement: ManualPlacementOutcome | null = null;
    if (typedBinLabel && stockedForPlacement.length > 0) {
      placement = await this.placeManualCreateOnRack(
        stockedForPlacement,
        resolvedWarehouseId,
        typedBinLabel,
        { mayCreateRack },
      ).catch((e) => {
        console.error('[sized variants] auto-place failed', {
          itemIds: stockedForPlacement,
          error: e instanceof Error ? e.message : String(e),
        });
        // Whole pass died — nothing can be claimed for any variant, so every
        // one that was meant to be placed is reported as not placed.
        return {
          rackName: typedBinLabel,
          failedItemIds: [...stockedForPlacement],
        } satisfies ManualPlacementOutcome;
      });
    }

    return {
      rows: inserted.map((r) => ({ id: r.id, name: r.name, sku: r.sku })),
      // Per-RUN, not per-variant: a size run is one operator action against one
      // typed rack, so "3 of 8 sizes did not reach 28-A" is the sentence that
      // helps. Naming eight variants would bury it.
      placementFailed:
        placement && placement.failedItemIds.length > 0
          ? { rackName: placement.rackName, count: placement.failedItemIds.length }
          : null,
    };
  }

  async bulkCreate(input: {
    warehouseId: string;
    charterId?: string | null;
    items: Array<{
      name: string;
      barcode: string;
      itemType: 'book' | 'product' | 'asset' | 'consumable';
      sku?: string | null;
      description?: string | null;
      quantityOnHand: number;
      unitCost: number;
      retailPrice: number;
      reorderPoint?: number;
      reorderQuantity?: number;
      unitOfMeasure?: string;
      trackingType?: 'none' | 'lot' | 'serial' | 'serial_optional';
      customFields?: Record<string, unknown> | null;
      status?: 'active' | 'archived' | 'discontinued';
    }>;
  }): Promise<{
    created: number;
    skipped: number;
    errors: Array<{ barcode: string; reason: string }>;
    createdIds: string[];
  }> {
    assertPermission(this.ctx, 'items:create');
    if (input.items.length === 0) {
      return { created: 0, skipped: 0, errors: [], createdIds: [] };
    }
    if (input.items.length > 500) {
      throw new ServiceError(
        'validation_error',
        'Bulk import is limited to 500 items per call.',
      );
    }
    // Every item is inserted at 0 and its stock opened afterwards through
    // open_item_stock, so a negative quantity is refused before anything is read or
    // written.
    if (input.items.some((i) => i.quantityOnHand < 0)) {
      throw new ServiceError('validation_error', 'Enter 0 or more.', { field: 'quantityOnHand' });
    }

    // The SAME gate matrix create() applies, which this path never had: it
    // accepted `trackingType` — including 'serial_optional' — with no module
    // check at all, making it the cheapest way in the app to mint lot/serial
    // rows in an org that never enabled lot_serial, 500 at a time.
    //
    // Nothing here can be SPORTS-granted. create()'s carve-out is
    // category-driven (a Sports subcategory stamps its own serial mode and the
    // `sports` module grants it); bulkCreate rows carry no categoryId at all,
    // so no profile exists to grant anything and the matrix reduces to
    // "non-'none' belongs to lot_serial". Checked once for the whole batch,
    // before any read or write.
    if (input.items.some((i) => (i.trackingType ?? 'none') !== 'none')) {
      assertModuleEnabled(this.ctx, 'lot_serial');
    }

    // Resolve warehouse ONCE (was per-row).
    const forced = await forcedWarehouseId(this.ctx);
    const resolvedWarehouseId = forced ?? input.warehouseId;
    if (!resolvedWarehouseId) {
      throw new ServiceError(
        'validation_error',
        'A warehouse must be selected before creating items.',
      );
    }
    if (!forced) {
      await assertWarehouseAccess(resolvedWarehouseId, 'write', this.ctx);
    }

    // Validate the (warehouse, charter) pair ONCE — same pair applies to
    // every row in the batch.
    const resolvedCharterId = input.charterId ?? null;
    if (resolvedCharterId) {
      await this.assertWarehouseServesCharter(
        resolvedWarehouseId,
        resolvedCharterId,
        'This charter is not serviced by the chosen warehouse. Pick a different one or mark the items as Generic.',
      );
    }
    // Only a charter the person works in (assertCanWorkInCharters).
    await assertCanWorkInCharters(this.ctx, [
      { warehouseId: resolvedWarehouseId, charterId: resolvedCharterId },
    ]);

    // Plan-limit aware of batch size — was per-row (would only catch the
    // last row crossing the limit and fail the rest after partial inserts).
    const { data: org } = await this.ctx.supabase
      .from('organizations')
      .select('plan')
      .eq('id', this.ctx.organizationId)
      .single();
    const { PLANS, isUnlimited } = await import('@stockpilot/core');
    const plan = ((org?.plan as string | undefined) ?? 'free') as keyof typeof PLANS;
    const limit = PLANS[plan]?.limits.items ?? PLANS.free.limits.items;
    if (!isUnlimited(limit)) {
      const { count: currentCount } = await this.ctx.supabase
        .from('inventory_items')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', this.ctx.organizationId)
        .is('deleted_at', null);
      if ((currentCount ?? 0) + input.items.length > limit) {
        throw new ServiceError(
          'plan_limit_exceeded',
          `Importing ${input.items.length} items would exceed your ${PLANS[plan].name} plan limit of ${limit} items.`,
        );
      }
    }

    // Pre-flight: which items already exist? Count those as skipped, build
    // payloads only for the survivors.
    //
    // A BOOK is identified by its ISBN in EITHER form. The barcode string used
    // to be compared exactly, so the same book came in again whenever the list
    // gave the other form of its ISBN (0306406152 for a book stocked as
    // 9780306406157, or the hyphenated print form), and one import carrying
    // both forms made two records of one book. A book's keys are therefore the
    // barcode as given plus, for a checksum-valid ISBN, both of its digit
    // forms (isbnSearchKeys: the rule the item search and the Book Order
    // Totals report use). Anything else (a product, a code that is not an
    // ISBN) keeps the exact barcode, as before.
    //
    // Batched (up to 500 items, so at most 1,500 keys, and a long barcode
    // costs more URL than a uuid) and FAIL-CLOSED: the error used to be
    // ignored, so a failed read looked like "none exist" and created
    // duplicates of every item already in the org. A failed batch throws
    // before anything is inserted. Deleted records still count, as they
    // always have: Settings > Recovery can restore one, and a second record
    // of the same book would then sit beside it.
    const keysOf = (i: (typeof input.items)[number]): string[] => {
      const isbnKeys = i.itemType === 'book' ? isbnSearchKeys(i.barcode) : null;
      return [...new Set([i.barcode, ...(isbnKeys ?? [])])];
    };
    const itemKeys = input.items.map(keysOf);
    const ctx = this.ctx;
    const existing = await fetchAllRowsByIds<{ barcode: string }>(
      [...new Set(itemKeys.flat())],
      (batch) => (from, to) =>
        ctx.supabase
          .from('inventory_items')
          .select('barcode')
          .eq('organization_id', ctx.organizationId)
          .in('barcode', batch)
          .order('id')
          .range(from, to),
    );
    const existingSet = new Set(existing.map((r) => r.barcode));

    // A key also counts as taken once an EARLIER row of this same import
    // claimed it, so one import never creates two records of one book (the
    // same ISBN twice, or its two forms). The first row wins.
    const claimed = new Set<string>();
    const survivors = input.items.filter((_, idx) => {
      const keys = itemKeys[idx] ?? [];
      if (keys.some((k) => existingSet.has(k) || claimed.has(k))) return false;
      for (const k of keys) claimed.add(k);
      return true;
    });
    const skipped = input.items.length - survivors.length;

    if (survivors.length === 0) {
      return {
        created: 0,
        skipped,
        errors: [],
        createdIds: [],
      };
    }

    // Build the batch INSERT payload. Generate SKUs in JS. Every row is
    // inserted at 0; the quantity each SKU asked for is kept here for the
    // opening below. A SKU is unique within one insert: every row shares the
    // charter and has no bin, and inventory_items_org_sku_charter_bin_unique
    // (0234, NULLS NOT DISTINCT) covers exactly that.
    const requestedBySku = new Map<string, number>();
    const rows = survivors.map((i) => {
      const sku = (i.sku && i.sku.trim()) || generateSku();
      requestedBySku.set(sku, i.quantityOnHand);
      return {
      organization_id: this.ctx.organizationId,
      warehouse_id: resolvedWarehouseId,
      charter_id: resolvedCharterId,
      sku,
      barcode: i.barcode,
      name: i.name,
      description: i.description ?? null,
      unit_cost: i.unitCost,
      retail_price: i.retailPrice,
      quantity_on_hand: 0,
      reorder_point: i.reorderPoint ?? 0,
      reorder_quantity: i.reorderQuantity ?? 0,
      unit_of_measure: i.unitOfMeasure ?? 'unit',
      tracking_type: i.trackingType ?? 'none',
      item_type: i.itemType,
      custom_fields: i.customFields ?? {},
      status: i.status ?? 'active',
      created_by: this.ctx.userId,
      updated_by: this.ctx.userId,
      };
    });

    const { data: inserted, error } = await this.ctx.supabase
      .from('inventory_items')
      .insert(rows)
      .select('id, sku');

    if (error) {
      if (error.code === '23505') {
        // A duplicate slipped past the pre-flight (race with a concurrent
        // import). Whole batch rejected — Postgres rolled it back.
        throw new ServiceError(
          'conflict',
          'A duplicate SKU or barcode was inserted by another caller during this import. Try again.',
        );
      }
      throw new ServiceError('internal_error', error.message);
    }
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'item.bulk_create');

    const createdIds = (inserted ?? []).map((r: { id: string }) => r.id);

    // Audited before the opening and its checks, as the sized run is: the
    // rows exist from here on whatever happens to the opening below. Up to 500
    // rows per import: batched INSERTs (auditMany), not one request per
    // created item fired all at once.
    await auditMany(
      createdIds.map((id: string) => ({
        event: 'inventory.item.created' as const,
        entityType: 'inventory_item',
        entityId: id,
        warehouseId: input.warehouseId,
        extra: { bulk_op: 'bulk_create' },
      })),
      this.ctx,
    );

    // Opening stock through the stock ledger, keyed on the
    // quantity each SKU asked for: one open_item_stock call for the batch (at
    // most 500), all or nothing. On a failure every item stays at 0 with
    // nothing written and the helper throws the "saved with zero on hand"
    // sentence. When an item that asked for stock comes back under a SKU this
    // batch did not send, its quantity cannot be matched: the rows that match
    // no requested SKU are never opened, and the helper counts them as not
    // opened, so the person is told instead of left with a silent 0.
    // When the rows cannot account for what was sent (fewer rows, or a
    // stocked SKU with nothing left to count it), nothing is opened and the
    // person is told the quantities could not be confirmed, with the ids that
    // came back.
    const insertedRows = (inserted ?? []) as Array<{ id: string; sku: string }>;
    const bulkWording = {
      tag: '[bulkCreate]',
      subject: 'These items were',
      pronoun: 'their' as const,
      invalidateLabel: 'item.open_stock',
    };
    if (openingRowsUnaccounted(insertedRows, rows.length, requestedBySku)) {
      throw openingUnconfirmedError(
        this.ctx,
        bulkWording,
        insertedRows.map((r) => r.id),
        { sent: rows.length, returned: insertedRows.length },
      );
    }
    const unmatchedIds = unmatchedRowIds(insertedRows, requestedBySku);
    const openingLines = insertedRows
      .filter((r) => requestedBySku.has(r.sku))
      .map((r) => ({ itemId: r.id, quantity: requestedBySku.get(r.sku) as number }))
      .filter((l) => l.quantity > 0);
    if (openingLines.length > 0 || unmatchedIds.length > 0) {
      await openItemStockOrThrow(this.ctx, openingLines, bulkWording, unmatchedIds);
    }

    return {
      created: createdIds.length,
      skipped,
      errors: [],
      createdIds,
    };
  }

  /**
   * Refuses a (warehouse, charter) pair the organization has not linked
   * (warehouse_charters), in the caller's own words (`refusal`). A read that
   * fails refuses too (fail closed), as an internal error: every copy of this
   * check used to ignore the read's error and tell the person the warehouse
   * does not service the charter, which is not what happened (B26).
   */
  private async assertWarehouseServesCharter(
    warehouseId: string,
    charterId: string,
    refusal: string,
  ): Promise<void> {
    const { data: pair, error } = await this.ctx.supabase
      .from('warehouse_charters')
      .select('charter_id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('warehouse_id', warehouseId)
      .eq('charter_id', charterId)
      .maybeSingle();
    if (error) {
      throw new ServiceError(
        'internal_error',
        `Could not check that the warehouse services this charter: ${error.message}`,
      );
    }
    if (!pair) throw new ServiceError('validation_error', refusal);
  }

  /**
   * A 23505 on (organization, SKU, charter, rack label) as plain words: one
   * lookup of the record that holds the slot, under the CALLER's client, so a
   * record they cannot read is never named (design 5, SKU collision). The
   * error carries its id when readable, for an "Open it" link.
   */
  private async skuTakenError(
    sku: string,
    charterId: string | null,
    binLocation: string | null,
    excludeId?: string,
    kind: 'edit' | 'duplicate' = 'edit',
  ): Promise<ServiceError> {
    let hit: { id: string; name: string } | null = null;
    try {
      let q = this.ctx.supabase
        .from('inventory_items')
        .select('id, name')
        .eq('organization_id', this.ctx.organizationId)
        .eq('sku', sku)
        .is('deleted_at', null);
      q = charterId ? q.eq('charter_id', charterId) : q.is('charter_id', null);
      q = binLocation === null ? q.is('bin_location', null) : q.eq('bin_location', binLocation);
      if (excludeId) q = q.neq('id', excludeId);
      const { data } = await q.limit(1);
      const row = ((data ?? []) as Array<{ id: string; name: string | null }>)[0];
      if (row) hit = { id: row.id, name: row.name ?? '' };
    } catch {
      // The words without a name are still right.
    }
    return new ServiceError('conflict', skuTakenMessage(sku, hit?.name || null, kind), {
      reason: 'sku_taken',
      sku,
      ...(hit ? { conflictItemId: hit.id } : {}),
    });
  }

  /**
   * A SKU edit moves every other live record of the ORIGINAL SKU to the new
   * one (update()'s fan-out), in a second statement after the edited record's
   * own UPDATE. Refuses, BEFORE either write, a move that second statement
   * could not finish (unique index 0234: one live record per organization,
   * SKU, charter and rack label, NULLs equal), so a refused SKU edit leaves
   * every record where it was instead of the edited one alone on the new SKU.
   *
   * Two moves cannot finish:
   *  - the edited record lands on the charter and rack of a record that moves
   *    with it (both would then hold the new SKU there);
   *  - a record outside the group already holds the new SKU at the charter
   *    and rack of a record that moves.
   * The edited record's own landing slot, when a record outside the group
   * holds it, is left to its UPDATE: that statement is the first write and
   * fails alone (skuTakenError, which can name the holder).
   *
   * Reads through the SERVICE ROLE, as the fan-out writes: the records that
   * move, and the ones that block them, include records the editor cannot
   * read. The organization_id filters are the tenant floor, and the refusal
   * names no record. A read that fails refuses the edit (fail closed:
   * fetchAllRows throws internal_error).
   */
  private async assertSkuGroupCanMove(
    id: string,
    originalSku: string,
    newSku: string,
    landing: { charterId: string | null; binLocation: string | null },
  ): Promise<void> {
    type SlotRow = { id: string; charter_id: string | null; bin_location: string | null };
    const admin = createAdminClient();
    const liveWithSku = (sku: string, excludeId?: string) =>
      fetchAllRows<SlotRow>((from, to) => {
        let q = admin
          .from('inventory_items')
          .select('id, charter_id, bin_location')
          .eq('organization_id', this.ctx.organizationId)
          .eq('sku', sku)
          .is('deleted_at', null);
        if (excludeId) q = q.neq('id', excludeId);
        return q.order('id').range(from, to);
      });
    const [moving, holders] = await Promise.all([
      liveWithSku(originalSku, id),
      liveWithSku(newSku),
    ]);
    if (moving.length === 0) return;
    // uuid text compares lower-case (Postgres prints it so); the rack label
    // compares exactly, as the index does.
    const slotOf = (charterId: string | null, binLocation: string | null) =>
      JSON.stringify([charterId ? charterId.toLowerCase() : null, binLocation ?? null]);
    const movingSlots = new Set(moving.map((r) => slotOf(r.charter_id, r.bin_location)));
    const details = { reason: 'sku_taken_in_group', sku: newSku, previousSku: originalSku };
    if (movingSlots.has(slotOf(landing.charterId, landing.binLocation))) {
      throw new ServiceError(
        'conflict',
        `Another record with SKU ${originalSku} is already in the charter and rack chosen for this one, and changing the SKU moves both to SKU ${newSku}. Two records can't share a SKU there, so nothing was changed.`,
        details,
      );
    }
    if (holders.some((r) => movingSlots.has(slotOf(r.charter_id, r.bin_location)))) {
      throw new ServiceError(
        'conflict',
        `Every record with SKU ${originalSku} moves to SKU ${newSku} together, and another record already uses SKU ${newSku} in the same charter and rack as one of them. Two records can't share a SKU there, so nothing was changed. Use a different SKU.`,
        details,
      );
    }
  }

  async update(
    id: string,
    patch: UpdateItemInput,
    opts: {
      /**
       * Ask before the edit creates a rack that does not exist (B16): when the
       * patch sets a rack the item's warehouse does not have and the item has
       * stock to place onto it, refuse BEFORE anything is written with the
       * new-rack question, unless `confirmNewRack`. Only the web edit form asks
       * (updateItemAction); the phone and every other caller keep their
       * behaviour. Server-only, like the rest of this bag.
       */
      askBeforeNewRack?: boolean;
      /** The person's yes to the new-rack question, for this one save. */
      confirmNewRack?: boolean;
    } = {},
  ) {
    assertPermission(this.ctx, 'items:update');

    // Load current row to enforce warehouse-write access and to lock down
    // moves. Warehouse-scoped users cannot move an item to another warehouse;
    // managers/admins can only move it if they have write access to both.
    //
    // Deliberately BEFORE the module gates (it used to be after). The Task 8
    // lot_serial carve-out is CATEGORY-DRIVEN, and the category is a property
    // of the row — there is nothing to resolve it from until the row is loaded.
    // The only visible consequence is that an id the caller cannot see now
    // surfaces as not_found rather than module_disabled, which is the better
    // ordering anyway.
    const current = await this.get(id);
    const currentWarehouseId = (current as { warehouse_id?: string | null }).warehouse_id ?? null;
    if (currentWarehouseId) await assertWarehouseAccess(currentWarehouseId, 'write', this.ctx);

    // ═══ A NEW RACK ONLY WHEN THE PERSON SAID SO (B16) ═══
    // Setting a rack on an edit places the item's stock onto it and creates
    // the rack when it does not exist (see the placement below). New item,
    // Add more sizes and Duplicate ask first; this asks the same question, with
    // the same words, before the first write. Books place through their own
    // path, and an item with nothing on hand has nothing to place, so neither
    // is asked about.
    if (
      opts.askBeforeNewRack === true &&
      opts.confirmNewRack !== true &&
      patch.customFields !== undefined &&
      ((current as { item_type?: string | null }).item_type ?? null) !== 'book'
    ) {
      const rackOfFields = (cf: unknown) => {
        const fields = (cf ?? {}) as Record<string, unknown>;
        const parsed = normalizeRackFields({
          number: typeof fields.rack_number === 'string' ? fields.rack_number : null,
          row: typeof fields.rack_row === 'string' ? fields.rack_row : null,
        });
        const num = parsed.number || null;
        return { num, row: num ? (parsed.row?.toUpperCase() ?? null) : null };
      };
      const was = rackOfFields((current as { custom_fields?: unknown }).custom_fields);
      const next = rackOfFields(patch.customFields);
      const units = Number((current as { quantity_on_hand?: number | string | null }).quantity_on_hand ?? 0) || 0;
      const nextWarehouseId = patch.warehouseId !== undefined ? patch.warehouseId : currentWarehouseId;
      if (next.num !== null && (next.num !== was.num || next.row !== was.row) && units > 0 && nextWarehouseId) {
        // Ask only where the placement would put stock on the new rack: an
        // item whose stock is split across racks is relabelled and never
        // moved, so nothing would create the rack the question names. A
        // failed read asks as before.
        const plan =
          (await this.rackPlacementUnitsByWarehouse([id], () => nextWarehouseId)) ??
          new Map([[nextWarehouseId, units]]);
        await this.refuseUnconfirmedNewRackIn(
          plan,
          formatRackLabel({ number: next.num, row: next.row }),
        );
      }
    }

    // ── Sports profile for the row's FINAL category ─────────────────────────
    // The category the row will HAVE after this patch, so moving an item into
    // (or out of) a sports category is judged by where it lands. For every
    // category that has never been given a tracking_mode — every category in
    // every org today — this is QUANTITY / 'none' / not-sports and everything
    // below is inert.
    const nextCategoryId =
      patch.categoryId !== undefined
        ? (patch.categoryId ?? null)
        : ((current as { category_id?: string | null }).category_id ?? null);
    const profile = await resolveTrackingProfile(
      this.ctx,
      nextCategoryId,
      this.trackingProfiles,
    );
    // A MOVE to another category is judged as create() judges a new item in it
    // (B27, integrator decision 2026-10-25): every Sports rule below is checked
    // for a value that changed OR for a row that changes category. A row that
    // stays where it is keeps any value that predates a rule.
    const storedCategoryId = (current as { category_id?: string | null }).category_id ?? null;
    const categoryChanged = nextCategoryId !== storedCategoryId;
    // The entitlement first, as create() checks it: an organization without
    // Sports cannot put an item into a Sports category by moving it there any
    // more than by creating it there. An item already in one keeps editing.
    if (categoryChanged && profile.isSports) assertModuleEnabled(this.ctx, 'sports');

    // Phase 5: gate lot/serial + expiry edits behind the lot_serial module —
    // now carrying create()'s Task 8 carve-out, which never shipped here.
    //
    // THE BUG THIS CLOSES: the item form re-submits the row's own tracking_type
    // on every save, so in a sports-only org (the owner decision is that
    // `sports` carries NO lot_serial dependency) every serial_optional item was
    // UNEDITABLE — a rack correction, a price fix, anything, threw
    // module_disabled before the first column was written.
    //
    // The carve-out is deliberately narrow and matches create()'s exactly: only
    // the two SERIAL modes, only on a Sports subcategory, and only while the
    // `sports` module that grants them is actually on. 'lot' anywhere, and any
    // serial mode on a non-sports category, still belong to lot_serial.
    if (patch.trackingType !== undefined && patch.trackingType !== 'none') {
      const grantedBySports =
        profile.isSports &&
        this.ctx.enabledModules.has('sports') &&
        (patch.trackingType === 'serial' || patch.trackingType === 'serial_optional');
      if (!grantedBySports) assertModuleEnabled(this.ctx, 'lot_serial');
    }
    // Shelf life / expiry are lot_serial's alone — sports grants nothing here.
    if (
      patch.shelfLifeDays != null ||
      (patch.expiryPolicy !== undefined && patch.expiryPolicy !== 'warn')
    ) {
      assertModuleEnabled(this.ctx, 'lot_serial');
    }
    // Only WRITE the lot_serial columns (0162) when the module is enabled — see
    // create(). With it off (prod before 0162), the columns may not exist, so a
    // normal item edit (the form submits expiryPolicy:'warn' by default) must
    // not reference them.
    const lotSerialEnabled = this.ctx.enabledModules.has('lot_serial');

    // ── Rewriting tracking_type in place ────────────────────────────────────
    const currentTrackingType = ((current as { tracking_type?: string | null }).tracking_type ??
      'none') as TrackingTypeValue;
    const nextTrackingType = patch.trackingType as TrackingTypeValue | undefined;
    const trackingTypeChanged =
      nextTrackingType !== undefined && nextTrackingType !== currentTrackingType;
    if (trackingTypeChanged) {
      await this.assertTrackingTypeChangeAllowed(id, nextTrackingType!, profile);
    }

    // Model B: capture the ORIGINAL sku BEFORE the patch is applied. This is
    // the key used to find this item's other placements — capturing it now
    // (not after `updates.sku` is set below) means an edit that changes the
    // sku re-keys the WHOLE group together, rather than orphaning siblings
    // under the old sku.
    const originalSku = (current as { sku?: string | null }).sku ?? null;

    const updates: Record<string, unknown> = { updated_by: this.ctx.userId };
    if (patch.name !== undefined) updates.name = patch.name;
    if (patch.sku !== undefined) updates.sku = patch.sku;
    if (patch.barcode !== undefined) updates.barcode = patch.barcode ?? null;
    if (patch.modelNumber !== undefined) updates.model_number = patch.modelNumber ?? null;
    if (patch.description !== undefined) updates.description = patch.description ?? null;
    if (patch.categoryId !== undefined) updates.category_id = patch.categoryId ?? null;
    if (patch.supplierId !== undefined) updates.supplier_id = patch.supplierId ?? null;
    if (patch.primaryLocationId !== undefined) updates.primary_location_id = patch.primaryLocationId ?? null;
    if (patch.unitCost !== undefined) updates.unit_cost = patch.unitCost;
    if (patch.retailPrice !== undefined) updates.retail_price = patch.retailPrice;
    if (patch.reorderPoint !== undefined) updates.reorder_point = patch.reorderPoint;
    if (patch.reorderQuantity !== undefined) updates.reorder_quantity = patch.reorderQuantity;
    if (patch.unitOfMeasure !== undefined) updates.unit_of_measure = patch.unitOfMeasure;
    if (patch.binLocation !== undefined) updates.bin_location = patch.binLocation ?? null;
    if (patch.trackingType !== undefined) updates.tracking_type = patch.trackingType;
    if (lotSerialEnabled) {
      if (patch.shelfLifeDays !== undefined) updates.shelf_life_days = patch.shelfLifeDays;
      if (patch.expiryPolicy !== undefined) updates.expiry_policy = patch.expiryPolicy;
    }
    if (patch.itemType !== undefined) updates.item_type = patch.itemType;
    if (patch.isRental !== undefined) updates.is_rental = patch.isRental;
    if (patch.status !== undefined) updates.status = patch.status;
    if (patch.customFields !== undefined) {
      // Authoritative server-side validation against the org's field defs.
      await this.assertCustomFieldsValid(patch.customFields);
      updates.custom_fields = patch.customFields;
    }

    // DUAL-WRITE (transition window, migration 0303). variant_size is the
    // durable column — indexed, length-CHECKed, and what the group roll-up and
    // the import matcher read. custom_fields.size is the shape every row
    // bulkCreateSizedVariants ever wrote still carries, and it is the source
    // 0303's backfill copies from and its rollback restores from. Writing one
    // without the other lets them disagree, so update() always writes both:
    // otherwise a size edited on the item form drifts from the size a re-run
    // of the backfill would recover. Remove the custom_fields half only when
    // every writer and reader has moved — tracked in the migration report.
    //
    // Before 0303 this method ignored patch.variantSize entirely, so a size
    // edit on the item form was silently dropped.
    //
    // The row's variant identity before this patch, and what the patch leaves.
    // The size block below moves the size (and the system it was read in), the
    // block after it the size system and the jersey number on their own, and
    // the variant key and the required-attribute rule (B27) are judged on all
    // three together.
    const storedSize = (current as { variant_size?: string | null }).variant_size ?? null;
    const storedSizeSystem =
      (current as { variant_size_system?: string | null }).variant_size_system ?? null;
    const storedJerseyNumber = (current as { jersey_number?: string | null }).jersey_number ?? null;
    let sizeAfter = storedSize;
    let sizeSystemAfter = storedSizeSystem;
    let jerseyNumberAfter = storedJerseyNumber;
    // The size scale of the category the row lands in, read at most once.
    let nextScale: { sizeSystem: string | null; allowedSizes: Set<string> | null } | null = null;
    const loadNextScale = async () => (nextScale ??= await this.loadSizeScale(profile.sizeScaleId));
    // True once the size block below has checked a typed size against that scale.
    let sizeCheckedAgainstScale = false;
    if (patch.variantSize !== undefined) {
      const rawSize = patch.variantSize ?? null;
      // NORMALIZE, exactly as bulkCreateSizedVariants and the PO-import matcher
      // do — same helper, same scale resolution. update() used to persist and
      // key off the raw typed string, so a size corrected on the item form
      // ('  l  ') disagreed with the same size arriving on a PO ('L') and the
      // import matcher created a second variant for it.
      let nextSize: string | null = null;
      let nextSizeSystem: string | null = patch.variantSizeSystem ?? storedSizeSystem;
      if (rawSize && rawSize.trim().length > 0) {
        const { sizeSystem: scaleSizeSystem, allowedSizes } = await loadNextScale();
        nextSizeSystem = nextSizeSystem ?? scaleSizeSystem ?? null;
        nextSize = normalizeSizeValue(rawSize, nextSizeSystem);
        // Both refusals name the Size field (details.field), as create()'s do,
        // so the edit form puts the sentence under the box typed into.
        if (!nextSize || nextSize.length > 24) {
          throw new ServiceError(
            'validation_error',
            `"${rawSize}" is not a usable size. Sizes are 1 to 24 characters.`,
            {
              code: 'SHOE_SIZE_REQUIRED',
              field: 'variantSize',
              reason: INVALID_ATTRIBUTE_VALUE_REASON,
            },
          );
        }
        // The item form re-sends the row's own size on every save, so the
        // scale is asked only about a size that CHANGED or a row that MOVES
        // (B27): a size that predates its category's scale is not a reason to
        // refuse a price edit, as an unchanged number is not.
        const sameSizeInPlace =
          !categoryChanged && normalizeSizeValue(storedSize, nextSizeSystem) === nextSize;
        if (allowedSizes && !sameSizeInPlace && !allowedSizes.has(nextSize.toUpperCase())) {
          throw new ServiceError(
            'validation_error',
            `"${rawSize}" is not a size in this category's size scale.`,
            {
              code: 'SHOE_SIZE_REQUIRED',
              field: 'variantSize',
              reason: INVALID_ATTRIBUTE_VALUE_REASON,
            },
          );
        }
        sizeCheckedAgainstScale = true;
      }
      updates.variant_size = nextSize;
      // Re-record the ORIGINAL only when the size actually moved. The item form
      // submits every field on every save and now seeds the row's stored size,
      // so an unrelated edit (a reorder point, a rack) re-sends the SAME size —
      // and rewriting the original on that would replace 0303's verbatim source
      // record ('  xl  ') with the normalized column value ('XL'), destroying
      // the audit trail against custom_fields.size that the rollback statement
      // and the migration's own assertion depend on. The original is the source
      // of the size, so it changes only when the size does.
      if (nextSize !== storedSize) {
        updates.variant_size_original = patch.variantSizeOriginal ?? rawSize;
        sizeAfter = nextSize;
        // The system the size was read in moves with it (persisted below).
        sizeSystemAfter = nextSizeSystem;
      }
      if (nextSize) {
        // Merge onto whatever custom_fields THIS patch is already writing.
        // Reading the stored object instead would revert a custom-field edit
        // submitted in the same form post — the item form always sends both.
        // No re-validation is needed: `size` is a RESERVED_CUSTOM_FIELD_KEY, so
        // no org can have defined it and validateCustomFields only walks defs.
        const baseCustomFields =
          (updates.custom_fields as Record<string, unknown> | undefined) ??
          ((current as { custom_fields?: Record<string, unknown> | null }).custom_fields ?? {});
        updates.custom_fields = { ...baseCustomFields, size: nextSize };
      }
      // Clearing the size deliberately does NOT delete custom_fields.size. It
      // is the only surviving record of what the size was, and 0303's rollback
      // statement reads it; the reader migration retires the key wholesale.
    }

    // ── The size system and the jersey number on their own (B27) ────────────
    // updateItemSchema has always carried both, and update() dropped them: a
    // size system was written only alongside a changed size, a jersey number
    // never. So a Shoe saved without its size system, or a Jersey with a
    // mistyped number, could not be put right by an edit, and the
    // required-attribute rule below would have had nothing to be answered with.
    //
    // A size system is SET or CHANGED here, never cleared: the edit form sent
    // null on every save before it carried the row's own system, and null
    // still means "no system given", as it does in the size block above. A
    // jersey number follows the schema: absent leaves it, null clears it.
    if (patch.variantSizeSystem != null) sizeSystemAfter = patch.variantSizeSystem;
    if (patch.jerseyNumber !== undefined) {
      jerseyNumberAfter = normalizeJerseyNumber(patch.jerseyNumber);
    }
    // The Sports rules on what this edit leaves (B27): a number on a product
    // type without numbers, a size the landing category's scale does not
    // hold, and a required size, size system or number left missing. Each is
    // checked when its value changed OR the row moves to another category,
    // before anything is written.
    await this.assertVariantChangeAllowed({
      profile,
      categoryChanged,
      stored: { size: storedSize, sizeSystem: storedSizeSystem, jerseyNumber: storedJerseyNumber },
      next: { size: sizeAfter, sizeSystem: sizeSystemAfter, jerseyNumber: jerseyNumberAfter },
      loadScale: loadNextScale,
      sizeChecked: sizeCheckedAgainstScale,
    });
    if (sizeSystemAfter !== storedSizeSystem) {
      // Persist the system the key below is BUILT FROM whenever it differs
      // from what the row carries — `recomputeVariantKey` (the duplicate
      // path) rebuilds the key from the COLUMNS, so a key carrying a system
      // the column never learned would silently re-key the copy.
      updates.variant_size_system = sizeSystemAfter;
    }
    if (jerseyNumberAfter !== storedJerseyNumber) updates.jersey_number = jerseyNumberAfter;
    if (
      sizeAfter !== storedSize ||
      sizeSystemAfter !== storedSizeSystem ||
      jerseyNumberAfter !== storedJerseyNumber
    ) {
      // variant_key is DERIVED from the size, the system and the number (plus
      // the other variant attributes), so it is rebuilt HERE, in the same
      // statement as the values it describes — not after the write. That is
      // what lets the Model B fan-out below carry the new identity to every
      // OTHER placement of this sku in one go; a post-write recompute only
      // ever repaired the row the editor happened to be looking at, leaving
      // its siblings keyed under a size they no longer have. Same builder,
      // same slots as create() and bulkCreateSizedVariants — player_name is
      // absent from all three.
      updates.variant_key = buildVariantKey({
        size: sizeAfter,
        sizeSystem: sizeSystemAfter,
        width: (current as { variant_width?: string | null }).variant_width,
        fit: (current as { variant_fit?: string | null }).variant_fit,
        color: (current as { variant_color?: string | null }).variant_color,
        jerseyNumber: jerseyNumberAfter,
      });
    }

    if (patch.warehouseId !== undefined && patch.warehouseId !== currentWarehouseId) {
      const forced = await forcedWarehouseId(this.ctx);
      if (forced) {
        throw new ServiceError(
          'forbidden',
          'Warehouse-scoped users cannot move items to another warehouse.',
        );
      }
      if (!patch.warehouseId) {
        throw new ServiceError('validation_error', 'Item must remain assigned to a warehouse.');
      }
      await assertWarehouseAccess(patch.warehouseId, 'write', this.ctx);
      updates.warehouse_id = patch.warehouseId;
    }

    if (patch.charterId !== undefined) {
      // Validate the (final) (warehouse, charter) pair if non-null, when the
      // charter or the warehouse CHANGES. The form sends every field on every
      // save, so checking an unchanged pair refused every other edit of a
      // record whose charter its warehouse no longer lists (an admin unlinked
      // it later), and only a change of either one can make the pair new.
      const finalWarehouseId =
        (updates.warehouse_id as string | undefined) ?? currentWarehouseId ?? null;
      const currentCharterId = (current as { charter_id?: string | null }).charter_id ?? null;
      const pairChanges =
        (patch.charterId ?? null) !== currentCharterId || finalWarehouseId !== currentWarehouseId;
      if (patch.charterId && finalWarehouseId && pairChanges) {
        await this.assertWarehouseServesCharter(
          finalWarehouseId,
          patch.charterId,
          'This charter is not serviced by the chosen warehouse.',
        );
      }
      updates.charter_id = patch.charterId ?? null;
    }
    // A save that changes the item's charter or warehouse must land in a
    // charter the person works in, and must not take the item out of one
    // they do not work in. An unchanged placement is not asked again: the
    // person can open the item, so they already work in it.
    if (updates.charter_id !== undefined || updates.warehouse_id !== undefined) {
      const finalCharterId =
        updates.charter_id !== undefined
          ? (updates.charter_id as string | null)
          : ((current as { charter_id?: string | null }).charter_id ?? null);
      const finalWarehouseId =
        (updates.warehouse_id as string | undefined) ?? currentWarehouseId ?? null;
      const currentCharterId = (current as { charter_id?: string | null }).charter_id ?? null;
      if (finalCharterId !== currentCharterId || finalWarehouseId !== (currentWarehouseId ?? null)) {
        await assertCanWorkInCharters(
          this.ctx,
          [
            { warehouseId: finalWarehouseId, charterId: finalCharterId },
            { warehouseId: currentWarehouseId ?? null, charterId: currentCharterId },
          ],
          { retryableWhenUnreadable: true },
        );
      }
    }

    // Model B: the subset of this edit that is a SHARED product field (vs.
    // per-placement). Picked from `updates` (already snake_case columns) so
    // there's no separate camelCase→column mapping to keep in sync.
    const sharedUpdates: Record<string, unknown> = {};
    for (const key of SHARED_ITEM_FIELDS) {
      if (key in updates) sharedUpdates[key] = updates[key];
    }

    // A SKU edit moves the whole group (the fan-out below): refuse, before
    // this record's UPDATE, a move the fan-out could not finish, so a refused
    // edit never leaves this record alone on the new SKU. Same condition as
    // the fan-out: a blank SKU is never grouped.
    if (
      typeof updates.sku === 'string' &&
      originalSku &&
      originalSku.trim().length > 0 &&
      updates.sku !== originalSku
    ) {
      const cur = current as { charter_id?: string | null; bin_location?: string | null };
      await this.assertSkuGroupCanMove(id, originalSku, updates.sku, {
        charterId:
          ('charter_id' in updates ? (updates.charter_id as string | null) : cur.charter_id) ??
          null,
        binLocation:
          ('bin_location' in updates
            ? (updates.bin_location as string | null)
            : cur.bin_location) ?? null,
      });
    }

    const { data, error } = await this.ctx.supabase
      .from('inventory_items')
      .update(updates)
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id)
      .select('*')
      .single();

    if (error) {
      // Duplicate SKU at the same PLACEMENT trips the partial unique index
      // inventory_items_org_sku_charter_bin_unique (organization_id, sku,
      // charter_id, bin_location) WHERE deleted_at IS NULL (migration 0234).
      // The same SKU is ALLOWED across different charters/racks (Model B: one
      // row per placement) — a collision only means this exact charter + rack
      // already carries that SKU. Surface it as a clear, actionable message
      // instead of the opaque "internal error" the raw rethrow produced.
      if (error.code === '23505') {
        const cur = current as { sku?: string | null; charter_id?: string | null; bin_location?: string | null };
        throw await this.skuTakenError(
          ('sku' in updates ? (updates.sku as string) : cur.sku) ?? '',
          ('charter_id' in updates ? (updates.charter_id as string | null) : cur.charter_id) ?? null,
          ('bin_location' in updates ? (updates.bin_location as string | null) : cur.bin_location) ?? null,
          id,
        );
      }
      throw new ServiceError('internal_error', error.message);
    }
    // The target row committed; the sibling fan-out below can still throw.
    // The AI applyReorderPoint tool calls this with no invalidation of its own,
    // so a changed reorder point left the cached low-stock badge wrong.
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'item.update');

    // before/after for the P1 diff drawer — restricted to the CHANGED keys
    // on the TARGET row only (current = pre-patch, data = post-patch).
    // Deliberately does NOT reach into the Model-B sibling fan-out below —
    // that's a separate set of rows this audit event isn't about.
    const beforeRow = current as Record<string, unknown>;
    const afterRow = data as Record<string, unknown>;
    // Record only keys whose VALUE actually changed. The edit form submits
    // the full patch, so submitted keys alone made every save read as
    // "Fields changed: <all 19 fields>" (owner report 2026-07-15). Both
    // sides are DB rows (same type representation); jsonb columns compare
    // via stringify (Postgres normalizes jsonb key order, so it's stable).
    // `updated_by` stays excluded as cosmetic.
    const jsonEq = (a: unknown, b: unknown) =>
      a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const changedKeys = Object.keys(updates)
      .filter((k) => k !== 'updated_by')
      .filter((k) => !jsonEq(beforeRow[k], afterRow[k]));

    // Re-embed only when a field the embedding is built from changed
    // (itemEmbeddingSource: name, SKU, barcode, description, and the author
    // in custom_fields) — saves a Gemini call when the user only edited
    // price / reorder thresholds. Started HERE, right after this row's own
    // UPDATE committed and before the SKU fan-out, which can still throw (a
    // new SKU taken at another record's rack): the row keeps what it was
    // saved with either way, so its search data must follow. The UPDATE
    // already cleared the row's old vector when its text changed (trigger
    // 0401), so an embed that fails leaves it for the next sweep. Held by
    // keepAlive, never awaited (see embedInBackground).
    const EMBED_RELEVANT_KEYS = new Set([
      'name',
      'sku',
      'barcode',
      'description',
      'custom_fields',
    ]);
    const searchedKeysChanged = changedKeys.filter((k) => EMBED_RELEVANT_KEYS.has(k));
    if (searchedKeysChanged.length > 0) {
      embedInBackground([id], this.ctx);
    }

    // Model B: fan out shared product fields to every OTHER placement of
    // this SKU. Keyed on the ORIGINAL sku (captured above, before the patch)
    // so that a sku edit re-keys the whole group together. Per-placement
    // fields (charter/warehouse/location/bin/on-hand/status, rack
    // custom_fields) are never in sharedUpdates, so a charter/qty-only edit
    // never reaches this block. Blank/whitespace skus are never grouped
    // (matches groupPlacementsBySku's "blank sku = its own placement").
    // On-hand is per-row and is NEVER touched here — no adjust_stock call.
    let propagatedToSku: string | null = null;
    if (originalSku && originalSku.trim().length > 0 && Object.keys(sharedUpdates).length > 0) {
      // KNOWN LIMITATION: the target row was already updated (and committed)
      // in the prior statement above, in a SEPARATE statement from this
      // sibling fan-out — there is no shared transaction wrapping the two.
      // A `sku` re-key whose NEW sku collides at one sibling's (org, sku,
      // charter_id, bin_location) (migration 0234) is refused BEFORE the
      // target UPDATE (assertSkuGroupCanMove), so nothing is written. What
      // remains is a race: a record that takes such a slot between that check
      // and this UPDATE makes it fail with 23505 below, and the group is left
      // SPLIT: the target row on the new sku, its siblings on the old one.
      // That is surfaced to the caller as the `conflict` error (not silent,
      // not cross-tenant — organization_id stays scoped throughout — and
      // on-hand quantities / stock ledger are untouched). Closing the race
      // needs target+siblings moved in one transactional database function
      // (designed in the B26 pull request, not yet built).
      //
      // Deliberately the SERVICE-ROLE admin client, not this.ctx.supabase:
      // the RLS-scoped client is subject to inventory_items_update →
      // user_can_access_inventory(warehouse_id, charter_id, 'write') (mig
      // 0008), so a warehouse-scoped staff user editing a shared field would
      // have this UPDATE silently RLS-filter out sibling placements sitting
      // in warehouses/charters they can't write to. PostgREST reports a
      // zero-row-matched UPDATE as success (no error), so that would leave
      // the "shared" field SILENTLY DIVERGED across placements — exactly the
      // invariant this fan-out exists to guarantee. Product-level fields are
      // org-wide by design, so propagation must be all-or-nothing regardless
      // of the editor's warehouse scope. The target row above stays on
      // this.ctx.supabase (RLS-guarded) — only this sibling fan-out is
      // privileged, and the explicit organization_id filter below is the
      // mandatory tenant-isolation floor now that RLS is bypassed.
      // `.select('id')` returns the records it rewrote, for their search data
      // (below).
      const admin = createAdminClient();
      const { data: siblings, error: sibErr } = await admin
        .from('inventory_items')
        .update({ ...sharedUpdates, updated_by: this.ctx.userId })
        .eq('organization_id', this.ctx.organizationId)
        .eq('sku', originalSku)
        .is('deleted_at', null)
        .neq('id', id)
        .select('id');
      if (sibErr) {
        if (sibErr.code === '23505') {
          // Honest about the known limitation above: this record already has
          // the new SKU; the others could not follow and keep the old one.
          // Only a SKU re-key can collide (no other shared field is in the
          // 0234 key); the second sentence is a fallback that never fires.
          const newSku = sharedUpdates.sku as string | undefined;
          throw new ServiceError(
            'conflict',
            newSku
              ? `This record's SKU is now ${newSku}, but the other records that shared SKU ${originalSku} could not follow: another record already uses ${newSku} in the same charter and rack as one of them. They keep SKU ${originalSku}.`
              : `This record was saved, but the other records that share SKU ${originalSku} could not be updated. Try again.`,
            { reason: 'sku_taken_by_sibling', sku: newSku ?? originalSku, previousSku: originalSku },
          );
        }
        throw new ServiceError('internal_error', sibErr.message);
      }
      // If sku itself changed, the group's new identity is the new sku;
      // otherwise it's unchanged (still originalSku).
      propagatedToSku = (sharedUpdates.sku as string | undefined) ?? originalSku;

      // The other records now carry this record's new name, SKU, barcode or
      // description, so their embeddings no longer match their text either:
      // re-embed the ones this UPDATE returned, in one bounded loop held by
      // keepAlive. Through the client that wrote them (the service role, for
      // the reason above): the editor's own client could not read a record
      // in a warehouse they cannot see. embedInventoryItem scopes its read
      // and its write to this organization and to each id. The fan-out
      // UPDATE itself cleared the embedding of every record whose own text it
      // changed (trigger 0401, judged row by row), so a record whose value
      // differed from this one's (a CSV import named it differently) and an
      // embed here that fails are left for the next sweep, never as a stale
      // vector. custom_fields is per record and never fanned out, so an
      // author change re-embeds this record only.
      const siblingIds = ((siblings ?? []) as Array<{ id: string }>).map((r) => r.id);
      const sharedSearchedChanged = searchedKeysChanged.some((k) =>
        (SHARED_ITEM_FIELDS as readonly string[]).includes(k),
      );
      if (sharedSearchedChanged && siblingIds.length > 0) {
        embedInBackground(siblingIds, {
          supabase: admin,
          organizationId: this.ctx.organizationId,
        });
      }
    }

    void audit(
      {
        event: 'inventory.item.updated',
        entityType: 'inventory_item',
        entityId: id,
        warehouseId: (data as { warehouse_id?: string | null }).warehouse_id ?? null,
        before: Object.fromEntries(changedKeys.map((k) => [k, beforeRow[k]])),
        after: Object.fromEntries(changedKeys.map((k) => [k, afterRow[k]])),
        extra: {
          changed_keys: changedKeys,
          ...(propagatedToSku ? { propagated_to_sku: propagatedToSku } : {}),
        },
      },
      this.ctx,
    );

    // A tracking_type move is its OWN event, not a line in a generic edit's
    // changed_keys list: it changes what receiving DEMANDS of every unit from
    // here on (serials required, optional, or refused), and "when did this
    // product stop needing serials, and who decided that?" has to be answerable
    // on its own. The event type and the Activity-feed label for it already
    // existed; nothing had ever emitted it.
    if (trackingTypeChanged) {
      void audit(
        {
          event: 'item.tracking_type.changed',
          entityType: 'inventory_item',
          entityId: id,
          warehouseId: (data as { warehouse_id?: string | null }).warehouse_id ?? null,
          before: { tracking_type: currentTrackingType },
          after: { tracking_type: nextTrackingType },
        },
        this.ctx,
      );
    }

    // ═══ SETTING A RACK ON THE EDIT FORM MOVES THE STOCK ═══
    //
    // It did not, and that was the whole bug (owner report, 2026-08-20, "6 foot
    // table"): typing 7 / B here wrote bin_location '7-B' and
    // custom_fields.rack_number/_row, the detail page then read "Warehouse A 7-B", and
    // all ten units stayed in Unplaced with no movement written. The label said
    // one thing and the stock said another.
    //
    // THE INCONSISTENCY IS WHAT MADE IT A TRAP. The same two boxes already MOVE
    // stock on manual create (placeManualCreateOnRack) and in bulk Set rack
    // (placeItemsOntoRackByName). Only single-item edit relabelled, which is
    // not a distinction anybody could infer from the form.
    //
    // REUSES THE BULK HELPER rather than cloning stock logic, so all three
    // paths keep one definition of what placing means — including the rule
    // that matters most here: an item whose stock is SPLIT across several
    // placements is relabelled and NEVER moved, because there is no honest way
    // to decide which rack the operator meant. Stock that is not yet placed
    // (Staging, Unplaced, a bare site) is auto-placed; a single existing rack
    // holding is moved wholesale.
    //
    // BOOKS ARE DELIBERATELY EXCLUDED. A book records a crate as well as a
    // rack, and silently placing one onto a bare rack from this form is exactly
    // the crate erasure that bit Maus I on 2026-08-17. Books have their own
    // placement path with a confirmation gate; it should stay the only way.
    let placementFailed: { rackName: string } | undefined;
    const isBookRow = ((current as { item_type?: string | null }).item_type ?? null) === 'book';
    if (!isBookRow && changedKeys.includes('custom_fields')) {
      const rackOf = (row: Record<string, unknown>) => {
        const cf = (row.custom_fields ?? {}) as Record<string, unknown>;
        const parsed = normalizeRackFields({
          number: typeof cf.rack_number === 'string' ? cf.rack_number : null,
          row: typeof cf.rack_row === 'string' ? cf.rack_row : null,
        });
        const num = parsed.number || null;
        return { num, row: num ? parsed.row?.toUpperCase() ?? null : null };
      };
      const before = rackOf(beforeRow);
      const after = rackOf(afterRow);
      // Only on a real CHANGE to a real rack. Re-placing on every save would
      // drag stock back onto the label after somebody had deliberately
      // transferred it away, and clearing the rack is a relabel, not a move —
      // there is nowhere to move stock TO.
      const rackChanged = after.num !== null && (after.num !== before.num || after.row !== before.row);
      if (rackChanged) {
        const rackName = formatRackLabel({ number: after.num!, row: after.row });
        try {
          const outcome = await this.placeItemsOntoRackByName(
            [id],
            after.num,
            after.row,
            rackName,
            'Edit item',
          );
          // Stock in another warehouse (0371) did not move either, so the
          // label is ahead of it just the same.
          if (outcome.failedItemIds.length > 0 || outcome.elsewhereItemIds.length > 0) {
            placementFailed = { rackName };
          }
        } catch (e) {
          // FAIL-SOFT, LOUD. The edit itself already succeeded and must not be
          // undone by a placement hiccup — but the caller is told, because the
          // silent version of this is the defect being fixed.
          console.error('[item update] rack auto-place failed', {
            itemId: id,
            rackName,
            error: e instanceof Error ? e.message : String(e),
          });
          placementFailed = { rackName };
        }
      }
    }

    return placementFailed ? { ...(data as object), placementFailed } : data;
  }

  /**
   * The guard on rewriting `inventory_items.tracking_type` in place.
   *
   * WHY THIS EXISTS AT ALL. `tracking_type` is the ONE column post_receipt_v2
   * reads to decide whether a receipt must capture a serial per unit, may
   * capture 0..qty of them, or must refuse them. Flipping it on a product that
   * already has a stock history retro-actively changes the contract the units
   * ALREADY counted were received under: units booked as serialized keep their
   * serial_registry rows while the item claims it never needed any, and units
   * booked untracked suddenly answer to an item that says every one of them has
   * an identifier. Nothing reconciles that afterwards.
   *
   * Plan open question 5's default, now implemented: a product WITH
   * stock_movements cannot change tracking mode in place. Everything before
   * this was `TRACKING_MODE_CHANGE_REQUIRES_MIGRATION` declared in
   * SPORTS_ERROR_CODES, rendered in SPORTS_ERROR_META, and thrown from nowhere
   * — while any `items:update` caller could rewrite the column freely, with
   * 'none' carrying no gate whatsoever.
   *
   * FAIL CLOSED on a read error: a flaky count must never be read as "no
   * history, go ahead".
   *
   * For a product with NO history the change is allowed, but a SPORTS category
   * still gets the last word: the subcategory profile's `allowedModes` is the
   * same list `resolveModeOverride` enforces at create time, so the two seams
   * cannot disagree about what a shoe is allowed to be. A non-sports category
   * expresses no policy and is left exactly as it was.
   */
  private async assertTrackingTypeChangeAllowed(
    id: string,
    next: TrackingTypeValue,
    profile: ResolvedTrackingProfile,
  ): Promise<void> {
    const { count, error } = await this.ctx.supabase
      .from('stock_movements')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', this.ctx.organizationId)
      .eq('item_id', id);
    if (error) {
      throw new ServiceError(
        'internal_error',
        'Could not check this item’s stock history before changing how it is tracked. Please try again.',
      );
    }
    if ((count ?? 0) > 0) {
      throw new ServiceError(
        'validation_error',
        'This product already has stock movements, so how it is tracked cannot be changed in place. Contact support to migrate it, or create a new product with the tracking you need.',
        { code: 'TRACKING_MODE_CHANGE_REQUIRES_MIGRATION' },
      );
    }
    if (!profile.isSports || !profile.profile) return;
    const allowed = new Set(profile.profile.allowedModes.map(trackingTypeForMode));
    if (!allowed.has(next)) {
      throw new ServiceError(
        'validation_error',
        `This category's Sports subcategory does not allow "${next}" tracking.`,
        { code: 'TRACKING_MODE_NOT_ALLOWED' },
      );
    }
  }

  /**
   * Per-location holdings for the ARCHIVE STOCK-GUARD. Reads the SAME shape as
   * placements() (item_stock_levels joined to the location for its display
   * name, non-empty holdings only) but is FAIL-CLOSED where placements() is
   * fail-open: a read error THROWS instead of degrading to [], because the
   * guard must BLOCK an archive it cannot prove is safe — refusing a legitimate
   * archive is recoverable, silently orphaning stock is not.
   */
  private async holdingsForGuard(
    id: string,
  ): Promise<Array<{ locationId: string; label: string; quantity: number }>> {
    const { data, error } = await this.ctx.supabase
      .from('item_stock_levels')
      .select('location_id, quantity, locations!inner(id, name, kind)')
      .eq('organization_id', this.ctx.organizationId)
      .eq('item_id', id)
      .gt('quantity', 0);
    if (error) {
      throw new ServiceError(
        'internal_error',
        'Could not verify this item has no stock before archiving. Please try again.',
      );
    }
    return ((data ?? []) as unknown as Array<{
      location_id: string;
      quantity: number;
      locations: { name: string; kind: string | null };
    }>).map((row) => ({
      locationId: row.location_id,
      label: formatHoldingLabel(row.locations?.kind ?? null, row.locations?.name ?? ''),
      quantity: Number(row.quantity),
    }));
  }

  /**
   * Throws a NAMED validation error when an item still holds stock — the guard
   * that stops archive() from silently orphaning it. `total` is the greater of
   * the item row's quantity_on_hand and the sum of its holdings, so stock that
   * exists on the row but isn't (yet) split into item_stock_levels still blocks.
   */
  private async assertArchivableOrThrow(id: string, item: unknown): Promise<void> {
    // The caller's own holdings read and the stock in warehouses they cannot
    // see (0371), together. The block itself was already right for a staff
    // member (quantity_on_hand counts every warehouse), but the message listed
    // only the visible holdings, so its parts did not add up to its total.
    // FAIL-CLOSED on either read, like holdingsForGuard: a guard that cannot
    // see all of the stock does not let the archive through.
    const [holdings, elsewhere] = await Promise.all([
      this.holdingsForGuard(id),
      this.hiddenHoldingsFor([id]),
    ]);
    if (!elsewhere.ok) {
      throw new ServiceError(
        'internal_error',
        'Could not verify this item has no stock before archiving. Please try again.',
      );
    }
    const hidden = holdingsElsewhereTotal(elsewhere.byItem.get(id));
    const placedTotal = holdings.reduce((sum, h) => sum + h.quantity, 0) + hidden;
    const onHand = Number((item as { quantity_on_hand?: number }).quantity_on_hand ?? 0);
    const total = Math.max(onHand, placedTotal);
    if (total > 0) {
      throw new ServiceError(
        'validation_error',
        formatArchiveStockBlockMessage(
          total,
          holdings.map((h) => ({ label: h.label, quantity: h.quantity })),
          hidden,
        ),
      );
    }
  }

  /**
   * Bulk twin of assertArchivableOrThrow. ONE query reads every non-empty
   * holding across `ids`; a single-item batch that still holds stock reuses the
   * detailed archive() message (so bulk-of-one matches the item-detail dialog),
   * a multi-item batch names the count of affected items. FAIL-CLOSED: a read
   * error blocks the batch rather than risk orphaning stock.
   */
  /**
   * Every positive `item_stock_levels` holding for `ids` — the only shape that
   * is safe at scale.
   *
   * PostgREST clamps EVERY response to `[api] max_rows = 1000`
   * (supabase/config.toml) and says NOTHING when it does (pattern #3). Three
   * callers used to hand a whole page of item ids to one un-ranged
   * `.in('item_id', …)`, so past 1000 holdings:
   *   - the bulk archive guard stopped seeing the items that still held stock
   *     and archived them anyway — precisely the silent orphan it exists to
   *     prevent;
   *   - bulk "Set rack" wrote the rack LABEL, never moved the stock, and
   *     reported `0 failed` (the `label_mismatch` the Exception Center flags);
   *   - list() reported staged/unplaced/placed_racks as empty for the overflow.
   *
   * So: BATCH the ids (a request-size limit, not a row one: 100 ids per
   * request, since one `.in()` past ~215 uuids answers 414 locally and past
   * ~395 fails in production) and PAGE each batch with the stable
   * `.order('id')` — fetchAllRowsByIds does both.
   *
   * THROWS on a read error, because fetchAllRowsByIds does. That is
   * deliberate: each caller must DECIDE (the archive guard fails closed,
   * list() logs and degrades, the placement pass reports every item as
   * failed). What none of them may do any more is what the old
   * `const { data }` did — read a failed query as "this item has no holdings".
   */
  /**
   * Runs an id-filtered read in batches and concatenates the rows (100 ids per
   * request, each batch paged, a few batches at a time). A single `.in()`
   * carrying ~395+ uuids fails on the Node runtime as a bare
   * `TypeError: fetch failed`, which meant bulkUpdate's advertised "500 items
   * at a time" was a lie — the batch died on its FIRST read, before any guard
   * ran. `build` must end with `.order(…'id'…).range(from, to)`.
   *
   * Throws ServiceError('internal_error') on a page error: these reads decide
   * which items a bulk op may touch, so a partial answer is not an answer.
   */
  /**
   * Bulk "Set category" (B27): every selected item that MOVES must meet the
   * landing category's Sports rules, exactly as one edit's move must
   * (assertVariantChangeAllowed): the module for a Sports category, no jersey
   * number where the product type has none, a size its scale holds, and every
   * size, size system or number it requires. Items already in the category
   * are not moved and not judged. One refusal refuses the batch before any
   * write; moving the rest would leave the person to find which items stayed.
   * A batch of one reads the single edit's own sentence; a larger one counts
   * the refused items and names the first.
   */
  private async assertBulkCategoryMoveAllowed(
    ids: readonly string[],
    categoryId: string | null,
  ): Promise<void> {
    const profile = await resolveTrackingProfile(this.ctx, categoryId, this.trackingProfiles);
    // A category with no Sports profile and no size scale has no rule to meet.
    if (!profile.isSports && !profile.sizeScaleId) return;

    // FAIL-CLOSED (chunkedItemRead throws): an unread row is never moved
    // unjudged.
    const rows = await this.chunkedItemRead<{
      id: string;
      name: string | null;
      category_id: string | null;
      variant_size: string | null;
      variant_size_system: string | null;
      jersey_number: string | null;
    }>(
      ids,
      (batch) => (from, to) =>
        this.ctx.supabase
          .from('inventory_items')
          .select('id, name, category_id, variant_size, variant_size_system, jersey_number')
          .eq('organization_id', this.ctx.organizationId)
          // in-list-bound: one fetchAllRowsByIds batch, handed in by chunkedItemRead
          .in('id', batch)
          .is('deleted_at', null)
          .order('id')
          .range(from, to),
    );
    const moving = rows.filter((r) => (r.category_id ?? null) !== categoryId);
    if (moving.length === 0) return;
    if (profile.isSports) assertModuleEnabled(this.ctx, 'sports');

    let scale: { sizeSystem: string | null; allowedSizes: Set<string> | null } | null = null;
    const loadScale = async () => (scale ??= await this.loadSizeScale(profile.sizeScaleId));
    const refused: Array<{ name: string; error: ServiceError }> = [];
    for (const r of moving) {
      const values: VariantRuleValues = {
        size: r.variant_size ?? null,
        sizeSystem: r.variant_size_system ?? null,
        jerseyNumber: r.jersey_number ?? null,
      };
      try {
        await this.assertVariantChangeAllowed({
          profile,
          categoryChanged: true,
          stored: values,
          next: values,
          loadScale,
        });
      } catch (e) {
        if (e instanceof ServiceError && e.code === 'validation_error') {
          refused.push({ name: r.name ?? 'An item', error: e });
          continue;
        }
        throw e;
      }
    }
    const [first] = refused;
    if (!first) return;
    if (ids.length === 1) throw first.error;
    throw new ServiceError(
      'validation_error',
      `${refused.length} of the selected items cannot move to this category. "${first.name}": ${first.error.message} Nothing was changed.`,
      { code: 'BULK_CATEGORY_MOVE_REFUSED', refused: refused.length },
    );
  }

  private chunkedItemRead<Row>(
    ids: readonly string[],
    build: (batch: string[]) => (
      from: number,
      to: number,
    ) => PromiseLike<{
      data: Row[] | null;
      error: { message: string } | null;
    }>,
  ): Promise<Row[]> {
    return fetchAllRowsByIds<Row>(ids, build);
  }

  private holdingsForItemIds<Row>(ids: readonly string[], select: string): Promise<Row[]> {
    const ctx = this.ctx;
    return fetchAllRowsByIds<Row>(
      ids,
      (batch) => (from, to) =>
        ctx.supabase
          .from('item_stock_levels')
          .select(select)
          .eq('organization_id', ctx.organizationId)
          .in('item_id', batch)
          .gt('quantity', 0)
          .order('id')
          .range(from, to) as unknown as PromiseLike<{
          data: Row[] | null;
          error: { message: string } | null;
        }>,
    );
  }

  /**
   * ONE batched read of where the given items' stock is placed, for the
   * Staging put-away dialog: a rack pick goes to the crate on that rack that
   * already holds the item. Returns only `{ itemId, locationId, quantity }`
   * (quantity above zero), through the caller's own client, so a member below
   * manager gets the holdings in their own warehouses and no others; the page
   * keeps only those in locations it offers as destinations. Batched 100 ids
   * per request and paged (holdingsForItemIds). Never throws: on a failed read
   * the dialog simply does not switch, and the failure is reported.
   */
  async placedHoldingsForItems(
    itemIds: readonly string[],
  ): Promise<Array<{ itemId: string; locationId: string; quantity: number }>> {
    const ids = [...new Set(itemIds)];
    if (ids.length === 0) return [];
    try {
      const rows = await this.holdingsForItemIds<{
        item_id: string;
        location_id: string;
        quantity: number;
      }>(ids, 'item_id, location_id, quantity');
      return rows.map((r) => ({
        itemId: r.item_id,
        locationId: r.location_id,
        quantity: Number(r.quantity),
      }));
    } catch (e) {
      reportDegradedRead('inventory.staged_worklist.placed_holdings', e, { items: ids.length });
      return [];
    }
  }

  /**
   * `onHandById` is each target item's quantity_on_hand, read through the
   * caller's own client with the rows bulkUpdate already loads (see there).
   */
  private async assertBulkArchivableOrThrow(
    ids: string[],
    onHandById: ReadonlyMap<string, number>,
  ): Promise<void> {
    if (ids.length === 0) return;
    // CHUNKED + PAGED (see holdingsForItemIds). This read used to be one
    // un-ranged `.in()` over up to 500 ids, and an item can hold several rows
    // (staging + unplaced + rack + crate). Past the 1000-row cap the overflow
    // items simply vanished from `byItem`, `byItem.size === 0` read as "clean",
    // and they archived while still holding stock — with no error anywhere.
    //
    // ═══ AND THE STOCK THE CALLER CANNOT SEE (0371) ═══
    // A staff member reads holdings only in their own warehouses. An item in
    // their warehouse whose stock sits entirely in ANOTHER warehouse returned
    // no visible rows, and this guard (which decided from holdings alone)
    // archived it silently: the exact orphan it exists to stop. So, per item,
    // the stock is the greater of quantity_on_hand and visible + hidden
    // holdings (item_holdings_elsewhere, asked in parallel) — the single-item
    // guard's max(on hand, holdings) rule — and a refusal names the hidden
    // units. Either read failing blocks the batch.
    const elsewhereRead = this.hiddenHoldingsFor(ids);
    let data: unknown[];
    try {
      data = await this.holdingsForItemIds<unknown>(
        ids,
        'item_id, location_id, quantity, locations!inner(id, name, kind)',
      );
    } catch {
      // FAIL-CLOSED, unchanged: a read error blocks the batch rather than risk
      // orphaning stock.
      throw new ServiceError(
        'internal_error',
        'Could not verify these items have no stock before archiving. Please try again.',
      );
    }
    const elsewhere = await elsewhereRead;
    if (!elsewhere.ok) {
      throw new ServiceError(
        'internal_error',
        'Could not verify these items have no stock before archiving. Please try again.',
      );
    }
    const byItem = new Map<string, Array<{ label: string; quantity: number }>>();
    for (const row of data as unknown as Array<{
      item_id: string;
      quantity: number;
      locations: { name: string; kind: string | null };
    }>) {
      const arr = byItem.get(row.item_id) ?? [];
      arr.push({
        label: formatHoldingLabel(row.locations?.kind ?? null, row.locations?.name ?? ''),
        quantity: Number(row.quantity),
      });
      byItem.set(row.item_id, arr);
    }
    const holding: Array<{
      holdings: Array<{ label: string; quantity: number }>;
      hidden: number;
      total: number;
    }> = [];
    for (const id of new Set(ids)) {
      const holdings = byItem.get(id) ?? [];
      const hidden = holdingsElsewhereTotal(elsewhere.byItem.get(id));
      const visible = holdings.reduce((sum, h) => sum + h.quantity, 0);
      const onHand = Number(onHandById.get(id) ?? 0) || 0;
      const total = Math.max(onHand, visible + hidden);
      if (total > 0) holding.push({ holdings, hidden, total });
    }
    if (holding.length === 0) return;

    // Single-item batch → the detailed, location-naming message (bulk-of-one
    // must read exactly like the item-detail archive dialog).
    if (holding.length === 1) {
      const [only] = holding;
      throw new ServiceError(
        'validation_error',
        formatArchiveStockBlockMessage(only!.total, only!.holdings, only!.hidden),
      );
    }
    throw new ServiceError('validation_error', formatBulkArchiveStockBlockMessage(holding.length));
  }

  /**
   * @param opts.acknowledgeStock When true, SKIP the stock guard — a deliberate
   *   archive-with-stock (a discontinued line written off wholesale). The guard
   *   kills the SILENT orphan, not the ability to archive stock on purpose.
   */
  async archive(id: string, opts: { acknowledgeStock?: boolean } = {}) {
    assertPermission(this.ctx, 'items:update');
    const current = await this.get(id);
    const wh = (current as { warehouse_id?: string | null }).warehouse_id ?? null;
    if (wh) await assertWarehouseAccess(wh, 'write', this.ctx);

    // STOCK GUARD (hazard fix): archiving flips status to 'archived' and
    // DELIBERATELY preserves quantity_on_hand — so an item archived while it
    // still holds stock vanishes from every active screen while
    // item_stock_levels/quantity_on_hand keep counting its units in valuation
    // and reconciliation. That stock is orphaned: invisible but still counted.
    // Refuse by default, naming the total and where it sits, unless the caller
    // explicitly acknowledges. The zero-stock auto-archive cron never reaches
    // here (it archives via auto-archive.ts's own UPDATE), so this guard cannot
    // affect it.
    if (!opts.acknowledgeStock) {
      await this.assertArchivableOrThrow(id, current);
    }

    const { error } = await this.ctx.supabase
      .from('inventory_items')
      .update({ status: 'archived', updated_by: this.ctx.userId })
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', id);
    if (error) throw new ServiceError('internal_error', error.message);
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'item.archive');

    // Movement/Activity P3 Task 1: archiving an item deliberately PRESERVES
    // quantity_on_hand (no stock physically moves), so no stock_movements
    // row is written here. A previous version emitted a fictional
    // `adjust`/`reason:'item_archived'` row driving on-hand to 0 — nothing
    // ever reversed it on restore, which double-counted historical qty in
    // the dashboard-history reconstruction (currentQty − SUM(future Δ))
    // once the item re-entered scope. See migration 0271 for the one-time
    // cleanup of rows written by the old code.

    void audit(
      {
        event: 'inventory.item.archived',
        entityType: 'inventory_item',
        entityId: id,
        warehouseId: wh,
      },
      this.ctx,
    );
  }

  /**
   * Bulk-applies one of a small whitelist of mutations across multiple
   * items. Validates per-item warehouse access (so a manager can't batch-
   * mutate an item in a warehouse they can't write to). Returns counts.
   *
   * Why one method instead of bulkArchive / bulkSetCategory / etc.: the
   * permission check + per-item warehouse-access loop is identical for
   * all of them, and bundling keeps that loop in one place.
   */
  async bulkUpdate(input: {
    ids: string[];
    op:
      | { kind: 'archive' }
      | { kind: 'unarchive' }
      | { kind: 'set_category'; categoryId: string | null }
      | { kind: 'set_supplier'; supplierId: string | null }
      | { kind: 'set_location'; locationId: string | null }
      | { kind: 'set_status'; status: 'active' | 'archived' | 'discontinued' }
      | { kind: 'add_tags'; tagIds: string[] }
      | { kind: 'remove_tags'; tagIds: string[] }
      | {
          /**
           * Bulk Set rack — merges rack_number / rack_row into each row's
           * custom_fields (preserving anything else stored there) and
           * derives bin_location from the composed '{number}-{row}' label
           * so order pick + cycle-count PDFs keep their location signal.
           * Pass null for either piece to clear it.
           */
          kind: 'set_rack';
          rackNumber: string | null;
          rackRow: string | null;
        };
    /**
     * When true, SKIP the archive stock-guard for an 'archive' /
     * set_status:'archived' batch — the bulk twin of archive()'s
     * acknowledgeStock. Ignored for every other op.
     */
    acknowledgeStock?: boolean;
    /**
     * Set rack only (B16): ask before the op creates a rack that does not
     * exist, as New item and Duplicate do. Refuses BEFORE the label or the
     * stock is touched, with the new-rack question, unless `confirmNewRack`.
     * Only the web toolbar asks (bulkUpdateInventoryAction); other callers keep
     * their behaviour. Server-only, like the rest of this bag.
     */
    askBeforeNewRack?: boolean;
    /** Set rack only: the person's yes to the new-rack question. */
    confirmNewRack?: boolean;
  }): Promise<{
    ok: number;
    skipped: number;
    /**
     * Items a failed write batch left unchanged. The batches before it
     * committed (and were audited); the caller tells the operator to run the
     * action again on the same selection. Absent when every batch wrote.
     */
    failed?: number;
    placed?: number;
    /**
     * Set rack only: items whose stock demonstrably did NOT reach the rack —
     * every transfer for them was refused, or the destination rack could not be
     * resolved in their warehouse. The rack LABEL and pair were still written,
     * because that is what the operator typed and this op does not revert a
     * human instruction on their behalf; so the label is now ahead of the
     * stock, and saying so is the whole point of the count.
     *
     * `placed` cannot carry this: 0 also means "everything was already there",
     * so a batch where every move was refused was indistinguishable from one
     * that needed no moves — both printed a plain "Updated N items."
     *
     * Excludes the deliberate non-moves (already on the rack, split placement,
     * no stock) — see `placeItemsOntoRackByName`.
     */
    placeFailed?: number;
    /**
     * Set rack only: items with stock in warehouses the caller cannot see
     * (0371). That stock was not moved, because this caller cannot move stock
     * out of those warehouses; the rack label was still set, so it is ahead of
     * that stock. Never counted in `placeFailed`: nothing was refused, the
     * move was never the caller's to make. Managers never get it.
     */
    placeElsewhere?: number;
    /**
     * Set rack only: BOOKS whose crate summary was cleared because their stock
     * now sits on the rack and nowhere else. Reported so the toast can say it —
     * a crate label silently surviving a physical move is what sent pickers to
     * empty crates.
     *
     * PROVED by re-reading the row and comparing fingerprints, never inferred
     * from "the sync wrote it": a rewrite to the same crate is not a clear.
     */
    crateCleared?: number;
    /** Set rack only: books whose crate label could NOT be reconciled (split
     *  holdings, a concurrent edit, a failed write, or stock that never reached
     *  the rack), plus those rewritten to the value they already held. Their
     *  label is provably the same one it was. */
    crateUnchanged?: number;
    /**
     * Set rack only: books whose crate label was rewritten to a DIFFERENT crate.
     * Only reachable when the stock never reached the rack, so the summary
     * followed it to the crate that still holds it — a change the operator did
     * not ask for, which is neither a clear nor a no-op.
     */
    crateChanged?: number;
    /**
     * Set rack only: books whose crate label was deliberately KEPT because this
     * op moved their stock onto a plain rack and nobody was asked about
     * clearing the crate — bulk Set rack has no per-book confirmation channel,
     * so it can never grant `crateClearAcknowledged`. Most crates here are
     * label-only, so the label is the only record of the crate; wiping it under
     * a "Set rack" nobody read as "and forget the crate" is the Maus I incident.
     * The label may now be stale and the toast must say so. This is where
     * `crateCleared` used to land for those books; `crateCleared` now counts
     * only a clear that was actually performed.
     */
    cratePreserved?: number;
  }> {
    assertPermission(this.ctx, 'items:update');
    if (input.ids.length === 0) return { ok: 0, skipped: 0 };
    if (input.ids.length > 500) {
      throw new ServiceError(
        'validation_error',
        'Bulk operations are limited to 500 items at a time.',
      );
    }

    // CHUNKED: one `.in()` of all 500 ids never even reached the server (see
    // chunkedItemRead) — this read is what produces `allowedIds`, so a
    // truncated or failed answer silently narrows every guard below it.
    // `quantity_on_hand` rides along for the archive stock guard below (0371:
    // holdings alone no longer show a staff member every warehouse's stock).
    const rows = await this.chunkedItemRead<{
      id: string;
      warehouse_id: string | null;
      quantity_on_hand?: number | string | null;
    }>(
      input.ids,
      (batch) => (from, to) =>
        this.ctx.supabase
          .from('inventory_items')
          .select('id, warehouse_id, quantity_on_hand')
          .eq('organization_id', this.ctx.organizationId)
          // in-list-bound: one fetchAllRowsByIds batch, handed in by chunkedItemRead
          .in('id', batch)
          .is('deleted_at', null)
          .order('id')
          .range(from, to),
    );

    const access = await getWarehouseAccess(this.ctx);
    const writableSet = new Set(access.writableIds);
    const allowedIds: string[] = [];
    let skipped = 0;
    for (const r of rows ?? []) {
      const wh = (r.warehouse_id as string | null) ?? null;
      if (access.hasAllAccess || wh === null || writableSet.has(wh)) {
        allowedIds.push(r.id as string);
      } else {
        skipped += 1;
      }
    }
    if (allowedIds.length === 0) return { ok: 0, skipped };

    // STOCK GUARD (hazard fix), bulk twin of archive()'s: a bulk archive (or a
    // bulk set_status to 'archived') hides every selected item while their
    // stock keeps counting — the same silent-orphan hazard. Refuse the whole
    // batch when any selected item still holds stock, unless the caller
    // acknowledges. Naming every location across up to 500 items is noise, so a
    // multi-item block names the COUNT; a single-item block reuses the detailed
    // archive() message so bulk-of-one reads identically to the item-detail
    // archive dialog. set_status to a non-archived status never triggers this.
    const isBulkArchive =
      input.op.kind === 'archive' ||
      (input.op.kind === 'set_status' && input.op.status === 'archived');
    if (isBulkArchive && !input.acknowledgeStock) {
      await this.assertBulkArchivableOrThrow(
        allowedIds,
        new Map((rows ?? []).map((r) => [r.id, Number(r.quantity_on_hand ?? 0) || 0])),
      );
    }

    // Rack ops merge into custom_fields server-side via a SECURITY
    // INVOKER Postgres function (migrations 0064/0068). The function
    // does a single atomic UPDATE with
    // `custom_fields - keys || jsonb_build_object(...)` so concurrent
    // edits to other keys (author, book_grade, thumbnail_url) aren't
    // clobbered. p_scope='auto' branches per row on item_type so books
    // get the legacy book_rack_* keys and items get the neutral rack_*.
    // The RPC returns the actual row_count, which we surface as `ok`
    // so a UI like "Updated N items" doesn't lie when RLS filtered
    // some rows out.
    if (input.op.kind === 'set_rack') {
      // DECOMPOSE: bulk "Set rack" takes free text, so "22-B" typed into the
      // number box must land as ("22","B") — the shape the rack FILTER reads.
      const parsedRack = normalizeRackFields({
        number: input.op.rackNumber,
        row: input.op.rackRow,
      });
      const num = parsedRack.number || null;
      const row = num ? parsedRack.row?.toUpperCase() ?? null : null;
      const composedBin = num ? formatRackLabel({ number: num, row }) : null;

      // ═══ A NEW RACK ONLY WHEN THE PERSON SAID SO (B16) ═══
      // The placement below creates the rack in every warehouse that lacks it
      // and where it moves stock. Ask first, before the label RPC writes
      // anything, naming every such warehouse: the yes covers all of them.
      if (composedBin && input.askBeforeNewRack === true && input.confirmNewRack !== true) {
        const warehouseByItem = new Map<string, string | null>();
        const unitsByWarehouse = new Map<string, number>();
        const allowed = new Set(allowedIds);
        for (const r of rows ?? []) {
          const wh = (r.warehouse_id as string | null) ?? null;
          const units = Number(r.quantity_on_hand ?? 0) || 0;
          if (wh && units > 0 && allowed.has(r.id as string)) {
            warehouseByItem.set(r.id as string, wh);
            unitsByWarehouse.set(wh, (unitsByWarehouse.get(wh) ?? 0) + units);
          }
        }
        // Only the warehouses the placement would create the rack in, and the
        // units it would move there; every one of them is named. A failed read
        // asks from the stock counts, as before.
        const plan =
          (await this.rackPlacementUnitsByWarehouse([...warehouseByItem.keys()], (itemId) =>
            warehouseByItem.get(itemId) ?? null,
          )) ?? unitsByWarehouse;
        await this.refuseUnconfirmedNewRackIn(plan, composedBin);
      }

      // Batch-read the OLD rack label before the RPC overwrites it, so the
      // per-item audit rows below can carry a real before→after diff
      // instead of just the new value.
      // CHUNKED for the same request-size reason, org-scoped like every other
      // read here, and FAIL-CLOSED: the audit diff is part of the record, and
      // this runs before the RPC, so a failed read stops the op with nothing
      // written instead of auditing a null "before" (it used to be swallowed).
      const oldRackRows = await this.chunkedItemRead<{ id: string; bin_location: string | null }>(
        allowedIds,
        (batch) => (from, to) =>
          this.ctx.supabase
            .from('inventory_items')
            .select('id, bin_location')
            .eq('organization_id', this.ctx.organizationId)
            // in-list-bound: one fetchAllRowsByIds batch, handed in by chunkedItemRead
            .in('id', batch)
            .order('id')
            .range(from, to),
      );
      const oldBinById = new Map(oldRackRows.map((r) => [r.id, r.bin_location ?? null]));

      const { data: updatedCount, error } = await this.ctx.supabase.rpc(
        'inventory_set_rack',
        {
          p_item_ids: allowedIds,
          p_rack_number: num,
          p_rack_row: row,
          p_bin_location: composedBin,
          p_scope: 'auto',
        },
      );
      if (error) throw new ServiceError('internal_error', error.message);
      // The rack label committed; the stock placement below is best-effort.
      invalidateInventoryListAfterWrite(this.ctx.organizationId, 'item.bulk_set_rack');
      const ok = typeof updatedCount === 'number' ? updatedCount : 0;
      // Emit a per-item audit row for the set_rack mutation. We don't
      // know which of `allowedIds` survived RLS, so this slightly
      // over-counts when ok < allowedIds.length — acceptable cost for
      // a queryable trail.
      //
      // BATCHED AND AWAITED, before the placement pass. This used to be one
      // `void audit()` per item: 443 INSERTs started at once on the lab org,
      // the gateway answered 190 of them 502, and the placement's first read
      // (started right behind them) failed too, so every item came back
      // placeFailed. auditMany writes the same rows 100 per INSERT with at
      // most 2 in flight, and it is finished before the placement reads start.
      await auditMany(
        allowedIds.map((id) => ({
          event: 'inventory.item.updated' as const,
          entityType: 'inventory_item',
          entityId: id,
          before: { bin_location: oldBinById.get(id) ?? null },
          after: { bin_location: composedBin },
          extra: {
            bulk_op: 'set_rack',
            rack_number: num,
            rack_row: row,
            changed_keys: ['bin_location'],
          },
        })),
        this.ctx,
      );
      // Beyond writing the rack LABEL above, ACTUALLY PLACE the selected items'
      // not-yet-placed stock onto that rack — so bulk "Set rack" moves stock
      // in ONE action (the label alone never moved anything, which is the
      // reported bug). Only when a rack is given (clearing the rack just
      // clears the label). Best-effort: a placement hiccup must not undo the
      // label set, so failures are logged and `placed` just stays 0.
      let placed = 0;
      let placeFailed = 0;
      let placeElsewhere = 0;
      let crateCleared = 0;
      let crateUnchanged = 0;
      let crateChanged = 0;
      let cratePreserved = 0;
      if (composedBin) {
        // The crate summary as it stands BEFORE the stock moves. Read here for
        // two reasons: it is the `verified` freshness proof syncBookCratePlacement
        // requires, and reading it after the move would compare the row against
        // itself and prove nothing.
        const before = await this.readBookCrateSummaries(allowedIds).catch((e: unknown) => {
          // Reported, not just dropped: without this freshness proof the crate
          // labels are deliberately left as they were (see below), and a
          // persistent failure here would otherwise be invisible.
          void reportError(new Error(rawErrorText(e)), {
            tag: 'inventory.bulk_set_rack.crate_summaries',
            level: 'warning',
            organizationId: this.ctx.organizationId,
          });
          return null;
        });
        const placement = await this.placeItemsOntoRackByName(
          allowedIds,
          num,
          row,
          composedBin,
        ).catch((e) => {
          // The helper swallows its own per-holding failures, so reaching here
          // means the whole placement pass died. Nothing about it can be
          // claimed, so NOTHING is: every selected item is reported as not
          // placed. Erring toward a warning is the only safe direction — the
          // silent version of this is the bug being fixed.
          console.error('[bulkUpdate set_rack] bulk placement failed', e);
          return { placed: 0, failedItemIds: [...allowedIds], elsewhereItemIds: [] as string[] };
        });
        placed = placement.placed;
        placeFailed = placement.failedItemIds.length;
        placeElsewhere = placement.elsewhereItemIds.length;
        // ═══ THE CRATE SUMMARY MUST FOLLOW THE STOCK — DEFECT 3(4) ═══
        // inventory_set_rack above writes the RACK keys only (migration 0068).
        // This branch then PHYSICALLY RELOCATES every selected item's stock onto
        // that rack, so a book that read "Blue 4" carried on reading "Blue 4"
        // while crate Blue 4 held zero of its units — a picker walks to an
        // empty crate. The reconciliation clears it, because a book on a rack is
        // in no crate.
        //
        // NOT GATED, and that is a decision rather than an omission. The gate
        // (assertBookCratePlacementAllowed) REFUSES and asks a client to
        // confirm; this op has no per-book confirmation channel — the toolbar
        // fires one all-or-nothing "Set rack" for up to 500 mixed items — so
        // wiring it here would newly reject a shipped flow for the 114 books
        // that carry book_crate_*, with no way for the operator to answer. The
        // trade is bounded and defensible: the physical move is the operator's
        // own explicit instruction (they typed the rack), the sync still
        // refuses to touch a split or concurrently-edited book, every write is
        // audited before→after, and the counts come back so the toast can say
        // what happened to each label.
        //
        // WHAT "NOT GATED" NOW MEANS FOR THE CRATE (Maus I, 2026-08-17): because
        // this op can never put the crate question in front of a human, it can
        // never grant `crateClearAcknowledged`, so for a book that RECORDS a
        // crate the reconciliation KEEPS that label and reports it
        // (`cratePreserved`). The old rationale — "the summary's only true value
        // afterwards is no crate" — assumed the crate was a derived label; in
        // this warehouse most crates are label-only (no locations row), so the
        // label IS the crate and wiping it under "Set rack" is data loss. The
        // rack pair the operator typed is written exactly as before.
        if (before) {
          // NO `audit.toLocationId`: this op resolves a rack PER WAREHOUSE, so
          // there is no single destination id to record, and stamping the rack
          // NAME into a field every other caller fills with a uuid would put a
          // lie in the trail. The before→after diff and the `bulk_op:'set_rack'`
          // row emitted above already say what happened.
          // `rackWrittenByCaller` — the operator TYPED this pair and
          // `inventory_set_rack` already wrote it above. Handing it to the sync
          // is what stops the holdings-derivation from reverting it when the
          // physical move failed; see the option's doc for the full defect.
          // Both writers therefore emit the identical decomposed, upper-cased
          // pair, so the row can never end up labelled "28-A" on no rack.
          const sync = await this.syncBookCratePlacement(allowedIds, {
            verified: before,
            rackWrittenByCaller: { number: num, row },
          });
          // Count only books that HAD a crate recorded — those are the ones a
          // label change is visible for. A book with no crate is written the
          // same way and changes nothing anyone can see.
          const hadCrate = (id: string) => {
            const s = before.get(id);
            return !!s && (s.crateColor !== null || s.crateNumber !== null);
          };
          // EVERY not-written bucket, including `unplacedItemIds` — a book
          // whose stock never reached the rack (its per-holding transfer
          // failed) keeps the crate it had, and the count must say so rather
          // than quietly treating "changed nothing" as "nothing to change".
          crateUnchanged = [
            ...sync.failedItemIds,
            ...sync.skippedItemIds,
            ...sync.staleItemIds,
            ...sync.unplacedItemIds,
          ].filter(hadCrate).length;

          // ═══ THE COUNTS ARE PROVED, NOT INFERRED ═══
          // `syncedItemIds` says a write RAN, never that the value moved — and
          // these counts drive sentences an operator reads. The gap is real:
          // `placeItemsOntoRackByName` is per-holding best-effort, so when a
          // book's transfer fails and its one remaining holding is a CRATE, the
          // reconciliation rewrites that crate. The book is on no rack and its
          // label was not cleared, yet it lands in `syncedItemIds` all the same
          // — and "Cleared the crate label on 1 book now on the rack" was then
          // printed for a label that still exists, on a book that never moved.
          //
          // So re-read the rows the sync wrote and compare fingerprints, the
          // same proof `removeStockFromLocation` uses for `crateSyncUpdated`.
          // One read for the whole batch, only when something was written.
          const written = sync.syncedItemIds;
          const preserved = new Set(sync.cratePreservedItemIds);
          const after =
            written.length > 0
              ? await this.readBookCrateSummaries(written).catch((e: unknown) => {
                  console.error(
                    '[bulkUpdate set_rack] crate labels written but unreadable — not counted',
                    { error: e instanceof Error ? e.message : String(e) },
                  );
                  return null;
                })
              : new Map<string, BookCrateSummary>();
          for (const id of after ? written : []) {
            const was = before.get(id);
            const now = after!.get(id);
            // A row that vanished (deleted, or no longer item_type='book')
            // between the write and this read proves nothing either way.
            if (!was || !now) continue;
            const moved =
              bookCrateFingerprint(was.crateColor, was.crateNumber) !==
              bookCrateFingerprint(now.crateColor, now.crateNumber);
            if (!moved) {
              // Rewritten to the value it already held. Two distinct reasons,
              // and the operator is owed the difference:
              //   • PRESERVED — the stock reached the plain rack and the sync
              //     would have cleared the crate, but this op has no way to ask
              //     and so the label was KEPT (Maus I). It is now probably
              //     stale, and that is a different sentence from "could not be
              //     reconciled".
              //   • otherwise — the write ran and changed nothing visible (the
              //     stock never left its crate, say); if it HAD a crate, that
              //     crate is still on the label, which is what the "left
              //     unchanged" warning is for.
              if (preserved.has(id)) cratePreserved += 1;
              else if (hadCrate(id)) crateUnchanged += 1;
            } else if (now.crateColor === null && now.crateNumber === null) {
              // Cleared: the label named a crate and now names none, which on
              // this path means the stock reached the rack.
              crateCleared += 1;
            } else {
              // Rewritten to a DIFFERENT crate. Only reachable when the stock
              // never got to the rack, so the summary followed it to whatever
              // crate still holds it. A change the operator did not ask for and
              // would otherwise never hear about — it is neither "cleared" nor
              // "unchanged", and folding it into either one is the same lie in
              // a different sentence.
              crateChanged += 1;
            }
          }
        } else {
          // No freshness proof, so nothing may be written — see
          // syncBookCratePlacement's contract. The stock still moved and the
          // rack label was still written; only the crate summary is untouched.
          console.error(
            '[bulkUpdate set_rack] crate summaries unreadable — crate labels left as they were',
          );
        }
      }
      // RLS filtered the gap (if any). Surface it in `skipped` so the
      // "Updated X · Skipped Y" toast remains truthful. `placed` reports how
      // many holdings actually physically moved, for callers that want to
      // confirm Set rack did more than relabel.
      return {
        ok,
        skipped: skipped + (allowedIds.length - ok),
        placed,
        ...(placeFailed > 0 ? { placeFailed } : {}),
        ...(placeElsewhere > 0 ? { placeElsewhere } : {}),
        ...(crateCleared > 0 ? { crateCleared } : {}),
        ...(crateUnchanged > 0 ? { crateUnchanged } : {}),
        ...(crateChanged > 0 ? { crateChanged } : {}),
        ...(cratePreserved > 0 ? { cratePreserved } : {}),
      };
    }

    // Tag ops bypass the inventory_items row update — they only touch
    // the item_tags junction. Delegate to TagsService so the audit
    // events + tag-id validation stay in one place.
    if (input.op.kind === 'add_tags' || input.op.kind === 'remove_tags') {
      const tags = new TagsService(this.ctx);
      if (input.op.kind === 'add_tags') {
        await tags.bulkAddToItems(allowedIds, input.op.tagIds);
        return { ok: allowedIds.length, skipped };
      }
      // The removal runs in batches and returns what it did when a later
      // batch fails (the removed part is already audited).
      const removal = await tags.bulkRemoveFromItems(allowedIds, input.op.tagIds);
      if (removal.notWritten.length > 0) {
        void reportError(new Error('Bulk tag removal stopped partway'), {
          tag: 'inventory.bulk_update.partial',
          organizationId: this.ctx.organizationId,
          extra: {
            op: input.op.kind,
            ok: removal.written.length,
            failed: removal.notWritten.length,
          },
        });
        return { ok: removal.written.length, skipped, failed: removal.notWritten.length };
      }
      return { ok: allowedIds.length, skipped };
    }

    // A bulk MOVE is judged per item as a single edit's move is (B27,
    // integrator decision 2026-10-25): the landing category's Sports rules,
    // refused as a whole before any write, like the archive stock guard.
    if (input.op.kind === 'set_category') {
      await this.assertBulkCategoryMoveAllowed(allowedIds, input.op.categoryId);
    }

    const update: Record<string, unknown> = { updated_by: this.ctx.userId };
    switch (input.op.kind) {
      case 'archive':
        update.status = 'archived';
        // A human-initiated bulk archive is never a SYSTEM archive —
        // clear the flag so it can't be mistaken for one the zero-stock
        // cron made (guards against staleness if this row was
        // auto-archived, manually restored, and is now being
        // re-archived by hand). Mirrors the DB's own restore trigger
        // (_auto_restock_restore, migration 0266), which clears the
        // same flag on restock.
        update.auto_archived = false;
        break;
      case 'unarchive':
        update.status = 'active';
        // Same rationale as 'archive' above: a manual restore is never
        // a system one, so the flag must not survive it — otherwise a
        // later PO receipt (which only revives auto_archived=true rows,
        // see receiving.ts's maybeAutoUnarchive) could act on a row a
        // human already decided about.
        update.auto_archived = false;
        break;
      case 'set_status':
        update.status = input.op.status;
        break;
      case 'set_category':
        update.category_id = input.op.categoryId;
        break;
      case 'set_supplier':
        update.supplier_id = input.op.supplierId;
        break;
      case 'set_location':
        update.primary_location_id = input.op.locationId;
        break;
    }

    // Drop the cosmetic `updated_by` from the changed-keys list, same as
    // the single-item update() path — this is both the column set to
    // batch-read the OLD values for, and what lands in `extra.changed_keys`.
    const changedKeys = Object.keys(update).filter((k) => k !== 'updated_by');

    // Batch-read old values BEFORE the update so the per-item audit rows
    // below can carry a real before→after diff. Batched (up to 500 ids; one
    // `.in()` of that many fails), org-scoped, and FAIL-CLOSED: its error
    // used to be ignored, which wrote every audit row with a null "before".
    // It runs before any write, so a failure changes nothing.
    const ctx = this.ctx;
    const oldRows = await fetchAllRowsByIds<Record<string, unknown>>(
      allowedIds,
      (batch) => (from, to) =>
        ctx.supabase
          .from('inventory_items')
          .select(['id', ...changedKeys].join(', '))
          .eq('organization_id', ctx.organizationId)
          .in('id', batch)
          .order('id')
          .range(from, to) as unknown as PromiseLike<{
          data: Array<Record<string, unknown>> | null;
          error: { message: string } | null;
        }>,
    );
    const oldById = new Map<string, Record<string, unknown>>(oldRows.map((r) => [String(r.id), r]));

    // Written one batch at a time: each row's change is the same constant
    // patch, so a batch is correct on its own. A failure stops the rest;
    // whatever committed is invalidated and audited before it is reported,
    // and `failed` tells the operator to run the action again.
    const write = await writeInIdBatches(allowedIds, (batch) =>
      ctx.supabase
        .from('inventory_items')
        .update(update)
        .eq('organization_id', ctx.organizationId)
        .in('id', batch),
    );
    if (write.error !== null && write.written.length === 0) {
      throw new ServiceError('internal_error', write.error);
    }
    invalidateInventoryListAfterWrite(this.ctx.organizationId, `item.bulk_${input.op.kind}`);

    // Emit one audit row per affected item so the per-item history
    // surfaces in the "View history" link on the Recovery page and in
    // the audit log's entity filter. Map archive/unarchive to the
    // matching lifecycle events; everything else funnels into
    // `inventory.item.updated` with the bulk op kind in `extra` so the
    // audit reader can tell apart "edited via single form" from
    // "edited via bulk action".
    const bulkEvent =
      input.op.kind === 'archive'
        ? ('inventory.item.archived' as const)
        : input.op.kind === 'unarchive'
          ? ('inventory.item.restored' as const)
          : ('inventory.item.updated' as const);
    // Batched (auditMany): up to 500 rows in a few INSERTs, not 500
    // requests started at once.
    await auditMany(
      write.written.map((id) => {
        const oldRow = oldById.get(id) ?? {};
        return {
          event: bulkEvent,
          entityType: 'inventory_item',
          entityId: id,
          before: Object.fromEntries(changedKeys.map((k) => [k, oldRow[k] ?? null])),
          after: Object.fromEntries(changedKeys.map((k) => [k, update[k]])),
          extra: { bulk_op: input.op.kind, changed_keys: changedKeys },
        };
      }),
      this.ctx,
    );

    if (write.error !== null) {
      void reportError(new Error('Bulk update stopped partway'), {
        tag: 'inventory.bulk_update.partial',
        organizationId: this.ctx.organizationId,
        extra: {
          op: input.op.kind,
          ok: write.written.length,
          failed: write.notWritten.length,
          detail: write.error,
        },
      });
      return { ok: write.written.length, skipped, failed: write.notWritten.length };
    }
    return { ok: allowedIds.length, skipped };
  }

  /**
   * Where should a location-less POSITIVE stock adjustment land? Staging is
   * reserved for PO receipts awaiting put-away, so a manual add must never go
   * there. Prefer the item's dominant PLACED holding (rack/crate) so the added
   * units stay on the shelf; otherwise the warehouse's Unplaced location.
   * Returns null only when neither exists (a warehouse with no Unplaced loc),
   * in which case adjust_stock's default routing is the last resort.
   */
  private async resolveAdjustLocation(
    itemId: string,
    warehouseId: string | null,
  ): Promise<string | null> {
    // ONE query, with the location EMBEDDED, because the two-query version got
    // two things wrong that only the embed makes obvious:
    //
    //  (a) the `locations` lookup had no `.is('deleted_at', null)` — although
    //      the Unplaced fallback three lines below does. LocationsService.archive
    //      deliberately permits archiving a rack that still holds stock
    //      (`acknowledgeStock`) and its own doc calls the survivors
    //      "simultaneously counted and unreachable". Rack 100-A (2026-07-23) was
    //      archived with 22 units still on it, so a later location-less +10 on
    //      that item routed ten MORE units into a location hidden from every
    //      picker and transfer source. adjust_stock accepts the destination —
    //      assert_location_in_org checks org membership, not deleted_at — so
    //      nothing downstream catches it.
    //
    //  (b) it accepted only kind 'rack'|'crate'. `area` is equally a placement
    //      (PLACEMENT_KINDS in lib/locations/groups), and a NULL kind IS the
    //      Site encoding (0292/0331 — never backfilled). Both were pushed into
    //      Unplaced, SPLITTING one holding into two for no reason.
    //
    // The rule is therefore the simple one the doc above already states: keep
    // the added units in the item's dominant holding, wherever that is, unless
    // it is a system bucket (Staging is reserved for PO receipts; Unplaced is
    // the fallback anyway) or archived.
    //
    // One exception, decided by the same read: when that holding is a RACK and
    // a crate sitting on that rack also holds the item, the crate wins (see
    // crateOnRackInstead). The rack position and warehouse columns ride along
    // in the embed for that, so it costs no extra round trip.
    const { data: levels } = await this.ctx.supabase
      .from('item_stock_levels')
      .select(
        'location_id, quantity, locations!inner(kind, type, deleted_at, rack_number, rack_row, warehouse_id)',
      )
      .eq('item_id', itemId)
      .gt('quantity', 0);
    const rows = (levels ?? []) as unknown as Array<{
      location_id: string;
      quantity: number;
      locations: {
        kind: string | null;
        type: string | null;
        deleted_at: string | null;
        rack_number: string | null;
        rack_row: string | null;
        warehouse_id: string | null;
      } | null;
    }>;
    if (rows.length > 0) {
      const placed = rows
        .filter((r) => {
          const loc = r.locations;
          if (!loc || loc.deleted_at != null) return false;
          return !isSystemLocation(loc);
        })
        .sort((a, b) => Number(b.quantity) - Number(a.quantity))[0];
      if (placed) return this.crateOnRackInstead(placed, rows) ?? placed.location_id;
    }
    if (warehouseId) {
      const { data: unplaced } = await this.ctx.supabase
        .from('locations')
        .select('id')
        .eq('warehouse_id', warehouseId)
        .eq('kind', 'unplaced')
        .is('deleted_at', null)
        .limit(1)
        .maybeSingle();
      const id = (unplaced as { id?: string } | null)?.id;
      if (id) return id;
    }
    return null;
  }

  /**
   * resolveAdjustLocation's one exception: the dominant holding is a RACK and
   * a crate sitting on that same rack (same rack number and row, same
   * warehouse; `crateOnRackHolding`) also holds the item. The units go to the
   * crate, so one pile is not recorded half on the rack and half in the crate
   * on it. Archived crates are ignored. Null when there is nothing to switch
   * to, and the rack stands.
   */
  private crateOnRackInstead(
    placed: {
      locations: {
        kind: string | null;
        rack_number: string | null;
        rack_row: string | null;
        warehouse_id: string | null;
      } | null;
    },
    rows: ReadonlyArray<{
      location_id: string;
      quantity: number;
      locations: {
        kind: string | null;
        deleted_at: string | null;
        rack_number: string | null;
        rack_row: string | null;
        warehouse_id: string | null;
      } | null;
    }>,
  ): string | null {
    const rack = placed.locations;
    if (!rack || rack.kind !== 'rack') return null;
    const crate = crateOnRackHolding(
      { rackNumber: rack.rack_number, rackRow: rack.rack_row, warehouseId: rack.warehouse_id },
      rows.flatMap((r) =>
        r.locations
          ? [
              {
                locationId: r.location_id,
                quantity: Number(r.quantity),
                kind: r.locations.kind,
                rackNumber: r.locations.rack_number,
                rackRow: r.locations.rack_row,
                warehouseId: r.locations.warehouse_id,
                archived: r.locations.deleted_at != null,
              },
            ]
          : [],
      ),
    );
    return crate?.locationId ?? null;
  }

  async adjustStock(input: AdjustStockInput, opts: AdjustStockOptions = {}) {
    assertPermission(this.ctx, 'stock:adjust');
    // Verify the item is in a warehouse the user can write to before
    // delegating to the RPC. The RPC also enforces this server-side.
    // Pass ctx so the helper doesn't fall back to requireOrgContext()
    // (NEXT_REDIRECT trap when called from /api/* routes).
    const item = await this.get(input.itemId);
    if ((item as { status?: string }).status === 'archived') {
      throw new ServiceError(
        'validation_error',
        'Cannot adjust stock on an archived item. Unarchive it first.',
      );
    }
    const wh = (item as { warehouse_id?: string | null }).warehouse_id ?? null;
    if (wh) {
      // assertWarehouseAccess throws ForbiddenError, which is not a
      // ServiceError: every caller's error mapping (the /api/v1 adjust and
      // remove-stock routes, the web actions' toResult) sent it down the
      // unknown-error path, so a user outside the item's warehouse got a 500 /
      // "Something went wrong". On the phone a 5xx means "may or may not have
      // been saved", which invites a second tap on a write that was refused
      // before anything ran. It is an authorization refusal: say so, as a 403.
      // The message names no warehouse id (the raw one carries the uuid).
      try {
        await assertWarehouseAccess(wh, 'write', this.ctx);
      } catch (e) {
        if (e instanceof ForbiddenError) {
          // A failed read of the caller's own access says nothing about what
          // they may do: tell them to try again (nothing ran yet), as orders
          // and placement do.
          if (e.accessUnreadable) {
            throw new ServiceError('conflict', ORDER_WAREHOUSE_ACCESS_UNREADABLE_COPY, {
              reason: 'failed',
              retryable: true,
            });
          }
          throw new ServiceError('forbidden', ADJUST_WAREHOUSE_WRITE_REFUSED);
        }
        throw e;
      }
    }

    // A manual ADD with no explicit location must NOT land in Staging: the
    // adjust_stock RPC routes a null positive delta there (Staging is only for
    // PO receipts awaiting put-away). Default it to the item's current rack so
    // an adjustment stays on the shelf; fall back to the warehouse Unplaced
    // location. Negative deltas keep the null path (adjust_stock draws down from
    // placed stock, which correctly removes from the rack).
    //
    // `opts.beforeWrite` (the by-hand add's open purchase order check,
    // adjustStockByHand) runs HERE: after the permission, archived and
    // warehouse refusals above, so a change refused for those never shows a
    // warning first, and alongside the location lookup, so its one read adds
    // no round trip of its own. It may throw to stop the write.
    let locationId = input.locationId ?? null;
    const resolvesLocation = locationId == null && input.quantityChange > 0;
    const [resolvedLocation] = await Promise.all([
      resolvesLocation ? this.resolveAdjustLocation(input.itemId, wh) : null,
      opts.beforeWrite?.(),
    ]);
    if (resolvesLocation) locationId = resolvedLocation;

    // A MANUAL removal with no location draws in mode 'any' (0341): the shelf
    // first (racks/areas/crates, then Unplaced — exactly the 'placed' order),
    // and only if the shelf does not cover the delta, Staging. The default
    // 'placed' mode is the pick/ship contract (staged stock is never picked)
    // and it refused a full write-off of an item that had one unit sitting in
    // Staging after a return — ACE, 2026-08-17, four "internal error"s. Positive
    // deltas and explicit locations never reach this branch of the RPC.
    const drawMode = locationId == null && input.quantityChange < 0 ? 'any' : undefined;

    const keyed = opts.operationId !== undefined;
    const { data: written, error } = keyed
      ? await this.ctx.supabase.rpc('adjust_stock_once', {
          p_operation_id: opts.operationId,
          p_item_id: input.itemId,
          p_quantity_change: input.quantityChange,
          p_movement_type: input.movementType,
          p_location_id: locationId,
          p_reason: input.reason ?? null,
          p_notes: input.notes ?? null,
          ...(drawMode ? { p_mode: drawMode } : {}),
        })
      : await this.ctx.supabase.rpc('adjust_stock', {
          p_item_id: input.itemId,
          p_quantity_change: input.quantityChange,
          p_movement_type: input.movementType,
          p_location_id: locationId,
          p_reason: input.reason ?? null,
          p_notes: input.notes ?? null,
          ...(drawMode ? { p_mode: drawMode } : {}),
        });
    if (error) {
      // 0395: adjust_stock refuses a caller without stock:adjust itself (42501
      // forbidden, hint permission). assertPermission above stops that first,
      // so this is a permission revoked mid-request; checked before the
      // 'forbidden' arm below, which reads any other 42501 as a warehouse one.
      const guard = dbGuardRefusal(error, 'adjust');
      if (guard) throw guard;
      // A keyed call has three refusals an unkeyed one cannot meet (the
      // function is missing, the id was used for another request, the
      // operation's lock was busy); each wrote nothing and none falls back to
      // the unkeyed write.
      if (keyed) {
        const keyedFailure = keyedCallFailure(error);
        if (keyedFailure) throw keyedFailure;
      }
      // 'insufficient_placed_stock' does NOT contain the substring
      // 'insufficient_stock', so it used to fall through to internal_error and
      // reach the user as "Something went wrong". Match the specific class first.
      if (error.message.includes('insufficient_placed_stock')) {
        throw new ServiceError(
          'validation_error',
          "This item's stock by location does not cover that quantity. Its holdings (racks, crates, unplaced and staging) add up to less than the amount removed — run a cycle count or place the missing stock first.",
        );
      }
      if (error.message.includes('insufficient_stock')) {
        throw new ServiceError('validation_error', 'Insufficient stock for this adjustment');
      }
      if (error.message.includes('forbidden')) {
        // adjust_stock raises 'forbidden' in two places: the has_org_role
        // (staff) floor, and (0365) an explicit location in a warehouse the
        // caller cannot write, below manager. A staff-or-above caller passed
        // the floor, so with a location sent it is the second: say why. The
        // location is the one sent, which a location-less add resolves above.
        if (locationId != null && isAtLeast(this.ctx.role, 'staff')) {
          throw new ServiceError('forbidden', ADJUST_LOCATION_WRITE_REFUSED);
        }
        throw new ServiceError('forbidden', 'Permission denied');
      }
      throw new ServiceError('internal_error', error.message);
    }
    // A keyed call answers {replay, applied_at, item}. A replay means an earlier
    // send applied this very request: nothing was written now, so none of the
    // work below (cache expiry, audit row, low-stock webhook) runs again.
    let data = written;
    if (keyed) {
      const once = readOnceAnswer(written);
      if (once.replay) return { replayed: true, appliedAt: once.appliedAt } as StockOperationReplay;
      data = once.item as typeof written;
    }
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'stock.adjust');
    // adjust_stock is atomic and RETURNS the authoritative updated row (see
    // 0004_phase2_helpers.sql — `returns public.inventory_items`). Derive the
    // new qty from that returned row, not the pre-RPC read, so concurrent
    // adjustments don't make the crossing detection / audit before-value
    // miss/double-fire. `prev` is reconstructed as new - delta (the RPC
    // computed new = prev + delta).
    const it = item as {
      quantity_on_hand?: number;
      reorder_point?: number;
      name?: string;
      sku?: string;
    };
    const ret = (data ?? {}) as { quantity_on_hand?: number; reorder_point?: number };
    const next = Number(ret.quantity_on_hand ?? it.quantity_on_hand ?? 0);
    const prev = next - Number(input.quantityChange);

    // Capture-gap fix (Movement/Activity P2 Task 1c): adjustStock used to
    // emit NO audit row at all, so the P1 before/after diff drawer had
    // nothing to render for manual stock adjustments. This event is
    // SUPPRESSED from the item Activity feed (Task 2, activity.ts forItem)
    // because the stock_movements row already represents it there — it
    // still surfaces on the global audit pages with full before/after.
    void audit(
      {
        event: mapMovementTypeToAuditEvent(input.movementType),
        entityType: 'inventory_item',
        entityId: input.itemId,
        warehouseId: wh,
        before: { quantity_on_hand: prev },
        after: { quantity_on_hand: next },
        reason: input.reason ?? undefined,
        extra: {
          quantity_change: input.quantityChange,
          movement_type: input.movementType,
          location_id: locationId,
          ...(keyed ? { operation_keyed: true } : {}),
          ...opts.auditExtra?.(),
        },
      },
      this.ctx,
    );

    // Low-stock alert — fire to webhooks/Slack/Teams only when this adjustment
    // crosses the item BELOW its reorder point (prev > rp, new <= rp), so it
    // alerts once on the crossing rather than on every subsequent pick.
    try {
      const rp = Number(ret.reorder_point ?? it.reorder_point ?? 0);
      if (rp > 0 && next <= rp && prev > rp) {
        void dispatchEvent(this.ctx.organizationId, 'stock.low', {
          id: input.itemId,
          name: it.name ?? null,
          sku: it.sku ?? null,
          quantity: next,
          reorderPoint: rp,
        });
      }
    } catch {
      /* best-effort: an alert must never fail a stock adjustment */
    }
    return data;
  }

  /**
   * A BY-HAND add or adjustment: the web Adjust stock dialog
   * (adjustStockAction) and the phone's item screen and scan tab
   * (POST /api/v1/items/<id>/adjust with a reasonCode). Two guards on top of
   * adjustStock (core manual-stock-reason.ts has the why):
   *
   *   1. THE REASON, checked here whatever the caller checked: a reason from
   *      the one list, offered for this direction, with details where it needs
   *      them, and a type of change that goes the same way as the quantity
   *      (an "in" type never removes, an "out" type never adds). Refused as a
   *      400 with the sentence the forms show. The stored text is "Label" or
   *      "Label: details".
   *   2. THE OPEN PURCHASE ORDER WARNING, for a quantity going UP only: when
   *      the item is on an open purchase order this member may open, the add
   *      is refused with a 409 carrying the orders (details.reason
   *      open_purchase_order) unless `acknowledgedPurchaseOrderIds` names
   *      every order the warning would name now: the person saw that list and
   *      chose to add by hand anyway (core everyOpenPurchaseOrderAcknowledged).
   *      An order not among them, or no ids at all, gets the warning again
   *      with the current list. A member who cannot see purchase orders gets
   *      no warning and no hint. A check that could not be made does not stop
   *      the add (it is a warning): the add is written and the audit row says
   *      the check failed.
   *
   * What happened is kept on the audit row's extra.manual_entry: the reason
   * code and the result of the check (and, after "Add by hand anyway", the
   * orders the warning named). No new column, no notification.
   *
   * Not for the other adjustStock callers: the rack write-off has its own
   * required reason, restore points are a system job, and the assistant's tool
   * already requires its own words. The assistant's tool does share guard 2
   * (checkOpenPurchaseOrdersBeforeAdd, lib/open-purchase-order-check.ts).
   */
  async adjustStockByHand(input: ManualAdjustStockInput, byHandOpts: { operationId?: string } = {}) {
    assertPermission(this.ctx, 'stock:adjust');
    // The type of change must go the same way as the quantity (input carries
    // movementType): a crafted "damage +5" or "add -3" is refused here.
    const check = checkManualStockReason(input);
    if (!check.ok) {
      throw new ServiceError('validation_error', check.message, {
        reason:
          check.field === 'movementType'
            ? STOCK_MOVEMENT_TYPE_WRONG_DIRECTION
            : STOCK_REASON_REQUIRED,
      });
    }
    const manualEntry: Record<string, unknown> = { reason_code: check.code };
    const adding = input.quantityChange > 0;
    if (!adding) manualEntry.open_po_check = 'not_checked_removal';

    return this.adjustStock(
      {
        itemId: input.itemId,
        quantityChange: input.quantityChange,
        movementType: input.movementType,
        reason: check.reason,
        notes: input.notes,
      },
      {
        // The check is shared with the assistant's adjustStock tool
        // (lib/open-purchase-order-check.ts).
        beforeWrite: adding
          ? () =>
              checkOpenPurchaseOrdersBeforeAdd(
                this.ctx,
                input.itemId,
                input.acknowledgedPurchaseOrderIds,
                manualEntry,
              )
          : undefined,
        auditExtra: () => ({ manual_entry: manualEntry }),
        ...(byHandOpts.operationId !== undefined ? { operationId: byHandOpts.operationId } : {}),
      },
    );
  }

  /**
   * Remove (write off) a quantity of one item from ONE specific location,
   * leaving its stock in every OTHER location untouched. THE tool a Warehouse A
   * manager needed when they consolidated a rack and reached for archive
   * instead: archive hides the whole item (all locations); this clears exactly
   * one holding.
   *
   * Built entirely on adjustStock — a NEGATIVE delta scoped to `locationId`
   * draws down exactly that holding via the adjust_stock RPC (which decrements
   * the matching item_stock_levels row and writes a stock_movements row with
   * from_location_id = that location), atomically. No new RPC, no direct write
   * to item_stock_levels / quantity_on_hand. movement_type is 'remove' (a
   * write-off is a removal, not a transfer — see RACK_WRITE_OFF_MOVEMENT_TYPE),
   * and the mandatory reason is stored verbatim so the history reads truthfully.
   *
   * The quantity defaults to the whole holding at the call site; here it is
   * CAPPED at the holding — adjust_stock guards the GLOBAL on-hand against going
   * negative but NOT the per-location quantity (its on-conflict just adds the
   * signed delta), so over-drawing one rack while the item has stock elsewhere
   * would push that location negative. We pre-read the level and refuse an
   * over-draw with a clear message rather than let it happen.
   *
   * ═══ IT RECONCILES THE BOOK CRATE SUMMARY TOO — AND IT MUST ═══
   *
   * This path used to be the one write that emptied a crate and never looked at
   * `book_crate_*`. Draining crate Blue 4 of every copy of a title left that
   * title reading "Blue 4" in the Books list, on printed labels, in the CSV and
   * in Export Builder, with no flag of any kind — a picker walks to an empty
   * crate. It is the same falsehood the placement paths were fixed for; it was
   * out of scope there only because a write-off shares none of their code.
   *
   * WHY RECONCILE RATHER THAN LEAVE IT ALONE: book-crate-placement.ts makes the
   * summary a DERIVED view of the holdings. A write-off changes the holdings, so
   * it changes what the summary should say. Leaving it is not "not touching the
   * operator's data" — it is publishing a location the stock has left.
   *
   * NOT GATED, for the same reason the bulk "Set rack" branch is not: the gate
   * (assertBookCratePlacementAllowed) asks "placing here will change the
   * recorded crate — confirm?", and there is no destination here to ask about.
   * The stock leaving is the operator's own explicit instruction, typed with a
   * mandatory reason. What is owed is not a prompt but an honest report, which
   * is what the return value carries.
   *
   * ONLY WHEN THE DRAW-DOWN EMPTIES THE HOLDING. A partial removal leaves the
   * same set of locations holding this item, so the correct summary is
   * unchanged by construction — reconciling then could only rewrite a label
   * from state that PREDATES this operation, which would be a surprise write
   * the operator did not cause, plus an audit row per partial pick. So the
   * common path pays nothing: no extra read, no write, no flag.
   */
  async removeStockFromLocation(input: RemoveStockFromLocationInput): Promise<{
    /** The authoritative row adjust_stock returned. Unchanged from before. */
    item: unknown;
    /**
     * What the crate reconciliation did, or null when none was attempted — a
     * non-book, a partial draw-down (see above), or a pre-read that failed.
     * Every bucket must be surfaced; see BookCrateSyncResult.
     */
    crateSync: BookCrateSyncResult | null;
    /**
     * The summary was rewritten AND its value actually changed. A rewrite to
     * the same crate is invisible to the operator, and claiming a label changed
     * when it did not is its own small lie — so this is checked, not assumed
     * from `syncedItemIds`.
     */
    crateSyncUpdated: boolean;
  }> {
    assertPermission(this.ctx, 'stock:adjust');
    const reason = input.reason.trim();
    if (!reason) {
      throw new ServiceError('validation_error', 'A reason is required to remove stock.');
    }
    const qty = Number(input.quantity);
    if (!(qty > 0)) {
      throw new ServiceError('validation_error', 'Enter a quantity greater than zero to remove.');
    }

    // Read the specific holding being drawn down. Fail-closed: a read error
    // blocks the write-off rather than risk pushing a location negative.
    const { data: level, error } = await this.ctx.supabase
      .from('item_stock_levels')
      .select('quantity')
      .eq('organization_id', this.ctx.organizationId)
      .eq('item_id', input.itemId)
      .eq('location_id', input.locationId)
      .maybeSingle();
    if (error) {
      throw new ServiceError(
        'internal_error',
        'Could not read the stock in that location. Please try again.',
      );
    }
    const onHandAtLocation = Number((level as { quantity?: number } | null)?.quantity ?? 0);
    if (onHandAtLocation <= 0) {
      throw new ServiceError('validation_error', 'That location holds no stock for this item.');
    }
    if (qty > onHandAtLocation) {
      throw new ServiceError(
        'validation_error',
        `Cannot remove ${formatStockQuantity(qty)} — only ${formatStockQuantity(
          onHandAtLocation,
        )} in this location.`,
      );
    }

    // The crate summary as it stands BEFORE the stock leaves. Read here, not
    // after, for the same two reasons the bulk "Set rack" branch reads it here:
    // it is the freshness proof `syncBookCratePlacement` requires, and a read
    // taken after the draw-down would compare the row against itself and prove
    // nothing. A NON-BOOK comes back as an empty map, which is the cheapest
    // possible "nothing to do".
    const drainsHolding = qty >= onHandAtLocation;
    const verified = drainsHolding
      ? await this.readBookCrateSummaries([input.itemId]).catch((e: unknown) => {
          // Same posture as the Set rack branch: no freshness proof means
          // nothing may be written. The stock still leaves; only the crate
          // summary is untouched.
          console.error('[remove-from-location] crate summary unreadable — label left as it was', {
            error: e instanceof Error ? e.message : String(e),
          });
          return null;
        })
      : null;

    // Delegate the mutation: adjustStock re-asserts stock:adjust + warehouse
    // write access, blocks archived items, and emits the movement + audit row.
    const item = await this.adjustStock({
      itemId: input.itemId,
      quantityChange: -qty,
      movementType: RACK_WRITE_OFF_MOVEMENT_TYPE,
      locationId: input.locationId,
      reason,
    });

    if (!verified || verified.size === 0) {
      return { item, crateSync: null, crateSyncUpdated: false };
    }

    // NO `audit.toLocationId`: a write-off has no destination, and stamping one
    // would put a lie in the trail. The reconciliation's own before→after rows
    // (and the 'remove' movement adjustStock just wrote) already say what
    // happened.
    const crateSync = await this.syncBookCratePlacement([input.itemId], { verified });

    // Did the label actually MOVE? Only worth asking when the summary was
    // rewritten at all — every other bucket left the row exactly as it was.
    // One tiny read, on a path that already runs several, and only for a book
    // whose holding was fully drained.
    let crateSyncUpdated = false;
    if (crateSync.syncedItemIds.includes(input.itemId)) {
      const after = await this.readBookCrateSummaries([input.itemId]).catch(() => null);
      const before = verified.get(input.itemId)!;
      const now = after?.get(input.itemId);
      crateSyncUpdated =
        !!now &&
        bookCrateFingerprint(before.crateColor, before.crateNumber) !==
          bookCrateFingerprint(now.crateColor, now.crateNumber);
    }
    return { item, crateSync, crateSyncUpdated };
  }

  /**
   * `opts.auditInto`: a caller that moves stock for a whole list (a placement
   * pass) collects the stock.transferred rows here and writes them with ONE
   * auditMany when the list is done, instead of one INSERT per move. The row is
   * exactly the one written without it; it is only added once the move
   * committed.
   */
  async transferStock(input: TransferStockInput, opts: { auditInto?: AuditPayload[] } = {}) {
    assertPermission(this.ctx, 'stock:transfer');
    // The RPC raises `same_location` for this, but nothing app-side stopped it
    // reaching the DB — so the round-trip existed only to produce an error.
    if (input.fromLocationId === input.toLocationId) {
      throw new ServiceError(
        'validation_error',
        'Source and destination are the same location.',
      );
    }
    // No app-side warehouse check before the RPC: below manager,
    // transfer_stock (0365) refuses a move unless BOTH ends sit in warehouses
    // the caller can write, and its 'forbidden' is mapped to a sentence below.
    // A pre-read of the two locations plus the access list put serial round
    // trips in front of every staff transfer, bulk put-away included, to
    // decide what the RPC decides anyway.
    const { data, error } = await this.ctx.supabase.rpc('transfer_stock', {
      p_item_id: input.itemId,
      p_from_location_id: input.fromLocationId,
      p_to_location_id: input.toLocationId,
      p_quantity: input.quantity,
      p_notes: input.notes ?? null,
    });
    if (error) {
      // 0395: transfer_stock refuses a caller without stock:transfer itself
      // (42501 forbidden, hint permission); before the 'forbidden' arm below,
      // which would call it a warehouse refusal.
      const guard = dbGuardRefusal(error, 'transfer');
      if (guard) throw guard;
      // EVERY RPC error used to become internal_error, so a permission or state
      // problem surfaced as an HTTP 500 "An internal error occurred" — which the
      // mobile client RETRIES, and which buries real 500s in the logs. Pattern
      // #28(b): enumerate the RPC's `raise exception` strings (0327) and map
      // each one, SPECIFIC BEFORE GENERAL.
      //
      // `insufficient_stock` deliberately stays internal_error. Three callers
      // (transferStockAction, placeStockAction, and /api/v1/items/[id]/transfer)
      // each rescue it by substring to print their OWN copy — "Can't transfer…",
      // "Can't place…", "Can't move more than is available in the source
      // location." Mapping it here would flatten three deliberate messages into
      // one; that belongs in a sweep that updates all three call sites together.
      const detail = error.message.toLowerCase();
      if (detail.includes('same_location')) {
        throw new ServiceError(
          'validation_error',
          'Source and destination are the same location.',
        );
      }
      // item_deleted first: a concurrent archive is the realistic case (the
      // callers pre-read only the SOURCE LOCATION, never the item).
      if (detail.includes('item_deleted')) {
        throw new ServiceError('not_found', 'That item has been archived or deleted.');
      }
      if (detail.includes('item_not_found')) {
        throw new ServiceError('not_found', 'Item not found.');
      }
      if (detail.includes('quantity_must_be_positive')) {
        throw new ServiceError('validation_error', 'Enter a quantity greater than zero.');
      }
      // 'forbidden' is raised in two places. (1) The org-role floor: the app
      // gate (stock:transfer) is LOOSER than the function's
      // has_org_role(org, 'staff'), so a VIEWER granted stock:transfer through
      // user_permission_overrides passes assertPermission and is then refused
      // by the DB — pattern #4. (2) Since 0365, below manager, an end of the
      // move in a warehouse the caller cannot write. A staff-or-above caller
      // passed (1), so it is (2): name the reason, not a bare refusal.
      if (detail.includes('forbidden')) {
        if (isAtLeast(this.ctx.role, 'staff')) {
          throw new ServiceError('forbidden', TRANSFER_WAREHOUSE_WRITE_REFUSED);
        }
        throw new ServiceError('forbidden', 'Permission denied');
      }
      throw new ServiceError('internal_error', error.message);
    }
    // A transfer keeps quantity_on_hand but moves the holding, and the list's
    // Staged/Unplaced/Placed columns and rack chips are derived from holdings.
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'stock.transfer');

    // Capture-gap fix (Task 1d): same rationale as adjustStock above — this
    // event is suppressed from the item feed (Task 2) since the movement
    // row already shows it there, but drives the global audit page's
    // before/after diff. No extra query for location NAMES here — ids are
    // acceptable per the plan; the service layer shouldn't pay for a lookup
    // the caller may not need.
    const auditRow: AuditPayload = {
      event: 'stock.transferred',
      entityType: 'inventory_item',
      entityId: input.itemId,
      before: { location_id: input.fromLocationId },
      after: { location_id: input.toLocationId },
      extra: {
        quantity: input.quantity,
        from_location_id: input.fromLocationId,
        to_location_id: input.toLocationId,
      },
    };
    if (opts.auditInto) opts.auditInto.push(auditRow);
    else void audit(auditRow, this.ctx);

    return data;
  }

  /**
   * After a put-away physically moves stock onto a rack/crate (transfer_stock),
   * stamp the item's placement LABEL so it matches the "Set rack" path. Set rack
   * writes bin_location + rack_* custom_fields via inventory_set_rack; the
   * Staging put-away only moved the holding and used to leave bin_location
   * stale/NULL (owner-reported gap 2026-07-14: a Chromebook put away to rack
   * 1-A kept bin_location NULL). Reuse the SAME RPC so both paths write the
   * identical label — composing "num-row" exactly like the bulkUpdate set_rack
   * branch above (crate or number-less rack → the location's display name).
   *
   * TWO WRITERS, one label. A destination that states a rack position goes
   * through inventory_set_rack, which writes the pair and the label together. A
   * crate that states none goes through inventory_set_bin_location (0335),
   * which writes the label alone — because inventory_set_rack DELETES the pair
   * when both rack arguments are null, and the pair may still be true. See the
   * block comment on that branch.
   *
   * Best-effort: the stock is already placed, so a label-stamp failure must NOT
   * fail the caller — it degrades to the pre-existing no-label state, which the
   * holdings-derived RACK column already covers. inventory_set_rack (mig
   * 0064/0068) only updates inventory_items, never item_stock_levels, so this
   * re-stamps the label without re-moving stock. Multi-rack items get the LAST
   * placement as their single label — the same single-label semantics Set rack
   * already has (the accurate per-rack view is the holdings RACK column).
   */
  async stampPlacementBin(itemIds: string[], dest: PlaceDest): Promise<void> {
    if (itemIds.length === 0) return;
    // ═══ A CRATE SITS ON A RACK — BOTH FACTS, OR NEITHER ═══
    //
    // This used to branch on `dest.kind === 'rack'` and pass rack_number NULL
    // for ANY crate. Because inventory_set_rack DELETES the rack keys when both
    // are null (0068), a book put away into crate 13 came out recorded in
    // "Blue 13" with NO rack — the half-empty row the owner reported, and the
    // reason the Books list showed a crate with an empty RACK column.
    //
    // A crate destination now carries its own POSITION (locations.rack_number /
    // rack_row on the crate row — the columns have been there since 0188), so
    // the pair is read off the destination WHATEVER its kind. One accessor for
    // both kinds is the point: reaching for the pair only when kind==='rack' is
    // exactly how the crate's rack came to be dropped.
    //
    // DECOMPOSE first. `dest` is copied straight off the locations row (or the
    // inline new-location input), so a legacy composite — ("22-B", null) —
    // would otherwise be stamped verbatim onto every item put away there and go
    // invisible to the "22-B" filter. That is the 2026-07-23 incident.
    const parsed = normalizeRackFields({ number: dest.rackNumber, row: dest.rackRow });
    const num = parsed.number || null;
    const row = num ? parsed.row?.toUpperCase() ?? null : null;
    const isRack = dest.kind === 'rack';

    // ═══ A CRATE WITH NO POSITION WRITES THE LABEL, AND ONLY THE LABEL ═══
    //
    // THE PAIR IS LEFT ALONE HERE — because THIS function cannot tell whether
    // clearing it would be true. All it knows is the DESTINATION, and a
    // position-less crate asserts NOTHING about a rack, so writing NULL over the
    // pair from here would ERASE data the operator never mentioned: a PARTIAL
    // put-away moves some copies into the crate while the rest stay on rack
    // 40-B, and clearing would publish "this book is on no rack" about a book
    // that demonstrably is. Production also holds the shape that must survive
    // untouched: blue "Blue Shelf", 5 books, rack NULL.
    //
    // THE FULL-MOVE CASE IS NOT LEFT STALE, it is answered one layer up.
    // `syncBookCratePlacement` runs after the stock has moved, reads the LIVE
    // holdings, and derives BOTH pairs from the single location they resolve to
    // — so a full move into a position-less crate really does clear the rack
    // pair, and a partial one really does keep it. Deciding it here, from the
    // destination alone, is what forced the choice between two unconditional
    // answers (main cleared always; 0335 preserved always) and made one of them
    // wrong every time. Do not "complete" this branch by clearing the pair.
    //
    // THE LABEL IS STILL WRITTEN, and briefly was not — this path used to
    // `return` here and write nothing at all, which is a worse bug than the one
    // it avoided. EVERY crate location in production today is position-less, so
    // that left every put-away into an existing crate with a `bin_location`
    // describing the item's PREVIOUS location: a book moved into "Gray #BIN"
    // still labelled '40-B'. bin_location is PICKER-FACING — the pick slip, the
    // warehouse packing slip, the cycle-count sheet, the inventory-snapshot
    // report, the orders catalog loader and the mobile lookup all read it — so
    // "crate placed, rack column empty" became "crate placed, label WRONG".
    // And for a NON-BOOK the label is the ONLY record of the crate anywhere:
    // inventory_set_book_storage (0334) is `item_type = 'book'` only, so a
    // Chromebook put away into "Blue Shelf" is otherwise recorded in that crate
    // NOWHERE.
    //
    // inventory_set_rack cannot say "set the label, keep the pair" — it DELETES
    // the pair when both rack arguments are null (0068), and passing each item's
    // existing pair back would need a per-item read, i.e. 200 RPCs for a
    // 200-book bulk. That objection is about PRESERVING THE PAIR; it never
    // applied to writing the LABEL, which needs no read at all. Migration 0335
    // exposes exactly that narrow writer: inventory_set_bin_location sets one
    // column and never mentions custom_fields, so the rack pair AND the crate
    // summary survive by construction rather than by careful argument passing.
    if (!isRack && !num) {
      // No name means no label. "This destination has nothing to say" is a
      // different intent from "clear the label", and the RPC honours a NULL by
      // erasing whatever the item already carries — so don't send one.
      const label = dest.name?.trim() || null;
      if (!label) return;
      const { data, error } = await this.ctx.supabase.rpc('inventory_set_bin_location', {
        p_item_ids: itemIds,
        p_bin_location: label,
      });
      // Best-effort, exactly like the rack branch below: the stock is already
      // placed. The row count is the cheap half of not failing open — RLS
      // filtering every row returns 0, not an error, and a silent 0 is
      // indistinguishable from a write that worked.
      if (error) {
        console.warn('[placement] crate label stamp failed (stock still placed):', error.message);
      } else if (data === 0) {
        console.warn('[placement] crate label stamp matched no rows (stock still placed)');
      } else {
        invalidateInventoryListAfterWrite(this.ctx.organizationId, 'item.stamp_placement_bin');
      }
      return;
    }

    // A positioned crate stamps like a rack does, and its bin_location is the
    // crate's own name, which now READS "Blue #13 on rack 38-B" — so the label
    // names the position rather than contradicting it.
    const bin = isRack && num ? formatRackLabel({ number: num, row }) : dest.name?.trim() || null;
    const { error } = await this.ctx.supabase.rpc('inventory_set_rack', {
      p_item_ids: itemIds,
      p_rack_number: num,
      p_rack_row: row,
      p_bin_location: bin,
      p_scope: 'auto',
    });
    if (error) {
      console.warn('[placement] bin_location stamp failed (stock still placed):', error.message);
      return;
    }
    invalidateInventoryListAfterWrite(this.ctx.organizationId, 'item.stamp_placement_bin');
  }

  // ─────────────────────────────────────────────────────────────────────────
  // BOOK CRATE PLACEMENT
  //
  // Physical truth is item_stock_levels -> locations. The item-level
  // book_crate_* keys are a SUMMARY. The ONE rule that decides when a
  // placement may re-synchronize that summary — and what counts as an
  // overwrite worth confirming — lives in
  // packages/core/src/inventory/book-crate-placement.ts. Read it before
  // changing anything below; these three methods only do the DB reads and
  // writes that rule requires.
  //
  // PERMISSIONS: none of this asserts items:update or locations:manage. The
  // summary sync is part of the physical placement, which is already gated on
  // 'stock:transfer' inside transferStock(). A warehouse employee who is
  // allowed to put stock away must stay able to place books.
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Read the crate SUMMARY currently recorded on each of these items, straight
   * from the DB. Non-books and unknown ids are simply absent from the map.
   *
   * This is the only trustworthy source for "what does the item say today".
   * A client may send its own idea of the current crate for display, but that
   * value is a stale snapshot — the row can have changed since the page
   * rendered, or the request can be forged outright. Callers re-read through
   * here immediately before writing, which also closes the concurrent-change
   * window to a single round-trip.
   */
  async readBookCrateSummaries(itemIds: string[]): Promise<Map<string, BookCrateSummary>> {
    const out = new Map<string, BookCrateSummary>();
    if (itemIds.length === 0) return out;
    // Batched: bulk Set rack passes up to 500 ids. Throws on a failed batch;
    // callers treat that as "no freshness proof" and write no crate label.
    const ctx = this.ctx;
    const data = await fetchAllRowsByIds<{
      id: string;
      name: string | null;
      item_type: string | null;
      custom_fields: Record<string, unknown> | null;
    }>(
      itemIds,
      (batch) => (from, to) =>
        ctx.supabase
          .from('inventory_items')
          .select('id, name, item_type, custom_fields')
          .eq('organization_id', ctx.organizationId)
          .in('id', batch)
          .is('deleted_at', null)
          .order('id')
          .range(from, to),
    );
    for (const row of data) {
      if (row.item_type !== 'book') continue;
      const storage = readBookStorage(row.custom_fields);
      out.set(row.id, {
        name: row.name ?? '',
        crateColor: storage.crateColor,
        crateNumber: storage.crateNumber,
        rackNumber: storage.rackNumber,
        rackRow: storage.rackRow,
      });
    }
    return out;
  }

  /**
   * THE CONFIRMATION GATE. Called BEFORE any stock moves.
   *
   * Order matters, and it is the whole fix:
   *
   *   1. COMPUTE the conflict set from the rows just read. Always. There is no
   *      argument that skips this step.
   *   2. DROP the conflicts the reconciliation provably will not perform (see
   *      `bookCratePlacementWillSync`) — a prompt for a change that cannot
   *      happen is a false alarm, and this org gets it on the common path.
   *   2b. ATTACH the RACK outcome to each surviving line. The same holdings
   *      read that answers "will it write" also answers "and what does it do to
   *      the rack pair", and this is the only place both are known. See the
   *      block at the call site: a full move into a position-less crate really
   *      does clear a rack a human typed, and saying nothing about it is how the
   *      owner lost 38-A while approving a crate change.
   *   2c. COMPUTE THE RACK ERASURES, from the same two inputs. A rack the
   *      derivation will WIPE is its own question with its own fingerprint — the
   *      crate fingerprint cannot carry it (every shipped client computes that
   *      one from the crate pair alone) and the crate comparison cannot raise it
   *      (the reported defect had `changed: false`, because the crate was
   *      identical and only the rack died). See book-rack-placement.ts.
   *   3. WAIVE only the conflicts the caller was actually SHOWN, matched by item
   *      id AND fingerprint — each question against its OWN fingerprint. The
   *      rack SENTENCE on a crate line stays pure disclosure, unfingerprinted,
   *      exactly as before (see `BookCrateChangeItem.rackLine`).
   *   4. REFUSE the rest with the fresh payload — one payload carrying both
   *      questions, so the operator answers once. NO STOCK MOVES on that path.
   *
   * `opts.acknowledged` used to be a bare boolean, and step 1 was skipped
   * whenever it was set — so "the user approved this change" and "do not
   * compare at all" were the same request. Combined with a client that derived
   * the flag from its render-time snapshot, the first and only request already
   * carried it: a book edited to Red 7 after the page rendered was silently
   * erased by a confirmation that named Blue 4. An acknowledgement now proves
   * the client was looking at the value that is in the row NOW.
   *
   * First assignment (the book has no crate recorded) and a placement into the
   * same crate both pass silently: nothing is being destroyed.
   *
   * `opts.moves` is what makes step 2 possible — the source holding and
   * quantity per item, so the gate can tell whether this placement leaves the
   * destination as the book's only placement. FAIL-CLOSED: an item with no
   * entry (or a holdings read that errors) is treated as "the sync will write",
   * i.e. it still asks.
   *
   * ═══ THE RACK QUESTION NEVER REFUSES A CALLER THAT CANNOT ANSWER IT ═══
   *
   * `opts.acknowledgedRacks` is the caller's answer AND, by its mere presence,
   * the caller's declaration that it understands the question — an EMPTY array
   * is a capability declaration, `undefined` is "cannot answer". Nothing else
   * could serve: the client cannot predict a rack erasure locally (only a reader
   * of the live holdings can), so a capable client's first request carries an
   * empty list and answers the refusal on the retry.
   *
   * For a caller that cannot answer, the placement is NOT refused. A refusal no
   * client can answer is not a safety feature, it is an outage — this feature's
   * first review found exactly that shape and put-away was impossible until it
   * was caught, and the mobile OTA in the field today has no rack channel at
   * all. Instead the rack pair is withheld from the write: the gate returns
   * `rackClearAcknowledged: false`, the reconciliation keeps the recorded pair,
   * and the result reports `rackPreservedItemIds` so the operator is told the
   * label may now be stale. Fail safe, not fail closed.
   *
   * RETURNS ITS VERDICT PER BOOK, and the caller MUST pass it on to
   * `syncBookCratePlacement` as `verified`. That is not a convenience: it is
   * the other half of the freshness guarantee. The summaries say "these are the
   * crates the gate cleared", and the reconciliation compares its own fresh
   * read against them, so a crate someone edited while the stock was moving is
   * left alone instead of being overwritten by an acknowledgement that was
   * about a different crate. `rackClearAcknowledged` rides along for the one
   * write the reconciliation may not perform unasked.
   */
  async assertBookCratePlacementAllowed(
    itemIds: string[],
    dest: PlaceDest,
    opts: {
      acknowledged?: ReadonlyArray<BookCrateAcknowledgedChange>;
      /**
       * The answer to the RACK question — and, by its PRESENCE alone, the
       * caller's declaration that it can be asked one. An EMPTY array declares
       * capability with nothing yet acknowledged; `undefined` means "cannot
       * answer" and is the correct reading for both an old client and a forged
       * request. See the header: a caller that cannot answer is never refused,
       * it simply does not get the erasure.
       */
      acknowledgedRacks?: ReadonlyArray<BookRackAcknowledgedChange>;
      moves?: ReadonlyMap<string, { fromLocationId: string; quantity: number }>;
      /**
       * The resolved destination `locations.id`. Required for step 2.
       *
       * NULL when the destination is about to be CREATED and has not been minted
       * yet — the "+ New rack / crate" branch consults this gate BEFORE it mints,
       * so that backing out of the confirmation leaves no orphaned empty location
       * behind. A row that does not exist can hold no stock, so the prediction is
       * exact rather than degraded. `undefined` still means "not supplied", which
       * fails closed to asking.
       */
      toLocationId?: string | null;
    } = {},
  ): Promise<Map<string, BookPlacementVerdict>> {
    const summaries = await this.readBookCrateSummaries(itemIds);
    // The verdict every book gets unless something below grants more. FALSE is
    // the safe default for the rack erasure and the only default that can be:
    // an authorisation nobody granted must never be inferred from silence.
    const verdicts = new Map<string, BookPlacementVerdict>();
    for (const [itemId, s] of summaries) {
      verdicts.set(itemId, { ...s, rackClearAcknowledged: false, crateClearAcknowledged: false });
    }
    if (summaries.size === 0) return verdicts;

    // 1. THE CONFLICT SET, from the row just read — never from the caller.
    const conflicts: BookCrateChangeItem[] = [];
    for (const [itemId, current] of summaries) {
      const conflict = describeBookCrateConflict({
        itemId,
        itemName: current.name,
        currentColor: current.crateColor,
        currentNumber: current.crateNumber,
        // LABELS ONLY, on both sides — see BookCratePlacementInput. The
        // destination's pair is its own for a rack and the crate's POSITION for
        // a crate, so the refusal reads "recorded in Blue 4 on rack 40-B …
        // will change that to Blue 13 on rack 38-B" rather than naming a crate
        // that exists on five different racks. `changed` is still decided by
        // the crate pair alone.
        currentPosition: { rackNumber: current.rackNumber, rackRow: current.rackRow },
        nextColor: dest.crateColor ?? null,
        nextNumber: dest.crateNumber ?? null,
        nextPosition: { rackNumber: dest.rackNumber, rackRow: dest.rackRow },
      });
      if (conflict) conflicts.push(conflict);
    }

    // ═══ THE RACK ERASURE IS A SEPARATE QUESTION, ASKED FOR SEPARATE BOOKS ═══
    //
    // The reported defect reached this line with `conflicts.length === 0`. A book
    // recorded in crate "Blue Shelf" placed into the position-less crate
    // ('blue','Shelf') is going into THE SAME CRATE — the comparison is right to
    // be silent — and rack 38-A was erased anyway. So the rack half is computed
    // over every book the gate read, not over the crate conflicts, and the early
    // return below covers both or it re-creates the exact bug.
    //
    // CANDIDATES ARE NARROWED FIRST, and that narrowing is what keeps the cost
    // at zero on the ordinary path: only a PLACED destination that states NO
    // rack position can erase anything (`describeBookRackClear` re-checks both,
    // it is not trusted from here), and only a book that RECORDS a rack has
    // anything to lose. A put-away onto a rack — the commonest operation in this
    // warehouse — produces no candidates and therefore no extra query.
    const destPosition = { rackNumber: dest.rackNumber, rackRow: dest.rackRow };
    const destIsPlaced = !isSystemLocation({ type: null, kind: dest.kind });
    const rackCandidateIds =
      destIsPlaced && !hasRackPosition(destPosition)
        ? [...summaries]
            .filter(([, s]) => hasRackPosition({ rackNumber: s.rackNumber, rackRow: s.rackRow }))
            .map(([id]) => id)
        : [];

    if (conflicts.length === 0 && rackCandidateIds.length === 0) return verdicts;

    // 2. Drop the ones whose summary the reconciliation will deliberately
    //    leave alone. Only reached when something genuinely conflicts, so the
    //    common placement still costs exactly one query.
    const willSync = await this.readBookCrateSyncPrediction(
      [...new Set([...conflicts.map((c) => c.itemId), ...rackCandidateIds])],
      opts,
    );
    const kept = conflicts.filter((c) => willSync.get(c.itemId) !== false);

    // ═══ 2b. THE RACK OUTCOME — SAID HERE BECAUSE ONLY HERE IS IT KNOWN ═══
    //
    // The rack pair is the other projection of the fact the reconciliation
    // establishes: which SINGLE location the book's live stock resolves to. So
    // the sentence is derived from the same two inputs `syncBookCratePlacementInner`
    // derives the pair from — the destination's own rack position, and whether
    // this move leaves the destination as the only placement — and it is
    // attached HERE because step 2 is the only point in the system that has
    // both. A client re-deriving it from a render-time snapshot is the mistake
    // that caused the original data-loss bug.
    //
    // THE DESTINATION MUST BE A PLACED LOCATION. A move into a staging/unplaced
    // bucket leaves the book with no placed holding at all, and the sync then
    // reports `unplacedItemIds` and writes NEITHER pair — so "the rack will be
    // cleared" would be a promise about a write that never happens.
    // `bookCratePlacementWillSync` answers "no rival placement survives", which
    // is true of that move and is not the same question.
    //
    // Anything short of an explicit `true` from the prediction — a missing move,
    // a failed holdings read, a genuine split — yields `'unknown'` and says
    // nothing (see `rackOutcomeBasis`). Fail-closed for asking, silent for
    // asserting.
    const real: BookCrateChangeItem[] = kept.map((c) => {
      const current = summaries.get(c.itemId);
      const rackLine = current
        ? describeRackChange(
            { rackNumber: current.rackNumber, rackRow: current.rackRow },
            destPosition,
            destIsPlaced ? rackOutcomeBasis(willSync.get(c.itemId)) : 'unknown',
          )
        : null;
      return rackLine ? { ...c, rackLine } : c;
    });

    // ═══ 2c. THE RACK ERASURES, WITH THEIR OWN FINGERPRINTS ═══
    //
    // Same two inputs as 2b and the same helper underneath (`describeRackChange`
    // via `describeBookRackClear`), so the QUESTION and the DISCLOSURE are
    // provably the same sentence and a client can dedupe them by string. The
    // difference is that this one is answerable: it carries a fingerprint of the
    // rack pair being destroyed.
    //
    // `destIsPlaced` is already true for every candidate, so the basis here is
    // the prediction alone — and an unknown prediction yields no sentence, hence
    // no question, hence no authorisation, hence a preserved rack. That chain is
    // the fail-safe: silence never becomes permission.
    const rackConflicts: BookRackChangeItem[] = [];
    for (const itemId of rackCandidateIds) {
      const current = summaries.get(itemId)!;
      const clear = describeBookRackClear({
        itemId,
        itemName: current.name,
        current: { rackNumber: current.rackNumber, rackRow: current.rackRow },
        next: destPosition,
        basis: rackOutcomeBasis(willSync.get(itemId)),
      });
      if (clear) rackConflicts.push(clear);
    }

    // 3. Waive ONLY what was shown, item by item — each question against its
    //    OWN fingerprint.
    const ackIndex = bookCrateAcknowledgementIndex(opts.acknowledged);
    const unacknowledged = real.filter((c) => !isBookCrateChangeAcknowledged(ackIndex, c));

    // ═══ GRANT THE CRATE CLEAR — FOR EXACTLY THE BOOKS SHOWN ONE ═══
    //
    // A `real` conflict whose destination names NO crate is a CLEAR: the sync
    // will derive (null, null) from that rack row and, absent this grant, will
    // now KEEP the recorded pair instead (see `cratePreservedItemIds`). The
    // grant is the operator's answer to "Crate color Red will be cleared. Crate
    // number 4 will be cleared. [Continue placement]" — the acknowledgement
    // fingerprint-matched against the crate pair the row holds NOW, exactly as
    // the waiver above. A conflict that is a CHANGE (Green 2 → Blue 4) grants
    // nothing: no clear was shown, and the write that follows is a replacement.
    //
    // Deliberately keyed off the DESTINATION's crate pair rather than the
    // conflict's `nextLabel` string: the label is presentation (it can carry the
    // rack position and a field breakdown), the pair is the fact the sync writes.
    const destClearsCrate = !isCrateDestination({
      crateColor: dest.crateColor ?? null,
      crateNumber: dest.crateNumber ?? null,
    });
    if (destClearsCrate) {
      for (const c of real) {
        if (!isBookCrateChangeAcknowledged(ackIndex, c)) continue;
        const verdict = verdicts.get(c.itemId);
        if (verdict) verdict.crateClearAcknowledged = true;
      }
    }

    // CAPABILITY IS INFERRED FROM THE REQUEST. A caller that sent the list —
    // even an empty one — understands the rack question; one that sent nothing
    // cannot be asked it and must never be refused for it (see the header).
    const canAnswerRack = opts.acknowledgedRacks !== undefined;
    const rackAckIndex = bookRackAcknowledgementIndex(opts.acknowledgedRacks);
    const unacknowledgedRacks = canAnswerRack
      ? rackConflicts.filter((c) => !isBookRackChangeAcknowledged(rackAckIndex, c))
      : [];
    // GRANT the erasure for exactly the books whose erasure was shown and
    // agreed. Everything else keeps the safe default, so an unasked, unanswered
    // or unanswerable rack survives the placement.
    if (canAnswerRack) {
      for (const c of rackConflicts) {
        if (!isBookRackChangeAcknowledged(rackAckIndex, c)) continue;
        const verdict = verdicts.get(c.itemId);
        if (verdict) verdict.rackClearAcknowledged = true;
      }
    }

    if (unacknowledged.length === 0 && unacknowledgedRacks.length === 0) return verdicts;

    // 4. Refuse — carrying EVERY real conflict, not just the unacknowledged
    //    ones, and BOTH questions in ONE payload. The client rebuilds its
    //    acknowledgement from this payload, so a partial payload would drop the
    //    lines it already answered and refuse the retry forever; and two
    //    payloads would be two stacked modals for one decision.
    //
    // `reason` STAYS THE CRATE CONSTANT whenever there is a crate line, because
    // that string is what every shipped client matches on. `rackItems` rides
    // alongside and is ignored by anything that has not heard of it. Only a
    // rack-ONLY refusal carries the rack reason — and `canAnswerRack` is what
    // makes that reachable exclusively for a caller that can answer it.
    const detail: BookPlacementChangeDetail = {
      reason:
        real.length > 0
          ? BOOK_CRATE_CHANGE_REQUIRES_CONFIRMATION
          : BOOK_RACK_CLEAR_REQUIRES_CONFIRMATION,
      items: real,
      ...(canAnswerRack && rackConflicts.length > 0 ? { rackItems: rackConflicts } : {}),
    };
    // THE MESSAGE CARRIES THE RACK SENTENCE TOO, for the single-item case. Not
    // every surface renders the structured lines — the web confirmation shows
    // this string as its lead paragraph, and a caller with no payload handling
    // at all shows only this — so a consequence that lives exclusively in
    // `details` is a consequence some operators never see. The bulk message
    // stays counts-only: N books have N current racks, and the per-item lines
    // are where those belong.
    const singleRack = real.length === 1 && real[0]!.rackLine ? ` ${real[0]!.rackLine}` : '';
    throw new ServiceError(
      'conflict',
      real.length === 1
        ? `${real[0]!.itemName} is recorded in ${real[0]!.currentLabel ?? 'no crate'}. Placing it here will change that to ${real[0]!.nextLabel ?? 'no crate'}.${singleRack}`
        : real.length > 1
          ? `${real.length} books are recorded in a different crate. Placing them here will change that.`
          : // RACK-ONLY. The crate is unchanged (that is the whole defect: the
            // reported case had an identical crate), so a message about crates
            // would name a change that is not happening.
            rackConflicts.length === 1
            ? `${rackConflicts[0]!.itemName} is recorded on rack ${rackConflicts[0]!.currentLabel}. Placing it here will clear that.`
            : `${rackConflicts.length} books are recorded on a rack. Placing them here will clear it.`,
      detail as unknown as Record<string, unknown>,
    );
  }

  /**
   * Per item: will `syncBookCratePlacement` actually rewrite the summary after
   * this placement, or will it skip because the book stays split?
   *
   * Reads the same holdings the reconciliation will read, with the SAME
   * discipline: no `.in('locations.kind', …)` filter (recurring pattern #23 —
   * that drops NULL-kind rows, and a NULL-kind Site holding is precisely the
   * "this book is also somewhere else" evidence the split rule needs), and
   * staging/unplaced classified out in JS.
   *
   * FAIL-CLOSED everywhere: no `toLocationId`, no per-item move, or a failed
   * read all answer "assume it writes", which keeps the confirmation. The one
   * thing that must never happen is waiving a prompt for a write that then
   * happens.
   *
   * RACE, accepted and bounded: a concurrent pick could drain the rival holding
   * between this read and the sync, so a waived placement could end up writing.
   * The window is one request, and what it writes is the location the stock
   * demonstrably now sits in — the summary follows physical truth, which is the
   * module's whole rule. The opposite trade (asking on every split placement
   * forever, for an org where the split is the normal case) trains operators to
   * click through the prompt that matters.
   */
  private async readBookCrateSyncPrediction(
    itemIds: string[],
    opts: {
      moves?: ReadonlyMap<string, { fromLocationId: string; quantity: number }>;
      toLocationId?: string | null;
    },
  ): Promise<Map<string, boolean>> {
    const out = new Map<string, boolean>();
    const { moves, toLocationId } = opts;
    // `undefined` = the caller supplied no destination, which fails closed to
    // "assume it writes". `null` = the destination is about to be CREATED and
    // does not exist yet (the gate now runs BEFORE the mint, so backing out
    // leaves no orphan) — a row that does not exist holds nothing, so every
    // surviving holding really is a rival placement and the prediction below is
    // exact. Compared against `undefined` explicitly: `!toLocationId` would
    // collapse the two opposite answers into one.
    if (toLocationId === undefined || !moves || moves.size === 0) return out;
    const known = itemIds.filter((id) => moves.has(id));
    if (known.length === 0) return out;

    // THE SAME INPUT the reconciliation decides from (readPlacedHoldingsForCrateRule),
    // so the prompt and the write can never disagree about whether a book is
    // split. A failed read returns an empty prediction, which the caller reads
    // as "assume it writes" (fail closed).
    let placed: Awaited<ReturnType<InventoryService['readPlacedHoldingsForCrateRule']>>;
    try {
      placed = await this.readPlacedHoldingsForCrateRule(known);
    } catch {
      return out;
    }

    for (const itemId of known) {
      // A holding in another warehouse whose location could not be read: the
      // split rule cannot be decided, so no prediction (fail closed).
      if (placed.unresolvedItemIds.has(itemId)) continue;
      const move = moves.get(itemId)!;
      const holdings = [...(placed.byItem.get(itemId)?.entries() ?? [])];
      // A hidden holding's quantity is unknown (the caller only learns that it
      // is positive). It can never be this move's SOURCE (a source the caller
      // can move from is one they can see), but if it ever were, the drain
      // arithmetic below could not be done: no prediction, fail closed.
      if (holdings.some(([locationId, h]) => h.quantity === null && locationId === move.fromLocationId)) {
        continue;
      }
      out.set(
        itemId,
        bookCratePlacementWillSync({
          // A hidden holding survives this move whatever its size: any
          // positive quantity says "still placed elsewhere afterwards".
          placedHoldings: holdings.map(([locationId, h]) => ({
            locationId,
            quantity: h.quantity ?? Number.POSITIVE_INFINITY,
          })),
          destinationLocationId: toLocationId,
          fromLocationId: move.fromLocationId,
          quantity: move.quantity,
        }),
      );
    }
    return out;
  }

  /**
   * THE ONE INPUT to the book crate split rule, shared by the prediction
   * (readBookCrateSyncPrediction) and the reconciliation
   * (syncBookCratePlacementInner): per item, every PLACED holding (Staging and
   * Unplaced never count) keyed by location, with the location's own crate and
   * rack columns.
   *
   * ═══ COMPLETE ACROSS WAREHOUSES (0371) ═══
   *
   * A staff member reads holdings only in their own warehouses. The split rule
   * decides from ALL of a book's placed holdings: a book split across a Main
   * crate and an Annex crate must stay "split" (summary left alone, reported),
   * and draining the Main crate while copies remain in the Annex crate must
   * re-sync the summary to the Annex crate. Built from the visible holdings
   * alone, the first case was rewritten to the Main crate and the second
   * reported as unplaced. So the visible rows are joined by the placed
   * location ids item_holdings_elsewhere reports, with those locations' columns
   * read through the caller's own client (locations are readable org-wide).
   * Their quantity is unknown to the caller and carried as null.
   *
   * THROWS when either the holdings or the stock-in-other-warehouses read
   * fails; each caller already fails closed on a throw. An item whose hidden
   * location row could not be read is listed in `unresolvedItemIds`: its split
   * cannot be decided, and each caller treats it as it treats a failed read.
   */
  private async readPlacedHoldingsForCrateRule(itemIds: string[]): Promise<{
    byItem: Map<string, Map<string, { location: CrateRuleLocation; quantity: number | null }>>;
    unresolvedItemIds: Set<string>;
  }> {
    const byItem = new Map<
      string,
      Map<string, { location: CrateRuleLocation; quantity: number | null }>
    >();
    const unresolvedItemIds = new Set<string>();
    if (itemIds.length === 0) return { byItem, unresolvedItemIds };

    // No `.in('locations.kind', …)` filter (pattern #23: it drops NULL-kind
    // Site rows, which are exactly "this book is also somewhere else"); the
    // system buckets are classified out in JS. Batched and paged
    // (holdingsForItemIds). The hidden read runs alongside it.
    const elsewhereRead = this.hiddenHoldingsFor(itemIds);
    const rows = await this.holdingsForItemIds<{
      item_id: string;
      location_id: string;
      quantity: number;
      locations: CrateRuleLocation | null;
    }>(
      itemIds,
      'item_id, location_id, quantity, locations!inner(id, kind, type, crate_color, crate_number, rack_number, rack_row)',
    );
    const elsewhere = await elsewhereRead;
    if (!elsewhere.ok) {
      throw new ServiceError(
        'internal_error',
        'Could not read stock in other warehouses for the crate summary.',
      );
    }

    for (const row of rows) {
      const loc = row.locations;
      if (!loc) continue;
      if (isSystemLocation({ type: loc.type, kind: loc.kind })) continue;
      const perItem = byItem.get(row.item_id) ?? new Map();
      const prior = perItem.get(row.location_id);
      perItem.set(row.location_id, {
        location: loc,
        quantity: (prior?.quantity ?? 0) + Number(row.quantity),
      });
      byItem.set(row.item_id, perItem);
    }

    // The placed locations the caller cannot see, per item, that the visible
    // read did not already cover (the two sets are disjoint by construction;
    // the check only keeps a visible quantity from being overwritten by null).
    const hiddenIdsByItem = new Map<string, string[]>();
    const hiddenLocationIds = new Set<string>();
    for (const itemId of itemIds) {
      const ids = (elsewhere.byItem.get(itemId)?.placedLocationIds ?? []).filter(
        (locationId) => !byItem.get(itemId)?.has(locationId),
      );
      if (ids.length === 0) continue;
      hiddenIdsByItem.set(itemId, ids);
      for (const locationId of ids) hiddenLocationIds.add(locationId);
    }
    if (hiddenLocationIds.size === 0) return { byItem, unresolvedItemIds };

    // Throws on a read error (fetchAllRowsByIds), which fails the caller
    // closed. Soft-deleted locations are NOT filtered: a holding at one is
    // still a holding, exactly as the visible embed above treats it.
    const locationRows = await fetchAllRowsByIds<CrateRuleLocation>(
      [...hiddenLocationIds],
      (batch) => (from, to) =>
        this.ctx.supabase
          .from('locations')
          .select('id, kind, type, crate_color, crate_number, rack_number, rack_row')
          .eq('organization_id', this.ctx.organizationId)
          // in-list-bound: one fetchAllRowsByIds batch
          .in('id', batch)
          .order('id')
          .range(from, to) as unknown as PromiseLike<{
          data: CrateRuleLocation[] | null;
          error: { message: string } | null;
        }>,
    );
    const locationById = new Map(locationRows.map((l) => [l.id, l]));
    for (const [itemId, ids] of hiddenIdsByItem) {
      const perItem = byItem.get(itemId) ?? new Map();
      for (const locationId of ids) {
        const location = locationById.get(locationId);
        if (!location) {
          unresolvedItemIds.add(itemId);
          continue;
        }
        perItem.set(locationId, { location, quantity: null });
      }
      byItem.set(itemId, perItem);
    }
    return { byItem, unresolvedItemIds };
  }

  /**
   * RECONCILIATION, run AFTER the stock physically moved.
   *
   * Applies the summary rule (book-crate-placement.ts): one bounded read of
   * every positive holding for these items, then per item —
   *   • all PLACED holdings in exactly one rack/crate → synchronize the
   *     summary to that location's columns (a rack clears the crate),
   *   • holdings SPLIT across locations → leave the summary alone, because
   *     stamping the newest crate would assert something false about the rest.
   *
   * ═══ THE SUMMARY IS BOTH PAIRS, FROM ONE LOCATION ═══
   *
   * "The summary" means all four keys: book_crate_color / book_crate_number AND
   * book_rack_number / book_rack_row. They are not independent facts, they are
   * two projections of the one fact this method establishes — WHICH SINGLE
   * LOCATION the book's live stock resolves to — so they are derived from the
   * same row, in the same branch, and written by one statement (migration 0336).
   *
   * That closes a bug that existed in both directions. main CLEARED the rack
   * pair on every put-away into a position-less crate: right for a FULL move,
   * wrong for a PARTIAL one, which erases a rack the remaining copies really
   * are on. Migration 0335 then PRESERVED it unconditionally: right for the
   * partial move, wrong for the full one — the pair names a rack the stock has
   * entirely left, and the pick slip, the warehouse packing slip and the mobile
   * scan sheet all reprint it. Deriving gives the right half of each: a full
   * move into a position-less crate CLEARS the pair, a positioned crate sets it
   * to the crate's position, a plain rack sets it to that rack, and a split
   * writes neither pair and says so.
   *
   * ═══ …EXCEPT THAT THE CLEAR NOW NEEDS PERMISSION ═══
   *
   * Of those four outcomes, three replace a value with another TRUE value the
   * operator could read off the destination they picked. The CLEAR is different:
   * it destroys a rack a human typed and leaves nothing that remembers it. So it
   * is performed only for a book whose erasure the gate says was shown and
   * agreed (`BookPlacementVerdict.rackClearAcknowledged`). Absent that, the
   * recorded pair is kept VERBATIM and the item is reported in
   * `rackPreservedItemIds` — a stale rack label is recoverable and a wiped one
   * is not.
   *
   * ═══ …AND SO DOES THE CRATE CLEAR (MAUS I, 2026-08-17) ═══
   *
   * The same rule now governs the crate half, for a stronger reason: most
   * crates in this warehouse are LABEL-ONLY (no locations row), so the item
   * summary is the only place they exist. A put-away onto a plain rack derives
   * "no crate" from a row that never said anything about crates, and writing
   * that null pair over a label-only crate erased Maus I's yellow 6 and The Joy
   * Luck Club's red 4 in prod. The clear is performed only for a book whose
   * clear the gate says was shown and agreed
   * (`BookPlacementVerdict.crateClearAcknowledged`); otherwise the recorded
   * pair is kept VERBATIM and reported in `cratePreservedItemIds`. A different
   * crate is not an erasure and is written as before.
   *
   * ═══ THE SECOND READ IS THE FRESHNESS PROOF, NOT A FORMALITY ═══
   *
   * `opts.verified` is what `assertBookCratePlacementAllowed` returned at T0,
   * before the stock moved. This method re-reads the same rows at T2 and writes
   * ONLY where the two agree. It used to re-read and then use the fresh row for
   * nothing but the item-type filter and the audit `before`, stamping the
   * destination over whatever it found — so a crate edited during the placement
   * (a colleague on the mobile item screen, another put-away in flight) was
   * destroyed with no confirmation at all. That is the exact silent overwrite
   * the gate in front of it exists to refuse, arriving through the back door.
   *
   * A row that changed is reported as STALE and left alone. Not written and not
   * failed: the acknowledgement the operator gave named a different crate, and
   * the honest response to "this is no longer the thing you agreed to" is to
   * stop, keep both facts (the stock moved; the label still says what a human
   * last put there) and say so.
   *
   * `verified` is a REQUIRED argument on purpose. An optional freshness proof
   * that defaults to "trust me" is the same shape as the blanket
   * acknowledgement boolean this module already had to delete once.
   *
   * Returns three buckets, and the caller must surface all three: the placement
   * itself is still true (the stock really moved, and rolling a real movement
   * back by hand is never the answer), but FAILED means the printed label may
   * now be stale, SKIPPED means it was intentionally left describing a
   * different location, and STALE means someone else's edit won. Skipping is
   * not an error, yet a silent skip is indistinguishable from a silent
   * success — and split holdings are the COMMON case for an org whose books
   * also sit directly on a Site (405 units on Warehouse A alone, per migration 0292),
   * so "worked, changed nothing, said nothing" would be the normal outcome.
   * This deliberately does NOT follow stampPlacementBin's console.warn-and-
   * forget.
   *
   * NEVER THROWS. Every caller runs it AFTER transferStock has committed, so
   * an escaping exception would surface as "placement failed" for a placement
   * that demonstrably succeeded — and the operator would retry and move the
   * stock twice. Any unexpected failure degrades to `failedItemIds`.
   *
   * `opts.audit` carries the placement facts the trail needs (which location,
   * how much). The event NAME is the existing `inventory.item.updated` that
   * every other custom_fields write already uses — the bulk "Set rack" branch
   * emits the same one with a `bulk_op` discriminator. No parallel event.
   */
  async syncBookCratePlacement(
    itemIds: string[],
    opts: {
      /**
       * The verdict `assertBookCratePlacementAllowed` returned BEFORE the stock
       * moved — the crates the operator was actually shown and cleared, plus
       * whether a rack ERASURE was among the things they agreed to. Required;
       * see the header.
       *
       * `rackClearAcknowledged` is OPTIONAL on the read side so a caller that
       * builds its own freshness proof by hand — `removeStockFromLocation` reads
       * the summaries directly, there being no destination to gate on — stays
       * valid without claiming an authorisation nobody gave. Absent reads as
       * FALSE, which keeps the recorded rack; that is the safe direction, and the
       * only one that can be a default.
       *
       * `crateClearAcknowledged` is its twin for the crate pair, optional for the
       * same reason and defaulting the same way: absent, a recorded crate is
       * KEPT rather than cleared (see `cratePreservedItemIds`).
       */
      verified: ReadonlyMap<
        string,
        BookCrateSummary & { rackClearAcknowledged?: boolean; crateClearAcknowledged?: boolean }
      >;
      audit?: {
        toLocationId: string;
        /** Units placed per item; omitted keys simply record no quantity. */
        quantityByItemId?: Map<string, number>;
      };
      /**
       * ═══ THE RACK PAIR THE CALLER ALREADY WROTE, IN THIS SAME OPERATION ═══
       *
       * Set ONLY by bulk "Set rack", which is the one caller that does not
       * discover the destination — the operator TYPED it, and
       * `inventory_set_rack` has already stamped that pair (and the matching
       * `bin_location`) onto every selected row before the stock is touched.
       * When present, the rack half of the summary is this pair instead of the
       * derived one; the crate half still derives from the holdings.
       *
       * WHY THE DERIVATION MUST NOT WIN HERE. The derivation answers "where
       * does this book's live stock resolve to", which is the right question
       * for a put-away, where the destination and the holdings are the same
       * fact seen twice. Bulk Set rack is different: it also PHYSICALLY MOVES
       * the stock, per holding, best-effort — and when that move fails
       * (`placeItemsOntoRackByName` logs and continues) the holdings still name
       * the crate the book never left. Deriving from them then wrote
       * `p_rack_number: null` straight over the pair the operator had just
       * typed: the book dropped out of the very "28-A" filter they set, the
       * toast said "Updated 1", and `bin_location` went on reading "28-A" — a
       * row saying "labelled 28-A, on no rack", which is the exact
       * self-contradiction migration 0336 exists to make unreachable.
       *
       * Two writes of one key, and the second one silently reverting the
       * first, is not a reconciliation; it is the operation undoing itself. So
       * the pair stays what the human said, BOTH writers agree byte-for-byte,
       * and the thing that actually went wrong — the stock never reached the
       * rack — is reported as `placeFailed` and said out loud, instead of being
       * expressed as a mutation nobody can see.
       *
       * Normalised here as well as by the caller (see the top of Inner): the
       * two writers must produce the SAME item-side spelling of one rack, and
       * a guarantee that lives only in the caller is not a guarantee.
       */
      rackWrittenByCaller?: { number: string | null; row: string | null };
    },
  ): Promise<BookCrateSyncResult> {
    try {
      return await this.syncBookCratePlacementInner(itemIds, opts);
    } catch (e) {
      // The stock is already placed. Report, never rethrow — see the contract
      // above. `readBookCrateSummaries` throws on a query error, and an
      // unhandled throw here would be indistinguishable from a failed
      // placement to the caller.
      console.error('[placement] book crate summary sync threw (stock still placed)', {
        error: e instanceof Error ? e.message : String(e),
        items: itemIds.length,
      });
      return {
        syncedItemIds: [],
        failedItemIds: [...itemIds],
        skippedItemIds: [],
        staleItemIds: [],
        unplacedItemIds: [],
        rackPreservedItemIds: [],
        cratePreservedItemIds: [],
      };
    }
  }

  private async syncBookCratePlacementInner(
    itemIds: string[],
    opts: {
      verified: ReadonlyMap<
        string,
        BookCrateSummary & { rackClearAcknowledged?: boolean; crateClearAcknowledged?: boolean }
      >;
      audit?: {
        toLocationId: string;
        quantityByItemId?: Map<string, number>;
      };
      rackWrittenByCaller?: { number: string | null; row: string | null };
    },
  ): Promise<BookCrateSyncResult> {
    if (itemIds.length === 0)
      return {
        syncedItemIds: [],
        failedItemIds: [],
        skippedItemIds: [],
        staleItemIds: [],
        unplacedItemIds: [],
        rackPreservedItemIds: [],
        cratePreservedItemIds: [],
      };
    // The operator's own typed rack, decomposed and upper-cased with the SAME
    // helper every other writer of these keys uses — so the pair this statement
    // writes is byte-identical to the one `inventory_set_rack` already wrote,
    // and the books rack filter never sees two spellings of one rack. A caller
    // that passes an EMPTY number is saying nothing, and falls back to the
    // derivation rather than clearing the pair by accident.
    const typedRack = (() => {
      const t = opts.rackWrittenByCaller;
      if (!t) return null;
      const n = normalizeRackFields({ number: t.number, row: t.row });
      const number = n.number || null;
      if (!number) return null;
      return { number, row: n.row?.toUpperCase() ?? null };
    })();

    // THE FRESH READ. Everything below compares against it; nothing trusts the
    // caller's snapshot.
    const summaries = await this.readBookCrateSummaries(itemIds);
    const bookIds = [...summaries.keys()];

    // A book the gate cleared that is NO LONGER a readable book — soft-deleted,
    // or its item_type flipped away from 'book' — between the two reads. This
    // used to fall straight through the `bookIds.length === 0` early return and
    // report a fully synchronized placement with neither a failure nor a skip:
    // a silent no-op dressed as success.
    const staleItemIds = itemIds.filter((id) => opts.verified.has(id) && !summaries.has(id));
    if (bookIds.length === 0)
      return {
        syncedItemIds: [],
        failedItemIds: [],
        skippedItemIds: [],
        staleItemIds,
        unplacedItemIds: [],
        rackPreservedItemIds: [],
        cratePreservedItemIds: [],
      };

    // ONE bounded read of every positive holding for these books. No kind
    // filter in the query: `.in('locations.kind', [...])` silently drops
    // NULL-kind rows (recurring pattern #23 — the bug migration 0292 fixed for
    // the placed draw-down), and a NULL-kind SITE holding is exactly the kind
    // of "this book is also somewhere else" evidence the split rule needs.
    //
    // Batched and PAGED (holdingsForItemIds): up to 500 books, several
    // holdings each, used to run into the 1000-row cap, and dropping one of a
    // split book's holdings makes it look unsplit. A failed read writes
    // nothing and reports every book as failed.
    //
    // COMPLETE ACROSS WAREHOUSES (0371): the shared input builder joins the
    // placed locations item_holdings_elsewhere reports, so a staff member's
    // sync decides "split / single / unplaced" from every warehouse's holdings,
    // exactly as a manager's does. Staging/Unplaced never count toward the
    // split decision (stock WAITING to be put away is not a place the book
    // "is in"); the builder drops them. A failed read writes nothing and
    // reports every book as failed; a book whose hidden location could not be
    // read is reported as failed too.
    let placedAll: Awaited<ReturnType<InventoryService['readPlacedHoldingsForCrateRule']>> | null;
    try {
      placedAll = await this.readPlacedHoldingsForCrateRule(bookIds);
    } catch {
      placedAll = null;
    }
    if (placedAll === null)
      return {
        syncedItemIds: [],
        failedItemIds: bookIds,
        skippedItemIds: [],
        staleItemIds,
        unplacedItemIds: [],
        rackPreservedItemIds: [],
        cratePreservedItemIds: [],
      };

    // The location's OWN rack position rides on each entry: a rack row carries
    // its number/row, a CRATE row carries the position it sits on (the columns
    // have been on `locations` since 0188, for both kinds); a Site carries
    // neither. One read, both halves of the summary — see the derivation below
    // for why they cannot come from two places.
    const placedByItem = new Map<string, Map<string, CrateRuleLocation>>();
    for (const [itemId, perItem] of placedAll.byItem) {
      placedByItem.set(
        itemId,
        new Map([...perItem].map(([locationId, h]) => [locationId, h.location])),
      );
    }
    const unresolvedItemIds = bookIds.filter((id) => placedAll!.unresolvedItemIds.has(id));

    // Group by the SUMMARY the sync would write, so N books landing in one
    // place cost ONE RPC call instead of N.
    const batches = new Map<
      string,
      {
        color: string | null;
        number: string | null;
        rackNumber: string | null;
        rackRow: string | null;
        ids: string[];
      }
    >();
    const skippedItemIds: string[] = [];
    const unplacedItemIds: string[] = [];
    const rackPreservedItemIds: string[] = [];
    const cratePreservedItemIds: string[] = [];
    for (const itemId of bookIds) {
      // Its split could not be decided (see readPlacedHoldingsForCrateRule):
      // written nothing, reported failed below.
      if (placedAll.unresolvedItemIds.has(itemId)) continue;
      const placed = placedByItem.get(itemId);
      // ═══ NO PLACED HOLDING — LEFT ALONE, BUT NEVER SILENTLY ═══
      // Everything this book still has is in a staging/unplaced bucket, or it
      // has no positive holding at all. There is nothing authoritative to
      // synchronize to, so the summary is not written (see the bucket's doc on
      // BookCrateSyncResult for why "clear it" is the wrong repair).
      //
      // This used to be a BARE `continue` — neither a skip nor a failure. A
      // move that emptied crate Blue 4 came back `{ ok: true }` with no flag at
      // all, the item went on reading "Blue 4", and the operator was shown a
      // plain success toast. The reviewer reproduced exactly that by
      // transferring all 40 units of The Outsiders into Staging: zero
      // inventory_set_book_storage calls, zero flags, and a picker walking to
      // an empty crate. Reporting costs one array push and is the difference
      // between a warning and a lie — for every entry point, including the
      // acknowledged put-away paths that share this loop.
      if (!placed || placed.size === 0) {
        unplacedItemIds.push(itemId);
        continue;
      }
      // SPLIT: holdings authoritative, summary untouched — and REPORTED, so
      // the caller can say so instead of showing a plain success toast for a
      // sync that deliberately changed nothing.
      if (placed.size > 1) {
        skippedItemIds.push(itemId);
        continue;
      }
      const [loc] = [...placed.values()];
      // Normalised, not raw: this value is copied onto the ITEM summary, where
      // it is compared against the destination's crate on the next placement.
      // Copying a legacy "Blue" through verbatim would seed the item with a
      // spelling the write path no longer produces.
      let color = normalizeCrateColorForWrite(loc!.crate_color);
      let number = loc!.crate_number?.trim() || null;

      // ═══ THE RACK PAIR IS DERIVED FROM THE SAME HOLDING — DEFECT: TWO
      //     UNCONDITIONAL ANSWERS TO A CONDITIONAL QUESTION ═══
      //
      // The rack pair is not an independent fact about the item; it is the
      // OTHER PROJECTION of the fact this loop has already established — the
      // single location the book's live stock resolves to. So it is read off
      // `loc`, the same row the crate pair comes from, inside the same
      // single-placement branch, after the same split and unplaced tests.
      // There is deliberately no second notion of "placed" here: adding one is
      // how the two summaries came to disagree in the first place.
      //
      // TWO PREVIOUS RULES, each right about one case and wrong about the other:
      //
      //   main CLEARED the pair on every put-away into a position-less crate
      //   (inventory_set_rack deletes it when both rack arguments are null,
      //   0068). Correct for a FULL move — no stock is left on any rack —
      //   and WRONG for a PARTIAL one, which erases a true fact: the rest of
      //   the copies really are still on rack 40-B.
      //
      //   Migration 0335 then PRESERVED it unconditionally. Correct for the
      //   partial move and WRONG for the full one: the pair goes on naming a
      //   rack the stock has entirely left, and NINE surfaces reprint it —
      //   including the pick slip and the warehouse packing slip a picker
      //   physically carries, and the mobile scan sheet, which printed
      //   "Bin/shelf: Blue Shelf" directly above "Rack: 38-A".
      //
      // Deriving answers all four cases with one rule, and the answers are the
      // right halves of both previous ones:
      //   • all stock in a POSITION-LESS crate -> no stock on any rack -> the
      //     pair CLEARS (main's behaviour, for the case where it was right);
      //   • all stock in a POSITIONED crate    -> the pair becomes the crate's
      //     own position (a crate SITS ON a rack: one place, two keys);
      //   • all stock on a plain RACK          -> the pair is that rack;
      //   • all stock on a NULL-kind SITE      -> in no crate and on no rack,
      //     so both pairs clear. That holding is REAL (405 units on Warehouse A per
      //     migration 0292) and is never filtered out of the read above —
      //     recurring pattern #23, which has bitten this exact area.
      //   • SPLIT or UNPLACED                  -> handled above; neither pair
      //     is written and the caller is told which.
      //
      // DECOMPOSE, like every other writer of these keys. `locations.rack_number`
      // can hold a legacy COMPOSITE ("22-B" with a null row — the 2026-07-23
      // incident), and stamping that verbatim onto the item makes it invisible
      // to its own rack filter. The row is upper-cased for the same reason
      // `stampPlacementBin` upper-cases it: both writers must produce the SAME
      // item-side value for the same location, or the books rack filter sees two
      // spellings of one rack.
      const position = normalizeRackFields({ number: loc!.rack_number, row: loc!.rack_row });
      const derivedRackNumber = position.number || null;
      const derivedRackRow = derivedRackNumber ? position.row?.toUpperCase() ?? null : null;

      // ═══ A DIRECT HUMAN INSTRUCTION OUTRANKS THE DERIVATION ═══
      // The derivation is right about a put-away, where the destination and the
      // holdings are one fact seen twice. It is WRONG about bulk "Set rack",
      // where the operator typed the pair and the physical move is separately
      // fallible: a swallowed transfer failure left the holdings naming the
      // crate the book never left, and deriving from them reverted the pair the
      // operator had just set — silently, under an "Updated 1" toast, on a row
      // whose `bin_location` still read "28-A". See `rackWrittenByCaller`.
      //
      // The crate half is NOT overridden by the typed rack. Nobody typed a crate
      // here; that half is derived — and then, like the rack half, its CLEAR is
      // withheld unless the operator was shown it (see the crate guard below;
      // bulk Set rack cannot ask, so for a crated book it preserves).
      let rackNumber = typedRack ? typedRack.number : derivedRackNumber;
      let rackRow = typedRack ? typedRack.row : derivedRackRow;

      // ═══ THE FRESHNESS CHECK — DEFECT 5 ═══
      // The gate compared the row at T0 and the operator answered about THAT
      // crate. If the row says something else now, the answer we hold is not an
      // answer to this question. Only refuse when the fresh value would
      // actually be OVERWRITTEN: a concurrent edit that happens to agree with
      // the destination is not a conflict, and reporting it as stale would cry
      // wolf on a write that changes nothing.
      //
      // STILL CRATE-ONLY, now that the rack pair is written here too, and that
      // is deliberate rather than an oversight. The staleness test asks "is the
      // thing the operator was SHOWN still true", and the operator is shown a
      // crate: `describeBookCrateConflict` decides `changed` on the crate pair
      // alone and the rack is a separate, non-blocking sentence
      // (`describeRackChange`). Fingerprinting the rack pair as well would newly
      // REFUSE a placement because someone edited a key nobody was asked about.
      // The pair still cannot be written behind a stale crate: it rides in the
      // same statement, so a stale row skips both halves together.
      const fresh = summaries.get(itemId)!;
      const cleared = opts.verified.get(itemId);
      const rowMoved =
        !cleared ||
        bookCrateFingerprint(cleared.crateColor, cleared.crateNumber) !==
          bookCrateFingerprint(fresh.crateColor, fresh.crateNumber);
      if (
        rowMoved &&
        describeBookCrateConflict({
          itemId,
          itemName: fresh.name,
          currentColor: fresh.crateColor,
          currentNumber: fresh.crateNumber,
          nextColor: color,
          nextNumber: number,
        }) !== null
      ) {
        staleItemIds.push(itemId);
        continue;
      }

      // ═══ AN ERASURE NOBODY WAS SHOWN IS NOT PERFORMED ═══
      //
      // THE DEFECT: a book recorded in crate "Blue Shelf" ON RACK 38-A, placed
      // into the position-less crate ('blue','Shelf'). The crate is IDENTICAL,
      // so the crate gate is right to stay silent — and the statement below then
      // wrote `p_rack_number: null` and 38-A was gone. Nobody was asked, nothing
      // remembers what it said, the on-hand count still reads healthy, and the
      // next picker has nowhere to stand.
      //
      // Three of this derivation's four outcomes replace a value with another
      // TRUE value the operator could read off the destination they picked
      // (a rack, a positioned crate, the crate half). The CLEAR is the only one
      // that destroys a fact, so it is the only one that needs permission —
      // granted per book by the gate, which is the only place that both reads
      // the live holdings and can put the sentence in front of a human.
      //
      // WITHHELD, NOT FAILED. The stock really moved and the crate label really
      // should follow it, so the write still happens; only the rack half keeps
      // what the row already said, VERBATIM (not re-normalised — "preserved"
      // must mean the bytes that are there, or a preserve becomes its own quiet
      // edit). The item is then reported in `rackPreservedItemIds` so the
      // operator hears that the label may now be stale, which is what makes
      // "recoverable" true rather than aspirational.
      //
      // Reached by an old client with no rack channel, by a forged request that
      // omitted it, and by a placement whose rack outcome the gate could not
      // predict in time to ask. All three are answered the same way, because in
      // all three the operator was shown nothing.
      const recordedRack = formatRackPosition({
        rackNumber: fresh.rackNumber,
        rackRow: fresh.rackRow,
      });
      const erasesRecordedRack = rackNumber === null && recordedRack !== '';
      const mayErase = opts.verified.get(itemId)?.rackClearAcknowledged === true;
      if (erasesRecordedRack && !mayErase) {
        rackNumber = fresh.rackNumber ?? null;
        rackRow = fresh.rackRow ?? null;
        rackPreservedItemIds.push(itemId);
      }

      // ═══ AND NEITHER IS A CRATE ERASURE — MAUS I, 2026-08-17 17:50:52 ═══
      //
      // THE DEFECT: Maus I recorded {yellow 6, rack 38-B}. Ten units put away
      // from Staging onto the plain rack "38-B" — its ONLY holding afterwards.
      // `loc` was that rack row, which has no crate columns, so `color`/`number`
      // derived (null, null) and the statement below wrote them: the prod audit
      // row reads before {yellow,6,38,B} → after {NULL,NULL,38,B}. The owner
      // re-typed it 36 seconds later. Then The Joy Luck Club, red 4, the same
      // way. The rack guard just above could not help: the rack half derived
      // 38/B correctly. The crate half simply had no such guard — the comment
      // that used to sit on `rackNumber` said "the crate half stays derived on
      // every path", and that sentence was the bug.
      //
      // WHY "DERIVED FROM THE HOLDING" IS NOT ENOUGH HERE. For a crate that has
      // a locations row, the holding IS the crate and the derivation is exact.
      // But most crates in this warehouse have NO row — 113 of ACE's 124 books
      // carry a crate label and the org has exactly one crate row — so the item
      // summary is the only place the crate exists. A rack holding says "the
      // stock is on 38-B"; it does not say "and in no crate". Reading "no crate"
      // off it and writing that over the label destroys the only record.
      //
      // THE RULE, the rack rule's exact twin: the CLEAR of a recorded crate is
      // performed only for a book whose clear the gate says was SHOWN and agreed
      // (`crateClearAcknowledged` — the operator chose a rack-only destination
      // and pressed Continue on "crate Red 4 will be cleared"). Absent that, the
      // recorded pair is kept VERBATIM and reported in `cratePreservedItemIds`.
      // A DIFFERENT crate is not an erasure and is written as before: that is a
      // true value the gate already asked about. A book that records no crate
      // has nothing to preserve and is written as before.
      //
      // Reached by bulk Set rack and the write-off drain (neither can ask), by
      // an old client, by a forged body, and by the race where the gate predicted
      // a split and the stock resolved to one plain rack anyway. All answered
      // the same way, because in all of them nobody was shown a clear.
      const erasesRecordedCrate =
        color === null && number === null && (fresh.crateColor !== null || fresh.crateNumber !== null);
      const mayEraseCrate = opts.verified.get(itemId)?.crateClearAcknowledged === true;
      if (erasesRecordedCrate && !mayEraseCrate) {
        color = fresh.crateColor;
        number = fresh.crateNumber;
        cratePreservedItemIds.push(itemId);
      }

      // JSON, not a space-joined string. `crate_number` is FREE TEXT and
      // production already stores values containing a space ("Blue Shelf"), so
      // ('Blue', 'Shelf 2') and ('Blue Shelf', '2') collide on a joined key —
      // and the first pair to claim it would be stamped onto the other's books.
      // That is precisely the silent wrong-label this module exists to prevent.
      //
      // ALL FOUR VALUES ARE IN THE KEY. They are written by one statement, so
      // two books may only share a batch when their WHOLE summary agrees — two
      // books in crate Gray BIN on different racks are two different summaries,
      // and keying on the crate alone would stamp the first book's rack onto the
      // second. The rack pair is decomposed, so neither half can contain the
      // JSON delimiters either.
      const key = JSON.stringify([color, number, rackNumber, rackRow]);
      const batch = batches.get(key) ?? { color, number, rackNumber, rackRow, ids: [] };
      batch.ids.push(itemId);
      batches.set(key, batch);
    }

    const failedItemIds: string[] = [...unresolvedItemIds];
    const syncedItemIds: string[] = [];
    // One audit row per written book, collected and written in batches after
    // the loop (auditMany) instead of one request per book: bulk Set rack
    // syncs up to 500 books here. The finally writes the rows of every batch
    // that landed even if a later batch throws.
    const auditRows: AuditPayload[] = [];
    try {
      for (const batch of batches.values()) {
        // ONE STATEMENT FOR ONE FACT (migration 0336). Both pairs are projections
        // of the single location above, so they are written together: two calls
        // admit a half-updated row — crate written, rack write lost to RLS or a
        // dropped connection — that says "recorded in Blue 13, on no rack". That
        // self-contradicting row is the exact shape this whole line of work has
        // been fixing, so it is made unreachable rather than merely unlikely.
        //
        // This REPLACES the call to inventory_set_book_storage (0334), which can
        // only write the crate half. 0334 is left in the database, untouched and
        // still correct; it simply has no caller now. 0335 is NOT superseded —
        // `bin_location` is a separate fact, written by `stampPlacementBin` on a
        // put-away, and this statement cannot reach it.
        const { data: updated, error: rpcError } = await this.ctx.supabase.rpc(
          'inventory_set_book_placement',
          {
            p_item_ids: batch.ids,
            p_crate_color: batch.color,
            p_crate_number: batch.number,
            p_rack_number: batch.rackNumber,
            p_rack_row: batch.rackRow,
          },
        );
        // Any error-free call may have rewritten rows, including a short count
        // the report below treats as failed: book_crate_* / rack keys live in
        // custom_fields, which the list rows carry, and the write bumps updated_at.
        if (!rpcError) {
          invalidateInventoryListAfterWrite(this.ctx.organizationId, 'item.sync_book_crate');
        }
        // FAIL-CLOSED ON THE REPORT, not on the stock (recurring pattern #2: a
        // write whose affected-row count is never checked fails open). The RPC
        // returns its real row count, so 0 rows means the summary did NOT change
        // — RLS filtered them, or they were archived underneath us — and the
        // caller must be told rather than shown a green toast.
        if (rpcError || typeof updated !== 'number' || updated < batch.ids.length) {
          if (rpcError) {
            console.error('[placement] book crate summary sync failed (stock still placed)', {
              error: rpcError.message,
              items: batch.ids.length,
            });
          }
          failedItemIds.push(...batch.ids);
          continue;
        }
        syncedItemIds.push(...batch.ids);
        // Trail: one row per item, before→after, on the SAME event the other
        // custom_fields writers use. `summaries` was read before the RPC, so
        // `before` is genuinely the previous crate rather than an echo.
        for (const id of batch.ids) {
          const previous = summaries.get(id);
          auditRows.push({
            event: 'inventory.item.updated',
            entityType: 'inventory_item',
            entityId: id,
            // ALL FOUR KEYS, because all four were written. An audit row that
            // shows the crate moving and stays silent about a rack pair the same
            // statement CLEARED is how a reviewer reconstructs the wrong history
            // — and clearing the pair is precisely the outcome that needs to be
            // findable later. `previous` was read before the RPC, so `before` is
            // genuinely the old summary rather than an echo of the new one.
            before: {
              book_crate_color: previous?.crateColor ?? null,
              book_crate_number: previous?.crateNumber ?? null,
              book_rack_number: previous?.rackNumber ?? null,
              book_rack_row: previous?.rackRow ?? null,
            },
            after: {
              book_crate_color: batch.color,
              book_crate_number: batch.number,
              book_rack_number: batch.rackNumber,
              book_rack_row: batch.rackRow,
            },
            extra: {
              placement: 'book_crate',
              changed_keys: [
                'book_crate_color',
                'book_crate_number',
                'book_rack_number',
                'book_rack_row',
              ],
              ...(opts.audit
                ? {
                    to_location_id: opts.audit.toLocationId,
                    quantity: opts.audit.quantityByItemId?.get(id) ?? null,
                  }
                : {}),
            },
          });
        }
      }
    } finally {
      await auditMany(auditRows, this.ctx);
    }
    // The preserve is reported only for books whose write actually LANDED, so
    // `rackPreservedItemIds ⊆ syncedItemIds` holds. A batch the RPC refused
    // wrote neither half, and "we kept your rack" alongside "the label could not
    // be written" is two answers to one question — the failure is the louder and
    // more actionable of the two, and it already wins every precedence chain.
    const synced = new Set(syncedItemIds);
    return {
      syncedItemIds,
      failedItemIds,
      skippedItemIds,
      staleItemIds,
      unplacedItemIds,
      rackPreservedItemIds: rackPreservedItemIds.filter((id) => synced.has(id)),
      cratePreservedItemIds: cratePreservedItemIds.filter((id) => synced.has(id)),
    };
  }

  /**
   * Bulk "Set rack" placement: moves each item's stock onto the rack named
   * `name` in that item's own warehouse. Used so bulk Set rack physically
   * places stock instead of only writing a label. Per-holding best-effort —
   * one failed transfer (e.g. a permission floor) is logged and skipped so
   * the rest still place.
   *
   * Two cases, both driven off ONE holdings query:
   *  - NOT already a rack/crate/area/shelf/bin placement (staging, unplaced,
   *    OR a plain SITE holding — `locations.kind` NULL, per
   *    `isRackShelfLocation`/groups.ts) — the item's NOT-YET-PLACED stock.
   *    Always moved (this was the original fix — Set rack used to only
   *    write the label). Owner report 2026-08-03: three Warehouse A items with
   *    2/2/3 units sitting directly on the Warehouse A SITE (a NULL-kind location,
   *    not the dedicated 'unplaced' bucket) stayed put after "Set rack
   *    28-A" — the query used to filter `.in('locations.kind', ['staging',
   *    'unplaced', 'rack', 'crate'])`, which silently drops NULL-kind rows
   *    (`kind IN (...)` is never true for a NULL column — the same class of
   *    bug fixed for the placed draw-down query by migration 0292). Fixed by
   *    dropping the DB-side kind filter (fetch every holding, `.gt('quantity',
   *    0)` only) and bucketing in JS with the shared classifier instead, so a
   *    NULL/site holding is never silently excluded again.
   *  - rack/crate/area/shelf/bin (Unit B) — stock ALREADY placed on a fine-
   *    grained placement (`isRackShelfLocation`). Moved ONLY when the item
   *    has exactly one such holding (its whole in-stock quantity sits on a
   *    single placement, so retargeting it is unambiguous). An item with >1
   *    such holding (a split placement) is left completely alone here — the
   *    bulk op carries no fromLocationId, so guessing which placement (or
   *    how much) to move would be wrong. The label write in the caller
   *    still applies; the client warns the user to use Transfer for those.
   *    NEVER move a split item's stock.
   *
   * Returns the number of holdings actually moved (0 if nothing needed
   * placing, or every move failed/no-opped) so the caller can report it —
   * AND `failedItemIds`, the items whose stock demonstrably did NOT reach the
   * rack.
   *
   * THE FAILURE LIST IS NOT OPTIONAL BOOKKEEPING. Every transfer here is
   * per-holding best-effort: a permission floor, a stock guard or a DB hiccup
   * is logged to the server console and skipped so the other 499 items still
   * place. That is the right behaviour for the batch and a silent one for the
   * operator — `placed` alone cannot distinguish "nothing needed placing" from
   * "every move was refused", so a whole batch could fail to move a single unit
   * and still report `{ ok: 500, placed: 0 }` under a green toast. The caller
   * surfaces this as `placeFailed`.
   *
   * NOT counted as a failure, because neither is a thing that went wrong:
   *  - a holding ALREADY on the destination rack (`toLoc === location_id`) —
   *    the stock is where the operator asked for it;
   *  - an item with a SPLIT fine-grained placement, which this method refuses
   *    to move by design and the toolbar already warns about BEFORE the run
   *    (bulk-actions' "use Transfer for those" dialog copy);
   *  - an item with no positive holding at all — there is nothing to place.
   */
  private async placeItemsOntoRackByName(
    itemIds: string[],
    num: string | null,
    row: string | null,
    name: string,
    // What the movement note says started the move. Bulk Set rack is the
    // default; Edit item passes its own, so a one-item edit is not recorded as
    // a bulk action (N41).
    source: 'bulk Set rack' | 'Edit item' = 'bulk Set rack',
  ): Promise<{ placed: number; failedItemIds: string[]; elsewhereItemIds: string[] }> {
    if (itemIds.length === 0 || !num) return { placed: 0, failedItemIds: [], elsewhereItemIds: [] };

    // ═══ STOCK IN WAREHOUSES THE CALLER CANNOT SEE (0371) ═══
    // A staff member reads holdings only in their own warehouses, so the
    // holdings read below sees part of each item. Two decisions need the rest:
    //   • THE SPLIT RULE. An item with one rack holding here and one in another
    //     warehouse IS split, and a split item is never moved (label only).
    //     Seen from the visible rows alone it looked single, so its stock was
    //     moved and its rack label rewritten while copies sat on the other
    //     warehouse's rack. A hidden placed location counts toward the split
    //     only when it is a fine-grained placement, exactly as a visible one
    //     does (isRackShelfLocation below): the RPC classifies them with the
    //     same kind/type lists (`rackLocationCount`). A Site in another
    //     warehouse is NOT a rack: counting it made a single rack holding
    //     here look split, so it was relabelled and never moved, while for a
    //     manager (and for staff before 0371) the same holding moved. The
    //     list's rackHoldingsCount counts the same way, so the dialog's split
    //     warning agrees.
    //   • WHAT DID NOT MOVE. Hidden stock (any bucket) is in a warehouse this
    //     caller cannot move from; the server would refuse it (0365). It is
    //     never attempted, and the item is reported in `elsewhereItemIds` so
    //     the operator hears that part of its stock stayed where it is.
    // Asked in parallel with the reads below. A failed read claims nothing,
    // like a failed holdings read: every item is reported failed to place.
    const elsewhereRead = this.hiddenHoldingsFor(itemIds);

    // CHUNKED (see chunkedItemRead): an item missing from this map resolves no
    // destination warehouse and is reported as failed to place, so a truncated
    // read would manufacture failures for stock that was fine.
    const rows = await this.chunkedItemRead<{ id: string; warehouse_id: string | null }>(
      itemIds,
      (batch) => (from, to) =>
        this.ctx.supabase
          .from('inventory_items')
          .select('id, warehouse_id')
          .eq('organization_id', this.ctx.organizationId)
          // in-list-bound: one fetchAllRowsByIds batch, handed in by chunkedItemRead
          .in('id', batch)
          .order('id')
          .range(from, to),
    );
    const whByItem = new Map(rows.map((i) => [i.id, i.warehouse_id]));

    // ONE query covers both cases above — the `locations` embed carries
    // `kind`/`type` (to bucket "not yet placed" vs "already on a fine-grained
    // placement" via isRackShelfLocation) and `warehouse_id` (so an already-
    // placed holding resolves its destination against the warehouse it's
    // PHYSICALLY in, not necessarily the item's declared warehouse_id).
    // Deliberately NO `.in('locations.kind', …)` filter here — see the
    // method doc: that pattern silently drops NULL-kind (site) rows.
    //
    // CHUNKED + PAGED (see holdingsForItemIds), and its error is no longer
    // DISCARDED. Both mattered: `const { data: holdings }` made a failed read
    // indistinguishable from "no holdings", and an un-ranged `.in()` over up to
    // 500 items with 2-3 holdings each ran straight into the PostgREST 1000-row
    // cap. Either way the label RPC above had already written
    // `book_rack_number`, so the items that fell off the end were reported as
    // `placed N / 0 failed` while their stock never moved — the tool minting
    // the `label_mismatch` the Exception Center exists to flag. Worse, dropping
    // ONE of a split item's two rack holdings makes `hs.length !== 1` below
    // stop protecting it, so the method would physically move a holding it
    // promises never to move.
    //
    // On a read failure NOTHING can be claimed, so nothing is: every requested
    // item is reported as failed to place and the caller surfaces
    // `placeFailed`. Never continue as if there were no holdings.
    let allHoldings: Array<{
      item_id: string;
      location_id: string;
      quantity: number;
      locations: { kind: string | null; type: string | null; warehouse_id: string | null } | null;
    }>;
    try {
      allHoldings = (await this.holdingsForItemIds<unknown>(
        itemIds,
        'item_id, location_id, quantity, locations!inner(kind, type, warehouse_id)',
      )) as unknown as typeof allHoldings;
    } catch (e) {
      console.error('[set_rack place] holdings read failed — no item can be claimed as placed', {
        error: e instanceof ServiceError ? (e.internalDetail ?? e.message) : String(e),
      });
      return { placed: 0, failedItemIds: [...itemIds], elsewhereItemIds: [] };
    }
    const elsewhere = await elsewhereRead;
    if (!elsewhere.ok) {
      console.error(
        '[set_rack place] stock in other warehouses unreadable — no item can be claimed as placed',
      );
      return { placed: 0, failedItemIds: [...itemIds], elsewhereItemIds: [] };
    }
    const elsewhereItemIds = itemIds.filter(
      (id) => holdingsElsewhereTotal(elsewhere.byItem.get(id)) > 0,
    );

    const isAlreadyPlaced = (h: (typeof allHoldings)[number]) =>
      h.locations != null && isRackShelfLocation(h.locations);

    const levels = allHoldings.filter((h) => !isAlreadyPlaced(h));

    // Group already-placed holdings by item so a split placement (>1
    // distinct holding with qty>0) can be told apart from a single one.
    const rackHoldingsByItem = new Map<string, typeof allHoldings>();
    for (const h of allHoldings) {
      if (!isAlreadyPlaced(h)) continue;
      const arr = rackHoldingsByItem.get(h.item_id) ?? [];
      arr.push(h);
      rackHoldingsByItem.set(h.item_id, arr);
    }
    const singleRackMoves: Array<{
      item_id: string;
      location_id: string;
      quantity: number;
      warehouseId: string | null;
    }> = [];
    for (const [itemId, hs] of rackHoldingsByItem) {
      // Split placement — NEVER move, label-only. Hidden fine-grained
      // placements count; a hidden Site does not (see the note at the top).
      const hiddenPlaced = elsewhere.byItem.get(itemId)?.rackLocationCount ?? 0;
      if (hs.length + hiddenPlaced !== 1) continue;
      const h = hs[0]!;
      singleRackMoves.push({
        item_id: itemId,
        location_id: h.location_id,
        quantity: Number(h.quantity),
        warehouseId: h.locations?.warehouse_id ?? whByItem.get(itemId) ?? null,
      });
    }

    if (levels.length === 0 && singleRackMoves.length === 0)
      return { placed: 0, failedItemIds: [], elsewhereItemIds };

    // Resolve (find or create) the destination rack ONCE per warehouse —
    // shared by both the not-yet-placed auto-place and the single-holding
    // move below.
    const warehouseIds = new Set<string>();
    // Only where a holding will actually go: the rack is created in exactly the
    // warehouses the new-rack question names (rackPlacementUnitsByWarehouse counts
    // the same not-yet-placed holdings with stock, and the same single-rack moves),
    // never in the warehouse of a selected item that has nothing to move there.
    for (const h of levels) {
      const wh = whByItem.get(h.item_id);
      if (wh && Number(h.quantity) > 0) warehouseIds.add(wh);
    }
    for (const mv of singleRackMoves) if (mv.warehouseId && mv.quantity > 0) warehouseIds.add(mv.warehouseId);
    const rackByWh = new Map<string, string>();
    for (const wh of warehouseIds) {
      const rackId = await this.findOrCreateRackLocation(wh, num, row, name);
      if (rackId) rackByWh.set(wh, rackId);
    }

    let placedCount = 0;
    // A SET, not a count: one item can own several not-yet-placed holdings, and
    // "this item's stock did not all reach the rack" is true once, no matter how
    // many of its transfers were refused.
    const failedItemIds = new Set<string>();

    // The stock.transferred rows of every move below, written with ONE
    // auditMany when the pass ends (see transferStock's `auditInto`). One
    // `void audit()` per transfer was up to 20 more INSERTs in flight next to
    // the transfers, and one lost-row report per transfer when the gateway
    // was failing.
    const transferAudits: AuditPayload[] = [];
    try {
      // Run the per-holding transfers CONCURRENTLY (in capped chunks) instead of
      // one-at-a-time — a 13-item bulk Set rack was ~13 sequential RPC round-trips
      // ("took forever"). Different items touch different stock-level rows, so
      // there's no lock contention; the cap keeps the connection pool sane for the
      // 500-item ceiling.
      const CONCURRENCY = 20;
      for (let i = 0; i < levels.length; i += CONCURRENCY) {
        await Promise.all(
          levels.slice(i, i + CONCURRENCY).map(async (h) => {
            // An empty holding has nothing to move, and its warehouse may not
            // have been resolved above: not a failure to place.
            if (!(Number(h.quantity) > 0)) return;
            const wh = whByItem.get(h.item_id) ?? null;
            const toLoc = wh ? rackByWh.get(wh) : undefined;
            // No destination: the item has no warehouse, or findOrCreateRackLocation
            // could not resolve or mint the rack in it (it logged why). Either way
            // this holding is not going anywhere, and that is a failure to place —
            // it used to share a `return` with the already-on-the-rack case below,
            // which is the opposite outcome.
            if (!toLoc) {
              failedItemIds.add(h.item_id);
              return;
            }
            if (toLoc === h.location_id) return;
            try {
              await this.transferStock(
                {
                  itemId: h.item_id,
                  fromLocationId: h.location_id,
                  toLocationId: toLoc,
                  quantity: Number(h.quantity),
                  notes: `Placed on rack ${name} (${source})`,
                },
                { auditInto: transferAudits },
              );
              placedCount += 1;
            } catch (e) {
              failedItemIds.add(h.item_id);
              console.error('[set_rack place] transfer failed', {
                item: h.item_id,
                error: e instanceof Error ? e.message : String(e),
              });
            }
          }),
        );
      }

      // Single-placement fine-grained holdings (Unit B): the item's whole
      // in-stock quantity already sits on exactly one such placement, so
      // retarget it — PHYSICALLY MOVE via transfer_stock (never a raw
      // stock-level write), same as the not-yet-placed path above.
      // Idempotent: already on the resolved target → no-op.
      for (let i = 0; i < singleRackMoves.length; i += CONCURRENCY) {
        await Promise.all(
          singleRackMoves.slice(i, i + CONCURRENCY).map(async (mv) => {
            if (!(mv.quantity > 0)) return; // nothing to move
            const toLoc = mv.warehouseId ? rackByWh.get(mv.warehouseId) : undefined;
            if (!toLoc) {
              failedItemIds.add(mv.item_id);
              return;
            }
            if (toLoc === mv.location_id) return;
            try {
              await this.transferStock(
                {
                  itemId: mv.item_id,
                  fromLocationId: mv.location_id,
                  toLocationId: toLoc,
                  quantity: mv.quantity,
                  notes: `Moved to rack ${name} (${source})`,
                },
                { auditInto: transferAudits },
              );
              placedCount += 1;
            } catch (e) {
              failedItemIds.add(mv.item_id);
              console.error('[set_rack move] transfer failed', {
                item: mv.item_id,
                error: e instanceof Error ? e.message : String(e),
              });
            }
          }),
        );
      }
    } finally {
      // Never throws, and bounded by its per-INSERT deadline.
      if (transferAudits.length > 0) await auditMany(transferAudits, this.ctx);
    }

    return { placed: placedCount, failedItemIds: [...failedItemIds], elsewhereItemIds };
  }

  /** Find an existing rack/crate location named `name` in the warehouse, or
   *  create a rack (rack_number/row set) if absent. Returns its id, or null on
   *  a create failure so placement degrades — racks are exempt from the
   *  plan's site-count limit (isSiteLocation, see locations.planLimit.test.ts
   *  and the 2026-07-07 fix), so the realistic failures here are a missing
   *  `locations:manage` grant, a malformed label, or a DB hiccup, and NONE of
   *  them may ever fail the caller (bulk "Set rack" or manual item create).
   *  Delegates to LocationsService.findOrCreateRackOrCrate — the SAME
   *  case-insensitive dedup used by the interactive Transfer/Put-away
   *  "new rack" actions and by InventoryService.create()'s manual auto-place,
   *  so every rack-creating surface agrees with each other and with the
   *  unique index added by migration 0270.
   *
   *  RACE: findOrCreateRackOrCrate resolves-then-creates, not atomically, so
   *  two concurrent callers minting the identical (warehouse, name, kind) can
   *  both miss the resolve step and both attempt the insert — the loser
   *  23505s against migration 0270's `locations_unique_active_name` unique
   *  index. That is not a real failure (both callers wanted the same rack),
   *  so this retries the WHOLE resolve-or-create exactly once; by then the
   *  winner's row is committed and visible, so the retry's resolve step
   *  finds it instead of attempting a second insert (same idiom as
   *  ProductGroupsService.findOrCreate re-reading on a 23505). Any OTHER
   *  error, on either attempt, gives up and returns null rather than
   *  looping. */
  private async findOrCreateRackLocation(
    warehouseId: string,
    num: string,
    row: string | null,
    name: string,
  ): Promise<string | null> {
    const attempt = async () => {
      const loc = await new LocationsService(this.ctx).findOrCreateRackOrCrate(
        this.rackLookup(warehouseId, num, row, name),
      );
      return (loc as { id: string }).id;
    };
    try {
      return await attempt();
    } catch (e) {
      // `internal_error` scrubs the raw Postgres text off `.message` (S13 —
      // see ServiceError's constructor) so the constraint name has to be
      // read off `.internalDetail` instead, not `.message`.
      const isDedupRace =
        e instanceof ServiceError &&
        e.code === 'internal_error' &&
        (e.internalDetail ?? '').includes('locations_unique_active_name');
      if (isDedupRace) {
        try {
          return await attempt();
        } catch (e2) {
          console.error('[rack place] rack create retry failed', {
            warehouseId,
            name,
            error: e2 instanceof Error ? e2.message : String(e2),
          });
          return null;
        }
      }
      console.error('[rack place] rack create failed', {
        warehouseId,
        name,
        error: e instanceof Error ? e.message : String(e),
      });
      return null;
    }
  }

  /**
   * The `locations` lookup for a rack, shared by the find-or-create above, the
   * find-only twin below and the new-rack question, so all three match the
   * SAME row: same name, kind 'rack' (never a crate or a Site of the same
   * name), same warehouse.
   */
  private rackLookup(
    warehouseId: string,
    num: string,
    row: string | null,
    name: string,
  ): Parameters<LocationsService['findOrCreateRackOrCrate']>[0] {
    return { name, type: 'shelf', kind: 'rack', warehouseId, rackNumber: num, rackRow: row };
  }

  /**
   * The rack a create's typed label names: decomposed and named the ONE way,
   * so the new-rack question asks about exactly the rack the placement then
   * resolves ("1 - b" and "1-b" are both the rack "1-b").
   */
  private manualCreateRack(rawLabel: string): { number: string; row: string | null; name: string } {
    const parts = parseRackLabel(rawLabel);
    return { number: parts.number, row: parts.row, name: formatRackLabel(parts) || rawLabel };
  }

  /**
   * `findOrCreateRackLocation` without the create: the existing rack's id, or
   * null. For a create nobody confirmed a new rack for (see
   * `refuseUnconfirmedNewRack`). Fail-soft like its twin: a failed read is "not
   * placed", reported by the caller, never a failed create.
   */
  private async findRackLocation(
    warehouseId: string,
    num: string,
    row: string | null,
    name: string,
  ): Promise<string | null> {
    try {
      const loc = await new LocationsService(this.ctx).findRackOrCrate(
        this.rackLookup(warehouseId, num, row, name),
      );
      return loc ? (loc as { id: string }).id : null;
    } catch (e) {
      console.error('[rack place] rack lookup failed', {
        warehouseId,
        name,
        error: e instanceof Error ? e.message : String(e),
      });
      return null;
    }
  }

  /**
   * ═══ THE NEW-RACK QUESTION, ASKED BY THE SERVER (2026-10-24) ═══
   *
   * Returns when the rack `rawLabel` names already exists in the warehouse.
   * Otherwise THROWS the refusal every client turns into "Create new rack
   * 1-B?" (NEW_RACK_REQUIRES_CONFIRMATION, with the rack, the sentence and the
   * near-matches in `details`). Every caller runs it before its first write,
   * so a refusal leaves nothing behind, and only when the request did not
   * confirm a new rack.
   *
   * Existence is decided by `findRackOrCrate`, the lookup the placement's own
   * find-or-create runs, with the same input (`rackLookup`), so the question
   * is asked exactly when the placement would have created a rack, and never
   * about a rack that exists. A failed lookup throws: for a write, refusing
   * to guess is the safe direction, and the person can save again.
   */
  private async refuseUnconfirmedNewRack(
    warehouseId: string,
    rawLabel: string,
    units: number,
  ): Promise<void> {
    await this.refuseUnconfirmedNewRackIn(new Map([[warehouseId, units]]), rawLabel);
  }

  /**
   * The same question for a request whose yes would create the rack in SEVERAL
   * warehouses (bulk Set rack across warehouses): every warehouse that lacks
   * the rack is named, in the sentence's own "in ..." place, and the units are
   * the total that will move into the new racks. One warehouse reads exactly as
   * before. The near-matches come from the first warehouse that lacks it (in id
   * order). If any of those names cannot be read the sentence names none (the
   * fail-soft form the single warehouse already had) rather than a partial list.
   */
  private async refuseUnconfirmedNewRackIn(
    unitsByWarehouse: ReadonlyMap<string, number>,
    rawLabel: string,
  ): Promise<void> {
    const rack = this.manualCreateRack(rawLabel);
    const missing: Array<{ warehouseId: string; units: number }> = [];
    for (const [warehouseId, units] of [...unitsByWarehouse].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const existing = await new LocationsService(this.ctx).findRackOrCrate(
        this.rackLookup(warehouseId, rack.number, rack.row, rack.name),
      );
      if (!existing) missing.push({ warehouseId, units });
    }
    if (missing.length === 0) return;

    // Only now, for the words: the first such warehouse's racks (for "Did you
    // mean 17-B?") and every such warehouse's name. Both fail soft. A question
    // without near-matches, or without the warehouses' names, is still the
    // right question.
    const [labels, names] = await Promise.all([
      this.rackLabelsIn(missing[0]!.warehouseId),
      Promise.all(missing.map((m) => this.warehouseNameOf(m.warehouseId))),
    ]);
    const known = names.filter((n): n is string => n !== null);
    const warehouseName =
      known.length === missing.length
        ? known.length > 1
          ? `${known.slice(0, -1).join(', ')} and ${known[known.length - 1]}`
          : known[0]!
        : null;
    const detail = newRackConfirmationDetail({
      label: rack.name,
      warehouseName,
      quantity: missing.reduce((sum, m) => sum + m.units, 0),
      existingLabels: labels,
      // Worded for what THIS member's yes can do (2026-10-25). The placement
      // creates the rack under locations:manage and moves the stock under
      // stock:transfer; a Staff member has no locations:manage, so their yes
      // never created the rack, right after a question that promised it.
      blockedBy: newRackBlockerFor(this.ctx),
    });
    // Someone created the rack between the two reads: nothing new to create.
    if (!detail) return;
    throw new ServiceError('conflict', detail.message, { ...detail });
  }

  /**
   * Where a Set rack placement would put stock onto the typed rack, and how
   * much: units per warehouse, read the way placeItemsOntoRackByName reads
   * (stock not yet placed moves; a single rack holding moves; a SPLIT item,
   * counting fine-grained placements in warehouses the caller cannot see,
   * moves nothing and so creates nothing). The new-rack question asks only
   * about these, so its "Continuing creates it and moves N units into it" is
   * true. `warehouseOf` is the warehouse a not-yet-placed holding is placed in
   * (the item's own). Returns null when a read failed: the caller then asks the
   * way it did before, from the stock counts.
   */
  private async rackPlacementUnitsByWarehouse(
    itemIds: readonly string[],
    warehouseOf: (itemId: string) => string | null,
  ): Promise<Map<string, number> | null> {
    if (itemIds.length === 0) return new Map();
    let holdings: Array<{
      item_id: string;
      location_id: string;
      quantity: number;
      locations: { kind: string | null; type: string | null; warehouse_id: string | null } | null;
    }>;
    try {
      holdings = (await this.holdingsForItemIds<unknown>(
        [...itemIds],
        'item_id, location_id, quantity, locations!inner(kind, type, warehouse_id)',
      )) as unknown as typeof holdings;
    } catch {
      return null;
    }
    const elsewhere = await this.hiddenHoldingsFor([...itemIds]);
    if (!elsewhere.ok) return null;
    const out = new Map<string, number>();
    const add = (warehouseId: string | null, qty: number) => {
      if (warehouseId && qty > 0) out.set(warehouseId, (out.get(warehouseId) ?? 0) + qty);
    };
    const placedByItem = new Map<string, typeof holdings>();
    for (const h of holdings) {
      if (h.locations != null && isRackShelfLocation(h.locations)) {
        const arr = placedByItem.get(h.item_id) ?? [];
        arr.push(h);
        placedByItem.set(h.item_id, arr);
      } else {
        add(warehouseOf(h.item_id), Number(h.quantity));
      }
    }
    for (const [itemId, hs] of placedByItem) {
      const hidden = elsewhere.byItem.get(itemId)?.rackLocationCount ?? 0;
      if (hs.length + hidden !== 1) continue;
      const h = hs[0]!;
      add(h.locations?.warehouse_id ?? warehouseOf(itemId), Number(h.quantity));
    }
    return out;
  }

  /**
   * Every live rack's name in one warehouse, for the new-rack question's
   * near-matches. The phone reads the same set in the same order
   * (apps/mobile/src/lib/warehouse-racks.ts), so both platforms suggest the
   * same racks first. Paged (a large warehouse is past PostgREST's 1000-row
   * cap). Fail-soft: [] (no near-matches), never a failed create.
   */
  private async rackLabelsIn(warehouseId: string): Promise<string[]> {
    try {
      const rows = await fetchAllRows<{ id: string; name: string | null }>((from, to) =>
        this.ctx.supabase
          .from('locations')
          .select('id, name')
          .eq('organization_id', this.ctx.organizationId)
          .eq('warehouse_id', warehouseId)
          .eq('kind', 'rack')
          .is('deleted_at', null)
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      );
      return rows.map((r) => (r.name ?? '').trim()).filter((n) => n.length > 0);
    } catch (e) {
      console.error('[new rack question] rack names unreadable, asking without near-matches', {
        warehouseId,
        error: e instanceof ServiceError ? (e.internalDetail ?? e.message) : String(e),
      });
      return [];
    }
  }

  /** The warehouse's name for the new-rack sentence ("in Warehouse A"), or null. Fail-soft. */
  private async warehouseNameOf(warehouseId: string): Promise<string | null> {
    const { data, error } = await this.ctx.supabase
      .from('warehouses')
      .select('name')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', warehouseId)
      .maybeSingle();
    if (error || !data) return null;
    const name = (data as { name?: unknown }).name;
    return typeof name === 'string' && name.trim().length > 0 ? name.trim() : null;
  }

  /**
   * Manual item creation's auto-place (owner request 2026-08-04) — called
   * AFTER the item rows and their 'initial' stock_movements ledger entries
   * all already committed successfully. `tg_seed_initial_level` has, by this
   * point, already seeded each item's item_stock_levels holding (at
   * `primary_location_id` if the caller set a real one, else the
   * warehouse's Unplaced bucket) — this method finds those holdings and
   * PHYSICALLY MOVES them onto the typed rack via transferStock, mirroring
   * exactly what `placeItemsOntoRackByName` (the bulk "Set rack" auto-place)
   * does for existing items: resolve-or-create through the SAME
   * `findOrCreateRackLocation`, then transfer, never a raw level write.
   *
   * TAKES A LIST (2026-08-10). It was single-item, which is why the SIZE-RUN
   * create path (`bulkCreateSizedVariants`) shipped with no placement at all
   * — a 13-size shoe run typed onto rack 28-A left every variant "Unplaced /
   * awaiting put-away". Generalising the ONE helper both create paths share
   * was the alternative to giving the size run its own second placement
   * implementation. The single-item caller passes a one-element array and is
   * otherwise unchanged; `.in('item_id', [id])` is the same query `.eq` was.
   *
   * Never touches `primary_location_id` or any other item column — the
   * item's declared primary location is a separate concern from where its
   * physical stock currently sits (the same separation the rest of the app
   * already relies on since migration 0192 moved stock accounting off
   * primary_location_id and onto item_stock_levels).
   *
   * Callers MUST treat this as fail-soft (see the .catch() at each call
   * site): every failure here — the rack not resolving, the holdings read
   * coming back empty, a transfer throwing — simply leaves the affected
   * item's stock wherever the trigger originally put it.
   *
   * PER-ITEM ISOLATION: a transfer that throws is caught and logged HERE,
   * against the item it belongs to, so one variant of a size run failing can
   * never stop the other twelve from being placed (the same per-unit
   * best-effort `placeItemsOntoRackByName` applies per holding). The call
   * sites keep their own catch-all for what is NOT per-item: the rack
   * resolve and the holdings read.
   *
   * `mayCreateRack` (2026-10-24): true only when the person confirmed a new
   * rack (or for a caller nobody can ask, see create()'s
   * `allowUnconfirmedNewRack`). Otherwise the rack is only FOUND, never
   * created: the caller's new-rack question already refused a rack that did
   * not exist, so a miss here means it disappeared since, and the stock stays
   * where it was seeded, reported as not placed.
   *
   * And only for a member who can both create the rack and move the stock
   * onto it (newRackBlockerFor, 2026-10-25), the question's own rule. For
   * anyone else the yes is "Save anyway": the rack is only found. Before, a
   * Staff member's yes attempted a create that locations:manage refused, and a
   * member without stock:transfer got an empty rack the move then never
   * reached.
   */
  private async placeManualCreateOnRack(
    itemIds: string[],
    warehouseId: string,
    rawLabel: string,
    opts: { mayCreateRack: boolean },
  ): Promise<ManualPlacementOutcome> {
    if (itemIds.length === 0) return { rackName: rawLabel, failedItemIds: [] };
    const rack = this.manualCreateRack(rawLabel);
    const rackName = rack.name;
    const createsRack = opts.mayCreateRack && newRackBlockerFor(this.ctx) === null;
    const rackId = createsRack
      ? await this.findOrCreateRackLocation(warehouseId, rack.number, rack.row, rackName)
      : await this.findRackLocation(warehouseId, rack.number, rack.row, rackName);
    // The rack could not be resolved OR created, so nothing can have reached
    // it. EVERY requested item is reported as not placed rather than none:
    // the item exists, its label says this rack, and its stock is somewhere
    // else — which is precisely the state the caller has to be able to tell
    // the operator about.
    if (!rackId) return { rackName, failedItemIds: [...itemIds] };

    // ONE holdings read for the whole batch, not one per item: a 60-size run
    // (the schema's ceiling) would otherwise pay 60 round trips to read what a
    // single `.in` answers.
    //
    // Batched and paged (holdingsForItemIds). Its error used to be ignored:
    // the empty result did report every item as not placed (see below), but
    // nothing said why. A failed read now returns that same answer directly,
    // and is reported.
    let rows: Array<{ item_id: string; location_id: string; quantity: number }>;
    try {
      rows = await this.holdingsForItemIds(itemIds, 'item_id, location_id, quantity');
    } catch (e) {
      void reportError(new Error(rawErrorText(e)), {
        tag: 'inventory.manual_create_place.holdings',
        level: 'warning',
        organizationId: this.ctx.organizationId,
      });
      return { rackName, failedItemIds: [...itemIds] };
    }
    // Group by OWNING item — `item_id` is now part of the projection above
    // precisely because one read serves many items and a holding has to be
    // attributable to exactly one of them. Anything not in the requested set is
    // dropped rather than trusted: that turns a future edit to the projection
    // (or a filter that somehow returned a foreign row) into "nothing placed"
    // instead of a transfer issued against an undefined/foreign item id.
    const requested = new Set(itemIds);
    const byItem = new Map<string, typeof rows>();
    for (const row of rows) {
      if (!requested.has(row.item_id)) continue;
      const arr = byItem.get(row.item_id) ?? [];
      arr.push(row);
      byItem.set(row.item_id, arr);
    }

    // Transfers run CONCURRENTLY across items in capped waves — 60 sequential
    // RPC round trips is the "took forever" the bulk Set rack path already
    // measured and fixed (see the CONCURRENCY note in
    // placeItemsOntoRackByName, same cap for the same reason). Safe to
    // parallelise ACROSS items and never within one: transfer_stock takes a
    // `for update` row lock on inventory_items keyed by item, so two items
    // never contend, while two holdings of the SAME item both draw down that
    // one row and stay ordered.
    // EVERY caller filters to items it believes hold stock, so an item the
    // holdings read did not return is NOT "nothing to do" — it is stock that
    // is not where the caller thinks it is (or a read that failed and
    // returned no rows at all, which lands every item here). Reported as not
    // placed. Silence is the bug being fixed, and over-warning is the safe
    // direction: a warning about stock that turned out fine costs a glance,
    // while a missed one costs a label pointing at a rack the books never
    // reached.
    const failedItemIds: string[] = itemIds.filter((id) => !byItem.has(id));

    // Transfers run CONCURRENTLY across items in capped waves — 60 sequential
    // RPC round trips is the "took forever" the bulk Set rack path already
    // measured and fixed (see the CONCURRENCY note in
    // placeItemsOntoRackByName, same cap for the same reason). Safe to
    // parallelise ACROSS items and never within one: transfer_stock takes a
    // `for update` row lock on inventory_items keyed by item, so two items
    // never contend, while two holdings of the SAME item both draw down that
    // one row and stay ordered.
    const groups = [...byItem.entries()];
    // One batched audit write for the whole run, as in placeItemsOntoRackByName.
    const transferAudits: AuditPayload[] = [];
    try {
      for (let i = 0; i < groups.length; i += RACK_PLACE_CONCURRENCY) {
        await Promise.all(
          groups.slice(i, i + RACK_PLACE_CONCURRENCY).map(async ([itemId, itemHoldings]) => {
            try {
              for (const row of itemHoldings) {
                // Already on the resolved rack (a duplicate's copied holding,
                // or an import that seeded there) — nothing to move.
                if (row.location_id === rackId) continue;
                await this.transferStock(
                  {
                    itemId,
                    fromLocationId: row.location_id,
                    toLocationId: rackId,
                    quantity: Number(row.quantity),
                    notes: `Placed on rack ${rackName} at creation`,
                  },
                  { auditInto: transferAudits },
                );
              }
            } catch (e) {
              console.error('[rack place] create-time transfer failed', {
                item: itemId,
                rack: rackName,
                error: e instanceof Error ? e.message : String(e),
              });
              // The loop above is per-HOLDING, so a throw part-way leaves this
              // item's stock split across the old location and the rack. It is
              // reported as failed either way: "some of it moved" is still not
              // the placement the operator asked for, and the honest report is
              // the one that sends them to look.
              failedItemIds.push(itemId);
            }
          }),
        );
      }
    } finally {
      if (transferAudits.length > 0) await auditMany(transferAudits, this.ctx);
    }
    return { rackName, failedItemIds };
  }

  /**
   * Returns not-yet-placed stock grouped by item, with source PO/receipt + age.
   * Backs the Staging worklist screen.
   *
   * Covers BOTH "not yet put away" buckets:
   *  - kind='staging'  — received from a PO into the staging buffer (carries a
   *    source PO/receipt + age).
   *  - kind='unplaced' — on hand but never placed into a rack (e.g. imported or
   *    manually adjusted stock). No PO source — source/age columns show "—".
   * Both are placeable into a rack/crate via the same placeStockAction path, so
   * surfacing unplaced here is the only way that stock can be put away (and then
   * rack-to-rack transferred — the Transfer tool only moves placed stock).
   *
   * Schema notes:
   * - stock_movements written by post_receipt_v2 (mig 0190) via adjust_stock store
   *   the receipts.id as the `notes` column (6th arg = p_notes), NOT reference_id
   *   (adjust_stock does not write reference_id). So we derive the source receipt
   *   from sm.notes (which holds the UUID text) rather than sm.reference_id.
   * - receipts has purchase_order_id FK → purchase_orders; PostgREST embed
   *   purchase_orders(po_number) resolves correctly.
   *
   * Fail-closed / graceful degradation: the primary levels query returns [] on
   * error/null (no staged stock to show). The source-movement and receipt/PO
   * sub-queries degrade gracefully — on error they log and continue with an empty
   * map, so staged items still surface (just without the source/age badge) rather
   * than hiding staged stock. Never throws on a read; the one throw is a
   * `validation_error` for bad `itemIds` (below), which the page and the route
   * check before calling.
   * Belt-and-suspenders: .eq('organization_id', …) on every query on top of RLS.
   *
   * `itemIds` (F2-3, put away from an order): only these items' Staging and
   * Unplaced holdings. At most 200 (STAGING_FILTER_MAX_ITEMS, the readiness
   * line cap), each a uuid, else `validation_error`: never a silently shorter
   * list, and never a 22P02 that would fail the whole read. Filtered IN THE
   * QUERY (pattern #5), in batches of 100 ids (pattern #29: an unbounded
   * `.in()` overflows the URL), each batch paged past the 1000-row cap. The
   * org filter and the deleted-item filter stay. When `itemIds` is set,
   * `warehouseId` (the web's active-warehouse cookie, the phone's switcher) is
   * IGNORED: the ids already narrow the list, and the order that named them may
   * belong to another warehouse than the one the viewer has selected (the page
   * and the route then narrow the rows to that order's warehouse, core
   * stagingRowsForOrderWarehouse). An empty list is "these items: none", so it
   * answers [] without a request.
   *
   * THE ACCESS BOUNDARY is RLS, not the warehouse filter. Dropping it is safe
   * because the rows are scoped by item_stock_levels_select (0331: manager and
   * above see every warehouse; everyone else only locations in
   * my_warehouse_ids() or with no warehouse; 0371 split the FOR ALL write
   * policy so staff no longer read every warehouse through it) and by
   * inventory_items' own policy through the !inner embed, plus
   * .eq('organization_id') here. A warehouse-scoped member already read the
   * unfiltered list this way (their warehouse filter is null,
   * lib/warehouse-filter.ts), so `itemIds` widens nothing.
   */
  async stagedWorklist(
    opts: {
      itemType?: 'book' | 'non-book';
      warehouseId?: string | null;
      itemIds?: readonly string[];
    } = {},
  ): Promise<Array<{
    itemId: string; name: string; sku: string; itemType: string; warehouseId: string | null;
    /**
     * B38: the ITEM's own warehouse (inventory_items.warehouse_id), beside the
     * holding's (`warehouseId`). They differ for stock in the
     * organization-level Staging or Unplaced bucket (0194, a location with no
     * warehouse): it landed while the item had no warehouse, and the item has
     * one now (it is listed only when readable, which reads it through its
     * warehouse). Place for such a row asks for a warehouse and opens on this
     * one, where order readiness counts the stock once placed. Rides the
     * existing embed.
     */
    itemWarehouseId: string | null;
    sourceLocationId: string; sourceKind: 'staging' | 'unplaced'; quantity: number;
    sourceReceiptId: string | null; sourcePoNumber: string | null; receiptNumber: string | null;
    receivedAt: string | null; ageDays: number | null;
    /**
     * Returns RX-1: when the newest thing that put this item's stock in
     * Staging was a return restocked there (and not a later posted receipt),
     * the RMA it came from; the row then shows "Returned (RMA-…)" as its
     * source and ages from that close. Null otherwise.
     */
    sourceReturnId: string | null; sourceReturnNumber: string | null;
    /**
     * Searchable identifiers for the staging table's client-side search: the
     * item's barcode (a book's ISBN lives here; legacy isbn/isbn13/isbn10
     * custom-field keys are the fallback, same as the export) and its model
     * number. Two columns on the SAME inventory_items embed — no extra query.
     */
    barcode: string | null;
    modelNumber: string | null;
    /**
     * A BOOK's current rack/crate SUMMARY (custom_fields book_* keys), so the
     * put-away dialog can show "currently in Blue 4" without a second fetch.
     * `null` for every non-book row.
     *
     * Derived from the SAME inventory_items embed the query already ran —
     * `custom_fields` was simply added to its projection, so there is no extra
     * query and no N+1. The raw `custom_fields` blob is deliberately NOT
     * returned: it carries the org's own custom-field values and has no
     * business crossing to a staging client.
     *
     * Reminder: this is a SUMMARY. The authoritative crate is the destination
     * `locations` row — see packages/core/src/inventory/book-crate-placement.ts.
     */
    bookStorage: BookStorageInfo | null;
  }>> {
    // 1. Not-yet-placed levels (qty>0) joined to item + the staging/unplaced location.
    //
    // PAGED. This read used to be a bare `await q`, and PostgREST clamps every
    // response to `[api] max_rows = 1000` without an error (pattern #3): past
    // 1000 not-yet-placed holdings the rest simply never reached the Staging
    // screen or the mobile Staging tab, Select-all placed only the visible
    // subset, and the Stale badge never fired for what it could not see. One
    // CSV/opening-stock import (every row lands in Unplaced) is enough to get
    // there. `.order('id')` is the stable sort fetchAllRows requires — the table
    // sorts client-side, so nothing visible changes.
    //
    // The query is BUILT PER PAGE rather than re-filtered: a supabase-js builder
    // is mutable, so calling `.order()` on one shared instance in a loop appends
    // `order=id,id,…` to the URL a page at a time.
    //
    // With `itemIds` the item filter is one more condition on the SAME query,
    // per batch of ids; the warehouse filter is dropped (see the doc above).
    const filterIds = opts.itemIds === undefined ? null : stagingItemIdsOrThrow(opts.itemIds);
    if (filterIds !== null && filterIds.length === 0) return [];
    const warehouseId = filterIds === null ? (opts.warehouseId ?? null) : null;
    const levelsQuery = () => {
      let q = this.ctx.supabase
        .from('item_stock_levels')
        .select('item_id, location_id, quantity, locations!inner(id, kind, warehouse_id), inventory_items!inner(id, name, sku, item_type, deleted_at, custom_fields, barcode, model_number, warehouse_id)')
        .eq('organization_id', this.ctx.organizationId)
        .in('locations.kind', ['staging', 'unplaced'])
        .gt('quantity', 0);
      if (warehouseId) q = q.eq('locations.warehouse_id', warehouseId);
      if (opts.itemType === 'book') q = q.eq('inventory_items.item_type', 'book');
      if (opts.itemType === 'non-book') q = q.neq('inventory_items.item_type', 'book');
      // Exclude soft-deleted items at the DB (works with the inventory_items!inner
      // embed) so they're never fetched over the wire.
      q = q.is('inventory_items.deleted_at', null);
      return q;
    };
    let levels: Array<Record<string, any>>;
    try {
      levels =
        filterIds === null
          ? await fetchAllRows<Record<string, any>>((from, to) =>
              levelsQuery().order('id').range(from, to),
            )
          : await fetchAllRowsByIds<Record<string, any>>(filterIds, (batch) => (from, to) =>
              levelsQuery().in('item_id', batch).order('id').range(from, to),
            );
    } catch (e) {
      // Unchanged contract: this method NEVER throws — the screen degrades to
      // "nothing staged" rather than crashing. Logged so it is diagnosable.
      console.error('staging worklist: holdings read failed', {
        error: e instanceof ServiceError ? (e.internalDetail ?? e.message) : String(e),
      });
      return [];
    }

    const rows = levels.filter((r) => r.inventory_items);
    if (rows.length === 0) return [];
    // De-dupe: an item with BOTH a staging and an unplaced holding contributes
    // two rows but only needs one movement/receipt lookup.
    const itemIds = [...new Set(rows.map((r) => r.item_id))];

    // 2. The receive_po movement that actually put THIS stock into staging —
    //    the MOST RECENT one whose receipt is still posted.
    //
    // This used to take the item's EARLIEST receive_po movement ever, with no
    // regard for the receipt's status, and that produced flatly wrong rows
    // (owner report 2026-07-22). Exploring Earth & Space Science: Level 8 had
    // been received on 2026-06-24 against DEMO-002202 — a receipt later REVERSED,
    // on a PO later CANCELLED — and again today against DEMO-002201. Its 20
    // staged units came from today's posted receipt, but the worklist showed the
    // June receipt: wrong PO, wrong receipt number, "4 weeks ago", and a false
    // "27d Stale" badge. Once an item had any receive history, every future
    // staging row inherited that first receipt forever.
    //
    // Newest-posted-first is the honest answer to "where did the stock sitting
    // here now come from": earlier receipts were either put away already or
    // reversed, and a REVERSED receipt's stock was explicitly taken back out, so
    // it can never be the source of what is in staging. Stock that genuinely has
    // sat untouched still resolves to its own old receipt and still reads stale.
    //
    // Note: post_receipt_v2 (mig 0190) passes receipts.id as `notes` (p_notes arg),
    // not as reference_id — so we read from sm.notes to get the source receipt ID.
    //
    // CHUNKED + PAGED, for the reason the sibling doc below already spells out:
    // an un-ranged newest-first window truncated at 1000 rows drops the OLDEST
    // receipts, so an item whose last receipt was months ago loses its source
    // and its ageDays — i.e. the stalest stock is exactly the stock that
    // disappears from the Stale view, and nothing is logged because the query
    // did not error. Chunks are BY ITEM ID, so every one of an item's movements
    // stays inside one chunk and the newest-first walk in step 4 remains
    // correct. `.order('id')` is only the tiebreaker fetchAllRows needs for a
    // stable page boundary. The `movement_type = 'receive_po'` filter is NOT
    // widened — widening it was itself a past regression (see the doc below).
    //
    // Batches of 100 ids (mapIdBatches), each paged, a few at a time. Each
    // batch degrades ON ITS OWN, as the per-chunk loop did: a failed batch
    // costs only its items' source badges, and is reported.
    const ctx = this.ctx;
    const candidateBatches = await mapIdBatches(itemIds, async (batch) => {
      try {
        return await fetchAllRows<Record<string, any>>((from, to) =>
          ctx.supabase
            .from('stock_movements')
            .select('item_id, created_at, notes, movement_type')
            .eq('organization_id', ctx.organizationId)
            .eq('movement_type', 'receive_po')
            .in('item_id', batch)
            .order('created_at', { ascending: false })
            .order('id')
            .range(from, to),
        );
      } catch (e) {
        // Graceful degradation: a source-lookup failure still returns the staged
        // items (just without the source/age badge), reported so it is seen.
        reportDegradedRead('inventory.staged_worklist.source_movements', e, {
          items: batch.length,
        });
        return [] as Array<Record<string, any>>;
      }
    });
    const candidates = candidateBatches.flat();

    // 3. Resolve receipt -> status / PO number / receipt number. Every candidate
    //    receipt is fetched (not just one per item) because the status decides
    //    which candidate wins, and that is only knowable after this lookup.
    // Only uuid-shaped notes can be receipt ids: `notes` is free text on other
    // writers, and one non-uuid value in a batch fails the WHOLE batch (22P02).
    const candidateReceiptIds = [
      ...new Set(
        candidates
          .map((m) => (m.notes as string | null)?.trim() || null)
          .filter((v): v is string => v !== null && UUID_RE.test(v)),
      ),
    ];
    const receiptMeta = new Map<
      string,
      {
        poNumber: string | null;
        receiptNumber: string | null;
        receivedAt: string | null;
        status: string | null;
      }
    >();
    // CHUNKED + PAGED for the same reason as the movement query above: the
    // receipt STATUS is what decides which candidate movement wins, so a
    // truncated lookup silently demotes real posted receipts to "no source".
    // Each batch degrades on its own, reported.
    const receiptBatches = await mapIdBatches(candidateReceiptIds, async (batch) => {
      try {
        return await fetchAllRows<Record<string, any>>((from, to) =>
          ctx.supabase
            .from('receipts')
            .select('id, receipt_number, received_at, status, purchase_orders(po_number)')
            .eq('organization_id', ctx.organizationId)
            .in('id', batch)
            .order('id')
            .range(from, to),
        );
      } catch (e) {
        // Graceful degradation: a receipt/PO-lookup failure still returns the staged
        // items (without PO/receipt numbers), reported so it is seen.
        reportDegradedRead('inventory.staged_worklist.receipts', e, { receipts: batch.length });
        return [] as Array<Record<string, any>>;
      }
    });
    for (const receipts of receiptBatches) {
      for (const r of receipts) {
        receiptMeta.set(r.id, {
          poNumber: r.purchase_orders?.po_number ?? null,
          receiptNumber: r.receipt_number ?? null,
          receivedAt: r.received_at ?? null,
          status: (r.status as string | null) ?? null,
        });
      }
    }

    // 4. Walk each item's movements newest-first and keep the first one backed by
    //    a POSTED receipt. No posted receipt means the staged stock did not come
    //    from a live receipt (adjustment, or every receipt reversed) — the source
    //    and age columns then honestly render "—" instead of naming a dead one.
    const sourceByItem = new Map<string, { receivedAt: string; receiptId: string | null }>();
    for (const m of candidates) {
      if (sourceByItem.has(m.item_id)) continue;
      const receiptId = (m.notes as string | null)?.trim() || null;
      if (!receiptId) continue;
      if (receiptMeta.get(receiptId)?.status !== 'posted') continue;
      sourceByItem.set(m.item_id, { receivedAt: m.created_at, receiptId });
    }

    // 5. Returns RX-1: a return restocked into Staging (movement_type and
    //    reference 'return', no explicit location, the restock reason) names
    //    its RMA as the source when it is newer than the item's posted
    //    receipt. A separate read, so the receive_po filter above stays as
    //    narrow as it was; the scrap leg (also a Staging landing, written off
    //    in the same close) and the original-rack leg (to_location_id set) are
    //    excluded. Each batch degrades on its own, reported.
    const returnSourceByItem = new Map<string, { at: string; returnId: string }>();
    const returnBatches = await mapIdBatches(itemIds, async (batch) => {
      try {
        return await fetchAllRows<Record<string, any>>((from, to) =>
          ctx.supabase
            .from('stock_movements')
            .select('item_id, created_at, reference_id')
            .eq('organization_id', ctx.organizationId)
            .eq('movement_type', 'return')
            .eq('reference_type', 'return')
            .is('to_location_id', null)
            .like('reason', 'Return restock %')
            // Ledger rows only (returns review): a member's direct insert
            // (via_ledger false) must not relabel a row "Returned (RMA-...)".
            .eq('via_ledger', true)
            .in('item_id', batch)
            .order('created_at', { ascending: false })
            .order('id')
            .range(from, to),
        );
      } catch (e) {
        reportDegradedRead('inventory.staged_worklist.return_movements', e, { items: batch.length });
        return [] as Array<Record<string, any>>;
      }
    });
    for (const m of returnBatches.flat()) {
      if (returnSourceByItem.has(m.item_id) || typeof m.reference_id !== 'string') continue;
      returnSourceByItem.set(m.item_id, { at: m.created_at, returnId: m.reference_id });
    }
    const returnNumberById = new Map<string, string | null>();
    const returnIds = [...new Set([...returnSourceByItem.values()].map((v) => v.returnId))].filter((v) => UUID_RE.test(v));
    if (returnIds.length > 0) {
      const numberBatches = await mapIdBatches(returnIds, async (batch) => {
        try {
          return await fetchAllRows<Record<string, any>>((from, to) =>
            ctx.supabase
              .from('returns')
              .select('id, return_number')
              .eq('organization_id', ctx.organizationId)
              .in('id', batch)
              .order('id')
              .range(from, to),
          );
        } catch (e) {
          reportDegradedRead('inventory.staged_worklist.return_numbers', e, { returns: batch.length });
          return [] as Array<Record<string, any>>;
        }
      });
      for (const r of numberBatches.flat()) returnNumberById.set(r.id, (r.return_number as string | null) ?? null);
    }

    const nowMs = Date.now();
    return rows.map((r) => {
      const sourceKind: 'staging' | 'unplaced' =
        r.locations.kind === 'unplaced' ? 'unplaced' : 'staging';
      // PO/receipt source + age only apply to PO-staged stock. Unplaced stock has
      // no receive_po movement, so it carries no source (columns render "—").
      const receiptSrc = sourceKind === 'staging' ? (sourceByItem.get(r.item_id) ?? null) : null;
      const returnSrc = sourceKind === 'staging' ? (returnSourceByItem.get(r.item_id) ?? null) : null;
      // The newest landing wins: a return restocked after the last posted
      // receipt is what sits in Staging now.
      const fromReturn = returnSrc !== null && (receiptSrc === null || returnSrc.at > receiptSrc.receivedAt);
      const src = fromReturn ? null : receiptSrc;
      const meta = src?.receiptId ? receiptMeta.get(src.receiptId) : undefined;
      // Prefer receipts.received_at for the displayed date; fall back to sm.created_at.
      const receivedAt = fromReturn ? returnSrc!.at : (meta?.receivedAt ?? src?.receivedAt ?? null);
      return {
        itemId: r.item_id,
        name: r.inventory_items.name,
        sku: r.inventory_items.sku,
        itemType: r.inventory_items.item_type,
        warehouseId: r.locations.warehouse_id ?? null,
        itemWarehouseId: (r.inventory_items.warehouse_id as string | null | undefined) ?? null,
        sourceLocationId: r.location_id,
        sourceKind,
        barcode: readStagingBarcode(r.inventory_items),
        modelNumber: (r.inventory_items.model_number as string | null) ?? null,
        quantity: Number(r.quantity),
        sourceReceiptId: src?.receiptId ?? null,
        sourcePoNumber: meta?.poNumber ?? null,
        receiptNumber: meta?.receiptNumber ?? null,
        receivedAt,
        ageDays: deriveAgeDays(receivedAt, nowMs),
        sourceReturnId: fromReturn ? returnSrc!.returnId : null,
        sourceReturnNumber: fromReturn ? (returnNumberById.get(returnSrc!.returnId) ?? null) : null,
        // Books only: the neutral rack_* keys belong to non-books and mean
        // something different (0068), so reading them here would mislabel.
        bookStorage:
          r.inventory_items.item_type === 'book'
            ? readBookStorage(
                r.inventory_items.custom_fields as Record<string, unknown> | null,
              )
            : null,
      };
    });
  }

  /**
   * Full stock-movement HISTORY for ONE item, newest-first — the "what came
   * from where, on what date and time, and why, and who" read behind the
   * staging row (owner ask, 2026-07-22).
   *
   * DELIBERATELY SEPARATE FROM stagedWorklist(). Two earlier attempts answered
   * this ask by INFERRING a single winning source movement per holding, inside
   * the worklist query. Both regressed the worklist itself: one widened the
   * movement query into the PostgREST 1000-row cap (which can erase PO
   * attribution that renders correctly today), the other let the winning
   * movement overwrite the row's date, resetting a month-old staging row to
   * "today / 0d" and deleting its Stale badge. This method reads the ledger
   * rows AS THEY ARE and touches nothing stagedWorklist() computes — its
   * fields, its source attribution and its ageDays are unchanged by this work,
   * which is the whole safety property of the history approach.
   *
   * PAGINATION. The window is explicit (`limit`/`offset`) and the page fetch
   * goes through fetchAllRows, so a caller asking for more than one PostgREST
   * page gets every row instead of a silent truncation at `[api] max_rows`.
   * Three separate defects in this codebase came from a client-side constant
   * guessing the server cap; there is no such constant here. `hasMore` is
   * derived by over-fetching ONE row past the window, and `total` is an exact
   * head count, so the surface never has to guess either.
   *
   * BATCHED JOINS, never N+1: the actor comes from the user_profiles embed
   * (same embed MovementsService.list uses), and location names + receipts are
   * each an `in(...)` read over the ids on the page — BATCHED 100 ids per
   * request and paged (fetchAllRowsByIds), because `limit` clamps at 2000: a
   * single `in(...)` would overflow the URL, or be silently truncated at
   * PostgREST's 1000-row cap, losing route and PO attribution on the rows
   * past the cut.
   *
   * TRUTHFULNESS. Rendering vocabulary lives in @stockpilot/core
   * (formatHistoryMovement) so web and mobile say the same words; this method
   * only supplies facts. Notably it never infers intent from movement_type —
   * `return` rows are handed over as-is because cancel_order_request writes
   * that type for an internally-cancelled pick — and never promotes an
   * internal token or a raw UUID into `note` (historyNote decides).
   */
  async itemMovementHistory(params: {
    itemId: string;
    /** Page size. Defaults to 50. Clamped to 2000 — deliberately ABOVE the
     *  PostgREST `[api] max_rows` ceiling of 1000, because the window is
     *  assembled by fetchAllRows and so is not bounded by that cap. A caller
     *  wanting a whole busy item's ledger in one read gets it. */
    limit?: number;
    /** Rows to skip, newest-first. */
    offset?: number;
  }): Promise<ItemHistoryPage> {
    assertPermission(this.ctx, 'items:read');
    const limit = Math.min(Math.max(1, Math.floor(params.limit ?? 50)), 2000);
    const offset = Math.max(0, Math.floor(params.offset ?? 0));

    // 1. The item itself — also the access anchor. Org-scoped on top of RLS.
    const { data: itemRow, error: itemErr } = await this.ctx.supabase
      .from('inventory_items')
      .select('id, name, sku, warehouse_id, deleted_at')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', params.itemId)
      .maybeSingle();
    if (itemErr) throw new ServiceError('internal_error', itemErr.message);
    const item = itemRow as
      | { id: string; name: string; sku: string; warehouse_id: string | null; deleted_at: string | null }
      | null;
    if (!item || item.deleted_at) throw new ServiceError('not_found', 'Item not found');

    // 2. Warehouse scoping. Pass our own ctx so the helper never falls back to
    //    requireOrgContext() — that path throws NEXT_REDIRECT inside /api and
    //    surfaces as a generic 500 (recurring trap #23).
    const access = await getWarehouseAccess(this.ctx);
    if (!access.hasAllAccess && (!item.warehouse_id || !access.readableIds.includes(item.warehouse_id))) {
      // A failed read of the caller's own access is not a refusal of where
      // they work: say it could not be checked, marked so the caller can
      // answer the retryable 503 (this is a read; nothing is written).
      if (access.unreadable === true) {
        throw new ForbiddenError(WAREHOUSE_ACCESS_NOT_CHECKED_MESSAGE, { accessUnreadable: true });
      }
      throw new ForbiddenError('No access to this item’s warehouse.');
    }

    // 3. Exact total so the surface can say "50 of 214" instead of guessing.
    const { count, error: countErr } = await this.ctx.supabase
      .from('stock_movements')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', this.ctx.organizationId)
      .eq('item_id', item.id);
    if (countErr) throw new ServiceError('internal_error', countErr.message);
    const total = count ?? 0;

    // 4. The window itself. created_at DESC is the reading order; id DESC is
    //    the tiebreak that makes paging deterministic — without a stable
    //    secondary sort the same row can land on two pages or none (two of the
    //    owner's movements share created_at to the microsecond).
    const window = await fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        this.ctx.supabase
          .from('stock_movements')
          .select(
            `
            id, movement_type, quantity_change, previous_quantity, new_quantity,
            moved_quantity, from_location_id, to_location_id, reason, notes,
            reference_type, created_at, user_id, deleted_users,
            actor:user_profiles!user_id (id, full_name, email)
          `,
          )
          .eq('organization_id', this.ctx.organizationId)
          .eq('item_id', item.id)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(offset + from, offset + to),
      // Over-fetch exactly one row so hasMore is a fact, not an inference from
      // a page being "full".
      { cap: limit + 1 },
    );
    const hasMore = window.length > limit;
    const raw = window.slice(0, limit);

    // 5. Batched joins over the ids ON THIS PAGE only — one query each.
    const locationIds = [
      ...new Set(
        raw.flatMap((r) => [r.from_location_id, r.to_location_id]).filter(Boolean) as string[],
      ),
    ];
    const locationNames = new Map<string, string>();
    // BATCHED, not one `.in()`. These lookups are bounded by the number of
    // distinct ids ON THIS PAGE, and `limit` clamps to 2000 (deliberately above
    // PostgREST's 1000-row `[api] max_rows` ceiling, see the param doc) — so a
    // large page can ask for more than 1000 rows here and PostgREST would
    // silently return the first 1000. The rows past the cut would render with
    // no route and no receipt/PO attribution, which is the SAME defect (a
    // widened query hitting the 1000-row cap and erasing PO attribution) that
    // got the first attempt at this feature reverted. Batching (100 ids per
    // request, each batch paged) is preferred over lowering the route's limit
    // because the limit's whole purpose is "give me this busy item's entire
    // ledger in one read".
    //
    // The four lookups are independent, so they run TOGETHER (they used to run
    // one after another). Each degrades on its own to an empty map, reported:
    // the movement still renders, just without that label.
    //
    // post_receipt_v2 (mig 0190) stores receipts.id in stock_movements.notes
    // (the p_notes arg of adjust_stock), NOT reference_id — the same schema
    // quirk stagedWorklist documents. That is why receipt provenance is keyed
    // off `notes` here.
    const receiptIds = [
      ...new Set(
        raw
          .map((r) => ((r.notes as string | null) ?? '').trim())
          .filter((n) => UUID_RE.test(n)),
      ),
    ];
    type ReceiptMeta = {
      receiptNumber: string | null;
      status: string | null;
      poNumber: string | null;
      poStatus: string | null;
      reversedReceiptId: string | null;
      reversalReason: string | null;
    };
    const receiptMeta = new Map<string, ReceiptMeta>();

    // 5b. Some reasons stringify a RECORD'S UUID into the words a human reads:
    //     pre-0306 pick/cancel rows ('Order pick (order_request a0000060-…)',
    //     written before order_requests.order_number arrived in 0254) and the
    //     return rows the shipped RMA RPCs write to this day ('Return restock
    //     (return …)', 0153/0154/0197). The ledger is append-only so both are
    //     resolved at read time, not rewritten. Batched and org-scoped for
    //     exactly the reasons the lookups above are, and degrading to an
    //     empty map on error — historyNote then falls back to the bare "Order
    //     pick" / "Return restock" it has always rendered. Resolving BOTH here
    //     is what keeps this dialog and the Movements page saying the same
    //     words about the same event.
    const refLabelById = new Map<string, string>();
    const legacyRefIds = collectLegacyRefIdsByKind(
      raw.map((r) => ({ reason: (r.reason as string | null) ?? null })),
    );

    const ctx = this.ctx;
    /** One degradable lookup, batched: a failed batch costs only its own
     *  labels, and is reported. */
    const lookup = async <Row>(
      tag: string,
      ids: string[],
      build: (
        batch: string[],
      ) => (
        from: number,
        to: number,
      ) => PromiseLike<{ data: Row[] | null; error: { message: string } | null }>,
    ): Promise<Row[]> => {
      const perBatch = await mapIdBatches(ids, async (batch) => {
        try {
          return await fetchAllRows<Row>(build(batch));
        } catch (e) {
          reportDegradedRead(tag, e, { ids: batch.length });
          return [] as Row[];
        }
      });
      return perBatch.flat();
    };
    const [locs, receipts, orders, returns] = await Promise.all([
      // Graceful degradation: an unresolvable location renders no route rather
      // than hiding the movement (or leaking a raw uuid as a "name").
      lookup<{ id: string; name: string }>(
        'inventory.item_history.locations',
        locationIds,
        (batch) => (from, to) =>
          ctx.supabase
            .from('locations')
            .select('id, name')
            .eq('organization_id', ctx.organizationId)
            // in-list-bound: one mapIdBatches batch, handed in by lookup() above
            .in('id', batch)
            .order('id')
            .range(from, to),
      ),
      // The movement still renders, just without its receipt/PO provenance.
      lookup<Record<string, unknown>>(
        'inventory.item_history.receipts',
        receiptIds,
        (batch) => (from, to) =>
          ctx.supabase
            .from('receipts')
            .select(
              'id, receipt_number, status, reversed_receipt_id, reversal_reason, purchase_orders(po_number, status)',
            )
            .eq('organization_id', ctx.organizationId)
            // in-list-bound: one mapIdBatches batch, handed in by lookup() above
            .in('id', batch)
            .order('id')
            .range(from, to),
      ),
      lookup<{ id: string; order_number: number | null }>(
        'inventory.item_history.order_numbers',
        legacyRefIds.order_request,
        (batch) => (from, to) =>
          ctx.supabase
            .from('order_requests')
            .select('id, order_number')
            .eq('organization_id', ctx.organizationId)
            // in-list-bound: one mapIdBatches batch, handed in by lookup() above
            .in('id', batch)
            .order('id')
            .range(from, to),
      ),
      lookup<{ id: string; return_number: string | null }>(
        'inventory.item_history.return_numbers',
        legacyRefIds.return,
        (batch) => (from, to) =>
          ctx.supabase
            .from('returns')
            .select('id, return_number')
            .eq('organization_id', ctx.organizationId)
            // in-list-bound: one mapIdBatches batch, handed in by lookup() above
            .in('id', batch)
            .order('id')
            .range(from, to),
      ),
    ]);

    for (const l of locs) locationNames.set(l.id, l.name);
    for (const r of receipts) {
      const poField = r.purchase_orders as
        | { po_number?: string | null; status?: string | null }
        | Array<{ po_number?: string | null; status?: string | null }>
        | null;
      const po = Array.isArray(poField) ? (poField[0] ?? null) : poField;
      receiptMeta.set(r.id as string, {
        receiptNumber: (r.receipt_number as string | null) ?? null,
        status: (r.status as string | null) ?? null,
        poNumber: po?.po_number ?? null,
        poStatus: po?.status ?? null,
        reversedReceiptId: (r.reversed_receipt_id as string | null) ?? null,
        reversalReason: (r.reversal_reason as string | null) ?? null,
      });
    }
    for (const [id, label] of orderNumberLabels(orders)) refLabelById.set(id, label);
    for (const [id, label] of returnNumberLabels(returns)) refLabelById.set(id, label);

    // 6. Reversal pairing. `receipts.reversed_receipt_id` is the RECORDED link
    //    between an undo and what it undid — we read it rather than matching on
    //    the "-REV" suffix or on equal-and-opposite quantities, either of which
    //    would be a guess. Both halves write their own movement, so both
    //    receipts are normally already in `receiptMeta`; when the counterpart
    //    falls outside the loaded page we still state the ROLE (which comes
    //    from this receipt's own status) and simply omit the counterpart.
    const movementByReceiptId = new Map<string, string>();
    for (const r of raw) {
      const rid = ((r.notes as string | null) ?? '').trim();
      if (UUID_RE.test(rid) && !movementByReceiptId.has(rid)) {
        movementByReceiptId.set(rid, r.id as string);
      }
    }
    const reversalByOriginalId = new Map<string, string>();
    for (const [rid, meta] of receiptMeta) {
      if (meta.reversedReceiptId) reversalByOriginalId.set(meta.reversedReceiptId, rid);
    }

    const rows: ItemHistoryMovement[] = raw.map((r) => {
      const actorField = r.actor as
        | { id: string; full_name: string | null; email: string | null }
        | Array<{ id: string; full_name: string | null; email: string | null }>
        | null
        | undefined;
      const actorRaw = Array.isArray(actorField) ? (actorField[0] ?? null) : (actorField ?? null);
      // Rule 5: a row with no user_id was written by a trigger/system process.
      // It gets NO actor — never "System" dressed up as a person. The one
      // exception is a row whose marker records that its actor deleted their
      // account (0393): that was a person, shown as "Deleted user".
      const actorName = actorRaw
        ? (actorRaw.full_name?.trim() || actorRaw.email || null)
        : isDeletedPerson((r.user_id as string | null) ?? null, r.deleted_users, 'user_id')
          ? DELETED_USER_LABEL
          : null;
      // Only surface the email when it is a genuinely second fact.
      const actorEmail =
        actorRaw?.email && actorRaw.email !== actorName ? actorRaw.email : null;

      const rid = ((r.notes as string | null) ?? '').trim();
      const meta = UUID_RE.test(rid) ? (receiptMeta.get(rid) ?? null) : null;

      let reversal: ItemHistoryMovement['reversal'] = null;
      let reversalReason: string | null = null;
      if (meta?.status === 'reversal' && meta.reversedReceiptId) {
        const original = receiptMeta.get(meta.reversedReceiptId) ?? null;
        reversal = {
          role: 'reversal',
          counterpartMovementId: movementByReceiptId.get(meta.reversedReceiptId) ?? null,
          counterpartReceiptNumber: original?.receiptNumber ?? null,
        };
        // The typed reason lives on the REVERSING receipt.
        reversalReason = meta.reversalReason?.trim() || null;
      } else if (meta?.status === 'reversed') {
        const revId = reversalByOriginalId.get(rid) ?? null;
        const rev = revId ? (receiptMeta.get(revId) ?? null) : null;
        reversal = {
          role: 'reversed',
          counterpartMovementId: revId ? (movementByReceiptId.get(revId) ?? null) : null,
          counterpartReceiptNumber: rev?.receiptNumber ?? null,
        };
        reversalReason = rev?.reversalReason?.trim() || null;
      }

      return {
        id: r.id as string,
        at: r.created_at as string,
        movementType: r.movement_type as string,
        quantityChange: Number(r.quantity_change ?? 0),
        movedQuantity: r.moved_quantity === null || r.moved_quantity === undefined
          ? null
          : Number(r.moved_quantity),
        previousQuantity: Number(r.previous_quantity ?? 0),
        newQuantity: Number(r.new_quantity ?? 0),
        actorName,
        actorEmail,
        fromLocationName: r.from_location_id
          ? (locationNames.get(r.from_location_id as string) ?? null)
          : null,
        toLocationName: r.to_location_id
          ? (locationNames.get(r.to_location_id as string) ?? null)
          : null,
        note: historyNote(
          (r.reason as string | null) ?? null,
          (r.notes as string | null) ?? null,
          refLabelById,
          meta?.poNumber ?? null,
        ),
        receiptNumber: meta?.receiptNumber ?? null,
        receiptStatus: meta?.status ?? null,
        poNumber: meta?.poNumber ?? null,
        poStatus: meta?.poStatus ?? null,
        reversalReason,
        referenceType: (r.reference_type as string | null) ?? null,
        reversal,
      };
    });

    return {
      itemId: item.id,
      itemName: item.name,
      itemSku: item.sku,
      rows,
      total,
      limit,
      offset,
      hasMore,
    };
  }
}
