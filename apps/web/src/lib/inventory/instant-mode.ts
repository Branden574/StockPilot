// INSTANT MODE — pure client-side derivation for the Items / Books list
// tables (search / filter / sort / status / stock / pagination over the
// FULL per-view dataset).
//
// WHY THIS MODULE IS PURE AND DIRECTIVE-FREE: the same functions run in
// two places that must agree byte-for-byte —
//   • the SERVER pages (inventory/page.tsx, books/page.tsx) use
//     deriveInstantView to decide the empty-state branches and to seed
//     the table's SSR props for deep links, and
//   • the CLIENT table (inventory-table.tsx) re-runs the identical
//     derivation on every keystroke / filter toggle / page flip.
// Keep it free of 'use client' / 'server-only' and of any import that
// drags in either runtime.
//
// PARITY CONTRACT: every predicate below mirrors InventoryService.list()
// (server/services/inventory.ts) — the authoritative implementation the
// live path runs. When list() changes a filter's semantics, this module
// must change with it (the parity suite in instant-mode.search-parity.
// test.ts pins the search half). Known, ACCEPTED divergences from the
// server, all documented at the relevant function:
//   1. Diacritics — rowMatchesInstantSearch folds diacritics on both
//      sides ("cafe" matches "Café"); Postgres ILIKE does not. The
//      client is a strict SUPERSET of the server here (never misses a
//      row the server would return).
//   2. `_` in a search term — LIKE treats unescaped `_` as a single-
//      char wildcard (the server strips `%*,()` but not `_`); the
//      client matches `_` literally. Substring-complete is the accepted
//      baseline; the FIELD coverage (name/sku/barcode/model_number) is
//      identical.
//   3. String sort collation — Postgres orders name/sku with the DB
//      collation; the client uses localeCompare('en'). Case/accent
//      edge orderings can differ by a row or two; the sort KEY set and
//      direction are identical, with the same `id` tiebreak.
//   4. Out-of-range ?page= — the server returns an empty page; the
//      client clamps to the last real page (matches what the
//      Pagination widget already displays).
//   5. stock=low page fill — the server post-filters a pre-fetched page
//      (pages can come up short); the client filters THEN paginates, so
//      every page is full and consistent with `total`.
//   6. Page boundaries — this module paginates GROUP-AWARE (runAwarePages:
//      a SKU family or size run is never cut). The live server path plans
//      its pages with the same rule over the whole filtered view
//      (planGroupAwarePage, Phase 2), so a staff member's pages hold the
//      units a manager's do; only a view over the cap (and a server-mode
//      search) still slices a fixed 30 rows, and such a view never switches
//      modes, so it pages one way only. A load whose plan scan fails also
//      slices a fixed 30 rows (planned-page.ts), so that one page can repeat
//      or skip a row of the planned pages around it until the next load.
//      The CACHED default Items view,
//      which paints first and is then re-derived here once the full
//      dataset streams in, plans its page 1 with planInstantFirstPage
//      below, so both paints show the same page.
//      If that dataset fails, the table keeps the planned page 1 and offers
//      no page 2 (a fixed-slice page 2 would skip or repeat its rows), only
//      a note to refresh (inventory-table.tsx, plannedPageStranded).

/**
 * Per-view row ceiling for instant mode. Orgs whose (view, warehouse)
 * row count — active AND archived — exceeds this stay on today's
 * server-driven path; at or under it, manager+ users get the full
 * dataset client-side. 2000 rows ≈ 2 MB of RSC payload worst-case and
 * sub-millisecond filter/sort passes on commodity hardware — Linear-
 * class feel with headroom above the largest current org (~251 rows).
 */
import {
  countItemRowsByDisplayGroup,
  countUnclaimedItemRowsBySku,
  makeDisplayUnitKeyer,
  parseRackLabel,
} from '@stockpilot/core';

export const INSTANT_MODE_MAX_ROWS = 2000;

/** Mirrors InventoryService.list()'s CHARTER_ID_RE (uuid allow-list). */
const CHARTER_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The row columns the derivation reads — a structural subset of both
 *  the loader's InventoryListItemRow and the table's Item. */
export interface InstantModeRow {
  id: string;
  sku: string;
  barcode?: string | null;
  model_number?: string | null;
  name: string;
  status: 'active' | 'archived' | 'discontinued';
  quantity_on_hand: number;
  reorder_point: number;
  unit_cost: number;
  category_id: string | null;
  primary_location_id: string | null;
  charter_id: string | null;
  custom_fields?: Record<string, unknown> | null;
  created_at?: string;
  updated_at: string;
  /** True only when the SYSTEM auto-archived this row on zero stock
   *  (migration 0266) — backs the Archived view's "Auto-archived only"
   *  filter chip. Optional so any lighter caller of these pure
   *  functions doesn't have to carry it. */
  auto_archived?: boolean;
  /** True while an item auto-created from an inbound PO has never
   *  received any stock (migration 0277). Mirrors list()'s expected
   *  predicate: hidden from every view unless state.expected is true,
   *  which shows ONLY these rows (the "Expected" chip). Optional —
   *  missing means unflagged, so lighter callers are unaffected. */
  awaiting_first_receipt?: boolean;
  /** The item's stored `product_groups` id (migration 0298). Read ONLY by
   *  `runAwarePages`, which clusters a stored group before it consults the
   *  name regex — the same precedence the renderer uses. Optional: null/absent
   *  is every row in every non-sports org, which keeps the legacy name
   *  fallback and pages byte-identically to before. */
  group_id?: string | null;
  /** The record's explicit display group (Group selected, migration 0400),
   *  read from item_display_group_members next to the rows. Read ONLY by
   *  `runAwarePages` (through core's display rule) and the table's headers.
   *  Optional: null/absent is a record in no group, and a view with none pages
   *  exactly as before. */
  display_group_id?: string | null;
}

/** One holding line, structurally identical to the loader's
 *  InventoryPlacementLine (redeclared here so this module never imports
 *  from a 'server-only' file). */
export interface InstantPlacementLine {
  locationId: string;
  label: string;
  kind: string;
  quantity: number;
}

export type InstantModeSort =
  | 'updated_desc'
  | 'updated_asc'
  | 'name_asc'
  | 'name_desc'
  | 'sku_asc'
  | 'sku_desc'
  | 'qty_desc'
  | 'qty_asc'
  | 'created_desc'
  | 'created_asc';

const VALID_SORTS = new Set<InstantModeSort>([
  'updated_desc',
  'updated_asc',
  'name_asc',
  'name_desc',
  'sku_asc',
  'sku_desc',
  'qty_desc',
  'qty_asc',
  'created_desc',
  'created_asc',
]);

/** URL state the derivation consumes — one normalized shape whether it
 *  came from a page's searchParams object or useSearchParams(). */
export interface InstantModeState {
  q: string;
  status: 'active' | 'archived' | 'discontinued' | 'all';
  /** 'low' | 'out' from ?stock=; anything else is no stock filter —
   *  mirrors the pages' `params.stock === 'low'` exact comparison. */
  stock: 'low' | 'out' | null;
  /** ?auto=1 — narrows to auto_archived rows only. Meaningful only
   *  paired with status='archived' (the Archived view's "Auto-archived
   *  only" filter chip). NOT a no-op otherwise: active rows never carry
   *  auto_archived=true (cleared on restore), so with the Active status it
   *  leaves no row at all, exactly as list() does. That is why any ?auto=
   *  keeps a URL off the cached default view (isDefaultInventoryView) and
   *  the Active toggle drops it (review 2026-10-05). */
  autoArchived: boolean;
  /** ?expected=1 — the "Expected" chip view: ONLY rows awaiting their
   *  first receipt (migration 0277), ACROSS lifecycles (status is
   *  ignored while on — mirrors mobile's listStatusPredicate
   *  lifecycle:null and the pages passing status:'all' to list()).
   *  Off (the default) EXCLUDES those rows from every view — mirrors
   *  list()'s `eq('awaiting_first_receipt', expected === true)`
   *  predicate. */
  expected: boolean;
  cat: string[];
  loc: string[];
  charter: string[];
  rack: string;
  sort: InstantModeSort;
  page: number;
  /** ?group=<display group id> (B5, 2026-10-25): show the page that draws this
   *  group's header instead of `page`, when the group forms in the view (two
   *  or more of its records in it); otherwise `page` stands. The "Show it" link
   *  after Group selected carries it, and the table drops it from the address
   *  once that page is on screen. Null (or absent) for every other URL. */
  group?: string | null;
}

/** A display group id as the ?group= parameter carries it: one uuid, lower
 *  case. Anything else (an array, a list, garbage) is no group, so the page
 *  stands. */
export function parseRevealGroupParam(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  return DISPLAY_GROUP_ID_RE.test(v) ? v : null;
}

/** item_display_groups.id is a uuid. */
const DISPLAY_GROUP_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function coerceStatus(value: unknown): InstantModeState['status'] {
  // Mirrors the pages' lifecycleStatus coercion (exact string match,
  // arrays/garbage fall back to 'active').
  return value === 'archived' || value === 'discontinued' || value === 'all' || value === 'active'
    ? value
    : 'active';
}

function coerceStock(value: unknown): InstantModeState['stock'] {
  return value === 'low' || value === 'out' ? value : null;
}

/** Mirrors the ArchiveViewToggle-style boolean chips elsewhere: only the
 *  exact '1' string means "on"; anything else (missing, '0', garbage) is
 *  off. Shared by the ?auto= (Auto-archived only) and ?expected=
 *  (Expected) chips. */
function coerceFlagParam(value: unknown): boolean {
  return value === '1';
}
const coerceAutoArchived = coerceFlagParam;

function coerceSort(value: unknown): InstantModeSort {
  // Mirrors the pages' parseSort (unknown values → updated_desc).
  return typeof value === 'string' && VALID_SORTS.has(value as InstantModeSort)
    ? (value as InstantModeSort)
    : 'updated_desc';
}

function coercePage(value: unknown): number {
  // Mirrors the pages' `Math.max(1, Number(params.page) || 1)`.
  return Math.max(1, Number(value) || 1);
}

function parseIdList(value: string | string[] | undefined): string[] {
  // Mirrors the pages' parseIdList.
  if (!value) return [];
  return Array.isArray(value) ? value.filter(Boolean) : [value];
}

/** Assemble state from a page's awaited `searchParams` object (server). */
export function instantStateFromPageParams(params: {
  q?: string;
  status?: string;
  stock?: string;
  auto?: string;
  expected?: string;
  page?: string;
  sort?: string;
  cat?: string | string[];
  loc?: string | string[];
  charter?: string | string[];
  rack?: string;
  group?: string | string[];
}): InstantModeState {
  return {
    q: typeof params.q === 'string' ? params.q : '',
    status: coerceStatus(params.status),
    stock: coerceStock(params.stock),
    autoArchived: coerceAutoArchived(params.auto),
    expected: coerceFlagParam(params.expected),
    cat: parseIdList(params.cat),
    loc: parseIdList(params.loc),
    charter: parseIdList(params.charter),
    rack: typeof params.rack === 'string' ? params.rack : '',
    sort: coerceSort(params.sort),
    page: coercePage(params.page),
    group: parseRevealGroupParam(params.group),
  };
}

/** Assemble state from useSearchParams() (client). The table overrides
 *  q/cat/loc/charter with its optimistic local values on top of this. */
export function instantStateFromSearchParams(params: {
  get(name: string): string | null;
  getAll(name: string): string[];
}): InstantModeState {
  return {
    q: params.get('q') ?? '',
    status: coerceStatus(params.get('status') ?? undefined),
    stock: coerceStock(params.get('stock') ?? undefined),
    autoArchived: coerceAutoArchived(params.get('auto') ?? undefined),
    expected: coerceFlagParam(params.get('expected') ?? undefined),
    cat: params.getAll('cat').filter(Boolean),
    loc: params.getAll('loc').filter(Boolean),
    charter: params.getAll('charter').filter(Boolean),
    rack: params.get('rack') ?? '',
    sort: coerceSort(params.get('sort') ?? undefined),
    page: coercePage(params.get('page') ?? undefined),
    // getAll, so a repeated ?group= is garbage here exactly as the page
    // params' array is on the server.
    group: parseRevealGroupParam(
      params.getAll('group').length > 1 ? undefined : (params.get('group') ?? undefined),
    ),
  };
}

/* ---- search ------------------------------------------------------------ */

/**
 * Mirrors InventoryService.list()'s q-term preprocessing VERBATIM:
 * trim → cap at 120 characters, cut on whole code points (never half an
 * emoji) with any lone surrogate half turned into U+FFFD → replace
 * `[,()%*]` with spaces (the chars
 * that could escape a PostgREST .or() clause / act as LIKE wildcards).
 * An empty result means "no search filter" — including for terms that
 * collapse to '' (all-stripped input), exactly like the server's
 * `if (term)` guard. NOTE: a whitespace-only RESULT (e.g. q=&quot;%%%&quot; →
 * '   ') is still a live filter on the server (pattern `%   %`), so it
 * is here too.
 */
export function buildInstantSearchTerm(q: string): string {
  return Array.from(q.trim())
    .slice(0, 120)
    .join('')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')
    .replace(/[,()%*]/g, ' ');
}

/** Case-fold + diacritic-fold (NFKD, strip combining marks). Applied to
 *  BOTH needle and haystack. Divergence #1 in the header: Postgres
 *  ILIKE only case-folds — the client is a superset on accented text. */
export function normalizeInstantSearchText(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * The client search matcher. FIELD LIST IS AUTHORITATIVE and must equal
 * InventoryService.list()'s q clause exactly:
 *   name.ilike / sku.ilike / barcode.ilike / model_number.ilike
 * (substring on each; NULL columns never match — ILIKE NULL is not
 * true). Multi-word terms match as ONE contiguous substring, same as
 * the server's single `%term%` pattern. Pass the PRE-NORMALIZED term
 * (buildInstantSearchTerm → normalizeInstantSearchText) so the per-row
 * cost is just four .includes calls.
 */
export function rowMatchesInstantSearch(row: InstantModeRow, normalizedTerm: string): boolean {
  if (!normalizedTerm) return true;
  const like = (v: string | null | undefined): boolean =>
    v != null && normalizeInstantSearchText(v).includes(normalizedTerm);
  return like(row.name) || like(row.sku) || like(row.barcode) || like(row.model_number);
}

/* ---- filters ------------------------------------------------------------ */

/** The low-stock rule list() asks the database for (the computed field
 *  is_low_stock, migration 0470): out counts as low even with no reorder
 *  line; qty above 0 needs a positive reorder point. */
export function isLowStock(quantityOnHand: number, reorderPoint: number): boolean {
  return quantityOnHand <= 0 || (reorderPoint > 0 && quantityOnHand <= reorderPoint);
}

/** Mirrors list()'s charter clause, including its fail-open edge: ids
 *  that are neither 'generic' nor valid uuids are DROPPED, and if
 *  nothing survives, NO filter applies (the server applies none). */
export function rowMatchesCharters(charterId: string | null, charterIds: string[]): boolean {
  if (charterIds.length === 0) return true;
  const includesGeneric = charterIds.includes('generic');
  const realIds = charterIds.filter((id) => id !== 'generic' && CHARTER_ID_RE.test(id));
  if (includesGeneric && realIds.length > 0) {
    return charterId === null || realIds.includes(charterId);
  }
  if (includesGeneric) return charterId === null;
  if (realIds.length > 0) return charterId !== null && realIds.includes(charterId);
  return true;
}

/**
 * Mirrors list()'s rack filter for the two per-view key sets (instant
 * mode never sees itemType='all' — the pages fall back to server mode
 * for it): books match custom_fields.book_rack_number/_row, items match
 * the neutral rack_number/rack_row. Same sanitize (strip non-
 * alphanumerics bar the label's own dash, cap 40), same LAST-dash split
 * (parseRackLabel), same "number alone matches just the number" semantics,
 * same "empty number → no filter", and the SAME legacy tolerance as
 * buildRackFilterClause: a row that stored the whole label in the number key
 * ("22-B", row NULL — incident 2026-07-23) still matches its own rack rather
 * than vanishing. PostgREST's `->>` yields text, so values compare as strings.
 */
export function rowMatchesRack(
  customFields: Record<string, unknown> | null | undefined,
  rack: string,
  view: 'items' | 'books',
): boolean {
  if (!rack || !rack.trim()) return true; // list(): filter only under rack && rack.trim()
  const sanitize = (s: string | null | undefined): string =>
    (s ?? '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 40);
  const label = sanitize(rack.trim());
  const parts = parseRackLabel(label);
  const num = sanitize(parts.number);
  const row = sanitize(parts.row);
  if (!num) return true; // list(): no filter when the number segment is empty
  const numKey = view === 'books' ? 'book_rack_number' : 'rack_number';
  const rowKey = view === 'books' ? 'book_rack_row' : 'rack_row';
  const text = (key: string): string | null => {
    const v = customFields?.[key];
    return v === null || v === undefined ? null : String(v);
  };
  const stored = text(numKey);
  if (!row) return stored === num;
  // Decomposed pair, OR the whole label parked in the number key.
  if (stored === num && text(rowKey) === row) return true;
  return stored === label;
}

/** Every filter list() applies for the two list pages, in one pass.
 *  (item_type / is_rental / deleted_at are enforced by the dataset
 *  loader itself — the dataset only ever contains the view's rows.) */
export function filterInstantRows<T extends InstantModeRow>(
  rows: readonly T[],
  state: InstantModeState,
  view: 'items' | 'books',
): T[] {
  const term = normalizeInstantSearchText(buildInstantSearchTerm(state.q));
  const cats = state.cat.length > 0 ? new Set(state.cat) : null;
  const locs = state.loc.length > 0 ? new Set(state.loc) : null;
  return rows.filter((r) => {
    // Expected-items visibility (mig 0277) — mirrors list()'s
    // `eq('awaiting_first_receipt', expected === true)`: the default
    // hides rows awaiting their first receipt; ?expected=1 shows ONLY
    // them. A missing flag (lighter callers) means unflagged.
    if (state.expected) {
      if (r.awaiting_first_receipt !== true) return false;
    } else if (r.awaiting_first_receipt === true) {
      return false;
    }
    // status: default/'active' → active only; 'all' → everything;
    // otherwise the exact status. Mirrors list()'s status block — EXCEPT
    // in the Expected view, which spans lifecycles (the pages pass
    // status:'all' to list() when ?expected=1, mirroring mobile's
    // listStatusPredicate lifecycle:null): a flagged row someone
    // manually archived is only reachable there, since the Archived
    // view excludes flagged rows via the default branch above.
    if (!state.expected) {
      if (state.status === 'active') {
        if (r.status !== 'active') return false;
      } else if (state.status !== 'all' && r.status !== state.status) {
        return false;
      }
    }
    if (!rowMatchesInstantSearch(r, term)) return false;
    if (cats && (r.category_id === null || !cats.has(r.category_id))) return false;
    if (locs && (r.primary_location_id === null || !locs.has(r.primary_location_id))) return false;
    if (!rowMatchesCharters(r.charter_id, state.charter)) return false;
    if (!rowMatchesRack(r.custom_fields, state.rack, view)) return false;
    if (state.stock === 'out' && !(r.quantity_on_hand <= 0)) return false;
    if (state.stock === 'low' && !isLowStock(r.quantity_on_hand, r.reorder_point)) return false;
    if (state.autoArchived && r.auto_archived !== true) return false;
    return true;
  });
}

/* ---- sort ---------------------------------------------------------------- */

const SORT_SPEC: Record<
  InstantModeSort,
  { col: 'updated_at' | 'created_at' | 'name' | 'sku' | 'quantity_on_hand'; asc: boolean }
> = {
  updated_desc: { col: 'updated_at', asc: false },
  updated_asc: { col: 'updated_at', asc: true },
  name_asc: { col: 'name', asc: true },
  name_desc: { col: 'name', asc: false },
  sku_asc: { col: 'sku', asc: true },
  sku_desc: { col: 'sku', asc: false },
  qty_desc: { col: 'quantity_on_hand', asc: false },
  qty_asc: { col: 'quantity_on_hand', asc: true },
  created_desc: { col: 'created_at', asc: false },
  created_asc: { col: 'created_at', asc: true },
};

/**
 * Mirrors list()'s ORDER BY: SORT_MAP column + direction, then the
 * stable `id` ascending tiebreak. Timestamps compare as ISO strings
 * (PostgREST emits a lexicographically-ordered format); names/skus use
 * localeCompare('en') — divergence #3 in the header. Returns a NEW
 * array; never mutates the input.
 */
export function sortInstantRows<T extends InstantModeRow>(
  rows: readonly T[],
  sort: InstantModeSort,
): T[] {
  const spec = SORT_SPEC[sort] ?? SORT_SPEC.updated_desc;
  const dir = spec.asc ? 1 : -1;
  const col = spec.col;
  return [...rows].sort((a, b) => {
    let cmp: number;
    if (col === 'quantity_on_hand') {
      cmp = (Number(a.quantity_on_hand) || 0) - (Number(b.quantity_on_hand) || 0);
    } else if (col === 'name' || col === 'sku') {
      cmp = (a[col] ?? '').localeCompare(b[col] ?? '', 'en');
    } else {
      const av = a[col] ?? '';
      const bv = b[col] ?? '';
      cmp = av < bv ? -1 : av > bv ? 1 : 0;
    }
    if (cmp !== 0) return cmp * dir;
    // Stable secondary sort — canonical lowercase uuid text order equals
    // Postgres's uuid byte order.
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/* ---- pagination + footer -------------------------------------------------- */

/**
 * RUN-AWARE pagination for the Items view. The list collapses BOTH a size run
 * ("Pink Shirt - L / - XL / - 2XL") AND a Model B SKU family (one item row per
 * charter sharing one SKU) into one expandable row; if pagination sliced raw
 * rows at a fixed 30, a group straddling the boundary would render as TWO
 * separate groups on two pages — or worse, a single stranded member renders
 * FLAT with no arrow at all and a partial on-hand (the "Lenovo Chromebooks
 * don't group like the Acers" bug: the family's rows ranked 8/234/240/254
 * under updated-DESC, so no page ever held two of them). So: (1) build units —
 * a SKU family (2+ rows sharing a non-blank SKU) is ONE unit; else a size run
 * (2+ items sharing a base name) is ONE unit; members cluster at the unit's
 * first-seen (best-ranked) position so the user's sort still decides where
 * the family lands; every other item is a singleton unit; (2) pack units into
 * pages of ~pageSize, never splitting a unit. A page may run a few rows over
 * pageSize to keep a unit whole. SKU beats size-run when both apply — under
 * Model B the SKU IS the product identity (mig 0234), while a size run spans
 * DIFFERENT skus that merely share a base name. Pure.
 *
 * `sizeRuns: false` keeps the SKU-family clustering but drops the size-run
 * clustering — that is the BOOKS shape. Books are never sized (the table's
 * size-run grouping is gated off for them), but they DO have Model B SKU
 * families, so they need the same never-split-a-SKU guarantee without
 * inheriting a name-based run grouping the list doesn't render.
 *
 * SINCE TASK 18 the run key is the STORED `group_id` when a row has one, with
 * the name regex demoted to the fallback — the SAME precedence
 * `groupBySizeRun` renders with (`runKey` in packages/core size-run.ts). The
 * two must agree or pagination hands the renderer a page holding ONE member of
 * a family: it renders flat, with no arrow, while the header on the page that
 * holds the rest sums only what it can see. Shoe sizes are the case that
 * proves it — "Nike Pegasus 41" x2 differing only by `variant_size` carries no
 * token the regex recognizes, so nothing but the group id can cluster them.
 */
export function runAwarePages<
  T extends {
    id: string;
    name: string;
    sku?: string | null;
    group_id?: string | null;
    display_group_id?: string | null;
  },
>(
  sorted: readonly T[],
  pageSize: number,
  options?: { sizeRuns?: boolean },
): T[][] {
  // Group selected (0400): the unit key is core's ONE display rule
  // (makeDisplayUnitKeyer) -- explicit display group, then same-SKU family
  // (on the RAW sku, the key the table's groupPlacementsBySku and the 0234
  // index use; this function used to trim it), then size run / stored family,
  // else a single row -- the rule the table renders with and the phone pages
  // with, so a page never holds part of a unit the renderer draws as one.
  // With no explicit groups the units are exactly the ones this function made
  // before (core display-units.test.ts P3).
  const unitKeyOf = makeDisplayUnitKeyer(sorted, { sizeRuns: options?.sizeRuns !== false });
  // Build units, clustering members at the unit's first-seen position.
  const units: T[][] = [];
  const unitOf = new Map<string, number>();
  for (const r of sorted) {
    const key = unitKeyOf(r);
    if (key) {
      let idx = unitOf.get(key);
      if (idx === undefined) {
        idx = units.length;
        unitOf.set(key, idx);
        units.push([]);
      }
      units[idx]!.push(r);
    } else {
      units.push([r]);
    }
  }
  // Pack units into pages without ever cutting a unit.
  const pages: T[][] = [];
  let cur: T[] = [];
  for (const unit of units) {
    if (cur.length > 0 && cur.length + unit.length > pageSize) {
      pages.push(cur);
      cur = [];
    }
    cur.push(...unit);
  }
  if (cur.length > 0) pages.push(cur);
  return pages;
}

/**
 * The 1-based page of `pages` (runAwarePages' packing) that draws a display
 * group's header, or null when the group does not form a unit there: fewer
 * than two of its records in the set (a lone record renders as a row with an
 * "In group" chip, no header), or none at all. A formed unit is never cut, so
 * its records are all on the one page found. Pure. (B5)
 */
export function pageHoldingDisplayGroup(
  pages: ReadonlyArray<ReadonlyArray<{ id: string; display_group_id?: string | null }>>,
  groupId: string,
): number | null {
  const records = new Set<string>();
  let first = 0;
  for (let i = 0; i < pages.length; i++) {
    for (const r of pages[i] ?? []) {
      if (r.display_group_id !== groupId) continue;
      records.add(r.id);
      if (first === 0) first = i + 1;
    }
  }
  return records.size >= 2 ? first : null;
}

/**
 * Instant mode's answer to "which page draws this group's header?" over the
 * whole dataset and the view's state (every filter, the sort; the page is
 * ignored): the same filter, sort and packing deriveInstantView pages with.
 * Null when the group does not form in this view. (B5: after Group selected
 * the table turns to this page.)
 */
export function findDisplayGroupPage<T extends InstantModeRow>(
  rows: readonly T[],
  state: InstantModeState,
  view: 'items' | 'books',
  pageSize: number,
  groupId: string,
): number | null {
  const sorted = sortInstantRows(filterInstantRows(rows, state, view), state.sort);
  return pageHoldingDisplayGroup(
    runAwarePages(sorted, pageSize, { sizeRuns: view === 'items' }),
    groupId,
  );
}

export interface InstantViewResult<T> {
  /** Filtered ITEM-ROW count (item-level — placement expansion happens
   *  after pagination, exactly like the server pages). Backs pagination:
   *  "Page X of Y" and "Showing X–Y of N", which slice item rows.
   *  NOT a SKU count and NOT a rendered-row count — Model B (mig 0234)
   *  lets one SKU be several item rows, and the Items list expands each
   *  item row into one row per holding. The footer's "{n} SKUs" and
   *  "{n} rows" terms are both derived in inventory-table.tsx (see THE
   *  THREE COUNTS there); neither is this number. */
  total: number;
  /** Sum of qty×cost over the FULL filtered set with list()'s exact
   *  coercion — the buildSumPage mirror ("$X on hand" footer). */
  valueOnHand: number;
  /** Requested page clamped to [1, pageCount] (divergence #4). */
  page: number;
  pageCount: number;
  /** The clamped page's item-level rows, filtered + sorted. */
  pageItems: T[];
  /**
   * 0-based index of `pageItems[0]` within the full filtered+sorted set.
   * Pagination is GROUP-AWARE (a SKU family is never split across pages),
   * so pages do NOT all hold exactly `pageSize` rows and the footer's
   * "Showing X–Y of N" can no longer be derived from page × pageSize —
   * it would over-claim on a short page and under-claim on a page that
   * ran long to keep a family whole. The table reads this to print the
   * range the page ACTUALLY covers.
   */
  pageStartIndex: number;
  /**
   * EVERY row in the FULL filtered set (every active filter applied, NOT
   * clamped to the current page — the same set `total`/`valueOnHand` are
   * computed over).
   *
   * NOTE — this is deliberately NOT the source of a SKU group's on-hand
   * total any more. A collapsed header must equal the sum of the rows it
   * expands to, so inventory-table.tsx sums the rows ON THE PAGE; the
   * never-split guarantee that makes that sum complete comes from
   * `runAwarePages` below, not from this array. Its two remaining uses
   * are both whole-set questions the page cannot answer:
   *   • a per-SKU DISTINCT-ITEM-COUNT split detector — if a group ever
   *     shows fewer item rows than the full set holds for that SKU, the
   *     header discloses itself as partial rather than presenting an
   *     under-count as complete;
   *   • the footer's distinct-SKU count.
   */
  filteredRows: readonly T[];
}

/**
 * The one-call derivation the table and the pages share: filter → footer
 * totals → sort → paginate. Pure — same (rows, state) in, same result
 * out — so realtime prop refreshes reconcile automatically.
 */
export function deriveInstantView<T extends InstantModeRow>(
  rows: readonly T[],
  state: InstantModeState,
  view: 'items' | 'books',
  pageSize: number,
): InstantViewResult<T> {
  const filtered = filterInstantRows(rows, state, view);
  const total = filtered.length;
  // Identical coercion to list()'s valueOnHand reduce (and the cached
  // loadInventoryValueOnHand): Number(x) || 0 on both factors.
  const valueOnHand = filtered.reduce(
    (acc, r) => acc + (Number(r.quantity_on_hand) || 0) * (Number(r.unit_cost) || 0),
    0,
  );
  const sorted = sortInstantRows(filtered, state.sort);
  // BOTH views paginate GROUP-AWARE — a page never cuts a SKU family.
  // Books used to take plain fixed slices on the premise that they never
  // group; Model B (mig 0234) made that false — one title is several
  // inventory_items rows — so a title whose rows straddled the boundary
  // rendered a SEPARATE header on each page, and (since the header shows
  // the SKU's full cross-page total) BOTH headers claimed all the stock.
  // The group is the unit of display, so the group must be the unit of
  // pagination. Size-run clustering stays Items-only: books are never
  // sized and the table gates that grouping off for them.
  // The LIVE server path plans its pages with this same rule within the cap
  // (planGroupAwarePage) and slices a fixed 30 rows past it (divergence #6
  // in the parity block above). The cached default Items view runs this
  // function at cache-fill time (planInstantFirstPage), so its first paint
  // is this page.
  const pages = runAwarePages(sorted, pageSize, { sizeRuns: view === 'items' });
  const pageCount = Math.max(1, pages.length);
  // ?group= (B5): the page that draws that group's header, when it forms in
  // this view; planGroupAwarePage answers a server page the same way.
  const requested =
    (state.group ? pageHoldingDisplayGroup(pages, state.group) : null) ?? state.page;
  const page = Math.min(Math.max(1, requested), pageCount);
  const pageItems = pages[page - 1] ?? [];
  let pageStartIndex = 0;
  for (let i = 0; i < page - 1; i++) pageStartIndex += pages[i]?.length ?? 0;
  return {
    total,
    valueOnHand,
    page,
    pageCount,
    pageItems,
    pageStartIndex,
    filteredRows: filtered,
  };
}

/* ---- the footer's set-wide counts (table AND cached first page) ------------ */
//
// The Items footer reads "N items · M SKUs · K rows" (the last two only when they differ). Both numbers describe the WHOLE
// filtered set, not the page, and they are computed in two places that must
// agree to the digit: the table (instant mode, over the full dataset) and the
// cached default-view loader (planInstantFirstPage, at cache-fill time), whose
// first paint the table shows before the dataset arrives. One implementation,
// called by both, is what keeps the footer from changing under the person.

/**
 * COUNT 3 — the TOP-LEVEL lines the SKU grouping renders: one per distinct
 * SKU plus one per blank-SKU row (a blank SKU is never grouped, see
 * group-by-sku.ts). KEYED ON THE RAW SKU, deliberately: groupPlacementsBySku
 * keys on the raw string, so " ABC" and "ABC" render as two lines, and
 * folding them here would make the footer under-count what the body shows.
 */
export function countDistinctSkuLines(rows: readonly { sku: string }[]): number {
  const seen = new Set<string>();
  let ungrouped = 0;
  for (const r of rows) {
    if (r.sku.trim()) seen.add(r.sku);
    else ungrouped++;
  }
  return seen.size + ungrouped;
}

/**
 * COUNT 2 — PLACEMENT rows: what the Items list renders, one row per holding
 * line and exactly one fallback row for an item with no holding (mirrors
 * expandInstantPlacementRows). `holdingLines(id)` is the item's line count.
 */
export function countPlacementRows(
  rows: readonly { id: string }[],
  holdingLines: (id: string) => number,
): number {
  let n = 0;
  for (const r of rows) n += holdingLines(r.id) || 1;
  return n;
}

/**
 * Item rows per RAW SKU over a set (blank SKUs skipped: they are never
 * grouped). The SKU-group split detector compares each header's distinct
 * item rows against this, so it must count the population the groups key on.
 */
export function countItemRowsBySku(rows: readonly { sku: string }[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) {
    if (!r.sku.trim()) continue;
    m.set(r.sku, (m.get(r.sku) ?? 0) + 1);
  }
  return m;
}

/**
 * What the table needs to present page 1 of the DEFAULT Items view exactly as
 * instant mode will, before (or without) the full dataset: the cached loader
 * computes it with the same derivation at cache-fill time and ships it next
 * to the page's rows. Every number is over the whole default view. Plain JSON
 * (it rides the data cache and the RSC payload).
 */
export interface InstantFirstPage {
  /** Pages in the group-aware derivation ("Page 1 of N"). */
  pageCount: number;
  /** Item rows on page 1, the rows shipped with this summary ("Showing 1–N"). */
  pageItemCount: number;
  /** COUNT 3 over the whole view (the footer's "M SKUs" term). */
  distinctSkus: number;
  /** COUNT 2 over the whole view (the footer's "M rows"). */
  placementRows: number;
  /** Item rows per raw SKU over the whole view, for the SKUs on page 1 only
   *  (the split detector's input). Pairs, not an object: a SKU is free text. */
  skuItemRowCounts: Array<[string, number]>;
  /**
   * Group selected (0400): records per HEADER UNIT over the whole view, for
   * the units on page 1 only: 'grp:<display group id>' for an explicit group
   * that forms, 'sku:<raw sku>' for a same-SKU family counted over the records
   * no formed group claims. The headers' split detectors compare against these
   * (the raw `skuItemRowCounts` would stamp a false "partial" on every partly
   * grouped SKU). Optional: a payload cached before Group selected has none,
   * and the table then falls back to the raw counts.
   */
  unitItemRowCounts?: Array<[string, number]>;
}

/**
 * Plan page 1 of the default Items view from the view's rows: the SAME
 * derivation instant mode runs (deriveInstantView with the default URL state,
 * group-aware pages) plus the footer counts the table would compute. `rows`
 * may span every status (the default state filters them); `holdingLines(id)`
 * is an item's holding-line count. Pure.
 */
export function planInstantFirstPage<T extends InstantModeRow>(
  rows: readonly T[],
  holdingLines: (id: string) => number,
  pageSize: number,
): { view: InstantViewResult<T>; firstPage: InstantFirstPage } {
  const view = deriveInstantView(rows, instantStateFromPageParams({}), 'items', pageSize);
  const counts = pageUnitCounts(view.filteredRows, view.pageItems);
  return {
    view,
    firstPage: {
      pageCount: view.pageCount,
      pageItemCount: view.pageItems.length,
      distinctSkus: countDistinctSkuLines(view.filteredRows),
      placementRows: countPlacementRows(view.filteredRows, holdingLines),
      skuItemRowCounts: counts.skuItemRowCounts,
      unitItemRowCounts: counts.unitItemRowCounts,
    },
  };
}

/** The whole-set record counts the headers' split detectors read, for the
 *  units on one page only: per raw SKU, and per header unit ('grp:<id>' for a
 *  formed explicit group, else 'sku:<raw>'). Shared by the planned first page
 *  and the planned server page so the two can never count differently. */
function pageUnitCounts(
  wholeSet: readonly Pick<InstantModeRow, 'id' | 'sku' | 'name' | 'display_group_id'>[],
  pageItems: readonly Pick<InstantModeRow, 'id' | 'sku' | 'name' | 'display_group_id'>[],
): { skuItemRowCounts: Array<[string, number]>; unitItemRowCounts: Array<[string, number]> } {
  const bySku = countItemRowsBySku(wholeSet);
  const onPage = new Map<string, number>();
  for (const r of pageItems) {
    const n = bySku.get(r.sku);
    if (n !== undefined) onPage.set(r.sku, n);
  }
  const units = countItemRowsByHeaderUnit(wholeSet);
  const unitsOnPage = new Map<string, number>();
  for (const r of pageItems) {
    const g = r.display_group_id ?? null;
    const gk = g ? `grp:${g}` : null;
    if (gk && units.has(gk)) unitsOnPage.set(gk, units.get(gk)!);
    else if (units.has(`sku:${r.sku}`)) unitsOnPage.set(`sku:${r.sku}`, units.get(`sku:${r.sku}`)!);
  }
  return { skuItemRowCounts: [...onPage], unitItemRowCounts: [...unitsOnPage] };
}

/** One server page planned group-aware (planGroupAwarePage). */
export interface PlannedServerPage {
  /** The page shown, clamped to [1, pageCount]. */
  page: number;
  /** Pages in the group-aware derivation ("Page X of N"). */
  pageCount: number;
  /** 0-based index of the page's first record in the whole sorted view. */
  pageStartIndex: number;
  /** Records on the page (pages run a few rows long to keep a unit whole). */
  pageItemCount: number;
  /** The page's records, in display order: the rows to read in full. */
  pageIds: string[];
  /** COUNT 3 over the whole view (the footer's "M SKUs" term). */
  distinctSkus: number;
  /** Whole-view records per raw SKU, for the SKUs on the page. */
  skuItemRowCounts: Array<[string, number]>;
  /** Whole-view records per header unit, for the units on the page. */
  unitItemRowCounts: Array<[string, number]>;
}

/**
 * Plan one server page of a list group-aware (Phase 2 of the grouping brief,
 * 2026-10-12): staff and viewers read the Items and Books lists a page at a
 * time, and fixed 30-row slices split a size run, a SKU family or a display
 * group whose members sort far apart (the reported XS alone on page 2). Given
 * the WHOLE filtered view as light rows (the server already applied the
 * filters; each row carries its display group), sort it exactly as instant
 * mode does and pack it with runAwarePages, so a staff member's page holds
 * the same units, in the same order, as a manager's. Pure.
 *
 * `revealGroupId` (?group=, B5): plan the page that draws that display
 * group's header instead of `page`, when the group forms in the view; the
 * rule deriveInstantView applies to instant mode.
 */
export function planGroupAwarePage<T extends InstantModeRow>(
  rows: readonly T[],
  sort: InstantModeSort,
  page: number,
  pageSize: number,
  view: 'items' | 'books',
  revealGroupId: string | null = null,
): PlannedServerPage {
  const sorted = sortInstantRows(rows, sort);
  const pages = runAwarePages(sorted, pageSize, { sizeRuns: view === 'items' });
  const pageCount = Math.max(1, pages.length);
  const requested = (revealGroupId ? pageHoldingDisplayGroup(pages, revealGroupId) : null) ?? page;
  const clamped = Math.min(Math.max(1, Math.floor(requested) || 1), pageCount);
  const pageItems = pages[clamped - 1] ?? [];
  let pageStartIndex = 0;
  for (let i = 0; i < clamped - 1; i++) pageStartIndex += pages[i]?.length ?? 0;
  const counts = pageUnitCounts(rows, pageItems);
  return {
    page: clamped,
    pageCount,
    pageStartIndex,
    pageItemCount: pageItems.length,
    pageIds: pageItems.map((r) => r.id),
    distinctSkus: countDistinctSkuLines(rows),
    skuItemRowCounts: counts.skuItemRowCounts,
    unitItemRowCounts: counts.unitItemRowCounts,
  };
}

/**
 * Records per HEADER UNIT over a set (Group selected, 0400): 'grp:<id>' for
 * every explicit group that forms over it (two or more of its records
 * present), 'sku:<raw sku>' for every SKU counted over the records no formed
 * group claims. Core's display rule decides both (display-units.ts), so a
 * header's split detector compares against the population it was built from.
 */
export function countItemRowsByHeaderUnit(
  rows: readonly {
    id: string;
    name: string;
    sku: string;
    display_group_id?: string | null;
  }[],
): Map<string, number> {
  const out = new Map<string, number>();
  for (const [g, n] of countItemRowsByDisplayGroup(rows)) out.set(`grp:${g}`, n);
  for (const [k, n] of countUnclaimedItemRowsBySku(rows)) out.set(`sku:${k}`, n);
  return out;
}

/* ---- placement expansion (Items page's one-line-per-rack) ------------------ */

/**
 * Client-side twin of the Items page's placementRows flatMap: expand
 * each item into one row per holding line (rack/crate/staging/unplaced),
 * or a single fallback row when it has no holdings. Field-for-field
 * identical to the server expansion so instant and server modes render
 * the same rows. Books never expand (the Books page passes no
 * placement).
 */
export function expandInstantPlacementRows<T extends { id: string; quantity_on_hand: number }>(
  items: readonly T[],
  placement: Readonly<Record<string, InstantPlacementLine[]>>,
): Array<
  T & {
    rowKey: string;
    line_quantity: number;
    placement_label: string | null;
    placement_kind: string | undefined;
  }
> {
  return items.flatMap((item) => {
    const ps = placement[item.id] ?? [];
    if (ps.length === 0) {
      return [
        {
          ...item,
          rowKey: item.id,
          line_quantity: item.quantity_on_hand,
          placement_label: null as string | null,
          placement_kind: undefined as string | undefined,
        },
      ];
    }
    return ps.map((p) => ({
      ...item,
      rowKey: `${item.id}:${p.locationId}`,
      line_quantity: p.quantity,
      placement_label: p.label as string | null,
      placement_kind: p.kind as string | undefined,
    }));
  });
}
