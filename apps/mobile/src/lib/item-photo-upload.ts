import { ApiError, api } from './api';
import { SIGN_IN_AGAIN_COPY, statusSentence } from './api-error-body';
import { CONNECTION_FAILURE_COPY } from './connection-copy';
import { UploadError, uploadSignedPhoto } from './signed-photo-upload';
import { whileUpdatePromptHeld } from './update-prompt-holds';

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

/**
 * A lost answer is asked for again, never started over: the finalize is sent
 * again with the SAME path (the server answers the row it already wrote, so
 * a photo is never saved twice) up to this many times in all. The first send
 * can have finished on the server while its answer was lost or slow.
 */
export const ITEM_PHOTO_FINALIZE_ATTEMPTS = 4;

/** How long to wait before sending again when the server says this photo is still being saved. */
export const ITEM_PHOTO_BEING_SAVED_WAIT_MS = 5_000;

/** How long to wait before sending again after a 503 (the server was briefly unavailable). */
export const ITEM_PHOTO_UNAVAILABLE_WAIT_MS = 2_000;

/**
 * What the person reads when the sends run out and the photo may be saved or
 * not: any send got no answer (a timeout, a dropped connection, a 504), or
 * the server still said "being saved". Only when every send answered 503 (the
 * server never took it) is the server's own sentence shown instead.
 */
export const ITEM_PHOTO_UNCONFIRMED_COPY =
  'The photo could not be confirmed as saved. Check the item before adding it again.';

/**
 * The `details.reason` of the server's "being saved" 409 (item-images.ts
 * PHOTO_BEING_SAVED_REASON): the only 409 sent again. No released build calls
 * these routes (they are new with this change), so no older answer without a
 * reason has to be read as one.
 */
const BEING_SAVED_REASON = 'being_saved';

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

/**
 * The sentence for an answer the server gave: its own words, except where
 * those are a code word or nothing a person can act on. A 401 (the routes
 * answer a bare `unauthenticated`) reads as "Sign in again to continue."; a
 * message that is only the error code reads as the status's sentence.
 */
export function itemPhotoServerSentence(e: ApiError): string {
  if (e.status === 401) return SIGN_IN_AGAIN_COPY;
  if (!e.message || (e.code !== undefined && e.message === e.code)) return statusSentence(e.status);
  return e.message;
}

/** The sentence for a failure: the server's own words, or the connection sentence. */
export function itemPhotoFailureSentence(e: unknown): string {
  if (e instanceof ApiError) return itemPhotoServerSentence(e);
  if (e instanceof UploadError) return e.message;
  if (e instanceof Error && /timed out/i.test(e.message)) return e.message;
  return CONNECTION_FAILURE_COPY;
}

/**
 * The finalize, sent again with the same path when its answer did not come:
 * the request timed out, the connection dropped or the server answered 504
 * (the server may have finished anyway: sent again at once), the server
 * answered 503 (after a short wait), or the server says this photo is still
 * being saved (a 409 marked `being_saved`, after a wait). Any 200 means saved:
 * a repeat answers the row the first send wrote. Any other answer is final
 * and thrown as it is, every other 409 included (`not_replaced`, the
 * per-person limit): the person reads the server's own sentence. When the
 * sends run out, the person reads ITEM_PHOTO_UNCONFIRMED_COPY, unless every
 * send answered 503. `wait` is injectable for tests.
 */
export async function finalizeItemPhotoWithResend(
  itemId: string,
  args: { path: string; placement: ItemPhotoPlacement },
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<ItemPhotoRecorded> {
  let lastError: unknown;
  let every503 = true;
  for (let attempt = 1; attempt <= ITEM_PHOTO_FINALIZE_ATTEMPTS; attempt += 1) {
    try {
      return await finalizeItemPhoto(itemId, args);
    } catch (e) {
      lastError = e;
      const more = attempt < ITEM_PHOTO_FINALIZE_ATTEMPTS;
      if (e instanceof ApiError && e.status === 503) {
        // Unavailable: the server did not take it. Wait a little, send again.
        if (more) await wait(ITEM_PHOTO_UNAVAILABLE_WAIT_MS);
        continue;
      }
      every503 = false;
      if (e instanceof ApiError && e.status !== 504) {
        // Only "being saved" is asked again, after a wait; any other answer is final.
        if (e.status !== 409 || (e.details as { reason?: unknown } | undefined)?.reason !== BEING_SAVED_REASON) {
          throw e;
        }
        if (more) await wait(ITEM_PHOTO_BEING_SAVED_WAIT_MS);
      }
      // A 504, a timeout, a dropped connection: no answer at all; send again at once.
    }
  }
  // Out of sends. Every one a 503: the server never took it, its sentence stands.
  if (every503) throw lastError;
  // Otherwise the photo may be saved or not.
  throw new UploadError('rejected', ITEM_PHOTO_UNCONFIRMED_COPY);
}

/**
 * Upload one picked or captured photo of an item through the server, and
 * record it there. Answers whether it was saved; never throws.
 *
 * The app-update pop-up (and its Restart now) is held for the whole upload,
 * the finalize's waits between sends included, for every screen that calls
 * this (New item and Scan too, not only the item page, which also holds it
 * from the tap): a restart in a wait would end the upload with nobody told.
 */
export function uploadItemPhoto(args: {
  itemId: string;
  /** The local file the picker or camera returned. */
  uri: string;
  fileName?: string;
  placement: ItemPhotoPlacement;
  onProgress?: (fraction: number) => void;
}): Promise<ItemPhotoUpload> {
  return whileUpdatePromptHeld(() => uploadItemPhotoHeld(args));
}

async function uploadItemPhotoHeld(args: Parameters<typeof uploadItemPhoto>[0]): Promise<ItemPhotoUpload> {
  try {
    const recorded = await uploadSignedPhoto<ItemPhotoTicket, ItemPhotoRecorded>(
      {
        acceptedExtensions: ITEM_PHOTO_UPLOAD_EXTENSIONS,
        putOptions: { foreground: true, timeoutMs: ITEM_PHOTO_PUT_TIMEOUT_MS },
        mint: (photo) => mintItemPhotoUpload(args.itemId, photo.ext),
        // The mint's own limit answers 409 (as the maintenance mint).
        mapMintError: (e) =>
          e instanceof ApiError && e.status === 409
            ? new UploadError('rate_limited', itemPhotoServerSentence(e))
            : e,
        // No thumbUploadUrl: the server makes the thumbnail.
        finalize: (ticket) =>
          finalizeItemPhotoWithResend(args.itemId, { path: ticket.path, placement: args.placement }),
        // A 4xx is the server's answer about this photo: its sentence is shown
        // (an ended sign-in reads as "Sign in again to continue.").
        mapFinalizeError: (e) =>
          e instanceof ApiError && e.status >= 400 && e.status < 500
            ? new UploadError('rejected', itemPhotoServerSentence(e))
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
  // Add photo opens the item's page with ONE photo to add (the page then offers
  // Replace photo), so with several failed photos the alert says that.
  const retry = opts.sizeRun
    ? ' Open each size to add its photos again.'
    : failed === 1
      ? " Tap Add photo to add it again on the item's page."
      : ' Tap Add photo to add one now. The others can be added on the website.';
  return { title, body: `${what}, but ${which} saved.${reason}${retry}` };
}
