import { ApiError, api } from './api';
import { CONNECTION_FAILURE_COPY } from './connection-copy';
import { UploadError, uploadSignedPhoto } from './signed-photo-upload';

/**
 * ONE item photo from the phone, THROUGH THE SERVER (stage 6c-1a). The three
 * phone uploaders (new item, replace photo on the item screen, scan capture)
 * all call `uploadItemPhoto`:
 *
 *   1. resize / convert on the phone, as before (signed-photo-upload.ts
 *      preparePhoto: HEIC and anything over 1600 px become JPEG; a GIF
 *      becomes JPEG, since the bucket takes none);
 *   2. MINT: POST /api/v1/items/{id}/images/upload-url. The server checks
 *      items:update and the item, and answers a signed URL for a path it
 *      chose (`{org}/items/{item}/{uuid}.{ext}`);
 *   3. PUT the photo to that URL (the native upload task: it reads the file
 *      off disk, never as a 0-byte JS Blob);
 *   4. FINALIZE: POST /api/v1/items/{id}/images with the mint's path. The
 *      server checks the stored bytes with the website's own upload check,
 *      makes the thumbnail and the blur placeholder itself, and writes the
 *      item_images row and its audit line.
 *
 * WHAT CHANGED FROM B31. The phone used to write the photo and a thumbnail it
 * made into the item-images bucket, and insert the row itself. Now the
 * server checks every photo the way it checks the website's, and makes the
 * thumbnail and the row. Nothing in the phone's source writes to that bucket
 * or that table any more (item-photo-path.wiring.test.ts holds it). Builds
 * installed before this update keep their own copy of the old code until
 * they update.
 *
 * A REFUSAL READS AS THE SERVER WROTE IT. A photo the checks refuse answers a
 * plain sentence ("This file did not pass our checks, ..."), which is what
 * `error` carries; a failed PUT says to check the connection; no answer at
 * all says the server could not be reached. Never the network layer's text.
 *
 * ONLINE ONLY, as it always was (the old direct upload failed at once with no
 * connection): the PUT runs in a FOREGROUND session with a time limit, so a
 * stalled upload ends as a failure the screen reports, instead of a
 * background upload that finishes later after the screen gave up on it.
 * Stateless: calling it again (a Retry) is a whole new attempt from a new
 * mint. Never throws.
 */

/** The extensions the mint takes that the phone can produce. */
export const ITEM_PHOTO_UPLOAD_EXTENSIONS: readonly string[] = ['jpg', 'png', 'webp'];

/** The PUT's time limit: a photo is at most 1600 px (about 0.5 MB) by now. */
export const ITEM_PHOTO_PUT_TIMEOUT_MS = 60_000;

/** The finalize's time limit: the server reads the photo whole and makes the thumbnail. */
export const ITEM_PHOTO_FINALIZE_TIMEOUT_MS = 60_000;

/** What the mint answers. */
export interface ItemPhotoTicket {
  path: string;
  signedUrl: string;
  token: string;
  contentType: string;
  maxBytes: number;
}

/** What the finalize answers. */
export interface ItemPhotoRecorded {
  id: string;
  path: string;
  thumbPath: string | null;
  alreadyRecorded: boolean;
  replaced: number;
}

export type ItemPhotoUpload =
  /** The photo is saved: its row is `id`, the stored photo `path`. */
  | { ok: true; id: string; path: string; thumbPath: string | null }
  /** Not saved. `error` is the sentence to show. */
  | { ok: false; error: string };

/** How the new photo sits among the item's photos. */
export type ItemPhotoPlacement =
  /** Added; the item's main photo when `primary` (the web's isFirst). */
  | { kind: 'add'; primary: boolean }
  /** Replaces the item's main photo: the server removes the earlier one only after this one is saved. */
  | { kind: 'replace_primary' };

/** Step 2: the mint. */
export function mintItemPhotoUpload(itemId: string, fileExt: string): Promise<ItemPhotoTicket> {
  return api<ItemPhotoTicket>(`/api/v1/items/${encodeURIComponent(itemId)}/images/upload-url`, {
    method: 'POST',
    body: { fileExt },
  });
}

/** Step 4: the finalize. No thumbnail is sent: the server makes it. */
export function finalizeItemPhoto(
  itemId: string,
  args: { path: string; placement: ItemPhotoPlacement },
): Promise<ItemPhotoRecorded> {
  const body =
    args.placement.kind === 'replace_primary'
      ? { path: args.path, replacePrimary: true }
      : { path: args.path, primary: args.placement.primary };
  return api<ItemPhotoRecorded>(`/api/v1/items/${encodeURIComponent(itemId)}/images`, {
    method: 'POST',
    body,
    timeoutMs: ITEM_PHOTO_FINALIZE_TIMEOUT_MS,
  });
}

/** The sentence for a failure: the server's own words, or the connection sentence. */
export function itemPhotoFailureSentence(e: unknown): string {
  if (e instanceof UploadError || e instanceof ApiError) return e.message;
  if (e instanceof Error && /timed out/i.test(e.message)) return e.message;
  return CONNECTION_FAILURE_COPY;
}

/**
 * Upload one picked or captured photo of an item through the server, and
 * record it there. Answers whether it was saved; never throws.
 */
export async function uploadItemPhoto(args: {
  itemId: string;
  /** The local file the picker or camera returned. */
  uri: string;
  fileName?: string;
  placement: ItemPhotoPlacement;
  onProgress?: (fraction: number) => void;
}): Promise<ItemPhotoUpload> {
  try {
    const recorded = await uploadSignedPhoto<ItemPhotoTicket, ItemPhotoRecorded>(
      {
        acceptedExtensions: ITEM_PHOTO_UPLOAD_EXTENSIONS,
        putOptions: { foreground: true, timeoutMs: ITEM_PHOTO_PUT_TIMEOUT_MS },
        mint: (photo) => mintItemPhotoUpload(args.itemId, photo.ext),
        // The mint's own limit answers 409 (as the maintenance mint).
        mapMintError: (e) =>
          e instanceof ApiError && e.status === 409 ? new UploadError('rate_limited', e.message) : e,
        // No thumbUploadUrl: the server makes the thumbnail.
        finalize: (ticket) =>
          finalizeItemPhoto(args.itemId, { path: ticket.path, placement: args.placement }),
        // A 4xx is the server's answer about this photo: its sentence is shown.
        mapFinalizeError: (e) =>
          e instanceof ApiError && e.status >= 400 && e.status < 500
            ? new UploadError('rejected', e.message)
            : e,
      },
      { uri: args.uri, fileName: args.fileName },
      args.onProgress ?? (() => {}),
    );
    return { ok: true, id: recorded.id, path: recorded.path, thumbPath: recorded.thumbPath };
  } catch (e) {
    return { ok: false, error: itemPhotoFailureSentence(e) };
  }
}

/** The tally New item keeps while it sends an item's photos. */
export interface PhotoTally {
  attempted: number;
  failed: number;
  /** The first failure's sentence (the server's own words for a refusal). */
  firstError: string | null;
}

export function emptyPhotoTally(): PhotoTally {
  return { attempted: 0, failed: 0, firstError: null };
}

/** Adds one photo's outcome to a tally. */
export function countPhoto(tally: PhotoTally, outcome: ItemPhotoUpload): void {
  tally.attempted += 1;
  if (!outcome.ok) {
    tally.failed += 1;
    tally.firstError ??= outcome.error;
  }
}

/**
 * What New item tells the person when photos were not saved (stage 6c-1a).
 * The item is saved before its photos are sent, and a photo that failed used
 * to be only a console line: the item stood without it and nobody was told.
 * Now: how many photos, that the item IS saved, the first reason the server
 * gave, and where to add them again (the item's page, whose Add photo the
 * screen's button opens). Null when every photo was saved, or none was picked.
 */
export function newItemPhotoFailureAlert(
  tally: PhotoTally,
  opts: { sizeRun: boolean },
): { title: string; body: string } | null {
  const { attempted, failed } = tally;
  if (failed <= 0 || attempted <= 0) return null;
  const all = failed >= attempted;
  const verb = failed === 1 ? 'was' : 'were';
  const title = failed === 1 ? 'Photo not saved' : `${failed} photos not saved`;
  let which: string;
  if (opts.sizeRun) {
    which =
      attempted === 1
        ? 'the photo was not'
        : all
          ? `none of the ${attempted} photo uploads were`
          : `${failed} of the ${attempted} photo uploads ${verb} not`;
  } else {
    which =
      attempted === 1
        ? 'its photo was not'
        : all
          ? `none of its ${attempted} photos were`
          : `${failed} of its ${attempted} photos ${verb} not`;
  }
  const what = opts.sizeRun ? 'The sizes were saved' : 'The item was saved';
  const reason = tally.firstError ? ` ${tally.firstError}` : '';
  const retry = opts.sizeRun
    ? ' Open each size to add its photos again.'
    : ` Tap Add photo to add ${failed === 1 ? 'it' : 'them'} again on the item's page.`;
  return { title, body: `${what}, but ${which} saved.${reason}${retry}` };
}
