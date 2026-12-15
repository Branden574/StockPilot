import 'server-only';

// Cached loaders for the phone storefront's photo route (phone ordering PO-3,
// GET /api/v1/orders/catalog/photos).
//
// WHY A FILE OF ITS OWN. unstable_cache builds its key from the wrapped
// callback's compiled text (next/dist/server/web/spec-extension/
// unstable-cache.js: `${cb.toString()}-${keyParts}`), so an edit that moves the
// compiled text of a cached callback rotates its cache on deploy. The web
// storefront's cached loaders live in orders-new-catalog.ts and are frozen
// (their initializers are pinned by orders-new-catalog.cached.guard.test.ts);
// the phone's own cached map lives here, with its own key and tag, so neither
// can move the other. Keep UI and request logic out of this file.
//
// BEARER-SAFE. Nothing here reads a cookie session: the map is per
// organization and warehouse (photos are not access-scoped; the caller's own
// catalog decides which entries leave the server, in OrderStorefrontService),
// read with the admin client inside the cache so no user's session is
// captured in the cached value. A guard test fails on any cookie-session
// helper named in this file.

import { unstable_cache } from 'next/cache';

import { ORDER_PHOTO_URL_TTL_SECONDS } from '@stockpilot/core';

import { createAdminClient } from '@/lib/supabase/admin';
import { ServiceError } from '@/server/services/context';
import {
  cacheEntryBytes,
  claimHourlyLogSlot,
  tripCacheEntrySize,
} from '@/server/services/lib/cache-entry-size';
import { fetchAllRows } from '@/server/services/lib/paginate';
import {
  isPartialPhotoSign,
  oldestSignedAt,
  PartialPhotoSign,
  signatureHasTimeLeft,
} from '@/server/services/lib/photo-signature-age';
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

/**
 * One warehouse's photo URLs for the phone: item id to a signed URL of the
 * item's first photo (is_primary first, then sort_order, then id), its
 * pre-made thumbnail when it has one, else the master. `signedAt` is when the
 * URLs were signed: each is valid for ORDER_PHOTO_URL_TTL_SECONDS from then.
 */
export interface PhoneThumbMap {
  signedAt: string;
  photos: Record<string, string>;
}

/**
 * Paths per createSignedUrls call: NEVER more than 1000. storage-api refuses a
 * longer `paths` list with a 400 for the whole call (MAX_OBJECTS_PER_REQUEST,
 * supabase/storage#1160; memory reference_storage_signed_urls_1000_cap), and
 * storage-js does not chunk. One call at a time: the chunks keep each body
 * small, they are not there to add parallel load on storage.
 */
export const PHONE_SIGN_PATHS_PER_CALL = 1000;

/**
 * FAIL CLOSED: past this fraction of failed signs the map THROWS, so
 * unstable_cache stores nothing and the next request retries. A storage blip
 * would otherwise blank the photos for 4 h (pattern #6). Below it, the few
 * items whose sign failed are left out and show their glyph.
 */
const SIGN_FAILURE_THROW_RATIO = 0.1;

type ImageRow = {
  item_id: string;
  thumb_path: string | null;
  storage_path: string | null;
};

/**
 * The phone's photo map, cached per (organization, warehouse) for 4 hours
 * (the URLs are valid 30 days, so a 4-hour-old URL has weeks left).
 *
 * THUMBNAIL FIRST. The web map signs the master because next/image downscales
 * it; the phone shows the URL as it is, in a 56-point cell, so the 200 px
 * thumbnail (thumb_path) is the right file and a fraction of the bytes. An
 * item with no thumbnail yet gets its master until the backfill makes one.
 *
 * The same image rows as the web map: EVERY row, paged past PostgREST's
 * 1000-row cap, of not-deleted items of this warehouse (archived items keep
 * theirs: an unarchived item is back in the catalog within 60 s). Never calls
 * another cached helper (pattern #13): a cache inside a cache freezes the
 * inner value under the outer key.
 *
 * THROWS (never caches) when the image rows cannot be read, when any sign call
 * fails, or when more than 10% of the signs fail.
 */
async function buildPhoneThumbMap(
  organizationId: string,
  warehouseId: string,
  slice: UuidSlice | null,
): Promise<PhoneThumbMap> {
  const supabase = createAdminClient();
  let rows: ImageRow[];
  try {
    rows = await fetchAllRows<ImageRow>((from, to) => {
      let q = supabase
        .from('item_images')
        .select(
          'item_id, thumb_path, storage_path, is_primary, sort_order, item:inventory_items!inner(warehouse_id)',
        )
        .eq('organization_id', organizationId)
        .eq('item.warehouse_id', warehouseId)
        .is('item.deleted_at', null);
      // A piece reads only the images of the items whose id is in its slice
      // (all the rows of one item are in one slice, so the first row per item
      // below is the row the whole read picks).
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
    const cause =
      err instanceof ServiceError
        ? (err.internalDetail ?? err.message)
        : err instanceof Error
          ? err.message
          : String(err);
    throw new Error(`[orders-phone] photo map image rows read failed: ${cause}`);
  }

  // First row per item wins (is_primary DESC, sort_order ASC, id ASC).
  const pathByItem = new Map<string, string>();
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.item_id)) continue;
    seen.add(row.item_id);
    const path = row.thumb_path ?? row.storage_path;
    if (path) pathByItem.set(row.item_id, path);
  }

  const toSign = [...pathByItem.entries()].map(([itemId, path]) => ({ itemId, path }));
  const signedAt = new Date();
  const photos: Record<string, string> = {};
  let failed = 0;
  for (let i = 0; i < toSign.length; i += PHONE_SIGN_PATHS_PER_CALL) {
    const chunk = toSign.slice(i, i + PHONE_SIGN_PATHS_PER_CALL);
    const { data, error } = await supabase.storage.from('item-images').createSignedUrls(
      chunk.map((t) => t.path),
      ORDER_PHOTO_URL_TTL_SECONDS,
    );
    // Any failed call fails the whole map: never a partly photo-less map
    // cached for 4 h.
    if (error) {
      throw new Error(
        `[orders-phone] photo sign failed (paths ${i + 1}-${i + chunk.length} of ${toSign.length}): ${error.message}`,
      );
    }
    const urlByPath = new Map<string, string>();
    for (const s of data ?? []) {
      if (s.path && s.signedUrl && !s.error) urlByPath.set(s.path, s.signedUrl);
    }
    for (const t of chunk) {
      const url = urlByPath.get(t.path);
      if (url) photos[t.itemId] = url;
      else failed += 1;
    }
  }

  if (toSign.length > 0 && failed / toSign.length > SIGN_FAILURE_THROW_RATIO) {
    throw new Error(
      `[orders-phone] photo map sign failure ratio too high (${failed}/${toSign.length}), not caching`,
    );
  }

  const map: PhoneThumbMap = { signedAt: signedAt.toISOString(), photos };
  // PARTLY SIGNED (F11-2): a whole map leaves its few failed items out (up to
  // the 10 % rule above); a PIECE that signed partly is not stored for its 4
  // hours as if it were complete. It throws with what it has, the reader serves
  // that for this request, and the next request builds the piece again.
  if (slice !== null && failed > 0) {
    throw new PartialPhotoSign<PhoneThumbMap>(map, failed, toSign.length);
  }
  return map;
}

/**
 * The version of the map's shape and rules. Bump it with ANY change to
 * buildPhoneThumbMap's answer (its shape, which photo it picks, which items
 * it covers): it is the whole cache key, so an old entry would otherwise be
 * served in the new shape for up to 4 hours. The source pin in
 * orders-phone-catalog.test.ts fails on every edit to the builder, so the
 * question is asked in the commit that changes it.
 *
 * F11-2 kept it: an entry made before the split is a whole map in the same
 * shape, and is still read as one.
 */
export const PHONE_THUMB_MAP_KEY = 'orders-phone-thumbmap-v1';

/** The pieces' own key (same rule: stated, one key in every chunk and build). */
export const PHONE_THUMB_MAP_PIECE_KEY = 'orders-phone-thumbmap-piece-v1';

/**
 * The whole map, or a marker when its measured size is past the entry budget
 * (the pieces then hold it). The builder is called by this wrapper so the
 * cache's key text stays the stated key (below).
 */
async function buildPhoneThumbMapOrMarker(
  organizationId: string,
  warehouseId: string,
): Promise<PhoneThumbMap | SplitMarker> {
  const map = await buildPhoneThumbMap(organizationId, warehouseId, null);
  const bytes = cacheEntryBytes(map);
  if (bytes > SPLIT_ENTRY_BUDGET_BYTES) return { cacheSplit: splitCountFor(bytes) };
  return map;
}

/** One piece: the photographed items whose id is in slice `index` of `count`. */
async function buildPhoneThumbMapPiece(
  organizationId: string,
  warehouseId: string,
  count: SplitCount,
  index: number,
): Promise<PhoneThumbMap> {
  const piece = await buildPhoneThumbMap(organizationId, warehouseId, uuidSlice(count, index));
  if (cacheEntryBytes(piece) > SPLIT_ENTRY_BUDGET_BYTES) throw new Error(SPLIT_PIECE_OVER_BUDGET);
  return piece;
}

/**
 * ONE KEY IN EVERY CHUNK. unstable_cache keys an entry on cb.toString(), the
 * callback's compiled text. Turbopack minifies each chunk on its own and
 * copies a small module into every chunk that needs it, so the prewarm cron's
 * copy of a callback and the phone routes' copy can compile to different text
 * (measured on the 2026-10-04 build: the same callback minified as
 * `let o,s=(0,a.createAdminClient)()` in the phone routes' chunk and
 * `let n,s=(0,o.createAdminClient)()` in the cron's), and the cron would warm
 * an entry the photo route never reads. (The web storefront's own loaders show
 * the same split between the page and the route-handler layers.) So the
 * callback states its own text: the key is PHONE_THUMB_MAP_KEY in every chunk
 * and every build, and it moves only when that constant is bumped.
 */
const buildPhoneThumbMapKeyed = Object.defineProperty(
  (organizationId: string, warehouseId: string) =>
    buildPhoneThumbMapOrMarker(organizationId, warehouseId),
  'toString',
  { value: () => PHONE_THUMB_MAP_KEY },
);

const buildPhoneThumbMapPieceKeyed = Object.defineProperty(
  (organizationId: string, warehouseId: string, count: SplitCount, index: number) =>
    buildPhoneThumbMapPiece(organizationId, warehouseId, count, index),
  'toString',
  { value: () => PHONE_THUMB_MAP_PIECE_KEY },
);

const loadPhoneThumbMapEntryCached = unstable_cache(buildPhoneThumbMapKeyed, [PHONE_THUMB_MAP_KEY], {
  revalidate: 4 * 60 * 60,
  tags: ['orders-phone-thumbmap'],
});

const loadPhoneThumbMapPieceCached = unstable_cache(
  buildPhoneThumbMapPieceKeyed,
  [PHONE_THUMB_MAP_PIECE_KEY],
  {
    revalidate: 4 * 60 * 60,
    tags: ['orders-phone-thumbmap'],
  },
);

/**
 * The phone's photo map, cached per (organization, warehouse) for 4 hours (the
 * URLs are valid 30 days, so a 4-hour-old URL has weeks left), whole while it
 * fits the entry budget and in pieces past it (F11-2). The answer is the same
 * object either way: `signedAt` is the OLDEST piece's, so the route's
 * expiresAt (signedAt + 30 days) is never later than any address's own.
 *
 * AGE GUARD: a value read from the cache with under one day of its signature
 * left (ORDER_PHOTO_URL_TTL_SECONDS) is not served; the map is built for this
 * visit without the cache, by the same builder and under the same fail-closed
 * rule. One old piece among fresh ones rebuilds the whole map the same way.
 *
 * ALL OR NOTHING: a failed piece, a piece past the 10 % rule or one that
 * cannot be rebuilt throws; never a map with fewer photos than the whole read.
 */
export async function loadPhoneThumbMapCached(
  organizationId: string,
  warehouseId: string,
): Promise<PhoneThumbMap> {
  const entry = await loadPhoneThumbMapEntryCached(organizationId, warehouseId);
  if (!isSplitMarker(entry)) {
    if (signatureHasTimeLeft(entry.signedAt, ORDER_PHOTO_URL_TTL_SECONDS)) return entry;
    return buildPhoneThumbMap(organizationId, warehouseId, null);
  }
  try {
    const pieces = await Promise.all(
      Array.from({ length: entry.cacheSplit }, (_, index) =>
        loadPhoneThumbMapPieceCached(organizationId, warehouseId, entry.cacheSplit, index).catch(
          (err: unknown) => {
            if (!isPartialPhotoSign<PhoneThumbMap>(err)) throw err;
            if (claimHourlyLogSlot(`log:orders_phone_thumbmap_partial:${warehouseId}:${index}`)) {
              console.warn(
                `[orders-phone] photo map for warehouse ${warehouseId}: piece ${index} of ${entry.cacheSplit} signed ${err.attempted - err.failed} of ${err.attempted} photos; serving it for this request, not storing it`,
              );
            }
            return err.value;
          },
        ),
      ),
    );
    if (!pieces.every((p) => signatureHasTimeLeft(p.signedAt, ORDER_PHOTO_URL_TTL_SECONDS))) {
      return await buildPhoneThumbMap(organizationId, warehouseId, null);
    }
    return {
      signedAt: oldestSignedAt(pieces.map((p) => p.signedAt)),
      photos: Object.assign({}, ...pieces.map((p) => p.photos)) as Record<string, string>,
    };
  } catch (err) {
    if (!isPieceOverBudget(err)) throw err;
    // A slice holds far more than its share (skewed ids): the map whole for
    // this visit, uncached, said once an hour.
    const built = await buildPhoneThumbMap(organizationId, warehouseId, null);
    if (claimHourlyLogSlot(`log:orders_phone_thumbmap_piece:${warehouseId}`)) {
      console.warn(
        `[orders-phone] photo map for warehouse ${warehouseId}: a piece is over the entry budget, building the map whole for this request; Next does not cache an entry over 2 MB`,
      );
    }
    void tripCacheEntrySize({
      entry: 'orders_phone_thumbmap_piece',
      tag: 'cache_entry_split.orders_phone_thumbmap_piece',
      bytes: cacheEntryBytes(built),
      organizationId,
      warehouseId,
      count: Object.keys(built.photos).length,
    });
    return built;
  }
}

export interface PhoneThumbMapPrewarmResult {
  organizationId: string;
  warehouseId: string;
  photoCount: number;
  ms: number;
  error: string | null;
}

/**
 * Warms the phone's photo map for one pair. Called by the prewarm cron only
 * (never from a request path: no-request-path-prewarm.guard.test.ts). Never
 * rejects: a failure is reported in the result and the sweep goes on.
 */
export async function prewarmPhoneThumbMap(
  organizationId: string,
  warehouseId: string,
): Promise<PhoneThumbMapPrewarmResult> {
  const t0 = Date.now();
  try {
    const map = await loadPhoneThumbMapCached(organizationId, warehouseId);
    return {
      organizationId,
      warehouseId,
      photoCount: Object.keys(map.photos).length,
      ms: Date.now() - t0,
      error: null,
    };
  } catch (err) {
    return {
      organizationId,
      warehouseId,
      photoCount: 0,
      ms: Date.now() - t0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
