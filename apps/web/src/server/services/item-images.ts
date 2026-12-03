import 'server-only';

import { unstable_cache } from 'next/cache';

import { itemPhotoPath, itemPhotoThumbPath } from '@stockpilot/core';

import type { AppVersionHeaders } from '@/lib/app-version-headers';
import { reportError } from '@/lib/error-reporter';
import { DecodeBusy } from '@/lib/image-decode';
import { SNIFFER_GATED_BUCKET_MIME_ALLOWLISTS } from '@/lib/image-signature';
import { makeItemPhotoLqip, makeItemPhotoThumbnail } from '@/lib/item-photo-thumbnail';
import {
  isValidStoragePath,
  itemImageAnyPathShape,
  itemImagePathShape,
  itemPhotoUploadPathShape,
} from '@/lib/storage-path';
import { createAdminClient } from '@/lib/supabase/admin';
import { uploadKindsForMimes } from '@/lib/upload-inspect';
import { checkRateLimit, releaseRateLimitClaim } from '@/lib/rate-limit';
import { settleInTime, STORAGE_STEP_LIMIT_MS } from '@/lib/storage-steps';
import { ITEM_IMAGE_MAX_BYTES } from '@/lib/upload-size-limits';
import { ServerBusyError } from '@/server/lib/server-busy';
import { checkStoredUpload, removeUnlessNamed, storageErrorCode } from '@/server/security/upload-checks';

import { audit } from './audit';
import { assertPermission, ServiceError, withContext, type ServiceContext } from './context';
import { fetchAllRowsByIds } from './lib/fetch-by-ids';
import { invalidateInventoryListAfterWrite } from './lib/inventory-list-cache';
import {
  itemImageObjectsNamed,
  itemPhotoUploadRecords,
  objectsNamedByOtherImageRows,
} from './lib/item-image-shared-objects';
import { SIGN_PATHS_PER_CALL, withStorageSignSlot } from './lib/storage-sign-limiter';

/** An item photo that could not be read at its finalize (never uploaded, or gone). */
const ITEM_PHOTO_UNREADABLE_MESSAGE = 'This photo could not be read. Try uploading it again.';

/** The answer when the per-person photo limit is reached (the web finalize's, and the phone mint's). */
const ITEM_PHOTO_LIMIT_MESSAGE = 'Too many photos in the last minute. Please wait a moment and try again.';

/**
 * Stage 6c-1a: the kinds of file the phone may upload an item photo as, by the
 * extension the mint is asked for, and the type its upload must declare. The
 * phone turns HEIC (and a GIF) into JPEG before it asks (signed-photo-upload.ts
 * preparePhoto), as it does for maintenance photos.
 */
const PHONE_PHOTO_CONTENT_TYPES: ReadonlyMap<string, 'image/jpeg' | 'image/png' | 'image/webp'> = new Map([
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['png', 'image/png'],
  ['webp', 'image/webp'],
]);

/** The phone mint's answer to any other extension (the maintenance mint's sentence). */
const PHONE_PHOTO_EXTENSION_MESSAGE =
  'Photos must be JPEG, PNG or WEBP. HEIC is converted on your device before upload.';

/**
 * Phone item photo mints per person per minute (stage 6c-1a). As high as the
 * finalize limit (ITEM_PHOTO_RECORD_LIMIT): a size run of ten sizes with five
 * photos mints fifty at once, so it only stops a loop.
 */
export const ITEM_PHOTO_MINT_LIMIT = 240;

/**
 * How long a phone finalize's claim on its upload holds (stage 6c-1a, as the
 * maintenance finalize's FINALIZE_UPLOAD_CLAIM_MS): longer than a finalize can
 * run. A finalize sent again after the photo is recorded is answered from the
 * row before the claim is asked; the phone's Retry starts from a new mint.
 */
const PHONE_FINALIZE_CLAIM_MS = 15 * 60 * 1000;

/** The answer when another finalize of this upload is (or may be) writing it. */
const PHOTO_BEING_SAVED_MESSAGE = 'This photo is already being saved.';
/**
 * The `details.reason` of that answer, and only of it: the one 409 the phone
 * sends again after a wait (any other 409 is final). Only the phone's own
 * builds with these routes read it; no released build calls them.
 */
export const PHOTO_BEING_SAVED_REASON = 'being_saved';

/**
 * How long a Replace photo's claim on the item's main photo holds (stage
 * 6c-1a). The claim is keyed by the NEWEST main photo the Replace read, so it
 * only meets another Replace that read the same main photo: once this one's
 * row is written, a later Replace reads a newer main photo and a new key.
 * Longer than the read, the claim and the row write take together (three
 * single statements, each under the database's statement time limit); a
 * Replace whose row write failed holds it that long, and a Replace of the
 * same main photo meanwhile is told to try again. Were it ever shorter than
 * those steps, two Replaces could both write and both step back (nothing
 * kept, nobody told saved): never two main photos.
 */
const PHONE_REPLACE_CLAIM_MS = 30 * 1000;

/** The answer to a path the phone finalize does not take (as the maintenance finalize's). */
const INVALID_UPLOAD_PATH_MESSAGE = 'Invalid upload path.';
const PHOTO_NOT_WRITABLE_MESSAGE = "You do not have permission to change this item's photos.";
const PHOTO_REPLACE_FAILED_MESSAGE = 'The photo could not be replaced. Try again.';
/**
 * The `details.reason` of that refusal. The phone reads it: a 409 normally
 * means "still being saved, ask again", but a replace that was undone will not
 * fix itself, so the phone shows the sentence and does not send again.
 */
export const PHOTO_NOT_REPLACED_REASON = 'not_replaced';

/**
 * That refusal. A conflict, not an internal_error: its words reach the caller
 * (an internal_error answers the generic sentence), and nothing internal is in
 * them.
 */
function notReplaced(): ServiceError {
  return new ServiceError('conflict', PHOTO_REPLACE_FAILED_MESSAGE, { reason: PHOTO_NOT_REPLACED_REASON });
}

/** The "being saved" 409: send the same finalize again shortly. */
function beingSaved(): ServiceError {
  return new ServiceError('conflict', PHOTO_BEING_SAVED_MESSAGE, { reason: PHOTO_BEING_SAVED_REASON });
}

/** The newest of some photo rows: by created_at, then by id. */
function newestRow<T extends { id: string; created_at?: string | null }>(rows: readonly T[]): T | null {
  let newest: T | null = null;
  for (const r of rows) {
    if (
      !newest ||
      String(r.created_at ?? '') > String(newest.created_at ?? '') ||
      (String(r.created_at ?? '') === String(newest.created_at ?? '') && r.id > newest.id)
    ) {
      newest = r;
    }
  }
  return newest;
}

/** A photo row as insertPhotoRow answers it. */
type PhotoRow = Awaited<ReturnType<ItemImagesService['insertPhotoRow']>>;

/** What the phone mint answers (POST /api/v1/items/{id}/images/upload-url). */
export interface PhoneItemPhotoTicket {
  /** Where the photo goes: send it back to the finalize unchanged. */
  path: string;
  /** Where to PUT the bytes. */
  signedUrl: string;
  token: string;
  /** The type the PUT must declare, from the extension. */
  contentType: 'image/jpeg' | 'image/png' | 'image/webp';
  /** The largest photo the finalize takes, in bytes (the bucket's cap). */
  maxBytes: number;
}

/** What the phone finalize is given (POST /api/v1/items/{id}/images). */
export interface PhoneItemPhotoFinalizeInput {
  /** The path the mint answered, unchanged. */
  path: string;
  /** The photo becomes the item's main photo (the web's isFirst). */
  primary: boolean;
  /**
   * The photo replaces the item's main photo: it is written as the main photo,
   * and only then are the main photos read just before it was written removed,
   * through remove() (the website's own removal: its file kept while another
   * row names it). See writeReplacingMainPhoto.
   */
  replacePrimary: boolean;
  /** The app's version headers, for counting only (never a decision). */
  app: AppVersionHeaders;
}

/** What the phone finalize answers. */
export interface PhoneItemPhotoFinalized {
  id: string;
  path: string;
  /** The thumbnail the server made, or null when none could be made. */
  thumbPath: string | null;
  /** True when this upload was recorded already (a finalize sent again): no second row. */
  alreadyRecorded: boolean;
  /** How many earlier main photos a replace removed. */
  replaced: number;
}

/**
 * Photo finalizes per person per minute (part 6). One pick in the gallery
 * uploader sends one finalize for every photo it accepts, with no cap on how
 * many (three at a time), and a size run on the item form sends one for every
 * staged photo of every size: so the limit is set well above any pace a
 * browser reaches, and only stops a loop.
 */
export const ITEM_PHOTO_RECORD_LIMIT = 240;

/**
 * Long-lived signed URL per storage path. The signed URL itself is
 * valid for 30 days; we cache the value via Vercel's data cache for
 * 25 days so every page load returns the SAME URL for the same image
 * for ~25 days.
 *
 * Why this matters for perceived load speed:
 *   The current code path mints a fresh signed URL on every request.
 *   Each fresh URL has a different `sig` + `exp` query, so Vercel's
 *   image optimizer (which keys on the full URL) sees a brand-new
 *   entry every refresh and re-encodes from scratch. That's the
 *   200-500ms-per-thumbnail tax users were feeling on revisits.
 *   Stable URL ⇒ optimizer cache hit ⇒ near-zero latency thumbs.
 *
 * Why service-role: signing a path is org-agnostic — the resulting
 * URL is identical regardless of who minted it, so caching across
 * users is safe. Authorization already happened in the outer
 * primaryImagesForItems / list call: the storage_path was selected by
 * the caller's RLS-scoped query, joined to the ITEM it belongs to (see
 * ITEM-LEVEL AUTHORIZATION on the class below). The admin client just
 * performs the signing op without needing a per-request supabase instance.
 */
const SIGNED_URL_TTL_SEC = 30 * 24 * 60 * 60;
const SIGNED_URL_CACHE_SEC = 25 * 24 * 60 * 60;

/* ---- batch-sign plumbing (cold-start plan rank 3, 2026-07-06) ----------
 *
 * `signedUrls` used to resolve a whole list page as N independent
 * per-path cache reads, each of which — on a cache miss — issued its own
 * `createSignedUrl` HTTP call. For the instant-mode dataset that meant up
 * to ~500 sequential-ish storage calls after any deploy that rotated this
 * chunk (the exact per-path fan-out the orders storefront already ripped
 * out — see the FIX 6 note below). The fix has three cooperating layers,
 * chosen so SAME PATH → SAME URL stability for the ~25-day window is
 * preserved (the loader-header warning about URL rotation is law):
 *
 *   1. The per-path `unstable_cache` entries remain THE source of URL
 *      stability — nothing about their key axes (one explicit string +
 *      the path arg) or 25-day TTL changes.
 *   2. On a batch resolve, ONE `createSignedUrls` call covering every
 *      not-in-memo path is started (not awaited) and primed into
 *      `pendingBatchSigns`. The per-path cached fns are then read in
 *      parallel: HITS return their existing stable URL without ever
 *      touching the batch; MISSES consume the batch result inside the
 *      wrapped fn — so a fully-cold page pays ONE storage round trip
 *      instead of hundreds, and the batch-minted URL becomes the stable
 *      cached value. A path the batch failed to sign falls back to the
 *      original single `createSignedUrl`, keeping per-path resilience.
 *   3. A bounded in-process memo short-circuits the per-path Data Cache
 *      GET storm on warm instances (hundreds of network GETs per render
 *      otherwise). It only ever stores values that came out of the
 *      per-path cache, so it can't introduce URL rotation — worst case it
 *      serves a URL for MEMO_TTL_MS after a tag-invalidation that the
 *      Data Cache would have already dropped, which for signed image URLs
 *      (30-day validity, path-immutable content) is harmless.
 *
 * Concurrency note: two overlapping requests may prime overlapping paths
 * with different batch promises; whichever wrapped-fn write lands in the
 * Data Cache becomes the stable URL — the same last-write-wins behavior
 * two concurrent single-sign misses have always had.
 */
const pendingBatchSigns = new Map<string, Promise<Map<string, string>>>();

/** In-process memo of per-path SUCCESSES (never nulls — pattern #6). */
const signedUrlMemo = new Map<string, { url: string; expiresAtMs: number }>();
const MEMO_TTL_MS = 60 * 60 * 1000; // 1h — tiny vs the 25-day cache window
const MEMO_MAX_ENTRIES = 20_000;

function memoGet(path: string): { url: string } | null {
  const hit = signedUrlMemo.get(path);
  if (!hit) return null;
  if (hit.expiresAtMs < Date.now()) {
    signedUrlMemo.delete(path);
    return null;
  }
  return hit;
}

function memoSet(path: string, url: string): void {
  if (signedUrlMemo.size >= MEMO_MAX_ENTRIES) {
    // Crude but sufficient eviction at this scale: drop the oldest
    // insertion-order entries (Map preserves insertion order).
    let toDrop = Math.ceil(MEMO_MAX_ENTRIES / 10);
    for (const key of signedUrlMemo.keys()) {
      signedUrlMemo.delete(key);
      if (--toDrop <= 0) break;
    }
  }
  signedUrlMemo.set(path, { url, expiresAtMs: Date.now() + MEMO_TTL_MS });
}

/**
 * HI-8 read-side gate. Every function below signs a DB-sourced path with the
 * SERVICE-ROLE client, which bypasses RLS by construction — so a path that
 * reached the column before the write-side shapes existed (or through the
 * mobile PostgREST insert path, which never passes through a service) must
 * not be handed to storage unchecked. `itemImageAnyPathShape` is structural
 * rather than id-pinned because these callers legitimately do not know the
 * owning org: `public-items.ts` renders an UNAUTHENTICATED public page.
 *
 * Verified safe against production before enabling: all 465 `storage_path`
 * and all 461 `thumb_path` rows match this shape exactly, so no existing
 * image blanks. Fail-closed is deliberate — an unrecognised path yields no
 * URL rather than a service-role-signed one, and callers already treat a
 * missing URL as "no image" (never negatively cached, see the note on
 * `signItemImageMaster`).
 */
function isSignableItemImagePath(storagePath: string): boolean {
  return isValidStoragePath(storagePath, itemImageAnyPathShape());
}

/** createSignedUrls covering `paths`, in calls of at most
 *  SIGN_PATHS_PER_CALL (storage-api answers 400 for the whole call past 1000
 *  paths, L17), run together inside one sign slot. Never throws — per-path
 *  failures (and a failed call) just leave paths out of the map, and the
 *  per-path signer falls back to its single-sign path. */
async function batchSignPaths(paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  // Drop malformed paths before the batch rather than after: createSignedUrls
  // is one call for the whole array, so a single traversal path would
  // otherwise be signed alongside the legitimate ones.
  const safePaths = paths.filter(isSignableItemImagePath);
  if (safePaths.length === 0) return out;
  const chunks: string[][] = [];
  for (let i = 0; i < safePaths.length; i += SIGN_PATHS_PER_CALL) {
    chunks.push(safePaths.slice(i, i + SIGN_PATHS_PER_CALL));
  }
  try {
    const admin = createAdminClient();
    const bucket = admin.storage.from('item-images');
    const answers = await withStorageSignSlot(() =>
      Promise.all(
        chunks.map((chunk) =>
          bucket.createSignedUrls(chunk, SIGNED_URL_TTL_SEC).catch(() => null),
        ),
      ),
    );
    for (const answer of answers) {
      // A failed call leaves its own paths to the single signer.
      if (!answer || answer.error || !answer.data) continue;
      for (const entry of answer.data) {
        if (entry.signedUrl && !entry.error && entry.path) {
          out.set(entry.path, entry.signedUrl);
        }
      }
    }
  } catch {
    // fall through — misses single-sign individually
  }
  return out;
}

// THROWS on failure (no try/catch here) so `unstable_cache` does NOT persist a
// null for the 25-day TTL — a transient signing/quota error self-heals on the
// next call instead of poisoning the entry until a version bump. The public
// wrapper below catches → null so callers are unchanged.
const signItemImageMaster = unstable_cache(
  async (storagePath: string): Promise<string> => {
    // Batch-primed path (rank 3): a surrounding signedUrls() call already
    // started ONE createSignedUrls covering this path — consume it instead
    // of issuing an individual storage call. Only runs on a cache MISS
    // (hits never enter this fn), so cached URLs stay byte-stable.
    const primed = pendingBatchSigns.get(storagePath);
    if (primed) {
      const url = (await primed).get(storagePath);
      if (url) return url;
      // batch didn't cover it (partial failure) → single-sign below
    }
    const admin = createAdminClient();
    // A cold cache used to start one of these per path, all at once (see
    // storage-sign-limiter.ts); the request now waits for a slot.
    const { data, error } = await withStorageSignSlot(() =>
      admin.storage.from('item-images').createSignedUrl(storagePath, SIGNED_URL_TTL_SEC),
    );
    if (error || !data?.signedUrl) {
      throw new Error(`sign master failed: ${error?.message ?? 'no signedUrl'}`);
    }
    return data.signedUrl;
  },
  // v4 (2026-07-06): batch-primed signer (rank 3). The source change would
  // have rotated the implicit key anyway; the explicit bump keeps the
  // versioning honest. One-time cold refill per path — now paid as ONE
  // batched call per page instead of a per-path storm.
  ['item-image-signed-url-v4'],
  { revalidate: SIGNED_URL_CACHE_SEC, tags: ['item-image-signed-url'] },
);
/** Called when a sign attempt failed (not for a path rejected by shape). */
type SignFailureSink = (err: unknown) => void;

async function getCachedItemImageSignedUrl(
  storagePath: string,
  onFailure?: SignFailureSink,
): Promise<string | null> {
  // Checked BEFORE the cached signer so a rejected path never creates an
  // `unstable_cache` entry at all.
  if (!isSignableItemImagePath(storagePath)) return null;
  try {
    return await signItemImageMaster(storagePath);
  } catch (err) {
    console.warn(
      `[item-image] master sign failed (${storagePath}): ${err instanceof Error ? err.message : String(err)}`,
    );
    onFailure?.(err);
    return null;
  }
}

/**
 * Signed URL that points at a server-side resized variant of the
 * master via Supabase Storage's transform option. Used as a fallback
 * when the row has no pre-resized `thumb_path` (items uploaded
 * before migration 0122). Supabase resizes on demand (Pro plan
 * feature) so we still get ~20-50 KB instead of the 2048px master,
 * which is critical for PDF rendering: react-pdf fetches each
 * `<Image>` src at render time and the master would balloon a PDF
 * to hundreds of MB.
 *
 * Cached separately from the plain signed URL because the
 * transform params are part of the URL signature.
 */
// THROWS on failure (see signItemImageMaster note) so transient transform/quota
// errors aren't negatively cached for 25 days. Public wrapper catches → null.
const signItemImageTransformed = unstable_cache(
  async (storagePath: string, width: number): Promise<string> => {
    const admin = createAdminClient();
    const { data, error } = await withStorageSignSlot(() =>
      admin.storage.from('item-images').createSignedUrl(storagePath, SIGNED_URL_TTL_SEC, {
        transform: { width, height: width, resize: 'cover' },
      }),
    );
    if (error || !data?.signedUrl) {
      throw new Error(`sign transform failed: ${error?.message ?? 'no signedUrl'}`);
    }
    return data.signedUrl;
  },
  // v3 (2026-06-02): companion bump to the plain signer; throws-instead-of-null.
  ['item-image-signed-url-transform-v3'],
  { revalidate: SIGNED_URL_CACHE_SEC, tags: ['item-image-signed-url'] },
);
async function getCachedItemImageTransformedSignedUrl(
  storagePath: string,
  width: number,
  onFailure?: SignFailureSink,
): Promise<string | null> {
  // Same gate as the plain signer — this path also reaches storage with the
  // service-role client, just with transform params folded into the signature.
  if (!isSignableItemImagePath(storagePath)) return null;
  try {
    return await signItemImageTransformed(storagePath, width);
  } catch (err) {
    console.warn(
      `[item-image] transform sign failed (${storagePath}): ${err instanceof Error ? err.message : String(err)}`,
    );
    onFailure?.(err);
    return null;
  }
}

/**
 * Report the images a call could not sign, once per call, with counts only.
 * A failed sign still degrades to "no photo" for that item (the page or
 * export goes on), but it used to do so with nothing but a console line per
 * path, so a cold run that dropped 112 of 356 thumbnails looked like success.
 */
function reportSignFailures(
  method: string,
  requested: number,
  failed: number,
  firstError: unknown,
): void {
  if (failed === 0) return;
  void reportError(new Error('Item image signing failed; those images are missing'), {
    tag: 'item_images.sign_failed',
    level: 'warning',
    extra: {
      method,
      requested,
      failed,
      detail: firstError instanceof Error ? firstError.message : String(firstError),
    },
  });
}

// NOTE (2026-07-01, media audit): a "width-only on-demand transform of the
// master at 400px" variant for picker cards was tried here and REVERTED the
// same day. On-demand transforms re-render from the 2048px master on first
// view (seconds-long stalls + failures under a 350-item burst), and
// aspect-preserving variants get grossly re-cropped by the cards'
// object-cover cells. Picker sharpness should come from PRE-GENERATED
// thumbs instead — see THUMB_DIMENSION in lib/image-variants.ts.
//
// NOTE (2026-07-01, storefront FIX 6): a per-path `cachedCatalogThumbUrl`
// helper briefly lived here for the orders storefront. It was removed —
// resolving a whole catalog through per-path unstable_cache reads means
// hundreds of nested cache GETs per recompute (~5s cold). Whole-catalog
// consumers should BATCH via storage.createSignedUrls inside their own
// coarse-grained cache instead (see orders/new/page.tsx's thumb map).

/**
 * ITEM-LEVEL AUTHORIZATION (2026-09-28). Every `item_images` read in this
 * class embeds `item:inventory_items!item_id!inner(id)`, and it must stay that
 * way.
 *
 * Why the embed. `item_images_select` (0003, 0140) let ANY org member read
 * every image row of the org, while `inventory_items_select` (0229) is
 * narrower: a staff member or viewer sees only the items of their warehouses,
 * charters and (viewers) categories. The image rows alone therefore
 * authorized nothing, and the paths they carried were signed with the
 * service-role client, which bypasses storage RLS. So any member could have
 * the photo of an item they cannot see signed for them:
 * `/api/items/:id/image-master` for any id, a PO's lines, report PDFs built
 * from org-wide movement rows. Proven on the local stack on 2026-09-28: a
 * category-scoped viewer and a warehouse-scoped staff member both got 200 and
 * a working signed URL for items outside their scope.
 *
 * How the embed closes it. PostgREST runs an embed as the same role, so the
 * `inventory_items` RLS policy decides the embedded row, and `!inner` drops
 * every image row whose item the caller cannot read. That is the caller's
 * OWN item authorization, in the same request that picks the paths, before
 * any service-role signing, with no extra round trip. A service-role context
 * (the public catalog thumbnails route) bypasses RLS, so the embed changes
 * nothing there. Methods that take PATHS instead of item ids (`signedUrls`)
 * sign whatever they are handed: their callers select those paths through
 * `list()` after the item has cleared its own read (item-detail.tsx), or
 * through the manager-only cached inventory loader.
 *
 * The database now says the same thing (migration 0381, 2026-09-29): a photo
 * row, and the stored object, is readable only through a readable item, and
 * writable only for an item the caller can read and change, at a path that
 * names it. That closed the residual a member's OWN client had (list every
 * row of the org, sign any org object). The embed stays: it is this
 * service's own check, it keeps a scoped read identical if a policy ever
 * regresses, and the tests below hold it in place.
 */
export class ItemImagesService {
  constructor(private readonly ctx: ServiceContext) {}

  static async forCurrentUser() {
    return new ItemImagesService(await withContext());
  }

  async list(itemId: string) {
    const { data, error } = await this.ctx.supabase
      .from('item_images')
      // Item-level authorization: see the class comment.
      .select('id, storage_path, alt, sort_order, is_primary, item:inventory_items!item_id!inner(id)')
      .eq('organization_id', this.ctx.organizationId)
      .eq('item_id', itemId)
      .order('sort_order', { ascending: true });
    if (error) throw new ServiceError('internal_error', error.message);
    return data ?? [];
  }

  async signedUrls(paths: string[]): Promise<Map<string, string>> {
    if (paths.length === 0) return new Map();
    // Three-layer resolve (rank 3 — see the batch-sign plumbing header):
    //   1. in-process memo (zero network) for warm instances,
    //   2. per-path Data Cache entries (25-day TTL — THE URL-stability
    //      source: same path → same URL, which is what keeps browser +
    //      Vercel image-optimizer caches hitting),
    //   3. cache misses consume ONE batched createSignedUrls started in
    //      parallel with layer 2, instead of a per-path storage-call storm.
    const map = new Map<string, string>();
    const unmemoized: string[] = [];
    for (const path of paths) {
      const memo = memoGet(path);
      if (memo) map.set(path, memo.url);
      else unmemoized.push(path);
    }
    if (unmemoized.length === 0) return map;

    // Start the batch WITHOUT awaiting so it overlaps the per-path cache
    // reads; only misses (inside the wrapped fn) ever await it. Total
    // latency ≈ max(dataCacheReads, batchSign) instead of their sum.
    const batchPromise = batchSignPaths(unmemoized);
    for (const path of unmemoized) pendingBatchSigns.set(path, batchPromise);
    let failed = 0;
    let firstError: unknown = null;
    const onFailure: SignFailureSink = (err) => {
      failed += 1;
      firstError ??= err;
    };
    try {
      const entries = await Promise.all(
        unmemoized.map(async (path) => {
          const url = await getCachedItemImageSignedUrl(path, onFailure);
          return [path, url] as const;
        }),
      );
      for (const [path, url] of entries) {
        // Memoize SUCCESSES only (recurring bug pattern #6: never cache a
        // null) — a transient sign failure retries on the next request
        // instead of sticking for MEMO_TTL_MS.
        if (url) {
          memoSet(path, url);
          map.set(path, url);
        }
      }
    } finally {
      // Only clear our own primes — an overlapping request may have
      // re-primed some of these paths with its own batch.
      for (const path of unmemoized) {
        if (pendingBatchSigns.get(path) === batchPromise) pendingBatchSigns.delete(path);
      }
    }
    reportSignFailures('signedUrls', paths.length, failed, firstError);
    return map;
  }

  /**
   * Fallback for items with no `item_images` row (bulk-imported books keep an
   * external cover URL in `custom_fields.thumbnail_url`): adds each one found
   * to `result`. Throws on a failed read, as the image reads above do.
   */
  private async addCustomFieldThumbnails(
    unresolved: string[],
    result: Map<string, string>,
  ): Promise<void> {
    const ctx = this.ctx;
    const rows = await fetchAllRowsByIds<{
      id: string;
      custom_fields: unknown;
    }>(
      unresolved,
      (batch) => (from, to) =>
        ctx.supabase
          .from('inventory_items')
          .select('id, custom_fields')
          .eq('organization_id', ctx.organizationId)
          .in('id', batch)
          .order('id')
          .range(from, to),
    );
    for (const row of rows) {
      const cf = row.custom_fields;
      if (cf && typeof cf === 'object') {
        const url = (cf as { thumbnail_url?: unknown }).thumbnail_url;
        if (typeof url === 'string' && url.length > 0 && url.length < 2000) {
          result.set(row.id, url);
        }
      }
    }
  }

  /**
   * Returns a Map<itemId, masterSignedUrl> for the primary (or first)
   * image per item across the given list. Two round trips for up to 100
   * items: the `item_images` read, one `createSignedUrls` for all matched
   * paths. Used by PDF + JSON-API surfaces that want the full image URL.
   *
   * Every `item_images` read in this class is BATCHED through
   * `fetchAllRowsByIds` (100 ids per request, each batch paged past the
   * 1000-row cap): the catalog thumbnails and exports pass up to 1000 ids,
   * and one `.in()` past ~215 uuids answers 414 locally and fails as "fetch
   * failed" in production after ~7 s of retries. Values are deduped, so all
   * of one item's rows sit in one batch and the primary-first pick is
   * unchanged; the `id` tie-break keeps pages stable.
   *
   * For list-page row thumbnails — which want the 200px pre-resized
   * thumb + LQIP blur placeholder — use {@link primaryImagesWithThumbsForItems}
   * instead.
   */
  async primaryImagesForItems(itemIds: string[]): Promise<Map<string, string>> {
    if (itemIds.length === 0) return new Map();

    const ctx = this.ctx;
    const data = await fetchAllRowsByIds<{ item_id: string; storage_path: string }>(
      itemIds,
      (batch) => (from, to) =>
        ctx.supabase
          .from('item_images')
          // Item-level authorization: see the class comment.
          .select('item_id, storage_path, is_primary, sort_order, item:inventory_items!item_id!inner(id)')
          .eq('organization_id', ctx.organizationId)
          .in('item_id', batch)
          .order('is_primary', { ascending: false })
          .order('sort_order', { ascending: true })
          .order('id')
          .range(from, to),
    );

    const pathByItem = new Map<string, string>();
    for (const row of data) {
      if (!pathByItem.has(row.item_id)) {
        pathByItem.set(row.item_id, row.storage_path);
      }
    }

    const urlByPath = await this.signedUrls([...pathByItem.values()]);
    const result = new Map<string, string>();
    for (const [itemId, path] of pathByItem) {
      const url = urlByPath.get(path);
      if (url) result.set(itemId, url);
    }
    return result;
  }

  /**
   * Like {@link primaryImagesForItems} but returns the richer shape
   * the list pages need:
   *   • `url`       — signed URL of the master (2048px) — used by the
   *                   hover-preview prefetch + lightbox.
   *   • `thumbUrl`  — signed URL of the pre-resized ~200px thumb when
   *                   the row has one (uploads after 0122); null
   *                   otherwise so the caller falls back to `url`.
   *   • `lqip`      — base64 data URL of the 16x16 blur placeholder
   *                   for use as next/image's blurDataURL; null when
   *                   the row pre-dates the LQIP column.
   *
   * Same two-round-trip cost as primaryImagesForItems — one query for
   * the rows, one batched signed-URLs call covering master + thumb
   * paths together.
   */
  async primaryImagesWithThumbsForItems(
    itemIds: string[],
  ): Promise<
    Map<string, { url: string; thumbUrl: string | null; lqip: string | null }>
  > {
    if (itemIds.length === 0) return new Map();

    type Row = {
      item_id: string;
      storage_path: string;
      thumb_path: string | null;
      lqip: string | null;
    };
    const ctx = this.ctx;
    const data = await fetchAllRowsByIds<Row>(
      itemIds,
      (batch) => (from, to) =>
        ctx.supabase
          .from('item_images')
          // Item-level authorization: see the class comment.
          .select(
            'item_id, storage_path, thumb_path, lqip, is_primary, sort_order, item:inventory_items!item_id!inner(id)',
          )
          .eq('organization_id', ctx.organizationId)
          .in('item_id', batch)
          .order('is_primary', { ascending: false })
          .order('sort_order', { ascending: true })
          .order('id')
          .range(from, to),
    );

    const pickByItem = new Map<string, Row>();
    for (const row of data) {
      if (!pickByItem.has(row.item_id)) pickByItem.set(row.item_id, row);
    }

    // Batch every distinct path (master + thumb) into one signed-URL
    // resolution. The unstable_cache layer keys per path so multiple
    // items sharing a thumb path are a single cache hit either way.
    const paths = new Set<string>();
    for (const row of pickByItem.values()) {
      paths.add(row.storage_path);
      if (row.thumb_path) paths.add(row.thumb_path);
    }
    const urlByPath = await this.signedUrls([...paths]);

    const result = new Map<
      string,
      { url: string; thumbUrl: string | null; lqip: string | null }
    >();
    for (const [itemId, row] of pickByItem) {
      const url = urlByPath.get(row.storage_path);
      if (!url) continue;
      const thumbUrl = row.thumb_path ? urlByPath.get(row.thumb_path) ?? null : null;
      result.set(itemId, { url, thumbUrl, lqip: row.lqip });
    }
    return result;
  }

  /**
   * Shared implementation behind {@link primaryImagesForPdfRendering},
   * {@link primaryImagesForServerDecoding} and
   * {@link primaryImagesForBrowserDisplay}. All callers need the exact same
   * `item_images` row pick (one per item, primary-first) and the exact same
   * Phase 2 `custom_fields.thumbnail_url` fallback for items with no
   * `item_images` row at all (bulk-imported books) — they differ ONLY in how
   * a picked row resolves to a signed URL, which is why that piece is the
   * one thing passed in as `resolveRow` rather than duplicated per method.
   */
  private async resolvePrimaryImageUrls(
    method: string,
    itemIds: string[],
    resolveRow: (
      row: {
        item_id: string;
        storage_path: string;
        thumb_path: string | null;
      },
      onFailure: SignFailureSink,
    ) => Promise<string | null>,
  ): Promise<Map<string, string>> {
    if (itemIds.length === 0) return new Map();

    type Row = {
      item_id: string;
      storage_path: string;
      thumb_path: string | null;
    };
    const ctx = this.ctx;
    const data = await fetchAllRowsByIds<Row>(
      itemIds,
      (batch) => (from, to) =>
        ctx.supabase
          .from('item_images')
          // Item-level authorization: see the class comment.
          .select(
            'item_id, storage_path, thumb_path, is_primary, sort_order, item:inventory_items!item_id!inner(id)',
          )
          .eq('organization_id', ctx.organizationId)
          .in('item_id', batch)
          .order('is_primary', { ascending: false })
          .order('sort_order', { ascending: true })
          .order('id')
          .range(from, to),
    );

    const pickByItem = new Map<string, Row>();
    for (const row of data) {
      if (!pickByItem.has(row.item_id)) pickByItem.set(row.item_id, row);
    }

    // Phase 1 — resolve each picked row to a signed URL via the
    // caller-supplied chain (transform-first for PDF/Excel, plain-first for
    // browsers — see the two public wrappers below for why they differ).
    // `targetWidth` isn't a parameter here — each public wrapper closes over
    // its own in `resolveRow` since only their transform legs need it.
    // An item counts as failed when a sign attempt for it failed and it
    // ended with no URL; a failed transform leg rescued by the next leg is not.
    const signFailedItems = new Set<string>();
    let firstError: unknown = null;
    const signed = await Promise.all(
      [...pickByItem.entries()].map(async ([itemId, row]) => {
        const url = await resolveRow(row, (err) => {
          signFailedItems.add(itemId);
          firstError ??= err;
        });
        return url ? ([itemId, url] as const) : null;
      }),
    );

    const result = new Map<string, string>();
    for (const entry of signed) {
      if (entry) result.set(entry[0], entry[1]);
    }

    // Phase 2 — fallback to inventory_items.custom_fields.thumbnail_url
    // for any items NOT already resolved above. Bulk-imported books
    // (the ISBN importer in apps/web/src/server/actions/books-bulk-import.ts
    // line 79) store the cover URL there instead of creating an
    // item_images row. Without this fallback the entire books portion
    // of every PDF/list would show placeholder squares.
    //
    // These URLs are typically public CDN links (Google Books,
    // Open Library, archive.org); no signing required.
    const unresolved = itemIds.filter((id) => !result.has(id));
    if (unresolved.length > 0) {
      await this.addCustomFieldThumbnails(unresolved, result);
    }
    let failed = 0;
    for (const id of signFailedItems) if (!result.has(id)) failed += 1;
    reportSignFailures(method, pickByItem.size, failed, firstError);
    return result;
  }

  /**
   * Returns a Map<itemId, smallSignedUrl> sized for PDF/Excel rendering.
   * USE THIS FOR: react-pdf `<Image>` sources and the Excel image embedder
   * (export-images.ts) — anything that fetches the bytes SERVER-SIDE and
   * decodes them outside a browser.
   *
   * Per-item resolution order — TRANSFORM-FIRST, never the plain signer as
   * the first attempt:
   *   1. transform(thumb_path) — re-encode the stored 200px WebP through
   *      Supabase Storage's transform endpoint (width: targetWidth,
   *      resize: cover).
   *   2. transform(storage_path) — same re-encode against the 2048px
   *      master, when there is no thumb_path (pre-0122 uploads).
   *   3. plain(thumb_path) — last-resort, only when both transform signs
   *      fail (e.g. the transform service itself is down).
   *
   * WHY transform-first: every stored thumb in this system is WebP, which
   * @react-pdf/renderer cannot decode (blank image) and the Excel embedder's
   * PNG/JPEG sniff rejects outright. The Supabase transform endpoint
   * re-encodes on the way out — WebP in becomes PNG out, JPEG stays JPEG,
   * for a server-side fetch (verified against production storage
   * 2026-08-04) — so a transformed URL is the only form every PDF/Excel
   * consumer can actually render. Transforming the small THUMB by
   * preference avoids transforming the 2048px master on demand, the exact
   * stall/failure mode the media audit reverted (see the NOTE above this
   * class). URLs cached 25 days via unstable_cache.
   *
   * Do NOT point a browser `<img>`/next/image consumer at this — browsers
   * decode WebP natively for free, so paying for a PNG re-encode here is
   * pure waste. Use {@link primaryImagesForBrowserDisplay} instead.
   *
   * Rows whose item has no `item_images` row at all fall through to the
   * `custom_fields.thumbnail_url` fallback (Phase 2, shared with the
   * browser variant); still-unresolved rows simply don't appear in the
   * result map and the caller renders a placeholder.
   *
   * `targetWidth` defaults to 200 to match the stored thumb_path dimension
   * and the typical PDF thumbnail cell (22pt × ~2x density).
   */
  async primaryImagesForPdfRendering(
    itemIds: string[],
    targetWidth = 200,
  ): Promise<Map<string, string>> {
    return this.resolvePrimaryImageUrls(
      'primaryImagesForPdfRendering',
      itemIds,
      async (row, onFailure) => {
        return (
          (row.thumb_path
            ? await getCachedItemImageTransformedSignedUrl(row.thumb_path, targetWidth, onFailure)
            : null) ??
          (await getCachedItemImageTransformedSignedUrl(
            row.storage_path,
            targetWidth,
            onFailure,
          )) ??
          (row.thumb_path ? await getCachedItemImageSignedUrl(row.thumb_path, onFailure) : null)
        );
      },
    );
  }

  /**
   * Returns a Map<itemId, smallSignedUrl> for a caller that fetches the bytes
   * SERVER-SIDE and can decode WebP ITSELF — today the inventory export
   * pipeline (lib/exports/export-images.ts, which runs WebP through sharp
   * before handing PNG bytes to exceljs / react-pdf).
   *
   * Per-item resolution order — PLAIN-first:
   *   1. plain(thumb_path) — a signed OBJECT URL of the stored 200px WebP.
   *      No transform parameters, so it is served from the CDN-cached object
   *      path and is NOT subject to Supabase's image-transformation rate
   *      limit.
   *   2. transform(storage_path, targetWidth) — only when the row has no
   *      thumb_path (pre-0122 uploads); the master is 2048px, far too big to
   *      embed, so this is the one leg that still needs the transformer.
   *   3. custom_fields.thumbnail_url — Phase 2 fallback for items with no
   *      item_images row (bulk-imported books), unchanged.
   *
   * WHY not {@link primaryImagesForPdfRendering}: that chain is
   * TRANSFORM-first because its consumers (react-pdf `<Image src={url}>` in
   * the pick slip, packing slips and report PDFs) cannot decode WebP, so the
   * transformer's PNG re-encode is the only form they can render. But the
   * transformer is rate-limited per project: on 2026-08-18 one L4L "DC4
   * Inventory Items" Excel export issued 272 `/storage/v1/render/image`
   * requests in 24 seconds and 30 of them came back HTTP 429 — each one a
   * blank picture cell, interleaved with rows whose files were identical in
   * every way. A consumer that decodes WebP itself has no reason to pay for
   * that endpoint at all for the common (has-thumb) case, so it takes the
   * plain object URL and only falls back to a transform when there is no
   * thumb to sign. The PDF-rendering chain is unchanged for its URL
   * consumers.
   *
   * `targetWidth` defaults to 200, matching the stored thumb_path dimension —
   * only exercised on the no-thumb transform fallback leg.
   */
  async primaryImagesForServerDecoding(
    itemIds: string[],
    targetWidth = 200,
  ): Promise<Map<string, string>> {
    return this.resolvePrimaryImageUrls(
      'primaryImagesForServerDecoding',
      itemIds,
      async (row, onFailure) => {
        return row.thumb_path
          ? await getCachedItemImageSignedUrl(row.thumb_path, onFailure)
          : await getCachedItemImageTransformedSignedUrl(row.storage_path, targetWidth, onFailure);
      },
    );
  }

  /**
   * Returns a Map<itemId, smallSignedUrl> for BROWSER-rendered image strips
   * (e.g. the orders storefront quick-add row) — a do-not-regress perf
   * surface. USE THIS FOR: any `<img>`/next/image consumer that decodes the
   * bytes client-side.
   *
   * Per-item resolution order — PLAIN-first, the inverse of the PDF/Excel
   * variant:
   *   1. plain(thumb_path) — sign the stored 200px WebP directly, no
   *      transform round-trip. Cheapest possible path.
   *   2. transform(storage_path) — only when the row has no thumb_path
   *      (pre-0122 uploads), asking Supabase to resize the 2048px master
   *      down to `targetWidth` on the fly.
   *
   * WHY plain-first: browsers decode WebP natively, so signing the stored
   * thumb as-is is strictly cheaper than routing it through the transform
   * endpoint for a PNG re-encode nobody needs — that re-encode exists
   * ONLY to satisfy PDF/Excel renderers that can't handle WebP (see
   * {@link primaryImagesForPdfRendering}). This is the ORIGINAL resolution
   * chain this service used before the PDF/Excel path needed a
   * transform-first fix; it stays correct and unchanged for browsers.
   *
   * Rows whose item has no `item_images` row at all fall through to the
   * `custom_fields.thumbnail_url` fallback (Phase 2, shared with the PDF
   * variant); still-unresolved rows simply don't appear in the result map.
   *
   * `targetWidth` defaults to 200, matching the stored thumb_path
   * dimension — only exercised on the no-thumb transform fallback leg.
   */
  async primaryImagesForBrowserDisplay(
    itemIds: string[],
    targetWidth = 200,
  ): Promise<Map<string, string>> {
    return this.resolvePrimaryImageUrls(
      'primaryImagesForBrowserDisplay',
      itemIds,
      async (row, onFailure) => {
        return row.thumb_path
          ? await getCachedItemImageSignedUrl(row.thumb_path, onFailure)
          : await getCachedItemImageTransformedSignedUrl(row.storage_path, targetWidth, onFailure);
      },
    );
  }

  /**
   * Primary image URL per item pointing at the SHARP source — the master
   * (`storage_path`, capped 2048px WebP) rather than the 200-400px
   * pre-generated thumb. The PUBLIC catalog renders these through next/image,
   * whose optimizer downscales + re-encodes to the exact ~240px card cell, so
   * a large source yields a crisp retina card at a small delivered byte size.
   * The thumb path stays right for PDF/Excel rendering (react-pdf can't
   * optimize, and needs a decodable format anyway) — that surface keeps
   * {@link primaryImagesForPdfRendering}. Other browser-side thumb consumers
   * want {@link primaryImagesForBrowserDisplay} or the list-page-oriented
   * primaryImagesWithThumbsForItems instead. Falls back to
   * `custom_fields.thumbnail_url` (external ISBN covers) for items with no
   * `item_images` row, same as the PDF signer.
   *
   * `opts.imaged`, when given, receives every item that HAS an item_images
   * row, whether or not its URL could be signed, so a caller can tell "this
   * item's image could not be loaded" from "this item has no image".
   */
  async primaryMasterUrlsForItems(
    itemIds: string[],
    opts: { imaged?: Set<string> } = {},
  ): Promise<Map<string, string>> {
    if (itemIds.length === 0) return new Map();

    type Row = { item_id: string; storage_path: string };
    const ctx = this.ctx;
    const data = await fetchAllRowsByIds<Row>(
      itemIds,
      (batch) => (from, to) =>
        ctx.supabase
          .from('item_images')
          // Item-level authorization: see the class comment.
          .select('item_id, storage_path, is_primary, sort_order, item:inventory_items!item_id!inner(id)')
          .eq('organization_id', ctx.organizationId)
          .in('item_id', batch)
          .order('is_primary', { ascending: false })
          .order('sort_order', { ascending: true })
          .order('id')
          .range(from, to),
    );

    const pickByItem = new Map<string, Row>();
    for (const row of data) {
      if (!pickByItem.has(row.item_id)) pickByItem.set(row.item_id, row);
    }
    if (opts.imaged) for (const id of pickByItem.keys()) opts.imaged.add(id);

    // Through signedUrls: a cold cache pays ONE batched createSignedUrls for
    // every path instead of one request per item started all at once (the
    // cold lab run returned 244 of 356 catalog thumbnails that way), and a
    // failed sign is reported rather than only logged.
    const urlByPath = await this.signedUrls([
      ...new Set([...pickByItem.values()].map((r) => r.storage_path)),
    ]);
    const result = new Map<string, string>();
    for (const [itemId, row] of pickByItem) {
      const url = urlByPath.get(row.storage_path);
      if (url) result.set(itemId, url);
    }

    // Fallback: external ISBN covers stored on the item (no item_images row).
    const unresolved = itemIds.filter((id) => !result.has(id));
    if (unresolved.length > 0) {
      await this.addCustomFieldThumbnails(unresolved, result);
    }
    return result;
  }

  async record(
    itemId: string,
    storagePath: string,
    isFirst: boolean,
    opts: { thumbPath?: string | null; lqip?: string | null } = {},
  ) {
    assertPermission(this.ctx, 'items:update');
    // HI-8: the action schema validates `storagePath` as a bare string, so a
    // hostile client could send another org's path here — or, worse, a path
    // that only STARTS with our org's prefix and then climbs out of it. The
    // old check was `startsWith(`${orgId}/`)`, which
    // `${orgId}/../../item-images/<victim-org>/<victim-item>/cover.jpg`
    // satisfies: @supabase/storage-js interpolates the path into a fetch()
    // URL and the WHATWG parser resolves `..` before the request leaves Node,
    // so the prefix check passes while the path escapes both the org folder
    // and the bucket. `itemImagePathShape` pins the path to EXACTLY what
    // createUploadUrl mints, from the server's own org id and this call's
    // item id, so no traversal encoding can be expressed inside it. See
    // lib/storage-path.ts for why a positive shape beats a denylist here.
    const pathShape = itemImagePathShape(this.ctx.organizationId, itemId);
    if (!isValidStoragePath(storagePath, pathShape)) {
      throw new ServiceError(
        'validation_error',
        'Invalid storage path — wrong org prefix.',
      );
    }
    // Same gate on the thumb path — createUploadUrl mints it next to the
    // master, so it takes the same shape.
    if (opts.thumbPath && !isValidStoragePath(opts.thumbPath, pathShape)) {
      throw new ServiceError(
        'validation_error',
        'Invalid thumb path — wrong org prefix.',
      );
    }
    // The 0122 CHECK constraint enforces this on the DB side too, but
    // failing here gives a friendly error instead of a generic
    // internal_error if a client ever sends an oversize blob.
    if (opts.lqip && opts.lqip.length > 2000) {
      throw new ServiceError('validation_error', 'LQIP blob too large.');
    }

    // Verify the target item exists in this org. Without this, a forged
    // item_id from a hostile client lets us insert a pointer row that
    // either references nothing or — if RLS were ever loosened —
    // attaches our org's storage path to someone else's item view.
    await this.requireItem(itemId);

    // MED-23 — verify the BYTES, not the client's word for them. The bucket's
    // allowed_mime_types (0046) only checks the Content-Type header the client
    // sent with its PUT, and that header is client-controlled: a renamed
    // binary, an HTML document or an SVG carrying script all reach storage by
    // declaring `image/png`. item-images objects are later signed and rendered
    // (including on the UNAUTHENTICATED public item page), so a non-image
    // sitting behind a signed URL on our own origin is a real payload host.
    //
    // Same verify-or-delete shape as the maintenance-attachments reference:
    // read the object's LEADING BYTES (fetchObjectPrefix — a range read; the
    // helper widens to a full read on its own only for files the 4 KB window
    // cannot decide, e.g. EXIF/ICC-heavy JPEG masters kept untranscoded by
    // compressImageVariants, so a 10 MB master is normally never buffered
    // here just to be classified), sniff, and on any
    // disagreement REMOVE the object and write no row — never leave an
    // unverified object with a row pointing at it. The prefix read doubles as
    // the finalize-time existence check exactly as the old full download did:
    // signing a nonexistent object errors, so a `record()` that was never
    // preceded by a real PUT still creates no phantom row whose signed URL
    // 404s in every list.
    //
    // Gated on the BUCKET's allowlist rather than merely "is some image", so
    // this surface can never accept a format 0046 pins item-images against.
    // Uses the caller's own RLS-scoped client, not service-role — the
    // bucket's read and delete policies (0381) grant exactly this for an item
    // the caller can read and change (the sign is an RLS-checked read, and
    // the item was read above under the caller's RLS), so there is no reason
    // to reach for createAdminClient here.
    //
    // Part 6: the sniff is the one upload check's, which then reads the whole
    // object (only when the leading window was not already all of it) for a
    // file hidden after the picture, and records a refusal as a security
    // event in this organization. The person reads a plain sentence; this
    // used to answer the code word invalid_image, which the uploader showed.
    const bucket = this.ctx.supabase.storage.from('item-images');
    const kinds = uploadKindsForMimes(SNIFFER_GATED_BUCKET_MIME_ALLOWLISTS['item-images']);
    // A photo is never its own thumbnail (part 6): refused before anything is read.
    if (opts.thumbPath && opts.thumbPath === storagePath) {
      throw new ServiceError('validation_error', ITEM_PHOTO_UNREADABLE_MESSAGE);
    }
    // The per-person limit and the one upload check of the photo itself, as
    // the phone finalize runs them too (checkStoredPhoto).
    await this.takeRecordLimit();
    await this.checkStoredPhoto(
      storagePath,
      opts.thumbPath ? [storagePath, opts.thumbPath] : [storagePath],
    );
    // Asked before a refused photo is removed: an object a row already names
    // (this photo recorded before, or a duplicated item's row) is never removed.
    const stillNamed = itemImageObjectsNamed;
    const removedBy = { organizationId: this.ctx.organizationId, userId: this.ctx.userId };

    // SP-135 — the THUMB got the same treatment, because it is the object
    // most surfaces actually render. Until this, `opts.thumbPath` was only
    // shape-checked: createUploadUrl mints a SECOND signed upload URL for
    // `{uuid}-thumb.webp`, the client PUTs whatever it likes there (the
    // bucket's 0046 allowlist only reads the client's own Content-Type
    // header), and the row recorded that path unverified — so a renamed
    // non-image sat on our storage origin behind a 30-day signed URL,
    // served as `image/webp` into every list tile. Verifying only the
    // master left the half that gets rendered unchecked.
    //
    // Three outcomes, and the middle one is load-bearing:
    //   - no object at that path (head === null): the client skipped the
    //     thumb PUT. That is NORMAL — the web uploader already sends
    //     thumbPath: null when its thumb PUT fails (the phone never comes
    //     through here: since 6c-1a its photos go through
    //     finalizePhoneUpload, which makes the thumbnail on the server).
    //     Record the row with NO
    //     thumb and let the existing master fallback render it. Never fail
    //     the upload over a thumb.
    //   - object present but not an allowed image: the same verify-or-delete
    //     shape as the master — remove BOTH objects, write no row, so we
    //     never leave an unverified object with a row pointing at it.
    //   - object present and a real image: keep the path.
    let verifiedThumbPath: string | null = opts.thumbPath ?? null;
    if (verifiedThumbPath) {
      const thumb = await checkStoredUpload(bucket, verifiedThumbPath, {
        surface: 'item_photo_thumb',
        accept: kinds,
        organizationId: this.ctx.organizationId,
        maxBytes: ITEM_IMAGE_MAX_BYTES,
        removeOnRefusal: [storagePath, verifiedThumbPath],
        stillNamed,
        removedBy,
        unreadableMessage: ITEM_PHOTO_UNREADABLE_MESSAGE,
      });
      if (!thumb.ok) {
        // Not there at all: the client skipped the thumb PUT (nothing removed).
        if (thumb.absent) verifiedThumbPath = null;
        else throw new ServiceError('validation_error', thumb.message);
      }
    }

    const data = await this.insertPhotoRow({
      itemId,
      storagePath,
      thumbPath: verifiedThumbPath,
      lqip: opts.lqip ?? null,
      isPrimary: isFirst,
    });
    this.auditPhotoAdded(itemId);

    return data;
  }

  /**
   * The item, in this org and not deleted, read under the caller's own RLS:
   * not_found otherwise. Asked before any upload URL is minted and before any
   * stored photo is read, so an item id that is not this organization's
   * reaches no storage call.
   */
  private async requireItem(itemId: string): Promise<void> {
    const { data: itemRow, error: itemErr } = await this.ctx.supabase
      .from('inventory_items')
      .select('id')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', itemId)
      .is('deleted_at', null)
      .maybeSingle();
    if (itemErr) throw new ServiceError('internal_error', itemErr.message);
    if (!itemRow) throw new ServiceError('not_found', 'Item not found');
  }

  /**
   * The per-person limit of the photo finalize, shared by the web finalize and
   * the phone finalize: 240 a minute, closed, one key per person. Every
   * finalize takes it BEFORE anything else it counts or reads.
   */
  private async takeRecordLimit(): Promise<void> {
    const limit = await checkRateLimit(
      `item-images:record:${this.ctx.userId}`,
      ITEM_PHOTO_RECORD_LIMIT,
      60_000,
      'closed',
    );
    if (!limit.allowed) throw new ServiceError('conflict', ITEM_PHOTO_LIMIT_MESSAGE);
  }

  /**
   * The item exists in this organization AND the caller may change its
   * photos: the database's own rule for the photo rows and the bucket
   * (item_image_item_writable, 0381: staff or items:update with the manager
   * rule, no warehouse, or write access to the item's warehouse), asked under
   * the caller's session before the phone routes write or sign anything.
   */
  private async requireWritableItem(itemId: string): Promise<void> {
    await this.requireItem(itemId);
    const { data, error } = await this.ctx.supabase.rpc('item_image_item_writable', {
      p_org: this.ctx.organizationId,
      p_item: itemId,
    });
    if (error) throw new ServiceError('internal_error', 'Could not check this item. Try again.');
    if (data !== true) throw new ServiceError('forbidden', PHOTO_NOT_WRITABLE_MESSAGE);
  }

  /**
   * THE CHECK OF A STORED ITEM PHOTO, shared by the web finalize (record) and
   * the phone finalize (finalizePhoneUpload), so the two can never drift:
   *
   *   - the per-person limit (takeRecordLimit) is taken by the caller before
   *     this runs (Part 6): the check reads the whole photo
   *     (up to the bucket's cap) when its first window is not all of it, so a
   *     loop of finalizes on one object cannot make the server pull megabytes
   *     for each call. Closed like its neighbours; a refusal here removes
   *     nothing;
   *   - then the one upload check (server/security/upload-checks.ts), against
   *     the bucket's own kinds and cap: a refusal holds or removes every
   *     object of `removeOnRefusal` (never one a row already names), records
   *     one security event in this organization, and throws the plain
   *     sentence the person reads.
   *
   * Answers the check's verdict, with the whole photo as it was checked.
   */
  private async checkStoredPhoto(storagePath: string, removeOnRefusal: readonly string[]) {
    const master = await checkStoredUpload(this.ctx.supabase.storage.from('item-images'), storagePath, {
      surface: 'item_photo',
      accept: uploadKindsForMimes(SNIFFER_GATED_BUCKET_MIME_ALLOWLISTS['item-images']),
      organizationId: this.ctx.organizationId,
      maxBytes: ITEM_IMAGE_MAX_BYTES,
      removeOnRefusal,
      stillNamed: itemImageObjectsNamed,
      removedBy: { organizationId: this.ctx.organizationId, userId: this.ctx.userId },
      unreadableMessage: ITEM_PHOTO_UNREADABLE_MESSAGE,
    });
    if (!master.ok) throw new ServiceError('validation_error', master.message);
    return master;
  }

  /**
   * The item_images row of a checked photo, exactly as the web finalize has
   * always written it: with the caller's own client, so the row policies
   * (0381) check it too, and with row proof.
   */
  private async insertPhotoRow(row: {
    itemId: string;
    storagePath: string;
    thumbPath: string | null;
    lqip: string | null;
    isPrimary: boolean;
  }) {
    const { data, error } = await this.ctx.supabase
      .from('item_images')
      .insert({
        organization_id: this.ctx.organizationId,
        item_id: row.itemId,
        storage_path: row.storagePath,
        thumb_path: row.thumbPath,
        lqip: row.lqip,
        is_primary: row.isPrimary,
      })
      .select('id, storage_path, sort_order, is_primary')
      .single();
    if (error) throw new ServiceError('internal_error', error.message);
    return data;
  }

  /**
   * Capture-gap fix (Movement/Activity P2 Task 1e): image add/remove had
   * ZERO audit capture before this. Reuses 'inventory.item.updated' (no
   * new AuditEvent — this phase is migration-free) with `images` in
   * changed_keys so the item's Activity feed shows "photo added". `extra`
   * adds to that (the phone finalize's app version, for counting).
   */
  private auditPhotoAdded(itemId: string, extra: Record<string, unknown> = {}): void {
    void audit(
      {
        event: 'inventory.item.updated',
        entityType: 'inventory_item',
        entityId: itemId,
        extra: { changed_keys: ['images'], image_added: true, ...extra },
      },
      this.ctx,
    );
  }

  /**
   * STAGE 6c-1a: the PHONE's mint of an item photo upload
   * (POST /api/v1/items/{id}/images/upload-url). The phone asks here, PUTs
   * the photo to the answered URL, and calls finalizePhoneUpload, which
   * checks the bytes with the website's own upload check, makes the
   * thumbnail itself and writes the row, as the website's finalize does.
   *
   * The same gate as the web's mint (createUploadUrl): items:update, then the
   * item in this org, read under the caller's own RLS, before any storage
   * call; then a per-person limit, closed. Only JPEG, PNG and WEBP (the
   * finalize's path shape takes nothing else). ONE signed URL, for the photo:
   * the server makes the thumbnail, so none is minted for the phone. The path
   * is the web's: `{org}/items/{item}/{uuid}.{ext}`. Signed with the caller's
   * session, as the web's mint is (the bucket's INSERT policy is the floor:
   * an item the caller can read and change).
   */
  async createPhoneUploadUrl(itemId: string, fileExt: string): Promise<PhoneItemPhotoTicket> {
    assertPermission(this.ctx, 'items:update');
    // The per-person limit first, before anything else is read or counted.
    const limit = await checkRateLimit(
      `item-images:mint:${this.ctx.userId}`,
      ITEM_PHOTO_MINT_LIMIT,
      60_000,
      'closed',
    );
    if (!limit.allowed) throw new ServiceError('conflict', ITEM_PHOTO_LIMIT_MESSAGE);
    const ext = String(fileExt ?? '')
      .replace(/[^a-z0-9]/gi, '')
      .toLowerCase();
    const contentType = PHONE_PHOTO_CONTENT_TYPES.get(ext);
    if (!contentType) throw new ServiceError('validation_error', PHONE_PHOTO_EXTENSION_MESSAGE);
    // The item, and write permission on it, before any storage call.
    await this.requireWritableItem(itemId);

    // The one path builder every writer uses; the database (0381) refuses any
    // other shape, and the finalize takes only this one (itemPhotoUploadPathShape).
    const path = itemPhotoPath(this.ctx.organizationId, itemId, `${crypto.randomUUID()}.${ext}`);
    const { data, error } = await this.ctx.supabase.storage
      .from('item-images')
      .createSignedUploadUrl(path);
    if (error || !data) {
      throw new ServiceError('internal_error', error?.message ?? 'Could not start the upload.');
    }
    return {
      path,
      signedUrl: data.signedUrl,
      token: data.token,
      contentType,
      maxBytes: ITEM_IMAGE_MAX_BYTES,
    };
  }

  /**
   * STAGE 6c-1a: the PHONE's finalize of an item photo
   * (POST /api/v1/items/{id}/images), built on the maintenance finalize
   * (maintenance-attachments.ts) and on record() above, whose checks it runs
   * through the same functions:
   *
   *   1. The gate: items:update, then the STRICT path shape before anything
   *      else, `{org}/items/{item}/{uuid}.{jpg|jpeg|png|webp}` from the
   *      server's own org id and the route's item id (the shape the mint
   *      makes, so no client-chosen name or folder is taken), then the item in
   *      this org. Nothing is read, written or removed before these pass.
   *   2. THE BINDING TO THE MINT. The thumbnail name is DERIVED from the path
   *      (`{uuid}-thumb.webp`, the web's), never sent by the phone. Before
   *      anything is written, the org's rows are read (service role) for every
   *      name of this upload (its uuid with each extension, and that
   *      thumbnail name): a row of THIS item naming this path means the photo
   *      is recorded already, and its row is answered again with no second
   *      row (a finalize sent again after a lost answer); any other row means
   *      the name is taken, and the finalize is refused, touching nothing a
   *      row names. Then one finalize per upload at a time: the first claims
   *      the upload's name for PHONE_FINALIZE_CLAIM_MS (closed), and any other
   *      is refused before it reads anything, removing nothing.
   *   3. The web finalize's own check of the stored photo (checkStoredPhoto:
   *      the per-person limit, then the one upload check, which holds or
   *      removes a refused photo and its thumbnail name and records one
   *      security event, and throws the same plain sentence).
   *   4. The thumbnail and the blur placeholder made HERE from the bytes the
   *      check read, as the web uploader makes them in the browser
   *      (lib/item-photo-thumbnail.ts: 200 px WEBP, 16 px WEBP data URL), and
   *      the thumbnail written at the derived name with the service role,
   *      replacing whatever was there. A thumbnail that cannot be made or
   *      written never costs the photo: the row is then written without one,
   *      as the web writes a photo whose thumbnail never arrived. A decoder
   *      too busy to make them is not that: nothing is written, the claim is
   *      given back, and the answer is the 503 the phone sends again.
   *   5. The row, exactly as record() writes it (insertPhotoRow), and the same
   *      audit event, with the app's version headers added for counting. A
   *      row that cannot be written leaves no file behind (removed unless a
   *      row names it).
   *   6. Replace (writeReplacingMainPhoto): the main photos the item has are
   *      read first, and only THOSE are later set to not-main and removed, so
   *      a Replace never touches the new photo of another Replace running at
   *      the same moment. One Replace per main photo goes ahead (a claim keyed
   *      by the newest main photo read); the row is written as the main photo;
   *      a main photo that appeared since the read (another Replace's) makes
   *      this one step back; then the read main photos are set to not-main and
   *      removed through remove() (row first, then files). Last, the new row
   *      is read again: "saved" is answered only while it is still the main
   *      photo. Every Replace that steps back is the existing not_replaced 409,
   *      with its row and files taken back. A removal that fails never fails
   *      the photo, which is saved.
   *
   *   The per-person limit is taken first of all, and write permission on the
   *   item (item_image_item_writable) is asked before any storage call.
   *   Whether the photo is the item's MAIN photo is decided here from the
   *   rows (the phone's `primary` is only a hint), and the thumbnail write is
   *   under the storage step limit.
   *
   * The phone's master photo is stored as uploaded: the web path does not
   * re-encode an item photo either (see the 6c-1a notes).
   */
  async finalizePhoneUpload(
    itemId: string,
    input: PhoneItemPhotoFinalizeInput,
  ): Promise<PhoneItemPhotoFinalized> {
    assertPermission(this.ctx, 'items:update');
    // The per-person limit first: before the path is looked at, before any
    // read, and before the per-upload claim writes its own limiter row.
    await this.takeRecordLimit();
    const organizationId = this.ctx.organizationId;
    const path = String(input.path ?? '');
    if (!isValidStoragePath(path, itemPhotoUploadPathShape(organizationId, itemId))) {
      throw new ServiceError('forbidden', INVALID_UPLOAD_PATH_MESSAGE);
    }
    const stem = path.replace(/\.(?:jpg|jpeg|png|webp)$/, '');
    const uuid = stem.slice(stem.lastIndexOf('/') + 1);
    const thumbPath = itemPhotoThumbPath(organizationId, itemId, uuid);
    const uploadNames = ['jpg', 'jpeg', 'png', 'webp'].map((ext) => `${stem}.${ext}`);
    // The item, and write permission on it, before any storage call.
    await this.requireWritableItem(itemId);

    const bucket = this.ctx.supabase.storage.from('item-images');
    const removedBy = { organizationId, userId: this.ctx.userId };

    // 2. Recorded already, or a name taken: read before anything is written.
    let recorded: Awaited<ReturnType<typeof itemPhotoUploadRecords>>;
    try {
      recorded = await itemPhotoUploadRecords(organizationId, [...uploadNames, thumbPath]);
    } catch {
      throw new ServiceError('internal_error', 'Could not check this photo. Try again.');
    }
    const mine = recorded.find((r) => r.storage_path === path && r.item_id === itemId);
    if (mine) {
      // A Replace sent again: "saved" only while its row is the item's only main photo.
      if (input.replacePrimary) await this.requireOnlyMainPhoto(itemId, mine.id);
      return { id: mine.id, path, thumbPath: mine.thumb_path, alreadyRecorded: true, replaced: 0 };
    }
    if (recorded.length > 0) {
      // Another row names this upload's path, another extension of its uuid
      // or its thumbnail name: nothing a row names is touched, and this
      // upload's own file goes (kept if a row names it after all).
      await removeUnlessNamed(bucket, [path], itemImageObjectsNamed, 'item_photo', 'path_refusal', removedBy);
      throw new ServiceError('forbidden', INVALID_UPLOAD_PATH_MESSAGE);
    }
    // The SERVER decides whether this photo is the item's main photo, from
    // the rows it reads here (the caller's own session, with the item embed):
    // the phone's `primary` is a hint, honoured only when the item has no main
    // photo. Replace always makes it the main photo. Read before anything is
    // claimed, checked or written, so a failed read costs nothing.
    let isPrimary = input.replacePrimary;
    if (!isPrimary && input.primary) {
      const { data: mains, error: mainsErr } = await this.ctx.supabase
        .from('item_images')
        // Item-level authorization: see the class comment.
        .select('id, item:inventory_items!item_id!inner(id)')
        .eq('organization_id', organizationId)
        .eq('item_id', itemId)
        .eq('is_primary', true)
        .limit(1);
      if (mainsErr) throw new ServiceError('internal_error', 'Could not check this photo. Try again.');
      isPrimary = (mains ?? []).length === 0;
    }

    const claim = await checkRateLimit(
      `item-images:finalize-upload:${stem}`,
      1,
      PHONE_FINALIZE_CLAIM_MS,
      'closed',
    );
    // The same key, for giving the claim back (a busy decoder, below).
    const claimKey = `item-images:finalize-upload:${stem}`;
    if (!claim.allowed) throw beingSaved();

    // 3. The web finalize's own check of the stored photo.
    const master = await this.checkStoredPhoto(path, [path, thumbPath]);

    // 4. The thumbnail and the placeholder, made here. A decoder too busy to
    //    take the photo (DecodeBusy) says nothing about it: nothing has been
    //    written or removed, so the claim is given back and the answer is
    //    "try again" (ServerBusyError, a 503 the phone sends again with the
    //    same path), never a photo saved without its thumbnail.
    let thumb: Uint8Array | null;
    let lqip: string | null;
    try {
      [thumb, lqip] = await Promise.all([
        makeItemPhotoThumbnail(master.bytes),
        makeItemPhotoLqip(master.bytes),
      ]);
    } catch (e) {
      if (e instanceof DecodeBusy) {
        await releaseRateLimitClaim(claimKey);
        throw new ServerBusyError();
      }
      throw e;
    }
    let storedThumb: string | null = null;
    if (thumb) {
      const admin = createAdminClient();
      // Under the storage step limit like every other storage step here: a
      // thumbnail that does not answer in time is skipped, as a failed one is.
      const put = await settleInTime(STORAGE_STEP_LIMIT_MS, () =>
        admin.storage.from('item-images').upload(thumbPath, thumb, { contentType: 'image/webp', upsert: true }),
      );
      if (!('answered' in put) || !put.answered || put.value.error) {
        void reportError(new Error('Item photo thumbnail could not be stored'), {
          tag: 'item_images.phone_thumb_failed',
          level: 'warning',
          organizationId,
        });
      } else {
        storedThumb = thumbPath;
      }
    }

    // 5. The row, as the web writes it (Replace photo: step 6 writes it).
    let row: PhotoRow;
    let earlier: string[] = [];
    if (input.replacePrimary) {
      ({ row, earlier } = await this.writeReplacingMainPhoto(itemId, { path, thumbPath: storedThumb, lqip }));
    } else {
      try {
        row = await this.insertPhotoRow({
          itemId,
          storagePath: path,
          thumbPath: storedThumb,
          lqip,
          isPrimary,
        });
      } catch (e) {
        await this.dropUnrecordedPhoto(path, storedThumb);
        throw e;
      }
    }
    invalidateInventoryListAfterWrite(organizationId, 'item_images.phone_finalize');

    // 6. Replace, the end: each earlier main photo goes (row first, then its
    // files), and "saved" is answered only while the new photo is still the
    // item's main photo. A Replace that read the new photo as the main photo
    // and replaced it meanwhile wins: this photo is taken back and the person
    // is told it was not replaced.
    let replaced = 0;
    if (input.replacePrimary) {
      replaced = await this.removeDemoted(earlier);
      const fresh = { id: row.id as string, path, thumbPath: storedThumb };
      if (!(await this.stillMainPhoto(fresh.id))) {
        await this.takeBackPhoto(fresh);
        invalidateInventoryListAfterWrite(organizationId, 'item_images.phone_finalize');
        throw notReplaced();
      }
    }
    this.auditPhotoAdded(itemId, {
      via: 'phone',
      app_version: input.app.version,
      app_build: input.app.build,
      app_update: input.app.update,
    });
    return { id: row.id as string, path, thumbPath: storedThumb, alreadyRecorded: false, replaced };
  }

  /**
   * "Replace photo" from the phone: the new photo's row, written as the
   * item's main photo, deciding between Replaces of one item that run at the
   * same moment (there is no database lock or unique main-photo rule to lean
   * on, so each step below is one statement and the order is what decides):
   *
   *   a. READ the item's main photos now. These, and only these, are the
   *      earlier main photos this Replace will set to not-main and remove. A
   *      photo another Replace writes after this read is never among them.
   *   b. CLAIM the newest of them (or "none"), closed: of the Replaces that
   *      read the same main photo, one goes ahead and the others are told to
   *      try again before they write anything.
   *   c. WRITE the row, as a main photo.
   *   d. CHECK: a main photo that is neither this row nor one read in (a) is
   *      another Replace's new photo, written since the read; this Replace
   *      steps back, so two new photos are never both kept as main.
   *   e. SET exactly the main photos read in (a) to not-main, in one
   *      statement; their ids are answered for the removal.
   *
   * A Replace that steps back (the read, the claim, the check or the step-e
   * statement failing, or another Replace found in d) is the not_replaced
   * 409, with nothing of its photo left: its row (if written) and its files
   * are taken back, and the item's earlier main photo is untouched, since
   * nothing was set to not-main. A row that cannot be written is the
   * insert's own error, its files removed, as for any photo.
   */
  private async writeReplacingMainPhoto(
    itemId: string,
    photo: { path: string; thumbPath: string | null; lqip: string | null },
  ): Promise<{ row: PhotoRow; earlier: string[] }> {
    const organizationId = this.ctx.organizationId;
    // a. The main photos now (the caller's session, with the item embed).
    const { data: before, error: beforeErr } = await this.ctx.supabase
      .from('item_images')
      // Item-level authorization: see the class comment.
      .select('id, created_at, item:inventory_items!item_id!inner(id)')
      .eq('organization_id', organizationId)
      .eq('item_id', itemId)
      .eq('is_primary', true)
      // An item has one main photo; this bounds the list step e sends. Were
      // there more, the ones not read are "another main photo" in step d, and
      // this Replace steps back.
      .limit(100);
    if (beforeErr) {
      await this.dropUnrecordedPhoto(photo.path, photo.thumbPath);
      throw notReplaced();
    }
    const earlierMains = (before ?? []) as Array<{ id: string; created_at?: string | null }>;
    const earlierIds = earlierMains.map((r) => r.id);

    // b. One Replace per main photo.
    const claim = await checkRateLimit(
      `item-images:replace-main:${itemId}:${newestRow(earlierMains)?.id ?? 'none'}`,
      1,
      PHONE_REPLACE_CLAIM_MS,
      'closed',
    );
    if (!claim.allowed) {
      await this.dropUnrecordedPhoto(photo.path, photo.thumbPath);
      throw notReplaced();
    }

    // c. The row, as a main photo.
    let row: PhotoRow;
    try {
      row = await this.insertPhotoRow({
        itemId,
        storagePath: photo.path,
        thumbPath: photo.thumbPath,
        lqip: photo.lqip,
        isPrimary: true,
      });
    } catch (e) {
      await this.dropUnrecordedPhoto(photo.path, photo.thumbPath);
      throw e;
    }
    const fresh = { id: row.id as string, path: photo.path, thumbPath: photo.thumbPath };

    // d. No other new main photo since the read.
    const { data: now, error: nowErr } = await this.ctx.supabase
      .from('item_images')
      // Item-level authorization: see the class comment.
      .select('id, item:inventory_items!item_id!inner(id)')
      .eq('organization_id', organizationId)
      .eq('item_id', itemId)
      .eq('is_primary', true);
    const newer = nowErr
      ? null
      : ((now ?? []) as Array<{ id: string }>).filter((r) => r.id !== fresh.id && !earlierIds.includes(r.id));
    if (newer === null || newer.length > 0) {
      await this.takeBackPhoto(fresh);
      throw notReplaced();
    }

    // e. Exactly the main photos read in (a) stop being main.
    if (earlierIds.length === 0) return { row, earlier: [] };
    const { data: demoted, error: demoteErr } = await this.ctx.supabase
      .from('item_images')
      .update({ is_primary: false })
      .eq('organization_id', organizationId)
      .eq('item_id', itemId)
      .eq('is_primary', true)
      // in-list-bound: the main photos read in (a), at most 100 (its limit); one in normal use
      .in('id', earlierIds)
      // Item-level authorization: see the class comment.
      .select('id, item:inventory_items!item_id!inner(id)');
    if (demoteErr) {
      void reportError(new Error('Earlier main photos could not be set to not-main'), {
        tag: 'item_images.replace_demote_failed',
        level: 'warning',
        organizationId,
      });
      await this.takeBackPhoto(fresh);
      throw notReplaced();
    }
    return { row, earlier: ((demoted ?? []) as Array<{ id: string }>).map((r) => r.id) };
  }

  /**
   * A Replace finalize sent again, whose row is written already (its first
   * send may still be running): "saved" only while that row is the item's
   * ONLY main photo. With other main photos beside it, the first send has
   * not finished: being saved (ask again). Not a main photo (or gone from the
   * main photos): another Replace went ahead, not_replaced. A read that fails
   * cannot tell: being saved.
   */
  private async requireOnlyMainPhoto(itemId: string, imageId: string): Promise<void> {
    const { data, error } = await this.ctx.supabase
      .from('item_images')
      // Item-level authorization: see the class comment.
      .select('id, item:inventory_items!item_id!inner(id)')
      .eq('organization_id', this.ctx.organizationId)
      .eq('item_id', itemId)
      .eq('is_primary', true)
      .limit(100);
    if (error) throw beingSaved();
    const mainIds = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
    if (!mainIds.includes(imageId)) throw notReplaced();
    if (mainIds.length > 1) throw beingSaved();
  }

  /**
   * Replace photo, the last look: whether the new row is still the item's
   * main photo. A read that fails answers yes (the row was written and was
   * the main photo when the earlier ones were set to not-main), and is
   * reported.
   */
  private async stillMainPhoto(imageId: string): Promise<boolean> {
    const { data, error } = await this.ctx.supabase
      .from('item_images')
      // Item-level authorization: see the class comment.
      .select('id, is_primary, item:inventory_items!item_id!inner(id)')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', imageId)
      .maybeSingle();
    if (error) {
      void reportError(new Error('The replaced photo could not be read again'), {
        tag: 'item_images.replace_confirm_failed',
        level: 'warning',
        organizationId: this.ctx.organizationId,
      });
      return true;
    }
    return (data as { is_primary?: unknown } | null)?.is_primary === true;
  }

  /**
   * Takes back a Replace's new photo that is not kept: its row is deleted,
   * then its files, unless a row names them (a row that is gone already was
   * removed with its files by the Replace that won). If the row cannot be
   * deleted it is at least set to not-main, files kept with it, so it never
   * makes a second main photo.
   */
  private async takeBackPhoto(fresh: { id: string; path: string; thumbPath: string | null }): Promise<void> {
    const gone = await this.ctx.supabase
      .from('item_images')
      .delete()
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', fresh.id)
      .select('id')
      .maybeSingle();
    if (gone.error) {
      const demoted = await this.ctx.supabase
        .from('item_images')
        .update({ is_primary: false })
        .eq('organization_id', this.ctx.organizationId)
        .eq('id', fresh.id)
        .select('id')
        .maybeSingle();
      if (demoted.error || !demoted.data) {
        void reportError(new Error('The new photo could not be taken back'), {
          tag: 'item_images.replace_undo_failed',
          level: 'warning',
          organizationId: this.ctx.organizationId,
        });
      }
      return;
    }
    // No row came back: it was removed already, through remove() (the
    // Replace that won), which takes the files after the row.
    if (!gone.data) return;
    await this.dropUnrecordedPhoto(fresh.path, fresh.thumbPath);
  }

  /**
   * The files of a phone photo that has no row (never written, or taken
   * back): the photo with the caller's session, the thumbnail with the
   * service role (the server wrote it), each kept if a row names it.
   */
  private async dropUnrecordedPhoto(path: string, thumbPath: string | null): Promise<void> {
    const removedBy = { organizationId: this.ctx.organizationId, userId: this.ctx.userId };
    await removeUnlessNamed(
      this.ctx.supabase.storage.from('item-images'),
      [path],
      itemImageObjectsNamed,
      'item_photo',
      'path_refusal',
      removedBy,
    );
    if (thumbPath) {
      await removeUnlessNamed(
        createAdminClient().storage.from('item-images'),
        [thumbPath],
        itemImageObjectsNamed,
        'item_photo',
        'path_refusal',
        removedBy,
      );
    }
  }

  /**
   * Replace photo, step two: each earlier photo goes through remove() (the
   * website's removal: its own permission check, item embed, shared-file rule
   * and audit line), which deletes the ROW first and the files after. Never
   * throws: the new photo is saved and is the only main one, so a removal that
   * fails only leaves an old photo among the item's others (row and files
   * intact, or, after a failed file removal, files no row names).
   */
  private async removeDemoted(ids: readonly string[]): Promise<number> {
    let removed = 0;
    for (const id of ids) {
      try {
        await this.remove(id);
        removed += 1;
      } catch (e) {
        // Not found: removed already (by another Replace, or on the website).
        if (e instanceof ServiceError && e.code === 'not_found') continue;
        void reportError(new Error('An earlier main photo could not be removed'), {
          tag: 'item_images.replace_remove_failed',
          level: 'warning',
          organizationId: this.ctx.organizationId,
        });
      }
    }
    return removed;
  }

  async remove(imageId: string) {
    assertPermission(this.ctx, 'items:update');
    // SP-135 — `thumb_path` is SELECTed here for a reason: it used not to be,
    // so the delete below could only ever see the master and every image
    // removal on web left its `-thumb.webp` sidecar in the bucket forever
    // (there is no orphan-sweep cron). A column you don't select is a column
    // you can't clean up.
    //
    // The item embed is the same item-level authorization every read in this
    // class carries (see the class comment): the image of an item the caller
    // cannot read answers "not found", so a warehouse-scoped staff member can
    // no longer delete the photos of another warehouse's items by image id.
    const { data: img } = await this.ctx.supabase
      .from('item_images')
      .select('storage_path, thumb_path, item_id, item:inventory_items!item_id!inner(id)')
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', imageId)
      .maybeSingle();
    if (!img) throw new ServiceError('not_found', 'Image not found');

    // The ROW goes first, the files second. A row is never left pointing at
    // files that are gone: if the delete fails the row and its files are both
    // still there, and if the file removal fails afterwards the files are
    // orphans no row names (harmless; there is no orphan-sweep job, but a
    // broken image in a list is not). This is the order the old phone replace
    // helper used (SP-078).
    const { error } = await this.ctx.supabase
      .from('item_images')
      .delete()
      .eq('organization_id', this.ctx.organizationId)
      .eq('id', imageId);
    if (error) throw new ServiceError('internal_error', error.message);

    // Remove master AND thumb in the one storage call. Legacy rows (and rows
    // whose thumb PUT never landed) have thumb_path null — pass only what
    // exists rather than a null the storage client would stringify.
    const objects = [img.storage_path as string];
    if (img.thumb_path) objects.push(img.thumb_path as string);
    // Duplicate copies an item's photo rows, not its files, so another row
    // may name the same objects (L65b). Removing them would break the other
    // item's photo, so an object another row still names is left in place
    // (an orphaned object is harmless). The row being removed is excluded by
    // id, so asking after its delete answers the same.
    const shared = await objectsNamedByOtherImageRows(this.ctx.organizationId, imageId, objects);
    const removable = shared === null ? [] : objects.filter((o) => !shared.has(o));
    if (removable.length > 0) {
      // The row is gone already, so a file removal that fails never fails the
      // removal: the files stay behind with no row (harmless), and it is
      // reported with the ids and the storage error's code only.
      let failure: unknown = null;
      try {
        const { error: removeErr } = await this.ctx.supabase.storage.from('item-images').remove(removable);
        failure = removeErr ?? null;
      } catch (e) {
        failure = e ?? 'threw';
      }
      if (failure !== null) {
        void reportError(new Error('Item photo files could not be removed after the row was deleted'), {
          tag: 'item_images.remove_files_failed',
          level: 'warning',
          organizationId: this.ctx.organizationId,
          extra: {
            image_id: imageId,
            item_id: img.item_id as string,
            objects: removable.length,
            code: storageErrorCode(failure),
          },
        });
      }
    }

    // Same rationale as record() above — the removal side of the gap.
    void audit(
      {
        event: 'inventory.item.updated',
        entityType: 'inventory_item',
        entityId: img.item_id as string,
        extra: { changed_keys: ['images'], image_added: false },
      },
      this.ctx,
    );
  }

  /**
   * Returns a presigned upload URL the client can PUT directly to.
   * Path scheme: {organization_id}/items/{item_id}/{uuid}.{ext}
   * Storage RLS (0381) mints it only into the folder of an item the caller
   * can read and change; the signed upload is checked when it is minted.
   */
  async createUploadUrl(itemId: string, fileExt: string) {
    assertPermission(this.ctx, 'items:update');
    // Verify the item exists in this org BEFORE minting an upload URL.
    // Without this, a forged item_id from a hostile client would mint a
    // valid signed upload URL pointing at our bucket folder for an item
    // we have no business touching.
    await this.requireItem(itemId);

    const safeExt = fileExt.replace(/[^a-z0-9]/gi, '').slice(0, 5).toLowerCase() || 'jpg';
    const uuid = crypto.randomUUID();
    // The one path builder every writer uses; the database (0381) refuses
    // any other shape (packages/core item-photo-path.test.ts pins it).
    const path = itemPhotoPath(this.ctx.organizationId, itemId, `${uuid}.${safeExt}`);
    // Sister path for the 200px pre-resized thumbnail. Always WebP
    // because the uploader transcodes deterministically. Stored next
    // to the master so a future "rm by item folder" cleans both.
    const thumbPath = itemPhotoThumbPath(this.ctx.organizationId, itemId, uuid);

    const [masterRes, thumbRes] = await Promise.all([
      this.ctx.supabase.storage.from('item-images').createSignedUploadUrl(path),
      this.ctx.supabase.storage
        .from('item-images')
        .createSignedUploadUrl(thumbPath),
    ]);
    if (masterRes.error)
      throw new ServiceError('internal_error', masterRes.error.message);
    if (thumbRes.error)
      throw new ServiceError('internal_error', thumbRes.error.message);
    return {
      path,
      signedUrl: masterRes.data.signedUrl,
      token: masterRes.data.token,
      thumbPath,
      thumbSignedUrl: thumbRes.data.signedUrl,
    };
  }
}
