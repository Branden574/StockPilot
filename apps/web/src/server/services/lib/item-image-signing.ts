import 'server-only';

import { AsyncLocalStorage } from 'node:async_hooks';

import { describeFetchFailure } from '@/lib/fetch-failure-cause';
import { reportError } from '@/lib/error-reporter';
import { isValidStoragePath, itemImageAnyPathShape } from '@/lib/storage-path';
import { createAdminClient } from '@/lib/supabase/admin';

import type { ServiceContext } from '../context';

import { fetchAllRowsByIds } from './fetch-by-ids';
import { SIGN_PATHS_PER_CALL, withStorageSignSlot } from './storage-sign-limiter';

/**
 * Item photo signing that never touches the shared data cache: the path
 * gate, this instance's memo of signed URLs, the batched createSignedUrls,
 * the failure report and the primary-photo read. ItemImagesService
 * (../item-images.ts) builds its cached signers (unstable_cache, per path)
 * on these; a page under a link's own address signs with
 * primaryImagesWithThumbsWithoutDataCache instead, because link pages do not
 * use the shared data cache (app/token-route-cache.guard.test.ts). This
 * module must never call unstable_cache or declare 'use cache': that guard
 * follows imports, so one here would reach every link page that signs.
 */

/** How long a signed URL stays valid (30 days). The per-path cache in
 *  item-images.ts keeps it for 25 of them. */
export const SIGNED_URL_TTL_SEC = 30 * 24 * 60 * 60;

const MEMO_TTL_MS = 60 * 60 * 1000; // 1h — tiny vs the 25-day cache window
const MEMO_MAX_ENTRIES = 20_000;

/** An in-process memo of per-path SUCCESSES (never nulls — pattern #6). */
function signedUrlMemo() {
  const memo = new Map<string, { url: string; expiresAtMs: number }>();
  return {
    get(path: string): { url: string } | null {
      const hit = memo.get(path);
      if (!hit) return null;
      if (hit.expiresAtMs < Date.now()) {
        memo.delete(path);
        return null;
      }
      return hit;
    },
    set(path: string, url: string): void {
      if (memo.size >= MEMO_MAX_ENTRIES) {
        // Crude but sufficient eviction at this scale: drop the oldest
        // insertion-order entries (Map preserves insertion order).
        let toDrop = Math.ceil(MEMO_MAX_ENTRIES / 10);
        for (const key of memo.keys()) {
          memo.delete(key);
          if (--toDrop <= 0) break;
        }
      }
      memo.set(path, { url, expiresAtMs: Date.now() + MEMO_TTL_MS });
    },
  };
}

/** URLs that came out of the per-path cache: the member pages' URLs. */
const memberMemo = signedUrlMemo();
/** URLs minted by signedUrlsWithoutDataCache, whose only caller is the
 *  return request page (a handful of photos): kept apart, so the member pages
 *  never see one, and reused on this instance for an hour, so that page's
 *  photos keep one URL per instance rather than one per view. */
const linkPageMemo = signedUrlMemo();

export function memoGet(path: string): { url: string } | null {
  return memberMemo.get(path);
}

/** Only ItemImagesService.signedUrls writes here, with URLs that came out of
 *  its per-path cache (see the batch-sign plumbing header in item-images.ts). */
export function memoSet(path: string, url: string): void {
  memberMemo.set(path, url);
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
 * `signItemImageMaster` in item-images.ts).
 */
export function isSignableItemImagePath(storagePath: string): boolean {
  return isValidStoragePath(storagePath, itemImageAnyPathShape());
}

/**
 * The cause of a failed storage call as short names (fetch-failure-cause.ts).
 * supabase-js hands a failed fetch back as a storage error that carries the
 * thrown error in `originalError`; that is what is described when present.
 * Never reads a message.
 */
export function storageFailureCause(error: unknown): string {
  let original: unknown = error;
  try {
    const inner =
      error !== null && typeof error === 'object'
        ? (error as { originalError?: unknown }).originalError
        : undefined;
    if (inner !== null && typeof inner === 'object') original = inner;
  } catch {
    // keep the error itself
  }
  return describeFetchFailure(original);
}

/** One line for a failed batch call: how many paths it asked for, how many
 *  came back, and the cause names. Never a path, an address or a message. */
function logBatchSignFailure(asked: number, answered: number, error: unknown): void {
  try {
    console.warn(
      `[item-image] batch sign failed: asked=${asked} answered=${answered} ${storageFailureCause(error)}`,
    );
  } catch {
    // a log line must never change the answer
  }
}

/** Totals of the signer's work for one run of a job (the warm-up route). */
export interface SignTally {
  calls: number;
  asked: number;
  signedByBatch: number;
  signedSingly: number;
  failed: number;
}

export function newSignTally(): SignTally {
  return { calls: 0, asked: 0, signedByBatch: 0, signedSingly: 0, failed: 0 };
}

const signTallyStorage = new AsyncLocalStorage<SignTally>();

/** Count the signer's work done inside `fn` (and what it starts) into
 *  `tally`. Changes nothing the signer answers or calls. */
export function runWithSignTally<T>(tally: SignTally, fn: () => Promise<T>): Promise<T> {
  return signTallyStorage.run(tally, fn);
}

export function tallyAdd(field: keyof SignTally, n = 1): void {
  const tally = signTallyStorage.getStore();
  if (tally) tally[field] += n;
}

/** createSignedUrls covering `paths`, in calls of at most
 *  SIGN_PATHS_PER_CALL (storage-api answers 400 for the whole call past 1000
 *  paths, L17), run together inside one sign slot. Never throws — per-path
 *  failures (and a failed call) just leave paths out of the map, and the
 *  per-path signer falls back to its single-sign path. */
export async function batchSignPaths(paths: string[]): Promise<Map<string, string>> {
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
          bucket.createSignedUrls(chunk, SIGNED_URL_TTL_SEC).then(
            (answer) => {
              if (!answer || answer.error || !answer.data) {
                logBatchSignFailure(chunk.length, 0, answer?.error);
              }
              return answer;
            },
            (err: unknown) => {
              logBatchSignFailure(chunk.length, 0, err);
              return null;
            },
          ),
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
  } catch (err) {
    // fall through — misses single-sign individually
    logBatchSignFailure(safePaths.length, 0, err);
  }
  return out;
}

/**
 * Report the images a call could not sign, once per call, with counts only.
 * A failed sign still degrades to "no photo" for that item (the page or
 * export goes on), but it used to do so with nothing but a console line per
 * path, so a cold run that dropped 112 of 356 thumbnails looked like success.
 */
export function reportSignFailures(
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

/**
 * Signed URLs for `paths` that never touch the shared data cache: this
 * instance's member memo first (a URL out of the per-path cache, the same one
 * the member pages use), then this instance's link-page memo, then ONE
 * batched createSignedUrls (batchSignPaths) for the rest.
 *
 * The URLs minted here go to the link-page memo only, never the member memo,
 * so the member memo keeps holding only URLs that came out of the per-path
 * cache (the stability rule in item-images.ts: same path, same URL for the
 * member pages that read it). A path the batch could not sign gets no URL,
 * reported once per call with a count; a malformed path is dropped by
 * batchSignPaths and is not a failure.
 */
export async function signedUrlsWithoutDataCache(paths: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unmemoized: string[] = [];
  for (const path of new Set(paths)) {
    const memo = memberMemo.get(path) ?? linkPageMemo.get(path);
    if (memo) map.set(path, memo.url);
    else unmemoized.push(path);
  }
  if (unmemoized.length === 0) return map;
  const signed = await batchSignPaths(unmemoized);
  let failed = 0;
  for (const path of unmemoized) {
    const url = signed.get(path);
    if (url) {
      map.set(path, url);
      linkPageMemo.set(path, url);
    } else if (isSignableItemImagePath(path)) failed += 1;
  }
  reportSignFailures(
    'signedUrlsWithoutDataCache',
    paths.length,
    failed,
    new Error('not signed by the batched call'),
  );
  return map;
}

/** An item's primary photo row: its master, its stored thumbnail, its blur. */
export interface PrimaryImageRow {
  item_id: string;
  storage_path: string;
  thumb_path: string | null;
  lqip: string | null;
}

/** An item's primary photo, signed: the master, the thumbnail when the row
 *  has one, and the blur placeholder. */
export interface SignedPrimaryImage {
  url: string;
  thumbUrl: string | null;
  lqip: string | null;
}

/**
 * The primary photo row of each of `itemIds` (one per item, primary first,
 * then sort order), batched 100 ids at a time through fetchAllRowsByIds.
 * THROWS on a failed batch. The read embeds the item (item-level
 * authorization, see ItemImagesService's class comment in item-images.ts).
 */
export async function primaryImageRowsWithThumbs(
  ctx: Pick<ServiceContext, 'supabase' | 'organizationId'>,
  itemIds: string[],
): Promise<Map<string, PrimaryImageRow>> {
  const data = await fetchAllRowsByIds<PrimaryImageRow>(
    itemIds,
    (batch) => (from, to) =>
      ctx.supabase
        .from('item_images')
        // Item-level authorization: see ItemImagesService's class comment.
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

  const pickByItem = new Map<string, PrimaryImageRow>();
  for (const row of data) {
    if (!pickByItem.has(row.item_id)) pickByItem.set(row.item_id, row);
  }
  return pickByItem;
}

/** Every distinct path (master + thumb) of the picked rows, for one batch. */
export function primaryImagePaths(pickByItem: Map<string, PrimaryImageRow>): string[] {
  const paths = new Set<string>();
  for (const row of pickByItem.values()) {
    paths.add(row.storage_path);
    if (row.thumb_path) paths.add(row.thumb_path);
  }
  return [...paths];
}

/** The picked rows with their signed URLs; an item whose master was not
 *  signed is left out. */
export function signedPrimaryImages(
  pickByItem: Map<string, PrimaryImageRow>,
  urlByPath: Map<string, string>,
): Map<string, SignedPrimaryImage> {
  const result = new Map<string, SignedPrimaryImage>();
  for (const [itemId, row] of pickByItem) {
    const url = urlByPath.get(row.storage_path);
    if (!url) continue;
    const thumbUrl = row.thumb_path ? (urlByPath.get(row.thumb_path) ?? null) : null;
    result.set(itemId, { url, thumbUrl, lqip: row.lqip });
  }
  return result;
}

/**
 * ItemImagesService.primaryImagesWithThumbsForItems without the shared data
 * cache: the same read and the same answer, signed by
 * signedUrlsWithoutDataCache. For a page under a link's own address only;
 * every other caller keeps the service's cached signer.
 */
export async function primaryImagesWithThumbsWithoutDataCache(
  ctx: Pick<ServiceContext, 'supabase' | 'organizationId'>,
  itemIds: string[],
): Promise<Map<string, SignedPrimaryImage>> {
  if (itemIds.length === 0) return new Map();
  const pickByItem = await primaryImageRowsWithThumbs(ctx, itemIds);
  const urlByPath = await signedUrlsWithoutDataCache(primaryImagePaths(pickByItem));
  return signedPrimaryImages(pickByItem, urlByPath);
}
