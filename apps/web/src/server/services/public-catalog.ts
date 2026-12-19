import 'server-only';

import { cache } from 'react';

import { LINK_UNCHECKED_DIGEST } from '@/lib/known-error-states';
import { createAdminClient } from '@/lib/supabase/admin';
import { sha256Hex } from '@/lib/token-hash';

import { ServiceError } from './context';
import { fetchAllRowsByIds, reportDegradedRead, settleAsDataError } from './lib/fetch-by-ids';
import { fetchAllRows } from './lib/paginate';
import {
  forgetOrgPublicCatalogs,
  keptPublicCatalog,
  replaceKeptPublicCatalog,
  type PublicCatalogKey,
} from './lib/public-catalog-memory';
import type { PublicAvailability, PublicCatalogItem } from '@/components/orders/public-v2/types';

/**
 * Public, link-aware catalog loader for the `/r/[token]` order page
 * (migration 0261; plan:
 * docs/superpowers/plans/2026-07-12-public-catalog-visibility-plan.md).
 *
 * ELIGIBILITY is decided by ONE SQL predicate —
 * `public.public_link_eligible_items(link_id, warehouse_id)` — shared with
 * the submit endpoint (/api/v1/public/order-requests), so what the page
 * renders and what the API accepts can never drift. The predicate encodes:
 * item active + not deleted + warehouse publicly orderable + item not
 * 'hidden' + (explicit catalog entry OR public-pool item in a public
 * category on a pool-enabled link) + link active/not expired/inside date
 * window + per-type toggle (books_enabled/items_enabled).
 *
 * SHAPE: `PublicCatalogItem` — the ONLY thing serialized into the anonymous
 * RSC payload / returned by public APIs. It deliberately has NO field for
 * cost, price, sku, rack/bin location, reserved quantities, reorder point,
 * or charter data; leaking any of those is now a compile error, not a
 * remember-to-null-it convention.
 *
 * NO SHARED DATA CACHE. Link pages do not use Next's data cache
 * (unstable_cache, 'use cache'): it labels what it keeps with the page's
 * address, which on a link page is the link itself
 * (app/token-route-cache.guard.test.ts). The link is resolved once per
 * request (resolvePublicRequestToken, React cache()).
 *
 * WHICH ITEMS ARE SHOWN IS DECIDED ON EVERY VIEW. getPublicCatalogForLink
 * calls the eligibility predicate on every render, so a Hide (ordering, item,
 * bulk or category), an entry removed from the link, a switched-off books,
 * items or public-pool setting, and a Show all take effect on the next view
 * from every server instance; the per-request cap (max_qty) comes from that
 * same answer. Only the item DETAILS are kept, for 60 s in this instance's
 * memory per (link, organization, warehouse, display mode)
 * (lib/public-catalog-memory.ts): an instance that kept them can show, for
 * up to 60 s after a change, the old public name, description, category
 * label, cover, blur placeholder, stock shown and sort order. A newly
 * eligible item the kept details do not hold makes the details load again on
 * that view. Submit re-validates every line either way.
 *
 * The recently-hidden overlay (lib/order-catalog-hidden.ts) is not used here:
 * the predicate leaves out an item hidden from ordering (0413), and it is
 * asked on every view, after any hide that committed.
 */

// ── Public schema ───────────────────────────────────────────────────────────
// PublicCatalogItem/PublicAvailability live in
// components/orders/public-v2/types.ts (types only — shared verbatim with
// the anonymous UI so server payload and client rendering can't drift).
// Re-exported here so server-side callers keep importing from the service.

export type { PublicAvailability, PublicCatalogItem };

/** Minimal link config the public read path needs. */
export interface PublicLinkConfig {
  id: string;
  organizationId: string;
  name: string;
  instructions: string | null;
  active: boolean;
  expiresAt: string | null;
  availableFrom: string | null;
  availableUntil: string | null;
  availabilityDisplay: 'exact' | 'bucket' | 'none';
  booksEnabled: boolean;
  itemsEnabled: boolean;
  includePublicPool: boolean;
  defaultMaxQty: number | null;
}

export interface PublicRequestContext {
  org: {
    id: string;
    name: string;
    logo_url: string | null;
    public_request_blurb: string | null;
  };
  /**
   * null = legacy fallback: the token matched organizations.
   * public_request_token but no links row (possible only for tokens minted
   * outside the links table after migration 0261 backfilled every org).
   */
  link: PublicLinkConfig | null;
}

/**
 * Fixed public low-stock boundary for the 'bucket' display mode. Mirrors
 * PUBLIC_LOW_STOCK_THRESHOLD in components/orders/public-v2/public-logic.ts —
 * the org's real reorder_point is confidential and never ships to anonymous
 * visitors.
 */
const PUBLIC_BUCKET_LOW_THRESHOLD = 5;

/** Hard cap on catalog size, matching the previous loader. */
export const CATALOG_LIMIT = 500;

/**
 * External cover URL to ship in the initial SSR payload. ISBN-imported books
 * store their cover in `custom_fields.thumbnail_url` — a public CDN link
 * (Open Library / Google Books) that needs no signing, so it can render with
 * the HTML. Returns the cover at FULL size (e.g. Open Library `-L`): the card
 * renders through next/image, which downscales to the exact display size and
 * re-encodes to WebP/AVIF, so shipping the large source keeps covers SHARP on
 * retina without a large byte cost. (An earlier `-L`→`-M` downsize here made
 * covers upscale ~2.5× in the 220-260px retina cells and read blurry.)
 * Returns null unless the field is a plain http(s) URL — never emits a
 * non-URL custom field onto the public page.
 */
function externalCoverUrl(customFields: Record<string, unknown> | null): string | null {
  const raw = customFields?.thumbnail_url;
  if (typeof raw !== 'string') return null;
  const url = raw.trim();
  if (!/^https?:\/\//i.test(url)) return null;
  // Under 2,000 characters, as the thumbnails route's cover fallback: the
  // field is free-form, and the kept details are sized by it
  // (PUBLIC_CATALOG_MAX_ITEMS).
  if (url.length >= 2000) return null;
  return url;
}

// ── Token → link/org resolution ─────────────────────────────────────────────

/**
 * The link's page cannot be answered right now: a read that decides it (the
 * link, its organization, the organization's public_requests module) did not
 * answer. Neither "open" nor "not found". The page reaches its error state
 * with Try again, and `digest` lets that error card say which state it is
 * ("We couldn't check this link just now": lib/known-error-states).
 */
export class PublicLinkUnavailableError extends Error {
  readonly code = 'PUBLIC_LINK_UNAVAILABLE';
  readonly digest = LINK_UNCHECKED_DIGEST;

  constructor() {
    super('This link could not be checked. Please try again.');
    this.name = 'PublicLinkUnavailableError';
  }
}

/**
 * What the three reads said.
 *
 *   resolved  the token names a link (or, for an older organization token,
 *             an organization alone) whose module is on;
 *   none      the reads answered and there is no such page: no row, or the
 *             module is off;
 *   unread    a read did not answer. Not a decision, and never treated as
 *             one: see resolvePublicRequestToken.
 */
type TokenResolution =
  { state: 'resolved'; context: PublicRequestContext } | { state: 'none' } | { state: 'unread' };

/**
 * Resolves a /r/<token> token: links-table-FIRST (the migrated "General
 * request link" carries each org's legacy token, so existing URLs land
 * here), then the organizations.public_request_token fallback for any
 * token that predates/escaped the 0261 backfill. Null means "no such page":
 * the page answers its 404 without saying whether the organization exists.
 *
 * ONCE PER REQUEST, NEVER KEPT BETWEEN REQUESTS. React cache() shares one
 * lookup between the page's metadata and the page itself within a request;
 * the next request reads again. So a link change (switched off, new token,
 * module off, new logo) shows on the very next request, with nothing to
 * expire. Submit validates fresh and fails closed either way.
 *
 * ONLY AN ANSWER IS TRUSTED. supabase-js resolves a failed read as `{ data:
 * null, error }`, the shape of "no row", so every read's error is checked,
 * and a read that did not answer is PublicLinkUnavailableError (the page's
 * error state with Try again), never "not found" and never "open".
 */
export const resolvePublicRequestToken = cache(
  async (token: string): Promise<PublicRequestContext | null> => {
    const read = await readPublicRequestToken(token);
    if (read.state === 'unread') throw new PublicLinkUnavailableError();
    return read.state === 'resolved' ? read.context : null;
  },
);

/** The three reads. `unread` when any of them did not answer. */
async function readPublicRequestToken(token: string): Promise<TokenResolution> {
  const admin = createAdminClient();
  /** Logs the read that did not answer (its code only: a message can quote request details). */
  const unread = (what: string, error: { code?: string }): TokenResolution => {
    console.error(`[public-catalog] ${what} unreadable:`, error.code || 'unknown');
    return { state: 'unread' };
  };

  // Module gate for the READ path (review finding 2026-07-12): the submit
  // route already 404s when `public_requests` is disabled, but without
  // this check a previously-shared /r/<token> URL kept rendering the full
  // catalog after an org turned the module off (entitlement boundary
  // enforced write-only). Same posture as submit: optional module, an
  // explicit enabled row is required; no row is "no such page". A module
  // state that could not be read is not that: it is `unread`.
  const moduleState = async (orgId: string): Promise<'on' | 'off' | TokenResolution> => {
    const { data, error } = await admin
      .from('organization_modules')
      .select('module_id')
      .eq('organization_id', orgId)
      .eq('module_id', 'public_requests')
      .eq('enabled', true)
      .maybeSingle();
    if (error) return unread('module state', error);
    return data ? 'on' : 'off';
  };

  // Migration 0330: the DB stores sha256(token); hash the presented
  // plaintext and compare on the hash column. Equality via the btree
  // index is fine here — see sha256Hex()'s doc comment for why a
  // timing-safe compare buys nothing on this path.
  const tokenHash = sha256Hex(token);
  const { data: linkRow, error: linkError } = await admin
    .from('public_request_links')
    .select(
      'id, organization_id, name, instructions, active, expires_at, available_from, available_until, availability_display, books_enabled, items_enabled, include_public_pool, default_max_qty',
    )
    .eq('token_hash', tokenHash)
    .maybeSingle();
  if (linkError) return unread('link', linkError);

  type LinkRow = {
    id: string;
    organization_id: string;
    name: string;
    instructions: string | null;
    active: boolean;
    expires_at: string | null;
    available_from: string | null;
    available_until: string | null;
    availability_display: 'exact' | 'bucket' | 'none';
    books_enabled: boolean;
    items_enabled: boolean;
    include_public_pool: boolean;
    default_max_qty: number | null;
  };

  const orgSelect = 'id, name, logo_url, public_request_blurb';
  type OrgRow = {
    id: string;
    name: string;
    logo_url: string | null;
    public_request_blurb: string | null;
  };

  if (linkRow) {
    const l = linkRow as LinkRow;
    const { data: orgRow, error: orgError } = await admin
      .from('organizations')
      .select(orgSelect)
      .eq('id', l.organization_id)
      .maybeSingle();
    if (orgError) return unread('organization', orgError);
    if (!orgRow) return { state: 'none' };
    const mod = await moduleState(l.organization_id);
    if (typeof mod !== 'string') return mod;
    if (mod === 'off') return { state: 'none' };
    return {
      state: 'resolved',
      context: {
        org: orgRow as OrgRow,
        link: {
          id: l.id,
          organizationId: l.organization_id,
          name: l.name,
          instructions: l.instructions,
          active: l.active,
          expiresAt: l.expires_at,
          availableFrom: l.available_from,
          availableUntil: l.available_until,
          availabilityDisplay: l.availability_display,
          booksEnabled: l.books_enabled,
          itemsEnabled: l.items_enabled,
          includePublicPool: l.include_public_pool,
          defaultMaxQty: l.default_max_qty,
        },
      },
    };
  }

  // Legacy fallback — org token without a links row. Droppable once
  // verified unused in prod (plan, locked decision 1).
  const { data: orgByToken, error: orgByTokenError } = await admin
    .from('organizations')
    .select(orgSelect)
    .eq('public_request_token_hash', tokenHash)
    .maybeSingle();
  if (orgByTokenError) return unread('organization', orgByTokenError);
  const legacyOrg = orgByToken as OrgRow | null;
  if (!legacyOrg) return { state: 'none' };
  const mod = await moduleState(legacyOrg.id);
  if (typeof mod !== 'string') return mod;
  if (mod === 'off') return { state: 'none' };
  return { state: 'resolved', context: { org: legacyOrg, link: null } };
}

/** true when the link is enabled AND inside its expiry/date window. */
export function isLinkOpen(
  link: Pick<PublicLinkConfig, 'active' | 'expiresAt' | 'availableFrom' | 'availableUntil'>,
  now: Date = new Date(),
): boolean {
  if (!link.active) return false;
  const t = now.getTime();
  if (link.expiresAt && Date.parse(link.expiresAt) <= t) return false;
  if (link.availableFrom && Date.parse(link.availableFrom) > t) return false;
  if (link.availableUntil && Date.parse(link.availableUntil) < t) return false;
  return true;
}

// ── Link-aware catalog ──────────────────────────────────────────────────────

/** One row of the eligibility predicate's answer. */
interface EligibleRow {
  item_id: string;
  max_qty: number | null;
}

/**
 * The item details kept in this instance's memory (lib/public-catalog-memory):
 * deep-frozen, because every request on the instance reads the same objects.
 */
interface KeptPublicCatalog {
  /** Eligible items of the load that are rental items: never shown, and held
   *  here so a view does not read the details again for them. */
  rentalIds: ReadonlySet<string>;
  /** Sorted for display, at most CATALOG_LIMIT. Their maxQty is not used:
   *  each view takes it from its own eligibility answer. */
  items: readonly Readonly<PublicCatalogItem>[];
  /** When more items were eligible than CATALOG_LIMIT and the list was cut:
   *  a digest of every eligible id at the read, else null. */
  cutFrom: string | null;
}

/** A digest of a set of ids, the same for the same set in any order. */
function idSetDigest(ids: readonly string[]): string {
  return sha256Hex([...ids].sort().join('\n'));
}

/**
 * Whether the kept details can answer this view. Uncut: when they hold every
 * item the fresh answer names (items no longer named are left out below). Cut
 * at CATALOG_LIMIT: only when the eligible set is unchanged, since any change
 * can change which items make the cut.
 */
function keptCovers(entry: KeptPublicCatalog, freshIds: readonly string[]): boolean {
  if (entry.cutFrom !== null) return entry.cutFrom === idSetDigest(freshIds);
  const held = new Set(entry.items.map((i) => i.id));
  return freshIds.every((id) => held.has(id) || entry.rentalIds.has(id));
}

function deepFreeze(items: PublicCatalogItem[]): readonly Readonly<PublicCatalogItem>[] {
  for (const item of items) {
    Object.freeze(item.availability);
    Object.freeze(item);
  }
  return Object.freeze(items);
}

/**
 * The link's WHOLE eligible set, in item-id order, one window of 1,000 after
 * another. One unranged read of the function answered at most 1,000 rows (the
 * data API's cap) and, with no ORDER BY, an arbitrary 1,000 of a larger set
 * that a stock write could change. A window that fails throws: a part of the
 * set is never taken for the whole.
 */
export async function readEligibleItems(
  admin: ReturnType<typeof createAdminClient>,
  linkId: string,
  warehouseId: string,
): Promise<EligibleRow[]> {
  try {
    return await fetchAllRows<EligibleRow>(
      (from, to) =>
        admin
          .rpc('public_link_eligible_items', { p_link_id: linkId, p_warehouse_id: warehouseId })
          .order('item_id', { ascending: true })
          .range(from, to) as unknown as PromiseLike<{
          data: EligibleRow[] | null;
          error: { message: string } | null;
        }>,
      { requireList: 'public_link_eligible_items' },
    );
  } catch (err) {
    const detail =
      err instanceof ServiceError ? (err.internalDetail ?? err.message) : (err as Error).message;
    throw new Error(`public catalog eligibility failed: ${detail}`);
  }
}

/** The page's order: by the name shown, then by id so ties never move. */
function pageOrder(
  a: { id: string; name: string; public_display_name: string | null },
  b: { id: string; name: string; public_display_name: string | null },
): number {
  return (
    (a.public_display_name ?? a.name).localeCompare(b.public_display_name ?? b.name) ||
    a.id.localeCompare(b.id)
  );
}

/**
 * The items the page shows: the first CATALOG_LIMIT of the eligible set by
 * display name. One rule for the page and the photo map, so every photo is for
 * a shown item and no item shown lacks one. A set of CATALOG_LIMIT or fewer is
 * shown whole and reads nothing; a larger set reads each item's name (batched,
 * three columns) and THROWS on a failed batch.
 */
export async function pickShownEligible(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  eligible: readonly EligibleRow[],
): Promise<EligibleRow[]> {
  if (eligible.length <= CATALOG_LIMIT) return [...eligible];
  const names = await fetchAllRowsByIds<{
    id: string;
    name: string;
    public_display_name: string | null;
    is_rental?: boolean | null;
  }>(
    eligible.map((r) => r.item_id),
    (batch) => (from, to) =>
      admin
        .from('inventory_items')
        .select('id, name, public_display_name, is_rental')
        .eq('organization_id', orgId)
        .in('id', batch)
        .order('id')
        .range(from, to),
  );
  // A rental item is never offered, so it takes none of the shown places.
  const offered = names.filter((n) => n.is_rental !== true);
  offered.sort(pageOrder);
  const shown = new Set(offered.slice(0, CATALOG_LIMIT).map((n) => n.id));
  return eligible.filter((r) => shown.has(r.item_id));
}

/** What the page shows and how many items the link holds in all. */
export interface PublicCatalogView {
  items: PublicCatalogItem[];
  /** Every eligible item of the link in this warehouse (the shown ones are at most CATALOG_LIMIT). */
  total: number;
}

export async function getPublicCatalogForLink(
  link: Pick<PublicLinkConfig, 'id' | 'organizationId' | 'availabilityDisplay'>,
  warehouseId: string,
): Promise<PublicCatalogItem[]> {
  return (await getPublicCatalogViewForLink(link, warehouseId)).items;
}

export async function getPublicCatalogViewForLink(
  link: Pick<PublicLinkConfig, 'id' | 'organizationId' | 'availabilityDisplay'>,
  warehouseId: string,
): Promise<PublicCatalogView> {
  const admin = createAdminClient();

  // 1. THE eligibility predicate (shared with submit), on EVERY view: which
  // items are shown and their per-request caps never come from memory.
  const eligible = await readEligibleItems(admin, link.id, warehouseId);
  if (eligible.length === 0) return { items: [], total: 0 };
  const freshIds = eligible.map((r) => r.item_id);
  const maxQtyByItem = new Map<string, number | null>(eligible.map((r) => [r.item_id, r.max_qty]));

  // 2. The item details: kept 60 s in this instance's memory, never in the
  // shared data cache (see the header). A failed read throws and is not kept.
  // A load reuses this view's eligibility answer, so it never asks twice.
  const key: PublicCatalogKey = {
    linkId: link.id,
    organizationId: link.organizationId,
    warehouseId,
    availabilityDisplay: link.availabilityDisplay,
  };
  const load = async (): Promise<KeptPublicCatalog> => ({
    ...(await (async () => {
      const loaded = await loadPublicCatalogDetails(
        admin,
        link.organizationId,
        await pickShownEligible(admin, link.organizationId, eligible),
        link.availabilityDisplay,
      );
      return { items: deepFreeze(loaded.items), rentalIds: loaded.rentalIds };
    })()),
    cutFrom: eligible.length > CATALOG_LIMIT ? idSetDigest(freshIds) : null,
  });
  const count = (entry: KeptPublicCatalog) => entry.items.length;
  let entry = await keptPublicCatalog(key, load, count);
  if (!keptCovers(entry, freshIds)) {
    // A Show (or a cut list whose eligible set changed): load the details
    // again on this view, so a newly eligible item appears now.
    entry = await replaceKeptPublicCatalog(key, entry, load, count);
  }

  // 3. Only what this view's answer names, with this view's caps. Each request
  // gets its own array and item objects; the nested availability object is
  // the kept one, frozen.
  return {
    items: entry.items
      .filter((item) => maxQtyByItem.has(item.id))
      .map((item) => ({ ...item, maxQty: maxQtyByItem.get(item.id) ?? null })),
    // A rental item is lent through Rentals and never counted as offered.
    total: freshIds.filter((id) => !entry.rentalIds.has(id)).length,
  };
}

/**
 * Drops every public request link's kept item details of `organizationId` on
 * THIS server instance, at once, so this instance reads them again. Which
 * items are shown never depended on it: every view asks the eligibility
 * predicate. Answers how many kept entries were dropped. Reads nothing and
 * never throws.
 */
export async function expireOrgPublicCatalogs(organizationId: string): Promise<number> {
  return forgetOrgPublicCatalogs(organizationId);
}

/** The display details of the eligible items, sorted for display and cut at
 *  CATALOG_LIMIT. THROWS on a failed item or reservation read. */
async function loadPublicCatalogDetails(
  admin: ReturnType<typeof createAdminClient>,
  orgId: string,
  eligible: readonly EligibleRow[],
  availabilityDisplay: 'exact' | 'bucket' | 'none',
): Promise<{ items: PublicCatalogItem[]; rentalIds: Set<string> }> {
  const maxQtyByItem = new Map<string, number | null>(
    eligible.map((r) => [r.item_id, r.max_qty]),
  );
  const eligibleIds = eligible.map((r) => r.item_id);

  // Item rows for the eligible set. ONLY public-safe columns are selected —
  // never unit_cost, retail_price, sku, reorder_point, bin_location,
  // charter_id, or custom_fields.
  type ItemRow = {
    id: string;
    name: string;
    public_display_name: string | null;
    public_description: string | null;
    quantity_on_hand: number | null;
    item_type: string | null;
    category_id: string | null;
    custom_fields: Record<string, unknown> | null;
    is_rental?: boolean | null;
  };
  //
  // Batched (100 ids per request) and THROWS on a failed batch. The old
  // 200-id chunks ignored their errors, so a failed chunk silently dropped
  // its items from the public catalog; this loader's answer is kept for
  // 60 s, and a throw is never kept, whereas a short list was served for
  // 60 s.
  const allItems = await fetchAllRowsByIds<ItemRow>(
    eligibleIds,
    (batch) => (from, to) =>
      admin
        .from('inventory_items')
        .select(
          'id, name, public_display_name, public_description, quantity_on_hand, item_type, category_id, custom_fields, is_rental',
        )
        .eq('organization_id', orgId)
        .in('id', batch)
        .order('id')
        .range(from, to),
  );

  // A rental item is lent and returned through Rentals; it is never offered.
  const rentalIds = new Set(allItems.filter((i) => i.is_rental === true).map((i) => i.id));
  const items = allItems.filter((i) => !rentalIds.has(i.id));
  items.sort(pageOrder);
  const page = items.slice(0, CATALOG_LIMIT);
  if (page.length === 0) return { items: [], rentalIds };
  const pageIds = page.map((i) => i.id);
  const categoryIds = [
    ...new Set(page.map((i) => i.category_id).filter((v): v is string => Boolean(v))),
  ];

  // Reservations (only when a stock signal ships), category labels, and
  // LQIP blurs in parallel. Signed thumbnail URLs stay deferred to the client.
  //
  // All three are batched: a page is up to CATALOG_LIMIT ids, and one `.in()`
  // past ~215 uuids answers 414 locally and fails as "fetch failed" in
  // production after ~7 s of retries. Their errors used to be ignored, so a
  // failed reservation read showed reserved stock as available. Reservations
  // decide the availability shown, so a failed batch THROWS (never cached).
  // Categories and blur placeholders are cosmetic: they degrade, reported.
  const [rsRows, categoriesRes, lqipRes] = await Promise.all([
    availabilityDisplay === 'none'
      ? Promise.resolve([] as Array<{ item_id: string; quantity: number }>)
      : fetchAllRowsByIds<{ item_id: string; quantity: number }>(
          pageIds,
          (batch) => (from, to) =>
            admin
              .from('stock_reservations')
              .select('item_id, quantity')
              .eq('organization_id', orgId)
              .in('item_id', batch)
              .is('released_at', null)
              .order('id')
              .range(from, to),
        ),
    settleAsDataError(
      fetchAllRowsByIds<{ id: string; name: string }>(
        categoryIds,
        (batch) => (from, to) =>
          admin
            .from('categories')
            .select('id, name')
            .eq('organization_id', orgId)
            .in('id', batch)
            .order('id')
            .range(from, to),
      ),
    ),
    settleAsDataError(
      fetchAllRowsByIds<{ item_id: string; lqip: string | null }>(
        pageIds,
        (batch) => (from, to) =>
          admin
            .from('item_images')
            .select('item_id, lqip, is_primary, sort_order')
            .eq('organization_id', orgId)
            .in('item_id', batch)
            .not('lqip', 'is', null)
            .order('is_primary', { ascending: false })
            .order('sort_order', { ascending: true })
            .order('id')
            .range(from, to),
      ),
    ),
  ]);
  if (categoriesRes.error) {
    reportDegradedRead('public_catalog.categories', categoriesRes.error.message, {
      categories: categoryIds.length,
    });
  }
  if (lqipRes.error) {
    reportDegradedRead('public_catalog.lqip', lqipRes.error.message, { items: pageIds.length });
  }

  const reservedByItem = new Map<string, number>();
  for (const row of rsRows) {
    reservedByItem.set(row.item_id, (reservedByItem.get(row.item_id) ?? 0) + Number(row.quantity));
  }
  const categoryNameById = new Map<string, string>();
  for (const c of (categoriesRes.data ?? []) as Array<{ id: string; name: string }>) {
    categoryNameById.set(c.id, c.name);
  }
  const lqipByItem = new Map<string, string>();
  for (const row of (lqipRes.data ?? []) as Array<{ item_id: string; lqip: string | null }>) {
    if (!lqipByItem.has(row.item_id) && row.lqip) lqipByItem.set(row.item_id, row.lqip);
  }

  const shown = page.map((it): PublicCatalogItem => {
    const net = Math.max(
      0,
      (Number(it.quantity_on_hand) || 0) - (reservedByItem.get(it.id) ?? 0),
    );
    let availability: PublicAvailability;
    if (availabilityDisplay === 'exact') {
      availability = { kind: 'exact', count: net };
    } else if (availabilityDisplay === 'bucket') {
      availability = {
        kind: 'bucket',
        level:
          net <= 0
            ? 'out_of_stock'
            : net <= PUBLIC_BUCKET_LOW_THRESHOLD
              ? 'low_stock'
              : 'in_stock',
      };
    } else {
      availability = { kind: 'none' };
    }
    return {
      id: it.id,
      displayName: it.public_display_name?.trim() || it.name,
      publicDescription: it.public_description ?? null,
      itemType: it.item_type ?? null,
      categoryId: it.category_id ?? null,
      categoryLabel: it.category_id ? categoryNameById.get(it.category_id) ?? null : null,
      // Ship external cover URLs in the initial payload so the browser starts
      // downloading them with the HTML instead of waiting for the deferred
      // client thumbnail fetch (JS + a round-trip). Only public CDN covers
      // (ISBN-imported books) qualify — signed product photos stay deferred
      // (signing 100+ URLs would slow first paint). The client fetch still
      // runs and fills in the signed photos + re-confirms these covers.
      imageUrl: externalCoverUrl(it.custom_fields),
      lqip: lqipByItem.get(it.id) ?? null,
      availability,
      maxQty: maxQtyByItem.get(it.id) ?? null,
    };
  });
  return { items: shown, rentalIds };
}

// (The transitional CatalogItem adapter — toLegacyCatalogItems — and the
// legacy getPublicBookCatalog(orgId, …) export were removed in P4: the
// public UI now renders PublicCatalogItem directly, so the anonymous
// payload simply never carries sku/price/charter/reserved fields, not even
// as empty strings/zeros.)
