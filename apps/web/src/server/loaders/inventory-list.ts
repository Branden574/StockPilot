import 'server-only';

// Cached default-view loaders for /dashboard/inventory and /dashboard/books.
//
// WHY THIS LIVES OUTSIDE page.tsx (same rule as orders-new-catalog.ts,
// perf plan P3): `unstable_cache`'s implicit key includes a hash of the
// wrapped closure, so every edit to the module containing a cached
// loader rotates its cache key on deploy. Page files are edited
// constantly; this module must stay rarely-touched. Keep UI concerns
// out of this file.
//
// SECURITY CONTRACT (mirrors orders-new-catalog.ts):
//   • The permission perimeter lives in the PAGE, not here: the pages
//     call this loader only after requireOrgContext() succeeds, only
//     for manager-and-above roles (`isManagerOrAbove`), and only when
//     `can(ctx, 'items:read')` passes. These loaders trust their
//     arguments and never see cookies.
//   • For manager/admin/owner the list is org-uniform: warehouse
//     assignment scoping and viewer category restrictions only apply
//     to staff/viewer roles, which NEVER reach this loader (they take
//     the live RLS-scoped path). That role-class gate is this cache's
//     equivalent of the orders catalog's accessKey — only the 'ALL'
//     visibility variant is ever cached or served.
//   • The admin client (service role, RLS bypassed) is used inside the
//     cache so the cached value can't capture per-user cookies; every
//     query compensates with explicit `.eq('organization_id', …)` and
//     (when a warehouse filter is active) `.eq('warehouse_id', …)`.
//   • THROW-DON'T-CACHE (recurring bug pattern #6): any query error
//     throws, which skips the unstable_cache write. The page catches
//     and falls back to the live path for that request; the next
//     request retries.
//   • IMAGE URLS ARE NEVER MINTED IN HERE — cached rows carry storage
//     PATHS (+ raw lqip). ItemImagesService's per-path signed-URL
//     helper is itself an unstable_cache (25-day TTL, shared app-wide
//     by item detail pages, filtered live views, books rows). Next
//     BYPASSES nested unstable_cache READS inside an outer cached fn
//     but still WRITES the recomputed value back (unstable-cache.js
//     cacheNewResult fall-through), so signing inside this loader
//     would mint fresh URLs on every recompute (≤60s TTL + every
//     write invalidation + the 30-min cron) AND overwrite the shared
//     25-day per-path entries — rotating image URLs app-wide, busting
//     browser caches and re-paying the Vercel image-optimizer
//     re-encode per thumbnail. URLs are resolved per request AFTER
//     the cached payload is read — see resolveInventoryListImages.
//
// SUB-LOADER SPLIT (FILTERED-view reuse): the payload is computed by
// FOUR sibling top-level unstable_cache loaders sharing the same tag +
// TTL + security contract, composed OUTSIDE any cached fn (an
// unstable_cache nested inside another is a footgun: Next bypasses the
// nested READ but still writes the recompute back — recurring bug
// pattern #13):
//   • rows+placement   (org, warehouseKey, view)  'inventory-list-v7'
//     (page 1 + its placement; on Items under the instant cap page 1 is
//      PLANNED with the instant derivation, see loadInventoryRowsUncached)
//   • lookup tables    (org)                      'inventory-lookups-v2'
//   • valueOnHand      (org, warehouseKey, view)  'inventory-value-v1'
//   • trend buckets    (org)                      'inventory-trend-buckets-v2'
//   • INSTANT dataset  (org, warehouseKey, view)  'inventory-dataset-v3'
//     (full ≤INSTANT_MODE_MAX_ROWS row set for client-side instant mode;
//      over-cap views THROW a sentinel → wrapper returns null, uncached)
//     A view whose dataset is past SPLIT_ENTRY_BUDGET_BYTES (about 900 rows
//     of typical size; Next stores nothing over 2 MB) answers a marker from
//     this entry instead, and is stored in pieces under 'inventory-dataset-
//     piece-v1' (org, warehouseKey, view, count, index): the same tag and TTL,
//     each piece the rows whose id is in one slice of the uuid space, joined
//     in id order (services/lib/split-cache.ts).
// The default view (loadInventoryList) consumes all four. FILTERED
// views can't reuse rows/placement (they vary with searchParams) but —
// behind the SAME manager+ && items:read gate, see
// canUseSharedInventoryCaches — reuse the lookup tables and the
// org-wide trend buckets, so a filter navigation only pays for
// rows + placement + image resolution.
//   • Trend buckets are ORG-WIDE (every item's 14-day movement
//     aggregates), cold-filled by ONE SQL aggregate RPC
//     (inventory_trend_buckets, migration 0223 — service-role-only);
//     the per-row sparkline series are derived per request from
//     whatever rows the current filter surfaced, with the same shared
//     math getItemTrends uses (lib/item-trends.ts) — so any filtered
//     row set gets series identical to the live path's.
//   • valueOnHand is NOT reused on filtered views: InventoryService.
//     list()'s footer sum mirrors the active filters (q/cat/loc/charter/
//     stock/status/type), so the filtered figure must come from the live
//     rows call (which computes it in parallel — zero serial cost). The
//     cached figure serves only the default view, whose filters it
//     mirrors exactly.

import { refresh, unstable_cache } from 'next/cache';

import {
  inventoryDefaultLifecycle,
  inventoryViewPredicate,
  type DisplayGroupRef,
} from '@stockpilot/core';

import {
  can,
  isManagerOrAbove,
  type Permission,
  type RackHoldingLike,
  type Role,
} from '@stockpilot/core';

import {
  INSTANT_MODE_MAX_ROWS,
  planInstantFirstPage,
  type InstantFirstPage,
  type InstantModeRow,
} from '@/lib/inventory/instant-mode';
import { isSiteLocation } from '@/lib/locations/groups';
import { reportError } from '@/lib/error-reporter';
import { createAdminClient } from '@/lib/supabase/admin';
import { readAllTrendRows, TrendReadIncomplete } from '@/server/loaders/inventory-trend-read';
import { withContext, type ServiceContext } from '@/server/services/context';
import { ItemImagesService } from '@/server/services/item-images';
import {
  bucketsFromTrendAggregates,
  deriveItemTrend,
  TREND_WINDOW_DAYS,
  type ItemTrend,
  type ItemTrendBuckets,
  type TrendAggregateRow,
} from '@/server/services/lib/item-trends';
import {
  inventoryListTag,
  revalidateInventoryList,
} from '@/server/services/lib/inventory-list-cache';
import {
  cacheEntryBytes,
  claimHourlyLogSlot,
  tripCacheEntrySize,
} from '@/server/services/lib/cache-entry-size';
import {
  isPieceOverBudget,
  isSplitMarker,
  SPLIT_ENTRY_BUDGET_BYTES,
  SPLIT_PIECE_OVER_BUDGET,
  splitCountFor,
  uuidSlice,
  type SplitCount,
  type SplitMarker,
  type UuidSlice,
} from '@/server/services/lib/split-cache';
import { displayGroupFields, readDisplayGroupsForOrg } from '@/server/services/lib/display-groups';
import { fetchAllRowsByIds, rawErrorText } from '@/server/services/lib/fetch-by-ids';
import { LOOKUP_ROW_CEILING, reportLookupCeiling } from '@/server/services/lib/lookup-ceiling';
import { fetchAllRows } from '@/server/services/lib/paginate';

export type InventoryListView = 'items' | 'books';

/** Cache-key token for "no warehouse filter cookie" (managers see all). */
export const ALL_WAREHOUSES_KEY = 'all';

/**
 * Rows per page on the two list pages. MUST match `PAGE_SIZE` in
 * inventory/page.tsx and books/page.tsx — if a page changes its size it
 * must change here too or the cached default view will disagree with
 * page 2+ (the live path's fixed slices, and on Items the instant
 * derivation's group-aware pages, which the cached page 1 is planned with).
 */
const DEFAULT_VIEW_PAGE_SIZE = 30;

/** TTL matches the orders-new stock loader's staleness budget. */
const LIST_TTL_SEC = 60;

/* ---- cache tag + invalidation helper --------------------------------- */

// The tag and revalidateInventoryList live in a leaf module so the SERVICE
// write methods can invalidate without importing this loader (which imports
// services — a cycle). Re-exported so existing importers are unchanged.
// Stock writes invalidate inside the service (invalidateInventoryListAfterWrite);
// actions still call these for non-stock writes that change what the list
// renders (lookup-table CRUD, images). Mobile-app writes that go straight to
// Supabase can't call either — the 60s TTL bounds their staleness.
export { inventoryListTag, revalidateInventoryList };

/**
 * Server-action convenience wrapper: resolves the caller's org from the
 * request-cached context (free — the action already resolved it) and
 * invalidates its cached list views. NEVER throws — the write already
 * succeeded, and a failed invalidation only means up to 60s of
 * staleness, which must not turn a successful action into an error.
 *
 * Resolves true only when the tag really was invalidated. Inside a Server
 * Action, an invalidation is also what makes Next re-render the current page
 * into the action's response. (The realtime watcher uses
 * refreshInventoryViewForCurrentOrg below, which expires only where it can
 * matter.)
 */
export async function revalidateInventoryListForCurrentOrg(): Promise<boolean> {
  try {
    const { organizationId } = await withContext();
    revalidateInventoryList(organizationId);
    return true;
  } catch (err) {
    console.warn('[inventory-list] revalidate skipped:', err);
    return false;
  }
}

/** The two pages that read the org-shared list caches. */
export function isInventoryListView(view: unknown): view is InventoryListView {
  return view === 'items' || view === 'books';
}

/**
 * The realtime watcher's refresh (revalidateInventoryViewAction), called once
 * per change transaction by each visible tab. Re-renders the caller's page
 * into the action's response, and expires the organization's shared list
 * caches ONLY where that can matter: the tab is on Items or Books (`view`, the
 * one thing the client says) AND the caller may read those caches
 * (canUseSharedInventoryCaches: manager and above with items:read; nobody
 * else's page reads them). The organization is the session's (withContext),
 * never the client's.
 *
 * Why not always expire, as before: every write path that goes through this
 * server already expires the tag itself (invalidateInventoryListAfterWrite,
 * enforced by inventory-list-invalidation.guard.test.ts), the phone writes
 * stock through /api/v1, so the watcher's expiry only covers writes that
 * bypass the server (SQL, platform tooling). A staff tab, or any tab on
 * another page, expired a cache its page never reads, once per tab per event,
 * and the next manager on Items paid for the rebuild. A manager's Items or
 * Books tab keeps the expiry, so it is never left on data from before a write.
 *
 * Both branches re-render the page in the action's response, one round trip:
 * the list expiry (a tag expired with { expire: 0 }) and refresh() each set
 * workStore.pathWasRevalidated (next 16.4.3 revalidate.js, pinned by
 * revalidate-inventory-view.contract.test.ts). refresh() leaves every cache
 * alone.
 *
 * Resolves true when a re-render is coming, false when the context could not
 * be read (signed out, an authenticator code owed, a failed read): nothing
 * was marked, and the caller refreshes by itself. Never throws.
 */
export async function refreshInventoryViewForCurrentOrg(view: unknown): Promise<boolean> {
  try {
    const ctx = await withContext();
    if (isInventoryListView(view) && canUseSharedInventoryCaches(ctx)) {
      revalidateInventoryList(ctx.organizationId);
    } else {
      refresh();
    }
    return true;
  } catch (err) {
    console.warn('[inventory-list] realtime refresh skipped:', err);
    return false;
  }
}

/* ---- shared-cache eligibility gate ------------------------------------ */

/**
 * THE gate for every org-shared inventory cache read (default-view
 * payload on both pages AND the filtered views' lookup/trend reuse).
 * Centralized so the pages can't drift apart:
 *   • isManagerOrAbove — staff/viewer results are user-scoped
 *     (warehouse assignments / viewer category restrictions) and must
 *     never be served from, or into, an org-shared cache. They take
 *     the fully-live RLS-scoped path.
 *   • can(items:read) — honors configurable-permission revocations
 *     (a manager with items:read revoked must not read cached rows the
 *     way raw RLS rows would already be denied).
 * Takes the page's requireOrgContext() result (role + effective
 * permission set).
 */
export function canUseSharedInventoryCaches(ctx: {
  readonly role: Role;
  readonly permissions?: ReadonlySet<Permission>;
}): boolean {
  return isManagerOrAbove(ctx.role) && can(ctx, 'items:read');
}

/* ---- default-view detection ------------------------------------------ */

/** The searchParams shape shared by the Items and Books list pages. */
export interface InventoryListSearchParamsLike {
  q?: string;
  status?: string;
  stock?: string;
  type?: string;
  page?: string;
  sort?: string;
  cat?: string | string[];
  loc?: string | string[];
  charter?: string | string[];
  rack?: string;
  /** '1' = the "Expected" chip view (only items awaiting first receipt,
   *  migration 0277). Any presence bypasses the cached default view. */
  expected?: string;
  /** '1' = the Archived view's "Auto-archived only" chip (rows the zero-stock
   *  job archived). Any presence bypasses the cached default view. */
  auto?: string;
  /** A display group's id: show the page that draws its header (the "Show
   *  it" link after Group selected, B5). Any presence bypasses the cached
   *  default view. */
  group?: string | string[];
}

function hasIdFilter(value: string | string[] | undefined): boolean {
  if (!value) return false;
  return (Array.isArray(value) ? value : [value]).some(
    (v) => typeof v === 'string' && v.length > 0,
  );
}

/**
 * True only for the exact default view: page 1, default sort, no
 * search, no filters. Anything else — including malformed values the
 * live path would coerce back to a default — bypasses the cache and
 * takes today's live path, so the cache never has to reason about
 * coercion edge cases.
 */
export function isDefaultInventoryView(
  params: InventoryListSearchParamsLike,
  view: InventoryListView,
): boolean {
  // Whitespace-only q is still the default view — VERIFIED PARITY,
  // not an approximation: InventoryService.list() applies the search
  // filter only under `if (filters.q && filters.q.trim())` (main query
  // AND the value-footer sum query repeat the guard), so the live path
  // treats q='   ' as no filter at all. Same for rack below.
  if (typeof params.q === 'string' && params.q.trim()) return false;
  if (!isDefaultScalar(params.q)) return false;
  if (params.status !== undefined && params.status !== 'active') return false;
  if (params.stock !== undefined && params.stock !== '') return false;
  // The Books page has no type param (it hardcodes item_type='book');
  // Items defaults to 'product'.
  if (view === 'items' && params.type !== undefined && params.type !== 'product') return false;
  if (params.page !== undefined && params.page !== '1') return false;
  if (params.sort !== undefined && params.sort !== 'updated_desc') return false;
  // Any ?expected= presence (the Expected chip view, or garbage) takes
  // the live path — the cached default view only serves the unflagged set.
  if (params.expected !== undefined) return false;
  // Same for any ?auto= presence (the Archived view's "Auto-archived only"
  // chip, or garbage). With the Active status it is not a no-op: list() and
  // the table's own derivation narrow to auto-archived rows, and no active row
  // is one (the flag is cleared on restore), so the cached default page would
  // paint rows the table drops the moment it adopts the streamed dataset
  // (review 2026-10-05: the Active toggle used to carry ?auto=1 over).
  if (params.auto !== undefined) return false;
  // Same for any ?group= presence (B5): it asks for the page that draws a
  // display group's header, which the table's derivation turns to, so the
  // cached page 1 would paint first and then turn. Garbage too, so the cache
  // never has to reason about which values the derivation ignores.
  if (params.group !== undefined) return false;
  if (hasIdFilter(params.cat) || hasIdFilter(params.loc) || hasIdFilter(params.charter)) {
    return false;
  }
  // Whitespace-only rack = default view, same verified parity as q:
  // list() applies the rack filter only under
  // `if (filters.rack && filters.rack.trim())`.
  if (typeof params.rack === 'string' && params.rack.trim()) return false;
  return true;
}

/** Repeated params arrive as arrays at runtime — treat those as non-default. */
function isDefaultScalar(v: string | string[] | undefined): boolean {
  return v === undefined || typeof v === 'string';
}

/* ---- payload shape ---------------------------------------------------- */

/**
 * The columns shared by cached-payload rows and final table rows — the
 * same columns InventoryService.list() returns for the pages, plus the
 * derived placement fields. NOT byte-for-byte verbatim: see the
 * ITEM_SELECT_COLUMNS comment below for the one intentional omission
 * (reorder_quantity — no consumer of this loader reads it).
 */
interface InventoryListRowBase {
  id: string;
  sku: string;
  barcode: string | null;
  model_number: string | null;
  name: string;
  description: string | null;
  status: 'active' | 'archived' | 'discontinued';
  quantity_on_hand: number;
  reorder_point: number;
  unit_cost: number;
  retail_price: number;
  category_id: string | null;
  supplier_id: string | null;
  primary_location_id: string | null;
  warehouse_id: string | null;
  charter_id: string | null;
  tracking_type: 'none' | 'lot' | 'serial' | 'serial_optional';
  item_type: 'product' | 'book' | 'asset' | 'consumable';
  /** True only when the SYSTEM auto-archived this item on zero stock
   *  (migration 0266) — backs the Archived view's "Auto-archived"
   *  badge + filter chip. */
  auto_archived: boolean;
  /** True while an item auto-created from an inbound PO has never
   *  received any stock (migration 0277). Default views exclude these
   *  rows; the instant dataset carries them (with this flag) so the
   *  client-side "Expected" chip view + count derive locally. */
  awaiting_first_receipt: boolean;
  custom_fields: Record<string, unknown> | null;
  /** Sports (0298). NULL for every ungrouped item, which is every item in
   *  every org until an opt-in link is made — no heuristic backfill writes
   *  these. Carried on the list row so a grouped view can badge variants
   *  without a second round trip. */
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
  placed_racks: string[];
  /** Count of DISTINCT rack/crate item_stock_levels HOLDINGS (by
   *  location_id, qty>0) — NOT the same as placed_racks.length, which
   *  dedupes by rack NAME and so collapses same-named racks in different
   *  warehouses (e.g. two "1-A"s) down to one entry. Mirrors the
   *  server's rackHoldingsByItem grouping in placeItemsOntoRackByName
   *  (InventoryService) — the bulk Set-rack split warning must agree
   *  with this count exactly, not with placed_racks. */
  rackHoldingsCount: number;
  /**
   * Group selected (0400): the record's explicit display group, read from
   * item_display_group_members next to the rows (never a column of
   * inventory_items). Null when the record is in no group. The name and
   * version are decoration (a header says "Group" without a name); the id
   * alone decides the grouping (core display-units.ts).
   */
  display_group_id: string | null;
  display_group_name: string | null;
  display_group_version: number | null;
  /** The same holdings as `placed_racks`, but carrying QUANTITY and
   *  `locations.kind`, deduped by location_id like rackHoldingsCount. The
   *  input `resolvePlacement` needs — `placed_racks` is names only, so no
   *  consumer of it can tell a crate from a rack and every one of them keeps
   *  printing the rack a position-less put-away left behind (mig 0335). */
  placed_holdings: RackHoldingLike[];
}

/**
 * One CACHED row: primary-image storage PATHS + raw lqip, never URLs.
 * URL resolution happens per request via resolveInventoryListImages
 * (see the header note on nested unstable_cache clobbering).
 */
export interface InventoryListCachedRow extends InventoryListRowBase {
  image_storage_path: string | null;
  image_thumb_path: string | null;
  image_lqip: string | null;
}

/**
 * One RENDERED row — what the table components receive. Shape-identical
 * between the cached branch (resolveInventoryListImages output) and
 * the live branch (InventoryService.list rows merged with
 * primaryImagesWithThumbsForItems in the pages).
 */
export interface InventoryListItemRow extends InventoryListRowBase {
  image_url: string | null;
  image_thumb_url: string | null;
  image_lqip: string | null;
}

export interface InventoryPlacementLine {
  locationId: string;
  label: string;
  kind: string;
  quantity: number;
}

/**
 * The five filter-independent lookup tables the list pages' toolbars
 * need. Shapes match what the pages' live branch maps the services'
 * rows into — the cached and live filtered views must stay
 * shape-identical (asserted in inventory-list.test.ts).
 */
export interface InventoryListLookups {
  categories: Array<{ id: string; name: string; color: string | null }>;
  locations: Array<{ id: string; name: string }>;
  suppliers: Array<{ id: string; name: string }>;
  tags: Array<{ id: string; name: string; color: string | null }>;
  charters: Array<{ id: string; name: string; code: string | null }>;
  /** The archived and inactive charters, by name, for the Charter cell only
   *  (B97): a record tagged to one was called "Generic". Never offered in the
   *  Charter filter, which lists `charters`. */
  unlistedCharters: Array<{
    id: string;
    name: string;
    code: string | null;
    status: 'inactive' | 'archived';
  }>;
}

export interface InventoryListPayload extends InventoryListLookups {
  items: InventoryListCachedRow[];
  total: number;
  valueOnHand: number;
  /** Serialized trend series (Maps don't survive the data cache). */
  trends: Record<string, ItemTrend>;
  /** Serialized placementBreakdown — one line per non-empty holding. */
  placement: Record<string, InventoryPlacementLine[]>;
  /** Count of ACTIVE items awaiting first receipt for this view — the
   *  badge on the "Expected" chip (mirrors InventoryService.
   *  countExpected; the 0277 partial index makes it ~free). */
  expectedCount: number;
  /**
   * Items view at or under INSTANT_MODE_MAX_ROWS: `items` IS page 1 of the
   * instant-mode derivation (group-aware, so it can hold more or fewer than
   * 30 rows) and this carries what the table prints for it ("Page 1 of N",
   * "Showing 1–N", "N items · M SKUs · K rows"), planned at fill time with the table's
   * own functions. The page hands it to the table while the full dataset
   * streams in, so the first paint is the page instant mode settles on.
   * null = Books, or a view over the cap: those stay in server mode, and
   * `items` is today's fixed 30-row slice.
   */
  firstPage: InstantFirstPage | null;
}

/** The filter-dependent slice cached per (org, warehouseKey, view). */
interface InventoryListRowsPayload {
  items: InventoryListCachedRow[];
  total: number;
  placement: Record<string, InventoryPlacementLine[]>;
  /** See InventoryListPayload.expectedCount. */
  expectedCount: number;
  /** See InventoryListPayload.firstPage. */
  firstPage: InstantFirstPage | null;
}

/* ---- loader (composition) ---------------------------------------------- */

/**
 * Cached default-view list payload, composed from the four sibling
 * cached sub-loaders IN PARALLEL and OUTSIDE any cached fn (never nest
 * unstable_cache — pattern #13). Rows/value key = (organizationId,
 * warehouseKey, view); lookups/buckets key = (organizationId). All four
 * share tag = inventoryListTag(organizationId) so every write path
 * invalidates an org's variants at once. Each unstable_cache wrapper is
 * created per call because tags must carry the org id — the implicit
 * key (fn source + explicit keyParts + args) is identical across calls,
 * so entries are shared normally.
 *
 * Trend series are derived per request from the cached org-wide buckets
 * + the cached rows' quantities (same shared math as getItemTrends), so
 * the sparkline endpoint always equals the row's on-hand column.
 */
export async function loadInventoryList(
  organizationId: string,
  warehouseKey: string,
  view: InventoryListView,
): Promise<InventoryListPayload> {
  const [rows, lookups, valueOnHand, buckets] = await Promise.all([
    loadInventoryRows(organizationId, warehouseKey, view),
    loadInventoryLookups(organizationId),
    loadInventoryValueOnHand(organizationId, warehouseKey, view),
    loadInventoryTrendBuckets(organizationId),
  ]);

  const trends: InventoryListPayload['trends'] = {};
  for (const r of rows.items) {
    trends[r.id] = deriveItemTrend(Number(r.quantity_on_hand), buckets[r.id]);
  }

  return {
    items: rows.items,
    total: rows.total,
    valueOnHand,
    ...lookups,
    trends,
    placement: rows.placement,
    expectedCount: rows.expectedCount,
    firstPage: rows.firstPage,
  };
}

/**
 * F11-3 tripwire for the four large entries below (rows, dataset, lookups and
 * trend buckets). Next stores no unstable_cache entry over 2 MB and says
 * nothing; each uncached body hands its answer through here on a recompute (a
 * hit never runs it), and past 75 % of the limit a warning goes to the error
 * reporter, once an hour per entry, organization and warehouse. The answer is
 * returned as it came: no cache key, TTL or tag is touched. `warehouseKey` is
 * null for the entries that are per organization.
 */
function watchEntrySize<T>(
  entry: string,
  value: T,
  organizationId: string,
  warehouseKey: string | null,
  count: number,
): T {
  const bytes = cacheEntryBytes(value);
  void tripCacheEntrySize({
    entry,
    bytes,
    organizationId,
    warehouseId: warehouseKey,
    count,
  });
  return value;
}

/** Cached rows + placement for the exact default view. */
async function loadInventoryRows(
  organizationId: string,
  warehouseKey: string,
  view: InventoryListView,
): Promise<InventoryListRowsPayload> {
  // v6: on the Items view `items` is now page 1 of the GROUP-AWARE instant
  // derivation (a family is never cut, so it can hold more or fewer than 30
  // rows) and the payload gained `firstPage`; a stale v5 entry would paint
  // the old fixed 30-row slice, which is the first-paint flash this fixed.
  // (v5: the row shape gained the five variant columns. v4: rows EXCLUDE items
  //  awaiting first receipt (0277) + expectedCount. v3: rows+placement split
  //  out of the bundled v2 payload.) One-time cold recompute per org — the
  // */30 prewarm cron covers hot orgs.
  // v7 (Group selected, 0400): rows carry display_group_id/name/version and
  // page 1 is planned with explicit display groups as units (a stale v6 entry
  // would plan page 1 without them and reshuffle under the dataset).
  const cached = unstable_cache(loadInventoryRowsUncached, ['inventory-list-v7'], {
    revalidate: LIST_TTL_SEC,
    tags: [inventoryListTag(organizationId)],
  });
  return cached(organizationId, warehouseKey, view);
}

/**
 * Read-only synthetic context so resolveInventoryListImages can reuse
 * the 25-day per-path signed-URL cache in ItemImagesService (outside
 * the cache, per request) without re-deriving it. Same construction as
 * the cron routes' system contexts. NEVER pass this to a write method —
 * it carries the service role client.
 */
function adminReadContext(organizationId: string): ServiceContext {
  return {
    organizationId,
    userId: 'inventory-list-loader',
    role: 'owner',
    supabase: createAdminClient() as unknown as ServiceContext['supabase'],
    mfaRequired: false,
    mfaSatisfied: true,
    enabledModules: new Set(),
  };
}

// Copy of InventoryService.list()'s select list so cached rows carry
// exactly the columns the live path ships — WITH ONE DELIBERATE OMISSION:
// InventoryService.list() also selects `reorder_quantity` (added by
// fix(inventory): stop exporting a reorder quantity that is always zero,
// solely to unblock the export builder's "Reorder quantity" column). This
// loader's only consumer is the default inventory/books list view
// (InventoryListRowBase below → inventory-table.tsx), which has no
// "Reorder quantity" column and reads no such field. This is a hot,
// 60s-cached, do-not-regress list path (perf memory), so an unused column
// is left off on purpose rather than copied in "to stay verbatim" — every
// other column here IS a byte-for-byte match. Add reorder_quantity here
// ONLY when a real consumer of loadInventoryList needs it, and update
// InventoryListRowBase + the comment above it at the same time.
const ITEM_SELECT_COLUMNS =
  'id, sku, barcode, model_number, name, description, status, quantity_on_hand, reorder_point, unit_cost, retail_price, category_id, supplier_id, primary_location_id, warehouse_id, charter_id, tracking_type, item_type, is_rental, auto_archived, awaiting_first_receipt, custom_fields, group_id, variant_size, variant_size_system, jersey_number, variant_key, created_at, updated_at, created_by, updated_by';

/** PostgREST answers at most this many rows per request (`[api] max_rows`). */
const POSTGREST_MAX_ROWS = 1000;

/** The view-constant filters every default-view query carries. */
interface ViewScope {
  admin: ReturnType<typeof createAdminClient>;
  organizationId: string;
  itemType: ReturnType<typeof inventoryViewPredicate>['itemType'];
  isRental: boolean;
  warehouseId: string | null;
}

/**
 * One row of the narrow whole-view read: exactly the columns the page-1 plan
 * reads (the default URL state of deriveInstantView: lifecycle, the sort key,
 * and the unit keys runAwarePages groups by), plus the item's holdings with
 * stock, embedded only to be COUNTED (the footer's "rows").
 */
interface ViewKeyRow {
  id: string;
  sku: string;
  name: string;
  group_id: string | null;
  status: 'active' | 'archived' | 'discontinued';
  awaiting_first_receipt: boolean;
  updated_at: string;
  item_stock_levels: Array<{ quantity: number }> | null;
}

/**
 * The default view's rows (active, not awaiting first receipt) — the same
 * predicate as the shared lifecycle rule and as filterInstantRows' default
 * state. Over the instant cap and on Books this picks today's fixed slice.
 */
function isDefaultViewKey(k: ViewKeyRow): boolean {
  return (
    k.status === inventoryDefaultLifecycle.status &&
    k.awaiting_first_receipt === inventoryDefaultLifecycle.awaitingFirstReceipt
  );
}

/** Holding lines an item renders as (one per holding with stock). */
function holdingLinesOf(k: ViewKeyRow): number {
  let n = 0;
  for (const l of k.item_stock_levels ?? []) if (Number(l.quantity) > 0) n++;
  return n;
}

/**
 * A key row as the derivation's input. The default URL state reads only the
 * columns the narrow read carries (inventory-list.first-page.test.ts proves
 * page 1 does not move when every other column changes); the rest are neutral.
 */
function toPlanRow(
  k: ViewKeyRow,
  displayGroups: ReadonlyMap<string, DisplayGroupRef>,
): InstantModeRow {
  return {
    id: k.id,
    sku: k.sku,
    name: k.name,
    group_id: k.group_id,
    // Group selected (0400): explicit groups are units of the plan too.
    display_group_id: displayGroups.get(k.id)?.id ?? null,
    status: k.status,
    awaiting_first_receipt: k.awaiting_first_receipt,
    updated_at: k.updated_at,
    quantity_on_hand: 0,
    reorder_point: 0,
    unit_cost: 0,
    category_id: null,
    primary_location_id: null,
    charter_id: null,
  };
}

/**
 * WAVE 1 of the default-view fill: EVERY row of the view (all statuses, the
 * population the instant dataset carries), narrowly, in the default order
 * (newest first, id tiebreak), so its leading rows are also the fixed slice.
 *
 * One request for a view of up to 1,000 rows, which is every view today (ACE
 * Items: 460). 1,001-2,000 rows takes a second, serial request; a write
 * between the two can shift the window, so a short or repeated read THROWS
 * (nothing half-read is cached; the next request reads again). Over the
 * instant cap it stops at the first 1,000 (`complete: false`): those rows
 * still hold the fixed slice, and the counts come from wave 2.
 */
async function readViewKeys(
  scope: ViewScope,
): Promise<{ keys: ViewKeyRow[]; viewRows: number; complete: boolean }> {
  const page = (from: number, to: number, withCount: boolean) => {
    let q = scope.admin
      .from('inventory_items')
      .select(
        'id, sku, name, group_id, status, awaiting_first_receipt, updated_at, item_stock_levels(quantity)',
        withCount ? { count: 'exact' } : undefined,
      )
      .eq('organization_id', scope.organizationId)
      .is('deleted_at', null)
      .eq('item_type', scope.itemType)
      .eq('is_rental', scope.isRental)
      // Filters on the EMBEDDED holdings narrow the holdings, never the items:
      // the rows with stock, filed under this org — what the placement read
      // in wave 2 and the instant dataset's own holdings read keep.
      .gt('item_stock_levels.quantity', 0)
      .eq('item_stock_levels.organization_id', scope.organizationId);
    if (scope.warehouseId) q = q.eq('warehouse_id', scope.warehouseId);
    return q
      .order('updated_at', { ascending: false })
      .order('id', { ascending: true })
      .range(from, to) as unknown as PromiseLike<{
      data: ViewKeyRow[] | null;
      error: { message: string } | null;
      count: number | null;
    }>;
  };

  const first = await page(0, POSTGREST_MAX_ROWS - 1, true);
  if (first.error) throw new Error(`inventory-list view keys query failed: ${first.error.message}`);
  const keys = first.data ?? [];
  const viewRows = first.count ?? keys.length;
  if (viewRows > INSTANT_MODE_MAX_ROWS) return { keys, viewRows, complete: false };

  // The rest of a view the first response could not hold, from where it
  // stopped (so a server whose max_rows is below 1,000 still reads it all).
  const seen = new Set(keys.map((k) => k.id));
  while (keys.length < viewRows) {
    const rest = await page(keys.length, INSTANT_MODE_MAX_ROWS - 1, false);
    if (rest.error) throw new Error(`inventory-list view keys query failed: ${rest.error.message}`);
    const before = keys.length;
    for (const k of rest.data ?? []) {
      if (seen.has(k.id)) continue;
      seen.add(k.id);
      keys.push(k);
    }
    if (keys.length === before) break;
  }
  if (keys.length !== viewRows) {
    throw new Error(
      `inventory-list view changed between key reads (${keys.length} of ${viewRows})`,
    );
  }
  return { keys, viewRows, complete: true };
}

/** Page 1 of the cached default view, decided from wave 1 alone (pure CPU). */
interface PageOnePlan {
  /** The page's item ids, in page order. */
  ids: string[];
  /** Default-view item rows; null = count it in wave 2 (keys incomplete). */
  total: number | null;
  /** The Expected chip's count; null = count it in wave 2. */
  expectedCount: number | null;
  firstPage: InstantFirstPage | null;
}

function planPageOne(
  view: InventoryListView,
  read: { keys: ViewKeyRow[]; complete: boolean },
  displayGroups: ReadonlyMap<string, DisplayGroupRef> = new Map(),
): PageOnePlan {
  if (!read.complete) {
    // Over the instant cap: no dataset ever streams, the view stays in server
    // mode, and its pages 2+ come from the live path's fixed offsets, so page
    // 1 must be today's fixed slice. The first 1,000 rows of the view in the
    // default order hold the first 30 default rows of the whole view (the
    // caller re-reads in the rare case they hold fewer).
    const ids = read.keys
      .filter(isDefaultViewKey)
      .slice(0, DEFAULT_VIEW_PAGE_SIZE)
      .map((k) => k.id);
    return { ids, total: null, expectedCount: null, firstPage: null };
  }
  // Mirrors InventoryService.countExpected: flagged rows across lifecycles.
  const expectedCount = read.keys.filter((k) => k.awaiting_first_receipt === true).length;
  if (view === 'books') {
    // Books keep the fixed slice: their cached path only paints when the
    // dataset is unavailable, and then server mode (fixed offsets) is final.
    const defaults = read.keys.filter(isDefaultViewKey);
    return {
      ids: defaults.slice(0, DEFAULT_VIEW_PAGE_SIZE).map((k) => k.id),
      total: defaults.length,
      expectedCount,
      firstPage: null,
    };
  }
  // Items under the cap: page 1 of the instant derivation itself, so the
  // first paint is the page the table settles on once the dataset lands.
  const lines = new Map(read.keys.map((k) => [k.id, holdingLinesOf(k)]));
  const { view: derived, firstPage } = planInstantFirstPage(
    read.keys.map((k) => toPlanRow(k, displayGroups)),
    (id) => lines.get(id) ?? 0,
    DEFAULT_VIEW_PAGE_SIZE,
  );
  return {
    ids: derived.pageItems.map((r) => r.id),
    total: derived.total,
    expectedCount,
    firstPage,
  };
}

/** A HEAD count over the view (the over-cap path's totals). */
async function countViewRows(scope: ViewScope, which: 'default' | 'expected'): Promise<number> {
  let q = scope.admin
    .from('inventory_items')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', scope.organizationId)
    .is('deleted_at', null)
    .eq('item_type', scope.itemType)
    .eq('is_rental', scope.isRental);
  q =
    which === 'default'
      ? q
          .eq('status', inventoryDefaultLifecycle.status)
          .eq('awaiting_first_receipt', inventoryDefaultLifecycle.awaitingFirstReceipt)
      : // The Expected chip spans lifecycles (InventoryService.countExpected).
        q.eq('awaiting_first_receipt', true);
  if (scope.warehouseId) q = q.eq('warehouse_id', scope.warehouseId);
  const { count, error } = await q;
  if (error) throw new Error(`inventory-list ${which} count query failed: ${error.message}`);
  return count ?? 0;
}

/**
 * The over-cap fixed slice when the view's first 1,000 rows hold fewer than
 * 30 default rows (a mass archive): today's query, ids only. One more round
 * trip, on that path alone.
 */
async function readFixedSliceIds(scope: ViewScope): Promise<string[]> {
  let q = scope.admin
    .from('inventory_items')
    .select('id')
    .eq('organization_id', scope.organizationId)
    .is('deleted_at', null)
    .eq('status', inventoryDefaultLifecycle.status)
    .eq('item_type', scope.itemType)
    .eq('is_rental', scope.isRental)
    .eq('awaiting_first_receipt', inventoryDefaultLifecycle.awaitingFirstReceipt);
  if (scope.warehouseId) q = q.eq('warehouse_id', scope.warehouseId);
  const { data, error } = await q
    .order('updated_at', { ascending: false })
    .order('id', { ascending: true })
    .range(0, DEFAULT_VIEW_PAGE_SIZE - 1);
  if (error) throw new Error(`inventory-list fixed slice query failed: ${error.message}`);
  return (data ?? []).map((r) => r.id as string);
}

/**
 * The cached default view, in TWO waves of requests (as before this change):
 *   1. every row of the view, narrowly (readViewKeys);
 *      then page 1 is decided in memory (planPageOne): on Items under the cap
 *      it is page 1 of the instant derivation, planned with the table's own
 *      functions, so the first paint already IS the page instant mode settles
 *      on once the streamed dataset lands (owner bug 2026-10-05: the old
 *      fixed 30-row slice re-shuffled into a different page half a second
 *      after a refresh);
 *   2. the page's full columns, holdings and photos, by id, with the same
 *      query shapes the instant dataset loader uses, so the two loaders hand
 *      the table identical rows.
 */
async function loadInventoryRowsUncached(
  organizationId: string,
  warehouseKey: string,
  view: InventoryListView,
): Promise<InventoryListRowsPayload> {
  const admin = createAdminClient();
  // The SAME definition mobile's tabs use (@stockpilot/core): products or
  // books, never rentals. Restated in neither place.
  const { itemType, isRental } = inventoryViewPredicate(view);
  const warehouseId = warehouseKey === ALL_WAREHOUSES_KEY ? null : warehouseKey;
  const scope: ViewScope = { admin, organizationId, itemType, isRental, warehouseId };

  // Wave 1, then the plan. Throw on ANY read error so a failed pass is never
  // cached (the page falls back to the live path for this request). The
  // organization's display group memberships (Group selected, 0400) are read
  // in the same wave: the plan pages explicit groups as units.
  const [read, displayGroups] = await Promise.all([
    readViewKeys(scope),
    readDisplayGroupsForOrg(admin, organizationId),
  ]);
  const plan = planPageOne(view, read, displayGroups);
  const ids =
    !read.complete && plan.ids.length < DEFAULT_VIEW_PAGE_SIZE
      ? await readFixedSliceIds(scope)
      : plan.ids;

  // Wave 2: the page's own rows, holdings and photos — independent of each
  // other, all keyed on the page's ids, batched by fetchAllRowsByIds (page 1
  // is at most max(30, the largest family) ids, so normally one batch each).
  // An over-cap view also counts its totals here, in the same wave.
  const byIds = { concurrency: DATASET_ID_BATCH_CONCURRENCY };
  const [rawRows, levels, imageRows, total, expectedCount] = await Promise.all([
    fetchAllRowsByIds<RawItemRow>(
      ids,
      (batch) => (from, to) => {
        let q = admin
          .from('inventory_items')
          .select(ITEM_SELECT_COLUMNS)
          .eq('organization_id', organizationId)
          .is('deleted_at', null)
          .eq('item_type', itemType)
          .eq('is_rental', isRental)
          .in('id', batch);
        if (warehouseId) q = q.eq('warehouse_id', warehouseId);
        return q.order('id', { ascending: true }).range(from, to) as unknown as PromiseLike<{
          data: RawItemRow[] | null;
          error: { message: string } | null;
        }>;
      },
      byIds,
    ),
    fetchAllRowsByIds<HoldingLevelRow>(
      ids,
      (batch) => (from, to) =>
        admin
          .from('item_stock_levels')
          .select('item_id, location_id, quantity, locations!inner(name, kind, type)')
          .eq('organization_id', organizationId)
          .in('item_id', batch)
          .gt('quantity', 0)
          .order('id', { ascending: true })
          // The to-one `locations` embed types as an array in generated
          // PostgREST types but is a single object at runtime.
          .range(from, to) as unknown as PromiseLike<{
          data: HoldingLevelRow[] | null;
          error: { message: string } | null;
        }>,
      byIds,
    ),
    fetchAllRowsByIds<PrimaryImageRow>(
      ids,
      (batch) => (from, to) =>
        admin
          .from('item_images')
          .select('item_id, storage_path, thumb_path, lqip, is_primary, sort_order')
          .eq('organization_id', organizationId)
          .in('item_id', batch)
          // Same pick order as the dataset loader (primary first, then
          // sort_order, id tiebreak), so both pick the same photo.
          .order('is_primary', { ascending: false })
          .order('sort_order', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to) as unknown as PromiseLike<{
          data: PrimaryImageRow[] | null;
          error: { message: string } | null;
        }>,
      byIds,
    ),
    plan.total ?? countViewRows(scope, 'default'),
    plan.expectedCount ?? countViewRows(scope, 'expected'),
  ]);

  // Page order (the batched read returns id order), and nothing but the page.
  const rowById = new Map(rawRows.map((r) => [r.id, r]));
  const pageRows = ids.flatMap((id) => {
    const r = rowById.get(id);
    return r ? [r] : [];
  });
  const onPage = new Set(ids);
  const { items, placement } = assembleInventoryRows(
    pageRows,
    levels.filter((l) => onPage.has(l.item_id)),
    imageRows.filter((img) => onPage.has(img.item_id)),
    displayGroups,
  );

  return watchEntrySize(
    'items_list_rows',
    {
      items,
      total,
      placement,
      expectedCount,
      // "Showing 1–N" counts the rows this payload really carries.
      firstPage: plan.firstPage ? { ...plan.firstPage, pageItemCount: items.length } : null,
    },
    organizationId,
    warehouseKey,
    items.length,
  );
}

/** A main-query row before the derived placement/image fields land. */
type RawItemRow = Omit<
  InventoryListCachedRow,
  | 'staged_quantity'
  | 'unplaced_quantity'
  | 'placed_quantity'
  | 'placed_racks'
  | 'rackHoldingsCount'
  | 'image_storage_path'
  | 'image_thumb_path'
  | 'image_lqip'
  | 'display_group_id'
  | 'display_group_name'
  | 'display_group_version'
>;

interface HoldingLevelRow {
  item_id: string;
  location_id: string;
  quantity: number;
  /** `type` separates the warehouse's own building SITE from other NULL-kind
   *  places (shelves, bins, rooms, vehicles) — see the placement lines below. */
  locations: { name: string; kind: string | null; type?: string | null };
}

interface PrimaryImageRow {
  item_id: string;
  storage_path: string;
  thumb_path: string | null;
  lqip: string | null;
}

/**
 * The SHARED row-building tail for the paged rows loader AND the
 * instant-mode dataset loader: holdings scan (staged/unplaced/
 * placed_racks + placement lines) and primary-image pick, then the final
 * cached-row mapping. Extracted (not duplicated) so the two loaders'
 * rows can never drift in shape or math. Inputs must already be scoped
 * to the caller's item set; `imageRows` must arrive ordered
 * is_primary DESC, sort_order ASC (first row per item wins — same pick
 * as primaryImagesWithThumbsForItems).
 */
function assembleInventoryRows(
  rows: RawItemRow[],
  levels: HoldingLevelRow[],
  imageRows: PrimaryImageRow[],
  displayGroups: ReadonlyMap<string, DisplayGroupRef> = new Map(),
): { items: InventoryListCachedRow[]; placement: Record<string, InventoryPlacementLine[]> } {
  // ONE holdings pass feeds both derivations the live path computes
  // separately (list()'s staged/unplaced/placed_racks scan and
  // placementBreakdown()) — identical inputs, identical outputs.
  const stagedByItem = new Map<string, number>();
  const unplacedByItem = new Map<string, number>();
  const placedRacksByItem = new Map<string, string[]>();
  // Distinct rack/crate HOLDINGS per item, keyed by location_id (never
  // name) — see the rackHoldingsCount field doc on InventoryListRowBase.
  // A rack named "1-A" in two different warehouses is ONE entry in
  // placedRacksByItem (name-deduped, for display) but TWO here.
  const rackHoldingsByItem = new Map<string, Set<string>>();
  // Kind-carrying holdings — see the field doc on InventoryListRowBase. Keyed
  // by location_id so this matches rackHoldingsCount's grouping, not
  // placed_racks' name-dedupe.
  const placedHoldingsByItem = new Map<string, Map<string, RackHoldingLike>>();
  const placement: Record<string, InventoryPlacementLine[]> = {};
  for (const lvl of levels) {
    // Row-summary math uses the RAW kind — identical to the live
    // list() scan in InventoryService, where a NULL locations.kind
    // counts toward neither staged, unplaced, nor placed_racks.
    const rawKind = lvl.locations?.kind;
    const qty = Number(lvl.quantity);
    if (rawKind === 'staging') {
      stagedByItem.set(lvl.item_id, (stagedByItem.get(lvl.item_id) ?? 0) + qty);
    } else if (rawKind === 'unplaced') {
      unplacedByItem.set(lvl.item_id, (unplacedByItem.get(lvl.item_id) ?? 0) + qty);
    } else if (rawKind === 'rack' || rawKind === 'crate') {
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
        quantity: (prior?.quantity ?? 0) + qty,
        kind: rawKind,
      });
      placedHoldingsByItem.set(lvl.item_id, byLoc);
    }
    // The placement LINES coalesce a NULL kind to 'site' — mirroring
    // InventoryService.placementBreakdown, the OTHER copy of this decision
    // (this loader serves the cached default view, the service serves every
    // filtered/live view; whichever answered decided what the page said).
    //
    // A NULL `locations.kind` IS the Site encoding — 0292/0331 and
    // reference_locations_kind_null_is_a_site: Site rows are created without a
    // kind and are NEVER backfilled (ACE's Warehouse A holds hundreds of units that
    // way; most of Demo Co's active locations are NULL-kind). Coalescing NULL
    // to 'unplaced' printed the word "Unplaced" for stock the SAME row's
    // summary counts as PLACED (the branch above adds a NULL-kind holding to
    // neither staged nor unplaced), and anything keyed on kind === 'unplaced'
    // — the amber "awaiting put-away" chip — fired on stock that was correctly
    // recorded. A manager then "fixes" it by moving stock that never needed
    // moving. 'site' is its own kind, labelled with the location's real name
    // and ranked with the racks below.
    //
    // Pattern #26: the sibling is InventoryService.placementBreakdown — change
    // one and inventory-list.test.ts's line-for-line parity guard fails.
    // 2026-09-24: a NULL kind is the Site encoding, but only the warehouse's
    // own BUILDING row (type 'warehouse', e.g. "Warehouse A") is "the site" a picker
    // cannot walk to. Shelves, bins, rooms, vehicles and job sites are also
    // stored with a NULL kind and ARE places: they keep printing their name
    // (kind 'location'). Only 'site' reads "No rack" in the Items table.
    const kind = rawKind ?? (lvl.locations?.type === 'warehouse' ? 'site' : 'location');
    const label =
      kind === 'staging' ? 'Staging' : kind === 'unplaced' ? 'Unplaced' : lvl.locations.name;
    (placement[lvl.item_id] ??= []).push({
      locationId: lvl.location_id,
      label,
      kind,
      quantity: qty,
    });
  }
  // Same ordering as placementBreakdown: racks/crates/SITES A→Z (rank 0),
  // then Staging, then Unplaced.
  const rank = (k: string) => (k === 'staging' ? 1 : k === 'unplaced' ? 2 : 0);
  for (const lines of Object.values(placement)) {
    lines.sort((a, b) => rank(a.kind) - rank(b.kind) || a.label.localeCompare(b.label));
  }

  // Primary image per item (is_primary DESC, sort_order ASC — first row
  // wins). PATHS ONLY — no URL is ever minted inside a cached fn
  // (see the header note: a nested signedUrls call would overwrite the
  // shared 25-day per-path entries on every recompute). URLs are
  // resolved per request by resolveInventoryListImages.
  const pickByItem = new Map<string, PrimaryImageRow>();
  for (const row of imageRows) {
    if (!pickByItem.has(row.item_id)) pickByItem.set(row.item_id, row);
  }

  const items: InventoryListCachedRow[] = rows.map((r) => {
    const img = pickByItem.get(r.id);
    const staged = stagedByItem.get(r.id) ?? 0;
    const unplaced = unplacedByItem.get(r.id) ?? 0;
    return {
      ...r,
      // Same math as derivePlacement(): staging + unplaced are both
      // "not yet put away", so neither counts as placed.
      staged_quantity: staged,
      unplaced_quantity: unplaced,
      placed_quantity: Math.max(0, Number(r.quantity_on_hand) - staged - unplaced),
      placed_racks: (placedRacksByItem.get(r.id) ?? []).sort((a, b) => a.localeCompare(b)),
      rackHoldingsCount: rackHoldingsByItem.get(r.id)?.size ?? 0,
      placed_holdings: [...(placedHoldingsByItem.get(r.id)?.values() ?? [])].sort((a, b) =>
        a.name.localeCompare(b.name),
      ),
      image_storage_path: img?.storage_path ?? null,
      image_thumb_path: img?.thumb_path ?? null,
      image_lqip: img?.lqip ?? null,
      ...displayGroupFields(displayGroups.get(r.id)),
    };
  });

  return { items, placement };
}

/* ---- instant-mode dataset loader --------------------------------------- */

/**
 * The FULL per-view dataset instant mode ships to the client: every
 * non-deleted, non-rental row of the view's item_type (ACTIVE, ARCHIVED
 * and DISCONTINUED — the status field rides along so the Active/Archived
 * tabs and ?status= deep links derive client-side), plus the placement
 * lines for the Items page's one-line-per-rack expansion. Rows are
 * shape-identical to the paged loader's (same assembleInventoryRows
 * tail), so the table renders either source interchangeably.
 */
export interface InventoryDatasetPayload {
  items: InventoryListCachedRow[];
  placement: Record<string, InventoryPlacementLine[]>;
}

/**
 * Sentinel THROWN (never returned) inside the cached fn when the view
 * exceeds INSTANT_MODE_MAX_ROWS. Throwing is load-bearing: it rides the
 * existing throw-don't-cache short-circuit, so "too large" — like every
 * other non-result — is never written to the data cache (recurring bug
 * pattern: never cache a null). The public wrapper translates it to the
 * `null` its callers switch on.
 */
const DATASET_TOO_LARGE = 'inventory-dataset: view exceeds INSTANT_MODE_MAX_ROWS';

function isDatasetTooLarge(err: unknown): boolean {
  return err instanceof Error && err.message === DATASET_TOO_LARGE;
}

/**
 * Cached instant-mode dataset for one (org, warehouseKey, view) — the
 * same key axes, org tag, 60s TTL, admin-read + explicit-org-filter
 * contract, and manager+/items:read page perimeter as the sibling
 * loaders above (see the header SECURITY CONTRACT; the pages gate with
 * canUseSharedInventoryCaches before calling this).
 *
 * Returns `null` — WITHOUT caching anything — when the view's row count
 * exceeds INSTANT_MODE_MAX_ROWS: callers fall back to server mode, and
 * the next request re-checks (a truncated or empty stand-in must never
 * be cached as if it were the full set). Real query errors still throw,
 * exactly like the other loaders, so the pages' catch → live-path
 * fallback keeps working.
 */
export async function loadInventoryDataset(
  organizationId: string,
  warehouseKey: string,
  view: InventoryListView,
): Promise<InventoryDatasetPayload | null> {
  // v2: rows now carry awaiting_first_receipt (migration 0277) — the
  // client derivation hides flagged rows by default and serves the
  // "Expected" chip view + count from them. Bumped so a stale v1 entry
  // (rows without the flag → phantoms would leak into the default view)
  // can't serve for a TTL post-deploy.
  // v3 (Group selected, 0400): rows carry display_group_id/name/version; a
  // stale v2 entry would page and render without explicit groups.
  // F11-3: the entry may now hold a SplitMarker instead of the payload (the
  // view is past the entry budget and is stored in pieces, below). A payload
  // is unchanged, so the key part stays v3; the wrapped function's text moved,
  // which rotates the key once on deploy.
  const options = { revalidate: LIST_TTL_SEC, tags: [inventoryListTag(organizationId)] };
  const cached = unstable_cache(loadInventoryDatasetUncached, ['inventory-dataset-v3'], options);
  let entry: InventoryDatasetPayload | SplitMarker;
  try {
    entry = await cached(organizationId, warehouseKey, view);
  } catch (err) {
    if (isDatasetTooLarge(err)) return null;
    throw err;
  }
  if (!isSplitMarker(entry)) return entry;

  // The view is stored in pieces: each piece is its own entry with the same
  // tag and time to live (one invalidation clears them all), read in parallel
  // and joined in id order. Any piece that fails fails the whole read, so the
  // page never gets a short list; a piece that is missing is read again alone.
  const count = entry.cacheSplit;
  const pieceCached = unstable_cache(loadInventoryDatasetPieceUncached, ['inventory-dataset-piece-v1'], options);
  try {
    const pieces = await Promise.all(
      Array.from({ length: count }, (_, index) =>
        pieceCached(organizationId, warehouseKey, view, count, index),
      ),
    );
    const items = pieces.flatMap((p) => p.items);
    // A piece checks the cap for itself only, and the marker may be older than
    // the view's growth: the view over the cap answers null, as the whole read
    // does (callers fall back to server mode).
    if (items.length > INSTANT_MODE_MAX_ROWS) return null;
    return {
      items,
      placement: Object.assign({}, ...pieces.map((p) => p.placement)),
    };
  } catch (err) {
    if (isDatasetTooLarge(err)) return null;
    if (!isPieceOverBudget(err)) throw err;
    // A slice holds far more than its share (ids that are not random). Read
    // the whole view for this visit, uncached: the state this entry was in
    // before pieces. Said once an hour per organization and warehouse.
    if (claimHourlyLogSlot(`log:items_list_dataset_piece:${organizationId}:${warehouseKey}`)) {
      console.warn(
        `[inventory-list] items_list_dataset for ${organizationId} (${warehouseKey}): a piece is over the entry budget, reading the view whole for this visit; Next does not cache an entry over 2 MB`,
      );
    }
    try {
      const whole = await readInventoryDataset(organizationId, warehouseKey, view, null);
      void tripCacheEntrySize({
        entry: 'items_list_dataset_piece',
        tag: 'cache_entry_split.items_list_dataset_piece',
        bytes: cacheEntryBytes(whole),
        organizationId,
        warehouseId: warehouseKey,
        count: whole.items.length,
      });
      return whole;
    } catch (readErr) {
      if (isDatasetTooLarge(readErr)) return null;
      throw readErr;
    }
  }
}

/**
 * The whole-view entry: the payload, or a marker naming how many pieces the
 * view is stored in when the payload is past the entry budget (see
 * lib/split-cache.ts). Measured on this recompute only; a hit never runs it.
 */
async function loadInventoryDatasetUncached(
  organizationId: string,
  warehouseKey: string,
  view: InventoryListView,
): Promise<InventoryDatasetPayload | SplitMarker> {
  const dataset = await readInventoryDataset(organizationId, warehouseKey, view, null);
  // No size warning for this entry (#1051 had one): past the budget it is
  // stored in pieces, so there is no 2 MB cliff to warn about. The piece
  // over-budget report (loadInventoryDataset) is the signal that remains.
  const bytes = cacheEntryBytes(dataset);
  if (bytes <= SPLIT_ENTRY_BUDGET_BYTES) return dataset;
  return { cacheSplit: splitCountFor(bytes) };
}

/** One piece of a split view: the rows whose id is in one slice of the uuid space. */
async function loadInventoryDatasetPieceUncached(
  organizationId: string,
  warehouseKey: string,
  view: InventoryListView,
  count: SplitCount,
  index: number,
): Promise<InventoryDatasetPayload> {
  const dataset = await readInventoryDataset(
    organizationId,
    warehouseKey,
    view,
    uuidSlice(count, index),
  );
  const bytes = cacheEntryBytes(dataset);
  if (bytes > SPLIT_ENTRY_BUDGET_BYTES) throw new Error(SPLIT_PIECE_OVER_BUDGET);
  return dataset;
}

/**
 * The view's rows with their holdings and photo paths, assembled. `slice` null
 * reads the whole view (and checks the instant-mode cap first); a slice reads
 * only the rows whose id is in it, which is the same read narrowed by id.
 */
/** Exported for the equality test (inventory-list.dataset-split.test.ts); callers use loadInventoryDataset. */
export async function readInventoryDataset(
  organizationId: string,
  warehouseKey: string,
  view: InventoryListView,
  slice: UuidSlice | null,
): Promise<InventoryDatasetPayload> {
  const admin = createAdminClient();
  // The SAME definition mobile's tabs use (@stockpilot/core): products or
  // books, never rentals. Restated in neither place.
  const { itemType, isRental } = inventoryViewPredicate(view);
  const warehouseId = warehouseKey === ALL_WAREHOUSES_KEY ? null : warehouseKey;

  // The dataset filter = list()'s filter axes that are CONSTANT for the
  // view (org, not deleted, item_type, non-rental, optional warehouse).
  // Everything the user can change per request — status, q, stock,
  // cat/loc/charter, rack, sort, page, expected — deliberately stays OUT
  // so the client derives it (lib/inventory/instant-mode.ts mirrors
  // list()). Rows awaiting first receipt (mig 0277) are INCLUDED here,
  // carrying their flag: filterInstantRows hides them by default and the
  // "Expected" chip view + count derive from this same dataset.
  //
  // CAP FIRST, with a HEAD count — over-cap orgs pay one count query per
  // request (nothing cacheable exists for them), never the full fetch. (A
  // piece of a split view skips it: the whole entry that named the pieces
  // passed it, and a piece's own fetch below still stops at the cap.)
  if (slice === null) {
    let countQuery = admin
      .from('inventory_items')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', organizationId)
      .is('deleted_at', null)
      .eq('item_type', itemType)
      .eq('is_rental', isRental);
    if (warehouseId) countQuery = countQuery.eq('warehouse_id', warehouseId);
    const countRes = await countQuery;
    if (countRes.error) {
      throw new Error(`inventory-dataset count query failed: ${countRes.error.message}`);
    }
    if ((countRes.count ?? 0) > INSTANT_MODE_MAX_ROWS) throw new Error(DATASET_TOO_LARGE);
  }

  // Full row fetch, paginated past PostgREST's 1000-row cap. cap+1 so a
  // count-vs-fetch race (rows inserted in between) is still detectable
  // below instead of silently shipping a truncated set.
  const rows = await fetchAllRows<RawItemRow>(
    (from, to) => {
      let q = admin
        .from('inventory_items')
        .select(ITEM_SELECT_COLUMNS)
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .eq('item_type', itemType)
        .eq('is_rental', isRental);
      if (warehouseId) q = q.eq('warehouse_id', warehouseId);
      // A piece of a split view: only the ids in its slice of the uuid space.
      if (slice?.gte) q = q.gte('id', slice.gte);
      if (slice?.lt) q = q.lt('id', slice.lt);
      return q.order('id', { ascending: true }).range(from, to) as unknown as PromiseLike<{
        data: RawItemRow[] | null;
        error: { message: string } | null;
      }>;
    },
    { cap: INSTANT_MODE_MAX_ROWS + 1 },
  );
  if (rows.length > INSTANT_MODE_MAX_ROWS) throw new Error(DATASET_TOO_LARGE);

  // Second wave: holdings + images, ID-SCOPED via batched `.in('item_id',
  // …)` (scale-audit rank 7). The old org-wide fetch + in-memory pruning
  // read EVERY org holding/image row to serve ≤2000 items — at 50k SKUs
  // that is 50+ sequential 1000-row pages per table for a bounded
  // dataset. All 2000 uuids in ONE query string would blow the URL
  // length limit, so fetchAllRowsByIds sends them 100 at a time, each
  // batch itself paginated past the 1000-row cap (a batch's items can
  // carry many holdings/images rows). An item's rows are confined to its
  // own batch, so the per-item first-row-wins image pick in
  // assembleInventoryRows is unaffected by batch merge order. The
  // ids-Set prune stays as defense-in-depth (it also keeps the loader's
  // behavior byte-identical if a batch query ever over-returns).
  //
  // Concurrency: the dataset is capped at INSTANT_MODE_MAX_ROWS (2000), so
  // 20 batches per table is the most there can be. All of them run in one
  // wave, as before; the helper's default of 6 would turn a full dataset
  // into four serial waves. Any failed page throws, so a failed pass is
  // never cached.
  const idList = rows.map((r) => r.id);
  const ids = new Set(idList);
  const secondWave = { concurrency: DATASET_ID_BATCH_CONCURRENCY };
  const [levelsAll, imagesAll, displayGroups] = await Promise.all([
    fetchAllRowsByIds<HoldingLevelRow>(
      idList,
      (batch) => (from, to) =>
        admin
          .from('item_stock_levels')
          .select('item_id, location_id, quantity, locations!inner(name, kind, type)')
          .eq('organization_id', organizationId)
          .in('item_id', batch)
          .gt('quantity', 0)
          .order('id', { ascending: true })
          // The to-one `locations` embed types as an array in generated
          // PostgREST types but is a single object at runtime — same
          // cast convention as the loaders above and placements().
          .range(from, to) as unknown as PromiseLike<{
          data: HoldingLevelRow[] | null;
          error: { message: string } | null;
        }>,
      secondWave,
    ),
    fetchAllRowsByIds<PrimaryImageRow>(
      idList,
      (batch) => (from, to) =>
        admin
          .from('item_images')
          .select('item_id, storage_path, thumb_path, lqip, is_primary, sort_order')
          .eq('organization_id', organizationId)
          .in('item_id', batch)
          // Same pick order as the paged loader (primary first, then
          // sort_order) + the id tiebreak fetchAllRows needs for a total
          // order across pages.
          .order('is_primary', { ascending: false })
          .order('sort_order', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to) as unknown as PromiseLike<{
          data: PrimaryImageRow[] | null;
          error: { message: string } | null;
        }>,
      secondWave,
    ),
    // Group selected (0400): the organization's display group memberships,
    // one read for the whole dataset (memberships are few; a manager reads
    // every record, canUseSharedInventoryCaches).
    readDisplayGroupsForOrg(admin, organizationId),
  ]);

  const dataset = assembleInventoryRows(
    rows,
    levelsAll.filter((l) => ids.has(l.item_id)),
    imagesAll.filter((img) => ids.has(img.item_id)),
    displayGroups,
  );
  return dataset;
}

/**
 * Batches in flight per second-wave table. INSTANT_MODE_MAX_ROWS (2000) ids
 * at 100 per batch is 20 batches, so this keeps the reviewed "at most 20
 * parallel calls per table" fan-out exactly (vs 50+ SEQUENTIAL org-wide pages
 * at 50k SKUs before).
 */
const DATASET_ID_BATCH_CONCURRENCY = 20;

/* ---- filter-independent sub-loaders ------------------------------------ */

/**
 * Cached lookup tables (categories / site locations / suppliers / tags /
 * charters) — the toolbar filter sources on both list pages. Key =
 * (organizationId): for manager-and-above these are org-uniform (the
 * only role class allowed near this cache — see
 * canUseSharedInventoryCaches). Queries mirror the pages' live-branch
 * services exactly, and like them each reads EVERY page (fetchAllRows),
 * ordered by name and then id: one read stopped at PostgREST's 1000-row
 * max_rows with no error, so past 1000 of a list both paths lost every row
 * whose name sorts after them (small fixes slice 8 for locations, B47 for
 * the rest). A failed page throws with its lookup's label and the PostgREST
 * text, so a partial list is never cached. Categories, tags, charters and
 * suppliers stop at LOOKUP_ROW_CEILING rows, as their services do, and
 * reaching it is reported once per fill (B47 decisions round):
 *   categories → CategoriesService.list()            (not deleted)
 *   locations  → LocationsService.list({sitesOnly})   (not deleted,
 *                isSiteLocation filter — same shared predicate)
 *   suppliers  → SuppliersService.list() behind the module gate
 *                (module off → [] fail-closed, see loadSuppliersIfEnabled)
 *   tags       → TagsService.list()
 *   charters   → ChartersService.list()               (status=active)
 *   unlisted   → ChartersService.listLabels({ exceptActive: true })
 *                (archived and inactive: names for the Charter cell, B97)
 */
export async function loadInventoryLookups(organizationId: string): Promise<InventoryListLookups> {
  // v2: the payload gained unlistedCharters (B97).
  const cached = unstable_cache(loadInventoryLookupsUncached, ['inventory-lookups-v2'], {
    revalidate: LIST_TTL_SEC,
    tags: [inventoryListTag(organizationId)],
  });
  return cached(organizationId);
}

/** A location as the lookups read it: enough to pick out the sites. */
type LocationLookupRow = { id: string; name: string; type: string | null; kind: string | null };

/**
 * Rethrows a failed lookup read with the lookup's label. fetchAllRows throws a
 * ServiceError whose public message is generic; rawErrorText keeps the
 * PostgREST cause (its internalDetail), so the log says which lookup failed
 * and why. This message stays server side.
 */
function lookupReadFailed(lookup: string): (err: unknown) => never {
  return (err) => {
    throw new Error(`inventory-list ${lookup} query failed: ${rawErrorText(err)}`);
  };
}

/**
 * Reports a lookup that reached LOOKUP_ROW_CEILING (its first rows by name,
 * then id, are the list) and passes the rows on.
 */
function noteLookupCeiling<Row>(lookup: string, organizationId: string, rows: Row[]): Row[] {
  if (rows.length >= LOOKUP_ROW_CEILING) {
    reportLookupCeiling(`inventory_lookups.${lookup}`, { organizationId });
  }
  return rows;
}

async function loadInventoryLookupsUncached(organizationId: string): Promise<InventoryListLookups> {
  const admin = createAdminClient();
  // Every list page by page, by name and then id, as its live service reads
  // it (B47; the locations since small fixes slice 8). Any failed page throws,
  // so a partial list is never cached.
  const [categoryRows, locationRows, suppliers, tagRows, charterRows, others] = await Promise.all([
    fetchAllRows(
      (from, to) =>
        admin
          .from('categories')
          .select('id, name, color')
          .eq('organization_id', organizationId)
          .is('deleted_at', null)
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      { cap: LOOKUP_ROW_CEILING },
    ).then(
      (rows) => noteLookupCeiling('categories', organizationId, rows),
      lookupReadFailed('categories'),
    ),
    // The sites are picked out of every location kind below, so one read
    // capped at 1000 rows lost each site whose name sorts past them.
    fetchAllRows<LocationLookupRow>(
      (from, to) =>
        admin
          .from('locations')
          .select('id, name, type, kind')
          .eq('organization_id', organizationId)
          .is('deleted_at', null)
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to) as unknown as PromiseLike<{
          data: LocationLookupRow[] | null;
          error: { message: string } | null;
        }>,
    ).catch(lookupReadFailed('locations')),
    loadSuppliersIfEnabled(admin, organizationId),
    fetchAllRows(
      (from, to) =>
        admin
          .from('tags')
          .select('id, name, color')
          .eq('organization_id', organizationId)
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      { cap: LOOKUP_ROW_CEILING },
    ).then((rows) => noteLookupCeiling('tags', organizationId, rows), lookupReadFailed('tags')),
    fetchAllRows(
      (from, to) =>
        admin
          .from('charters')
          .select('id, name, code')
          .eq('organization_id', organizationId)
          .eq('status', 'active')
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      { cap: LOOKUP_ROW_CEILING },
    ).then(
      (rows) => noteLookupCeiling('charters', organizationId, rows),
      lookupReadFailed('charters'),
    ),
    fetchAllRows(
      (from, to) =>
        admin
          .from('charters')
          .select('id, name, code, status')
          .eq('organization_id', organizationId)
          .neq('status', 'active')
          .order('name', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      { cap: LOOKUP_ROW_CEILING },
    ).then(
      (rows) => noteLookupCeiling('unlisted_charters', organizationId, rows),
      lookupReadFailed('unlisted charters'),
    ),
  ]);

  const lookups: InventoryListLookups = {
    categories: categoryRows.map((c) => ({
      id: c.id as string,
      name: c.name as string,
      color: (c.color as string | null) ?? null,
    })),
    locations: locationRows
      .filter((l) => isSiteLocation(l))
      .map((l) => ({ id: l.id, name: l.name })),
    suppliers,
    tags: tagRows.map((t) => ({
      id: t.id as string,
      name: t.name as string,
      color: (t.color as string | null) ?? null,
    })),
    charters: charterRows.map((c) => ({
      id: c.id as string,
      name: c.name as string,
      code: (c.code as string | null) ?? null,
    })),
    unlistedCharters: others.map((c) => ({
      id: c.id as string,
      name: c.name as string,
      code: (c.code as string | null) ?? null,
      status: c.status as 'inactive' | 'archived',
    })),
  };
  return watchEntrySize(
    'items_list_lookups',
    lookups,
    organizationId,
    null,
    lookups.categories.length + lookups.locations.length + lookups.suppliers.length + lookups.tags.length + lookups.charters.length + lookups.unlistedCharters.length,
  );
}

/**
 * Cached "$N on hand" footer figure for the DEFAULT view only. Key =
 * (organizationId, warehouseKey, view) — the skinny sum mirrors the
 * default-view filters (active, non-rental, item_type by view, optional
 * warehouse). NOT served on filtered views: the live list()'s footer
 * sum mirrors the active filters, so substituting this figure there
 * would pair an unfiltered dollar total with a filtered SKU count.
 */
export async function loadInventoryValueOnHand(
  organizationId: string,
  warehouseKey: string,
  view: InventoryListView,
): Promise<number> {
  const cached = unstable_cache(loadInventoryValueOnHandUncached, ['inventory-value-v1'], {
    revalidate: LIST_TTL_SEC,
    tags: [inventoryListTag(organizationId)],
  });
  return cached(organizationId, warehouseKey, view);
}

async function loadInventoryValueOnHandUncached(
  organizationId: string,
  warehouseKey: string,
  view: InventoryListView,
): Promise<number> {
  const admin = createAdminClient({ logFetchFailureAs: 'inventory-list value' });
  // Only the type is needed here: the RPC below carries the rest of the view
  // predicate (is_rental = false included) in SQL, so migration 0227 is a THIRD
  // copy of the rule that @stockpilot/core owns for the two clients. Changing
  // the shared definition means changing that function too.
  const { itemType } = inventoryViewPredicate(view);
  const warehouseId = warehouseKey === ALL_WAREHOUSES_KEY ? null : warehouseKey;

  // ONE SQL aggregate round trip (scale-audit rank 6, migration 0227)
  // instead of paging every matching item row through sequential
  // 1000-row PostgREST pages and reducing qty × unit_cost in JS (50+
  // serial round trips per cache fill at 50k SKUs). The RPC reproduces
  // the skinny default-view mirror EXACTLY: org + deleted_at IS NULL +
  // status='active' + item_type by view + is_rental=false + optional
  // warehouse — asserted by the 0227 pgTAP behavioral test. (The 0179
  // valuation views and get_dashboard_summary were checked and rejected:
  // neither carries the item_type split, and the latter also lacks
  // is_rental.) SECURITY: execute is revoked from anon/authenticated;
  // only this service-role client may call it, and the ORG SCOPE comes
  // from the loader's own cache key — never from user input.
  // NOTE (mig 0277): the RPC does not carry the awaiting_first_receipt
  // predicate the live sum now applies, but flagged rows sit at qty 0
  // (the DB trigger clears the flag the moment qty rises), so their
  // qty × cost contribution is exactly 0 — the figures stay equal.
  const { data, error } = await admin.rpc('inventory_value_on_hand', {
    p_organization_id: organizationId,
    p_item_type: itemType,
    p_warehouse_id: warehouseId,
  });
  // THROW-DON'T-CACHE: an RPC error must skip the unstable_cache write.
  if (error) {
    throw new Error(`inventory-list value rpc failed: ${error.message}`);
  }

  // numeric may serialize as a number or a numeric string — coerce, and
  // treat null/non-numeric as an error rather than caching a bogus 0
  // (Number(null) is 0 — recurring bug pattern: never cache a null).
  const value = data == null ? Number.NaN : Number(data);
  if (!Number.isFinite(value)) {
    throw new Error(`inventory-list value rpc returned a non-numeric result: ${String(data)}`);
  }
  return value;
}

/**
 * Cached ORG-WIDE 14-day movement buckets — the expensive half of the
 * per-row trend sparklines. Key = (organizationId) only: buckets are
 * per-item aggregates, so any view/warehouse/filter combination reads
 * just the ids it surfaced (deriveInventoryTrends). No warehouse or
 * item_type narrowing so a single cache entry serves Items, Books, and
 * every filtered variant.
 *
 * The bucket window is anchored at cache-fill time; entries live ≤60s
 * and are invalidated by every stock-writing path via the shared tag,
 * so the anchor drifts at most one TTL from request time — the same
 * staleness class the fully-cached default view has always had.
 *
 * keyPart is v2 (was v1): the cold fill moved from a JS bucketing pass
 * over paged raw rows to the inventory_trend_buckets SQL aggregate
 * (migration 0223). Same value shape, different provenance — the bump
 * orphans the v1 entries deliberately (one cheap recompute per org,
 * covered by the prewarm cron) instead of mixing provenances in one key.
 */
export async function loadInventoryTrendBuckets(organizationId: string): Promise<ItemTrendBuckets> {
  const cached = unstable_cache(loadInventoryTrendBucketsUncached, ['inventory-trend-buckets-v2'], {
    revalidate: LIST_TTL_SEC,
    tags: [inventoryListTag(organizationId)],
  });
  return cached(organizationId);
}

async function loadInventoryTrendBucketsUncached(
  organizationId: string,
): Promise<ItemTrendBuckets> {
  const admin = createAdminClient({ logFetchFailureAs: 'inventory-list trend-buckets' });

  // ONE SQL aggregate round trip (cold-start plan item 2, migration
  // 0223) instead of paging every org movement row in the window
  // through sequential 1000-row PostgREST pages. The RPC reproduces
  // getItemTrends' window semantics (org + 14×24h created_at window, no
  // other narrowing) and bucketTrendMovements' day math exactly —
  // asserted by the vitest parity suite and the 0223 pgTAP behavioral
  // test. SECURITY: execute is revoked from anon/authenticated; only
  // this service-role client may call it, and the ORG SCOPE comes from
  // the loader's own cache key — never from user input.
  // The function takes only the organization and the window, so the read is
  // paged (the Data API answers 1,000 rows to one request) in the order the
  // function's own key gives: item, then day. A failed page or a read past
  // TREND_ROW_CEILING throws, and every caller then reads the trend of the
  // items it shows live (getItemTrends) or shows none; a clipped read is
  // never answered as if it were the whole.
  let data: TrendAggregateRow[];
  try {
    data = await readAllTrendRows((from, to) =>
      admin
        .rpc('inventory_trend_buckets', {
          p_organization_id: organizationId,
          p_days: TREND_WINDOW_DAYS,
        })
        .order('item_id', { ascending: true })
        .order('day_index', { ascending: true })
        .range(from, to),
    );
  } catch (err) {
    if (err instanceof TrendReadIncomplete) {
      void reportError(err, {
        tag: 'inventory_trend_buckets.ceiling',
        level: 'warning',
        organizationId,
      });
    }
    // THROW-DON'T-CACHE: a failed or incomplete read must skip the unstable_cache write.
    throw err;
  }

  const buckets = bucketsFromTrendAggregates(data);
  return watchEntrySize(
    'items_list_trend_buckets',
    buckets,
    organizationId,
    null,
    Object.keys(buckets).length,
  );
}

/**
 * Per-request trend derivation for a LIVE (filtered) row set from the
 * cached org-wide buckets. Pure CPU — no round trip. Returns the same
 * Map shape as getItemTrends and, for identical underlying movements,
 * the same series (both run the shared lib/item-trends math; asserted
 * by the parity test in inventory-list.test.ts).
 */
export function deriveInventoryTrends(
  items: Array<{ id: string; quantityOnHand: number }>,
  buckets: ItemTrendBuckets,
): Map<string, ItemTrend> {
  const result = new Map<string, ItemTrend>();
  for (const it of items) {
    result.set(it.id, deriveItemTrend(it.quantityOnHand, buckets[it.id]));
  }
  return result;
}

/* ---- per-request image-URL resolution -------------------------------- */

/**
 * Resolves the cached rows' image PATHS into signed URLs — the seam
 * that keeps signing OUTSIDE the outer unstable_cache. Called by the
 * pages (and the prewarm cron) AFTER loadInventoryList returns, it
 * goes through the SAME 25-day per-path signed-URL cache the live path
 * uses (ItemImagesService.signedUrls) — ~free on cache hit, and the
 * URLs stay stable app-wide instead of rotating on every loader
 * recompute.
 *
 * Failure behavior mirrors the live path EXACTLY
 * (primaryImagesWithThumbsForItems + the pages' merge): an individual
 * sign failure (e.g. the one known-corrupt master in prod) degrades
 * that row to its custom_fields.thumbnail_url fallback with thumb/lqip
 * nulled — signedUrls never throws on per-path failures, so a bad
 * image can't break the cached view. No aggregate fail-closed
 * threshold is needed out here: nothing from this pass is ever cached
 * for a TTL, the next request simply resolves again.
 *
 * Output rows are shape-identical to the live branch's merged rows.
 *
 * PAYLOAD DIET (`opts.payloadDiet` — cold-start plan rank 5, instant-mode
 * dataset only): rows that HAVE a pre-resized thumb ship ONLY the thumb
 * URL — the 2048px master URL (used solely by hover-preview/lightbox) and
 * the lqip base64 are dropped, roughly halving both the Flight payload
 * and this function's sign fan-out. The client fetches the master on
 * demand from the org-scoped /api/items/[id]/image-master route (same
 * 25-day per-path cache → same stable URL). Rows WITHOUT a thumb keep
 * their master/cfThumb inline — it's their only image. A row whose thumb
 * does not sign falls back to its master (signed in one more batched call
 * for exactly those rows), as the full path shows it. The default view's
 * cached page-1 payload and every server-mode path stay full-fidelity.
 *
 * `opts.keepLqip` (Books instant dataset): the diet rows keep their LQIP, so
 * a cover still paints its blur placeholder while the thumb loads; only the
 * master URL is left to the on-demand route.
 */
export async function resolveInventoryListImages(
  organizationId: string,
  rows: InventoryListCachedRow[],
  opts: { payloadDiet?: boolean; keepLqip?: boolean } = {},
): Promise<InventoryListItemRow[]> {
  const diet = opts.payloadDiet === true;
  const keepLqip = opts.keepLqip === true;
  const paths = new Set<string>();
  for (const r of rows) {
    // Diet: don't even request a master sign for thumb-carrying rows —
    // this is where the rank-3 batch's fan-out halves.
    if (r.image_storage_path && !(diet && r.image_thumb_path)) paths.add(r.image_storage_path);
    if (r.image_thumb_path) paths.add(r.image_thumb_path);
  }
  const images = new ItemImagesService(adminReadContext(organizationId));
  const urlByPath =
    paths.size > 0 ? await images.signedUrls([...paths]) : new Map<string, string>();

  // Diet rows whose thumb did not sign (a missing or unreadable thumb
  // object) fall back to their master, as the full path shows it: one more
  // batched sign for exactly those masters, normally none at all.
  if (diet) {
    const masters = new Set<string>();
    for (const r of rows) {
      if (
        r.image_thumb_path &&
        r.image_storage_path &&
        !urlByPath.has(r.image_thumb_path) &&
        !urlByPath.has(r.image_storage_path)
      ) {
        masters.add(r.image_storage_path);
      }
    }
    if (masters.size > 0) {
      for (const [path, url] of await images.signedUrls([...masters])) urlByPath.set(path, url);
    }
  }

  return rows.map((r) => {
    const { image_storage_path, image_thumb_path, image_lqip, ...rest } = r;
    const cf = rest.custom_fields;
    const cfThumb =
      cf &&
      typeof cf === 'object' &&
      typeof (cf as { thumbnail_url?: unknown }).thumbnail_url === 'string'
        ? (cf as { thumbnail_url: string }).thumbnail_url
        : null;
    if (diet && image_thumb_path) {
      const thumbUrl = urlByPath.get(image_thumb_path) ?? null;
      const fallbackMaster =
        !thumbUrl && image_storage_path ? (urlByPath.get(image_storage_path) ?? null) : null;
      if (fallbackMaster) {
        // The thumb did not sign but the master did: show the master, as
        // the full path would (with the LQIP when asked for).
        return {
          ...rest,
          image_url: fallbackMaster,
          image_thumb_url: null,
          image_lqip: keepLqip ? image_lqip : null,
        };
      }
      return {
        ...rest,
        // Master intentionally absent (fetched on demand); if neither the
        // thumb nor the master signed, degrade to the cfThumb fallback like
        // the full path would for a failed master.
        image_url: thumbUrl ? null : cfThumb,
        image_thumb_url: thumbUrl,
        // The placeholder belongs to the photo shown: kept only beside a
        // signed thumb, and only when asked for.
        image_lqip: keepLqip && thumbUrl ? image_lqip : null,
      };
    }
    const masterUrl = image_storage_path ? (urlByPath.get(image_storage_path) ?? null) : null;
    const thumbUrl = image_thumb_path ? (urlByPath.get(image_thumb_path) ?? null) : null;
    return {
      ...rest,
      image_url: masterUrl ?? cfThumb ?? null,
      // The lqip/thumb only apply when the master URL resolved —
      // mirrors primaryImagesWithThumbsForItems, which omits items
      // whose master URL failed to sign (the pages then fall back to
      // cfThumb with no thumb/lqip, same as above).
      image_thumb_url: masterUrl ? thumbUrl : null,
      image_lqip: masterUrl ? image_lqip : null,
    };
  });
}

/**
 * The suppliers filter list is module-gated ('suppliers', optional
 * tier). The live path throws when the module is off; here we return
 * [] instead — fail-closed (no entitlement widening) without turning a
 * module toggle into a cached page error.
 *
 * Enablement MUST mirror getModulesForRequest (lib/dashboard/
 * request-cache.ts): a module is on either via an explicit
 * organization_modules row with enabled=true OR via the platform-console
 * "Comped — all modules" flag (organizations.all_modules_comp), which
 * enables every non-core module WITHOUT writing organization_modules
 * rows — and 'suppliers' is tier 'optional', so the comp covers it.
 * Checking only organization_modules would render a comped org's cached
 * default view with an empty suppliers list while every live-path view
 * shows the full one.
 */
async function loadSuppliersIfEnabled(
  admin: ReturnType<typeof createAdminClient>,
  organizationId: string,
): Promise<Array<{ id: string; name: string }>> {
  const [modRes, orgRes] = await Promise.all([
    admin
      .from('organization_modules')
      .select('enabled')
      .eq('organization_id', organizationId)
      .eq('module_id', 'suppliers')
      .maybeSingle(),
    admin.from('organizations').select('all_modules_comp').eq('id', organizationId).maybeSingle(),
  ]);
  // FAIL CLOSED on read errors: throw so a failed pass is never cached
  // (the page falls back to the live path for this request).
  if (modRes.error) {
    throw new Error(`inventory-list module check failed: ${modRes.error.message}`);
  }
  if (orgRes.error) {
    throw new Error(`inventory-list org comp check failed: ${orgRes.error.message}`);
  }
  const comped = Boolean(
    (orgRes.data as { all_modules_comp?: boolean | null } | null)?.all_modules_comp,
  );
  // Comp wins even over an explicit enabled=false row — identical to
  // getModulesForRequest, which adds all non-core ids after the query.
  if (!modRes.data?.enabled && !comped) return [];
  // Every page, by name and then id, as SuppliersService.list reads it (B47),
  // up to LOOKUP_ROW_CEILING rows.
  const rows = await fetchAllRows(
    (from, to) =>
      admin
        .from('suppliers')
        .select('id, name')
        .eq('organization_id', organizationId)
        .is('deleted_at', null)
        .order('name', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to),
    { cap: LOOKUP_ROW_CEILING },
  ).then(
    (found) => noteLookupCeiling('suppliers', organizationId, found),
    lookupReadFailed('suppliers'),
  );
  return rows.map((s) => ({ id: s.id as string, name: s.name as string }));
}

/* ---- prewarm (cron) ---------------------------------------------------- */

export interface InventoryListPrewarmResult {
  organizationId: string;
  /** 'all' (no warehouse-filter cookie — the common case) or a warehouse id. */
  warehouseKey: string;
  itemCount: number;
  bookCount: number;
  itemsMs: number;
  booksMs: number;
  itemsError: string | null;
  booksError: string | null;
}

/**
 * Warms the (org, warehouseKey) Items + Books default-view caches a
 * real manager-class visitor would hit — called by the prewarm cron so
 * a robot pays every cold path instead of the first human after a
 * deploy. Because loadInventoryList is a composition of the four
 * sub-loaders, each pass ALSO warms the shared lookup + trend-bucket +
 * value caches the FILTERED views reuse — no cron/signature change
 * needed. Errors are caught per view so one bad view doesn't fail the
 * whole cron run.
 */
export async function prewarmInventoryList(
  organizationId: string,
  warehouseId?: string | null,
): Promise<InventoryListPrewarmResult> {
  const warehouseKey = warehouseId ?? ALL_WAREHOUSES_KEY;
  let itemCount = 0;
  let bookCount = 0;
  let itemsError: string | null = null;
  let booksError: string | null = null;

  // Instant-mode dataset warm (≤ INSTANT_MODE_MAX_ROWS orgs): the full-
  // view rows AND their per-path signed URLs, same robot-pays-cold
  // philosophy as the default view below. Over-cap orgs return null
  // after one cheap head count — nothing to warm. Failures only warn:
  // the dataset cache is independent of the default-view cache, so a
  // dataset hiccup must not report the view's warm as failed (the pages
  // fall back to server mode on their own).
  const warmDataset = async (view: InventoryListView): Promise<void> => {
    try {
      const dataset = await loadInventoryDataset(organizationId, warehouseKey, view);
      if (dataset) await resolveInventoryListImages(organizationId, dataset.items);
    } catch (err) {
      console.warn(`[inventory-list] ${view} dataset prewarm skipped:`, err);
    }
  };

  const t0 = Date.now();
  try {
    const payload = await loadInventoryList(organizationId, warehouseKey, 'items');
    itemCount = payload.items.length;
    // Also walk the per-request URL-resolution seam so the robot pays
    // any cold per-path signs (25-day cache) instead of the first
    // human. Never throws — per-path failures degrade like a real
    // request would.
    await resolveInventoryListImages(organizationId, payload.items);
  } catch (err) {
    itemsError = err instanceof Error ? err.message : String(err);
  }
  await warmDataset('items');
  const t1 = Date.now();
  try {
    const payload = await loadInventoryList(organizationId, warehouseKey, 'books');
    bookCount = payload.items.length;
    await resolveInventoryListImages(organizationId, payload.items);
  } catch (err) {
    booksError = err instanceof Error ? err.message : String(err);
  }
  await warmDataset('books');
  const t2 = Date.now();

  return {
    organizationId,
    warehouseKey,
    itemCount,
    bookCount,
    itemsMs: t1 - t0,
    booksMs: t2 - t1,
    itemsError,
    booksError,
  };
}
