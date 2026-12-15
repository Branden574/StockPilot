import 'server-only';

// Data loaders for /dashboard/orders/new (storefront picker).
//
// WHY THIS LIVES OUTSIDE page.tsx (perf plan P3, 2026-07-01):
// `unstable_cache`'s implicit key includes a hash of the wrapped
// closure, so every edit to the module containing a cached loader
// rotates its cache key on deploy. While these loaders lived in
// page.tsx, every UI tweak hard-reset the catalog/thumb-map/charters
// caches — the owner's "reload right after deploy" always hit the
// fully cold path. In this rarely-touched module, UI edits no longer
// annihilate the caches. Keep UI concerns out of this file.

import { randomUUID } from 'node:crypto';

import { unstable_cache } from 'next/cache';

import type { StorefrontCatalogData } from '@/components/orders/storefront/orders-storefront';
import type { AisleSummary, CatalogItem, StorefrontCharter } from '@/components/orders/v2/types';
import { heldMembership, orderCatalogLastHideAtOf } from '@/lib/auth/request-context-bundle';
import { createAdminClient } from '@/lib/supabase/admin';
import { encodedInValueLength, IN_FILTER_MAX_ENCODED_CHARS } from '@/lib/supabase/in-filter';
import { createClient } from '@/lib/supabase/server';
import {
  fetchAllRowsByIds,
  mapIdBatches,
  settleAsDataError,
} from '@/server/services/lib/fetch-by-ids';
import { ServiceError } from '@/server/services/context';
import {
  CACHE_ENTRY_WARN_BYTES,
  cacheEntryBytes,
  claimHourlyLogSlot,
  tripCacheEntrySize,
} from '@/server/services/lib/cache-entry-size';
import { LOOKUP_ROW_CEILING, reportLookupCeiling } from '@/server/services/lib/lookup-ceiling';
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
import {
  ordersCatalogTag,
  ordersCatalogWarehouseTag,
  startEarlyHiddenRead,
  withoutRecentlyHidden,
} from '@/server/services/lib/order-catalog-hidden';
import { ordersPhotoMapTag } from '@/server/services/lib/orders-photo-map-tag';
import { fetchAllRows, PAGE_SIZE } from '@/server/services/lib/paginate';
import {
  signatureHasTimeLeft,
} from '@/server/services/lib/photo-signature-age';
import { SIGN_PATHS_PER_CALL } from '@/server/services/lib/storage-sign-limiter';

import type { Role } from '@stockpilot/core';

/**
 * Catalog items + thumbnail media merged into the streamed payload.
 *
 * PAYLOAD DIET: an item that has a resolved thumbnail URL ships with
 * `lqip: null` — the blur-up only matters while no real image URL
 * exists, and 350 inline base64 blurs were dead weight in the RSC
 * payload. Items whose URL failed to sign keep their lqip so cards
 * still blur-up instead of flashing the glyph.
 *
 * The media map is warehouse-wide, but it is only ever used to decorate
 * the items the caller's scope returned; the map itself never leaves
 * the server.
 */
export async function loadCatalogBundle(
  viewer: CatalogViewer,
  warehouseId: string,
): Promise<StorefrontCatalogData> {
  const { organizationId } = viewer;
  const [items, mediaMap] = await Promise.all([
    loadCatalogItems(viewer, warehouseId),
    // A thrown batch-sign failure is deliberately NOT cached (see the
    // map fn); degrade to a photo-less catalog for THIS request and
    // let the next one retry instead of rejecting the Suspense
    // boundary into the error page.
    loadCatalogThumbMapCached(organizationId, warehouseId).catch((err) => {
      console.warn(
        `[orders-new] thumb map unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
      return {} as Record<string, CatalogItemMedia>;
    }),
  ]);

  const merged = items.map((it) => {
    const media = mediaMap[it.id];
    if (!media) return it;
    return {
      ...it,
      imageUrl: media.url,
      lqip: media.url ? null : media.lqip,
    };
  });

  // servedId names this render's payload for the storefront's staleness clock
  // (review F4): a payload the router cache restores keeps its first-seen time.
  return { items: merged, aisles: buildAisles(merged), servedId: randomUUID() };
}

/**
 * Warehouse-scoped thumbnail-URL map, cached INDEPENDENTLY of the
 * stock loader. Decoupled cadences: stock stays fresh at 60s, the URL
 * map recomputes at most every 4 hours — safe because the signed URLs
 * are 30-day valid. Thumbnails aren't access-scoped (any org member
 * who can open the picker may see product photos), so no accessKey in
 * the cache key.
 *
 * Also carries each item's LQIP blur: image rows change on the same
 * cadence as their thumbnails, so pulling the blurs out of the stock
 * loader saves that loader an entire item_images query.
 *
 * One entry per ACTIVE, non-deleted item of the warehouse with a photo.
 */
export interface CatalogItemMedia {
  url: string | null;
  /** Only when `url` is null (the blur-up is for a card with no photo URL). */
  lqip: string | null;
}

/** Signed URLs valid 30 days; the 4h map cadence re-signs well inside it. */
const THUMB_SIGNED_URL_TTL_SEC = 30 * 24 * 60 * 60;
const THUMB_TRANSFORM_WIDTH = 200;
/**
 * Legacy transform signs are individual POSTs to Supabase storage —
 * cap the parallelism so a catalog with hundreds of pre-0122 images
 * (ACE had 270) doesn't fire an unbounded sign storm per recompute.
 * The admin thumbnail backfill (api/admin/backfill-item-thumbs) shrinks
 * this branch to zero; the cap protects any org that hasn't been
 * backfilled yet.
 */
const TRANSFORM_SIGN_CONCURRENCY = 20;
/**
 * FAIL-CLOSED threshold: if more than this fraction of attempted signs
 * fail, THROW so unstable_cache does not persist a partially photo-less
 * map for 4h (a storage blip would otherwise blank images until the
 * next recompute). Below the threshold, isolated per-path failures
 * degrade to lqip-only for just those items.
 */
const SIGN_FAILURE_THROW_RATIO = 0.1;
/**
 * Paths per createSignedUrls call: NEVER more than 1000. storage-js sends
 * every path of one call in ONE JSON body (POST /object/sign/{bucket}), and
 * storage-api refuses it past two limits. Its body schema caps `paths` at
 * maxItems MAX_OBJECTS_PER_REQUEST = 1000 (src/storage/limits.ts, since
 * v1.60.21, 2026-06-18, supabase/storage#1160; still 1000 in v1.79.20), a 400
 * for the whole call at the 1,001st photographed item. And its Fastify
 * server's default 1 MiB body limit (a 413) would stop an older storage at
 * ~8,450 paths of ~120 bytes (`{org}/items/{item}/{file}`). Either way the
 * whole map threw: no photos for anyone. 1000 paths is ~120 KB per body.
 *
 * SIGN_PATHS_PER_CALL (1000) is imported from storage-sign-limiter.ts, shared
 * with the item-image batch signer (L17).
 */
/**
 * The map is a whole entry while it fits the entry budget and is stored in
 * pieces past it (F11-2): Next 16 stores no unstable_cache entry over 2 MiB
 * (about 3,970 photographed items at ~528 bytes each), and past that every
 * visit re-paged the image rows and re-signed every photo. The size warning
 * that stood here is gone with the cliff; what remains is the piece over its
 * budget (skewed ids), reported below.
 *
 * Every cached value (the whole map and each piece) carries the time it was
 * signed. unstable_cache serves a stale entry once while it recomputes, so a
 * value can be older than its 4 hour life; an address is never handed out with
 * under one day of its signature left (signatureHasTimeLeft), and the map is
 * then built for that visit without the cache, by the same builder and under
 * the same fail-closed rule.
 */
interface ThumbMapValue {
  signedAt: string;
  media: Record<string, CatalogItemMedia>;
}

async function buildCatalogThumbMap(
  organizationId: string,
  warehouseId: string,
  slice: UuidSlice | null,
): Promise<ThumbMapValue> {
  const supabase = createAdminClient();
  // Mirror the catalog loader's item scoping with an inner join on
  // inventory_items so only this warehouse's images get signed.
  //
  // EVERY image row, paged past PostgREST's 1000-row max_rows. The single
  // read here was silently cut at 1000 rows, so once a warehouse held more
  // image rows than that, photos went missing for whatever sorted last (Warehouse A
  // held 613 on 2026-09-25, the day the item catalog's own 500-row limit
  // hid 65 items). id breaks ties so every page reads the same global order
  // and "first row per item" below means the same row it always did.
  //
  // NOT-DELETED items only. With only org + warehouse on the join, every
  // soft-deleted item that ever had a photo kept a map entry and a signed
  // URL. ARCHIVED items keep theirs, on purpose: an archived item is back in
  // the catalog within 60 s when it is unarchived or auto-restored by
  // arriving stock (0266), and this map is cached for 4 h, so dropping them
  // would show a restored item with no photo for hours. A soft-deleted item
  // brought back (RecoveryService.restore, rare) waits for the next rebuild,
  // up to 4 h, the same as a new item. is_rental and is_bundle are NOT
  // filtered either: rental photos come from this map too.
  // With `!inner`, a filter on the embed filters the image rows themselves
  // (PostgREST "top-level filtering"), and each page's builder applies it.
  //
  // NOT ONE SNAPSHOT: each page is its own request, so an image row deleted
  // between two page reads shifts the later rows up and one can be skipped
  // (an insert can repeat one; the first row per item still wins). Low: it
  // needs a photo change while the pages are being read, and the next
  // recompute (within 4 h) heals it. One snapshot would need an RPC, a
  // migration.
  type ImageRow = {
    item_id: string;
    lqip: string | null;
    thumb_path: string | null;
    storage_path: string | null;
  };
  let data: ImageRow[];
  try {
    data = await fetchAllRows<ImageRow>((from, to) => {
      let q = supabase
        .from('item_images')
        .select(
          'item_id, lqip, thumb_path, storage_path, is_primary, sort_order, item:inventory_items!inner(warehouse_id)',
        )
        .eq('organization_id', organizationId)
        .eq('item.warehouse_id', warehouseId)
        .is('item.deleted_at', null);
      // A piece reads only the images of the items whose id is in its slice
      // (item_images.item_id: all the rows of one item are in one slice, so
      // "first row per item" below picks the row the whole read picks).
      if (slice?.gte) q = q.gte('item_id', slice.gte);
      if (slice?.lt) q = q.lt('item_id', slice.lt);
      return q
        .order('is_primary', { ascending: false })
        .order('sort_order', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to) as unknown as PromiseLike<{
        data: ImageRow[] | null;
        error: { message: string } | null;
      }>;
    });
  } catch (err) {
    // THROW, never an empty map: a failed read cached as {} would blank
    // every photo for 4h. loadCatalogBundle catches, so this request goes
    // photo-less and the next one retries. Any failed page fails the read.
    const cause =
      err instanceof ServiceError
        ? (err.internalDetail ?? err.message)
        : err instanceof Error
          ? err.message
          : String(err);
    throw new Error(`thumb map image rows read failed: ${cause}`);
  }

  // First row per item wins (is_primary DESC + sort_order ASC).
  const rowByItem = new Map<
    string,
    { lqip: string | null; thumbPath: string | null; storagePath: string | null }
  >();
  for (const row of data) {
    if (!rowByItem.has(row.item_id)) {
      rowByItem.set(row.item_id, {
        lqip: row.lqip ?? null,
        thumbPath: row.thumb_path ?? null,
        storagePath: row.storage_path ?? null,
      });
    }
  }

  // BATCH signing: createSignedUrls calls of up to SIGN_PATHS_PER_CALL
  // paths cover every pre-generated thumb; only legacy rows without a
  // thumb_path (uploads predating migration 0122) need individual
  // transform signs, because createSignedUrls doesn't support transforms.
  //
  // PAYLOAD DIET (as loadCatalogBundle): an entry keeps its lqip only
  // while it has no URL. Every reader drops the blur once a URL exists, so
  // storing it next to one only made the cached map bigger.
  const media: Record<string, CatalogItemMedia> = {};
  const thumbBatch: Array<{ itemId: string; path: string }> = [];
  const transformBatch: Array<{ itemId: string; path: string }> = [];
  for (const [itemId, row] of rowByItem) {
    // Sign the MASTER (storage_path), not the 200px thumb: the storefront
    // card renders through next/image (SfPhoto), whose optimizer downscales
    // the master to the exact retina cell + AVIF/WebP + 24h edge cache.
    // Feeding a 200px thumb to a plain <img> made it upscale (blurry on
    // retina). The batched createSignedUrls calls cover all masters — same
    // signing cost as before. thumb_path is the fallback if a row somehow
    // lacks a master; the legacy transform branch is now unused.
    const path = row.storagePath ?? row.thumbPath;
    if (path) thumbBatch.push({ itemId, path });
    else if (row.lqip) media[itemId] = { url: null, lqip: row.lqip };
  }

  // The time the addresses are signed: taken before the first call, so it
  // is never later than any of them (the age guard reads it).
  const signedAt = new Date().toISOString();
  let failedSigns = 0;
  const attemptedSigns = thumbBatch.length + transformBatch.length;

  // One call at a time: the chunks exist to keep each request body small,
  // not to add parallel load on storage.
  for (let i = 0; i < thumbBatch.length; i += SIGN_PATHS_PER_CALL) {
    const chunk = thumbBatch.slice(i, i + SIGN_PATHS_PER_CALL);
    const { data: signed, error } = await supabase.storage
      .from('item-images')
      .createSignedUrls(
        chunk.map((t) => t.path),
        THUMB_SIGNED_URL_TTL_SEC,
      );
    // THROW on whole-batch failure so unstable_cache does NOT persist
    // a photo-less map for 4h (same throw-don't-cache posture as the
    // signers in item-images.ts). loadCatalogBundle catches → the
    // page degrades to glyph/lqip cards and the next visit retries.
    // Any failed chunk fails the whole map.
    if (error) {
      throw new Error(
        `thumb batch sign failed (paths ${i + 1}-${i + chunk.length} of ${thumbBatch.length}): ${error.message}`,
      );
    }
    const urlByPath = new Map<string, string>();
    for (const s of signed ?? []) {
      if (s.path && s.signedUrl && !s.error) urlByPath.set(s.path, s.signedUrl);
    }
    for (const t of chunk) {
      const row = rowByItem.get(t.itemId)!;
      const url = urlByPath.get(t.path) ?? null;
      if (url) {
        media[t.itemId] = { url, lqip: null };
      } else {
        failedSigns += 1;
        if (row.lqip) media[t.itemId] = { url: null, lqip: row.lqip };
      }
    }
  }

  // Legacy no-thumb rows: individually signed 200px transforms, in
  // bounded chunks (see TRANSFORM_SIGN_CONCURRENCY).
  for (let i = 0; i < transformBatch.length; i += TRANSFORM_SIGN_CONCURRENCY) {
    const chunk = transformBatch.slice(i, i + TRANSFORM_SIGN_CONCURRENCY);
    await Promise.all(
      chunk.map(async ({ itemId, path }) => {
        const row = rowByItem.get(itemId)!;
        try {
          const { data: t, error } = await supabase.storage
            .from('item-images')
            .createSignedUrl(path, THUMB_SIGNED_URL_TTL_SEC, {
              transform: {
                width: THUMB_TRANSFORM_WIDTH,
                height: THUMB_TRANSFORM_WIDTH,
                resize: 'cover',
              },
            });
          const url = error ? null : (t?.signedUrl ?? null);
          if (url) {
            media[itemId] = { url, lqip: null };
          } else {
            failedSigns += 1;
            if (row.lqip) media[itemId] = { url: null, lqip: row.lqip };
          }
        } catch {
          failedSigns += 1;
          if (row.lqip) media[itemId] = { url: null, lqip: row.lqip };
        }
      }),
    );
  }

  // FAIL-CLOSED: a mostly-failed sign pass must not become the 4h
  // truth. Throwing skips the cache write; the next request retries.
  // Counted over every chunk: the ratio is the map's, not one call's.
  if (attemptedSigns > 0 && failedSigns / attemptedSigns > SIGN_FAILURE_THROW_RATIO) {
    throw new Error(
      `thumb map sign failure ratio too high (${failedSigns}/${attemptedSigns}) — not caching`,
    );
  }

  return { signedAt, media };
}

/**
 * The stated keys of the two photo maps. unstable_cache keys an entry on the
 * callback's COMPILED text plus the key parts, and that text can change with
 * any edit to a module in the same chunk and can differ between two chunks of
 * one build, so two routes could keep two copies of one entry and an unrelated
 * edit could throw every entry away. The callbacks below state their own text
 * instead (their toString answers the constant), so the key is the constant in
 * every chunk and every build, and it moves ONLY when the constant is bumped:
 * bump it only to mean "drop every stored entry". The source pin in
 * orders-new-catalog.stated-keys.test.ts asks the question in the same commit
 * as any edit to the builders. Earlier keys were the compiled text plus
 * 'orders-new-thumbmap-v4' (whole map) and 'orders-new-thumbmap-piece-v1'.
 */
export const ORDERS_NEW_THUMB_MAP_KEY = 'orders-new-thumbmap-v5';

/** The pieces' own stated key (same rule). */
export const ORDERS_NEW_THUMB_MAP_PIECE_KEY = 'orders-new-thumbmap-piece-v2';

/**
 * The whole map, or a marker when its measured size is past the entry budget
 * (the pieces then hold it).
 */
async function buildCatalogThumbMapOrMarker(
  organizationId: string,
  warehouseId: string,
): Promise<ThumbMapValue | SplitMarker> {
  const built = await buildCatalogThumbMap(organizationId, warehouseId, null);
  const bytes = cacheEntryBytes(built);
  if (bytes > SPLIT_ENTRY_BUDGET_BYTES) return { cacheSplit: splitCountFor(bytes) };
  return built;
}

/** One piece of a split map: the photographed items whose id is in one slice. */
async function buildCatalogThumbMapPiece(
  organizationId: string,
  warehouseId: string,
  count: SplitCount,
  index: number,
): Promise<ThumbMapValue> {
  const piece = await buildCatalogThumbMap(organizationId, warehouseId, uuidSlice(count, index));
  if (cacheEntryBytes(piece) > SPLIT_ENTRY_BUDGET_BYTES) throw new Error(SPLIT_PIECE_OVER_BUDGET);
  return piece;
}

const buildCatalogThumbMapKeyed = Object.defineProperty(
  (organizationId: string, warehouseId: string) =>
    buildCatalogThumbMapOrMarker(organizationId, warehouseId),
  'toString',
  { value: () => ORDERS_NEW_THUMB_MAP_KEY },
);

const buildCatalogThumbMapPieceKeyed = Object.defineProperty(
  (organizationId: string, warehouseId: string, count: SplitCount, index: number) =>
    buildCatalogThumbMapPiece(organizationId, warehouseId, count, index),
  'toString',
  { value: () => ORDERS_NEW_THUMB_MAP_PIECE_KEY },
);

// The organization's own tag too (F11 photo writes): a photo write expires that
// organization's maps and no other's. The global tag stays on the entry.
const loadCatalogThumbMapEntryCached = (
  forOrganizationId: string,
  forWarehouseId: string,
): Promise<ThumbMapValue | SplitMarker> =>
  unstable_cache(buildCatalogThumbMapKeyed, [ORDERS_NEW_THUMB_MAP_KEY], {
    revalidate: 4 * 60 * 60,
    tags: ['orders-new-thumbmap', ordersPhotoMapTag(forOrganizationId)],
  })(forOrganizationId, forWarehouseId);

const loadCatalogThumbMapPieceCached = (
  forOrganizationId: string,
  forWarehouseId: string,
  forCount: SplitCount,
  forIndex: number,
): Promise<ThumbMapValue> =>
  unstable_cache(buildCatalogThumbMapPieceKeyed, [ORDERS_NEW_THUMB_MAP_PIECE_KEY], {
    revalidate: 4 * 60 * 60,
    tags: ['orders-new-thumbmap', ordersPhotoMapTag(forOrganizationId)],
  })(forOrganizationId, forWarehouseId, forCount, forIndex);

/**
 * The map the pages read: item id to its photo address (or blur). Whole or in
 * pieces, the same object; all of it or a throw (a failed piece, a piece past
 * the 10 % rule, or one that cannot be rebuilt fails the read, so the page
 * shows no photos for this request and the next one retries). Service-role
 * reads exactly as scoped as before; callers decorate only their own items.
 */
export async function loadCatalogThumbMapCached(
  organizationId: string,
  warehouseId: string,
): Promise<Record<string, CatalogItemMedia>> {
  const entry = await loadCatalogThumbMapEntryCached(organizationId, warehouseId);
  if (!isSplitMarker(entry)) {
    if (signatureHasTimeLeft(entry.signedAt, THUMB_SIGNED_URL_TTL_SEC)) return entry.media;
    return (await buildCatalogThumbMap(organizationId, warehouseId, null)).media;
  }
  try {
    const pieces = await Promise.all(
      Array.from({ length: entry.cacheSplit }, (_, index) =>
        loadCatalogThumbMapPieceCached(organizationId, warehouseId, entry.cacheSplit, index),
      ),
    );
    // One piece with under a day left: the whole answer is built again, so no
    // expired address is ever mixed in with fresh ones.
    if (!pieces.every((p) => signatureHasTimeLeft(p.signedAt, THUMB_SIGNED_URL_TTL_SEC))) {
      return (await buildCatalogThumbMap(organizationId, warehouseId, null)).media;
    }
    return Object.assign({}, ...pieces.map((p) => p.media)) as Record<string, CatalogItemMedia>;
  } catch (err) {
    if (!isPieceOverBudget(err)) throw err;
    // A slice holds far more than its share (skewed ids): build the map whole
    // for this visit, uncached (the state before pieces), and say so once an hour.
    const built = await buildCatalogThumbMap(organizationId, warehouseId, null);
    if (claimHourlyLogSlot(`log:orders_new_thumbmap_piece:${warehouseId}`)) {
      console.warn(
        `[orders-new] thumb map for warehouse ${warehouseId}: a piece is over the entry budget, building the map whole for this visit; Next does not cache an entry over 2 MB`,
      );
    }
    void tripCacheEntrySize({
      entry: 'orders_new_thumbmap_piece',
      tag: 'cache_entry_split.orders_new_thumbmap_piece',
      bytes: cacheEntryBytes(built),
      organizationId,
      warehouseId,
      count: Object.keys(built.media).length,
    });
    return built.media;
  }
}

/**
 * Charters per warehouse change rarely — cache for 5 minutes. Same
 * admin-client + page-perimeter argument as the catalog cache.
 *
 * `address` (jsonb) rides along so the delivery-request assistant can print a
 * street address on the success screen WITHOUT a server round-trip inside the
 * click handler. That matters: window.open must run in the same tick as the
 * click or the browser blocks the popup, so any await before it is fatal.
 *
 * The key is v2 because the returned SHAPE changed. Leaving it at v1 would let
 * up-to-5-minute-old entries without `address` linger after the deploy, and the
 * address would silently be missing for the first users — the same trap the
 * thumbmap loader above documents.
 */
const loadChartersForWarehouseCached = unstable_cache(
  async (warehouseId: string): Promise<StorefrontCharter[] | SplitMarker> => {
    const { sites, lastLinkId, hitCeiling } = await readWarehouseSites(warehouseId, null);
    if (hitCeiling) {
      reportLookupCeiling('orders_new.delivery_sites', { warehouseId });
    }
    // No size warning for this entry (#1051 had one): past the budget it is
    // stored in pieces, so there is no 2 MB cliff to warn about. The piece
    // over-budget report (loadChartersForWarehouse) is the signal that remains.
    const siteBytes = cacheEntryBytes(sites);
    // Past the entry budget Next would not store this value (2 MB), and every
    // visit would read every link again. Answer a marker instead and keep the
    // sites in pieces (loadChartersForWarehouse). `upTo` carries the ceiling's
    // cut: the pieces read the same first links by charter id, no more.
    if (siteBytes > SPLIT_ENTRY_BUDGET_BYTES) {
      return { cacheSplit: splitCountFor(siteBytes), upTo: hitCeiling ? lastLinkId : null };
    }
    return sites;
  },
  ['orders-new-v2-charters-v2'],
  { revalidate: 300, tags: ['orders-new-v2-charters'] },
);

/** One piece of a split sites entry: the links whose charter id is in one slice. */
const loadChartersPieceCached = unstable_cache(
  async (
    warehouseId: string,
    count: SplitCount,
    index: number,
    upTo: string | null,
  ): Promise<StorefrontCharter[]> => {
    const { sites } = await readWarehouseSites(warehouseId, { slice: uuidSlice(count, index), upTo });
    if (cacheEntryBytes(sites) > SPLIT_ENTRY_BUDGET_BYTES) throw new Error(SPLIT_PIECE_OVER_BUDGET);
    return sites;
  },
  ['orders-new-v2-charters-piece-v1'],
  { revalidate: 300, tags: ['orders-new-v2-charters'] },
);

/** By name, then id: the returns chooser's rule (readDeliverySites). */
const bySiteNameThenId = (a: StorefrontCharter, b: StorefrontCharter) =>
  a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/**
 * The active sites of a warehouse's links, by name then id. `piece` null reads
 * every link (up to LOOKUP_ROW_CEILING); a piece reads only the links whose
 * charter id is in its slice, and none past `upTo` (the last link the whole
 * read reached, so a piece never reads a link the whole read would not).
 */
/** Exported for the equality test (orders-new-catalog.delivery-sites-split.test.ts); callers use loadChartersForWarehouse. */
export async function readWarehouseSites(
  warehouseId: string,
  piece: { slice: UuidSlice; upTo: string | null } | null,
): Promise<{ sites: StorefrontCharter[]; lastLinkId: string | null; hitCeiling: boolean }> {
  const supabase = createAdminClient();
  // Every link, page by page, ordered by charter (the table has no id
  // column; its key is warehouse + charter). One read with no order and no
  // range answered an arbitrary 1000 past 1000 links on this warehouse, and
  // archived charters' links count too (the status filter runs below), so
  // the rest of the sites were missing here and in the phone's order sites,
  // which this loader also serves (B47). The charter order only keeps the
  // pages stable; the sites are returned by name (below). The read stops at
  // LOOKUP_ROW_CEILING links (the first by charter), reported once per fill:
  // the cached value is then those links' active sites, by name.
  type LinkRow = { charter: unknown };
  let pairs: LinkRow[];
  try {
    pairs = await fetchAllRows<LinkRow>(
      (from, to) => {
        let q = supabase
          .from('warehouse_charters')
          .select('charter:charters!inner (id, name, code, status, address)')
          .eq('warehouse_id', warehouseId);
        if (piece?.slice.gte) q = q.gte('charter_id', piece.slice.gte);
        if (piece?.slice.lt) q = q.lt('charter_id', piece.slice.lt);
        if (piece?.upTo) q = q.lte('charter_id', piece.upTo);
        return q
          .order('charter_id', { ascending: true })
          .range(from, to) as unknown as PromiseLike<{
          data: LinkRow[] | null;
          error: { message: string } | null;
        }>;
      },
      { cap: LOOKUP_ROW_CEILING },
    );
  } catch (err) {
    // THROW, never []: a failed read cached as "this warehouse services no
    // sites" would hide every delivery site for 5 minutes. The page shows its
    // error state instead, and the next request retries. Any failed page
    // fails the read. fetchAllRows throws a ServiceError whose public message
    // is generic; the PostgREST cause is internalDetail.
    const cause =
      err instanceof ServiceError
        ? (err.internalDetail ?? err.message)
        : err instanceof Error
          ? err.message
          : String(err);
    throw new Error(`[orders-new] warehouse charters read failed: ${cause}`);
  }
  const charterOf = (p: LinkRow) =>
    Array.isArray((p as { charter?: unknown }).charter)
      ? ((p as { charter: unknown[] }).charter[0] as Record<string, unknown>)
      : ((p as { charter: unknown }).charter as Record<string, unknown> | null);
  const hitCeiling = pairs.length >= LOOKUP_ROW_CEILING;
  const lastLinkId =
    pairs.length > 0 ? ((charterOf(pairs[pairs.length - 1]!)?.id as string | undefined) ?? null) : null;
  const sites = pairs.flatMap((p) => {
    const c = charterOf(p);
    if (!c || (c.status as string) !== 'active') return [];
    const raw = c.address;
    // jsonb: could be null, an object, or (defensively) a scalar. Anything
    // that is not a plain object is treated as "no address".
    const address =
      raw !== null && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as StorefrontCharter['address'])
        : null;
    return [
      {
        id: c.id as string,
        name: c.name as string,
        code: (c.code as string | null) ?? null,
        address,
      },
    ];
  });
  // By name, then id: the returns chooser's rule (readDeliverySites). Nothing
  // after this sorts: the site picker on Orders > New and the phone's site
  // sheet list the sites as given, and a charter id is a random uuid.
  sites.sort(bySiteNameThenId);
  return { sites, lastLinkId, hitCeiling };
}

export async function loadChartersForWarehouse(
  warehouseId: string,
): Promise<StorefrontCharter[]> {
  const entry = await loadChartersForWarehouseCached(warehouseId);
  if (!isSplitMarker(entry)) return entry;
  // Stored in pieces (see the entry above): every piece, in parallel, joined
  // by the same order the whole read sorts by. A piece that fails fails the
  // read (the page shows its error state); one that is missing is read alone.
  const count = entry.cacheSplit;
  const upTo = entry.upTo ?? null;
  try {
    const pieces = await Promise.all(
      Array.from({ length: count }, (_, index) =>
        loadChartersPieceCached(warehouseId, count, index, upTo),
      ),
    );
    return pieces.flat().sort(bySiteNameThenId);
  } catch (err) {
    if (!isPieceOverBudget(err)) throw err;
    // A slice holds far more than its share: read every link for this visit,
    // uncached (the state before pieces), and say so once an hour.
    const { sites } = await readWarehouseSites(warehouseId, null);
    if (claimHourlyLogSlot(`log:orders_new_delivery_sites_piece:${warehouseId}`)) {
      console.warn(
        `[orders-new] delivery sites for warehouse ${warehouseId}: a piece is over the entry budget, reading the sites whole for this visit; Next does not cache an entry over 2 MB`,
      );
    }
    void tripCacheEntrySize({
      entry: 'orders_new_delivery_sites_piece',
      tag: 'cache_entry_split.orders_new_delivery_sites_piece',
      bytes: cacheEntryBytes(sites),
      organizationId: null,
      warehouseId,
      count: sites.length,
    });
    return sites;
  }
}

/* ---- who may see which rows: the catalog scope ---------------------- */

/**
 * Who is asking for the catalog. `OrgContext` (requireOrgContext) satisfies it.
 */
export interface CatalogViewer {
  organizationId: string;
  userId: string;
  role: Role;
}

/**
 * The catalog key of a caller who sees EVERY item row of the warehouse. The one
 * variant shared by every such caller, and the one the prewarm cron fills.
 */
export const FULL_CATALOG_SCOPE_KEY = 'ALL';
/** The caller sees no item row of the warehouse. */
const EMPTY_CATALOG_SCOPE_KEY = 'NONE';

/**
 * Roles whose row level security view of EVERY warehouse in their organization
 * is the full one, decided by role alone. The two policy helpers say so without
 * consulting anything else: rls_inv_read_full_warehouse_ids returns every
 * warehouse of an org where the caller is owner/admin/manager, and
 * rls_cat_unrestricted_org_ids returns that org for the same roles. The role
 * comes from the request context, which already read the membership under the
 * caller's own row level security (so it is accepted, unexpired, and the
 * account is not disabled, or there is no context). No round trip is added for
 * these callers.
 */
const FULL_VIEW_ROLES: ReadonlySet<Role> = new Set<Role>(['owner', 'admin', 'manager']);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What one caller may see of one warehouse's items, as inventory_items_select decides it. */
interface CatalogScope {
  /** Items with charter_id IS NULL are visible. */
  generic: boolean;
  /** null: items of EVERY charter are visible. Otherwise the charters whose items are. */
  charterIds: string[] | null;
  /**
   * null: every category is visible. Otherwise the only visible categories
   * (a NULL category is then not visible).
   */
  categoryIds: string[] | null;
}

type RpcResult = { data: unknown; error: { message: string } | null };

/**
 * The caller's OWN client, for a request whose session is not in cookies: a
 * phone's Bearer request passes ctx.supabase (phone ordering PO-3). Left out,
 * the cookie client is used, as the web always has.
 */
export type CatalogScopeClient = Pick<Awaited<ReturnType<typeof createClient>>, 'rpc'>;

function readUuidSet(label: string, res: RpcResult): Set<string> {
  // A failed read DENIES: no scope is built from a helper that did not answer.
  if (res.error) {
    throw new Error(`[orders-new] catalog scope: ${label} failed: ${res.error.message}`);
  }
  // `returns setof uuid` arrives over PostgREST as a bare array of strings.
  if (!Array.isArray(res.data) || res.data.some((v) => typeof v !== 'string' || !UUID_RE.test(v))) {
    throw new Error(`[orders-new] catalog scope: ${label} returned an unexpected shape`);
  }
  return new Set(res.data as string[]);
}

function readUuidPairs(
  label: string,
  res: RpcResult,
  first: string,
  second: string,
): Array<[string, string]> {
  if (res.error) {
    throw new Error(`[orders-new] catalog scope: ${label} failed: ${res.error.message}`);
  }
  if (!Array.isArray(res.data)) {
    throw new Error(`[orders-new] catalog scope: ${label} returned an unexpected shape`);
  }
  return res.data.map((row) => {
    const a = (row as Record<string, unknown> | null)?.[first];
    const b = (row as Record<string, unknown> | null)?.[second];
    if (typeof a !== 'string' || typeof b !== 'string' || !UUID_RE.test(a) || !UUID_RE.test(b)) {
      throw new Error(`[orders-new] catalog scope: ${label} returned an unexpected shape`);
    }
    return [a, b] as [string, string];
  });
}

/**
 * readUuidPairs over every page of a set-returning scope helper (docket B90,
 * part 4). A GET RPC is cut at PostgREST's max_rows (1000) like any read, so
 * one unranged call kept only the first 1000 (organization, category) or
 * (warehouse, charter) rows of ALL the caller's organizations and warehouses,
 * and the key silently narrowed. `page` builds one window, already filtered to
 * what the key uses and ordered, with the RPC's literal name at its call (the
 * stock-write guard refuses a name it cannot read). Each page goes through
 * readUuidPairs, so a failed page still throws "catalog scope: <name> failed"
 * and a page that is not a list "unexpected shape". Past LOOKUP_ROW_CEILING
 * rows it keeps the first ones (a narrower key, never a wider one) and
 * reports it once.
 */
async function readUuidPairsPaged(
  label: string,
  page: (from: number, to: number) => PromiseLike<RpcResult>,
  first: string,
  second: string,
  organizationId: string,
): Promise<Array<[string, string]>> {
  const ceiling = LOOKUP_ROW_CEILING;
  const cap = ceiling + 1;
  const out: Array<[string, string]> = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const to = Math.min(from + PAGE_SIZE, cap) - 1;
    const rows = readUuidPairs(label, await page(from, to), first, second);
    for (const r of rows) out.push(r);
    if (rows.length < to - from + 1 || out.length >= cap) break;
  }
  if (out.length > ceiling) {
    reportLookupCeiling(`orders_new.catalog_scope.${label}`, { organizationId });
    return out.slice(0, ceiling);
  }
  return out;
}

function scopeKey(scope: CatalogScope): string {
  if (scope.charterIds === null && scope.categoryIds === null) return FULL_CATALOG_SCOPE_KEY;
  if (scope.charterIds !== null && !scope.generic && scope.charterIds.length === 0) {
    return EMPTY_CATALOG_SCOPE_KEY;
  }
  if (scope.categoryIds !== null && scope.categoryIds.length === 0) return EMPTY_CATALOG_SCOPE_KEY;
  const list = (ids: string[] | null) => (ids === null ? '*' : ids.join(','));
  const g = scope.generic ? 1 : 0;
  return `scoped:g=${g};c=${list(scope.charterIds)};k=${list(scope.categoryIds)}`;
}

/**
 * Parses a catalog key back into the filter it stands for, or null for "no
 * rows". Strict: every id must be a uuid (they are interpolated into a
 * PostgREST filter), and anything unrecognised throws rather than being read
 * as a wider scope.
 */
function parseScopeKey(key: string): CatalogScope | null {
  if (key === FULL_CATALOG_SCOPE_KEY) return { generic: true, charterIds: null, categoryIds: null };
  if (key === EMPTY_CATALOG_SCOPE_KEY) return null;
  const m = /^scoped:g=([01]);c=([^;]*);k=([^;]*)$/.exec(key);
  if (!m) throw new Error('[orders-new] unrecognised catalog scope key');
  const list = (raw: string): string[] | null => {
    if (raw === '*') return null;
    const ids = raw === '' ? [] : raw.split(',');
    if (ids.some((id) => !UUID_RE.test(id))) {
      throw new Error('[orders-new] unrecognised catalog scope key');
    }
    return ids;
  };
  return { generic: m[1] === '1', charterIds: list(m[2]!), categoryIds: list(m[3]!) };
}

/**
 * The catalog key for this caller and warehouse: exactly the rows the
 * inventory_items SELECT policy (0229, helpers restated in 0310) lets the
 * caller read there, and nothing else.
 *
 * The catalog is read with the admin client (so the cached value never
 * captures a user's cookies) and cached per (org, warehouse, key). This key is
 * therefore what stands in for row level security, and it used to be too
 * coarse: every non-viewer got 'ALL', and a viewer's key carried categories
 * only. A viewer or staff member whose warehouse assignment names a charter
 * (who under RLS sees generic items plus that charter's) was served every
 * charter's items, with names, stock, prices and unit cost.
 *
 * The policy is
 *
 *   ( warehouse_id IN rls_inv_read_full_warehouse_ids()
 *     OR (charter_id IS NULL AND warehouse_id IN rls_inv_read_assigned_warehouse_ids())
 *     OR (warehouse_id, charter_id) IN rls_inv_read_warehouse_charter_ids() )
 *   AND
 *   ( organization_id IN rls_cat_unrestricted_org_ids()
 *     OR (organization_id, category_id) IN rls_cat_allowed_category_ids() )
 *
 * and this evaluates those SAME five helpers, as the caller (their own cookie
 * client, so auth.uid() is theirs; a phone's Bearer request passes its own
 * client as `client`, because the cookie client is anonymous there and would
 * resolve every staff member and viewer to an empty catalog, silently), for
 * this one org and warehouse. Owner,
 * admin and manager skip it: for them both halves are true by role (see
 * FULL_VIEW_ROLES). A staff member or viewer whose view of the warehouse turns
 * out to be the full one gets the same shared 'ALL' variant as the owner.
 *
 * Not cached, on purpose: it is per caller, one parallel wave, and a removed
 * assignment or category grant must bite on the next request. Any helper that
 * fails, or answers in a shape this does not understand, THROWS: the
 * storefront shows its error state rather than a guessed scope.
 */
export async function resolveCatalogScopeKey(
  viewer: CatalogViewer,
  warehouseId: string,
  client?: CatalogScopeClient,
): Promise<string> {
  if (FULL_VIEW_ROLES.has(viewer.role)) return FULL_CATALOG_SCOPE_KEY;

  const supabase = client ?? (await createClient());
  // GET: the helpers are STABLE, so PostgREST runs them read-only. Each name
  // is a literal at its call: the stock-write guard
  // (inventory-list-invalidation.guard.test.ts) refuses an RPC it cannot name.
  const get = { get: true } as const;
  // The two helpers that return tables are read page by page, each filtered
  // to the one warehouse or organization the key uses (B90); the three that
  // return a set of ids are bounded by a person's warehouses and organizations.
  const [fullRes, assignedRes, charterPairs, unrestrictedRes, categoryPairs] = await Promise.all([
    supabase.rpc('rls_inv_read_full_warehouse_ids', undefined, get),
    supabase.rpc('rls_inv_read_assigned_warehouse_ids', undefined, get),
    readUuidPairsPaged(
      'rls_inv_read_warehouse_charter_ids',
      (from, to) =>
        supabase
          .rpc('rls_inv_read_warehouse_charter_ids', undefined, get)
          .eq('warehouse_id', warehouseId)
          .order('charter_id', { ascending: true })
          .range(from, to),
      'warehouse_id',
      'charter_id',
      viewer.organizationId,
    ),
    supabase.rpc('rls_cat_unrestricted_org_ids', undefined, get),
    readUuidPairsPaged(
      'rls_cat_allowed_category_ids',
      (from, to) =>
        supabase
          .rpc('rls_cat_allowed_category_ids', undefined, get)
          .eq('organization_id', viewer.organizationId)
          .order('category_id', { ascending: true })
          .range(from, to),
      'organization_id',
      'category_id',
      viewer.organizationId,
    ),
  ]);
  const fullWarehouses = readUuidSet('rls_inv_read_full_warehouse_ids', fullRes);
  const assignedWarehouses = readUuidSet('rls_inv_read_assigned_warehouse_ids', assignedRes);
  const unrestrictedOrgs = readUuidSet('rls_cat_unrestricted_org_ids', unrestrictedRes);

  const sortedUnique = (ids: string[]) => [...new Set(ids)].sort();
  const fullWarehouse = fullWarehouses.has(warehouseId);
  return scopeKey({
    generic: fullWarehouse || assignedWarehouses.has(warehouseId),
    charterIds: fullWarehouse
      ? null
      : sortedUnique(
          charterPairs.filter(([wh]) => wh === warehouseId).map(([, charter]) => charter),
        ),
    categoryIds: unrestrictedOrgs.has(viewer.organizationId)
      ? null
      : sortedUnique(
          categoryPairs
            .filter(([org]) => org === viewer.organizationId)
            .map(([, category]) => category),
        ),
  });
}

/**
 * Loads catalog items for the storefront picker. Returns CatalogItem[]
 * with everything the card grid needs to render: price,
 * available-to-promise, rack label, category name. Bundles are
 * filtered out (phantom rows), and so is every item hidden from new
 * ordering (order_catalog_visible = false, migration 0413).
 *
 * Wrapped in unstable_cache (60s TTL, keyed by orgId + warehouseId +
 * scope key). The scope key is what keeps one caller's rows from being
 * served to another: RLS is bypassed in here because the admin client
 * is used to dodge cookies, so the key must say EXACTLY which rows the
 * caller's RLS would return (see resolveCatalogScopeKey), and the
 * loader applies that filter to the query. Callers with the same scope
 * share one entry; 'ALL' is shared by everyone whose view is the full one.
 *
 * Admin client is used inside the cache so the cached value doesn't
 * capture per-user cookies. Never call this with a key that was not
 * produced by resolveCatalogScopeKey for the caller (or 'ALL' from the
 * prewarm cron, which serves no one directly).
 *
 * TTL tradeoff (FIX 5): 30s → 60s halves the cache-miss rate for the
 * heaviest per-request work. The cost is availability numbers being up
 * to a minute stale on cards — acceptable because they're advisory:
 * submitting an order request reserves nothing and does not check stock
 * (corrected 2026-10-04, phone ordering PO-3; this used to say submit
 * re-validates live stock). Stock is checked against live stock and
 * holds when the order is approved (approve_order_request refuses
 * insufficient_stock; approve_partial reserves what is there and
 * backorders the rest), and the cap warnings in the cart handle any
 * drift. The SCOPE is never stale: it is resolved live on every request.
 *
 * ORDERING VISIBILITY (0413, design 7.2). The wrapper is created per call so
 * the entry carries the organization's tag (ordersCatalogTag) and the
 * organization's tag for this warehouse (ordersCatalogWarehouseTag); a Show
 * or Hide expires, with `{ expire: 0 }`, the warehouse tags of the records it
 * touched (the organization's tag only when its answer did not name them);
 * an order write expires the warehouse tag of its order the same way, and a
 * grouping or category change the organization's (orders-catalog-expiry.ts).
 * The global tag stays on the entry, but no caller expires it any more.
 * The value carries `readStartedAt` (taken before the first items read) so loadOrderableCatalog can remove what was hidden after
 * the entry was read: an expired tag alone does not stop a recompute that
 * read before the hide from being stored as fresh. Read requester catalogs
 * through loadOrderableCatalog, never through this directly.
 */
export interface CachedCatalogItems {
  rows: CatalogItem[];
  /** Epoch ms, taken before the entry's first items read. */
  readStartedAt: number;
}

export const loadCatalogItemsCached = (
  organizationId: string,
  warehouseId: string,
  accessKey: string,
): Promise<CachedCatalogItems> =>
  unstable_cache(
    async (orgId: string, whId: string, key: string): Promise<CachedCatalogItems> => {
      const readStartedAt = Date.now();
      const rows = await loadCatalogItemsUncached(orgId, whId, key);
      return { rows, readStartedAt };
    },
    // v4 (2026-10-26, ordering visibility 0413): rows leave out hidden items,
    // the value is { rows, readStartedAt } and the entry carries the org tag.
    // v3 (2026-09-25): the catalog is every orderable row, no longer the first
    // 500 by name.
    ['orders-new-v2-catalog-v4'],
    {
      revalidate: 60,
      tags: [
        'orders-new-v2-catalog',
        ordersCatalogTag(organizationId),
        ordersCatalogWarehouseTag(organizationId, warehouseId),
      ],
    },
  )(organizationId, warehouseId, accessKey);

/**
 * The catalog a requester may order from: the cached rows for the caller's
 * scope key, without any item hidden from new ordering since that entry was
 * read (design 7.2 item 3). `lastHideAt` is the organization's hide mark from
 * the request context (orderCatalogLastHideAtOf): null skips the check (the
 * organization never hid anything), undefined (unknown) always checks.
 * Kits, Frequently ordered, the Start-an-order prefill and the photos all
 * derive from this list, so they shrink with it.
 */
export async function loadOrderableCatalog(
  organizationId: string,
  warehouseId: string,
  accessKey: string,
  lastHideAt: string | null | undefined,
): Promise<CatalogItem[]> {
  // After a recent hide the overlay read starts with the cached read, not
  // after it (review F3): one round trip in parallel instead of in series.
  const early = startEarlyHiddenRead(organizationId, warehouseId, lastHideAt, Date.now());
  const cached = await loadCatalogItemsCached(organizationId, warehouseId, accessKey);
  return withoutRecentlyHidden(cached.rows, {
    organizationId,
    warehouseId,
    readStartedAt: cached.readStartedAt,
    lastHideAt,
    early,
  });
}

/** The organization's hide mark for a caller, from the membership its request
 *  context was resolved from: undefined (unknown) when none is held. */
export function catalogLastHideAt(viewer: CatalogViewer): string | null | undefined {
  return orderCatalogLastHideAtOf(heldMembership(viewer));
}

export async function loadCatalogItems(
  viewer: CatalogViewer,
  warehouseId: string,
  client?: CatalogScopeClient,
): Promise<CatalogItem[]> {
  const accessKey = await resolveCatalogScopeKey(viewer, warehouseId, client);
  return loadOrderableCatalog(
    viewer.organizationId,
    warehouseId,
    accessKey,
    catalogLastHideAt(viewer),
  );
}

/** The four flattened rack keys this loader selects, plus what decides between
 *  them. Declared so `rackLabelFor` can live at module scope and be TESTED. */
export interface OrdersCatalogRackRow {
  item_type: string | null;
  bin_location: string | null;
  rack_number: string | null;
  rack_row: string | null;
  book_rack_number: string | null;
  book_rack_row: string | null;
}

/**
 * The storefront card's walk-to label — and THE ONE DELIBERATE EXCEPTION to
 * `resolvePlacement` (packages/core/src/inventory/placement-resolution.ts).
 *
 * ═══ DO NOT "HARMONISE" THIS TO THE OTHERS ═══
 *
 * Every other picker-facing formatter prefers the structured rack pair over
 * `bin_location`. This one is BIN-FIRST, and post-0335 that inversion is what
 * makes it the only pair-reader in the repo that was never wrong: a put-away
 * stamps `bin_location` and nothing else, so the label names the crate the
 * stock is actually in, while `custom_fields.rack_number` can still name the
 * rack it left.
 *
 * The reason this loader does not simply call `resolvePlacement` is that it
 * carries NO HOLDINGS. It is `unstable_cache`d and perf-critical (see the
 * orders-storefront perf notes), and the resolver with an empty holdings array
 * falls through to the structured pair FIRST — so adopting it here WITHOUT
 * also fetching holdings would replace a correct rule with a stale one.
 *
 * The right end state is holdings + `resolvePlacement`, same as everywhere
 * else; that is a measured perf change, not a drive-by. Until then the rule
 * below is pinned BY LITERAL VALUE in placement-label.guard.test.ts so it
 * cannot drift in either direction.
 */
export function rackLabelFor(it: OrdersCatalogRackRow): string | null {
  if (it.bin_location && it.bin_location.trim()) return it.bin_location.trim();
  const num = it.item_type === 'book' ? it.book_rack_number : it.rack_number;
  const row = it.item_type === 'book' ? it.book_rack_row : it.rack_row;
  if (!num) return null;
  return row ? `${num}-${row}` : String(num);
}

/**
 * A safety ceiling, NOT a page size: the storefront shows EVERY orderable item
 * in the warehouse, because its search and category filters run in the browser
 * over the rows loaded here. An item past a cut-off cannot be found at all.
 *
 * This was a 500-row limit by name until 2026-09-25. Warehouse A passed 500 orderable
 * items on 2026-09-24 and the 65 items after "Suitcase" (The Distance Between
 * Us, The Hunger Games, The Outsiders, ...) vanished from the order page. The
 * largest warehouse then held 565. Reaching this ceiling is reported, never
 * silent.
 */
export const CATALOG_ROW_CEILING = 10_000;

type CatalogItemRow = {
  id: string;
  name: string;
  sku: string;
  quantity_on_hand: number;
  warehouse_id: string;
  item_type: string | null;
  bin_location: string | null;
  category_id: string | null;
  charter_id: string | null;
  retail_price: number | null;
  unit_cost: number | null;
  reorder_point: number | null;
  // Flattened from custom_fields via `->>` (always text or null).
  rack_number: string | null;
  rack_row: string | null;
  book_rack_number: string | null;
  book_rack_row: string | null;
};

/** `ORDER BY name, id` for rows merged from several category batches. */
function byNameThenId(a: CatalogItemRow, b: CatalogItemRow): number {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

async function loadCatalogItemsUncached(
  organizationId: string,
  warehouseId: string,
  accessKey: string,
): Promise<CatalogItem[]> {
  // The scope the key stands for (resolveCatalogScopeKey). null = the caller
  // sees no row here; 'ALL' = every row, no filter. An unrecognised key throws.
  const scope = parseScopeKey(accessKey);
  if (scope === null) return [];

  // A scope that can see nothing here reads nothing.
  if (scope.charterIds !== null && !scope.generic && scope.charterIds.length === 0) return [];
  if (scope.categoryIds !== null && scope.categoryIds.length === 0) return [];

  const supabase = createAdminClient();

  // custom_fields is fetched as FOUR flattened rack keys (PostgREST
  // `->>` extraction) instead of wholesale: the picker only needs the
  // rack/row pair for the rackLabel, and book rows carry large
  // custom_fields blobs (descriptions, grades, authors) that were
  // inflating the query transfer for nothing. `is_bundle` is filter-only
  // (the .or below), so it isn't selected either.
  //
  // `batch` is the category half of the scope, or null for none. It is one
  // batch of the grants from mapIdBatches below, never the whole list.
  const itemsQuery = (batch: string[] | null) => {
    let q = supabase
      .from('inventory_items')
      .select(
        'id, name, sku, quantity_on_hand, warehouse_id, item_type, bin_location, category_id, charter_id, retail_price, unit_cost, reorder_point, rack_number:custom_fields->>rack_number, rack_row:custom_fields->>rack_row, book_rack_number:custom_fields->>book_rack_number, book_rack_row:custom_fields->>book_rack_row',
      )
      .eq('organization_id', organizationId)
      .eq('warehouse_id', warehouseId)
      .eq('status', 'active')
      // Rental items (canopies, supplies for school events) are a
      // separate inventory class — they circulate via /dashboard/rentals,
      // not the order request flow. Never show them in the order picker.
      .eq('is_rental', false)
      // Expected items (mig 0277): auto-created from an inbound PO and
      // never received — not orderable until the first stock arrives
      // (server-side line validation rejects them too, so a stale cached
      // catalog can't sneak one through).
      .eq('awaiting_first_receipt', false)
      // Ordering visibility (0413): an item hidden from new ordering is
      // offered to nobody, a manager included (only Manage order items lists
      // it). Caller-independent, so it is not part of the scope key.
      .eq('order_catalog_visible', true)
      .is('deleted_at', null)
      .or('is_bundle.is.null,is_bundle.eq.false')
      // id breaks ties so every read pages the rows in the same order, and
      // the pages and category batches merge without gaps or repeats.
      .order('name', { ascending: true })
      .order('id', { ascending: true });

    // RLS is bypassed here, so the scope IS the row filter. It is applied in
    // SQL, before the limit, exactly where the policy would apply. 'ALL'
    // callers skip both filters.
    //
    // Charter half (the policy's warehouse/charter disjuncts, for this one
    // warehouse): generic items (charter_id IS NULL) when the caller holds any
    // assignment here, plus the charters of their charter-scoped assignments.
    // The two .or() groups (this one and is_bundle's) AND together.
    if (scope.charterIds !== null) {
      if (scope.generic && scope.charterIds.length > 0) {
        q = q.or(
          // in-list-bound: one caller's charter assignments at this one warehouse (one per charter)
          `charter_id.is.null,charter_id.in.(${scope.charterIds.join(',')})`,
        );
      } else if (scope.generic) {
        q = q.is('charter_id', null);
      } else {
        // in-list-bound: one caller's charter assignments at this one warehouse (one per charter)
        q = q.in('charter_id', scope.charterIds);
      }
    }
    // Category half: a category-restricted viewer sees only the granted
    // categories, and never a NULL category (IN drops NULLs, as the policy's
    // pair probe does).
    // in-list-bound: one mapIdBatches batch of the grants, via readItems below
    if (batch !== null) q = q.in('category_id', batch);
    return q;
  };

  // THROW-DON'T-CACHE: every read below throws on error, so unstable_cache
  // stores nothing and the next request retries. Read as data, a failed items
  // read was an empty catalog for 60 s, and a failed reservations read was
  // "nothing reserved", which overstated available-to-promise on every card.
  //
  // Every row, paged past PostgREST's 1000-row max_rows (fetchAllRows).
  const readItems = async (batch: string[] | null): Promise<CatalogItemRow[]> => {
    try {
      return await fetchAllRows<CatalogItemRow>(
        (from, to) =>
          itemsQuery(batch).range(from, to) as unknown as PromiseLike<{
            data: CatalogItemRow[] | null;
            error: { message: string } | null;
          }>,
        { cap: CATALOG_ROW_CEILING },
      );
    } catch (err) {
      // fetchAllRows throws a ServiceError whose public message is generic;
      // the PostgREST cause is internalDetail. This message stays server side.
      const cause =
        err instanceof ServiceError
          ? (err.internalDetail ?? err.message)
          : err instanceof Error
            ? err.message
            : String(err);
      throw new Error(`[orders-new] catalog items read failed: ${cause}`);
    }
  };

  let items: CatalogItemRow[];
  if (scope.categoryIds === null) {
    items = await readItems(null);
  } else {
    // A viewer can hold up to 10,000 category grants (LOOKUP_ROW_CEILING,
    // B90; 500 before), 500 alone about 19.5 KB in one `.in()`: past the local gateway's 8 KB and past
    // production's limit, where the read would fail after ~7 s of retries.
    // So the grants go out in batches sized to leave room for the charter
    // list that shares the URL, and the batches' rows are merged in (name,
    // id) order. An item has one category, so the batches are disjoint; the
    // merge still drops a repeated id. The usual short grant list is one
    // batch, the same single query as before.
    const charterChars = (scope.charterIds ?? []).reduce(
      (n, id) => n + encodedInValueLength(id) + 3,
      0,
    );
    const perBatch = await mapIdBatches(scope.categoryIds, (batch) => readItems(batch), {
      maxEncodedChars: IN_FILTER_MAX_ENCODED_CHARS - charterChars,
    });
    if (perBatch.length === 1) {
      items = perBatch[0]!;
    } else {
      const seen = new Set<string>();
      items = perBatch
        .flat()
        .filter((row) => (seen.has(row.id) ? false : (seen.add(row.id), true)))
        .sort(byNameThenId)
        .slice(0, CATALOG_ROW_CEILING);
    }
  }
  if (items.length >= CATALOG_ROW_CEILING) {
    console.error(
      `[orders-new] catalog reached the ${CATALOG_ROW_CEILING}-row ceiling for warehouse ${warehouseId}: items past it are not shown or searchable`,
    );
  }
  if (items.length === 0) return [];

  const itemIds = items.map((i) => i.id);
  const categoryIds = [...new Set(items.map((i) => i.category_id).filter((v): v is string => Boolean(v)))];
  const charterIds = [...new Set(items.map((i) => i.charter_id).filter((v): v is string => Boolean(v)))];

  // Reservations + category names + charter names in parallel. NO
  // media work happens in here: thumbnail URLs and LQIP blurs come
  // from loadCatalogThumbMapCached (4h cadence) and are merged in
  // loadCatalogBundle — this loader is pure stock/catalog reads.
  //
  // Reservations go out in batches of 100 (fetchAllRowsByIds), in one wave:
  // up to 500 uuids in one query string is ~18.5 KB, past the local
  // gateway's 8 KB and production's limit. Production's largest catalog
  // already sent 15.8 KB (edge logs, 2026-09-22), and the local gateway
  // refused every read past ~215 items. Each batch is paged past the
  // 1000-row cap; any failed batch fails the whole read (throws, not cached).
  // The category and charter names come from the same rows, so
  // they batch the same way.
  const [rsRes, categoriesRes, chartersRes] = await Promise.all([
    settleAsDataError(
      fetchAllRowsByIds<{ item_id: string; quantity: number }>(itemIds, (batch) => (from, to) =>
        supabase
          .from('stock_reservations')
          .select('item_id, quantity')
          .eq('organization_id', organizationId)
          .in('item_id', batch)
          .is('released_at', null)
          .order('id', { ascending: true })
          .range(from, to),
      ),
    ),
    settleAsDataError(
      fetchAllRowsByIds<{ id: string; name: string }>(categoryIds, (batch) => (from, to) =>
        supabase
          .from('categories')
          .select('id, name')
          .eq('organization_id', organizationId)
          .in('id', batch)
          .order('id', { ascending: true })
          .range(from, to),
      ),
    ),
    settleAsDataError(
      fetchAllRowsByIds<{ id: string; name: string; code: string | null }>(
        charterIds,
        (batch) => (from, to) =>
          supabase
            .from('charters')
            .select('id, name, code')
            .eq('organization_id', organizationId)
            .in('id', batch)
            .order('id', { ascending: true })
            .range(from, to),
      ),
    ),
  ]);
  if (rsRes.error) {
    throw new Error(`[orders-new] catalog reservations read failed: ${rsRes.error.message}`);
  }
  if (categoriesRes.error) {
    throw new Error(
      `[orders-new] catalog category names read failed: ${categoriesRes.error.message}`,
    );
  }
  if (chartersRes.error) {
    throw new Error(`[orders-new] catalog charter names read failed: ${chartersRes.error.message}`);
  }

  const reservedByItem = new Map<string, number>();
  for (const row of (rsRes.data ?? []) as Array<{ item_id: string; quantity: number }>) {
    reservedByItem.set(
      row.item_id,
      (reservedByItem.get(row.item_id) ?? 0) + Number(row.quantity),
    );
  }

  const categoryNameById = new Map<string, string>();
  for (const c of (categoriesRes.data ?? []) as Array<{ id: string; name: string }>) {
    categoryNameById.set(c.id, c.name);
  }

  const charterById = new Map<string, { name: string; code: string | null }>();
  for (const c of (chartersRes.data ?? []) as Array<{
    id: string;
    name: string;
    code: string | null;
  }>) {
    charterById.set(c.id, { name: c.name, code: c.code ?? null });
  }

  const rows: CatalogItem[] = items.map((it) => ({
    id: it.id,
    sku: it.sku,
    name: it.name,
    warehouseId: it.warehouse_id,
    quantityOnHand: Number(it.quantity_on_hand) || 0,
    reservedQuantity: reservedByItem.get(it.id) ?? 0,
    itemType: it.item_type ?? null,
    categoryId: it.category_id ?? null,
    categoryName: it.category_id ? categoryNameById.get(it.category_id) ?? null : null,
    charterId: it.charter_id ?? null,
    charterName: it.charter_id ? charterById.get(it.charter_id)?.name ?? null : null,
    charterCode: it.charter_id ? charterById.get(it.charter_id)?.code ?? null : null,
    rackLabel: rackLabelFor(it),
    // Both merged in loadCatalogBundle from loadCatalogThumbMapCached —
    // media lives on a 4h cadence, not this 60s stock loader.
    imageUrl: null,
    lqip: null,
    // Price: retail first, then cost, then null. The v2 picker shows
    // "—" for null, and the cart estimated total excludes them.
    price:
      typeof it.retail_price === 'number'
        ? it.retail_price
        : typeof it.unit_cost === 'number'
        ? it.unit_cost
        : null,
    reorderPoint: Number(it.reorder_point) || 0,
  }));
  warnIfCatalogEntryNearCacheLimit(rows, organizationId, warehouseId);
  return rows;
}

/**
 * Serialized-size warning for one catalog rows entry. Next 16 does not store
 * an unstable_cache entry over 2 MB (incremental-cache/index.js: in production
 * it console.warns and skips the write; `next dev` throws instead), and there
 * is no custom cache handler (next.config.ts). Past that, every visit to Place
 * an Order reads the whole catalog again, with nothing said by this loader.
 *
 * Measured the way Next measures it: the entry's body is the value JSON-encoded
 * (unstable-cache.js) and then encoded again with the rest of the entry, so
 * every quote is escaped. JSON.stringify twice over the rows is that body to a
 * few dozen bytes (the `readStartedAt` and the entry's own fields). 1.5 MB
 * warns well before the cliff: a row with its names, a charter and a rack is
 * ~450-600 bytes so measured, so the line is crossed somewhere around 2,700
 * to 3,500 rows, and the cliff around 3,600 to 4,600.
 */
export const CATALOG_ENTRY_WARN_CHARS = CACHE_ENTRY_WARN_BYTES;

/**
 * NEVER SILENT: warns with the warehouse, the row count and the measured size,
 * and reports it (a warning, through the same reporter as the row ceilings,
 * once an hour per warehouse: cache-entry-size.ts). Runs in the uncached body,
 * so it runs on each recompute; the rows are returned whole either way.
 */
function warnIfCatalogEntryNearCacheLimit(
  rows: CatalogItem[],
  organizationId: string,
  warehouseId: string,
): void {
  const chars = cacheEntryBytes(rows);
  if (chars <= CATALOG_ENTRY_WARN_CHARS) return;
  console.warn(
    `[orders-new] catalog entry for warehouse ${warehouseId}: ${rows.length} rows, ${chars} chars serialized, past the 1.5 MB warning line; Next does not cache an entry over 2 MB, so past that every visit reads the whole catalog again`,
  );
  void tripCacheEntrySize({
    entry: 'orders_new_catalog',
    tag: 'orders_new.catalog_entry_size',
    bytes: chars,
    organizationId,
    warehouseId,
    count: rows.length,
  });
}

/**
 * Derives the aisle summary list from the loaded catalog items.
 * Named aisles are sorted alphabetically; the synthetic "Uncategorized"
 * bucket appears last if any items have no category.
 */
function buildAisles(items: CatalogItem[]): AisleSummary[] {
  const countById = new Map<string, number>();
  let uncategorizedCount = 0;
  const nameById = new Map<string, string>();

  for (const it of items) {
    if (it.categoryId === null) {
      uncategorizedCount++;
    } else {
      countById.set(it.categoryId, (countById.get(it.categoryId) ?? 0) + 1);
      if (it.categoryName) nameById.set(it.categoryId, it.categoryName);
    }
  }

  const named: AisleSummary[] = Array.from(countById.entries())
    .map(([id, itemCount]) => ({
      id,
      name: nameById.get(id) ?? id,
      itemCount,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  if (uncategorizedCount > 0) {
    named.push({ id: null, name: 'Uncategorized', itemCount: uncategorizedCount });
  }

  return named;
}

/* ---- prewarm (cron) -------------------------------------------------- */

export interface PrewarmPairResult {
  organizationId: string;
  warehouseId: string;
  itemCount: number;
  mediaCount: number;
  charterCount: number;
  catalogMs: number;
  thumbMapMs: number;
  chartersMs: number;
  thumbMapError: string | null;
}

/**
 * Warms the caches a real visitor would hit, for one org×warehouse
 * pair. Uses the 'ALL' key — the variant every owner/admin/manager
 * request resolves to, and every staff member or viewer whose RLS view
 * of the warehouse is the full one (scoped variants are per scope and
 * not worth prewarming). Called by the prewarm cron so the first human
 * after a deploy lands on warm caches instead of the sign-storm path.
 */
export async function prewarmOrdersNewCatalog(
  organizationId: string,
  warehouseId: string,
): Promise<PrewarmPairResult> {
  const t0 = Date.now();
  const { rows: items } = await loadCatalogItemsCached(
    organizationId,
    warehouseId,
    FULL_CATALOG_SCOPE_KEY,
  );
  const t1 = Date.now();
  let mediaCount = 0;
  let thumbMapError: string | null = null;
  try {
    const media = await loadCatalogThumbMapCached(organizationId, warehouseId);
    mediaCount = Object.keys(media).length;
  } catch (err) {
    thumbMapError = err instanceof Error ? err.message : String(err);
  }
  const t2 = Date.now();
  const charters = await loadChartersForWarehouse(warehouseId);
  const t3 = Date.now();

  return {
    organizationId,
    warehouseId,
    itemCount: items.length,
    mediaCount,
    charterCount: charters.length,
    catalogMs: t1 - t0,
    thumbMapMs: t2 - t1,
    chartersMs: t3 - t2,
    thumbMapError,
  };
}
